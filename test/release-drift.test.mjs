import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { captureRelease, checkRelease } from "../scripts/check-release-drift.mjs";

test("drift check detects loaded versions, missing patches and altered effective settings", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "kirino-release-drift-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const put = (name, value) => {
    const file = join(dir, name);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, value);
  };
  const config = { ext: { "kirino-chat": { voiceTailMs: 400 } }, group: { overrides: { 101: { quietHours: [23, 8] } } } };
  put("config.json", JSON.stringify(config));
  put("modules/kirino-chat/module.json", JSON.stringify({ version: "5.4.0" }));
  put("modules/kirino-perception/module.json", JSON.stringify({ version: "1.0.0" }));
  put("modules/kirino-ambient/module.json", JSON.stringify({ version: "1.0.0" }));
  put("modules/memory/module.json", JSON.stringify({ version: "1.1.5" }));
  put("src/chat/hub.js", "patched");
  const options = { dataDir: dir, hostDir: dir, files: ["src/chat/hub.js"],
    fields: ["ext.kirino-chat.voiceTailMs", "group.overrides"], loaded: [
      { id: "kirino-chat", running: "user", version: "5.4.0" },
      { id: "kirino-perception", running: "user", version: "1.0.0" },
      { id: "kirino-ambient", running: "user", version: "1.0.0" },
      { id: "memory", running: "user", version: "1.1.5" },
    ] };
  const manifest = captureRelease(options);
  assert.equal(checkRelease(manifest, options).ok, true);
  assert.equal(checkRelease(manifest, { ...options, effectiveConfig: { group: config.group, ext: config.ext } }).ok, true);
  assert.throws(() => captureRelease({ ...options, files: ["../hub.js"] }));
  const altered = structuredClone(config);
  altered.ext["kirino-chat"].voiceTailMs = 100;
  options.loaded[0].version = "5.3.20";
  put("src/chat/hub.js", "unpatched");
  const result = checkRelease(manifest, { ...options, effectiveConfig: altered });
  assert.equal(result.ok, false);
  assert.deepEqual(result.report.filter(({ status }) => status === "drift").map(({ key }) => key),
    ["kirino-chat", "src/chat/hub.js", "ext.kirino-chat.voiceTailMs"]);
  assert.doesNotMatch(JSON.stringify(result), /101|400|100|unpatched/);
});
