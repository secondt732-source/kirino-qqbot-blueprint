import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { gatewaySettings } from "../scripts/kirino-watchdog.mjs";

const snapshot = fileURLToPath(new URL("../scripts/snapshot-data.mjs", import.meta.url));

test("consistent snapshot includes WAL, SHM and every module file and can be restored", (t) => {
  const root = mkdtempSync(join(tmpdir(), "aurabot-backup-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const data = join(root, "data");
  const restored = join(root, "restored");
  mkdirSync(join(data, "modules-data", "kirino-chat"), { recursive: true });
  mkdirSync(join(data, "local"), { recursive: true });
  mkdirSync(restored);
  writeFileSync(join(data, "modules-data", "kirino-chat", "profiles.json"), "{}");
  writeFileSync(join(data, "local", "config.json"), "{}");
  const writer = spawnSync(process.execPath, ["--input-type=module", "-e", [
    'import { DatabaseSync } from "node:sqlite";',
    'const db = new DatabaseSync(process.argv[1]);',
    'db.exec("PRAGMA journal_mode=WAL; CREATE TABLE memory(id); INSERT INTO memory VALUES (42)");',
    'process.exit(0);',
  ].join("\n"), join(data, "memory.sqlite")], { encoding: "utf8" });
  assert.equal(writer.status, 0, writer.stderr);

  const archive = join(root, "backup.tar.gz");
  const args = [snapshot, "--data-dir", data, "--output", archive, "--offline"];
  const result = spawnSync(process.execPath, args, { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(statSync(archive).mode & 0o777, 0o600);
  assert.equal(spawnSync("tar", ["-xzf", archive, "-C", restored]).status, 0);
  const manifest = readFileSync(join(restored, "SHA256SUMS"), "utf8").trim().split("\n");
  const names = manifest.map((line) => {
    const [digest, filename] = line.split("  ");
    assert.equal(createHash("sha256").update(readFileSync(join(restored, filename))).digest("hex"), digest);
    return filename;
  });
  assert.deepEqual(new Set(names), new Set(["memory.sqlite", "memory.sqlite-wal", "memory.sqlite-shm", "modules-data/kirino-chat/profiles.json"]));
  const db = new DatabaseSync(join(restored, "memory.sqlite"), { readOnly: true });
  try {
    assert.equal(db.prepare("SELECT id FROM memory").get().id, 42);
  } finally {
    db.close();
  }
  assert.notEqual(spawnSync(process.execPath, args).status, 0, "an existing archive may never be overwritten");
});

test("watchdog follows the active gateway configuration", () => {
  assert.equal(gatewaySettings({ ownerQQ: "123" }).container, "kirino-snowluma");
  const napcat = gatewaySettings({
    ownerQQ: "123",
    snowluma: { wsUrl: "ws://127.0.0.1:26301", wsToken: "example" },
    ext: { "kirino-chat": { gatewayContainer: "kirino-napcat" } },
  });
  assert.equal(napcat.container, "kirino-napcat");
  assert.equal(napcat.wsUrl.port, "26301");
  assert.equal(napcat.wsUrl.searchParams.get("access_token"), "example");
});

test("snapshot restarts an active writer when copying fails", (t) => {
  const root = mkdtempSync(join(tmpdir(), "aurabot-backup-service-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const data = join(root, "data");
  const bin = join(root, "bin");
  const state = join(root, "service");
  const calls = join(root, "calls");
  const archive = join(root, "snapshot.tar.gz");
  mkdirSync(join(data, "modules-data"), { recursive: true });
  mkdirSync(bin);
  writeFileSync(state, "active");
  symlinkSync(state, join(data, "modules-data", "unsafe-link"));
  writeFileSync(join(bin, "systemctl"), [
    "#!/bin/sh",
    'printf "%s\\n" "$1" >> "$SNAPSHOT_TEST_CALLS"',
    'case "$1" in',
    '  show) printf "LoadState=loaded\\nActiveState=%s\\n" "$(cat "$SNAPSHOT_TEST_STATE")" ;;',
    '  stop) printf inactive > "$SNAPSHOT_TEST_STATE" ;;',
    '  start) printf active > "$SNAPSHOT_TEST_STATE" ;;',
    "  *) exit 1 ;;",
    "esac",
  ].join("\n") + "\n", { mode: 0o700 });
  const result = spawnSync(process.execPath, [snapshot, "--data-dir", data, "--output", archive, "--service", "dsh-aurabot"], {
    encoding: "utf8",
    env: { ...process.env, PATH: bin + ":" + process.env.PATH, SNAPSHOT_TEST_STATE: state, SNAPSHOT_TEST_CALLS: calls },
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /特殊文件/);
  assert.equal(readFileSync(calls, "utf8"), "show\nstop\nshow\nstart\n");
  assert.equal(readFileSync(state, "utf8"), "active");
  assert.equal(existsSync(archive), false);
});
