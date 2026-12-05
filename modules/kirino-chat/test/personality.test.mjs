import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { BASE_AXES, decayEmotion, nextEmotion, nextJealousy } from "../emotion.mjs";
import { registerRelationship } from "../relationship.mjs";
import { expressionChance, registerKirinoExpressions } from "../kirino-expressions.mjs";
import { normalizeSlotObj, registerCircadian, replyScene } from "../circadian.mjs";
import { localSceneTime, schoolDay, transitionHint } from "../scene-clock.mjs";
import { registerLifeMemory } from "../life-memory.mjs";

const A = "group:101", B = "group:102", ALICE = "201", BOB = "202";
const HOUR = 60 * 60_000;
const T0 = Date.parse("2026-11-30T10:00:00+08:00");
const prompt = (chatId, userId) => ({ chat: { kind: "group", chatId }, senderId: userId });

test("axes use separate half lives and halve once when an interaction gap exceeds eight hours", () => {
  const light = nextEmotion(undefined, "你可真会吹", T0).state;
  assert.equal(light.tsun, 8);
  assert.equal(decayEmotion(light, T0 + HOUR / 2).tsun, 7.5);
  const strong = nextEmotion(undefined, "你脸圆", T0).state;
  assert.equal(decayEmotion(strong, T0 + 6 * HOUR).tsun, 8.5);
  const midnight = Date.parse("2026-11-30T23:30:00+08:00");
  const across = nextEmotion(undefined, "你脸圆", midnight).state;
  assert.equal(decayEmotion(across, midnight + 6 * HOUR).tsun, 8.5);
  assert.equal(decayEmotion(across, midnight + 6 * HOUR, { tuned: false }).tsun, 7.75);
  assert.equal(decayEmotion(across, midnight + 6 * HOUR).tailLeft, 0);
  const exactly = midnight + 8 * HOUR;
  const near = (a, b) => assert(Math.abs(a - b) < 1e-10);
  near(decayEmotion(across, exactly).tsun, 7 + 3 * 2 ** (-8 / 6));
  near(decayEmotion(across, exactly + 1).tsun, 7 + 1.5 * 2 ** (-(exactly + 1 - midnight) / (6 * HOUR)));
  const projected = decayEmotion(across, midnight + 9 * HOUR);
  const later = midnight + 10 * HOUR;
  near(decayEmotion(projected, later).tsun, decayEmotion(across, later).tsun);
  const interaction = nextEmotion(across, "今天有点冷", midnight + 7 * HOUR).state;
  near(decayEmotion(interaction, later).tsun, 7 + 3 * 2 ** (-10 / 6));
  near(decayEmotion(nextEmotion(projected, "今天有点冷", later).state, later + HOUR).tsun, decayEmotion(across, later + HOUR).tsun);
});

function directory(t) {
  const dir = mkdtempSync(join(tmpdir(), "kirino-personality-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return (...parts) => join(dir, ...parts);
}

test("reply prompts preserve three angry turns only for the offending member", (t) => {
  const dataDir = directory(t);
  let now = T0;
  const db = { items: [] };
  const api = {
    dataDir, config: () => ({ ownerQQ: "300", ext: { "kirino-chat": { familiarGroups: ["101", "102"] } } }),
    use: () => ({ scopedPack: true, editScopedState: (edit) => edit(db) }), route() {}, on() {},
  };
  writeFileSync(dataDir("relationship-roster.json"), JSON.stringify({ oldMembers: { "101": [ALICE] } }));
  writeFileSync(dataDir("relations.json"), JSON.stringify({ axes: { [A]: { tsun: 10, dere: 1, rival: 6 }, "private:300": { tsun: 9 } } }));
  let rel = registerRelationship(api, { now: () => now });
  const migrated = JSON.parse(readFileSync(dataDir("relations.json")));
  assert.equal(migrated.atmosphere[A].value, 0.25);
  assert.equal(migrated.axes["private:300"].tsun, 9);
  assert.equal(migrated.axes[A], undefined);
  assert.match(rel.prepare(prompt(A, ALICE), "你脸真圆").axes, /短而冲/);
  now += 1000;
  assert.doesNotMatch(rel.prepare(prompt(A, BOB), "聊蓝天").axes, /带刺/);
  assert.doesNotMatch(rel.prepare(prompt(B, ALICE), "聊蓝天").axes, /带刺/);
  rel = registerRelationship(api, { now: () => now });
  for (const text of ["聊蓝天", "喝红茶", "看看窗外"]) {
    assert.match(rel.prepare(prompt(A, ALICE), text).axes, /换了话题也只回一句极短带刺/);
  }
  assert.doesNotMatch(rel.prepare(prompt(A, ALICE), "那边下雪了").axes, /带刺/);
  rel.prepare(prompt(A, ALICE), "朋友和兴趣你只能选一个");
  rel.prepare(prompt(A, ALICE), "朋友和兴趣你只能选一个");
  assert.equal(db.items.length, 1);
  assert.equal(db.items[0].memoryV2.scope, "group:101:user:201");
  assert.equal(db.items[0].memoryV2.kind, "taboo");
  assert.equal(db.items[0].tier, 0);
  rel.forget("group:101:user:201");
  assert.equal(rel.getAxes(A, ALICE).tsun, BASE_AXES.tsun);
});

test("apology ends the angry streak, genuine help softens just once", () => {
  const touch = (previous, text) => nextEmotion(previous?.state, text, T0);
  const angry = touch(null, "你脸圆");
  const repair = touch(angry, "刚才不该提那个 对不起");
  assert.equal(repair.state.tailLeft, 0);
  assert.match(repair.cue, /缓和一次/);
  assert.doesNotMatch(touch(repair, "不用谢").cue, /软一次/);
  const help = touch(null, "帮你把书找到了");
  assert.match(help.cue, /软一次/);
  assert.match(touch(help, "不用谢").cue, /自然回到平常/);
});

test("surface text has no decorations and sticker/voice pairings remain exclusive", (t) => {
  const hooks = new Map();
  t.mock.method(Math, "random", () => 0);
  registerKirinoExpressions({
    dataDir: directory(t), on: (key, value) => hooks.set(key, value), route() {},
    config: () => ({ stickers: { enabled: true } }), settings: () => ({}),
  }, ({ chatId }) => ({ tier: chatId === A ? "L0" : "L2" }));
  const reply = hooks.get("reply/items");
  const text = { kind: "text", value: "烦死了 (╬◣д◢) ｗｗｗ" };
  const sticker = { kind: "sticker", value: "fixture" };
  assert.deepEqual(reply([text], { chatId: A }), [{ ...text, value: "烦死了" }]);
  assert.deepEqual(reply([text, sticker, sticker], { chatId: B }), [{ ...text, value: "烦死了" }, sticker]);
  const voice = { kind: "voice", value: "[angry] もう！" };
  const withVoice = reply([text, voice, sticker], { chatId: B });
  assert.equal(withVoice.length, 2);
  assert.equal(withVoice[1], voice);
  assert.doesNotMatch(withVoice[0].value, /ｗｗｗ|\/\/\/\//);
  assert.equal(expressionChance(), 0.14);
  assert.equal(expressionChance(0.9), 0.15);
});

test("calendar keeps approximate windows and owner-derived daily scenes out of group context", (t) => {
  const fallback = { place: "家", activity: "准备出门", brotherHook: "" };
  assert.equal(normalizeSlotObj({ activity: "晨跑 5 公里" }, fallback), fallback);
  assert.equal(normalizeSlotObj("晚上20点锁门", fallback), fallback);
  assert.equal(normalizeSlotObj("在教室上课", fallback, true), fallback);
  assert.equal(normalizeSlotObj("今晚要赶稿", fallback).activity, "今晚要赶稿");
  const dataDir = directory(t);
  const date = "2026-12-01";
  writeFileSync(dataDir("daily-life.json"), JSON.stringify({
    schemaVersion: 3, date, outfit: "隔离私聊夹具", slots: {},
  }));
  let context;
  registerCircadian({
    dataDir, config: () => ({}), log: { info() {} }, every() {}, later() {}, on() {}, route() {}, use() {},
    isOwner: (id) => id === "300", context: (callback) => { context = callback; },
  }, null, { clock: () => Date.parse(date + "T15:00:00+08:00") });
  assert.equal(context({ chat: { kind: "private", userId: "300" } }), "【日期】2026-12-01 周二");
  assert.doesNotMatch(context({ chat: { kind: "private", userId: "300" } }), /隔离私聊夹具/);
  assert.doesNotMatch(context({ chat: { kind: "group", userId: "300" } }), /隔离私聊夹具/);
});

test("reply scenes distinguish late night, school, training and filming", (t) => {
  const dataDir = directory(t);
  const chat = { kind: "private", chatId: "private:300", userId: "300" };
  let now = Date.parse("2026-11-30T03:00:00+08:00");
  let hook;
  const api = {
    dataDir, config: () => ({}), log: { info() {} }, every() {}, later() {}, route() {}, use() {}, context() {},
    isOwner: (id) => id === "300", on: (_name, callback) => { hook = callback; },
  };
  registerCircadian(api, null, { clock: () => now });
  const prompt = (q = "你在干嘛") => hook([{ type: "text", text: q }], { chat, senderId: "300", queryText: q })[0].text;
  // Ordinary banter stays clean without schedule hijack
  assert.equal(prompt("还醒着吗"), "还醒着吗");
  // Explicit schedule question gets on-demand scene hint
  assert.match(prompt("你在干嘛"), /起床气.*短回.*催睡/);
  assert.doesNotMatch(prompt("你在干嘛"), /直接用语音/);
  now = Date.parse("2026-11-30T00:30:00+08:00");
  assert.match(prompt("你在干嘛"), /被窝.*真心话/);
  assert.match(replyScene("morning_class", { isWeekend: false }).hint, /上课.*短/);
  assert.equal(replyScene("morning_class", { isWeekend: true }).hint, "");
  assert.match(replyScene("afternoon", { activity: "在操场冲刺训练（或去拍摄）" }).hint, /在训练/);
  assert.equal(replyScene("afternoon", { activity: "拍完外景，准备回家" }).filming, false);
  const filming = replyScene("afternoon", { activity: "杂志外拍，收工后才逛店" });
  assert.equal(filming.filming, true);
  assert.match(filming.hint, /公开礼貌.*不接宅话题/);
  assert.ok([...filming.hint].length <= 60);
});

test("Tokyo scene dates advance at Beijing 23:00 while the interaction day stays put", (t) => {
  const dataDir = directory(t);
  let now = Date.parse("2026-12-31T22:59:00+08:00");
  writeFileSync(dataDir("daily-life.json"), JSON.stringify({
    schemaVersion: 4, timeZone: "Asia/Tokyo", date: "2026-12-31", outfit: "前日夹具", slots: {},
  }));
  const routes = new Map();
  const cfg = { ext: { "kirino-chat": { sceneClockEnabled: true } } };
  const circadian = registerCircadian({
    dataDir, config: () => cfg, log: { info() {} }, every() {}, later() {}, on() {}, use() {}, context() {},
    isOwner: () => false, route: (name, handler) => routes.set(name, handler),
  }, null, { clock: () => now });
  assert.equal(circadian.getLivePlan().outfit, "前日夹具");
  now += 60_000;
  const status = routes.get("/circadian/status")();
  assert.deepEqual(status.roleClock, { timeZone: "Asia/Tokyo", date: "2027-01-01", time: "00:00", schoolDay: "holiday" });
  assert.deepEqual(status.interactionClock, { timeZone: "Asia/Shanghai", date: "2026-12-31", time: "23:00" });
  assert.equal(status.dailyPlan.date, "2027-01-01");
  assert.equal(status.dailyPlan.generatedBy, "fallback");
  assert.doesNotMatch(JSON.stringify(status.dailyPlan), /上课|课间|放学|前日夹具/);
  cfg.ext["kirino-chat"].sceneClockEnabled = false;
  assert.equal(routes.get("/circadian/status")().roleClock.timeZone, "Asia/Shanghai");
});

test("the scene calendar distinguishes school days, weekends, substitute holidays and unsupported dates", () => {
  const at = (date) => localSceneTime(Date.parse(date + "T10:00:00+09:00"), "Asia/Tokyo");
  assert.equal(schoolDay(at("2027-03-19")), "school");
  assert.equal(schoolDay(at("2027-03-20")), "weekend");
  assert.equal(schoolDay(at("2027-03-22")), "holiday");
  assert.equal(schoolDay(at("2027-08-30")), "unknown");
  assert.equal(schoolDay(at("2028-02-14")), "unknown");
});

test("transitions announce only matching planned activities within twenty minutes", () => {
  const slots = {
    morning_class: { activity: "认真听课" },
    afternoon: { activity: "去操场练冲刺" },
    evening_home: { activity: "拍完回家" },
  };
  assert.equal(transitionHint({ hour: 11, minute: 39 }, slots, true), "");
  assert.match(transitionHint({ hour: 11, minute: 40 }, slots, true), /快下课/);
  assert.match(transitionHint({ hour: 12, minute: 0 }, slots, true), /刚下课/);
  assert.equal(transitionHint({ hour: 12, minute: 20 }, slots, true), "");
  assert.equal(transitionHint({ hour: 11, minute: 55 }, slots, false), "");
  assert.match(transitionHint({ hour: 13, minute: 42 }, slots, false), /快去训练/);
  assert.match(transitionHint({ hour: 17, minute: 59 }, slots, false), /快到家/);
  assert.match(transitionHint({ hour: 18, minute: 0 }, slots, false), /刚到家/);
  assert.equal(transitionHint({ hour: 18, minute: 0 }, {}, true), "");
});

test("jealousy requires clear comparison or exclusion, with a six-hour half-life and Beijing daily gain cap", () => {
  for (const neutral of ["和那个女生一起跑步", "真奈美是谁", "黑猫攻略怎么打", "真奈美比你推荐的角色好用", "绫濑和桐乃的攻略",
    "真奈美说你不如以前有精神", "不陪你了我要去跑步，绫濑在哪儿"])
    assert.equal(nextJealousy(null, neutral, T0).jealous, 0, neutral);
  const p = nextJealousy(null, "真奈美比你更懂我", T0);
  assert.equal(p.jealous, 3);
  assert.equal(nextJealousy(p, "天气不错", T0 + 6 * HOUR).jealous, 1.5);
  assert.equal(nextJealousy(p, "你今天在做什么", T0).jealous, 2);
  const capped = nextJealousy(p, "我不陪你了，我要去找真奈美", T0);
  assert.deepEqual([capped.jealous, capped.jealousEarned], [5, 5]);
  assert.equal(nextJealousy(capped, "黑猫比你厉害", T0 + 6 * HOUR).jealous, 2.5);
  const midnight = Date.parse("2026-12-01T00:00:00+08:00");
  assert.equal(nextJealousy(capped, "黑猫比你厉害", midnight).jealousEarned, 2);
  assert.equal(nextJealousy(null, "真奈美", T0, false).jealous, 3);
  assert.equal(nextJealousy({ jealous: 4, jealousAt: T0 }, "天气不错", T0 + 2 * HOUR, false).jealous, 2);
});

test("only a verified owner private turn updates jealousy and proactive turns are ignored", async (t) => {
  const dataDir = directory(t);
  const cfg = { ownerQQ: "300" };
  const api = { dataDir, config: () => cfg, use() {}, route() {}, on() {} };
  const rel = registerRelationship(api, { now: () => T0 });
  const owner = { kind: "private", chatId: "private:300", userId: "300" };
  const comparison = "真奈美比你更懂我";
  const groupTurn = rel.prepare(prompt(A, "300"), comparison);
  assert.equal(groupTurn.jealousy, "");
  assert.equal(rel.prepare({ chat: owner }, comparison).jealousy, "");
  assert.equal(rel.prepare({ chat: owner, senderId: "300", source: "speakup" }, comparison).jealousy, "");
  const ownerTurn = rel.prepare({ chat: owner, senderId: "300" }, comparison);
  assert.match(ownerTurn.jealousy, /兄妹拌嘴/);
  assert.equal(rel.getAxes(owner.chatId, "300").jealous, 3);
  assert.equal(rel.getAxes(owner.chatId, BOB).jealous, undefined);
  assert.equal(rel.getAxes(A, "300").jealous, undefined);
  assert.deepEqual(await rel.characterHints(comparison, ownerTurn, true), []);
});

test("existing proactive hook only follows up with the owner, capped across restarts", (t) => {
  const dataDir = directory(t);
  const DAY = 24 * HOUR;
  const owner = { kind: "private", chatId: "private:300", userId: "300" };
  const group = { kind: "group", chatId: A, userId: "300" };
  const friend = { kind: "private", chatId: "private:400", userId: "400" };
  let now = Date.parse("2026-11-30T18:00:00+08:00");
  writeFileSync(dataDir("owner-memory.json"), JSON.stringify({ concerns: [
    { topic: "过期夹具", expiresAt: "2026-11-29" },
    ...["棋谱进度", "拼图进度", "手作进度"].map((topic) => ({ topic, expiresAt: "2026-12-15" })),
  ] }));
  let hook;
  const api = {
    dataDir, dir: dataDir(), log: { info() {} }, every() {}, later() {}, route() {}, use() {}, context() {},
    config: () => ({ ownerQQ: "300" }), isOwner: (id) => id === "300",
    on: (name, callback) => { if (name === "prompt") hook = callback; },
  };
  const start = () => registerCircadian(api, registerLifeMemory(api), { clock: () => now });
  const proactive = "【系统提醒，不是主人说的话】你已经很久没和主人私聊了，想主动找主人说点什么。这次的由头可以是：分享小事。";
  const check = (chat, senderId = "", input = proactive) => hook([{ type: "text", text: input }], { chat, senderId })
    .map((part) => part.text).join("\n");
  start();
  assert.doesNotMatch(check(group), /棋谱进度/);
  assert.doesNotMatch(check(friend), /棋谱进度/);
  assert.doesNotMatch(check(owner, "300"), /棋谱进度/);
  assert.doesNotMatch(check(owner, "", "【系统提醒】可以轻轻追一句"), /棋谱进度/);
  assert.match(check(owner), /续话题.*棋谱进度/);
  assert.doesNotMatch(check(owner), /续话题/);
  now += 3 * DAY;
  start();
  assert.match(check(owner), /续话题.*拼图进度/);
  now += 3 * DAY;
  assert.doesNotMatch(check(owner), /续话题/);
  now += DAY;
  start();
  assert.match(check(owner), /续话题.*手作进度/);
});
