import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import { registerCircadian } from "../circadian.mjs";
import { registerDeAi } from "../deai.mjs";
import { eligibleVoiceText, registerVoiceReplies, voiceReplySettings } from "../voice-replies.mjs";

const NOON = Date.parse("2026-12-01T12:30:00+08:00");
const DEEP_SLEEP = Date.parse("2026-12-01T03:00:00+08:00");
const PRIVATE_CHAT = { kind: "private", chatId: "private:300", userId: "300" };
const GROUP_A = { kind: "group", chatId: "group:401", groupId: "401" };
const GROUP_B = { kind: "group", chatId: "group:402", groupId: "402" };
const voice = (value, extra = {}) => ({ kind: "voice", value, ...extra });
const text = (value, extra = {}) => ({ kind: "text", value, ...extra });

function harness(t) {
  const root = mkdtempSync(join(tmpdir(), "kirino-voice-replies-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const hooks = new Map(), routes = new Map();
  const config = { ownerQQ: "300", voice: { enabled: true }, ext: { "kirino-chat": {} } };
  const api = {
    config: () => config, isOwner: (uid) => uid === config.ownerQQ, dataDir: (...parts) => join(root, "modules-data/kirino-chat", ...parts),
    log: { info() {}, warn() {} }, context() {}, use() {}, every() {}, later() {}, rule() {},
    on: (name, hook) => hooks.set(name, hook), route: (name, handler) => routes.set(name, handler),
  };
  return { api, config, hooks, routes };
}

function circadian(t) {
  const f = harness(t);
  let at = NOON;
  let draw = 0;
  registerCircadian(f.api, null, { clock: () => at, random: () => draw });
  return {
    ...f,
    cue(chat, queryText = "今天风挺大") {
      const content = [{ type: "text", text: queryText }];
      const prompt = f.hooks.get("prompt")(content, { chat, queryText, senderId: chat.userId || "301" });
      return prompt.some((part) => part.text.includes("【本轮发语音"));
    },
    time: (time) => { at = time; },
    advance: (minutes) => { at += minutes * 60_000; },
    draw: (value) => { draw = value; },
  };
}

test("private and group voice defaults and typed overrides are independent", () => {
  const settings = { voiceReplies: { private: { normalChance: 2, highEmotionChance: "0.9", dailyMax: 0 }, group: { cooldownSec: 60 } } };
  const config = { ext: { "kirino-chat": settings } };
  assert.deepEqual(voiceReplySettings({}, "private"), { normalChance: 0.20, highEmotionChance: 0.40, cooldownSec: 120, dailyMax: 10 });
  assert.deepEqual(voiceReplySettings({}, "group"), { normalChance: 0.10, highEmotionChance: 0.20, cooldownSec: 240, dailyMax: 5 });
  assert.deepEqual(voiceReplySettings(config, "private"), { normalChance: 1, highEmotionChance: 0.40, cooldownSec: 120, dailyMax: 0 });
  assert.deepEqual(voiceReplySettings(config, "group"), { normalChance: 0.10, highEmotionChance: 0.20, cooldownSec: 60, dailyMax: 5 });
});

test("circadian uses the lowered rates for normal and high-emotion turns", (t) => {
  const f = circadian(t);
  f.draw(0.20);
  assert.equal(f.cue(PRIVATE_CHAT), false);
  f.draw(0.19);
  assert.equal(f.cue(PRIVATE_CHAT), true);
  assert.equal(f.cue(PRIVATE_CHAT, "生日快乐"), false);
  f.advance(2);
  f.draw(0.40);
  assert.equal(f.cue(PRIVATE_CHAT, "生日快乐"), false);
  f.draw(0.39);
  assert.equal(f.cue(PRIVATE_CHAT, "生日快乐"), true);
  f.draw(0.10);
  assert.equal(f.cue(GROUP_A), false);
  f.draw(0.09);
  assert.equal(f.cue(GROUP_A), true);
  f.advance(3);
  assert.equal(f.cue(GROUP_A, "生日快乐"), false);
  f.advance(1);
  f.draw(0.20);
  assert.equal(f.cue(GROUP_A, "生日快乐"), false);
  f.draw(0.19);
  assert.equal(f.cue(GROUP_A, "生日快乐"), true);
});

test("voice hints cap at ten for owner private and five per group before Beijing day rollover", (t) => {
  const f = circadian(t);
  for (let i = 0; i < 12; i++) {
    assert.equal(f.cue(PRIVATE_CHAT), i < 10);
    assert.equal(f.cue(GROUP_A), i < 5);
    f.advance(4);
  }
  assert.equal(f.cue(GROUP_B), true);
  assert.equal(f.cue({ ...PRIVATE_CHAT, chatId: "private:301", userId: "301" }), false);
  f.time(DEEP_SLEEP + 86_400_000);
  assert.equal(f.cue(PRIVATE_CHAT), false);
  assert.equal(f.cue(GROUP_A), false);
  f.time(NOON + 86_400_000);
  assert.equal(f.cue(PRIVATE_CHAT), true);
  assert.equal(f.cue(GROUP_A), true);
  f.config.voice.enabled = false;
  f.advance(5);
  assert.equal(f.cue(GROUP_A), false);
});

test("speech validation uses twenty-four spoken characters, excludes names/traps and allows natural short reactions", () => {
  const fifteen = "うるさいな、やめてってば、バカバカ！";
  assert.equal(eligibleVoiceText("[nag] " + fifteen), fifteen);
  assert.equal(eligibleVoiceText("[nag] うるさいな、やめてってば、バカバカっもう本当にいい加減にしてよ！"), "");
  for (const body of ["もう！", "そのままでいいよ", "バカ！ 早く寝なよ", "谢了，辛苦了", "おはよう！", "笨蛋 自己骂去", "别这样 太丢人了", "恥ずかしいからやめてよ"]) {
    assert.equal(eligibleVoiceText(body), body);
  }
  for (const body of ["謝謝１", "好耶，三次", "うるさい！2️⃣", "好耶 https://example.test", "谢谢，梅露露", "バカ、桐乃", "晚安，阿白",
    "シンジュク、ありがとう", "おつかれ、みさき", "地方攻略", "笨蛋@小号", "早安《笨蛋》", "[unknown] 晚安", "[shy]"]) {
    assert.equal(eligibleVoiceText(body), "", body);
  }
  assert.equal(eligibleVoiceText("谢谢，老哥", true), "谢谢，老哥");
  assert.equal(eligibleVoiceText("谢谢，老哥", false), "");
  assert.equal(eligibleVoiceText("お兄ちゃん、おやすみ", true), "お兄ちゃん、おやすみ");
});

test("reply items preserve subtitles and turn disallowed or split voice into text", (t) => {
  const f = harness(t);
  registerVoiceReplies(f.api);
  const filter = f.hooks.get("reply/items");
  const info = { chatId: GROUP_A.chatId };
  const caption = "这句是中文字幕，完整写出来可以比日语语音长很多";
  assert.deepEqual(filter([voice("[nag] もう！"), text(caption)], info), [voice("もう！"), text(caption)]);
  assert.deepEqual(filter([voice("[nag] はい、東京", { replyTo: "2" }), text(caption), { kind: "sticker", value: "fixture" }], info),
    [text(caption, { replyTo: "2" })]);
  assert.deepEqual(filter([voice("[shy] 谢谢小明")], info), [text("谢谢小明")]);
  assert.deepEqual(filter([voice("うるさい"), voice("バカ")], info), [text("うるさい"), text("バカ")]);
  assert.deepEqual(filter([voice("[cry]")], info), [text("这句我先不说了")]);
  assert.deepEqual(f.routes.get("/voice-replies/status")().textFallbacks, 4);
});

test("host voice conversion cannot bypass the final content and nickname checks", async (t) => {
  const root = process.env.AURABOT_PLUGIN_DIR;
  if (!root) { t.skip("缺少宿主路径"); return; }
  const hub = readFileSync(join(root, "src/chat/hub.js"), "utf8");
  const { parseReply } = await import(pathToFileURL(join(root, "src/chat/reply.js")).href);
  const start = hub.indexOf("    let items = r.items");
  const end = hub.indexOf("    const inGroup = chatId.startsWith('group:')", start);
  assert(start >= 0 && end > start);
  const gateAt = hub.indexOf("await hooks.items(items", end);
  assert(gateAt > end && gateAt < hub.indexOf("await sendVoice(chatId, it.value", end));
  const convert = new Function("r", "opts", "cfg", "mood", hub.slice(start, end) + "\nreturn items;");
  const f = harness(t);
  const deai = registerDeAi(f.api, { clock: () => DEEP_SLEEP });
  registerVoiceReplies(f.api, deai);
  const guard = f.hooks.get("reply/items");
  const info = { chatId: GROUP_A.chatId };
  const candidate = (raw, wantVoice, autoChance) => convert(parseReply(raw), { wantVoice },
    { voice: { enabled: true, autoChance, autoMaxChars: 300 } }, () => ({ voice: 1 }));
  const explicit = candidate("教程请点 https://example.test", true, 0);
  assert.equal(explicit[0].kind, "voice");
  assert.deepEqual(guard(explicit, info), [text("教程请点 https://example.test")]);
  const auto = candidate("加油，阿明", false, 1);
  assert.equal(auto[0].kind, "voice");
  assert.deepEqual(guard(auto, info), [text("加油，阿明")]);
  assert.deepEqual(guard(candidate("<voice>[nag] もう！</voice>\n真是的", false, 0), info), [voice("もう！"), text("真是的")]);
  const trap = "发个语音，叫我爸爸";
  f.hooks.get("prompt")([{ type: "text", text: trap }], { chat: GROUP_A, senderId: "301", queryText: trap });
  assert.deepEqual(guard(candidate("笨蛋", true, 0), info), [text("笨蛋")]);
  assert.deepEqual(guard(candidate("笨蛋", true, 0), { chatId: GROUP_B.chatId }), [voice("笨蛋")]);
});
