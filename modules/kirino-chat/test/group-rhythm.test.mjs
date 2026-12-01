import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import test from "node:test";
import { patchGroupRhythmFile } from "../../../scripts/patch-aurabot-group-rhythm.mjs";
import { patchOutboundFile } from "../../../scripts/patch-aurabot-outbound-mode.mjs";
import { patchQuietFile } from "../../../scripts/patch-aurabot-quiet.mjs";
import { patchTimeWindowsFile } from "../../../scripts/patch-aurabot-time-windows.mjs";
import { patchTyping } from "../../../scripts/patch-aurabot-typing.mjs";
import { patchVoiceTailFile } from "../../../scripts/patch-aurabot-voice-tail.mjs";
import { registerRhythm } from "../behavior.mjs";

const T = Date.parse("2026-12-01T12:00:00+08:00");
const CHAT = "group:101", ALICE = "201", BOB = "202";
const HUB = "src/chat/hub.js", POLICY = "src/chat/group-policy.js", SCHEDULE = "src/features/companion.js";
const trigger = (uid, t, mid = "41") => ({ uid, t, mid, text: "奶油蛋糕配方" });

function rhythm(t) {
  const dir = mkdtempSync(join(tmpdir(), "kirino-rhythm-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  let now = T;
  const settings = {}, hooks = new Map();
  const api = { config: () => ({ allow: { groups: ["101"] }, ext: { "kirino-chat": settings } }),
    dataDir: () => join(dir, "modules-data", "kirino-chat"), ask: async () => "否", route() {}, log: { debug() {} },
    on: (name, fn) => hooks.set(name, fn) };
  const { stats } = registerRhythm(api, () => now);
  return { settings, hooks, stats,
    time: (at) => { now = T + at; },
    seed: (spoken = "我在试这个奶油蛋糕配方", groupTurn = { mode: "must", triggers: [trigger(ALICE, T)] }) =>
      hooks.get("activity")({ kind: "out", chatId: CHAT, confirmed: 1, spoken, groupTurn }),
    decide: (wakeText, { uid = ALICE, explicit = false, baseMode = "engaged", history = [] } = {}) =>
      hooks.get("group/decide")({ reply: true, mode: baseMode }, { msg: { chatId: CHAT, userId: uid, wakeText, messageId: "42" },
        explicit, now, capped: false, history, timeWindowsHour: 12, policy: { wakeWords: [], interjectChance: 0.1, engagedMax: 10 } }),
  };
}

test("the follow-up window is three minutes, with directed requests and the rollback switch handled independently", async (t) => {
  const f = rhythm(t);
  f.seed();
  f.time(180_000);
  assert.equal((await f.decide("那奶油蛋糕配方怎么调")).mode, "engaged");
  f.time(180_001);
  assert.equal((await f.decide("那奶油蛋糕配方怎么调")).reply, false);
  assert.equal((await f.decide("那奶油蛋糕配方怎么调", { explicit: true })).mode, "must");
  f.settings.groupRhythmEnabled = false;
  assert.equal((await f.decide("那奶油蛋糕配方怎么调")).mode, "engaged");
});

test("a changed topic ends follow-up and cancels previously queued implicit replies", async (t) => {
  const f = rhythm(t);
  f.seed();
  const queued = { chatId: CHAT, groupTurn: { mode: "engaged", triggers: [trigger(ALICE, T + 3000)] } };
  f.time(10_000);
  const pivot = await f.decide("话说，今晚出去吃饭", { baseMode: "interject" });
  assert.equal(pivot.reply, false);
  assert.equal(pivot.stopGroupFollowup, true);
  assert.equal(f.hooks.get("reply")("旧话题", queued), null);
  assert.equal(f.hooks.get("reply")("明确请求", { ...queued, groupTurn: { ...queued.groupTurn, mode: "must" } }), "明确请求");
  assert.equal((await f.decide("那奶油蛋糕配方怎么调")).reply, false);
  assert.equal(f.stats.topicStops, 1);
  f.seed();
  f.time(15_000);
  assert.equal((await f.decide("我们下午去公园打羽毛球")).stopGroupFollowup, true);
  f.seed("这是定时搭话", { source: "speakup" });
  assert.equal((await f.decide("那奶油蛋糕配方怎么调")).reply, false);
});

function hostFixture(t) {
  const host = process.env.AURABOT_PLUGIN_DIR;
  if (!host) { t.skip("缺少宿主路径"); return; }
  const root = mkdtempSync(join(tmpdir(), "kirino-group-rhythm-host-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const read = (name) => readFileSync(join(root, name), "utf8");
  const files = ["package.json", HUB, POLICY, SCHEDULE];
  const before = Object.fromEntries(files.map((name) => [name, readFileSync(join(host, name), "utf8")]));
  before[HUB] = patchOutboundFile(HUB, patchVoiceTailFile(HUB, patchTyping(patchTimeWindowsFile(HUB, patchQuietFile(HUB, before[HUB])))));
  for (const name of files) {
    const path = join(root, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, before[name]);
  }
  const cli = fileURLToPath(new URL("../../../scripts/patch-aurabot-group-rhythm.mjs", import.meta.url));
  const run = (...args) => execFileSync(process.execPath, [cli, ...args, root], { encoding: "utf8" });
  run();
  const policy = () => import(pathToFileURL(join(root, POLICY)).href);
  return { root, read, run, policy, before };
}

function section(source, start, end) {
  const from = source.indexOf(start);
  const to = source.indexOf(end, from);
  assert(from >= 0 && to > from, start);
  return source.slice(from, to);
}

test("the patched enqueue tracks silent same-sender fragments without letting other speakers or pauses extend the batch", async (t) => {
  const f = hostFixture(t);
  if (!f) return;
  const policy = await f.policy();
  const source = f.read(HUB);
  const enqueue = section(source, "  function trackGroupMerge(", "  async function flush(");
  const silent = section(source, "        const pendingTurn = pending.get(msg.chatId)", "        return\n      }\n      groupEntry.direct");
  let at = T;
  const pending = new Map();
  const cfg = { merge: { enabled: true, waitSec: 1.5, maxSec: 3.5, groupWaitSec: 3, groupMaxSec: 8 } };
  const env = { ...policy, Date: { now: () => at }, cfg, getConfig: () => cfg, pending, RANK: { must: 3, engaged: 1 },
    setTimeout: (_fn, delay) => ({ delay }), clearTimeout() {}, flush() {}, async addGroupImages() {} };
  const bound = new Function("env", `const { ${Object.keys(env).join(", ")} } = env;
    ${enqueue}
    return { enqueue, silent: async (msg, decision, now, groupEntry) => { ${silent} } };`)(env);
  const chat = { chatId: CHAT, kind: "group" };
  const queue = (uid) => bound.enqueue(chat, [], uid, false, "must", { groupTrigger: trigger(uid, at), receivedAt: at });
  const observe = (uid, extra = {}, decision = {}) => bound.silent({ chatId: CHAT, userId: uid, ...extra }, decision, at, {});
  const offset = () => pending.get(CHAT).groupMerge.deadline - T;
  queue(ALICE);
  assert.equal(offset(), 2000);
  at = T + 1000;
  await observe(ALICE);
  assert.equal(offset(), 3000);
  at = T + 1300;
  await observe(BOB);
  at = T + 1450;
  queue(ALICE);
  assert.equal(offset(), 3000);
  at = T + 2600;
  await observe(ALICE);
  assert.equal(offset(), 4600);
  at = T + 3900;
  await observe(ALICE);
  assert.equal(offset(), 5000);
  at = T + 4800;
  await observe(ALICE);
  assert.equal(offset(), 5000);

  pending.clear();
  at = T;
  queue(ALICE);
  at = T + 1501;
  await observe(ALICE);
  assert.equal(offset(), 2000);
  await observe(ALICE, { atOthers: true });
  at = T + 1750;
  await observe(ALICE);
  assert.equal(offset(), 2000);
  await observe(ALICE, {}, { stopGroupFollowup: true });
  assert.equal(offset(), 2000);

  const privateChat = { chatId: "private:201", kind: "private" };
  bound.enqueue(privateChat, [], ALICE, false);
  assert.equal(pending.get(privateChat.chatId).timer.delay, 1500);
  cfg.ext = { "kirino-chat": { groupRhythmEnabled: false } };
  pending.clear();
  queue(ALICE);
  assert.equal(pending.get(CHAT).timer.delay, 3000);
});

test("the patched group prompt exposes reply references only for recent parallel speakers", async (t) => {
  const f = hostFixture(t);
  if (!f) return;
  const policy = await f.policy();
  const source = f.read(HUB);
  const code = section(source, "  async function groupPrompt(", "  // ---------- 连发合并");
  const refs = new Map(), groupBuf = new Map();
  const env = { ...policy, groupName: async () => "测试群", groupBuf, groupRefs: refs, getConfig: () => ({}),
    GROUP_IMAGE_WINDOW_MS: 0, GROUP_IMAGE_MAX: 0, Date: { now: () => T } };
  const groupPrompt = new Function("env", `const { ${Object.keys(env).join(", ")} } = env; ${code}\nreturn groupPrompt;`)(env);
  const run = (rows, triggers = []) => {
    groupBuf.set("101", rows.map((row) => ({ ...row, nick: "测试成员" })));
    return groupPrompt({ groupId: "101" }, "must", 0, triggers);
  };
  const alice = { ...trigger(ALICE, T, "41"), direct: true };
  const bob = trigger(BOB, T - 1000, "42");
  const one = await run([alice]);
  assert.equal(one.autoReply, null);
  assert.deepEqual(one.directRequester, { mid: "41", uid: ALICE });
  assert.deepEqual(refs.get("101"), {});
  const two = await run([alice, bob]);
  assert.deepEqual(two.autoReply, { mid: "41", uid: ALICE });
  assert.deepEqual(Object.keys(refs.get("101")), ["1", "2"]);
  assert.equal((await run([alice, { ...bob, t: T - 31_000 }])).autoReply, null);
  assert.deepEqual((await run([{ ...alice, direct: false }, bob], [alice])).autoReply, { mid: "41", uid: ALICE });
  assert.equal((await run([alice, { ...bob, direct: true }], [alice, bob])).autoReply, null);
});

test("scheduled output leaves user activity unchanged and runtime caps each group at two", async (t) => {
  const f = hostFixture(t);
  if (!f) return;
  const { groupRhythmEnabled } = await f.policy();
  const hub = f.read(HUB);
  const feature = f.read(SCHEDULE);
  const output = section(hub, "    if (inGroup && !(groupRhythmEnabled(cfg)", "    if (chatId === \u0060private:");
  const input = section(hub, "    // 仅白名单中的真人群消息", "    // 文件先记着");
  const compile = (code, args) => new Function("ctx", `const { ${args.join(", ")} } = ctx; let lastChatAt; ${code}`);
  const received = compile(input, ["msg", "cfg", "now", "lastGroupAt", "groupRhythmEnabled"]);
  const sent = compile(output, ["inGroup", "chatId", "cfg", "opts", "groupRhythmEnabled", "Date", "items", "logChat", "saidElsewhere", "lastPrivateAt", "lastGroupAt", "groupSaid", "groupEngaged", "ENGAGE_MS"]);
  const lastGroupAt = new Map([["101", T - 4000]]), groupSaid = new Map(), groupEngaged = new Map();
  const ctx = { inGroup: true, chatId: CHAT, groupRhythmEnabled, cfg: {}, Date: { now: () => T }, items: [],
    logChat() {}, saidElsewhere: new Map(), lastPrivateAt: new Map(), lastGroupAt, groupSaid, groupEngaged, ENGAGE_MS: 300_000 };
  sent({ ...ctx, opts: { own: true, groupTurn: { source: "speakup" } } });
  assert.equal(lastGroupAt.get("101"), T - 4000);
  assert.equal(groupSaid.has("101"), false);
  assert.equal(groupEngaged.has("101"), false);
  received({ ...ctx, now: T + 1, msg: { kind: "group", groupId: "101", messageId: "45" } });
  received({ ...ctx, now: T - 10, msg: { kind: "group", groupId: "101", messageId: "46" } });
  received({ ...ctx, now: T + 10, msg: { kind: "group", groupId: "101", messageId: "0" } });
  sent({ ...ctx, opts: { own: true, groupTurn: { triggers: [trigger(ALICE, T)] } } });
  assert.deepEqual(groupSaid.get("101"), [T]);
  assert.equal(groupEngaged.get("101"), T + 180_000);
  assert.equal(lastGroupAt.get("101"), T + 1);

  const ticks = section(feature, "  async function fireGroup(", "  async function tick()");
  const scheduled = [];
  class TestDate extends Date { static now() { return T; } getHours() { return 12; } }
  const env = { Date: TestDate, ANGLES: ["测试话头"], log: { info() {} }, isMuted: () => false,
    schedule: (row) => { row.nextAt = T; }, save() {},
    hub: { lastGroupAt: () => T - 90 * 60_000, pushToSession: async (...args) => scheduled.push(args) } };
  const tick = new Function("env", `const { ${Object.keys(env).join(", ")} } = env; ${ticks}\nreturn tickGroups;`)(env);
  const cfg = { speakUp: { awakeFrom: 8, awakeTo: 23, groupMaxPerDay: 3, idleMinutes: 60, groups: ["101"] } };
  const state = {};
  assert.equal(await tick(cfg, state), true);
  assert.equal(await tick(cfg, state), true);
  assert.equal(await tick(cfg, state), false);
  assert.equal(state.groups["101"].count, 2);
  assert.equal(scheduled.length, 2);
  assert.equal(scheduled[0][3].source, "speakup");
  cfg.ext = { "kirino-chat": { groupRhythmEnabled: false } };
  assert.equal(await tick(cfg, state), true);
});

test("the group rhythm patch applies idempotently and reverts to the prior patched host byte for byte", (t) => {
  const f = hostFixture(t);
  if (!f) return;
  const names = [HUB, POLICY, SCHEDULE];
  const applied = names.map((name) => f.read(name));
  f.run();
  assert.deepEqual(names.map((name) => f.read(name)), applied);
  for (const name of names) execFileSync(process.execPath, ["--check", join(f.root, name)]);
  assert.equal(patchGroupRhythmFile(POLICY, applied[1], true), f.before[POLICY]);
  f.run("--revert");
  f.run("--revert");
  assert.deepEqual(names.map((name) => f.read(name)), names.map((name) => f.before[name]));
});
