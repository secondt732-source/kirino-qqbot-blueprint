import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { registerColdWar } from "../cold-war.mjs";
import { registerImpression } from "../impression.mjs";
import { registerInteractionEvents } from "../interaction-events.mjs";
import { saveObject } from "../memory-scope.mjs";

const A = "group:401";
const B = "group:402";
const UID = "301";
const OWNER = "300";
const BOT = "303";
const BAD = "滚蛋吧你";
const MIDNIGHT = Date.parse("2026-12-02T00:00:00+08:00");
const MINUTE = 60_000;

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "kirino-cold-war-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const config = { botQQ: BOT, ownerQQ: OWNER, ext: { "kirino-chat": {} } };
  const replies = [], logs = [], lookups = [], impressions = [];
  let hooks, routes, quote;
  let now = MIDNIGHT - 75 * MINUTE;
  let sequence = 100;

  function restart() {
    hooks = new Map();
    routes = new Map();
    const api = {
      dataDir: (...parts) => join(root, ...parts), config: () => config, isOwner: (uid) => uid === OWNER,
      on: (event, fn) => hooks.set(event, [...(hooks.get(event) || []), fn]), route: (path, fn) => routes.set(path, fn),
      log: { info: (line) => logs.push(line), warn: (line) => logs.push(line) },
      reply: async (msg, line) => replies.push({ chatId: msg.chatId, line }),
      onebot: async (action, args) => {
        assert.equal(action, "get_msg");
        lookups.push(args.message_id);
        if (quote instanceof Error) throw quote;
        return { data: quote };
      },
    };
    let coldWar;
    const interactions = registerInteractionEvents(api, { coldWar: () => coldWar, now: () => now });
    coldWar = registerColdWar(api, { interactions, clock: () => now });
    const bond = {
      impressionView: () => ({ band: 3 }), impressionDistribution: () => ({}),
      applyImpression: (_chat, _uid, signal) => { impressions.push(signal); return { band: 3 }; },
    };
    registerImpression(api, { bond, interactions, coldWar, now: () => now });
  }

  async function deliver(text, opts = {}) {
    const { chatId = A, userId = UID, mentioned = true, atOthers = false, replyId = "", mid = String(sequence++) } = opts;
    const msg = { chatId, userId, kind: chatId.split(":")[0], mentioned, atOthers, replyId, messageId: mid,
      text, wakeText: text, raw: { self_id: BOT },
    };
    for (const fn of hooks.get("message")) if (await fn(msg)) return { claimed: true };
    let decision = { reply: true, mode: "must" };
    if (msg.kind === "group") {
      for (const fn of hooks.get("group/decide")) decision = (await fn(decision, { msg, explicit: mentioned })) ?? decision;
    }
    return decision;
  }

  restart();
  return { config, restart, deliver, replies, logs, lookups, impressions,
    advance: (minutes) => { now += minutes * MINUTE; }, time: () => now,
    setQuote: (value) => { quote = value; },
    status: () => routes.get("/cold-war/status")(),
    impressionStatus: () => routes.get("/impression/status")(),
    save: (value) => saveObject(join(root, "cold-war-flags.json"), value),
    data: () => JSON.parse(readFileSync(join(root, "cold-war-flags.json"), "utf8")),
  };
}

async function trigger(f, opts = {}) {
  await f.deliver(BAD, opts);
  assert.equal((await f.deliver(BAD, opts)).claimed, true);
}

test("two strikes across groups mute only that account and keep group display anonymous", async (t) => {
  const f = fixture(t);
  assert.equal((await f.deliver(BAD, { chatId: A, mid: "20" })).reply, true);
  assert.equal((await f.deliver(BAD, { chatId: B, mid: "20" })).claimed, true);
  assert.equal((await f.deliver("普通对话", { chatId: A, mentioned: false })).reply, false);
  assert.equal((await f.deliver("普通对话", { chatId: B, userId: "302" })).reply, true);
  assert.equal((await f.deliver("普通对话", { chatId: `private:${UID}` })).reply, true);
  assert.deepEqual(f.replies.map((row) => row.chatId), [B]);
  assert.match(f.replies[0].line, /5 分钟/);
  const status = f.status();
  assert.equal(status.active.length, 1);
  assert.deepEqual(Object.values(status.groups), [1, 1]);
  assert.equal(status.active[0].level, 1);
  assert.doesNotMatch(JSON.stringify(status), /group:401|group:402|user:301|滚蛋吧你/);
});

test("five minutes, thirty minutes and Beijing midnight are measured from each escalation", async (t) => {
  const f = fixture(t);
  await trigger(f);
  assert.equal(f.status().active[0].remainSec, 300);
  f.advance(5);
  await trigger(f);
  assert.equal(f.status().active[0].remainSec, 1800);
  assert.match(f.replies.at(-1).line, /30 分钟/);
  f.advance(30);
  await trigger(f);
  assert.equal(f.status().active[0].remainSec, (MIDNIGHT - f.time()) / 1000);
  assert.match(f.replies.at(-1).line, /明天/);
  assert.deepEqual(f.impressionStatus().coldWarEscalations.levels, { 1: 1, 2: 1, 3: 1 });
  assert.equal(f.impressionStatus().coldWarEscalations.recent[0].untilMidnight, true);
  assert.deepEqual(f.impressions, []);
  f.advance(40);
  assert.deepEqual(f.status().active, []);
  await trigger(f);
  assert.equal(f.status().active[0].level, 1);
  assert.equal(f.status().active[0].remainSec, 300);
});

test("early apology clears the shared mute but keeps the day's escalation step", async (t) => {
  const f = fixture(t);
  await trigger(f);
  assert.equal((await f.deliver("刚才不该这么说 对不起", { chatId: B })).claimed, true);
  assert.equal(f.status().active.length, 0);
  assert.equal(f.status().forgivenEarly, 1);
  assert.deepEqual(f.impressions, []);
  assert.equal((await f.deliver("普通对话", { chatId: A })).reply, true);
  await trigger(f);
  assert.equal(f.status().active[0].level, 2);
  assert.equal(f.replies.length, 3);
});

test("concurrent hits for the same account enter one shared cold war and send one line", async (t) => {
  const f = fixture(t);
  await Promise.all([f.deliver(BAD, { chatId: A }), f.deliver(BAD, { chatId: B }), f.deliver(BAD, { chatId: A })]);
  assert.equal(f.replies.length, 1);
  assert.equal(f.status().active[0].level, 1);
  assert.equal(f.status().active[0].remainSec, 300);
  assert.equal(Object.values(f.data())[0].strikes, 3);
});

test("owner relief requires an explicit mention or a verified same-group quote of the bot", async (t) => {
  for (const [label, options, quote, seconds, lookups] of [
    ["explicit mention", { mentioned: true }, null, 120, 0],
    ["same group bot quote", { mentioned: false, replyId: "26" }, { message_type: "group", group_id: "401", sender: { user_id: BOT } }, 120, 2],
    ["other member quote", { mentioned: false, replyId: "26" }, { message_type: "group", group_id: "401", sender: { user_id: UID } }, 300, 1],
    ["cross-group quote", { mentioned: false, replyId: "26" }, { message_type: "group", group_id: "402", sender: { user_id: BOT } }, 300, 1],
    ["unknown target", { mentioned: false }, null, 300, 0],
    ["mentions others as well", { mentioned: true, atOthers: true }, null, 300, 0],
    ["failed lookup", { mentioned: false, replyId: "26" }, new Error("fixture"), 300, 1],
  ]) {
    await t.test(label, async (t) => {
      const f = fixture(t);
      f.setQuote(quote);
      await trigger(f, { ...options, userId: OWNER });
      assert.equal(f.status().active[0].remainSec, seconds);
      assert.equal(f.status().escalations.recent[0].ownerException, seconds === 120);
      assert.equal(f.lookups.length, lookups);
    });
  }
});

test("a strike against someone else cannot gain the owner exception by switching targets", async (t) => {
  const f = fixture(t);
  await f.deliver(BAD, { userId: OWNER, mentioned: false, atOthers: true });
  assert.equal((await f.deliver(BAD, { userId: OWNER, mentioned: true })).claimed, true);
  assert.equal(f.status().active[0].remainSec, 300);
});

test("the owner exception keeps its two-minute duration while ordinary escalation retains the step", async (t) => {
  const f = fixture(t);
  await trigger(f, { userId: OWNER });
  f.advance(2);
  await trigger(f, { userId: OWNER });
  assert.equal(f.status().active[0].level, 2);
  assert.equal(f.status().active[0].remainSec, 120);
  f.advance(2);
  await trigger(f, { userId: OWNER, mentioned: false });
  assert.equal(f.status().active[0].level, 3);
  assert.equal(f.status().active[0].remainSec, (MIDNIGHT - f.time()) / 1000);
});

test("existing flags load intact and replayed strikes remain deduplicated after restart", async (t) => {
  const f = fixture(t);
  f.save({ legacy: { strikes: 7, at: f.time() - 2 * MINUTE } });
  f.restart();
  await f.deliver(BAD, { mid: "10" });
  f.restart();
  assert.equal((await f.deliver(BAD, { mid: "10" })).claimed, true);
  assert.equal(f.status().active.length, 0);
  assert.equal(Object.entries(f.data()).find(([name]) => name !== "legacy")[1].strikes, 1);
  assert.deepEqual(f.data().legacy, { strikes: 7, at: f.time() - 2 * MINUTE });
  assert.equal((await f.deliver(BAD, { mid: "11", chatId: B })).claimed, true);
  f.restart();
  assert.equal((await f.deliver("普通发言", { mentioned: false })).reply, false);
  assert.equal(f.status().active[0].remainSec, 300);
  assert.equal(f.impressionStatus().coldWarEscalations.levels[1], 1);
});

test("configurable windows and the legacy group-local switch use their intended defaults", async (t) => {
  const f = fixture(t);
  f.config.ext["kirino-chat"].coldWar = { strikeWindowSec: 60, firstSec: 62, secondSec: 10, ownerSec: 20 };
  await f.deliver(BAD);
  f.advance(2);
  assert.equal((await f.deliver(BAD)).reply, true);
  assert.equal((await f.deliver(BAD)).claimed, true);
  assert.match(f.replies.at(-1).line, /62 秒/);
  assert.equal(f.status().settings.secondSec, 62);
  f.config.ext["kirino-chat"].coldWarLadderEnabled = false;
  assert.equal((await f.deliver("普通发言", { chatId: A })).reply, true);
  await trigger(f);
  assert.equal((await f.deliver("普通发言", { chatId: A, mentioned: false })).reply, false);
  assert.equal((await f.deliver("普通发言", { chatId: B })).reply, true);
});
