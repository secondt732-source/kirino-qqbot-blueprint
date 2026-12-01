import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { registerKirinoSelfie } from "../selfie.mjs";

const DRAFT = "10000000-2000-4000-8000-100000000001";
const owner = { kind: "private", userId: "201", chatId: "private:201" };
const other = { kind: "private", userId: "202", chatId: "private:202" };
const group = { kind: "group", userId: "201", chatId: "group:101" };

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "kirino-selfie-review-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const dataDir = (...parts) => join(dir, ...parts);
  const hooks = new Map();
  const delivered = [];
  const replies = [];
  const options = { ownerQQ: "201", ext: { "kirino-chat": { selfieReferenceVersion: "fixture-v1" } } };
  let tools, didConfirm = true;
  const requests = [];
  registerKirinoSelfie({
    dataDir, config: () => options,
    on: (event, fn) => hooks.set(event, fn), tool: (fn) => { tools = fn; }, defineTool: (tool) => tool,
    async sendSegments(chatId, segments) {
      delivered.push({ chatId, segments });
      return didConfirm ? { message_id: 100 } : null;
    },
    async reply(_msg, text) { replies.push(text); },
  }, {
    idForDraft: () => DRAFT, now: () => 1000,
    async render(_api, request) {
      requests.push(request);
      return { image: Buffer.from("fixture-image"), adapterSha256: "a".repeat(64) };
    },
  });
  return { dataDir, hooks, delivered, replies, requests, options, getTools: (chat) => tools({ chat }),
    failSend: () => { didConfirm = false; } };
}

test("selfies are offered only in owner private chat, and approved previews stay in private module data", async (t) => {
  const f = fixture(t);
  const message = [{ type: "text", text: "来张自拍" }];
  assert.equal(f.hooks.get("prompt")(message, { chat: group, senderId: "201" }), message);
  assert.equal(f.hooks.get("prompt")(message, { chat: owner, senderId: "202" }), message);
  assert.match(f.hooks.get("prompt")(message, { chat: owner, senderId: "201" }).at(-1).text, /AI 生成预览/);
  assert.deepEqual(f.getTools(group), []);
  assert.deepEqual(f.getTools(other), []);
  const [tool] = f.getTools(owner);
  assert.equal((await tool.execute({ scene: "窗边", outfit: "外套", expression: "微笑" })).ok, true);
  assert.equal(f.requests[0].forceKirinoSelfie, true);
  assert.equal(f.delivered[0].chatId, owner.chatId);
  assert.match(f.delivered[0].segments[1].data.text, /AI 生成自拍/);
  assert.equal(existsSync(f.dataDir("selfie-gallery", DRAFT)), false);
  const meta = JSON.parse(readFileSync(f.dataDir("selfie-review", DRAFT, "meta.json")));
  assert.equal(meta.referenceVersion, "fixture-v1");
  assert.equal(meta.adapterSha256, "a".repeat(64));
  assert.equal(statSync(f.dataDir("selfie-review", DRAFT)).mode & 0o777, 0o700);
  const command = "/自拍 收录 " + DRAFT;
  assert.equal(await f.hooks.get("message")({ ...group, text: command }), false);
  assert.equal(await f.hooks.get("message")({ ...owner, text: command }), true);
  assert.equal(existsSync(f.dataDir("selfie-review", DRAFT)), false);
  assert.equal(existsSync(f.dataDir("selfie-gallery", DRAFT, "preview.png")), true);
  assert.equal(await f.hooks.get("message")({ ...owner, text: command }), true);
  assert.match(f.replies.at(-1), /已经收录/);
});

test("an unconfirmed or dry-run selfie cannot be collected", async (t) => {
  const f = fixture(t);
  const [tool] = f.getTools(owner);
  f.options.dryRun = true;
  assert.equal((await tool.execute({})).ok, false);
  assert.equal(f.requests.length, 0);
  f.options.dryRun = false;
  f.failSend();
  assert.equal((await tool.execute({})).ok, false);
  assert.equal(existsSync(f.dataDir("selfie-review", DRAFT)), false);
  assert.equal(await f.hooks.get("message")({ ...owner, text: "/自拍 收录 " + DRAFT }), true);
  assert.equal(existsSync(f.dataDir("selfie-gallery", DRAFT)), false);
});
