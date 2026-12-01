import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { getSlotId } from "../circadian.mjs";
import { registerDeAi, replyDelayMs } from "../deai.mjs";
import { buildFidelityReview } from "../fidelity-review.mjs";
import { isDeepNight } from "../impression.mjs";
import { beijingHour, inTimeWindow, registerTimeWindows, timeWindows } from "../time-windows.mjs";
import { registerTypingPresence } from "../typing-presence.mjs";
import { patchQuietFile } from "../../../scripts/patch-aurabot-quiet.mjs";

const at = (hm, date = "2026-12-01") => Date.parse(`${date}T${hm}:00+08:00`);
const owner = { kind: "private", chatId: "private:300", userId: "300" };
const visitor = { kind: "private", chatId: "private:301", userId: "301" };
const group = { kind: "group", chatId: "group:401", userId: "301" };
const reply = { reply: true, mode: "must" };
const text = [{ kind: "text", value: "今天怎么了" }];
const privateTurn = (receivedAt) => ({ source: "private-reply", receivedAt });
const groupTurn = (receivedAt, ...uids) => ({ receivedAt, triggers: uids.map((uid) => ({ uid })) });

function fixture() {
  let clock = at("02:00");
  let draw = 0;
  const cfg = { enabled: true, ownerQQ: "300", ext: { "kirino-chat": { deepSleepBehaviorEnabled: true } } };
  const hooks = new Map(), routes = new Map(), receipts = [];
  const api = { config: () => cfg, on: (name, fn) => hooks.set(name, [...hooks.get(name) || [], fn]),
    route: (name, fn) => routes.set(name, fn), every() {}, onebot: async (action) => receipts.push(action) };
  const controls = registerTimeWindows(api, { clock: () => clock, random: () => draw });
  registerTypingPresence(api);
  return { cfg, hooks, controls, receipts, status: () => routes.get("/time-windows/status")(),
    time: (value) => { clock = value; }, draw: (value) => { draw = value; },
    claimed: (msg) => hooks.get("message").some((handle) => handle({ ...msg, timeWindowsAt: clock })),
    decide: (msg, base = reply) => hooks.get("group/decide")[0](base, { msg, now: clock, timeWindowsHour: beijingHour(clock) }),
    items: (chatId, groupTurn, items = text) => hooks.get("reply/items")[0](items, { chatId, groupTurn }),
    sent: (chatId, groupTurn, confirmed = 1) => hooks.get("activity")[0]({ kind: "out", chatId, groupTurn, confirmed, spoken: "昨晚睡着了……今天怎么了" }),
  };
}

test("the three Beijing windows agree at midnight and morning boundaries", () => {
  const windows = timeWindows();
  const states = (hm) => Object.values(windows).map((window) => inTimeWindow(beijingHour(at(hm)), window));
  assert.deepEqual(states("22:59"), [false, false, false]);
  assert.deepEqual(states("23:00"), [true, false, false]);
  assert.deepEqual(states("00:00"), [true, true, false]);
  assert.deepEqual(states("01:59"), [true, true, false]);
  assert.deepEqual(states("02:00"), [true, false, true]);
  assert.deepEqual(states("05:59"), [true, false, true]);
  assert.deepEqual(states("06:00"), [true, false, false]);
  assert.deepEqual(states("08:00"), [false, false, false]);
  const f = fixture();
  f.cfg.group = { quietHours: [22, 7], overrides: { 401: { quietHours: [21, 9] } } };
  assert.deepEqual(f.controls.groupQuiet("402", at("23:00")), { quietHours: [22, 7], hour: 23 });
  f.cfg.ext["kirino-chat"].timeWindows = { quiet: [23, 8], noDelay: [24, 2], deepSleep: [3, 5] };
  assert.deepEqual(f.controls.groupQuiet("401", at("23:00")), { quietHours: [21, 9], hour: 23 });
  assert.deepEqual(f.controls.groupQuiet("402", at("23:00")), { quietHours: [23, 8], hour: 23 });
  assert.deepEqual(f.status().timeWindows.noDelay, [0, 2]);
  assert.equal(getSlotId(2, f.status().timeWindows), "late_night");
  assert.equal(getSlotId(3, f.status().timeWindows), "deep_sleep");
  assert.equal(isDeepNight(at("02:30"), f.status().timeWindows), false);
  const rows = [{ t: at("02:30"), chatId: visitor.chatId, uid: visitor.userId, who: "friend", text: "你好" },
    { t: at("02:30") + 1, chatId: visitor.chatId, who: "bot", text: "回来了" }];
  assert.equal(buildFidelityReview(rows, at("07:00")).instantLong.denominator, 1);
  assert.equal(buildFidelityReview(rows, at("07:00"), Math.random, f.status().timeWindows).instantLong.denominator, 0);
});

test("eligible deepSleep replies get a single first-bubble delay within 3–8 seconds", () => {
  const args = { chatId: group.chatId, chars: 50, time: at("02:00"), deepSleepEnabled: true };
  assert.equal(replyDelayMs(args, () => 0), 3000);
  assert.equal(replyDelayMs(args, () => 0.5), 5500);
  assert.equal(replyDelayMs(args, () => 1), 8000);
  assert.equal(replyDelayMs({ ...args, time: at("01:59") }), 0);
  assert(replyDelayMs({ ...args, time: at("06:00") }, () => 0.5) < 3000);
  assert.equal(replyDelayMs({ ...args, exempt: true }), 0);
  assert.equal(replyDelayMs({ ...args, deepSleepEnabled: false }), 0);
});

test("the reply hook keeps owner and merged explicit mentions free of the added delay", async () => {
  const f = fixture();
  const waits = [];
  const hooks = new Map();
  registerDeAi({ config: () => f.cfg, on: (name, fn) => hooks.set(name, fn), route() {}, rule() {} },
    { clock: () => at("03:00"), wait: async (ms) => waits.push(ms) });
  const send = hooks.get("reply");
  const incoming = privateTurn(at("03:00"));
  await send("你好", { chatId: owner.chatId, groupTurn: incoming });
  await send("你好", { chatId: group.chatId, groupTurn: { receivedAt: at("03:00"), triggers: [{ mentioned: false }, { mentioned: true }] } });
  await send("你好", { chatId: visitor.chatId });
  assert.deepEqual(waits, []);
  await send("你好", { chatId: visitor.chatId, groupTurn: incoming });
  await send("你好", { chatId: group.chatId, groupTurn: groupTurn(at("03:00"), "301") });
  assert.equal(waits.length, 2);
  assert(waits.every((ms) => ms >= 3000 && ms <= 8000));
});

test("real mentions and the verified owner private chat bypass the deepSleep draw", () => {
  const f = fixture();
  f.draw(0.2999);
  assert.equal(f.claimed(visitor), true);
  assert.deepEqual(f.receipts, []);
  assert.equal(f.claimed(owner), false);
  assert.deepEqual(f.receipts, ["mark_msg_as_read"]);
  assert.equal(f.decide({ ...group, mentioned: true }), reply);
  assert.equal(f.decide({ ...group, userId: owner.userId }).reply, false);
  assert.equal(f.decide(group, { reply: false }).reply, false);
  f.draw(0.30);
  assert.equal(f.decide(group), reply);
  assert.equal(f.claimed(visitor), false);
  f.cfg.ext["kirino-chat"].deepSleepSkipChance = 1;
  assert.equal(f.decide(group).reply, false);
  assert.equal(f.hooks.get("message")[0](visitor), false);
  assert.equal(f.hooks.get("group/decide")[0](reply, { msg: group, now: at("02:00") }), reply);
  f.cfg.ext["kirino-chat"].deepSleepBehaviorEnabled = false;
  assert.equal(f.decide(group), reply);
  assert.equal(f.claimed(visitor), false);
  assert.equal(f.status().skippedPrivate, 1);
  assert.equal(f.status().skippedGroup, 2);
});

test("the wake-up line is scoped to a later conversational reply and clears after confirmation", () => {
  const f = fixture();
  f.claimed(visitor);
  f.decide(group);
  f.time(at("08:00"));
  const turn = privateTurn(at("07:00"));
  assert.equal(f.items(owner.chatId, turn), text);
  assert.equal(f.items(visitor.chatId, { source: "speakup", receivedAt: at("07:00") }), text);
  assert.equal(f.items(visitor.chatId, privateTurn(at("05:59"))), text);
  assert.match(f.items(visitor.chatId, turn)[0].value, /^昨晚睡着了/);
  f.sent(visitor.chatId, turn, 0);
  assert.match(f.items(visitor.chatId, turn)[0].value, /^昨晚睡着了/);
  f.sent(visitor.chatId, turn);
  assert.equal(f.items(visitor.chatId, turn), text);
  assert.equal(f.items("group:402", groupTurn(at("07:00"), "301")), text);
  assert.equal(f.items(group.chatId, groupTurn(at("07:00"), "302")), text);
  assert.equal(f.items(group.chatId, groupTurn(at("07:00"), "301", "302")), text);
  assert.match(f.items(group.chatId, groupTurn(at("07:00"), "301"))[0].value, /^昨晚睡着了/);
  f.time(at("08:00", "2026-12-02"));
  assert.equal(f.items(group.chatId, groupTurn(at("07:00", "2026-12-02"), "301")), text);
});

test("the Aurabot patch compiles, preserves the quiet patch, and reverses cleanly", (t) => {
  const source = process.env.AURABOT_PLUGIN_DIR;
  if (!source) { t.skip("缺少宿主路径"); return; }
  const root = mkdtempSync(join(tmpdir(), "kirino-time-windows-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "src/chat"), { recursive: true });
  for (const name of ["package.json", "src/host.js", "src/chat/hub.js"]) copyFileSync(join(source, name), join(root, name));
  const hub = join(root, "src/chat/hub.js");
  const host = join(root, "src/host.js");
  const originalHub = patchQuietFile("src/chat/hub.js", readFileSync(hub, "utf8"));
  const originalHost = readFileSync(host, "utf8");
  writeFileSync(hub, originalHub);
  const script = fileURLToPath(new URL("../../../scripts/patch-aurabot-time-windows.mjs", import.meta.url));
  const run = (...args) => execFileSync(process.execPath, [script, ...args, root], { encoding: "utf8" });
  run();
  const patchedHub = readFileSync(hub, "utf8");
  const patchedHost = readFileSync(host, "utf8");
  assert.match(patchedHub, /mentioned: msg\.mentioned \} : null/);
  assert.match(patchedHub, /source: 'private-reply', receivedAt: p\.receivedAt/);
  assert.match(patchedHub, /hook[s]\.items\(items, \{ chatId, text, userText: opts\.userText \|\| '', groupTurn: opts\.groupTurn \}/);
  assert.match(patchedHost, /timeWindows\?\.groupQuiet\(groupId, now\)/);
  run();
  assert.equal(readFileSync(hub, "utf8"), patchedHub);
  assert.equal(readFileSync(host, "utf8"), patchedHost);
  for (const file of [hub, host]) execFileSync(process.execPath, ["--check", file]);
  run("--revert");
  run("--revert");
  assert.equal(readFileSync(hub, "utf8"), originalHub);
  assert.equal(readFileSync(host, "utf8"), originalHost);
});
