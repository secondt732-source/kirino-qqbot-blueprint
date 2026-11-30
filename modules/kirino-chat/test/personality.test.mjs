import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { BASE_AXES, decayEmotion, nextEmotion } from "../emotion.mjs";
import { registerRelationship } from "../relationship.mjs";
import { expressionChance, registerKirinoExpressions } from "../kirino-expressions.mjs";
import { normalizeSlotObj, registerCircadian } from "../circadian.mjs";

const A = "group:101", B = "group:102", ALICE = "201", BOB = "202";
const HOUR = 60 * 60_000;
const T0 = Date.parse("2026-11-30T10:00:00+08:00");
const prompt = (chatId, userId) => ({ chat: { kind: "group", chatId }, senderId: userId });

test("axes use different half lives, with an additional midnight decrease", () => {
  const light = nextEmotion(undefined, "你可真会吹", T0).state;
  assert.equal(light.tsun, 8);
  assert.equal(decayEmotion(light, T0 + HOUR / 2).tsun, 7.5);
  const strong = nextEmotion(undefined, "你脸圆", T0).state;
  assert.equal(decayEmotion(strong, T0 + 6 * HOUR).tsun, 8.5);
  const midnight = Date.parse("2026-11-30T23:30:00+08:00");
  const across = nextEmotion(undefined, "你脸圆", midnight).state;
  assert.equal(decayEmotion(across, midnight + 6 * HOUR).tsun, 7.75);
  assert.equal(decayEmotion(across, midnight + 6 * HOUR).tailLeft, 0);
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
    config: () => ({ stickers: { enabled: false } }), settings: () => ({}),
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
  const date = new Date(Date.now() + 8 * HOUR).toISOString().slice(0, 10);
  writeFileSync(dataDir("daily-life.json"), JSON.stringify({
    schemaVersion: 3, date, outfit: "隔离私聊夹具", slots: {},
  }));
  let context;
  registerCircadian({
    dataDir, log: { info() {} }, every() {}, later() {}, on() {}, route() {}, use() {},
    isOwner: (id) => id === "300", context: (callback) => { context = callback; },
  });
  assert.match(context({ chat: { kind: "private", userId: "300" } }), /隔离私聊夹具/);
  assert.doesNotMatch(context({ chat: { kind: "group", userId: "300" } }), /隔离私聊夹具/);
});
