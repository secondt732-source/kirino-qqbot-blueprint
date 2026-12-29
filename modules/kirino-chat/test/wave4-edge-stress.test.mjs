import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import memoryModule from "../../memory/index.mjs";
import { cleanAiFlavor, downshiftBrotherAddress, inspectAiFlavor, registerDeAi, softenDailyPunctuation } from "../deai.mjs";
import { cleanFinalReply, guardReplyItems } from "../final-reply-guard.mjs";
import { registerGroupEq, staggerMorningSpeakups } from "../group-eq.mjs";
import { smartBubbleLimit } from "../index.mjs";
import { PACK_LIMIT, registerMemoryPack } from "../memory-pack.mjs";
import { memberScope, memoryMetadata } from "../memory-scope.mjs";
import { createProfileStore } from "../profile-learner.mjs";
import { registerRelationship } from "../relationship.mjs";
import { askLite, askLiteJson, resetLiteCircuit } from "../sf-lite.mjs";
import { eligibleVoiceText } from "../voice-replies.mjs";

const GROUP_A = "group:101";
const GROUP_B = "group:102";
const GROUP_C = "group:103";
const UID = "201";
const OWNER = "202";
const SCOPE_A = `${GROUP_A}:user:${UID}`;
const SCOPE_B = `${GROUP_B}:user:${UID}`;
const T0 = Date.parse("2026-12-27T10:00:00+08:00");
const TODAY = "2026-12-27";

function fact(id, chatId, text, about = UID, at = T0 - 3000, extra = {}) {
  return { id, chatId, about, text, at, saidAt: at, source: "auto", ...extra };
}

function createMemoryFixture(t, rows = []) {
  const root = mkdtempSync(join(tmpdir(), "kirino-wave4-mem-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = join(root, "modules-data", "kirino-chat");
  mkdirSync(dir, { recursive: true });
  const hooks = new Map();
  const db = new DatabaseSync(join(root, "memory.sqlite"));
  t.after(() => db.close());
  db.exec("create table items (id text primary key, json text not null); create table kv (json text)");
  const save = (state) => {
    const put = db.prepare("insert into items values (?, ?)");
    db.exec("begin; delete from items; delete from kv");
    for (const row of state.items) put.run(row.id, JSON.stringify(row));
    db.prepare("insert into kv values (?)").run(JSON.stringify({ ...state, items: undefined }));
    db.exec("commit");
  };
  const load = () => ({
    ...JSON.parse(db.prepare("select json from kv").get().json),
    items: db.prepare("select json from items").all().map(({ json }) => JSON.parse(json)),
  });
  save({ items: rows });
  let time = T0;
  const now = () => time;
  let memory;
  const config = {
    enabled: true,
    ownerQQ: OWNER,
    botQQ: "203",
    allow: { groups: ["101", "102", "103"] },
    memory: { enabled: true },
    ext: { "kirino-chat": { humanTurnV2Enabled: true } },
  };
  const api = {
    config: () => config,
    dataDir: (...parts) => join(dir, ...parts),
    core: { hub: { chatLogOf: () => [] } },
    log: { warn() {}, info() {} },
    route() {},
    on: (event, fn) => hooks.set(event, [...(hooks.get(event) || []), fn]),
    context() {},
    onDispose() {},
    every() {},
    later() {},
    use: (id) => id === "memory" ? memory : null,
    lib: (name) => name.includes("memory-store")
      ? { createMemoryStorage: () => ({ load, save, close() {} }) }
      : { default: { setup: () => ({}) } },
  };
  memory = memoryModule.setup(api);
  return { api, hooks, dir, now, memory, config, advance: (ms) => { time += ms; } };
}

function attachMemoryPack(f, options = {}) {
  const store = createProfileStore(join(f.dir, "profiles.json"), f.now);
  const relationship = registerRelationship(f.api);
  const empty = { query: () => [], view: () => null, forget() {} };
  const pack = registerMemoryPack(f.api, { store, relationship, bond: empty, lore: empty, slang: empty, now: f.now, ...options });
  let mid = 0;
  const prompt = async (chatId, queryText, userId = UID) => {
    const info = {
      groupTurn: chatId.startsWith("group:")
        ? { triggers: [{ mid: String(++mid), uid: userId, t: f.now(), text: queryText }] }
        : { source: "private-reply", receivedAt: f.now() },
      senderId: userId,
      queryText,
      chat: { kind: chatId.split(":")[0], chatId, userId },
    };
    const parts = await f.hooks.get("prompt").at(-1)([{ type: "text", text: queryText }], info);
    return {
      groupTurn: info.groupTurn,
      block: parts.find((p) => p.text.startsWith("【记忆资料"))?.text || "",
      injected: parts.slice(0, -1).map((p) => p.text).join("\n"),
      all: parts.map((p) => p.text).join("\n"),
      tier: pack.getTier(info),
    };
  };
  const replyFilter = (text, chatId, groupTurn) => f.hooks.get("reply").at(-1)(text, { chatId, groupTurn });
  const confirmOut = (chatId, groupTurn, continuityConfirmedText) => {
    for (const fn of f.hooks.get("activity") || []) fn({ kind: "out", chatId, confirmed: true,
      groupTurn, answeredUids: [UID], continuityConfirmedText });
  };
  return { store, pack, prompt, replyFilter, confirmOut };
}

function setupGroupEq(t, { humanTurnV2Enabled = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), "kirino-wave4-eq-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dataDirRoot = join(root, "modules-data", "kirino-chat");
  mkdirSync(dataDirRoot, { recursive: true });
  const speakupFile = join(root, "speakup.json");
  const hooks = new Map();
  const routes = new Map();
  const logs = [];
  const config = { ext: { "kirino-chat": { humanTurnV2Enabled } } };
  const api = {
    config: () => config,
    dataDir: (...parts) => join(dataDirRoot, ...parts),
    on: (name, fn) => hooks.set(name, fn),
    context() {},
    rule() {},
    route: (path, fn) => routes.set(path, fn),
    log: { info: (m) => logs.push(m), warn: (m) => logs.push(m) },
  };
  registerGroupEq(api);
  return { root, speakupFile, hooks, routes, logs, config };
}

function setupLiteEnv(t, apiKey = "test-key") {
  resetLiteCircuit();
  const root = mkdtempSync(join(tmpdir(), "kirino-wave4-lite-"));
  t.after(() => {
    resetLiteCircuit();
    rmSync(root, { recursive: true, force: true });
  });
  mkdirSync(join(root, "local"), { recursive: true });
  if (apiKey) {
    writeFileSync(join(root, "local", "siliconflow-tts.json"), JSON.stringify({ apiKey }), "utf8");
  }
  const warnings = [];
  const api = {
    dataDir: (...p) => join(root, "modules-data", "kirino-chat", ...p),
    log: { warn: (m) => warnings.push(m) },
  };
  return { root, api, warnings };
}

async function withMockedClockAndFetch(clockRef, fetchImpl, fn) {
  const prevNow = Date.now;
  const prevFetch = globalThis.fetch;
  Date.now = () => clockRef.now;
  globalThis.fetch = fetchImpl;
  try {
    return await fn();
  } finally {
    Date.now = prevNow;
    globalThis.fetch = prevFetch;
  }
}

// ---------------------------------------------------------------------------
// 1. 多群并发作用域记忆隔离（防串群泄露）
// ---------------------------------------------------------------------------

test("wave4: concurrent multi-group and owner-private prompts keep scopes, taboos, reminders, and tiers strictly isolated", async (t) => {
  const f = createMemoryFixture(t, [
    fact("a1", GROUP_A, "甲群独有动画线索"),
    fact("b1", GROUP_B, "乙群独有棋局记录"),
    fact("o1", `private:${OWNER}`, "主人私聊秘密手账", OWNER),
  ]);
  let releaseEmbed;
  const embedGate = new Promise((resolve) => { releaseEmbed = resolve; });
  const embedInputs = [];
  const { store, pack, prompt, replyFilter, confirmOut } = attachMemoryPack(f, {
    embed: async (texts) => {
      embedInputs.push([...texts]);
      await embedGate;
      return texts.map(() => [1, 0]);
    },
  });
  store.update(SCOPE_A, {
    taboos: ["别提旧黑历史"],
    promises: [{ due: TODAY, text: "甲群今天发图约定" }],
  });
  store.update(SCOPE_B, {
    promises: [{ due: TODAY, text: "乙群今天复盘约定" }],
  });

  const pA = prompt(GROUP_A, "甲群独有动画线索", UID);
  const pB = prompt(GROUP_B, "乙群独有棋局记录", UID);
  const pOwnerGroup = prompt(GROUP_A, "主人私聊秘密手账", OWNER);
  const pOwnerPrivate = prompt(`private:${OWNER}`, "主人私聊秘密手账", OWNER);
  await Promise.resolve();
  releaseEmbed();

  const [rA, rB, rOwnerGroup, rOwnerPrivate] = await Promise.all([pA, pB, pOwnerGroup, pOwnerPrivate]);

  // Strict scope isolation across all 4 concurrent responses
  assert.match(rA.block, /甲群独有动画线索/);
  assert.match(rA.block, /旧黑历史/);
  assert.match(rA.block, /甲群今天发图约定/);
  assert.doesNotMatch(rA.all, /乙群独有棋局记录|乙群今天复盘约定|主人私聊秘密手账/);

  assert.match(rB.block, /乙群独有棋局记录/);
  assert.match(rB.block, /乙群今天复盘约定/);
  assert.doesNotMatch(rB.all, /甲群独有动画线索|旧黑历史|甲群今天发图约定|主人私聊秘密手账/);

  assert.equal(rOwnerGroup.tier, "L0");
  assert.doesNotMatch(rOwnerGroup.injected, /主人私聊秘密手账|乙群独有棋局记录|甲群独有动画线索|旧黑历史/);

  assert.equal(rOwnerPrivate.tier, "L3");
  assert.match(rOwnerPrivate.block, /主人私聊秘密手账/);
  assert.doesNotMatch(rOwnerPrivate.injected, /甲群独有动画线索|乙群独有棋局记录|旧黑历史/);

  // Only the first request entered embed and saw only its own group's text
  assert.equal(embedInputs.length, 1);
  assert.doesNotMatch(embedInputs[0].join(" "), /乙群独有棋局记录|主人私聊秘密手账/);
  assert.equal(pack.status().metrics.vectorBusyRounds, 2);
  assert.equal(pack.status().metrics.lexicalFallbackRounds, 2);
  assert.equal(pack.status().metrics.vectorSkippedRounds, 1);

  // Taboo reply filter follows the correct turn even when two group members respond concurrently.
  assert.equal(replyFilter("哈哈旧黑历史真好玩", GROUP_A, rA.groupTurn), "换个话题聊吧");
  assert.equal(replyFilter("哈哈旧黑历史真好玩", GROUP_B, rB.groupTurn), "哈哈旧黑历史真好玩");
  assert.equal(replyFilter("哈哈旧黑历史真好玩", GROUP_C, rA.groupTurn), "哈哈旧黑历史真好玩");

  // Confirming outbound message in GROUP_A only commits GROUP_A reminders for the rest of the day.
  // GROUP_B remains unconfirmed (180s in-flight dedup), then re-appears once 180s expires.
  confirmOut(GROUP_A, rA.groupTurn, "甲群今天发图约定");
  const rA2 = await prompt(GROUP_A, "随便聊聊", UID);
  const rB2 = await prompt(GROUP_B, "随便聊聊", UID);
  assert.doesNotMatch(rA2.block, /甲群今天发图约定/);
  assert.doesNotMatch(rB2.block, /乙群今天复盘约定/);
  f.advance(181_000);
  const rA3 = await prompt(GROUP_A, "随便聊聊", UID);
  const rB3AfterExpiry = await prompt(GROUP_B, "随便聊聊", UID);
  assert.doesNotMatch(rA3.block, /甲群今天发图约定/);
  assert.match(rB3AfterExpiry.block, /乙群今天复盘约定/);

  // After embed finishes, vectorBusy is released (pA, rA2, rB2 each embedded only their own missing texts)
  const callsBeforeNow = embedInputs.length;
  assert.ok(callsBeforeNow >= 2);
  // Unconfirmed GROUP_B prompt does NOT burn the 2h fact cooldown; confirming GROUP_B commits it.
  const rB3BeforeConfirm = await prompt(GROUP_B, "乙群独有棋局记录", UID);
  assert.equal(embedInputs.length, callsBeforeNow); // cached hit, no redundant embed call
  assert.match(rB3BeforeConfirm.block, /乙群独有棋局记录/);
  confirmOut(GROUP_B, rB3BeforeConfirm.groupTurn, "乙群独有棋局记录");
  const rB3Now = await prompt(GROUP_B, "乙群独有棋局记录", UID);
  assert.doesNotMatch(rB3Now.block, /乙群独有棋局记录/); // Now within 2h fact cooldown after confirmed delivery
  f.advance(2 * 3600_000 + 1);
  const rB3AfterCooldown = await prompt(GROUP_B, "乙群独有棋局记录", UID);
  assert.match(rB3AfterCooldown.block, /乙群独有棋局记录/);
});

test("wave4: dropCooldown during in-flight embedding discards stale vector results without leaking cache", async (t) => {
  const f = createMemoryFixture(t, [fact("a1", GROUP_A, "甲群模型展"), fact("b1", GROUP_B, "乙群读书会")]);
  let resolveFirst;
  const firstGate = new Promise((resolve) => { resolveFirst = resolve; });
  let embedCalls = 0;
  const { pack, prompt } = attachMemoryPack(f, {
    embed: async (texts) => {
      embedCalls++;
      if (embedCalls === 1) await firstGate;
      return texts.map(() => [1, 0]);
    },
  });

  const pendingA = prompt(GROUP_A, "甲群模型展", UID);
  await Promise.resolve();
  // Drop cooldown mid-flight -> increments cacheGeneration
  pack.dropCooldown(SCOPE_A);
  resolveFirst();
  const resA = await pendingA;
  assert.doesNotMatch(resA.block, /甲群模型展/); // A forgotten turn cannot reappear through lexical fallback.

  // Next request in GROUP_B must re-embed cleanly and see only GROUP_B
  const resB = await prompt(GROUP_B, "乙群读书会", UID);
  assert.equal(embedCalls, 2);
  assert.match(resB.block, /乙群读书会/);
  assert.doesNotMatch(resB.all, /甲群模型展/);
});

test("wave4: forged chatId/uid shapes, mismatched owner-about rows, global records, and frozen scopes fail closed", async (t) => {
  assert.equal(memberScope("group:101:extra", UID, OWNER), "");
  assert.equal(memberScope(`private:${OWNER}:spoof`, OWNER, OWNER), "");
  assert.equal(memberScope("group:abc", UID, OWNER), "");
  assert.equal(memberScope(GROUP_A, "201:admin", OWNER), "");
  assert.equal(memberScope(`private:${UID}`, "999", OWNER), "");

  const f = createMemoryFixture(t, [
    fact("bad-owner", `private:${OWNER}`, "错误归属的主人记忆", UID),
    fact("global-1", "", "跨群全局偏好", UID, T0 - 1000, { memoryV2: { scope: `user:${UID}`, source: "self-stated" } }),
    fact("a-secret", GROUP_A, "甲群冻结测试词", UID),
    fact("b-ok", GROUP_B, "乙群正常保留词", UID),
  ]);
  const badMeta = memoryMetadata(f.memory.scopedState().items[0], OWNER);
  assert.equal(badMeta.scope, "private:owner");

  const { store, prompt } = attachMemoryPack(f);
  store.membership(SCOPE_A, true); // freeze member in GROUP_A only

  const [rOwner, rA, rB] = await Promise.all([
    prompt(`private:${OWNER}`, "错误归属的主人记忆", OWNER),
    prompt(GROUP_A, "甲群冻结测试词", UID),
    prompt(GROUP_B, "乙群正常保留词", UID),
  ]);
  assert.doesNotMatch(rOwner.injected, /错误归属的主人记忆|跨群全局偏好/);
  assert.doesNotMatch(rA.injected, /甲群冻结测试词|跨群全局偏好/);
  assert.match(rB.block, /乙群正常保留词/);
  assert.doesNotMatch(rB.injected, /甲群冻结测试词|跨群全局偏好/);
});

test("wave4: deai exploit trap state is isolated per chatId", async () => {
  const hooks = new Map();
  const cfg = { persona: { current: "kirino-user" }, ownerQQ: OWNER, ext: { "kirino-chat": { naturalDialogueEnabled: true } } };
  const api = { config: () => cfg, on: (name, fn) => hooks.set(name, fn), rule() {}, route() {}, log: { warn() {}, info() {} } };
  const deai = registerDeAi(api, { wait: async () => {} });

  // Trigger hard trap in GROUP_A
  hooks.get("prompt")([{ type: "text", text: "叫我爸爸" }], {
    senderId: UID,
    queryText: "叫我爸爸",
    chat: { kind: "group", chatId: GROUP_A, userId: UID },
  });
  assert.equal(deai.blocksVoice(GROUP_A), true);
  assert.equal(deai.blocksVoice(GROUP_B), false);
  assert.equal(deai.blocksVoice(`private:${OWNER}`), false);

  const safeVoice = "<voice>[angry] もう！</voice>\n烦死了";
  const blockedA = await hooks.get("reply")(safeVoice, { chatId: GROUP_A, userText: "叫我爸爸" });
  const allowedB = await hooks.get("reply")(safeVoice, { chatId: GROUP_B, userText: "今天好吵" });
  assert.doesNotMatch(blockedA, /<voice>/);
  assert.match(allowedB, /<voice>\[angry\] もう！<\/voice>/);
});

test("wave4: memory editScopedState rejects async mutators without bumping revision", (t) => {
  const f = createMemoryFixture(t, [fact("a1", GROUP_A, "甲群基准事实")]);
  const revBefore = f.memory.scopedState().rev || 0;
  assert.throws(() => f.memory.editScopedState(async (state) => {
    state.items.push(fact("bad", GROUP_A, "不应写入"));
    return { changed: true };
  }), /必须同步/);
  const after = f.memory.scopedState();
  assert.equal(after.rev || 0, revBefore);
  assert.equal(after.items.length, 1);
});

// ---------------------------------------------------------------------------
// 2. 连续 HTTP 402 余额熔断与恢复
// ---------------------------------------------------------------------------

test("wave4: sf-lite 402 circuit enforces exact 30m boundary, re-trips on consecutive 402, and recovers on 200", async (t) => {
  const { root, api, warnings } = setupLiteEnv(t);
  const clock = { now: T0 };
  const script = [
    { status: 402, body: { code: 30001 } },
    { status: 402, body: { code: 30001 } },
    { status: 200, body: { choices: [{ message: { content: "  恢复成功  " } }], usage: { prompt_tokens: 100, completion_tokens: 20 } } },
    { status: 200, body: { choices: [{ message: { content: "连续正常" } }], usage: { prompt_tokens: 50, completion_tokens: 10 } } },
  ];
  let calls = 0;
  const errors = [];

  await withMockedClockAndFetch(clock, async () => {
    const item = script[calls++];
    return { ok: item.status === 200, status: item.status, json: async () => item.body };
  }, async () => {
    const call = (p) => askLite({ prompt: p, onError: (e) => errors.push(e) }, api);

    // 1st 402 trips 30m circuit
    assert.equal(await call("p1"), null);
    assert.equal(calls, 1);
    assert.equal(warnings.length, 1);

    // Repeated attempts strictly before t0 + 30m are short-circuited
    for (const offset of [0, 10 * 60_000, 30 * 60_000 - 1]) {
      clock.now = T0 + offset;
      assert.equal(await call("blocked"), null);
    }
    assert.equal(calls, 1);

    // Exact boundary t0 + 30m lets one probe through; 2nd consecutive 402 re-trips to t0 + 60m
    clock.now = T0 + 30 * 60_000;
    assert.equal(await call("probe-402-again"), null);
    assert.equal(calls, 2);
    assert.equal(warnings.length, 2);

    // Still blocked 1s later and at t0 + 60m - 1ms
    clock.now = T0 + 30 * 60_000 + 1000;
    assert.equal(await call("blocked-2"), null);
    clock.now = T0 + 60 * 60_000 - 1;
    assert.equal(await call("blocked-3"), null);
    assert.equal(calls, 2);

    // Exact boundary t0 + 60m recovers on HTTP 200 and writes ledger
    clock.now = T0 + 60 * 60_000;
    assert.equal(await call("probe-recover"), "恢复成功");
    assert.equal(calls, 3);

    // Immediate next request works without delay
    clock.now = T0 + 60 * 60_000 + 1000;
    assert.equal(await call("after-recover"), "连续正常");
    assert.equal(calls, 4);
  });

  assert.deepEqual(errors, ["balance", "balance", "balance", "balance", "balance", "balance", "balance"]);
  const ledgerLines = readFileSync(join(root, "modules-data", "api-wallet", "ledger.jsonl"), "utf8").trim().split("\n");
  assert.equal(ledgerLines.length, 2);
  assert.equal(JSON.parse(ledgerLines[0]).units, 120);
});

test("wave4: sf-lite handles concurrent 402 burst, non-402 errors without tripping breaker, missing key, and askLiteJson", async (t) => {
  const { api } = setupLiteEnv(t);
  const clock = { now: T0 };
  let calls = 0;
  let handler = async () => ({ ok: false, status: 402, json: async () => ({ code: 30001 }) });

  await withMockedClockAndFetch(clock, (...args) => { calls++; return handler(...args); }, async () => {
    // 3 concurrent calls fired before breaker flips settle cleanly; 4th is blocked
    const burstErrs = [];
    const burst = await Promise.all([1, 2, 3].map((i) => askLite({ prompt: `b${i}`, onError: (e) => burstErrs.push(e) }, api)));
    assert.deepEqual(burst, [null, null, null]);
    assert.deepEqual(burstErrs, ["balance", "balance", "balance"]);
    assert.equal(calls, 3);

    const openErrs = [];
    assert.equal(await askLiteJson({ prompt: "json-blocked", onError: (e) => openErrs.push(e) }, api), null);
    assert.deepEqual(openErrs, ["balance"]);
    assert.equal(calls, 3);

    // Advance past 30m: 429, 500, timeout, transport must NOT re-trip 402 breaker
    clock.now = T0 + 30 * 60_000;
    const seq = [
      { kind: "status", code: 429, expect: "rateLimit" },
      { kind: "status", code: 500, expect: "http" },
      { kind: "throw", err: Object.assign(new Error("timed out"), { name: "TimeoutError" }), expect: "timeout" },
      { kind: "throw", err: new Error("socket reset"), expect: "transport" },
    ];
    for (const step of seq) {
      const got = [];
      handler = async () => {
        if (step.kind === "throw") throw step.err;
        return { ok: false, status: step.code, json: async () => ({}) };
      };
      assert.equal(await askLite({ prompt: step.expect, onError: (e) => got.push(e) }, api), null);
      assert.deepEqual(got, [step.expect]);
    }
    assert.equal(calls, 7);

    // askLiteJson fenced JSON recovery and malformed JSON error
    handler = async () => ({
      ok: true,
      status: 200,
      json: async () => ({ choices: [{ message: { content: "```json\n{\"ok\":true,\"n\":2}\n```" } }], usage: {} }),
    });
    assert.deepEqual(await askLiteJson({ prompt: "ok-json" }, api), { ok: true, n: 2 });

    const fmtErrs = [];
    handler = async () => ({
      ok: true,
      status: 200,
      json: async () => ({ choices: [{ message: { content: "纯文字不是JSON" } }], usage: {} }),
    });
    assert.equal(await askLiteJson({ prompt: "bad-json", onError: (e) => fmtErrs.push(e) }, api), null);
    assert.deepEqual(fmtErrs, ["format"]);
  });

  // Missing key returns configuration error with zero fetch calls
  const noKey = setupLiteEnv(t, "");
  let noKeyCalls = 0;
  const noKeyErrs = [];
  await withMockedClockAndFetch(clock, async () => { noKeyCalls++; throw new Error("should not call"); }, async () => {
    assert.equal(await askLite({ prompt: "x", onError: (e) => noKeyErrs.push(e) }, noKey.api), null);
  });
  assert.equal(noKeyCalls, 0);
  assert.deepEqual(noKeyErrs, ["configuration"]);
});

// ---------------------------------------------------------------------------
// 3. 早间 08:00 主动搭话错峰与冷场 +6h 退避边界
// ---------------------------------------------------------------------------

test("wave4: staggerMorningSpeakups enforces 08:15 boundary, 6-group jitter spacing, UTC day rollover, and malformed-file safety", (t) => {
  const { speakupFile } = setupGroupEq(t);
  const at0800 = Date.parse("2026-12-27T08:00:00+08:00");
  const beforeCut = Date.parse("2026-12-27T08:14:59.999+08:00");
  const cutPoint = Date.parse("2026-12-27T08:15:00.000+08:00");
  const at0900 = Date.parse("2026-12-27T09:00:00+08:00");

  // Missing file and invalid JSON never throw
  assert.equal(staggerMorningSpeakups(join(speakupFile + ".missing"), beforeCut), 0);
  writeFileSync(speakupFile, "{bad-json", "utf8");
  assert.equal(staggerMorningSpeakups(speakupFile, beforeCut), 0);
  writeFileSync(speakupFile, JSON.stringify({ groups: { "101": { nextAt: at0800 }, "102": { nextAt: "invalid" } } }), "utf8");
  assert.equal(staggerMorningSpeakups(speakupFile, beforeCut), 0); // <2 valid clustered groups

  // 6 clustered groups + 1 already after 08:15
  writeFileSync(speakupFile, JSON.stringify({
    groups: {
      "106": { nextAt: at0800 },
      "102": { nextAt: at0800 },
      "104": { nextAt: at0800 },
      "101": { nextAt: at0800 },
      "105": { nextAt: at0800 },
      "103": { nextAt: at0800 },
      "107": { nextAt: at0900 },
    },
  }), "utf8");

  // Exact 08:15:00 and 09:00:00 are no-ops
  assert.equal(staggerMorningSpeakups(speakupFile, cutPoint, () => 0), 0);
  assert.equal(staggerMorningSpeakups(speakupFile, at0900, () => 0), 0);

  // At 08:14:59.999 with max random jitter, all 6 move cleanly with >=9m gaps
  assert.equal(staggerMorningSpeakups(speakupFile, beforeCut, () => 0.9999), 6);
  const moved = JSON.parse(readFileSync(speakupFile, "utf8")).groups;
  const ids = ["101", "102", "103", "104", "105", "106"];
  for (let i = 0; i < ids.length; i++) {
    assert.equal(moved[ids[i]].nextAt, cutPoint + (i * 22 + 13) * 60_000);
    if (i > 0) assert.ok(moved[ids[i]].nextAt - moved[ids[i - 1]].nextAt >= 9 * 60_000);
  }
  assert.equal(moved["107"].nextAt, at0900);

  // Running again immediately is idempotent
  assert.equal(staggerMorningSpeakups(speakupFile, beforeCut, () => 0), 0);

  // UTC previous day (2026-12-26T23:00:00Z == 2026-12-27T07:00:00+08:00) anchors to Beijing day 2026-12-27 08:15
  writeFileSync(speakupFile, JSON.stringify({ groups: { "101": { nextAt: at0800 }, "102": { nextAt: at0800 } } }), "utf8");
  const at0700Bjt = Date.parse("2026-12-26T23:00:00.000Z");
  assert.equal(staggerMorningSpeakups(speakupFile, at0700Bjt, () => 0), 2);
  const utcCheck = JSON.parse(readFileSync(speakupFile, "utf8")).groups;
  assert.equal(utcCheck["101"].nextAt, cutPoint);
  assert.equal(utcCheck["102"].nextAt, cutPoint + 22 * 60_000);
});

test("wave4: group-eq enforces +6h cold-room backoff, private +6h/+12h, unconfirmed guard, and humanTurnV2 reset window", async (t) => {
  const { speakupFile, hooks, routes } = setupGroupEq(t, { humanTurnV2Enabled: true });
  const activity = hooks.get("activity");
  const decide = hooks.get("group/decide");
  const status = routes.get("/eq/status");
  const clock = { now: T0 };

  writeFileSync(speakupFile, JSON.stringify({
    nextAt: T0 - 1000,
    groups: {
      "101": { nextAt: T0 - 1000 },
      "102": { nextAt: T0 + 10 * 3600_000 },
      "103": { nextAt: T0 - 1000 },
    },
  }), "utf8");

  await withMockedClockAndFetch(clock, async () => { throw new Error("no network"); }, async () => {
    // Unconfirmed speakups never increment or back off
    activity({ chatId: GROUP_A, kind: "out", source: "speakup", confirmed: false });
    activity({ chatId: GROUP_A, kind: "out", source: "speakup", confirmed: 0 });
    assert.equal(status().ignoredSpeakups[GROUP_A], undefined);

    // 1st confirmed ignored speakup -> no backoff
    activity({ chatId: GROUP_A, kind: "out", source: "speakup", confirmed: true });
    assert.equal(status().ignoredSpeakups[GROUP_A], 1);
    assert.equal(JSON.parse(readFileSync(speakupFile, "utf8")).groups["101"].nextAt, T0 - 1000);

    // 2nd confirmed ignored speakup -> exact +6h backoff; GROUP_C untouched
    clock.now = T0 + 5000;
    activity({ chatId: GROUP_A, kind: "out", source: "speakup" });
    assert.equal(status().ignoredSpeakups[GROUP_A], 2);
    const afterA = JSON.parse(readFileSync(speakupFile, "utf8")).groups;
    assert.equal(afterA["101"].nextAt, clock.now + 6 * 3600_000);
    assert.equal(afterA["103"].nextAt, T0 - 1000);

    // Group with nextAt already +10h in the future must NOT shrink to +6h
    activity({ chatId: GROUP_B, kind: "out", source: "speakup" });
    activity({ chatId: GROUP_B, kind: "out", source: "speakup" });
    assert.equal(JSON.parse(readFileSync(speakupFile, "utf8")).groups["102"].nextAt, T0 + 10 * 3600_000);

    // humanTurnV2Enabled: ordinary group inbound does NOT reset ignoredSpeakups
    activity({ chatId: GROUP_A, kind: "in" });
    assert.equal(status().ignoredSpeakups[GROUP_A], 2);

    // Explicit direct turn outside 180s, before sentAt, or @-ing others must NOT reset
    const sentAt = clock.now;
    decide({ reply: true }, { msg: { groupId: "101", text: "hi" }, explicit: true, now: sentAt + 180_001 });
    decide({ reply: true }, { msg: { groupId: "101", text: "hi" }, explicit: true, now: sentAt - 1 });
    decide({ reply: true }, { msg: { groupId: "101", text: "hi", atOthers: true }, explicit: true, now: sentAt + 1000 });
    assert.equal(status().ignoredSpeakups[GROUP_A], 2);

    // Explicit direct turn at exact +180s boundary resets to 0
    decide({ reply: true }, { msg: { groupId: "101", text: "hi" }, explicit: true, now: sentAt + 180_000 });
    assert.equal(status().ignoredSpeakups[GROUP_A], 0);

    // Private chat: 1st = no backoff, 2nd = +6h, 3rd = +12h, inbound resets even under humanTurnV2Enabled
    const priv = `private:${UID}`;
    activity({ chatId: priv, kind: "out", source: "speakup" });
    assert.equal(JSON.parse(readFileSync(speakupFile, "utf8")).nextAt, T0 - 1000);
    activity({ chatId: priv, kind: "out", source: "speakup" });
    assert.equal(JSON.parse(readFileSync(speakupFile, "utf8")).nextAt, clock.now + 6 * 3600_000);
    activity({ chatId: priv, kind: "out", source: "speakup" });
    assert.equal(JSON.parse(readFileSync(speakupFile, "utf8")).nextAt, clock.now + 12 * 3600_000);
    activity({ chatId: priv, kind: "in" });
    assert.equal(status().ignoredSpeakups[priv], 0);
  });
});

// ---------------------------------------------------------------------------
// 4. 超长消息 / 空消息 / 纯表情包输入
// ---------------------------------------------------------------------------

test("wave4: empty, whitespace, non-string, pure sticker/emoji, and oversized inputs are handled safely across layers", async (t) => {
  // cleanAiFlavor empty/whitespace/pure-blacklist/pure-face/oversized
  assert.equal(cleanAiFlavor(""), "");
  assert.equal(cleanAiFlavor("   \n\t  "), "   \n\t  ");
  assert.equal(cleanAiFlavor("首先，综上所述。"), "这句我先不说了");
  assert.equal(cleanAiFlavor("<face:14>"), "这句我先不说了");
  assert.equal(cleanAiFlavor("😂😂😂"), "😂😂😂");
  assert.equal(cleanAiFlavor("[动画表情]"), "[动画表情]");
  assert.equal(cleanAiFlavor("<sticker:笑哭>"), "<sticker:笑哭>");

  const hugeDaily = "测试句子内容很长。".repeat(400);
  const capped = cleanAiFlavor(hugeDaily, "daily", { preserveMeaning: false });
  assert.ok([...capped.replace(/\s/g, "")].length <= 150);
  assert.ok(inspectAiFlavor(capped).sents <= 3);
  assert.equal(cleanAiFlavor(hugeDaily, "guide"), hugeDaily.trim());
  assert.equal(cleanAiFlavor(hugeDaily, "serious"), hugeDaily.trim());
  assert.equal(cleanAiFlavor(hugeDaily, "daily", { preserveMeaning: true, spacePunctuation: false }), hugeDaily.trim());
  assert.equal(cleanAiFlavor(hugeDaily, "daily", { preserveMeaning: true }).replace(/ /g, "。"), hugeDaily.trim().slice(0, -1));

  // deai hooks handle empty / non-string / 10k chars / sticker-only send segment cleanup
  const hooks = new Map();
  const cfg = { persona: { current: "kirino-user" }, ownerQQ: OWNER, ext: { "kirino-chat": { naturalDialogueEnabled: true } } };
  registerDeAi({ config: () => cfg, on: (n, fn) => hooks.set(n, fn), rule() {}, route() {}, log: { warn() {}, info() {} } }, { wait: async () => {} });
  assert.equal(await hooks.get("reply")("", { chatId: GROUP_A }), "");
  assert.equal(await hooks.get("reply")("   ", { chatId: GROUP_A }), "   ");
  assert.equal(await hooks.get("reply")(null, { chatId: GROUP_A }), null);
  assert.equal(await hooks.get("reply")(undefined, { chatId: GROUP_A }), undefined);
  const giantNatural = await hooks.get("reply")("甲".repeat(10_000), { chatId: GROUP_A, userText: "随便" });
  assert.equal(giantNatural.length, 10_000);
  // Without persona.current === "kirino-user", legacy mode caps at 150 chars
  cfg.persona.current = "other";
  const giantLegacy = await hooks.get("reply")("甲".repeat(10_000), { chatId: GROUP_A, userText: "随便" });
  assert.equal(giantLegacy.length, 150);
  cfg.persona.current = "kirino-user";
  assert.deepEqual(
    hooks.get("send")([{ type: "text", data: { text: "<sticker:笑哭><face:14>" } }, { type: "image", data: { file: "x.png" } }], { outboundMode: "daily" }),
    [{ type: "image", data: { file: "x.png" } }],
  );

  // cleanFinalReply / guardReplyItems on empty, unclosed tag, and 10k prose
  assert.equal(cleanFinalReply(""), "");
  assert.equal(cleanFinalReply(null), null);
  assert.equal(cleanFinalReply(undefined), undefined);
  const sticker = { kind: "sticker", value: "ok" };
  assert.deepEqual(guardReplyItems([{ kind: "text", value: "<think>未闭合草稿" }, sticker]), [sticker]);
  const longProse = "普通中文长句".repeat(2000);
  assert.equal(cleanFinalReply(longProse), longProse);

  // group-eq pure sticker prompt hints and serious/speakup suppression
  const eq = setupGroupEq(t);
  const promptHook = eq.hooks.get("prompt");
  const decide = eq.hooks.get("group/decide");
  const baseContent = [{ type: "text", text: "placeholder" }];
  for (const stickerMsg of ["[动画表情]", "[表情包]", "斗图"]) {
    const out = promptHook(baseContent, { chat: { kind: "group", groupId: "101" }, queryText: stickerMsg });
    assert.match(out[0].text, /【表情吐槽】/);
  }
  assert.equal(promptHook(baseContent, { chat: { kind: "group", groupId: "101" }, queryText: "[动画表情] 出车祸住院了" }), baseContent);
  assert.equal(promptHook(baseContent, { chat: { kind: "group", groupId: "101" }, queryText: "[动画表情]", source: "speakup" }), baseContent);
  assert.deepEqual(decide({ reply: false }, null), { reply: false });
  assert.deepEqual(decide({ reply: false }, { msg: { text: "", groupId: "101" }, explicit: false }), { reply: false });

  // voice-replies bounds on empty / emoji / 24 vs 25 chars / Han-only requireKana
  assert.equal(eligibleVoiceText(""), "");
  assert.equal(eligibleVoiceText("   "), "");
  assert.equal(eligibleVoiceText("[angry]"), "");
  assert.equal(eligibleVoiceText("😂😂😂"), "");
  assert.equal(eligibleVoiceText("あ".repeat(24), false, { requireKana: true }), "あ".repeat(24));
  assert.equal(eligibleVoiceText("あ".repeat(25), false, { requireKana: true }), "");
  assert.equal(eligibleVoiceText("笨蛋吵死了", false, { requireKana: true }), "");

  // memory-pack on empty, whitespace, and 5000-char query skips vector embed cleanly
  const mem = createMemoryFixture(t, [fact("a1", GROUP_A, "甲群日常话题")]);
  let embedCalls = 0;
  const { pack, prompt } = attachMemoryPack(mem, { embed: async () => { embedCalls++; return []; } });
  await prompt(GROUP_A, "", UID);
  await prompt(GROUP_A, "   ", UID);
  const giantMem = await prompt(GROUP_A, "长".repeat(5000), UID);
  assert.equal(embedCalls, 0);
  assert.equal(pack.status().metrics.vectorSkippedRounds, 3);
  assert.ok([...giantMem.block].length <= PACK_LIMIT);
});

// ---------------------------------------------------------------------------
// 5. 双气泡拆分边界 (|||)
// ---------------------------------------------------------------------------

test("wave4: smartBubbleLimit enforces exact length, tier, scope, replyTo, media, and mode boundaries", () => {
  const txt = (value, replyTo) => ({ kind: "text", value, ...(replyTo ? { replyTo } : {}) });
  const pic = { kind: "sticker", value: "s1" };
  const info = { chatId: GROUP_A, outboundMode: "daily" };
  const l2 = { tier: "L2", scope: SCOPE_A };
  const l2p = { tier: "L2_PARTNER", scope: SCOPE_A };
  const l3 = { tier: "L3", scope: "private:owner" };

  // Exact length thresholds for familiar users
  assert.equal(smartBubbleLimit([txt("甲".repeat(28)), txt("乙".repeat(28))], info, l2, OWNER).length, 2);
  assert.equal(smartBubbleLimit([txt("  " + "甲".repeat(28) + "  "), txt("乙".repeat(28))], info, l2, OWNER).length, 2);
  assert.equal(smartBubbleLimit([txt("甲".repeat(29)), txt("乙")], info, l2, OWNER).length, 1);
  assert.equal(smartBubbleLimit([txt("甲".repeat(12)), txt("乙".repeat(40))], info, l2, OWNER).length, 2);
  assert.equal(smartBubbleLimit([txt("甲".repeat(12)), txt("乙".repeat(41))], info, l2, OWNER).length, 1);
  assert.equal(smartBubbleLimit([txt("甲".repeat(13)), txt("乙".repeat(29))], info, l2, OWNER).length, 1);

  // 3+ text bubbles always merge in daily mode even for familiar L2_PARTNER / L3 owner
  assert.equal(smartBubbleLimit([txt("一"), txt("二"), txt("三")], info, l2p, OWNER).length, 1);
  assert.equal(smartBubbleLimit([txt("一"), txt("二"), txt("三")], { chatId: `private:${OWNER}`, outboundMode: "daily" }, l3, OWNER).length, 1);

  // Unverified tier or mismatched scope merges
  assert.equal(smartBubbleLimit([txt("一"), txt("二")], info, { tier: "L0", scope: SCOPE_A }, OWNER).length, 1);
  assert.equal(smartBubbleLimit([txt("一"), txt("二")], info, { tier: "L1", scope: SCOPE_A }, OWNER).length, 1);
  assert.equal(smartBubbleLimit([txt("一"), txt("二")], info, { tier: "L2", scope: SCOPE_B }, OWNER).length, 1);

  // Verified L2_PARTNER and owner private (even without turn) stay split
  assert.equal(smartBubbleLimit([txt("一"), txt("二")], info, l2p, OWNER).length, 2);
  assert.equal(smartBubbleLimit([txt("一"), txt("二")], { chatId: `private:${OWNER}`, outboundMode: "daily" }, undefined, OWNER).length, 2);

  // Distinct replyTo targets never merge; single replyTo inherits on merge
  const distinct = [txt("回甲", "10"), txt("回乙", "11")];
  assert.equal(smartBubbleLimit(distinct, info, { tier: "L0", scope: SCOPE_A }, OWNER), distinct);
  assert.deepEqual(
    smartBubbleLimit([txt("前"), txt("后", "22")], info, { tier: "L0", scope: SCOPE_A }, OWNER),
    [{ kind: "text", value: "前 后", replyTo: "22" }],
  );

  // Keep media and omit replyTo when there was no target.
  assert.deepEqual(smartBubbleLimit([txt("前"), pic, txt("后")], info, l2, OWNER), [txt("前"), pic, txt("后")]);
  assert.deepEqual(smartBubbleLimit([txt("前"), pic, txt("后")], info, { tier: "L1", scope: SCOPE_A }, OWNER), [{ kind: "text", value: "前 后" }, pic]);
  const noInfoMixed = [pic, txt("前"), txt("后")];
  assert.equal(smartBubbleLimit(noInfoMixed), noInfoMixed);

  // Guide and serious modes bypass merging even with 3+ bubbles
  const three = [txt("一"), txt("二"), txt("三")];
  assert.equal(smartBubbleLimit(three, { chatId: GROUP_A, outboundMode: "guide" }, { tier: "L0" }, OWNER), three);
  assert.equal(smartBubbleLimit(three, { chatId: GROUP_A, outboundMode: "serious" }, { tier: "L0" }, OWNER), three);
});

test("wave4: triple-pipe handling across softenDailyPunctuation, cleanAiFlavor, and downshiftBrotherAddress", () => {
  assert.equal(softenDailyPunctuation("第一句。|||第二句。"), "第一句|||第二句");
  const over60 = "长".repeat(61) + "。";
  assert.equal(softenDailyPunctuation("短句。|||" + over60), "短句|||" + over60);
  assert.equal(softenDailyPunctuation("```js\nconst s = '。|||。'\n```"), "```js\nconst s = '。|||。'\n```");
  assert.equal(softenDailyPunctuation("短句。<sticker:ok>|||第二句。"), "短句<sticker:ok>|||第二句");
  assert.equal(softenDailyPunctuation("|||第一句。|||"), "|||第一句|||");
  assert.equal(softenDailyPunctuation("a||||||b"), "a||||||b");

  // cleanAiFlavor preserves ||| in 2-bubble daily replies and guide/serious verbatim
  assert.equal(cleanAiFlavor("先顶一句。|||再关心一句。"), "先顶一句 |||再关心一句");
  assert.equal(cleanAiFlavor("先顶一句。|||再关心一句。", "daily", { spacePunctuation: false }), "先顶一句。|||再关心一句。");
  assert.equal(cleanAiFlavor("表格 a|||b 保留。", "guide"), "表格 a|||b 保留。");
  // When ||| lies past the 3-sentence daily legacy cap, guardrail truncates at sentence 3
  assert.equal(cleanAiFlavor("一。二。三。四。|||五。"), "一 二 三");

  // downshiftBrotherAddress sanitizes the second bubble after ||| without touching the first
  assert.equal(downshiftBrotherAddress("别闹|||哥哥，快过来"), "别闹|||快过来");
});
