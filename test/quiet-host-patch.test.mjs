import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { patchQuietFile } from "../scripts/patch-aurabot-quiet.mjs";

const patch = fileURLToPath(new URL("../scripts/patch-aurabot-quiet.mjs", import.meta.url));
const files = ["src/chat/hub.js", "src/modules/speakup/index.js"];

test("quiet patch gates the automatic scheduler, tags replies and preserves the surrounding host on revert", async (t) => {
  const host = process.env.AURABOT_PLUGIN_DIR;
  if (!host || !files.every((file) => existsSync(join(host, file)))) return t.skip("缺少 Aurabot 源码夹具");
  const dir = mkdtempSync(join(tmpdir(), "quiet-host-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  cpSync(host, dir, { recursive: true });
  const run = (...args) => execFileSync(process.execPath, [patch, ...args, dir]);
  run();
  const applied = files.map((file) => readFileSync(join(dir, file), "utf8"));
  assert.match(applied[0], /hooks\.items\(items, \{[^}]+groupTurn: opts\.groupTurn/);
  assert.match(applied[0], /source: 'speakup'/);
  assert.match(applied[1], /quiet\?\.blocksSpeakup/);
  assert.match(applied[1], /manualSpeakUp\.fire\('手动'\)/);
  const options = [];
  const turns = [];
  const routes = new Map();
  const def = new Function("createSpeakUp", applied[1].replace(/^import .*\n/m, "").replace("export default", "return"))((option) => {
    options.push(option);
    return { fire: async () => option.hub.pushToSession({ chatId: "private:801" }, [], "") };
  });
  def.setup({
    config: () => ({ enabled: true }), core: { hub: { pushToSession: (...args) => turns.push(args[3]) }, mutes: { muted: () => false } },
    use: (id) => id === "kirino-chat" ? { quiet: { blocksSpeakup: (chatId) => chatId === "group:101" } } : null,
    every() {}, route: (path, callback) => routes.set(path, callback),
  });
  assert.equal(options[0].isMuted("group:101"), true);
  assert.equal(options[0].isMuted("group:102"), false);
  options[0].hub.pushToSession({ chatId: "group:102" }, [], "");
  await routes.get("/speakup/fire")();
  assert.deepEqual(turns, [{ source: "speakup" }, undefined]);
  run();
  assert.deepEqual(files.map((file) => readFileSync(join(dir, file), "utf8")), applied);
  for (const file of files) execFileSync(process.execPath, ["--check", join(dir, file)]);
  run("--revert");
  run("--revert");
  for (const file of files) assert.equal(readFileSync(join(dir, file), "utf8"), readFileSync(join(host, file), "utf8"));
  assert.throws(() => patchQuietFile(files[1], "incompatible host"), /未识别/);
});
