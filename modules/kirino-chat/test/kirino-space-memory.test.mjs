import test from "node:test";
import assert from "node:assert/strict";
import {
  applyBridgePushPayload,
  buildBridgePullPayload,
  checkBridgeAccess,
  isLoopbackRemote,
  sanitizeBridgeItem,
  verifyBridgeToken,
} from "../kirino-space-memory.mjs";

const OWNER = "900000001";
const USER_A = "900000002";
const USER_B = "900000003";
const GROUP_1 = "800000001";
const TEST_TOKEN = "bridge-test-token-synthetic-only";

function makeMemoryMock(seed = []) {
  const items = [...seed];
  return {
    items,
    add(entry) {
      items.push({ id: `m_${items.length + 1}`, at: Date.now(), ...entry });
      return { ok: true };
    },
    scopedState() {
      return { items };
    },
  };
}

test("isLoopbackRemote & verifyBridgeToken enforce loopback + constant-time token", () => {
  assert.equal(isLoopbackRemote("127.0.0.1"), true);
  assert.equal(isLoopbackRemote("::1"), true);
  assert.equal(isLoopbackRemote("::ffff:127.0.0.1"), true);
  assert.equal(isLoopbackRemote("10.0.0.2"), false);
  assert.equal(verifyBridgeToken(TEST_TOKEN, TEST_TOKEN), true);
  assert.equal(verifyBridgeToken("wrong-token", TEST_TOKEN), false);
  assert.equal(verifyBridgeToken("", ""), false);
  assert.equal(verifyBridgeToken("short", "short"), false);

  const cfg = { ext: { "kirino-chat": { kirinoSpaceToken: TEST_TOKEN } } };
  assert.equal(checkBridgeAccess({ socket: { remoteAddress: "127.0.0.1" }, headers: { "x-bot-token": TEST_TOKEN } }, cfg, {}).ok, true);
  assert.equal(checkBridgeAccess({ socket: { remoteAddress: "203.0.113.10" }, headers: { "x-bot-token": TEST_TOKEN } }, cfg, {}).status, 403);
  assert.equal(checkBridgeAccess({ socket: { remoteAddress: "127.0.0.1" }, headers: { "x-bot-token": "bad" } }, cfg, {}).status, 401);
  assert.equal(checkBridgeAccess({ socket: { remoteAddress: "127.0.0.1" }, headers: { "x-bot-token": TEST_TOKEN } }, {}, {}).status, 503);
});

test("buildBridgePullPayload strictly isolates owner memory from non-owners and hides group messages", () => {
  const now = Date.now();
  const memoryItems = [
    { id: "1", chatId: `private:${OWNER}`, about: OWNER, text: "哥哥最近准备跑半程马拉松", kind: "fact", source: "said", status: "fact", at: now },
    { id: "2", chatId: `private:${USER_A}`, about: USER_A, text: "甲喜欢抹茶拿铁", kind: "preference", source: "said", status: "fact", at: now },
    { id: "3", chatId: `private:${USER_B}`, about: USER_B, text: "乙不喜欢香菜", kind: "taboo", source: "said", status: "fact", at: now },
    { id: "4", chatId: `group:${GROUP_1}`, about: USER_A, text: "群聊里第三方群友说的话绝不能泄露", kind: "fact", source: "said", status: "fact", at: now },
    { id: "5", chatId: `private:${USER_A}`, about: USER_A, text: "来自小屋回写的记录不应回声", kind: "milestone", source: "kirino-space", status: "fact", tags: ["kirino-space"], at: now },
  ];
  const gists = [
    { chatId: `private:${OWNER}`, about: OWNER, text: "和哥哥聊了马拉松计划", at: now },
    { chatId: `private:${USER_A}`, about: USER_A, text: "和甲聊了抹茶甜点", at: now },
    { chatId: `group:${GROUP_1}`, about: "", text: "群聊摘要不能泄漏到小屋", at: now },
  ];
  const ownerMemory = {
    milestones: [{ title: "第一次和哥哥通宵追梅露露", at: now }],
    concerns: [{ text: "提醒哥哥别熬夜赶稿", at: now }],
  };

  // Non-owner USER_A can ONLY see USER_A's own private memory, never OWNER or USER_B or group chat
  const resA = buildBridgePullPayload({ qq: USER_A, ownerQQ: OWNER, memoryItems, gists, ownerMemory, nowMs: now });
  assert.equal(resA.ok, true);
  assert.equal(resA.isOwner, false);
  const textsA = resA.items.map((x) => x.text).join("|");
  assert.match(textsA, /抹茶拿铁/);
  assert.doesNotMatch(textsA, /半程马拉松|乙不喜欢香菜|第三方群友|梅露露|熬夜赶稿|回声/);
  assert.deepEqual(resA.recentSummary.map((g) => g.text), ["和甲聊了抹茶甜点"]);

  // Owner sees owner private memory + owner-memory handbook, never USER_A/USER_B/group
  const resOwner = buildBridgePullPayload({ qq: OWNER, ownerQQ: OWNER, memoryItems, gists, ownerMemory, nowMs: now });
  assert.equal(resOwner.ok, true);
  assert.equal(resOwner.isOwner, true);
  const textsO = resOwner.items.map((x) => x.text).join("|");
  assert.match(textsO, /半程马拉松/);
  assert.match(textsO, /梅露露/);
  assert.match(textsO, /熬夜赶稿/);
  assert.doesNotMatch(textsO, /抹茶拿铁|乙不喜欢香菜|第三方群友/);
  assert.deepEqual(resOwner.recentSummary.map((g) => g.text), ["和哥哥聊了马拉松计划"]);
});

test("applyBridgePushPayload deduplicates idempotency keys, blocks echo, and sanitizes PII", () => {
  const memory = makeMemoryMock();
  const ledger = { seenKeys: {}, seenHashes: {} };
  const now = Date.now();

  const first = applyBridgePushPayload({
    payload: {
      qq: USER_A,
      idempotencyKey: "space-feed-20261231-pudding",
      source: "kirino-space",
      items: [
        { kind: "milestone", text: "在小屋投喂了草莓布丁" },
        { kind: "fact", text: "我的手机号是13800138000", source: "kirino-space" },
        { kind: "fact", text: "qq bridge echo should drop", source: "qq-bridge" },
      ],
    },
    ownerQQ: OWNER,
    memory,
    ledger,
    existingItems: memory.items,
    nowMs: now,
  });
  assert.equal(first.ok, true);
  assert.equal(first.written, 1);
  assert.equal(first.skipped, 2);
  assert.equal(memory.items.length, 1);
  assert.equal(memory.items[0].chatId, `private:${USER_A}`);
  assert.equal(memory.items[0].scope, `private:${USER_A}`);

  // Replay same idempotencyKey -> deduped
  const replay = applyBridgePushPayload({
    payload: {
      qq: USER_A,
      idempotencyKey: "space-feed-20261231-pudding",
      items: [{ kind: "milestone", text: "在小屋投喂了草莓布丁" }],
    },
    ownerQQ: OWNER,
    memory,
    ledger,
    existingItems: memory.items,
    nowMs: now,
  });
  assert.equal(replay.deduped, true);
  assert.equal(replay.written, 0);
  assert.equal(memory.items.length, 1);

  // Different idempotencyKey, same normalized content -> still deduped
  const dupContent = applyBridgePushPayload({
    payload: {
      qq: USER_A,
      idempotencyKey: "space-feed-20261231-pudding-v2",
      items: [{ kind: "milestone", text: "在小屋投喂了草莓布丁！" }],
    },
    ownerQQ: OWNER,
    memory,
    ledger,
    existingItems: memory.items,
    nowMs: now,
  });
  assert.equal(dupContent.written, 0);
  assert.equal(memory.items.length, 1);

  // Echo payload source blocked
  const echo = applyBridgePushPayload({
    payload: {
      qq: USER_A,
      idempotencyKey: "echo-attempt-1234",
      source: "qq-bridge",
      items: [{ kind: "fact", text: "不应回写的文本" }],
    },
    ownerQQ: OWNER,
    memory,
    ledger,
    existingItems: memory.items,
    nowMs: now,
  });
  assert.equal(echo.written, 0);
  assert.equal(echo.reason, "echo_blocked");
  assert.equal(sanitizeBridgeItem({ kind: "fact", text: "sk-1234567890abcdefghijklmnop" }), null);
});

test("opted-out or frozen private scope blocks both pull and push", () => {
  const store = {
    control: (scope) => (scope === `private:${USER_A}` ? { profileOptedOutAt: 123 } : {}),
    entries: () => ({ likes: ["抹茶"] }),
    blockedText: () => false,
  };
  const now = Date.now();
  const pull = buildBridgePullPayload({
    qq: USER_A,
    ownerQQ: OWNER,
    memoryItems: [{ id: "1", chatId: `private:${USER_A}`, about: USER_A, text: "私密喜欢抹茶", kind: "preference", source: "said", status: "fact", at: now }],
    store,
    nowMs: now,
  });
  assert.equal(pull.items.length, 0);
  assert.equal(pull.skipped, "opted_out_or_frozen");

  const memory = makeMemoryMock();
  const push = applyBridgePushPayload({
    payload: { qq: USER_A, idempotencyKey: "opt-out-push-1", items: [{ kind: "milestone", text: "不应写入" }] },
    ownerQQ: OWNER,
    memory,
    store,
    ledger: { seenKeys: {}, seenHashes: {} },
    nowMs: now,
  });
  assert.equal(push.written, 0);
  assert.equal(push.reason, "opted_out_or_frozen");
  assert.equal(memory.items.length, 0);
});
