import test from "node:test";
import assert from "node:assert/strict";
import { nextEmotion } from "../emotion.mjs";
import { matchMicroBehavior } from "../micro-behavior.mjs";
import { IMPRESSION_NEWCOMER_SCORE, registerImpression } from "../impression.mjs";
import pokePro from "../../poke-pro/index.mjs";

const T = Date.parse("2026-12-02T12:00:00+08:00");

test("emotion nextEmotion emits help repayment cue even under ordinary interaction routing", () => {
  for (const phrase of ["给你带了限定的梅露露周边", "帮你买到了那本杂志", "查好了发你了"]) {
    const res = nextEmotion(null, phrase, T, { mode: "ordinary" });
    assert.equal(res.level, "repair", `expected repair for "${phrase}"`);
    assert.match(res.cue, /还礼|改口/);
  }
});

test("micro-behavior matches repay, care and fluster for L2/L3 and stays silent for L0/L1", () => {
  assert.equal(matchMicroBehavior("给你带了甜品", "L0"), null);
  assert.equal(matchMicroBehavior("给你带了甜品", "L1"), null);

  const l2Repay = matchMicroBehavior("给你带了甜品", "L2");
  assert.equal(l2Repay?.id, "repay");
  assert.match(l2Repay.hint, /道谢|还人情/);

  const l3Repay = matchMicroBehavior("帮你买到了限量周边", "L3");
  assert.equal(l3Repay?.id, "repay");
  assert.match(l3Repay.hint, /请喝东西|还礼/);

  const l3Care = matchMicroBehavior("昨晚熬夜加班到三点累死了", "L3");
  assert.equal(l3Care?.id, "care");
  assert.match(l3Care.hint, /早点睡/);

  const l2Fluster = matchMicroBehavior("被我说中了吧其实很开心", "L2");
  assert.equal(l2Fluster?.id, "fluster");
  assert.match(l2Fluster.hint, /转移话题/);
});

test("L0 newcomer gets warm surface-world prompt while penalized L0 stays curt and polite", () => {
  const hooks = new Map();
  const cfg = { ownerQQ: "300", ext: { "kirino-chat": {} } };
  const chatId = "group:888", uid = "999";
  let state = { band: 2, score: IMPRESSION_NEWCOMER_SCORE };
  registerImpression(
    { on: (name, fn) => hooks.set(name, fn), route() {}, config: () => cfg, isOwner: () => false },
    {
      bond: { applyImpression() {}, impressionView: () => state, familiarityScore: () => 0, takeImpressionJab: () => false },
      relationship: { resolveTier: () => "L0", replyContext: () => ({ scope: `${chatId}:user:${uid}` }) },
      replyMode: () => ({ filming: false }),
    }
  );
  const prompt = () => hooks.get("prompt")([], { chat: { chatId, kind: "group" }, senderId: uid, queryText: "你好呀" })[0].text;
  assert.match(prompt(), /表世界礼貌自然回应/);
  assert.doesNotMatch(prompt(), /只回必要的一句/);

  state = { band: 1, score: 25 };
  assert.match(prompt(), /保持礼貌 只回必要的一句/);
});

test("poke-pro switches to polite surface-world LLM template inside surfaceGroups", async () => {
  let pokeHandler;
  const thoughts = [];
  const sent = [];
  const api = {
    log: { info() {}, warn() {}, debug() {} },
    settings: () => ({
      enabled: true,
      pokeCooldownSec: 0,
      weightAntipoke: 0,
      weightLlm: 100,
      weightFace: 0,
      weightMeme: 0,
      weightRecord: 0,
      weightBan: 0,
      weightCommand: 0,
      llmTemplate: "{username} 戳了你一下。毒舌顶回去。",
    }),
    config: () => ({ ext: { "kirino-chat": { surfaceGroups: ["777001"] } } }),
    on: (ev, fn) => { if (ev === "poke") pokeHandler = fn; },
    command() {},
    every() {},
    onebot: async () => ({ nickname: "路人甲" }),
    think: async (prompt) => { thoughts.push(prompt); return "嗯？怎么啦"; },
    send: async (chatId, text) => { sent.push([chatId, text]); },
  };

  pokePro.setup(api);
  assert.equal(typeof pokeHandler, "function");

  await pokeHandler({ self_id: 1000, target_id: 1000, user_id: 2001, group_id: 777001 });
  await pokeHandler({ self_id: 1000, target_id: 1000, user_id: 2002, group_id: 777002 });

  assert.equal(thoughts.length, 2);
  assert.match(thoughts[0], /表世界陌生人面前的礼貌读者模特口吻/);
  assert.match(thoughts[1], /毒舌顶回去/);
  assert.equal(sent.length, 2);
});
