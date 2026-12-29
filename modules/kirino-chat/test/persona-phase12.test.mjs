import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { isCoercionChoice, isLandmine, lastingBoundary } from "../emotion.mjs";
import { classifyOutboundMode } from "../outbound-mode.mjs";
import { registerRhythm } from "../behavior.mjs";
import { registerGroupEq } from "../group-eq.mjs";
import { registerMemoryPack } from "../memory-pack.mjs";
import { beijingDay, createProfileStore } from "../profile-learner.mjs";
import { createTurnContext } from "../turn-context.mjs";
import { patchTurnContinuityFile } from "../../../scripts/patch-aurabot-turn-continuity.mjs";

const T = Date.parse("2026-12-28T20:00:00+08:00");
const CHAT = "group:101", ALICE = "201", BOB = "202", CAROL = "203";

test("Phase 1: separates creative binary choices and nuanced taste from coercion/preference taboos", () => {
  const creative = "我画的梅露露短片超时了，变身和回头二选一，留哪个？";
  assert.equal(isCoercionChoice(creative), false);
  assert.equal(lastingBoundary(creative, true), null);
  assert.equal(isLandmine(creative, true), false);
  assert.equal(isLandmine("午饭吃拉面还是咖喱二选一", true), false);

  const realCoercion = "那朋友和梅露露呢？你也只能选一个";
  assert.equal(isCoercionChoice(realCoercion), true);
  assert.equal(lastingBoundary(realCoercion, true)?.type, "coercion");
  assert.equal(isLandmine(realCoercion, true), true);

  assert.equal(lastingBoundary("我不是不喜欢梅露露", true), null);
  assert.equal(lastingBoundary("梅露露不好看吗？", true), null);
  assert.equal(lastingBoundary("我不喜欢梅露露的这个配色", true), null);

  assert.equal(lastingBoundary("梅露露不好看", true)?.type, "preference");
  assert.equal(lastingBoundary("别聊梅露露了", true)?.type, "preference");
});

test("Phase 1: separates celebratory game sharing from explicit guide requests", () => {
  assert.equal(classifyOutboundMode("我终于通关了！"), "daily");
  assert.equal(classifyOutboundMode("刚通关太爽了"), "daily");
  assert.equal(classifyOutboundMode("这关怎么通关？"), "guide");
  assert.equal(classifyOutboundMode("求一套纯水配队思路"), "guide");
});

test("Phase 1: skips low-signal laughter follow-up unless Kirino just asked a question", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "kirino-phase1-ack-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  let now = T;
  const hooks = new Map();
  const api = {
    config: () => ({ allow: { groups: ["101"] }, ext: { "kirino-chat": {} } }),
    dataDir: () => join(dir, "modules-data", "kirino-chat"),
    ask: async () => "否",
    route() {},
    log: { debug() {} },
    on: (name, fn) => hooks.set(name, fn),
  };
  registerRhythm(api, () => now);
  const decide = (wakeText, uid = ALICE) =>
    hooks.get("group/decide")(
      { reply: false, mode: "none" },
      {
        msg: { chatId: CHAT, userId: uid, wakeText, messageId: String(now) },
        explicit: false,
        now,
        capped: false,
        history: [],
        timeWindowsHour: 20,
        policy: { wakeWords: [], interjectChance: 0.1, engagedMax: 10 },
      }
    );

  // Kirino made a statement (no question): "哈哈" 15s later stays silent.
  hooks.get("activity")({
    kind: "out", chatId: CHAT, confirmed: 1, spoken: "变身！我就等那一下呢",
    answeredUids: [ALICE], groupTurn: { mode: "must", triggers: [{ uid: ALICE, t: T, mid: "1", text: "留哪个" }] },
  });
  now = T + 15_000;
  const ack = await decide("哈哈");
  assert.equal(ack.reply, false);
  assert.match(ack.reason, /简短附和/);

  // Kirino asked a choice question: "哈哈" is a real answer and must not be blacklisted.
  hooks.get("activity")({
    kind: "out", chatId: CHAT, confirmed: 1, spoken: "海报文案选哈哈还是嘿嘿？",
    answeredUids: [ALICE], groupTurn: { mode: "must", triggers: [{ uid: ALICE, t: now, mid: "2", text: "帮我选文案" }] },
  });
  now += 10_000;
  const answer = await decide("哈哈");
  assert.equal(answer.reply, true);
  assert.equal(answer.mode, "engaged");
});

test("Phase 1: core obsession interject chance is prioritized over generic showoff instead of flattened to 0.08", () => {
  const hooks = new Map();
  const api = {
    config: () => ({ ext: { "kirino-chat": { humanTurnV2Enabled: true } } }),
    dataDir: () => tmpdir(),
    context() {},
    rule() {},
    route() {},
    log: { info() {} },
    on: (name, fn) => hooks.set(name, fn),
  };
  registerGroupEq(api);
  const origRandom = Math.random;
  let coreHits = 0;
  let showoffHits = 0;
  try {
    for (let i = 0; i < 100; i++) {
      Math.random = () => (i + 0.5) / 100;
      const tNow = T + i * 60_000;
      const coreRes = hooks.get("group/decide")(
        { reply: false, mode: "none" },
        { msg: { chatId: CHAT, groupId: "101", text: "梅露露新作太神了" }, explicit: false, capped: false, now: tNow, timeWindowsHour: 20, policy: { interjectChance: 0.08, quietHours: [23, 8] } }
      );
      if (coreRes.reply) coreHits++;
      const showRes = hooks.get("group/decide")(
        { reply: false, mode: "none" },
        { msg: { chatId: "group:102", groupId: "102", text: "今天手办到货了" }, explicit: false, capped: false, now: tNow, timeWindowsHour: 20, policy: { interjectChance: 0.08, quietHours: [23, 8] } }
      );
      if (showRes.reply) showoffHits++;
    }
  } finally {
    Math.random = origRandom;
  }
  assert.ok(coreHits >= 25, `expected core obsession hits >= 25, got ${coreHits}`);
  assert.ok(coreHits > showoffHits * 2, `expected core (${coreHits}) >> showoff (${showoffHits})`);
});

test("Phase 1: member B's unrelated reply never consumes member A's reminder or fact cooldown", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "kirino-phase1-mem-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  let now = T;
  const scopeA = `${CHAT}:user:${ALICE}`;
  const profilePath = join(dir, "profiles.json");
  writeFileSync(profilePath, JSON.stringify({
    profiles: {
      [scopeA]: {
        updatedAt: now,
        promises: [{ text: "晚上发同人短片成片", due: beijingDay(now) }],
        threads: [{ topic: "梅露露短片剪辑进度", at: now, expiresAt: now + 14 * 86400_000, source: "self-stated" }],
      },
    },
  }));
  const store = createProfileStore(profilePath, () => now, null, () => true);
  const hooks = new Map();
  const memory = { scopedPack: true, scopedState: () => ({ items: [] }) };
  registerMemoryPack(
    { config: () => ({ ownerQQ: "999", memory: { enabled: true }, ext: { "kirino-chat": {} } }), use: () => memory, on: (name, fn) => hooks.set(name, fn) },
    { store, now: () => now, relationship: { prepare: () => ({ tier: "L2" }), characterHints: async () => [] } }
  );
  let mid = 0, groupTurn;
  const promptFor = async (uid, queryText) => {
    groupTurn = { triggers: [{ uid, mid: String(++mid), t: now, text: queryText }] };
    const parts = await hooks.get("prompt")([], { chat: { chatId: CHAT, kind: "group" }, groupTurn, senderId: uid, queryText });
    return parts.map((p) => p.text).join("\n");
  };

  const a1 = await promptFor(ALICE, "梅露露短片剪辑");
  assert.match(a1, /晚上发同人短片成片/);
  assert.match(a1, /梅露露短片剪辑进度/);

  // Member B gets an unrelated confirmed reply in the same group
  await promptFor(BOB, "晚饭吃什么");
  hooks.get("activity")({ kind: "out", chatId: CHAT, confirmed: 1, groupTurn, answeredUids: [BOB], continuityConfirmedText: "去吃拉面吧" });

  // After 181s in-flight dedup expires, member A's reminder & thread are BOTH still intact!
  now += 181_000;
  const a2 = await promptFor(ALICE, "梅露露短片剪辑");
  assert.match(a2, /晚上发同人短片成片/);
  assert.match(a2, /梅露露短片剪辑进度/);

  // Only when member A receives a confirmed reply mentioning the thread does cooldown commit
  hooks.get("activity")({ kind: "out", chatId: CHAT, confirmed: 1, groupTurn, answeredUids: [ALICE], continuityConfirmedText: "梅露露短片剪辑进度怎么样了，晚上发同人短片成片哦" });
  const a3 = await promptFor(ALICE, "梅露露短片剪辑");
  assert.doesNotMatch(a3, /晚上发同人短片成片/);
  assert.doesNotMatch(a3, /梅露露短片剪辑进度/);
});

test("Phase 2: multi-thread continuity keeps Alice's topic alive across Bob's dinner banter and cancels stale follow-up bubbles", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "kirino-phase2-threads-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  let now = T;
  const hooks = new Map();
  const api = {
    config: () => ({ allow: { groups: ["101"] }, ext: { "kirino-chat": {} } }),
    dataDir: () => join(dir, "modules-data", "kirino-chat"),
    ask: async () => "否",
    route() {},
    log: { debug() {} },
    on: (name, fn) => hooks.set(name, fn),
  };
  registerRhythm(api, () => now);

  // 1. Alice discusses her short film with Kirino
  hooks.get("activity")({
    kind: "out", chatId: CHAT, confirmed: 1, spoken: "变身剪了，总不能让那孩子一个人跑完吧",
    answeredUids: [ALICE], continuityTargetUid: ALICE, continuityConfirmedText: "变身剪了，总不能让那孩子一个人跑完吧",
    groupTurn: { mode: "must", receivedAt: now, triggers: [{ uid: ALICE, t: now, mid: "10", text: "变身和回头二选一" }] },
  });

  // 2. Bob chats about dinner and Kirino answers Bob
  now += 20_000;
  hooks.get("activity")({
    kind: "out", chatId: CHAT, confirmed: 1, spoken: "晚饭随便吃点咖喱吧",
    answeredUids: [BOB], continuityTargetUid: BOB, continuityConfirmedText: "晚饭随便吃点咖喱吧",
    groupTurn: { mode: "must", receivedAt: now, triggers: [{ uid: BOB, t: now, mid: "11", text: "晚饭吃什么" }] },
  });

  // 3. One minute later Alice follows up on her short film -> still engages Alice's thread!
  now += 40_000;
  const follow = await hooks.get("group/decide")(
    { reply: false, mode: "none" },
    {
      msg: { chatId: CHAT, userId: ALICE, wakeText: "变身那段我重新剪好了，你要先看哪儿？", messageId: "12" },
      explicit: false,
      now,
      capped: false,
      history: [{ uid: BOB, t: T + 20_000, nick: "乙", text: "晚饭吃什么" }],
      timeWindowsHour: 20,
      policy: { wakeWords: [], interjectChance: 0.1, engagedMax: 10 },
    }
  );
  assert.equal(follow.reply, true);
  assert.equal(follow.mode, "engaged");

  // 4. Stale follow-up bubble cancellation: Alice sends a correction after turn.receivedAt
  const turn = { mode: "must", receivedAt: now, triggers: [{ uid: ALICE, t: now, mid: "12", text: "先看哪儿" }] };
  // First bubble (sentCount: 0) is allowed
  assert.deepEqual(hooks.get("send")([{ type: "text", data: { text: "先看回头" } }], { chatId: CHAT, groupTurn: turn, sentCount: 0 }), [{ type: "text", data: { text: "先看回头" } }]);
  // Bob speaking does NOT cancel Alice's second bubble
  now += 1000;
  await hooks.get("group/decide")(
    { reply: false, mode: "none" },
    { msg: { chatId: CHAT, userId: BOB, wakeText: "咖喱真香", messageId: "13" }, explicit: false, now, capped: false, history: [], timeWindowsHour: 20, policy: { wakeWords: [], interjectChance: 0.1, engagedMax: 10 } }
  );
  assert.deepEqual(hooks.get("send")([{ type: "text", data: { text: "小孩跟上没" } }], { chatId: CHAT, groupTurn: turn, sentCount: 1 }), [{ type: "text", data: { text: "小孩跟上没" } }]);
  // Alice speaking again DOES cancel the remaining stale follow-up bubble (sentCount: 1)
  now += 1000;
  await hooks.get("group/decide")(
    { reply: false, mode: "none" },
    { msg: { chatId: CHAT, userId: ALICE, wakeText: "等等我发错版本了", messageId: "14" }, explicit: false, now, capped: false, history: [], timeWindowsHour: 20, policy: { wakeWords: [], interjectChance: 0.1, engagedMax: 10 } }
  );
  assert.equal(hooks.get("send")([{ type: "text", data: { text: "小孩跟上没" } }], { chatId: CHAT, groupTurn: turn, sentCount: 1 }), null);
});

test("Phase 2: turn-context preserves multi-speaker single-target group continuity and isolates other users", () => {
  let now = T;
  const ctx = createTurnContext({ clock: () => now });
  const observed = ctx.observe({
    kind: "out",
    chatId: CHAT,
    confirmed: 1,
    continuityConfirmedText: "变身剪了，总不能让那孩子一个人跑完吧",
    continuityTargetUid: ALICE,
    answeredUids: [ALICE],
    groupTurn: {
      singleSpeaker: false,
      receivedAt: now - 1000,
      triggers: [
        { uid: ALICE, t: now - 1000, mid: "10", text: "回头是在等跑不动的小孩" },
        { uid: BOB, t: now - 500, mid: "11", text: "晚饭吃什么" },
      ],
    },
  });
  assert.equal(observed, true);
  now += 30_000;
  const alicePrior = ctx.prior({
    chat: { chatId: CHAT, kind: "group" },
    senderId: ALICE,
    directRequester: { uid: ALICE, mid: "12" },
    groupTurn: { singleSpeaker: false, receivedAt: now, triggers: [{ uid: ALICE, t: now, mid: "12" }] },
  });
  assert.equal(alicePrior.length, 1);
  assert.match(alicePrior[0].user, /等跑不动的小孩/);
  assert.doesNotMatch(alicePrior[0].user, /晚饭/);

  // Carol in same group or Alice in another group gets nothing
  const carolPrior = ctx.prior({
    chat: { chatId: CHAT, kind: "group" },
    senderId: CAROL,
    groupTurn: { singleSpeaker: true, receivedAt: now, triggers: [{ uid: CAROL, t: now, mid: "13" }] },
  });
  assert.equal(carolPrior.length, 0);
  const otherGroup = ctx.prior({
    chat: { chatId: "group:999", kind: "group" },
    senderId: ALICE,
    groupTurn: { singleSpeaker: true, receivedAt: now, triggers: [{ uid: ALICE, t: now, mid: "14" }] },
  });
  assert.equal(otherGroup.length, 0);
});

test("Phase 2: patch-aurabot-turn-continuity applies idempotently and reverts byte-for-byte", () => {
  const sampleHub = `
const next = await hooks.send(message, { chatId, note, force, groupTurn: outputScope.getStore()?.groupTurn, outboundMode: outputScope.getStore()?.outboundMode })
      ...(opts.own && !opts.groupTurn?.continuityMixed && (!inGroup || (opts.groupTurn?.singleSpeaker && auditTurn.answeredUids.size === 1 && auditTurn.answeredUids.has(String(opts.groupTurn.triggers?.[0]?.uid)))) && !failures.length && !auditTurn.blocked && auditTurn.continuityAcks === auditTurn.sent && auditTurn.continuityText ? { continuityConfirmedText: auditTurn.continuityText } : {}),
`;
  const patched = patchTurnContinuityFile("src/chat/hub.js", sampleHub);
  assert.match(patched, /sentCount: outputScope\.getStore\(\)\?\.sent \|\| 0/);
  assert.match(patched, /continuityTargetUid:/);
  assert.equal(patchTurnContinuityFile("src/chat/hub.js", patched), patched);
  assert.equal(patchTurnContinuityFile("src/chat/hub.js", patched, true), sampleHub);
});
