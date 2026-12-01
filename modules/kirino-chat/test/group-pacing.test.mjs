import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import test from "node:test";
import { registerCircadian } from "../circadian.mjs";
import { registerDeAi } from "../deai.mjs";
import { registerGroupPacing } from "../group-pacing.mjs";
import { registerImpression } from "../impression.mjs";
import { registerKirinoExpressions } from "../kirino-expressions.mjs";
import { DAY } from "../memory-scope.mjs";
import { patchGroupPacing } from "../../../scripts/patch-aurabot-group-pacing.mjs";
import { patchGroupRhythmFile } from "../../../scripts/patch-aurabot-group-rhythm.mjs";
import { patchOutboundFile } from "../../../scripts/patch-aurabot-outbound-mode.mjs";
import { patchPrivateReasoningFile } from "../../../scripts/patch-aurabot-private-reasoning.mjs";
import { patchQuietFile } from "../../../scripts/patch-aurabot-quiet.mjs";
import { patchTimeWindowsFile } from "../../../scripts/patch-aurabot-time-windows.mjs";
import { patchTyping } from "../../../scripts/patch-aurabot-typing.mjs";
import { patchVoiceTailFile } from "../../../scripts/patch-aurabot-voice-tail.mjs";

const GROUP = "group:101";
const OWNER = "201";
const MEMBER = "202";
const TIME = Date.parse("2026-12-01T19:01:00+08:00");
const config = () => ({ ownerQQ: OWNER, ext: { "kirino-chat": { groupPacingEnabled: true, outboundModesEnabled: false } } });
const toggles = (cfg) => cfg.ext["kirino-chat"];
const temporary = (t) => {
  const root = mkdtempSync(join(tmpdir(), "kirino-group-pacing-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
};

test("owner and ordinary member receive the same public impression prompt and short-reply rule at equal bands", () => {
  const cfg = config();
  const hooks = new Map();
  let uid = OWNER;
  const api = { config: () => cfg, isOwner: (id) => id === OWNER, on: (name, fn) => hooks.set(name, fn), route() {} };
  registerImpression(api, { bond: { applyImpression() {}, impressionView: () => ({ band: 1 }) },
    relationship: { resolveTier: () => "L0", replyContext: () => ({ scope: `${GROUP}:user:${uid}` }) } });
  const prompt = () => hooks.get("prompt")([], { chat: { kind: "group", chatId: GROUP }, senderId: uid, queryText: "晚上好" });
  const reply = () => hooks.get("reply")("这段可以多回几句", { chatId: GROUP });
  const ownerPrompt = prompt();
  assert.match(ownerPrompt[0].text, /保持礼貌/);
  assert.equal(reply(), "嗯 知道了");
  uid = MEMBER;
  assert.deepEqual(prompt(), ownerPrompt);
  assert.equal(reply(), "嗯 知道了");
  toggles(cfg).groupPacingEnabled = false;
  uid = OWNER;
  assert.deepEqual(prompt(), []);
  assert.equal(reply(), "这段可以多回几句");
});

test("enabled group pacing removes personalised first-send multipliers while retaining private and deep-sleep pacing", async () => {
  const cfg = config();
  const hooks = new Map();
  const waits = [];
  const cases = [];
  let uid = OWNER;
  let at = TIME;
  const api = { config: () => cfg, on: (name, fn) => hooks.set(name, fn), rule() {}, route() {} };
  registerDeAi(api, {
    bond: { impressionView: (_chat, id) => ({ score: id === OWNER ? 21 : 90 }) },
    relationship: { replyContext: ({ chatId }) => ({ scope: chatId === GROUP ? `${GROUP}:user:${uid}` :
      uid === OWNER ? "private:owner" : chatId, tail: uid === OWNER, tier: "L0" }) },
    clock: () => at, wait: (ms) => waits.push(ms), random: () => 0.5,
  });
  const run = async (id, chatId = GROUP, groupTurn) => {
    uid = id;
    const reply = await hooks.get("reply")("我刚到家 你呢", { chatId, groupTurn });
    cases.push(reply);
    return waits.pop() || 0;
  };
  assert.equal(await run(OWNER), await run(MEMBER));
  assert.equal(cases[0], cases[1]);
  assert.notEqual(await run(OWNER, `private:${OWNER}`), await run(MEMBER, `private:${MEMBER}`));
  toggles(cfg).deepSleepBehaviorEnabled = true;
  at = Date.parse("2026-12-01T03:00:00+08:00");
  assert.equal(await run(OWNER, GROUP, { receivedAt: at, triggers: [{ mentioned: true }] }), 0);
  assert.equal(await run(MEMBER, GROUP, { receivedAt: at, triggers: [{ mentioned: true }] }), 0);
  assert.equal(await run(OWNER, GROUP, { receivedAt: at }), 5500);
  assert.equal(await run(MEMBER, GROUP, { receivedAt: at }), 5500);
});

test("the same group context gives owner and member the same voice and expression decisions", (t) => {
  const root = temporary(t);
  const cfg = config();
  cfg.voice = { enabled: true };
  const chat = { kind: "group", chatId: GROUP, groupId: "101" };
  const now = () => Date.parse("2026-12-01T12:30:00+08:00");
  function turn(uid, draw) {
    const hooks = new Map();
    const api = { config: () => cfg, isOwner: (id) => id === OWNER,
      dataDir: (...parts) => join(root, "modules-data", "kirino-chat", ...parts),
      context() {}, use() {}, every() {}, later() {}, rule() {}, route() {}, log: { info() {}, warn() {} },
      on: (name, fn) => hooks.set(name, fn) };
    const options = { clock: now, random: () => draw };
    registerCircadian(api, null, options);
    registerKirinoExpressions(api, () => ({ tier: "L2", scope: `${GROUP}:user:${uid}` }), options);
    const queryText = "今天风挺大";
    const prompt = hooks.get("prompt")([{ type: "text", text: queryText }], { chat, senderId: uid, queryText });
    const items = hooks.get("reply/items")([{ kind: "text", value: "才不是啦" }, { kind: "sticker", value: "fixture" }],
      { chatId: GROUP, userText: queryText, groupTurn: { triggers: [{ uid }] } });
    return { voice: prompt.some((part) => part.text.includes("【本轮可用语音（群聊）】")), kinds: items.map(({ kind }) => kind) };
  }
  for (const draw of [0.05, 0.12, 0.28]) assert.deepEqual(turn(OWNER, draw), turn(MEMBER, draw));
  assert.deepEqual(turn(OWNER, 0.05), { voice: true, kinds: ["text", "sticker"] });
  assert.deepEqual(turn(MEMBER, 0.28), { voice: false, kinds: ["text"] });
});

test("management summary persists confirmed single-speaker counts and evaluates a seven-day 20% gap", (t) => {
  const root = temporary(t);
  const cfg = config();
  let at = TIME;
  let activity, flush;
  const api = { config: () => cfg, dataDir: (name) => join(root, name), on: (_name, fn) => { activity = fn; },
    every() {}, onDispose: (fn) => { flush = fn; } };
  const read = registerGroupPacing(api, () => at);
  const sample = (uid, i, lag, textChars, expression, voice, extra = {}) => ({
    kind: "out", chatId: GROUP, confirmed: 1, spoken: "聊天原文",
    groupTurn: { singleSpeaker: true, triggers: [{ uid, mid: String(i + 1), t: at - lag }] },
    groupPacing: { firstAt: at, textChars, expression, voice },
    ...extra,
  });
  activity(sample(OWNER, 0, 500, 10, true, false, { confirmed: 0 }));
  activity(sample(OWNER, 0, 500, 10, true, false, { chatId: `private:${OWNER}` }));
  activity(sample(OWNER, 0, 500, 10, true, false, { groupTurn: { source: "speakup" } }));
  activity(sample(OWNER, 0, 500, 10, true, false, { groupTurn: { singleSpeaker: false, triggers: [{ uid: OWNER, mid: "1", t: at - 500 }] } }));
  const mixed = sample(OWNER, 0, 500, 10, true, false);
  mixed.groupTurn.triggers.push({ uid: MEMBER, mid: "32", t: at - 500 });
  activity(mixed);
  assert.equal(read().ownerSamples, 0);
  for (let i = 0; i < 30; i++) {
    activity(sample(OWNER, i, 6000, 25, i < 6, i === 0));
    if (i < 29) activity(sample(MEMBER, i, 5000, 20, i < 5, false));
  }
  assert.equal(read().compared, false);
  assert.equal(read().measures.firstReplyMs.withinTarget, null);
  activity(sample(MEMBER, 29, 5000, 20, false, false));
  const status = read();
  assert.equal(status.compared, true);
  assert.deepEqual(status.measures.firstReplyMs, { owner: 6000, member: 5000, relativeGap: 0.2, withinTarget: true });
  assert.equal(status.measures.textChars.withinTarget, false);
  assert.equal(status.measures.expression.withinTarget, true);
  assert.deepEqual(status.measures.voice, { owner: 0.0333, member: 0, relativeGap: null, withinTarget: false });
  flush();
  const saved = JSON.parse(readFileSync(join(root, "group-pacing.json"), "utf8"));
  assert.deepEqual(Object.keys(saved), ["2026-12-01"]);
  assert.deepEqual(Object.keys(saved["2026-12-01"]).sort(), ["member", "owner"]);
  assert.deepEqual(Object.keys(saved["2026-12-01"].owner).sort(), ["count", "expression", "firstReplyMs", "textChars", "voice"]);
  const resumed = registerGroupPacing(api, () => at);
  assert.deepEqual(resumed(), status);
  at += 7 * DAY;
  assert.equal(resumed().ownerSamples, 0);
  flush();
  assert.equal(readFileSync(join(root, "group-pacing.json"), "utf8"), "{}\n");
  toggles(cfg).groupPacingEnabled = false;
  assert.equal(resumed(), null);
});

const HUB = "src/chat/hub.js";
const POLICY = "src/chat/group-policy.js";
const REPLY = "src/chat/reply.js";

function hostFixture(t) {
  const base = process.env.AURABOT_PLUGIN_DIR;
  if (!base) { t.skip("缺少宿主路径"); return undefined; }
  const root = temporary(t);
  cpSync(join(base, "src"), join(root, "src"), { recursive: true });
  cpSync(join(base, "package.json"), join(root, "package.json"));
  const read = (name) => readFileSync(join(root, name), "utf8");
  const write = (name, source) => writeFileSync(join(root, name), source);
  let hub = read(HUB);
  for (const patch of [patchQuietFile, patchTimeWindowsFile]) hub = patch(HUB, hub);
  hub = patchTyping(hub);
  for (const patch of [patchVoiceTailFile, patchOutboundFile, patchGroupRhythmFile, patchPrivateReasoningFile]) hub = patch(HUB, hub);
  write(HUB, hub);
  write(POLICY, patchGroupRhythmFile(POLICY, read(POLICY)));
  write(REPLY, patchOutboundFile(REPLY, read(REPLY)));
  const cli = fileURLToPath(new URL("../../../scripts/patch-aurabot-group-pacing.mjs", import.meta.url));
  const run = (...args) => execFileSync(process.execPath, [cli, ...args, root], { encoding: "utf8" });
  return { root, read, run, load: (name) => import(pathToFileURL(join(root, name)).href) };
}

test("host patch recognises previous phases, is idempotent and reverts byte for byte", (t) => {
  const f = hostFixture(t);
  if (!f) return;
  const before = f.read(HUB);
  f.run();
  const patched = f.read(HUB);
  assert.match(patched, /按本群公开关系和同一套节奏/);
  assert.match(patched, /singleSpeaker: p\.speakers/);
  execFileSync(process.execPath, ["--check", join(f.root, HUB)]);
  f.run();
  assert.equal(f.read(HUB), patched);
  f.run("--revert");
  f.run("--revert");
  assert.equal(f.read(HUB), before);
  assert.throws(() => patchGroupPacing("不兼容的宿主"), /未识别/);
});

test("host measures confirmed segment shape, skips simulated and ambiguous replies, and uses actual TTS fallback", async (t) => {
  const f = hostFixture(t);
  if (!f) return;
  f.run();
  const { createHub } = await f.load(HUB);
  const { normalize } = await f.load("src/core/config.js");
  const cfg = normalize({ ...config(), enabled: true, dryRun: false, voice: { enabled: true, autoChance: 0 },
    stickers: { enabled: false }, botQQ: "199" });
  const previousData = process.env.AURABOT_DATA_DIR;
  process.env.AURABOT_DATA_DIR = join(f.root, "data");
  t.after(() => {
    if (previousData === undefined) delete process.env.AURABOT_DATA_DIR;
    else process.env.AURABOT_DATA_DIR = previousData;
  });
  const events = [];
  let acknowledge = true, otherTarget = false, record = false;
  const clip = join(f.root, "audio.wav");
  writeFileSync(clip, "synthetic fixture");
  const hub = createHub({
    getConfig: () => cfg, dsh: {}, log: { info() {}, debug() {}, warn() {} },
    tts: { async speak() {
      if (record) return { file: clip, engine: "fixture" };
      throw new Error("合成失败");
    } },
    onebot: { async call(action) {
      assert.equal(action, "send_group_msg");
      return acknowledge ? { message_id: "81" } : {};
    } },
    hooks: { send: (segments) => otherTarget ? [...segments, { type: "at", data: { qq: MEMBER } }] : segments },
    onActivity: (ev) => events.push(ev),
  });
  t.after(() => hub.dispose());
  const turn = { singleSpeaker: true, triggers: [{ mid: "41", uid: OWNER, t: Date.now() - 100 }] };
  const opts = { own: true, groupTurn: turn };
  await hub.deliver(GROUP, "好 呀😄", opts);
  assert.equal(events.at(-1).confirmed, 1);
  assert.deepEqual({ ...events.at(-1).groupPacing, firstAt: 0 },
    { firstAt: 0, textChars: 3, expression: true, voice: false, ambiguous: false });
  assert(events.at(-1).groupPacing.firstAt >= turn.triggers[0].t);

  await hub.deliver(GROUP, "好呀", { ...opts, wantVoice: true });
  assert.equal(events.at(-1).groupPacing.voice, false);
  assert.equal(events.at(-1).groupPacing.textChars, 2);
  record = true;
  await hub.deliver(GROUP, "好呀", { ...opts, wantVoice: true });
  assert.equal(events.at(-1).groupPacing.voice, true);
  assert.equal(events.at(-1).groupPacing.textChars, 0);
  otherTarget = true;
  await hub.deliver(GROUP, "好呀", opts);
  assert.equal(events.at(-1).groupPacing, undefined);
  otherTarget = false;
  await hub.deliver(GROUP, "好呀", { ...opts, groupTurn: { ...turn, singleSpeaker: false } });
  assert.equal(events.at(-1).groupPacing, undefined);
  await hub.deliver(GROUP, "好呀", { ...opts, own: false });
  assert.equal(events.at(-1).groupPacing, undefined);
  const previous = events.length;
  await hub.deliver(GROUP, "好呀", { ...opts, simulate: true });
  assert.equal(events.length, previous);
  acknowledge = false;
  await hub.deliver(GROUP, "好呀", opts);
  assert.equal(events.at(-1).confirmed, 0);
  assert.equal(events.at(-1).groupPacing, undefined);
});
