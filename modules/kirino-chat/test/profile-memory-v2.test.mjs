import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import test from "node:test";
import { registerLifeMemory } from "../life-memory.mjs";
import { DAY, memberScope } from "../memory-scope.mjs";
import { PACK_LIMIT, registerMemoryPack } from "../memory-pack.mjs";
import { activeProfileFact, factRef, migrateProfileFactsDocument, profileFactMeta, strictProfileText } from "../profile-facts.mjs";
import { beijingDay, createProfileStore, registerProfileLearner } from "../profile-learner.mjs";
import { patchProfileMemoryFile } from "../../../scripts/patch-aurabot-profile-memory.mjs";

const OWNER = "201", MEMBER = "202", PEER = "203";
const GROUP = "group:101", OTHER = "group:102";
const SCOPE = memberScope(GROUP, MEMBER, OWNER);
const START = Date.parse("2026-12-01T10:00:00+08:00");
const cfg = () => ({ enabled: true, ownerQQ: OWNER, allow: { groups: ["101", "102"] },
  memory: { enabled: true }, ext: { "kirino-chat": { profileLearningV2Enabled: true } } });
const script = (name) => fileURLToPath(new URL("../../../scripts/" + name, import.meta.url));

function temp(t) {
  const dir = mkdtempSync(join(tmpdir(), "kirino-profile-v2-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("profile metadata migration preserves old fields, handles both formats and repeats safely", (t) => {
  const data = { profiles: { [SCOPE]: { nick: "团子", likes: ["红茶"], schedule: "晚上在线", updatedAt: START,
    taboos: ["别聊换装"], pendingPriority: { taboos: ["别讲剧透"] } } },
  controls: { [SCOPE]: { forgottenAt: START - DAY } }, nightly: { done: {} } };
  const next = migrateProfileFactsDocument(data, START + DAY);
  const { factMeta, ...legacy } = next.profiles[SCOPE];
  assert.deepEqual(legacy, data.profiles[SCOPE]);
  assert.deepEqual(next.controls, data.controls);
  assert.deepEqual(factMeta.likes[factRef("红茶")],
    { source: "inferred", confidence: 0.4, expiresAt: START + 90 * DAY, lastSeenAt: START });
  assert.equal(factMeta.taboos[factRef("别讲剧透")].confidence, 0.4);
  assert.deepEqual(migrateProfileFactsDocument(next, START + 2 * DAY), next);
  assert.deepEqual(migrateProfileFactsDocument(data.profiles, START + DAY), next.profiles);
  const file = join(temp(t), "profiles.json");
  const source = JSON.stringify(data);
  writeFileSync(file, source);
  const run = (...args) => execFileSync(process.execPath, [script("migrate-profile-facts.mjs"), ...args, file]);
  run();
  assert.equal(readFileSync(file, "utf8"), source);
  run("--write");
  const written = readFileSync(file, "utf8");
  assert.deepEqual(JSON.parse(written), next);
  run("--write");
  assert.equal(readFileSync(file, "utf8"), written);
});

test("nightly profiling runs silently in allowlisted groups and honours per-member opt-out", async (t) => {
  const root = temp(t);
  const config = cfg();
  const at = Date.parse("2026-12-01T23:51:00+08:00");
  let ready = false, calls = 0;
  const rows = [], hooks = new Map(), replies = [];
  const file = join(root, "profiles.json");
  // An earlier version may have saved a notice. A recent notice must not delay profiling.
  writeFileSync(file, JSON.stringify({ controls: { [OTHER]: { profileNoticeAt: at - 500 } } }));
  const api = {
    config: () => config, use: () => ({ groupMemoryPrivacyReady: ready }),
    dataDir: (...args) => join(root, ...args), log: { warn() {} }, later() {}, every() {},
    core: { hub: { chatLogOf: () => rows } }, on: (name, fn) => hooks.set(name, fn),
    reply: async (_msg, text) => { replies.push(text); },
  };
  const learner = registerProfileLearner(api, { now: () => at, ask: async () => { calls++; return {}; } });
  const command = (uid, text, chatId = GROUP) => hooks.get("message")({ kind: "group", chatId, userId: uid, text });
  const row = (uid, text, chatId = GROUP) => ({ uid, who: "夹具名片", text, chatId, t: at - 800 });
  rows.push(row(MEMBER, "群里叫我团子，我在群里负责整理棋谱"), row(MEMBER, "我答应明天发棋谱"), row(MEMBER, "别聊剧透"),
    row(MEMBER, "我今年十六岁"), row(PEER, "昵称是王小明"), row(MEMBER, "群里叫我隔壁分身", OTHER),
    row(PEER, "网名是星屑", OTHER), row(PEER, "网名是外群样本", "group:103"));
  assert.deepEqual(await learner.learnDay(beijingDay(at)), { ok: false, privacyReady: false });
  assert.deepEqual(replies, []);
  ready = true;
  assert.equal(await command(OWNER, "/记忆 开启本群建档"), false);
  assert.deepEqual(replies, []);
  await command(MEMBER, "/记忆 停止本群建档", OTHER);
  assert.equal(replies.length, 1);
  assert.equal((await learner.sweep()).processed, 2);
  assert.equal(replies.length, 1);
  assert.equal(calls, 0);
  const p = learner.store.entries(SCOPE);
  assert.equal(p.nick, "团子");
  assert.equal(p.role, "整理棋谱");
  assert.deepEqual(p.taboos, ["别聊剧透"]);
  assert.deepEqual(p.promises, [{ text: "我答应明天发棋谱", due: beijingDay(at + DAY) }]);
  assert.equal(profileFactMeta(p, "nick", p.nick, at).source, "self");
  assert.equal(learner.store.entries(memberScope(OTHER, MEMBER, OWNER)), null);
  assert.equal(learner.store.entries(memberScope(OTHER, PEER, OWNER)).nick, "星屑");
  assert.equal(learner.store.entries(memberScope("group:103", PEER, OWNER)), null);
  assert.equal(learner.store.entries(memberScope(GROUP, PEER, OWNER)), null);
  const resumed = createProfileStore(file, () => at);
  assert(resumed.control(memberScope(OTHER, MEMBER, OWNER)).profileOptedOutAt);
  assert.equal(learner.groupMemoryPrivacy("本群今天投票", 100, OTHER, MEMBER), "");
  assert.equal(learner.groupMemoryPrivacy("本群今天投票", 100, GROUP, MEMBER), "本群今天投票");
});

test("hard privacy filters before the model and opt-out invalidates an already-running write", async (t) => {
  const root = temp(t);
  const config = cfg();
  const rows = [];
  const hooks = new Map();
  const at = START;
  const store = createProfileStore(join(root, "profiles.json"), () => at, null, () => true);
  const sensitive = ["我今年16岁", "我住在东边小区", "我在样本一中", "我叫样本姓名", "联系方式填测试标记"];
  for (const text of sensitive) {
    assert.equal(strictProfileText(text, 500), "");
    rows.push({ chatId: GROUP, uid: MEMBER, text, t: at });
  }
  rows.push({ chatId: GROUP, uid: MEMBER, text: "我喜欢红茶", t: at });
  let release, started;
  const startedAsk = new Promise((resolve) => { started = resolve; });
  const completion = new Promise((resolve) => { release = resolve; });
  const api = {
    config: () => config, use: () => ({ groupMemoryPrivacyReady: true }),
    dataDir: (...args) => join(root, ...args), log: { warn() {} }, later() {}, every() {},
    core: { hub: { chatLogOf: () => rows } }, on: (name, fn) => hooks.set(name, fn),
    reply: async () => ({ message_id: "88" }),
  };
  const learner = registerProfileLearner(api, { store, now: () => at, ask: async (request) => {
    started(request.prompt);
    return completion;
  } });
  const running = learner.learnDay(beijingDay(at));
  assert.equal(await startedAsk, "我喜欢红茶");
  await hooks.get("message")({ kind: "group", chatId: GROUP, userId: MEMBER, text: "/记忆 停止本群建档" });
  release({ likes: [{ text: "红茶", quote: "我喜欢红茶", source: "self-stated" }] });
  assert.equal((await running).failures, 1);
  assert.equal(store.entries(SCOPE), null);
  const audit = readFileSync(join(root, "profile-pii-audit.jsonl"), "utf8");
  assert.match(audit, /全文遮蔽/u);
  for (const text of sensitive) assert(!audit.includes(text));
});

test("high-frequency profiles store confirmed or time-limited model facts only with source evidence", async (t) => {
  const root = temp(t);
  const config = cfg();
  const at = START;
  const store = createProfileStore(join(root, "profiles.json"), () => at, null, () => true);
  const rows = ["我喜欢红茶", "我打算周末练棋谱", "我先看看", "晚点继续", "吃饭啦"]
    .map((text) => ({ chatId: GROUP, uid: MEMBER, text, t: at }));
  const learner = registerProfileLearner({
    config: () => config, use: () => ({ groupMemoryPrivacyReady: true }), dataDir: (...args) => join(root, ...args),
    core: { hub: { chatLogOf: () => rows } }, log: { warn() {} }, on() {}, later() {}, every() {},
  }, { now: () => at, store, ask: async () => ({
    likes: [
      { text: "红茶", quote: rows[0].text, source: "self-stated" },
      { text: "绿茶", quote: "我喜欢绿茶", source: "self-stated" },
      { text: "红茶", quote: rows[0].text, source: "inferred" },
    ],
    threads: [{ text: "周末练棋谱", quote: rows[1].text, source: "inferred" }],
  }) });
  assert.equal((await learner.learnDay(beijingDay(at))).processed, 1);
  const profile = store.entries(SCOPE);
  assert.deepEqual(profile.likes, ["红茶"]);
  assert.deepEqual(profileFactMeta(profile, "likes", "红茶", at),
    { source: "self", confidence: 1, lastSeenAt: at, expiresAt: at + 90 * DAY });
  assert.deepEqual(profileFactMeta(profile, "threads", profile.threads[0], at),
    { source: "inferred", confidence: 0.4, lastSeenAt: at, expiresAt: at + 14 * DAY });
});

test("scoped recall hedges legacy facts, expires volatile facts and retains P0 plus three ordinary hits", async (t) => {
  const root = temp(t);
  const config = cfg();
  const time = START + 100 * DAY;
  const profile = { updatedAt: time - DAY, likes: ["棋谱红茶", "棋谱卡片", "棋谱训练", "棋谱过期"],
    taboos: ["别聊棋谱剧透"], promises: [{ text: "发棋谱图片", due: beijingDay(time) }],
    factMeta: { likes: { [factRef("棋谱过期")]: { source: "self", confidence: 1, lastSeenAt: START, expiresAt: START + 90 * DAY } } } };
  const state = { profiles: { [SCOPE]: profile } };
  const path = join(root, "profiles.json");
  writeFileSync(path, JSON.stringify(migrateProfileFactsDocument(state, time)));
  const store = createProfileStore(path, () => time, null, () => true);
  assert.equal(activeProfileFact(profile, "likes", "棋谱过期", time), null);
  const hooks = new Map();
  const memory = { scopedPack: true, scopedState: () => ({ items: [{ chatId: GROUP, about: MEMBER, text: "我住在棋谱小区",
    at: time - DAY, saidAt: time - DAY, source: "auto" }] }) };
  registerMemoryPack({ config: () => config, use: () => memory, on: (name, fn) => hooks.set(name, fn) },
    { store, now: () => time, relationship: { prepare: () => ({ tier: "L1" }), characterHints: async () => [] } });
  let mid = 0, groupTurn;
  const run = async () => {
    groupTurn = { triggers: [{ uid: MEMBER, mid: String(++mid), t: time, text: "棋谱" }] };
    const parts = await hooks.get("prompt")([], { chat: { chatId: GROUP, kind: "group" }, groupTurn, senderId: MEMBER, queryText: "棋谱" });
    return parts.map(({ text }) => text).join("\n");
  };
  const block = await run();
  assert.match(block, /避让[^\n]+好像别聊棋谱剧透/u);
  assert.match(block, /可能的约定，先核实：好像发棋谱图片/u);
  assert.equal((block.match(/喜好：好像棋谱/g) || []).length, 3);
  assert.doesNotMatch(block, /过期|小区/u);
  assert([...block].length <= PACK_LIMIT);
  // Reading alone does not burn cooldown; confirmed delivery to this member commits cooldown.
  assert.match(await run(), /棋谱红茶/u);
  hooks.get("activity")({ kind: "out", chatId: GROUP, confirmed: 1, groupTurn, answeredUids: [MEMBER], continuityConfirmedText: "棋谱红茶不错" });
  assert.doesNotMatch(await run(), /棋谱红茶/u);
  store.optOut(SCOPE);
  assert.doesNotMatch(await run(), /棋谱/u);
});

test("only a confirmed topic question counts, and two unanswered attempts stop across restarts", (t) => {
  const root = temp(t);
  const dataDir = (...parts) => join(root, "modules-data", "kirino-chat", ...parts);
  const config = cfg();
  const chat = { kind: "private", chatId: `private:${OWNER}`, userId: OWNER };
  let at = START, life, activity, sweep;
  const start = () => {
    life = registerLifeMemory({ config: () => config, isOwner: (id) => id === OWNER, dataDir,
      on: (name, fn) => { if (name === "activity") activity = fn; }, log: { info() {} },
      context() {}, route() {}, later() {}, every: (_delay, fn, label) => { if (label === "主人私聊续话止损") sweep = fn; },
    }, { clock: () => at });
  };
  start();
  const file = dataDir("owner-memory.json");
  const owner = JSON.parse(readFileSync(file, "utf8"));
  writeFileSync(file, JSON.stringify({ ...owner, concerns: [{ topic: "棋谱进度", expiresAt: beijingDay(START + 20 * DAY) }] }));
  start();
  const sent = (turn, confirmedText, confirmed = 1, spoken = confirmedText) =>
    activity({ kind: "out", chatId: chat.chatId, groupTurn: turn, spoken, confirmedText, confirmed });
  const offer = () => {
    const turn = { source: "speakup" };
    return [turn, life.takeConcernFollowup(chat, at, turn)];
  };
  assert.equal(life.takeConcernFollowup({ ...chat, chatId: GROUP, kind: "group" }, at, { source: "speakup" }), "");
  assert.equal(life.takeConcernFollowup(chat, at), "");
  let [turn, topic] = offer();
  assert.equal(topic, "棋谱进度");
  sent(turn, "棋谱后来怎样？", 0);
  [turn] = offer();
  sent(turn, "你晚饭吃了吗？", 1, "棋谱后来怎样？ 你晚饭吃了吗？");
  [turn] = offer();
  sent(turn, "棋谱后来怎样？");
  at += 3 * DAY;
  start();
  [turn, topic] = offer();
  assert.equal(topic, "棋谱进度");
  sent(turn, "棋谱改完了吗？");
  at += DAY;
  sweep();
  assert.equal(JSON.parse(readFileSync(file, "utf8")).concerns[0].followup.misses, 2);
  at += 5 * DAY;
  start();
  assert.equal(offer()[1], "");
  const stopped = JSON.parse(readFileSync(file, "utf8"));
  assert(stopped.concerns[0].followup.stoppedAt);
  writeFileSync(file, JSON.stringify({ ...stopped, concerns: [{ topic: "棋谱进展", expiresAt: beijingDay(at + 3 * DAY) }] }));
  start();
  assert.equal(offer()[1], "");
});

test("patched native memory accepts group public facts, drops personal output and filters group input", async (t) => {
  const source = process.env.AURABOT_PLUGIN_DIR;
  if (!source) return t.skip("缺少宿主夹具");
  const root = temp(t);
  cpSync(join(source, "src"), join(root, "src"), { recursive: true });
  cpSync(join(source, "package.json"), join(root, "package.json"));
  const files = ["src/chat/hub.js", "src/modules/memory/index.js", "src/features/memory.js"];
  const before = files.map((file) => readFileSync(join(root, file), "utf8"));
  const runPatch = (...opts) => execFileSync(process.execPath, [script("patch-aurabot-profile-memory.mjs"), ...opts, root]);
  runPatch();
  const patched = files.map((file) => readFileSync(join(root, file), "utf8"));
  for (const file of files) execFileSync(process.execPath, ["--check", join(root, file)]);
  runPatch();
  assert.deepEqual(files.map((file) => readFileSync(join(root, file), "utf8")), patched);
  runPatch("--revert");
  runPatch("--revert");
  assert.deepEqual(files.map((file) => readFileSync(join(root, file), "utf8")), before);
  assert.throws(() => patchProfileMemoryFile(files[2], "未知版本"), /未识别/u);
  runPatch();

  const previous = process.env.AURABOT_DATA_DIR;
  process.env.AURABOT_DATA_DIR = join(root, "runtime");
  t.after(() => {
    if (previous === undefined) delete process.env.AURABOT_DATA_DIR;
    else process.env.AURABOT_DATA_DIR = previous;
  });
  const native = await import(pathToFileURL(join(root, files[2])).href);
  const { normalize } = await import(pathToFileURL(join(root, "src/core/config.js")).href);
  const config = normalize({ ...cfg(), dryRun: false, voice: { enabled: false }, stickers: { enabled: false },
    model: { provider: "fixture", model: "fixture" },
    memory: { enabled: true, isolateMemberProfiles: true, gistEnabled: false, compress: false, vector: { enabled: false } } });
  const human = "24" + "001";
  const ignored = "24" + "002";
  const day = new Date().toLocaleDateString("sv-SE");
  const rows = [
    { who: "不应发送的群名片", uid: human, chatId: GROUP, text: "本群周六下棋", t: Date.now() - 900 },
    { who: "样本", uid: human, chatId: GROUP, text: "我住在保密小区", t: Date.now() - 800 },
    { who: "样本", uid: ignored, chatId: GROUP, text: "退出者发的夹具", t: Date.now() - 700 },
    { who: "样本", uid: OWNER, chatId: `private:${OWNER}`, text: "私聊路径夹具", t: Date.now() - 600 },
  ];
  const prompts = [];
  const log = { info() {}, warn() {}, debug() {}, error() {} };
  const memory = native.createMemoryStore({ getConfig: () => config, log,
    hub: { chatLogDays: () => [day], chatLogOf: () => rows },
    groupMemoryPrivacy: (text, max, _group, uid) => uid === ignored ? "" : strictProfileText(text, max),
    dsh: { llm: { async *stream(request) {
      prompts.push(request);
      const group = request.system.startsWith("只整理群规");
      const factResult = { facts: [
        { scope: "group", text: "本群周六下棋", status: "fact" },
        { scope: "group", text: "公开误标的年龄16岁", status: "fact" },
        { about_qq: human, text: "此人爱看棋谱", status: "fact" },
      ], people: [{ qq: human, alias: "夹具称呼", speaker: human }] };
      yield { type: "text-delta", text: JSON.stringify(group ? factResult : { facts: [], insights: [], style: [] }) };
    } } },
  });
  assert.equal(memory.groupMemoryPrivacyReady, true);
  const result = await memory.consolidate({ includeToday: true });
  assert.equal(result.ok, true, JSON.stringify(result));
  const publicInput = prompts.find((request) => request.system.startsWith("只整理群规")).messages[0].content[0].text;
  assert.match(publicInput, /本群周六下棋/u);
  assert.doesNotMatch(publicInput, /名片|保密小区|退出者/u);
  assert(!publicInput.includes(human));
  assert(prompts.some((request) => request.messages[0].content[0].text.includes("私聊路径夹具")));
  const items = memory.list("").map(({ text }) => text);
  assert(items.includes("本群周六下棋"));
  assert(!items.some((text) => /此人爱看棋谱|年龄16岁/u.test(text)));
  assert.doesNotMatch(JSON.stringify(memory.personaPerson(human)), /夹具称呼/u);

  const { createHub } = await import(pathToFileURL(join(root, files[0])).href);
  const events = [];
  const hub = createHub({ getConfig: () => config, log, dsh: {}, onActivity: (event) => events.push(event),
    onebot: { async call(action, { message }) {
      assert.equal(action, "send_private_msg");
      if (message.some((seg) => seg.data?.text?.includes("棋谱"))) throw new Error("夹具发送失败");
      return { message_id: "82" };
    } },
  });
  t.after(() => hub.dispose());
  await hub.deliver(`private:${OWNER}`, "棋谱后来怎样？|||吃了没", { own: true, groupTurn: { source: "speakup" } });
  assert.equal(events.at(-1)?.confirmed, 1);
  assert.match(events.at(-1).spoken, /棋谱/u);
  assert.equal(events.at(-1).confirmedText, "吃了没");
});
