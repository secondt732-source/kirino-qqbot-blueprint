import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { retainedArchives } from "../scripts/backup-persona-state.mjs";

const script = fileURLToPath(new URL("../scripts/backup-persona-state.mjs", import.meta.url));

test("a full archive and WAL-backed increments can restore persona state without overwriting live files", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "persona-backup-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const live = join(dir, "live");
  const state = join(live, "modules-data", "kirino-chat");
  const backups = join(dir, "backups");
  mkdirSync(state, { recursive: true });
  for (const file of ["relations", "bonds", "profiles", "life-arcs", "kirino-diary", "owner-memory"]) {
    writeFileSync(join(state, `${file}.json`), JSON.stringify({ fixture: file }));
  }
  const liveDb = join(live, "memory.sqlite");
  const writer = new DatabaseSync(liveDb);
  t.after(() => writer.close());
  writer.exec("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; CREATE TABLE items (id TEXT PRIMARY KEY); INSERT INTO items VALUES ('initial');");

  const command = (...args) => spawnSync(process.execPath, [script, ...args], { encoding: "utf8" });
  const success = (...args) => {
    const result = command(...args);
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  const backup = (mode) => success("backup", "--data-dir", live, "--backup-dir", backups, "--mode", mode);
  const restore = (archive, target) => ["restore", "--archive", archive, "--target", target];

  const full = backup("full");
  assert.equal(full.mode, "full");
  assert.equal(full.files, 7);
  assert.equal(statSync(full.archive).mode & 0o777, 0o600);
  writer.exec("INSERT INTO items VALUES ('increment');");
  assert(existsSync(liveDb + "-wal"));
  const liveWal = readFileSync(liveDb + "-wal");
  writeFileSync(join(state, "bonds.json"), JSON.stringify({ impression: 57, impressionState: { band: 3 } }));
  const incremental = backup("incremental");
  assert.equal(incremental.mode, "incremental");
  assert.equal(incremental.files, 2);
  const noChange = backup("incremental");
  assert.equal(noChange.files, 0);
  assert(readFileSync(liveDb + "-wal").equals(liveWal));

  const target = join(dir, "verified");
  const result = success(...restore(noChange.archive, target));
  assert.deepEqual(result, { target, archives: 3, files: 7, verified: true });
  const restoredState = join(target, "modules-data", "kirino-chat");
  assert.equal(readFileSync(join(restoredState, "bonds.json"), "utf8"), readFileSync(join(state, "bonds.json"), "utf8"));
  for (const file of ["relations", "profiles", "life-arcs", "kirino-diary", "owner-memory"]) {
    assert.equal(JSON.parse(readFileSync(join(restoredState, `${file}.json`))).fixture, file);
  }
  const restoredDb = new DatabaseSync(join(target, "memory.sqlite"), { readOnly: true });
  try { assert.equal(restoredDb.prepare("SELECT count(*) AS n FROM items").get().n, 2); }
  finally { restoredDb.close(); }
  assert.equal(command(...restore(noChange.archive, live)).status, 1);
  const unsafeDestination = join(live, "accidental-backups");
  assert.equal(command("backup", "--data-dir", live, "--backup-dir", unsafeDestination).status, 1);
  assert(!existsSync(unsafeDestination));

  renameSync(full.archive, full.archive + ".missing");
  const incomplete = join(dir, "incomplete");
  assert.equal(command(...restore(incremental.archive, incomplete)).status, 1);
  assert(!existsSync(incomplete));
  renameSync(full.archive + ".missing", full.archive);
  const tampered = join(dir, "tampered-payload");
  mkdirSync(tampered);
  execFileSync("tar", ["-xzf", incremental.archive, "-C", tampered]);
  writeFileSync(join(tampered, "modules-data", "kirino-chat", "bonds.json"), '{"impression":0}');
  execFileSync("tar", ["-czf", incremental.archive, "-C", tampered, "manifest.json", "memory.sqlite", "modules-data/kirino-chat/bonds.json"]);
  const invalidDigest = join(dir, "invalid-digest");
  const rejected = command(...restore(noChange.archive, invalidDigest));
  assert.equal(rejected.status, 1);
  assert.match(rejected.stderr, /SHA-256 校验失败/);
  assert(!existsSync(invalidDigest));
  writeFileSync(incremental.archive, "damaged archive");
  const corrupt = join(dir, "corrupt");
  assert.equal(command(...restore(noChange.archive, corrupt)).status, 1);
  assert(!existsSync(corrupt));
});

test("retention keeps older parents required by recent increments", () => {
  const records = [
    { name: "expired-full", createdAt: "2026-11-01", parent: null },
    { name: "required-full", createdAt: "2026-11-14", parent: null },
    { name: "required-delta", createdAt: "2026-11-15", parent: "required-full" },
    { name: "recent-delta", createdAt: "2026-11-30", parent: "required-delta" },
    { name: "new-full", createdAt: "2026-12-01", parent: null },
  ];
  const cutoff = Date.parse("2026-11-29");
  assert.deepEqual(retainedArchives(records, cutoff), new Set(["recent-delta", "required-delta", "required-full", "new-full"]));
  assert.throws(() => retainedArchives(records.filter((row) => row.name !== "required-full"), cutoff), /缺少父归档/);
});
