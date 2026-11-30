import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { applyImpression, impressionPolicy, impressionSignal, recoverImpression, registerImpression } from "../impression.mjs";
import { initialBondImpression } from "../bond.mjs";
import { replyDelayMs } from "../deai.mjs";
import { buildFidelityReview } from "../fidelity-review.mjs";
import { canonExample } from "../lorebook.mjs";
import { patchTyping } from "../../../scripts/patch-aurabot-typing.mjs";

const DAY = 86_400_000;
const T = Date.parse("2026-11-30T09:12:00+08:00");
const init = (score, band) => ({ ...recoverImpression(null, T), first: T - 10 * DAY, score, band });

test("time-sensitive replies keep the host decision and add no after-midnight typing delay", () => {
  let keepReply = true;
  const hooks = new Map();
  registerImpression({ on: (name, fn) => hooks.set(name, fn), route() {}, isOwner: () => false }, {
    bond: { applyImpression() {}, impressionView: () => ({ band: 0 }) }, replyMode: () => ({ keepReply }),
  });
  const decide = hooks.get("group/decide");
  const info = { msg: { kind: "group", chatId: "group:101", userId: "222", text: "你好" } };
  assert.equal(decide({ reply: true }, info).reply, true);
  assert.equal(decide({ reply: false }, info).reply, false);
  keepReply = false;
  assert.equal(decide({ reply: true }, info).reply, false);
  for (const hour of ["00", "02", "05"]) {
    assert.equal(replyDelayMs({ chatId: "private:300", chars: 70, time: Date.parse(`2026-11-30T${hour}:30:00+08:00`) }), 0);
  }
});

test("limits, recovery, and hysteresis are independent from familiarity", () => {
  const below = applyImpression(init(60, 3), "doublesDown", T);
  assert.deepEqual([below.score, below.band], [48, 2]);
  const close = applyImpression(init(57, 2), "normal", T);
  assert.deepEqual([close.score, close.band], [59, 2]);
  const clear = applyImpression(init(58, 2), "normal", T);
  assert.deepEqual([clear.score, clear.band], [60, 3]);
  assert.equal(applyImpression(init(90, 4), "apology", T).score, 90);
  assert.equal(applyImpression(init(47, 2), "apology", T).score, 55);
  const minor = applyImpression(init(43, 2), "repeat", T);
  assert.equal(minor.score, 37);
  assert.equal(recoverImpression(minor, T + DAY).score, 46);
  let repeated = init(55, 3);
  for (let i = 0; i < 250; i++) repeated = applyImpression(repeated, "normal", T);
  assert.equal(repeated.score, 61);
  assert.equal(applyImpression(recoverImpression(null, T), "spam", T).score, 46);
  assert.equal(applyImpression(init(20, 1), "doublesDown", T, true).score, 20);
  assert.deepEqual([applyImpression(init(80, 2), "help", T).band, applyImpression(init(10, 3), "spam", T).band], [3, 2]);
});

test("existing member archives start neutral and only newcomers start at fifty", () => {
  assert.equal(initialBondImpression({ score: 83, msgs: 14 }, T).score, 55);
  assert.equal(initialBondImpression(null, T).score, 50);
  assert.equal(initialBondImpression({ msgs: 14, impression: 47 }, T).score, 47);
});

test("signals are conservative and owner replies never lose a probability draw", () => {
  const recent = Array.from({ length: 8 }, () => ({ at: T - 1000, key: "" }));
  assert.equal(impressionSignal("好啦开玩笑", recent, T), "normal");
  assert.equal(impressionSignal("听我说一下", recent, T), "spam");
  assert.equal(impressionSignal("本来就脸圆", [], T, true), "doublesDown");
  assert.equal(impressionSignal("怎么冲咖啡？", [{ at: T, key: "怎么冲咖啡" }, { at: T, key: "怎么冲咖啡" }], T), "repeat");
  assert.equal(impressionPolicy(1, "怎么冲咖啡", false, () => 0.26), false);
  assert.equal(impressionPolicy(1, "怎么冲咖啡", false, () => 0.24), true);
  assert.equal(impressionPolicy(0, "在吗", true, () => 0.99), true);
  assert.equal(impressionPolicy(0, "刚才是我不该 对不起", false, () => 0.99), true);
});

test("first-bubble delays respect Beijing deep night, impression and length", () => {
  const args = { chatId: "group:101", chars: 20, time: T };
  assert(replyDelayMs({ ...args, impression: 15 }, () => 0.5) > replyDelayMs({ ...args, impression: 80 }, () => 0.5));
  assert(replyDelayMs({ ...args, angry: true }, () => 0.5) < replyDelayMs(args, () => 0.5));
  assert(replyDelayMs({ ...args, chars: 400, impression: 0 }, () => 0.99) <= 5200);
  assert.equal(replyDelayMs({ ...args, time: Date.parse("2026-12-01T04:00:00+08:00") }, () => 0.5), 0);
});

test("weekly report samples questions and maintains a per-person tail without saving text", () => {
  const group = "group:101";
  const turns = [
    ["201", "你脸圆", "哈？再说一遍试试"], ["202", "怎么泡咖啡？", "嗯"],
    ["201", "今天下雨吗？", "少来"], ["201", "你看了吗", "哈？问什么"], ["201", "换个话题", "切 说吧"],
  ];
  const rows = turns.flatMap(([uid, text, reply], i) => [
    { t: T + i * 1000, chatId: group, who: "fixture", uid, text },
    { t: T + i * 1000 + 100, chatId: group, who: "bot", text: reply },
  ]);
  const report = buildFidelityReview(rows, T + 10000, () => 0);
  assert.equal(report.sampleSize, 3);
  assert.equal(report.brushOffs.numerator, 1);
  assert.deepEqual(report.emotionTail.map((item) => item.numerator), [1, 1, 1]);
  assert.doesNotMatch(JSON.stringify(report), /group:101|咖啡|fixture/);
  assert.equal(buildFidelityReview([], T).instantLong.rate, null);
});

test("canonical quotations require the supplied grade and its evidence", () => {
  const rows = JSON.parse(readFileSync(new URL("../kirino-canon-lines.json", import.meta.url)));
  assert.deepEqual(Object.fromEntries(["A", "B", "C"].map((grade) => [grade, rows.filter((row) => row.grade === grade).length])), { A: 2, B: 2, C: 79 });
  for (const row of rows) assert.match(canonExample(row), row.grade === "C" ? /勿照抄/ : /可引用/);
  assert.match(canonExample({ grade: "A", line: "未核实" }), /勿照抄/);
});

test("Aurabot 1.2.1 host patch is idempotent and sends one input state per active turn", (t) => {
  const root = process.env.AURABOT_PLUGIN_DIR;
  if (!root) { t.skip("缺少宿主路径"); return; }
  const source = readFileSync(root + "/src/chat/hub.js", "utf8");
  const patch = patchTyping(source);
  assert.equal(patchTyping(patch), patch);
  const typing = patch.match(/  const typing = new Set\(\)[\s\S]*?  function stopTyping\(key\) \{\n    typing\.delete\(key\)\n  \}/)[0];
  let cfg = { enabled: true };
  const sent = [];
  const { startTyping, stopTyping } = new Function("getConfig", "onebot", "disposed",
    typing + "\nreturn { startTyping, stopTyping };")(() => cfg, { call: async (action) => sent.push(action) }, false);
  startTyping("one", { kind: "private", userId: "201" });
  startTyping("one", { kind: "private", userId: "201" });
  stopTyping("one");
  startTyping("one", { kind: "private", userId: "201" });
  startTyping("two", { kind: "group", userId: "201" });
  cfg = { enabled: true, ext: { "kirino-chat": { onebotStandardOnly: true } } };
  startTyping("three", { kind: "private", userId: "201" });
  assert.deepEqual(sent, ["set_input_status", "set_input_status"]);
  assert.doesNotMatch(typing, /setInterval/);
});
