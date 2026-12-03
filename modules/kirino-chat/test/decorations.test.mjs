import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { chooseDecoration, registerKirinoExpressions } from "../kirino-expressions.mjs";
import { classifyOutboundMode } from "../outbound-mode.mjs";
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
