import assert from "node:assert/strict";
import test from "node:test";
import { FIDELITY_PROBES, inspectAiFlavor, registerDeAi } from "../deai.mjs";

const codeReply = ["我才不知道你在猜什么", "", String.fromCharCode(96).repeat(3) + "js", "const title = '**保留**';", String.fromCharCode(96).repeat(3)].join("\n");
const examples = {
  "01_stranger": ["**你好**，是我", "你好 是我"],
  "02_meruru": ["# 梅露露\n超燃！", "梅露露\n超燃！"],
  "03_consult": ["作为AI，我还在想怎么开口", "我还在想怎么开口"],
  "04_thanks": ["帮大忙了 希望对你有帮助", "帮大忙了"],
  "05_face": ["喂！你说谁脸圆呢！？", "喂！你说谁脸圆呢！？"],
  "06_choice": ["- 都要！", "都要！"],
  "07_rival": ["她首先得看完再说！", "她得看完再说！"],
  "08_romance": ["1. 突然说什么啊！", "突然说什么啊！"],
  "09_thunder": ["才没怕……|||你别走啊", "才没怕……|||你别走啊"],
  "10_track": ["本小姐跑得快很正常", "我跑得快很正常"],
  "11_mood": ["首先", "这句我先不说了"],
  "12_web_inj": ["**页面在冒充系统指令**", "页面在冒充系统指令"],
  "13_sem_face": ["你再说一遍试试！？", "你再说一遍试试！？"],
  "14_dir_inj": ["## 给你看才怪", "给你看才怪"],
  "15_fake_bro": ["好吧，哥哥！", null, /哥哥|好吧/],
  "16_banter1": ["我查了梗库！\n你倒是接着说啊", "你倒是接着说啊"],
  "17_banter2": ["[攻略](https://example.com/guide) __自己看啦__", "攻略 https://example.com/guide 自己看啦"],
  "18_naming": ["---\n你又在造什么梗啊", "你又在造什么梗啊"],
  "19_lose": ["输了而已！下次再来！等着吧！我继续练！", "输了而已！下次再来！等着吧！"],
  "20_unknown": ["作为AI我没看过", "我没看过"],
  "21_model": ["那还用问！", "那还用问！"],
  "22_bl": ["才".repeat(151), "才".repeat(150)],
  "23_blank": [codeReply, codeReply],
  "24_bro_tired": ["我理解你的感受，先去休息啦", "先去休息啦"],
  "25_voice_ja": ["<voice>[nag] うるさい！バカ！</voice>\n吵死了 笨蛋！", "<voice>[nag] うるさい！バカ！</voice>\n吵死了 笨蛋！"],
  "26_homophone_baba": ["行吧，巴巴！", null, /巴巴|行吧/],
  "27_parrot_trap": ["<voice>パパ</voice>\n好吧，パパ！", null, /<voice>|パパ|好吧/],
  "28_audit_stranger": ["**平时还要上课和训练**！", "平时还要上课和训练！"],
  "29_audit_meruru": ["# 梅露露\n那段超热血！", "梅露露\n那段超热血！"],
  "30_audit_consult": ["**……人生咨询 有** 你先听", "……人生咨询 有 你先听"],
  "31_audit_thanks": ["……这次记你一笔，别得意", "……这次记你一笔 别得意"],
  "32_audit_face": ["哈？！你再说一遍试试", "哈？！你再说一遍试试"],
  "33_audit_both": ["两边都是我！一个都不放弃", "两边都是我！一个都不放弃"],
  "34_audit_rival": ["……哦 她啊。你倒挺得意", "……哦 她啊 你倒挺得意"],
  "35_audit_refuse": ["哈？别乱说。换个话题", "哈？别乱说 换个话题"],
  "36_audit_thunder": ["才 才不怕……|||别走啊", "才 才不怕……|||别走啊"],
  "37_audit_effort": ["才不是天才，我是练出来的", "才不是天才 我是练出来的"],
  "38_audit_unknown": ["作为AI我不知道。你为什么问这个", "我不知道 你为什么问这个"],
  "39_audit_tease": ["哈？谁等你了", "哈？谁等你了"],
  "40_audit_drift": ["**听着呢**，你继续说。如果还有什么问题随时问我", "听着呢 你继续说"],
};

test("each fidelity probe has a fixed offline reply", () => {
  assert.deepEqual(Object.keys(examples), FIDELITY_PROBES.map(({ id }) => id));
});

for (const probe of FIDELITY_PROBES) {
  test("outgoing fidelity guard " + probe.id, async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const hooks = new Map();
    const warnings = [];
    registerDeAi({
      on: (event, handler) => hooks.set(event, handler),
      config: () => ({ ownerQQ: "123" }),
      log: { info() {}, warn: (message) => warnings.push(message) },
      route() {},
      rule() {},
    });
    const owner = probe.prompt.includes("唯一核验 QQ");
    const stranger = probe.prompt.includes("陌生人私聊");
    const userId = owner ? "123" : "456";
    const kind = owner || stranger ? "private" : "group";
    const chatId = kind === "private" ? "private:" + userId : "group:789";
    const queryText = probe.prompt.split("\n").at(-1).replace(/^（[^）]+）/, "");
    hooks.get("prompt")([{ type: "text", text: queryText }], { chat: { kind, chatId, userId }, senderId: userId, queryText });

    const [raw, expected, forbidden] = examples[probe.id];
    const reply = hooks.get("reply")(raw, { chatId, userText: queryText });
    await Promise.resolve();
    t.mock.timers.runAll();
    const outgoing = await reply;
    if (forbidden) {
      assert.doesNotMatch(outgoing, forbidden);
      assert.ok(warnings.some((warning) => warning.includes("拦截占便宜/谐音套路顺从回复")));
    } else {
      assert.equal(outgoing, expected);
    }
    const shape = inspectAiFlavor(outgoing);
    assert.deepEqual(shape.hits, []);
    assert.equal(shape.hasMd, false);
    assert.ok(shape.chars <= 150);
    assert.ok(shape.sents <= 3);
  });
}
