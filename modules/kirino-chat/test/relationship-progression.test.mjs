import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { registerInteractionEvents } from "../interaction-events.mjs";
import { registerRelationship } from "../relationship.mjs";

const T0 = Date.parse("2026-12-01T23:55:00+08:00");
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const A = "group:101", B = "group:102", C = "group:103";
const ALICE = "201", BOB = "202", OWNER = "203";

function fixture(t, { roster, records, settings = {} } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "kirino-relationship-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  if (roster) writeFileSync(join(dir, settings.relationshipRosterFile ?? "relationship-roster.json"), JSON.stringify(roster));
  if (records) writeFileSync(join(dir, "relations.json"), JSON.stringify({ users: records }));
  const config = { ownerQQ: OWNER, ext: { "kirino-chat": settings } };
  let time = T0, nextId = 0, relationship, hooks;
  const logs = [];
  function restart() {
    hooks = new Map();
    const api = { dataDir: (file) => join(dir, file), config: () => config, route() {},
      log: { info: (line) => logs.push(line), warn: (line) => logs.push(line) },
      on: (name, fn) => hooks.set(name, [...(hooks.get(name) || []), fn]) };
    const now = () => time;
    const interactions = registerInteractionEvents(api, { now });
    relationship = registerRelationship(api, { now, interactions });
    return relationship;
  }
  restart();
  function inbound(chatId, userId, text, { explicit = false, replyId, atOthers = false, mid = String(++nextId) } = {}) {
    const kind = chatId.split(":")[0];
    const msg = { kind, chatId, userId, messageId: mid, wakeText: text, replyId, atOthers };
    for (const hook of hooks.get("message")) hook(msg);
    if (kind === "group") {
      for (const hook of hooks.get("group/decide")) hook({ reply: true }, { msg, explicit });
    }
    return { uid: userId, mid };
  }
  function prepared(chatId, uid, text, triggers = [], source) {
    const kind = chatId.split(":")[0];
    const info = { chat: { kind, chatId, userId: uid }, senderId: uid, groupTurn: { triggers }, source };
    return relationship.prepare(info, text);
  }
  const prepare = (...args) => prepared(...args).tier;
  return { restart, logs,
    inbound, prepare, prepared,
    turn: (chatId, uid, text, options) => prepare(chatId, uid, text, [inbound(chatId, uid, text, options)]),
    read: (chatId, uid) => relationship.resolveTier(uid, chatId, "", false),
    latest: () => JSON.parse(readFileSync(join(dir, "relations.json"), "utf8")).users,
    outgoing: (chatId, triggers = []) => hooks.get("activity")[0]({ kind: "out", confirmed: 1, chatId, groupTurn: { triggers } }),
    advance: (amount) => { time += amount; },
  };
}

test("ordinary groups require L1, three Beijing dates and a topic opened by the same speaker", (t) => {
  const f = fixture(t);
  assert.equal(f.turn(A, ALICE, "看了梅露露", { explicit: true }), "L0");
  assert.equal(f.turn(A, ALICE, "看见晚霞"), "L0");
  f.advance(6 * MINUTE);
  assert.equal(f.turn(A, ALICE, "刚买了面包"), "L1");
  assert.equal(f.turn(A, ALICE, "想聊点动画"), "L1");
  f.advance(DAY);
  assert.equal(f.turn(A, ALICE, "今天晒被子"), "L1");
  assert.equal(f.turn(A, ALICE, "今天来聊动画"), "L2");
  assert.equal(f.read(B, ALICE), "L0");
  assert.equal(f.read(A, BOB), "L0");
  assert.equal(f.latest()[`${A}:user:${ALICE}`].activeDays.length, 3);
  f.restart();
  assert.equal(f.read(A, ALICE), "L2");
});

test("a quote, another speaker, an immediate follow-up and bot speakup cannot provide opener evidence", (t) => {
  const f = fixture(t);
  for (let i = 0; i < 5; i++) f.turn(A, ALICE, "今天回家散步");
  f.advance(DAY);
  f.turn(A, ALICE, "看看外面天色");
  f.advance(DAY);
  const quoted = f.inbound(A, ALICE, "我来继续上条话题", { explicit: true, replyId: "some-mid" });
  const bobsOpener = f.inbound(A, BOB, "你今天吃过什么", { explicit: true });
  assert.equal(f.prepare(A, ALICE, "我来继续上条话题\n你今天吃过什么", [quoted, bobsOpener]), "L1");
  f.outgoing(A);
  assert.equal(f.turn(A, ALICE, "还有面包吗", { explicit: true }), "L1");
  assert.equal(f.prepare(A, ALICE, "今天蓝天很亮", [], "speakup"), "L1");
  assert.equal(f.latest()[`${A}:user:${ALICE}`].progressTurns, 8);
  f.advance(6 * MINUTE);
  f.outgoing(A, [bobsOpener]);
  assert.equal(f.turn(A, ALICE, "要不要聊聊旅行", { explicit: true }), "L2");
});

test("the effective roster seeds only listed old members and surface classification caps L1", (t) => {
  const settings = { relationshipRosterFile: "approvals.json", surfaceGroups: ["103"], familiarGroups: ["199"] };
  const records = { [`${A}:user:${ALICE}`]: { turns: 25, otaku: true, updatedAt: T0 } };
  const roster = { surfaceGroups: [], familiarGroups: ["101", "102", "103"],
    oldMembers: { "101": [ALICE], "103": [ALICE] } };
  const f = fixture(t, { roster, records, settings });
  assert.equal(f.read(A, ALICE), "L2");
  assert.equal(f.turn(A, ALICE, "今天天气不错"), "L2");
  assert.equal(f.read(B, ALICE), "L1");
  assert.equal(f.read(A, BOB), "L1");
  assert.equal(f.read("group:199", ALICE), "L0");
  assert.equal(f.read(C, ALICE), "L0");
  for (let day = 0; day < 3; day++) {
    for (let i = 0; i < 5; i++) f.turn(C, ALICE, "最近在看动画", { explicit: true });
    f.advance(DAY);
  }
  assert.equal(f.read(C, ALICE), "L1");
  for (const group of [A, B, C]) assert.notEqual(f.read(group, OWNER), "L3");
  assert.equal(f.read("private:" + OWNER, OWNER), "L3");
  const summary = JSON.parse(f.logs[0].slice(f.logs[0].indexOf("{")));
  assert.equal(summary.familiarGroups.length, 2);
  assert.deepEqual(summary.familiarGroups.map(({ oldMembers }) => oldMembers.length), [1, 0]);
  assert.equal(summary.surfaceGroups.length, 1);
  assert.doesNotMatch(f.logs[0], /"(?:101|102|103|201|202|203)"/);
});

test("inactivity drops a tier at each 30 day boundary and the return starts new progress", (t) => {
  const rec = { turns: 20, otaku: true, tier: "L2_PARTNER", progressTurns: 20,
    updatedAt: T0, activeDays: [1, 2, 3], initiated: true };
  const f = fixture(t, { records: { [`${A}:user:${ALICE}`]: rec, [`${B}:user:${ALICE}`]: rec } });
  f.advance(30 * DAY - 1);
  assert.equal(f.read(A, ALICE), "L2_PARTNER");
  f.advance(1);
  assert.equal(f.read(A, ALICE), "L2");
  assert.equal(f.latest()[`${A}:user:${ALICE}`].tier, "L2_PARTNER");
  assert.equal(f.turn(A, ALICE, "今天回来聊动画", { explicit: true }), "L2");
  assert.equal(f.latest()[`${A}:user:${ALICE}`].activeDays.length, 1);
  assert.equal(f.latest()[`${A}:user:${ALICE}`].progressTurns, 1);
  f.restart();
  assert.equal(f.read(A, ALICE), "L2");
  f.advance(30 * DAY);
  assert.equal(f.read(A, ALICE), "L1");
  assert.equal(f.read(B, ALICE), "L1");
  assert.equal(f.read("private:" + OWNER, OWNER), "L3");
});

test("legacy and roster tiers decay independently and proactive or unrelated turns do not renew them", (t) => {
  const legacy = { turns: 9, coolTurns: 2, updatedAt: T0 };
  const f = fixture(t, {
    roster: { familiarGroups: ["101"], oldMembers: { "101": [ALICE] } },
    records: { [`${A}:user:${ALICE}`]: legacy, [`${B}:user:${ALICE}`]: { ...legacy, coolTurns: 0 } },
  });
  assert.equal(f.read(A, ALICE), "L2");
  assert.equal(f.read(B, ALICE), "L1");
  f.advance(30 * DAY - 1);
  f.prepare(A, ALICE, "定时开场", [], "speakup");
  f.turn(B, BOB, "天气不错");
  assert.equal(f.latest()[`${A}:user:${ALICE}`].updatedAt, T0);
  assert.equal(f.latest()[`${B}:user:${ALICE}`].updatedAt, T0);
  f.advance(1);
  assert.equal(f.read(A, ALICE), "L1");
  assert.equal(f.read(B, ALICE), "L0");
  f.advance(30 * DAY - 1);
  assert.equal(f.read(A, ALICE), "L1");
  f.advance(1);
  assert.equal(f.read(A, ALICE), "L0");
  assert.equal(f.turn(A, ALICE, "回来聊动画", { explicit: true }), "L0");
  assert.equal(f.latest()[`${A}:user:${ALICE}`].progressTurns, 1);
  assert.equal(f.latest()[`${A}:user:${ALICE}`].coolTurns, 0);
  assert.equal(f.read(`private:${OWNER}`, OWNER), "L3");
});

test("replayed group prompts do not add relationship progress and the switch restores old tier advancement", (t) => {
  const settings = { familiarGroups: ["102"] };
  const f = fixture(t, { settings });
  assert.equal(f.read(B, ALICE), "L1");
  const row = f.inbound(A, ALICE, "我来聊聊梅露露动画", { explicit: true });
  for (let i = 0; i < 3; i++) assert.equal(f.prepare(A, ALICE, "我来聊聊梅露露动画", [row]), "L0");
  assert.equal(f.latest()[`${A}:user:${ALICE}`].progressTurns, 1);
  settings.relationshipProgressionEnabled = false;
  assert.equal(f.read(A, ALICE), "L2");
  assert.equal(f.read(B, ALICE), "L2");
  assert.equal(f.read(A, OWNER), "L0");
});

test("only a list-free private conversation with an actual inbound opener can progress beyond L1", (t) => {
  const f = fixture(t);
  const chat = `private:${BOB}`;
  assert.equal(f.turn(chat, BOB, "聊动画和最近看到的番", { replyId: "old-inbound" }), "L0");
  f.advance(DAY);
  assert.equal(f.turn(chat, BOB, "那部动画不错", { replyId: "old-inbound" }), "L0");
  f.advance(DAY);
  assert.equal(f.turn(chat, BOB, "我想问点动漫相关的", { replyId: "old-inbound" }), "L1");
  assert.equal(f.turn(chat, BOB, "梅露露在哪里播"), "L2");
  assert.equal(f.read(A, BOB), "L0");
});

test("micro-behavior keeps cooldown by member and group, and gives owner-only consultation cues", (t) => {
  const f = fixture(t, { settings: { microBehaviorEnabled: true }, roster: { familiarGroups: ["101", "102"],
    oldMembers: { "101": [ALICE, BOB], "102": [ALICE] } } });
  const praise = "你是田径天才";
  const submit = (chat, user, text) => f.prepared(chat, user, text, [f.inbound(chat, user, text)]).micro;
  const first = f.inbound(A, ALICE, praise);
  assert.match(f.prepared(A, ALICE, praise, [first]).micro, /练出来/);
  assert.equal(f.prepared(A, ALICE, praise, [first]).micro, "");
  assert.equal(submit(A, ALICE, praise), "");
  assert.match(submit(A, BOB, praise), /练出来/);
  assert.match(submit(B, ALICE, praise), /练出来/);
  assert.equal(submit(C, ALICE, praise), "");
  assert.equal(submit(B, ALICE, "你最近有什么烦恼"), "");
  assert.match(submit(`private:${OWNER}`, OWNER, "你最近有什么烦恼"), /人生咨询/);
  f.advance(30 * MINUTE);
  assert.match(submit(A, ALICE, praise), /练出来/);
});
