import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { registerBond } from "../bond.mjs";
import { registerColdWar } from "../cold-war.mjs";
import { BASE_AXES } from "../emotion.mjs";
import { registerImpression } from "../impression.mjs";
import { registerInteractionEvents, registerInteractionObserver } from "../interaction-events.mjs";
import { DAY, activeFact, memoryMetadata } from "../memory-scope.mjs";
import { registerRelationship } from "../relationship.mjs";

const A = "group:401";
const B = "group:402";
const UID = "301";
const OTHER = "302";
const PRIVATE = "private:300";
const SCOPE = `${A}:user:${UID}`;

function fixture(t, settings = {}) {
  const root = mkdtempSync(join(tmpdir(), "kirino-interaction-events-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const hooks = new Map(), routes = new Map(), dispose = [], replies = [];
  const memory = { items: [] };
  const localDay = new Date(Date.now() + 8 * 3600_000);
  let time = localDay.setUTCHours(12, 0, 0, 0) - 8 * 3600_000;
  const now = () => time;
  const cfg = { ownerQQ: "300", allow: { groups: ["401", "402"] },
    ext: { "kirino-chat": { familiarGroups: ["401", "402"], ...settings } } };
  writeFileSync(join(root, "relationship-roster.json"), JSON.stringify({ oldMembers: { "401": [UID] } }));
  const api = {
    dataDir: (...parts) => join(root, ...parts), config: () => cfg,
    settings: () => ({ pythonBin: join(root, "fixture-python") }),
    isOwner: (uid) => uid === cfg.ownerQQ,
    on: (name, fn) => hooks.set(name, [...(hooks.get(name) || []), fn]),
    route: (name, fn) => routes.set(name, fn),
    later: () => () => {}, onDispose: (fn) => dispose.push(fn),
    reply: async (_msg, body) => replies.push(body), log: { info() {}, warn() {}, error() {} },
    use: () => ({ scopedPack: true, editScopedState: (fn) => fn(memory) }),
  };
  let coldWar, bond;
  const interactions = registerInteractionEvents(api, { coldWar: () => coldWar, now });
  const rel = registerRelationship(api, { interactions, now, readRepair: (...args) => bond.repairView(...args) });
  bond = registerBond(api, { interactions });
  coldWar = registerColdWar(api, { interactions, clock: now });
  registerImpression(api, { interactions, bond, relationship: rel, now, random: () => 0 });
  const frozen = new Set();
  registerInteractionObserver(api, { interactions, relationship: rel, canObserve: (scope) => !frozen.has(scope) });
  const json = (name) => JSON.parse(readFileSync(join(root, name), "utf8"));
  let nextId = 1;

  async function incoming(text, { chatId = A, userId = UID, mid = String(nextId++), mentioned = true, atOthers = false } = {}) {
    const msg = { chatId, userId, messageId: mid, kind: chatId.split(":")[0], text, wakeText: text, mentioned, atOthers };
    for (const fn of hooks.get("message")) if (await fn({ ...msg, raw: {} })) return { msg, claimed: true };
    if (msg.kind === "private") return { msg, reply: true };
    let decision = { reply: true, mode: "must" };
    for (const fn of hooks.get("group/decide")) decision = (await fn(decision, { msg, explicit: mentioned })) ?? decision;
    return { msg, reply: decision.reply };
  }

  function prepare(turn, { others = [], queryText = turn.msg.text } = {}) {
    const { chatId, userId, kind, messageId } = turn.msg;
    const triggers = [turn, ...others].map(({ msg }) => ({ mid: msg.messageId, uid: msg.userId }));
    const groupTurn = kind === "group" ? { triggers } : { source: "private-reply", receivedAt: now() };
    return rel.prepare({ chat: { chatId, kind, userId }, senderId: userId, groupTurn }, queryText);
  }

  return { interactions, incoming, prepare, memory, rel, bond, replies, json, frozen, now, config: cfg,
    advance: (ms) => { time += ms; },
    status: () => routes.get("/interaction-events/status")().handled,
    impression: () => routes.get("/impression/status")(),
    cold: () => routes.get("/cold-war/status")(),
    bonds: () => { for (const fn of dispose) fn(); return json("bonds.json").records; },
  };
}

test("mixed harassment and a landmine have only the cold-war effect, even on replay", async (t) => {
  const f = fixture(t);
  const turn = await f.incoming("滚蛋吧你 你脸圆", { mid: "42" });
  assert.equal(turn.reply, true);
  f.prepare(turn);
  assert.equal((await f.incoming(turn.msg.text, { mid: "42" })).claimed, true);
  assert.deepEqual(f.status(), { harassment: 1 });
  assert.equal(f.impression().harassmentEvents, 1);
  assert.equal(f.cold().globalFlags, 1);
  assert.equal(Object.values(f.json("cold-war-flags.json"))[0].strikes, 1);
  assert.equal(f.rel.getAxes(A, UID).tailLeft, 0);
  assert.equal(f.memory.items.length, 0);
  const bond = f.bonds()[SCOPE];
  assert.equal(bond.dailyDelta, 0);
  assert.equal(bond.msgs, 1);
  assert.equal(bond.impression, 50);
  assert.equal(bond.grudges?.length || 0, 0);
});

test("only directed apologies in an active cold war unfreeze, while later apologies score normally", async (t) => {
  const f = fixture(t);
  await f.incoming("滚蛋吧你");
  assert.equal((await f.incoming("滚蛋吧你")).claimed, true);
  assert.equal(f.cold().coldWarsTriggered, 1);
  assert.equal((await f.incoming("刚才不该这么说 对不起", { mentioned: false })).reply, false);
  assert.equal((await f.incoming("我不道歉")).claimed, true);
  assert.equal((await f.incoming("刚才不该这么说 对不起", { mentioned: false, atOthers: true })).reply, false);
  const apology = await f.incoming("刚才不该这么说 对不起", { mid: "99" });
  assert.equal(apology.claimed, true);
  await f.incoming(apology.msg.text, { mid: "99" });
  assert.equal(f.cold().forgivenEarly, 1);
  assert.equal(f.replies.length, 2);
  assert.equal(f.bonds()[SCOPE].impression, 50);
  await f.incoming("对不起 刚才不该这么说");
  assert.equal(f.bonds()[SCOPE].impression, 58);
  assert.deepEqual(f.status(), { harassment: 2, coldApology: 1, impression: 1 });
});

test("boundary events have a single scoped record and do not write an emotion or score penalty", async (t) => {
  const f = fixture(t);
  const turn = await f.incoming("朋友和兴趣你只能选一个 你还脸圆", { mid: "120" });
  assert.match(f.prepare(turn).axes, /划清这条边界/);
  f.prepare(turn);
  await f.incoming(turn.msg.text, { mid: "120" });
  assert.equal(f.memory.items.length, 1);
  assert.equal(f.memory.items[0].memoryV2.scope, SCOPE);
  assert.equal(f.rel.getAxes(A, UID).tsun, BASE_AXES.tsun);
  assert.equal(f.rel.getAxes(A, UID).tailLeft, 0);
  assert.equal(f.bonds()[SCOPE].impression, 50);
  const across = await f.incoming(turn.msg.text, { chatId: B, mid: "120" });
  assert.equal(across.reply, true);
  assert.equal(f.memory.items.length, 2);
  assert.deepEqual(f.status(), { boundary: 2 });
});

test("a merged turn uses original speakers and cannot duplicate a landmine or charge a bystander", async (t) => {
  const f = fixture(t);
  const landmine = await f.incoming("你脸真圆");
  const normal = await f.incoming("看看窗外天气", { userId: OTHER });
  const merged = landmine.msg.text + "\n" + normal.msg.text;
  assert.match(f.prepare(landmine, { others: [normal], queryText: merged }).axes, /短而冲/);
  assert.doesNotMatch(f.prepare(normal, { others: [landmine], queryText: merged }).axes, /短而冲|踩雷/);
  assert.equal(f.rel.getAxes(A, UID).tailLeft, 3);
  assert.equal(f.rel.getAxes(A, OTHER).tailLeft, 0);
  assert.equal(f.bonds()[SCOPE].impression, 50);
  f.advance(1000);
  const repair = await f.incoming("刚才不该这么说 对不起");
  assert.match(f.prepare(repair).axes, /缓和一次/);
  const repaired = f.json("relations.json");
  assert.equal(repaired.axes[SCOPE].lastInteractionAt, f.now());
  f.prepare(repair);
  assert.deepEqual(f.json("relations.json"), repaired);
  assert.equal(f.rel.getAxes(A, UID).tailLeft, 0);
  assert.equal(f.bonds()[SCOPE].impression, 58);
});

test("preferences expire normally or after a recognized apology while long boundaries stay scoped", async (t) => {
  const f = fixture(t);
  const start = f.now();
  const opinion = await f.incoming("梅露露不好看");
  assert.match(f.prepare(opinion).axes, /口味不同 简短带过/);
  await f.incoming("梅露露真垃圾");
  const across = await f.incoming(opinion.msg.text, { chatId: B });
  const inScope = (scope, type) => f.memory.items.find((item) => item.memoryV2.scope === scope && item.memoryV2.boundaryType === type);
  const local = inScope(SCOPE, "preference");
  const other = inScope(`${B}:user:${UID}`, "preference");
  const humiliation = inScope(SCOPE, "humiliation");
  assert.equal(local.memoryV2.expiresAt, start + 14 * DAY);
  assert.equal(other.memoryV2.expiresAt, start + 14 * DAY);
  assert.equal(humiliation.memoryV2.expiresAt, null);
  assert.equal(f.bonds()[SCOPE].impression, 50);
  const active = (item, at) => activeFact(item, memoryMetadata(item, "300"), at);
  assert.equal(active(other, start + 14 * DAY - 1), true);
  assert.equal(active(other, start + 14 * DAY), false);
  assert.equal(active(humiliation, start + 40 * DAY), true);
  await f.incoming(across.msg.text, { chatId: B, mid: across.msg.messageId });
  assert.equal(f.memory.items.length, 3);
  f.advance(60_000);
  const excuse = await f.incoming("对不起但梅露露不好看");
  f.prepare(excuse);
  assert.equal(local.memoryV2.expiresAt, f.now() + 14 * DAY);
  f.advance(60_000);
  const apology = await f.incoming("对不起，我刚才不该说梅露露不好看");
  f.prepare(apology);
  assert.equal(f.impression().recentChanges[0].reason, "apology");
  assert.equal(local.memoryV2.expiresAt, f.now() + DAY);
  assert.equal(active(local, f.now() + DAY), false);
  assert.equal(other.memoryV2.expiresAt, start + 14 * DAY);
  assert.equal(humiliation.memoryV2.expiresAt, null);
});

test("only the owner private command releases a scoped boundary, including legacy rows", async (t) => {
  const f = fixture(t, { boundaryEmotionEnabled: false });
  await f.incoming("梅露露真垃圾");
  await f.incoming("梅露露真垃圾", { chatId: B });
  const [old, other] = f.memory.items;
  const cmd = `/边界 解除 ${SCOPE} 羞辱`;
  assert.equal(old.memoryV2.boundaryType, undefined);
  assert.equal((await f.incoming(cmd, { chatId: PRIVATE, userId: "300" })).claimed, undefined);
  f.config.ext["kirino-chat"].boundaryEmotionEnabled = true;
  f.advance(1000);
  assert.equal((await f.incoming(cmd, { chatId: "private:" + UID })).claimed, true);
  assert.equal((await f.incoming(cmd, { userId: "300" })).claimed, true);
  assert.equal(old.invalidAt, undefined);
  assert.equal(f.replies.length, 0);
  assert.equal((await f.incoming(cmd, { chatId: PRIVATE, userId: "300" })).claimed, true);
  assert.deepEqual(f.replies, ["已解除指定边界"]);
  assert.equal(f.memory.items.length, 2);
  assert.equal(old.invalidAt, f.now());
  assert.equal(activeFact(old, memoryMetadata(old, "300"), f.now()), false);
  assert.equal(other.invalidAt, undefined);
  f.advance(2000);
  await f.incoming("梅露露真垃圾");
  assert.equal(f.memory.items.length, 2);
  assert.equal(activeFact(old, memoryMetadata(old, "300"), f.now()), true);
});

test("a replayed real owner prompt cannot gain jealousy twice", async (t) => {
  const f = fixture(t);
  const turn = await f.incoming("真奈美比你更懂我", { chatId: PRIVATE, userId: "300" });
  assert.match(f.prepare(turn).jealousy, /兄妹拌嘴/);
  f.prepare(turn);
  assert.equal(f.json("relations.json").axes[PRIVATE].jealous, 3);
  assert.equal(f.rel.getAxes(PRIVATE, "300").jealousEarned, 3);
});

test("boundary duration overrides are read for new writes and invalid values fall back", async (t) => {
  const f = fixture(t, { boundaryEmotion: { preferenceDays: 5, apologyDays: -1, jealousyDailyGain: 2 } });
  await f.incoming("我不喜欢梅露露");
  const [opinion] = f.memory.items;
  assert.equal(opinion.memoryV2.expiresAt, f.now() + 5 * DAY);
  f.advance(1000);
  const apology = await f.incoming("我刚才不该说梅露露不好看，对不起");
  f.prepare(apology);
  assert.equal(opinion.memoryV2.expiresAt, f.now() + DAY);
  const comparison = await f.incoming("真奈美比你更懂我", { chatId: PRIVATE, userId: "300" });
  f.prepare(comparison);
  assert.equal(f.rel.getAxes(PRIVATE, "300").jealous, 2);
});

test("one spam threshold hit charges impression once and bypasses familiar-score changes", async (t) => {
  const f = fixture(t);
  for (let i = 0; i < 8; i++) {
    await f.incoming("我在看窗外风景");
    f.advance(1000);
  }
  const before = f.bonds()[SCOPE];
  const turn = await f.incoming("我在看窗外风景", { mid: "88" });
  f.prepare(turn);
  await f.incoming(turn.msg.text, { mid: "88" });
  const after = f.bonds()[SCOPE];
  assert.equal(after.impression, before.impression - 4);
  assert.equal(after.dailyDelta, before.dailyDelta);
  assert.equal(f.rel.getAxes(A, UID).tailLeft, 0);
  assert.equal(f.status().impression, 1);
  assert.equal(f.cold().globalFlags, 0);
  const audit = f.impression().recentChanges[0];
  assert.equal(audit.reason, "spam");
  assert.equal(audit.before - audit.after, 4);
  assert.match(audit.messageRef, /^[0-9a-f]{24}$/u);
});

test("repeated questions are scoped by group and speaker and replay is not an extra question", async (t) => {
  const f = fixture(t);
  const question = "怎么冲咖啡？";
  await f.incoming(question, { mid: "88" });
  f.advance(10 * 60_000);
  assert.equal((await f.incoming(question, { mid: "88" })).claimed, true);
  await f.incoming(question, { chatId: B });
  await f.incoming(question, { userId: OTHER });
  await f.incoming(question);
  assert.equal(f.status().impression, undefined);
  f.advance(10 * 60_000);
  await f.incoming(question);
  assert.equal(f.status().impression, 1);
  assert.equal(f.impression().recentChanges[0].reason, "repeat");
  await f.incoming(question, { chatId: B });
  assert.equal(f.status().impression, 1);
});

test("private input and frozen member scope keep the same ownership and isolation", async (t) => {
  const f = fixture(t);
  const bad = await f.incoming("你脸太圆", { chatId: PRIVATE, userId: "300" });
  assert.match(f.prepare(bad).axes, /短而冲/);
  assert.equal(f.rel.getAxes(PRIVATE, "300").tailLeft, 3);
  assert.equal(f.rel.getAxes(A, "300").tailLeft, 0);
  f.frozen.add(SCOPE);
  await f.incoming("朋友和兴趣你只能选一个");
  assert.equal(f.memory.items.length, 0);
});
