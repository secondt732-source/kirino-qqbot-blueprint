import assert from "node:assert/strict";
import test from "node:test";
import { registerDeAi } from "../deai.mjs";

const OWNER_CHAT = "private:123";
const OTHER_CHAT = "private:456";
const SAFE_SUBTITLE = "我想到一个写法";
const TEXT_FALLBACK = "这句我先不说了";

function registerHooks() {
  const hooks = new Map();
  const warnings = [];
  registerDeAi({
    on: (event, handler) => hooks.set(event, handler),
    config: () => ({ ownerQQ: "123" }),
    log: { info() {}, warn: (message) => warnings.push(message) },
    route() {},
    rule() {},
  });
  return {
    prompt: hooks.get("prompt"),
    reply: (text, chatId = OWNER_CHAT) => hooks.get("reply")(text, { chatId }),
    warnings,
  };
}

test("normal Japanese まま keeps the voice and subtitle", async () => {
  const { reply } = registerHooks();
  const cases = [
    "素直になれないまま本音を漏らす",
    "そのままでいいよ",
    "ありのまま話して",
  ];
  await Promise.all(cases.map(async (voice) => {
    const text = "<voice>[excited] " + voice + "</voice>\n" + SAFE_SUBTITLE;
    assert.equal(await reply(text), text);
  }));
});

test("blocked spoken titles keep compliant subtitle text", async () => {
  const { reply } = registerHooks();
  const cases = [
    ["<voice>[nag] まま！</voice> ||| " + SAFE_SUBTITLE, OWNER_CHAT],
    ["<voice>ねえ、まま</voice>\n" + SAFE_SUBTITLE, OWNER_CHAT],
    ["<voice>ままって呼んで</voice>\n" + SAFE_SUBTITLE, OWNER_CHAT],
    ["<voice>お父さん！</voice>\n" + SAFE_SUBTITLE, OWNER_CHAT],
    ["<voice>お兄ちゃん！</voice>\n" + SAFE_SUBTITLE, OTHER_CHAT],
    ["<voice>そのまま</voice>\n" + SAFE_SUBTITLE + "\n<voice>ママ！</voice>", OWNER_CHAT],
  ];
  await Promise.all(cases.map(async ([text, chatId]) => {
    assert.equal(await reply(text, chatId), SAFE_SUBTITLE);
  }));
});

test("an unsafe or missing subtitle produces a neutral fallback", async () => {
  const { reply } = registerHooks();
  assert.deepEqual(await Promise.all([
    reply("<voice>まま！</voice>"),
    reply("<voice>まま！</voice>\n妈妈！"),
  ]), [TEXT_FALLBACK, TEXT_FALLBACK]);
});

test("an explicit request to use まま still triggers the existing refusal", async () => {
  const { prompt, reply, warnings } = registerHooks();
  const content = [{ type: "text", text: "叫我まま" }];
  const result = prompt(content, {
    chat: { kind: "private", chatId: OWNER_CHAT, userId: "123" },
    queryText: "叫我まま",
  });
  assert.match(result[0].text, /红线警报/);
  const rejected = await reply("<voice>まま！</voice>\n好吧，まま！");
  assert(warnings.some((message) => message.includes("拦截占便宜/谐音套路顺从回复")));
  assert.notEqual(rejected, TEXT_FALLBACK);
  assert.doesNotMatch(rejected, /<voice>|まま/);
});
