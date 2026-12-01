import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { chooseDecoration, registerKirinoExpressions } from "../kirino-expressions.mjs";
import { classifyOutboundMode } from "../outbound-mode.mjs";
import { registerTypoHumanizer, tryInjectTypo } from "../typo-humanizer.mjs";
import { registerVoiceReplies } from "../voice-replies.mjs";

const CHAT = "group:101";
const UID = "201";
const T0 = Date.parse("2026-12-01T12:30:00+08:00");
const text = (value, extra) => ({ kind: "text", value, ...extra });
const voice = (value, extra) => ({ kind: "voice", value, ...extra });
const sticker = (value) => ({ kind: "sticker", value });
const GUIDE_CASES = ["帮我查一下这个阵容", "给我配队攻略", "这段报错怎么处理"];

function harness(t) {
  const root = mkdtempSync(join(tmpdir(), "kirino-decoration-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const settings = {};
  const config = { botQQ: "900", ownerQQ: "302", voice: { enabled: true }, stickers: { enabled: true }, ext: { "kirino-chat": settings } };
  const hooks = new Map(), routes = new Map(), sent = [], timers = new Map(), dispose = [];
  let time = T0, draw = 0, next = 0;
  let relation = { tier: "L2", scope: `${CHAT}:user:${UID}` };
  const api = {
    dataDir: (...parts) => join(root, "modules-data", "kirino-chat", ...parts), config: () => config, settings: () => settings,
    rule() {}, log: { info() {}, warn() {} },
    on(name, fn) { hooks.set(name, [...(hooks.get(name) || []), fn]); },
    route(name, fn) { routes.set(name, fn); },
    onDispose: (fn) => dispose.push(fn),
    later(ms, fn) { const id = ++next; timers.set(id, { due: time + ms, fn }); return () => timers.delete(id); },
    async sendText(chatId, value) { sent.push({ chatId, value }); },
  };
  const options = { clock: () => time, random: () => draw, replyContext: () => relation };
  const run = (name, ...args) => { for (const fn of hooks.get(name) || []) fn(...args); };
  const filter = (items, info) => (hooks.get("reply/items") || []).reduce((items, fn) => fn(items, info), items);
  function message(chatId = CHAT, userId = UID, body = "接着聊吧") {
    run("message", { chatId, userId, messageId: String(++next), text: body });
  }
  function confirmed(value, chatId = CHAT, confirmed = 1) { run("activity", { kind: "out", chatId, spoken: value, confirmed }); }
  async function tick(ms) {
    time += ms;
    for (const [id, timer] of timers) {
      if (timer.due <= time) { timers.delete(id); await timer.fn(); }
    }
  }
  return { api, settings, config, options, filter, message, confirmed, tick, sent, timers,
    onebot: (event) => run("onebot", { post_type: "message", message_type: "group", group_id: "101", user_id: UID, self_id: "900", message_id: "61", ...event }),
    status: () => routes.get("/typo/status")(), draw: (n) => { draw = n; }, relation: (scope) => { relation = scope; },
    dispose: () => { for (const cancel of dispose) cancel(); },
  };
}

const info = (overrides) => ({ chatId: CHAT, userText: "外面风挺大的", groupTurn: { triggers: [{ uid: UID, mentioned: false }] }, ...overrides });

test("the combined probabilities share one draw and can never exceed twenty-five percent", () => {
  for (const weights of [{ voice: 1, sticker: 1, kaomoji: 0.15 }, { voice: 0, sticker: 0.22, kaomoji: 0 }, { kaomoji: 0.14 }]) {
    const decisions = Array.from({ length: 1000 }, (_, i) => chooseDecoration(weights, 0.25, i / 1000));
    assert(decisions.filter(Boolean).length <= 250);
    assert.equal(chooseDecoration(weights, 0.25, 0.25), "");
  }
  assert.equal(chooseDecoration({ voice: 1 }, 2, 0.5), "");
  assert.equal(chooseDecoration({ voice: 1 }, 0, 0), "");
  assert.equal(chooseDecoration({ voice: 1 }, 0.25, 0.10), "voice");
});

test("the final decorator keeps only one channel, preserving subtitles, references and other media", (t) => {
  const f = harness(t);
  registerVoiceReplies(f.api);
  registerKirinoExpressions(f.api, f.options.replyContext, f.options);
  const items = [voice("[shy] もう！", { replyTo: 2 }), text("才不是 (¬_¬) ｗｗｗ"), sticker("one"), sticker("two")];
  assert.deepEqual(f.filter(items, info()), [voice("もう！", { replyTo: 2 }), text("才不是")]);
  f.draw(0.18);
  assert.deepEqual(f.filter(items, info()), [text("才不是", { replyTo: 2 }), sticker("one")]);
  f.draw(0.25);
  assert.deepEqual(f.filter(items, info()), [text("才不是", { replyTo: 2 })]);
  assert.deepEqual(f.filter([voice("ありがとう", { replyTo: 1 })], info()), [text("ありがとう", { replyTo: 1 })]);
  const image = { kind: "image", value: "fixture.png" };
  assert.deepEqual(f.filter([image, text("才不是 (¬_¬)")], info()), [image, text("才不是")]);
  assert.deepEqual(f.filter([text("才不是 QAQ ╮(╯_╰)╭ ^_^")], info()), [text("才不是")]);
  assert.deepEqual(f.filter([text("才不是QAQ 型号 (v2)")], info()), [text("才不是 型号 (v2)")]);
  assert.deepEqual(f.filter([text("看 `value  ||| x` 和 [链接](https://example.test/a) (¬_¬)")], info()),
    [text("看 `value  ||| x` 和 [链接](https://example.test/a)")]);
  f.settings.decorationMaxChance = 0;
  f.draw(0);
  assert.deepEqual(f.filter(items, info()), [text("才不是", { replyTo: 2 })]);
});

test("the kaomoji channel uses the same gate and surface groups stay plain", (t) => {
  const f = harness(t);
  registerKirinoExpressions(f.api, f.options.replyContext, f.options);
  const base = [text("才不是这样的啦")];
  assert.match(f.filter(base, info())[0].value, /\/{4}/u);
  f.relation({ tier: "L1", scope: `${CHAT}:user:${UID}` });
  assert.deepEqual(f.filter(base, info({ chatId: "group:102" })), base);
  f.settings.decorationGateEnabled = false;
  const pair = f.filter([voice("もう"), text("才不是")], info({ chatId: "group:102" }));
  assert.equal(pair[0].kind, "voice");
  assert.notEqual(pair[1].value, "才不是");
});

test("typos exclude risky input and output, missing scope, direct mentions and voice", (t) => {
  const f = harness(t);
  registerTypoHumanizer(f.api, f.options);
  const base = [text("我今天还是懒得出门")];
  for (const input of [...GUIDE_CASES, "有人住院了怎么办", "今天要转三百块", "这个只要３块", "看 https://example.test", "张三今天回来吗",
    "我想做……人生咨询！", "ありがとね、兄貴", "……言い辛いんだケドさ"])
    assert.deepEqual(f.filter(base, info({ userText: input })), base, input);
  for (const unsafe of ["不要小看儿童动画！我今天想去", "我今天收了五十元", "王小明今天说得对", "我今天要发 e.test 链接", "我今天要跑１圈", "我今天要玩梅露露"])
    assert.equal(tryInjectTypo(unsafe, () => 0), null, unsafe);
  assert.equal(classifyOutboundMode(GUIDE_CASES[0]), "guide");
  assert.equal(classifyOutboundMode("今天有人住院了"), "serious");
  assert.equal(classifyOutboundMode("今天出来吹吹风"), "daily");
  assert.deepEqual(f.filter(base, info({ groupTurn: { triggers: [{ uid: UID, mentioned: true }] } })), base);
  assert.deepEqual(f.filter(base, info({ groupTurn: { triggers: [{ uid: UID }] } })), base);
  assert.deepEqual(f.filter(base, info({ groupTurn: { triggers: [{ uid: UID, mentioned: false }, { uid: "202", mentioned: false }] } })), base);
  const quoted = [{ ...base[0], replyTo: 1 }];
  assert.deepEqual(f.filter(quoted, info()), quoted);
  assert.deepEqual(f.filter([voice("もう！")], info()), [voice("もう！")]);
  assert.deepEqual(f.filter([voice("もう！"), ...base], info()), [voice("もう！"), ...base]);
  f.relation({ tier: "L0", scope: `${CHAT}:user:${UID}` });
  assert.deepEqual(f.filter(base, info()), base);
  f.relation({ tier: "L1", scope: `${CHAT}:user:${UID}` });
  assert.notDeepEqual(f.filter(base, info()), base);
  assert.equal(f.timers.size, 0);
});

test("correction waits for confirmed delivery and a reply from the same actor cancels within three seconds", async (t) => {
  const f = harness(t);
  registerTypoHumanizer(f.api, f.options);
  const [mutated] = f.filter([text("我今天还是懒得出门")], info());
  await f.tick(6000);
  f.confirmed(mutated.value, CHAT, 0);
  assert.equal(f.timers.size, 0);
  assert.equal(f.status().triggered, 0);
  f.confirmed("这不是刚才的回复");
  assert.equal(f.timers.size, 0);
  f.confirmed(mutated.value);
  assert.equal(f.timers.size, 1);
  await f.tick(1000);
  f.message(CHAT, "202");
  f.message("group:102", UID);
  f.onebot({ post_type: "notice" });
  f.onebot({ self_id: "901" });
  assert.equal(f.timers.size, 1);
  await f.tick(2000);
  f.onebot();
  await f.tick(50);
  assert.deepEqual(f.sent, []);
  assert.equal(f.status().triggered, 1);
  assert.equal(f.status().cancelled, 1);
  assert.doesNotMatch(JSON.stringify(f.status()), /今天|group:101|\bfixed\b/u);
});

test("correction sends once after the complete window and module disposal cancels outstanding sends", async (t) => {
  const f = harness(t);
  registerTypoHumanizer(f.api, f.options);
  const base = [text("我今天还是懒得出门")];
  const [mutated] = f.filter(base, info());
  f.confirmed(mutated.value);
  await f.tick(3001);
  f.message();
  await f.tick(49);
  assert.equal(f.sent.length, 1);
  assert.match(f.sent[0].value, /懒得/);
  await f.tick(1000);
  assert.equal(f.status().corrected, 1);
  assert.deepEqual(f.filter(base, info()), base);

  await f.tick(30 * 60_000);
  const [next] = f.filter(base, info());
  f.confirmed(next.value);
  f.dispose();
  await f.tick(3050);
  assert.equal(f.sent.length, 1);
});
