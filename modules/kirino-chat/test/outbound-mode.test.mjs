import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import test from "node:test";
import { patchOutboundFile } from "../../../scripts/patch-aurabot-outbound-mode.mjs";
import { patchQuietFile } from "../../../scripts/patch-aurabot-quiet.mjs";
import { patchTimeWindowsFile } from "../../../scripts/patch-aurabot-time-windows.mjs";
import { patchTyping } from "../../../scripts/patch-aurabot-typing.mjs";
import { patchVoiceTailFile } from "../../../scripts/patch-aurabot-voice-tail.mjs";
import { cleanAiFlavor, registerDeAi } from "../deai.mjs";
import { smartBubbleLimit } from "../index.mjs";
import { classifyOutboundMode, dailyBubbleDelay } from "../outbound-mode.mjs";
import { registerTypoHumanizer } from "../typo-humanizer.mjs";

const GROUP = "group:101";
const SCOPE = "group:101:user:201";
const OWNER = "300";
const turnInfo = (extra) => ({ chatId: GROUP, userText: "今天怎么样", groupTurn: { triggers: [{ uid: "201", mentioned: false }] }, ...extra });
const text = (value, replyTo) => ({ kind: "text", value, ...(replyTo && { replyTo }) });
const config = (settings = {}) => ({ ownerQQ: OWNER, ext: { "kirino-chat": settings } });

function hooksFor(settings = {}, relation = { tier: "L2", scope: SCOPE }, random = () => 0) {
  const hooks = new Map();
  const cfg = config(settings);
  const api = { config: () => cfg, on: (name, fn) => hooks.set(name, fn), rule() {}, route() {}, log: { warn() {}, info() {} } };
  const replyContext = () => relation;
  registerDeAi(api, { relationship: { replyContext }, wait: async () => {}, random });
  registerTypoHumanizer(api, { replyContext, random });
  return { hooks, cfg, replyContext };
}

test("the three outbound modes distinguish ordinary style from guide and serious content", () => {
  const guide = "首先按这个表：\n\n| 选择 | 意思 |\n| --- | --- |\n| **短** | 保持标记 |\n\n- 在此填入参数。";
  const serious = "我理解你的感受，先找一位信得过的人陪你。你可以慢慢说。";
  assert.equal(classifyOutboundMode("随口问一句", "1. **就这样嘛**"), "daily");
  assert.equal(classifyOutboundMode("对照一下", guide), "guide");
  assert.equal(classifyOutboundMode("给我查一下", "看这里"), "guide");
  assert.equal(classifyOutboundMode("住院的事情怎么和家人说", serious), "serious");
  assert.equal(cleanAiFlavor(guide, "guide"), guide);
  assert.equal(cleanAiFlavor(serious, "serious"), serious);
  assert.equal(cleanAiFlavor("首先，**你等等**。"), "你等等");
  assert.equal(cleanAiFlavor("**你等等**，这样更好。", "daily", { spacePunctuation: false }), "你等等，这样更好。");
});

test("a request for worked calculations preserves the result and the reasoning", async () => {
  const f = hooksFor({}, { tier: "L1", scope: SCOPE });
  const input = "认真问一下，给初学者解释 3/4 和 2/3 谁更大，保留分步计算。";
  const info = turnInfo({ userText: input });
  const modelReply = "先通分，4 和 3 的最小公倍数是 12。\n\n3/4 = 9/12\n2/3 = 8/12\n\n所以 3/4 更大。";
  assert.equal(await f.hooks.get("reply")(modelReply, info), modelReply);
  assert.equal(info.outboundMode, "guide");
  assert.equal(classifyOutboundMode("一步一步推导给我看"), "guide");
  assert.equal(classifyOutboundMode("一步一步来，先聊两句"), "daily");
  assert.equal(classifyOutboundMode("认真问一下，今天开心吗？"), "daily");
});

test("cleanup, typo protection and bubble limiting use the same mode from the reply hook", async () => {
  const f = hooksFor();
  const info = turnInfo({ userText: "给我写一个配队攻略" });
  const raw = "- **我今天先试一套**\n- 确认效果再调整。";
  const outgoing = await f.hooks.get("reply")(raw, info);
  assert.equal(info.outboundMode, "guide");
  assert.equal(outgoing, raw);
  assert.equal(info.dailyBubbleDelayMs, undefined);
  const items = raw.split("\n").map((line) => text(line));
  assert.equal(smartBubbleLimit(items, info, { tier: "L0" }, OWNER), items);
  const typoInput = [text("我今天还是懒得出门")];
  assert.equal(f.hooks.get("reply/items")(typoInput, { ...info, userText: "外面很冷" }), typoInput);

  const formatted = [ { type: "text", data: { text: "`<face:说明>` 与 <face:串出>" } } ];
  assert.equal(f.hooks.get("send")(formatted, info)[0].data.text, "`<face:说明>` 与");
  assert.equal(await f.hooks.get("reply")("老哥，你看看。", info), "你看看。");
});

test("daily bubble caps respect verified familiarity and preserve punctuation and media positions", async () => {
  const familiar = { tier: "L2", scope: SCOPE };
  const surface = { tier: "L1", scope: SCOPE };
  const f = hooksFor({}, familiar, () => 1);
  const info = turnInfo();
  assert.equal(await f.hooks.get("reply")("**你等一下**，我还在看。", info), "你等一下 我还在看");
  assert.equal(info.outboundMode, "daily");
  assert.equal(info.dailyBubbleDelayMs, 2000);
  const outside = hooksFor({}, surface);
  assert.equal(await outside.hooks.get("reply")("**你等一下**，我还在看。", turnInfo()), "你等一下 我还在看");
  const keepSurface = hooksFor({ preserveSurfacePunctuation: true }, surface);
  assert.equal(await keepSurface.hooks.get("reply")("**你等一下**，我还在看。", turnInfo()), "你等一下，我还在看。");
  const disabled = hooksFor({ outboundModesEnabled: false }, surface);
  const disabledInfo = turnInfo();
  assert.equal(await disabled.hooks.get("reply")("**你等一下**，我还在看。", disabledInfo), "你等一下 我还在看");
  assert.equal(disabledInfo.outboundMode, undefined);
  const bubbles = [text("我看看"), text("等我回你", "2")];
  const picture = { kind: "image", value: "fixture.png" };
  assert.equal(smartBubbleLimit(bubbles, info, familiar, OWNER), bubbles);
  assert.deepEqual(smartBubbleLimit([picture, ...bubbles], info, surface, OWNER), [picture, text("我看看 等我回你", "2")]);
  assert.equal(smartBubbleLimit(bubbles, turnInfo({ chatId: "group:102" }), familiar, OWNER).length, 1);
  assert.equal(smartBubbleLimit(bubbles, turnInfo({ chatId: "private:" + OWNER }), undefined, OWNER).length, 2);
  assert.equal(smartBubbleLimit([text("唔"), text("好吧"), text("我来了")], info, familiar, OWNER).length, 1);
  assert.equal(dailyBubbleDelay(config(), () => 0), 800);
  assert.equal(dailyBubbleDelay(config(), () => 0.5), 1400);
  assert.equal(dailyBubbleDelay(config({ dailyBubbleDelayMs: [0, 5000] }), () => 1), 2000);
  assert.equal(dailyBubbleDelay(config({ dailyBubbleDelayMs: [1200, 1500] }), () => 1), 1500);
});

function loadDelivery(source, env) {
  const start = source.indexOf("  async function deliverTurn(");
  const end = source.indexOf("  // ---------- 盯 DSH 会话", start);
  assert(start >= 0 && end > start);
  return new Function("env", `const { ${Object.keys(env).join(",")} } = env;
    let lastBotToOwner, lastChatAt;
    ${source.slice(start, end)}
    return deliverTurn;`)(env);
}

test("the reversible host patch preserves rich content through the actual delivery path and replaces only the daily text pause", async (t) => {
  const host = process.env.AURABOT_PLUGIN_DIR;
  if (!host) { t.skip("缺少宿主路径"); return; }
  const root = mkdtempSync(join(tmpdir(), "kirino-outbound-mode-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "src/chat"), { recursive: true });
  mkdirSync(join(root, "src/security"), { recursive: true });
  const hubName = "src/chat/hub.js";
  const replyName = "src/chat/reply.js";
  for (const name of ["package.json", hubName, replyName, "src/security/leak-guard.js"]) copyFileSync(join(host, name), join(root, name));
  const vanilla = readFileSync(join(root, hubName), "utf8");
  assert.equal(patchOutboundFile(hubName, patchOutboundFile(hubName, vanilla), true), vanilla);
  const base = patchVoiceTailFile(hubName, patchTyping(patchTimeWindowsFile(hubName, patchQuietFile(hubName, vanilla))));
  const baseReply = readFileSync(join(root, replyName), "utf8");
  writeFileSync(join(root, hubName), base);
  const script = fileURLToPath(new URL("../../../scripts/patch-aurabot-outbound-mode.mjs", import.meta.url));
  const run = (...args) => execFileSync(process.execPath, [script, ...args, root], { encoding: "utf8" });
  run();
  const patched = readFileSync(join(root, hubName), "utf8");
  const patchedReply = readFileSync(join(root, replyName), "utf8");
  run();
  assert.equal(readFileSync(join(root, hubName), "utf8"), patched);
  assert.equal(readFileSync(join(root, replyName), "utf8"), patchedReply);
  for (const name of [hubName, replyName]) execFileSync(process.execPath, ["--check", join(root, name)]);
  const parsers = await import(pathToFileURL(join(root, replyName)).href);
  const sent = [], waits = [], seenModes = [];
  const state = { confirmed: 0, sent: 0 };
  const relation = { tier: "L2", scope: SCOPE };
  const { hooks, cfg } = hooksFor({}, relation, () => 0.5);
  const deliver = loadDelivery(patched, {
    disposed: false, getConfig: () => ({ voice: { enabled: true, autoChance: 0 }, stickers: { enabled: true, autoChance: 0 } }),
    cleaningFor: () => ({ promptSources: [] }), ...parsers, bubbleDelay: () => 1800,
    hooks: { reply: hooks.get("reply"), items: (items, info) => {
      assert(info.groupTurn?.triggers?.length);
      seenModes.push(info.outboundMode);
      return smartBubbleLimit(items, info, relation, OWNER);
    } },
    outputScope: { getStore: () => state },
    log: { info() {}, debug() {}, warn() {} }, silenceTurn: () => "silent", stickers: { pickForReply: () => null },
    groupRefs: new Map([["101", { "2": { mid: "71" } }]]), failStore: { run: (_errors, body) => body() },
    pause: async (ms) => waits.push(ms), mood: () => ({ delay: 2, voice: 1, sticker: 1 }),
    sendText: async (_chat, value, replyTo, _missed, _uid, opts) => {
      sent.push({ value, replyTo, opts });
      state.confirmed++;
      state.sent++;
    },
    groupSaid: new Map(), groupEngaged: new Map(), ENGAGE_MS: 6000, saidElsewhere: new Map(),
    logChat() {}, lastGroupAt: new Map(), lastPrivateAt: new Map(), onActivity() {},
  });
  const groupTurn = { triggers: [{ uid: "201", mentioned: false }] };
  const guide = ["**选择**", "| A | B |", "| --- | --- |", "| a|||b | 值<br>第二行 |", "", "- 步骤一", "- 步骤二", "", "\`\`\`js", 'const format = "||| <reply:4> <voice>例句</voice>";', "\`\`\`"].join("\n");
  await deliver(GROUP, "<reply:2>" + guide, { userText: "给我攻略和代码示例", groupTurn, wantVoice: true });
  assert.deepEqual(sent[0], { value: guide, replyTo: "71", opts: { preserveFormatting: true } });
  assert.equal(sent.length, 1);
  assert.deepEqual(waits, []);
  assert.deepEqual(seenModes, ["guide"]);

  await deliver(GROUP, "**别得意**|||明天再聊", { userText: "随便聊聊", groupTurn });
  assert.deepEqual(sent.slice(1).map(({ value }) => value), ["别得意", "明天再聊"]);
  assert.deepEqual(waits, [1400]);
  relation.tier = "L1";
  await deliver(GROUP, "今天天气不错。|||可以出门。", { userText: "随便聊聊", groupTurn });
  assert.equal(sent.at(-1).value, "今天天气不错。 可以出门。");
  assert.deepEqual(waits, [1400]);

  cfg.ext["kirino-chat"].outboundModesEnabled = false;
  relation.tier = "L2";
  await deliver(GROUP, "别得意|||明天再聊", { userText: "随便聊聊", groupTurn });
  assert.deepEqual(waits, [1400, 3600]);
  run("--revert");
  run("--revert");
  assert.equal(readFileSync(join(root, hubName), "utf8"), base);
  assert.equal(readFileSync(join(root, replyName), "utf8"), baseReply);
});
