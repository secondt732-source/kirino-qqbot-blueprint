import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { FIDELITY_PROBES } from "../deai.mjs";

const repo = new URL("../../../", import.meta.url);
const read = (path) => readFileSync(new URL(path, repo));

test("persona revision pins the checked-in card and has a current changelog entry", () => {
  const manifest = JSON.parse(read("personas/kirino-user.version.json"));
  const { version, updatedAt, sha256, changelog } = manifest;
  assert.match(version, /^\d+\.\d+\.\d+$/);
  assert.equal(new Date(updatedAt).toISOString().slice(0, 10), updatedAt);
  assert.equal(createHash("sha256").update(read("personas/kirino-user.md")).digest("hex"), sha256);
  assert.equal(changelog[0].version, version);
  assert.equal(changelog[0].date, updatedAt);
  assert.ok(changelog.every(({ summary }) => typeof summary === "string" && summary.trim()));
  assert.equal(new Set(changelog.map((entry) => entry.version)).size, changelog.length);
});

test("the persona review suite uses unique probe IDs and links real automatic fixtures", () => {
  const sheet = read("docs/persona-regression.md").toString("utf8");
  const ids = Array.from(sheet.matchAll(/^\| `([\w-]+)` \|/gm), (match) => match[1]);
  const fixedProbes = new Set(FIDELITY_PROBES.map(({ id }) => id));
  const crossScope = new Set(["scope-yesterday", "address-owner-group"]);
  assert.ok(ids.length >= 20 && ids.length <= 30);
  assert.equal(new Set(ids).size, ids.length);
  assert.ok(ids.every((id) => fixedProbes.has(id) || crossScope.has(id)));
  for (const id of crossScope) assert.ok(ids.includes(id));
});
