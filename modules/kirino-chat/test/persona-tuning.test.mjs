import test from "node:test";
import assert from "node:assert/strict";
import { nextEmotion } from "../emotion.mjs";
import { matchMicroBehavior } from "../micro-behavior.mjs";
import { IMPRESSION_NEWCOMER_SCORE, registerImpression } from "../impression.mjs";
import { cleanAiFlavor, registerDeAi, replyDelayMs } from "../deai.mjs";
import { classifyOutboundMode } from "../outbound-mode.mjs";
import { registerCircadian } from "../circadian.mjs";
import { eligibleVoiceText } from "../voice-replies.mjs";
import { registerKirinoExpressions } from "../kirino-expressions.mjs";
import { buildBondDeductionPromptHint, classifyBondDelta, formatBondSummary, pruneZombieBonds, recordBondDeduction } from "../bond.mjs";
import { buildCommandListText, buildDailyBriefText, registerHealthCmd } from "../health-cmd.mjs";
import { tierFromBondScore } from "../relationship.mjs";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pokePro from "../../poke-pro/index.mjs";

const T = Date.parse("2026-12-02T12:00:00+08:00");

test("emotion nextEmotion emits help repayment cue even under ordinary interaction routing", () => {
  for (const phrase of ["给你带了限定的梅露露周边", "帮你买到了那本杂志", "查好了发你了"]) {
    const res = nextEmotion(null, phrase, T, { mode: "ordinary" });
    assert.equal(res.level, "repair", `expected repair for "${phrase}"`);
    assert.match(res.cue, /还礼|改口/);
  }
});

test("micro-behavior matches repay, care and fluster for L2/L3 and stays silent for L0/L1", () => {
  assert.equal(matchMicroBehavior("给你带了甜品", "L0"), null);
  assert.equal(matchMicroBehavior("给你带了甜品", "L1"), null);

  const l2Repay = matchMicroBehavior("给你带了甜品", "L2");
  assert.equal(l2Repay?.id, "repay");
  assert.match(l2Repay.hint, /道谢|还人情/);

  const l3Repay = matchMicroBehavior("帮你买到了限量周边", "L3");
  assert.equal(l3Repay?.id, "repay");
  assert.match(l3Repay.hint, /请喝东西|还礼/);

  const l3Care = matchMicroBehavior("昨晚熬夜加班到三点累死了", "L3");
  assert.equal(l3Care?.id, "care");
  assert.match(l3Care.hint, /早点睡/);

  const l2Fluster = matchMicroBehavior("被我说中了吧其实很开心", "L2");
  assert.equal(l2Fluster?.id, "fluster");
  assert.match(l2Fluster.hint, /转移话题/);
});

test("L0 newcomer gets warm surface-world prompt while penalized L0 stays curt and polite", () => {
  const hooks = new Map();
  const cfg = { ownerQQ: "300", ext: { "kirino-chat": {} } };
  const chatId = "group:888", uid = "999";
  let state = { band: 2, score: IMPRESSION_NEWCOMER_SCORE };
  registerImpression(
    { on: (name, fn) => hooks.set(name, fn), route() {}, config: () => cfg, isOwner: () => false },
    {
      bond: { applyImpression() {}, impressionView: () => state, familiarityScore: () => 0, takeImpressionJab: () => false },
      relationship: { resolveTier: () => "L0", replyContext: () => ({ scope: `${chatId}:user:${uid}` }) },
      replyMode: () => ({ filming: false }),
    }
  );
  const prompt = () => hooks.get("prompt")([], { chat: { chatId, kind: "group" }, senderId: uid, queryText: "你好呀" })[0].text;
  assert.match(prompt(), /表世界礼貌自然回应/);
  assert.doesNotMatch(prompt(), /只回必要的一句/);

  state = { band: 1, score: 25 };
  assert.match(prompt(), /保持礼貌 只回必要的一句/);
});

test("poke-pro switches to polite surface-world LLM template inside surfaceGroups", async () => {
  let pokeHandler;
  const thoughts = [];
  const sent = [];
  const api = {
    log: { info() {}, warn() {}, debug() {} },
    settings: () => ({
      enabled: true,
      pokeCooldownSec: 0,
      weightAntipoke: 0,
      weightLlm: 100,
      weightFace: 0,
      weightMeme: 0,
      weightRecord: 0,
      weightBan: 0,
      weightCommand: 0,
      llmTemplate: "{username} 戳了你一下。毒舌顶回去。",
    }),
    config: () => ({ ext: { "kirino-chat": { surfaceGroups: ["777001"] } } }),
    on: (ev, fn) => { if (ev === "poke") pokeHandler = fn; },
    command() {},
    every() {},
    onebot: async () => ({ nickname: "路人甲" }),
    think: async (prompt) => { thoughts.push(prompt); return "嗯？怎么啦"; },
    send: async (chatId, text) => { sent.push([chatId, text]); },
  };

  pokePro.setup(api);
  assert.equal(typeof pokeHandler, "function");

  await pokeHandler({ self_id: 1000, target_id: 1000, user_id: 2001, group_id: 777001 });
  await pokeHandler({ self_id: 1000, target_id: 1000, user_id: 2002, group_id: 777002 });

  assert.equal(thoughts.length, 2);
  assert.match(thoughts[0], /表世界陌生人面前的礼貌读者模特口吻/);
  assert.match(thoughts[1], /毒舌顶回去/);
  assert.equal(sent.length, 2);
});

test("daily deai strips heavy punctuation and casual apologies stay daily instead of bypassing cleanup", () => {
  assert.equal(cleanAiFlavor("笨蛋，这还用问、当然是我赢了；哼，别得意！！！"), "笨蛋 这还用问 当然是我赢了 哼 别得意！！");
  assert.equal(classifyOutboundMode("抱歉刚才说错了", "哼 下不为例"), "daily");
  assert.equal(classifyOutboundMode("对不起啦安慰我一下", "烦死了"), "daily");
  assert.equal(classifyOutboundMode("住院了怎么办", "先去医院"), "serious");
});

test("circadian keeps schedule silent on ordinary daytime banter and activates when asked", (t) => {
  const root = mkdtempSync(join(tmpdir(), "kirino-circadian-restraint-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  let promptHook;
  let contextHook;
  const api = {
    dataDir: (...p) => join(root, ...p),
    config: () => ({ ext: { "kirino-chat": { sceneClockEnabled: true, voiceReplies: { group: { normalChance: 0, highEmotionChance: 0 } } } } }),
    log: { info() {} },
    every() {},
    later() {},
    route() {},
    use() {},
    isOwner: (id) => id === "300",
    on: (name, fn) => { if (name === "prompt") promptHook = fn; },
    context: (fn) => { contextHook = fn; },
  };
  // 2026-12-02 10:00 JST (school morning_class slot)
  registerCircadian(api, null, { clock: () => Date.parse("2026-12-02T10:00:00+09:00") });

  // Group ordinary banter -> only lightweight date+weekday anchor (no schedule words) and no scene.hint injected
  assert.equal(contextHook({ chat: { kind: "group", chatId: "group:101" } }), "【日期】2026-12-02 周三");
  const banter = promptHook([{ type: "text", text: "今天抽卡又歪了" }], {
    chat: { kind: "group", chatId: "group:101" }, senderId: "201", queryText: "今天抽卡又歪了",
  });
  assert.equal(banter.length, 1);

  // When user asks what she is doing -> scene.hint IS injected
  const asked = promptHook([{ type: "text", text: "你在干嘛" }], {
    chat: { kind: "group", chatId: "group:101" }, senderId: "201", queryText: "你在干嘛",
  });
  assert.ok(asked.length >= 2 && /上课|短/.test(asked[0].text));
});

test("kaomoji gate strips (￣_￣) flood, voice accepts Kirino short phrases, and group delay stays snappy", (t) => {
  const root = mkdtempSync(join(tmpdir(), "kirino-kaomoji-strip-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  let itemsHook;
  registerKirinoExpressions({
    dataDir: (...p) => join(root, ...p),
    config: () => ({ ext: { "kirino-chat": { decorationGateEnabled: true, decorationMaxChance: 0 } } }),
    settings: () => ({ textKaomojiChance: 0.08 }),
    on: (name, fn) => { if (name === "reply/items") itemsHook = fn; },
    rule() {}, route() {}, log: { info() {}, warn() {} },
  }, () => ({ tier: "L2" }), { random: () => 0.99 });

  const stripped = itemsHook([{ kind: "text", value: "烦死了 (￣_￣) 别吵 (一_一)" }], { chatId: "group:101" });
  assert.equal(stripped[0].value, "烦死了 别吵");

  assert.equal(eligibleVoiceText("[shy] べ、別に！"), "べ、別に！");
  assert.equal(eligibleVoiceText("[nag] しょうがないな"), "しょうがないな");
  assert.equal(eligibleVoiceText("[angry] バカじゃないの！"), "バカじゃないの！");

  const delay = replyDelayMs({ chatId: "group:101", chars: 80, impression: 50, time: Date.parse("2026-12-02T15:00:00+08:00") }, () => 0.99);
  assert.ok(delay <= 2200, `expected group delay <= 2200ms, got ${delay}`);

  const ownerSummary = formatBondSummary({
    score: 88,
    dailyDelta: 3,
    isOwner: true,
    recentChanges: ["二次元共鸣+2", "实质帮忙+4"],
  });
  assert.match(ownerSummary, /好感度 88\/100（今日 \+3）/);
  assert.match(ownerSummary, /近期变动：二次元共鸣\+2 · 实质帮忙\+4/);
  const memberSummary = formatBondSummary({
    score: 45,
    dailyDelta: 1,
    isOwner: false,
    recentChanges: ["互动聊天+1"],
  });
  assert.match(memberSummary, /友谊力 45\/100（今日 \+1）/);
});

test("private chat command list replies with general commands and shows admin commands only to owner", async () => {
  let msgHandler;
  const replies = [];
  registerHealthCmd({
    config: () => ({ ownerQQ: "300" }),
    isOwner: (uid) => String(uid) === "300",
    on: (ev, fn) => { if (ev === "message") msgHandler = fn; },
    route() {},
    reply: async (msg, text) => { replies.push({ uid: msg.userId, text }); },
    log: { info() {}, warn() {} },
  });

  // Group chat ignores command list trigger
  assert.equal(await msgHandler({ kind: "group", chatId: "group:101", userId: "300", text: "指令清单" }), false);
  // Non-owner private chat gets general commands without owner-admin section
  assert.equal(await msgHandler({ kind: "private", chatId: "private:201", userId: "201", text: "指令清单" }), true);
  assert.match(replies[0].text, /我的印象/);
  assert.doesNotMatch(replies[0].text, /哥哥专属管理/);
  // Owner private chat gets full list including admin commands
  assert.equal(await msgHandler({ kind: "private", chatId: "private:300", userId: "300", text: "/指令" }), true);
  assert.match(replies[1].text, /哥哥专属管理/);
  assert.match(buildCommandListText(true), /\/余额/);
});

test("bond deduction memory stays silent on normal chat and injects familiarity-appropriate hint only when asked", () => {
  const nowMs = Date.parse("2026-12-03T16:50:00+08:00");
  const rec = { score: 68, bondDeductions: [] };
  recordBondDeduction(rec, { at: nowMs - 3600_000, reason: "嘴欠踩雷", delta: -2, snippet: "梅露露也就那样吧" });
  // Ordinary banter -> zero injection
  assert.equal(buildBondDeductionPromptHint(rec, { isOwner: false, queryText: "今天吃什么", nowMs }), "");
  // Asked why deducted -> injects familiarity-matched tsundere prompt with reason
  const asked = buildBondDeductionPromptHint(rec, { isOwner: false, queryText: "为什么扣我熟络度了", nowMs });
  assert.match(asked, /熟人群友（傲娇毒舌吐槽翻旧账/);
  assert.match(asked, /嘴欠踩雷（提到「梅露露也就那样吧」）/);
  // Stranger tone stays polite/distant
  const stranger = buildBondDeductionPromptHint({ score: 25, bondDeductions: rec.bondDeductions }, { isOwner: false, queryText: "怎么扣分了", nowMs });
  assert.match(stranger, /初识\/不太熟（礼貌疏离带过/);
  // Owner private with no deductions -> tsundere denial hint
  const ownerClean = buildBondDeductionPromptHint({ score: 92, bondDeductions: [] }, { isOwner: true, queryText: "干嘛生气啊", nowMs });
  assert.match(ownerClean, /近期没有减分记录/);
  assert.match(ownerClean, /哥哥私聊/);
});

test("bond scoring prevents passive farming, applies Kirino deductions, and prunes zombie records", () => {
  // Passive group chatter gives at most +1/day (0 once dailyDelta > 0)
  assert.equal(classifyBondDelta("梅露露太好看了吧", { isDirect: false, dailyDelta: 1 }).delta, 0);
  assert.equal(classifyBondDelta("今天天气真不错啊", { isDirect: false, dailyDelta: 0, random: () => 0.1 }).delta, 1);
  // Direct interaction gets +2 below 55, +1 at/above 55
  assert.equal(classifyBondDelta("梅露露太好看了", { isDirect: true, score: 40 }).delta, 2);
  assert.equal(classifyBondDelta("梅露露太好看了", { isDirect: true, score: 60 }).delta, 1);
  // 4 Kirino-specific deductions
  assert.equal(classifyBondDelta("快叫我爸爸", { isOwner: false }).reason, "占便宜越界");
  assert.equal(classifyBondDelta("梅露露太幼稚了", { isDirect: true }).reason, "贬低二次元");
  assert.equal(classifyBondDelta("你脸圆得像包子", { isDirect: true }).reason, "踩脸圆雷点");
  assert.equal(classifyBondDelta("闭嘴吧你废物", { isDirect: true }).reason, "嘴欠骚扰");
  // Zombie pruning removes >30d <=2 msg non-owner records, keeps owner & active members
  const nowMs = Date.parse("2026-12-03T17:35:00+08:00");
  const records = {
    "private:owner": { uid: "300", msgs: 1, updatedAt: nowMs - 40 * 86400_000 },
    "group:1:user:300": { uid: "300", msgs: 1, updatedAt: nowMs - 40 * 86400_000 },
    "group:1:user:201": { uid: "201", msgs: 2, updatedAt: nowMs - 35 * 86400_000 },
    "group:1:user:202": { uid: "202", msgs: 5, updatedAt: nowMs - 35 * 86400_000 },
  };
  assert.equal(pruneZombieBonds(records, nowMs, "300"), 1);
  assert.equal("group:1:user:201" in records, false);
  assert.equal("group:1:user:202" in records, true);
  assert.equal("group:1:user:300" in records, true);
});

test("relationship tier maps cleanly from bond score and daily brief renders 3-line summary", () => {
  assert.equal(tierFromBondScore(28, false), 0);
  assert.equal(tierFromBondScore(40, false), 1);
  assert.equal(tierFromBondScore(58, false), 2);
  assert.equal(tierFromBondScore(70, false), 3);
  assert.equal(tierFromBondScore(70, true), 1); // surface group capped at L1

  const brief = buildDailyBriefText({
    date: "2026-12-03",
    wallet: { deepseekBalance: 42.5, sfTodayCny: 0.08, mmTodayCny: 0.02 },
    optimizer: { totalRotations: 5, maxEstimatedTokens: 28_000, activeSessions: 4 },
    bond: { todayMovers: [{ name: "群友甲", score: 48, dailyDelta: 3 }, { name: "群友乙", score: 31, dailyDelta: -2 }] },
  });
  assert.match(brief, /桐乃晚报 · 2026-12-03/);
  assert.match(brief, /DeepSeek 余额 ¥42\.50/);
  assert.match(brief, /累计瘦身 5 次｜最高上下文 28K/);
  assert.match(brief, /群友甲\(\+3·48\)、群友乙\(-2·31\)/);
});

test("deai api.rule output is 100% deterministic to preserve DeepSeek prompt prefix cache", () => {
  const rules = [];
  registerDeAi({
    config: () => ({ ownerQQ: "300", ext: { "kirino-chat": {} } }),
    on() {},
    route() {},
    rule: (fn) => rules.push(fn),
    log: { info() {}, warn() {} },
  });
  assert.ok(rules.length > 0);
  const first = JSON.stringify(rules.map((fn) => fn()));
  for (let i = 0; i < 20; i++) {
    assert.equal(JSON.stringify(rules.map((fn) => fn())), first);
  }
});
