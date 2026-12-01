import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { pathToFileURL, fileURLToPath } from "node:url";
import { patchChatEffort } from "../scripts/patch-aurabot-chat-effort.mjs";

const ORIGINAL = "export const CHAT_MODEL_EFFORTS = ['', 'low', 'high', 'max']";
const script = fileURLToPath(new URL("../scripts/patch-aurabot-chat-effort.mjs", import.meta.url));

test("chat effort patch preserves unrelated source and reverts a prior installation", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "aurabot-chat-effort-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, "src", "chat"), { recursive: true });
  writeFileSync(join(dir, "package.json"), JSON.stringify({ version: "1.2.1" }));
  const file = join(dir, "src", "chat", "chat-model.js");
  const source = `// existing host patch\r\n${ORIGINAL}\r\n`;
  writeFileSync(file, source);
  const run = (...args) => execFileSync(process.execPath, [script, ...args, dir]);
  run();
  const patched = readFileSync(file, "utf8");
  assert.match(patched, /'off'/);
  run();
  assert.equal(readFileSync(file, "utf8"), patched);
  run("--revert");
  run("--revert");
  assert.equal(readFileSync(file, "utf8"), source);
  assert.throws(() => patchChatEffort(`${ORIGINAL}\n${ORIGINAL}\n`), /唯一/);
  assert.throws(() => patchChatEffort("export const CHAT_MODEL_EFFORTS = []"), /唯一/);
});

test("Aurabot normalizes explicit off and passes it through the reasoning selector", async (t) => {
  const host = process.env.AURABOT_PLUGIN_DIR;
  if (!host || !existsSync(join(host, "src", "chat", "chat-model.js"))) return t.skip("缺少 Aurabot 源码夹具");
  const original = readFileSync(join(host, "src", "chat", "chat-model.js"), "utf8");
  const patched = patchChatEffort(original);
  const { normalizeChatModels, resolveChatModel } = await import("data:text/javascript;base64," + Buffer.from(patched).toString("base64"));
  const { pickReasoningEffort } = await import(pathToFileURL(join(host, "src", "core", "llm.js")));
  const selected = { provider: "fixture", model: "fixture", reasoningEffort: "off" };
  const cfg = { chatModels: { groupDefault: selected, privateDefault: { ...selected, reasoningEffort: "high" } } };
  assert.equal(normalizeChatModels(cfg.chatModels).groupDefault.reasoningEffort, "off");
  const group = resolveChatModel(cfg, { kind: "group", groupId: "101" });
  const priv = resolveChatModel(cfg, { kind: "private", userId: "201" });
  const dsh = { llm: { async resolveModelInfo() { return { reasoning: { efforts: [{ id: "off" }, { id: "high" }], defaultEffort: "high" } }; } } };
  assert.equal(await pickReasoningEffort(dsh, group.provider, group.model, group.reasoningEffort), "off");
  assert.equal(await pickReasoningEffort(dsh, priv.provider, priv.model, priv.reasoningEffort), "high");
});
