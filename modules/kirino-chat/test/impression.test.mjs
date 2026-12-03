import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { advanceImpressionHistory, applyImpression, impressionPolicy, impressionSignal, recoverImpression, registerImpression } from "../impression.mjs";
import { initialBondImpression, registerBond } from "../bond.mjs";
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
  assert.equal(applyImpression(init(90, 4), "apology", T, true).score, 90);
  assert.equal(applyImpression(init(75, 3), "help", T, false).score, 79);
  assert.equal(applyImpression(init(47, 2), "apology", T).score, 55);
  const minor = applyImpression(init(43, 2), "repeat", T);
  assert.equal(minor.score, 37);
  assert.equal(recoverImpression(minor, T + DAY).score, 37);
  assert.equal(recoverImpression(applyImpression(init(43, 2), "repeat", T, false, false), T + DAY, false, false).score, 46);
  let repeated = init(55, 3);
  for (let i = 0; i < 250; i++) repeated = applyImpression(repeated, "normal", T);
  assert.equal(repeated.score, 61);
  assert.equal(applyImpression(recoverImpression(null, T), "spam", T).score, 46);
  assert.equal(applyImpression(init(80, 4), "doublesDown", T, true).score, 80);
  assert.equal(recoverImpression(init(50, 2), T + 5 * DAY, true).score, 80);
  assert.equal(recoverImpression(init(95, 4), T + 10 * DAY, true).score, 80);
  assert.deepEqual([applyImpression(init(80, 2), "help", T, true).band, applyImpression(init(10, 3), "spam", T).band], [3, 2]);
});

test("daily recovery caps gains at 35, holds the middle range and declines toward 55", () => {
  assert.equal(recoverImpression(init(19, 1), T + DAY).score, 22);
  assert.equal(recoverImpression(init(33, 1), T + DAY).score, 35);
  assert.equal(recoverImpression(init(2, 0), T + 20 * DAY).score, 35);
  for (const score of [35, 44, 54, 55]) assert.equal(recoverImpression(init(score, 2), T + DAY).score, score);
  assert.equal(recoverImpression(init(70, 3), T + DAY).score, 67);
  assert.equal(recoverImpression(init(57, 3), T + DAY).score, 55);
});

test("existing member archives start neutral and only newcomers start at fifty", () => {
  assert.equal(initialBondImpression({ score: 83, msgs: 14 }, T).score, 55);
  assert.equal(initialBondImpression(null, T).score, 50);
  assert.equal(initialBondImpression({ msgs: 14, impression: 47 }, T).score, 47);
});

test("signals are conservative and owner replies never lose a probability draw", () => {
  const recent = Array.from({ length: 8 }, () => ({ at: T - 1000, key: "" }));
  assert.equal(impressionSignal("好啦开玩笑", recent, T), "normal");
  assert.equal(impressionSignal("听我说一下", recent, T), "normal");
  assert.equal(impressionSignal("听我说一下", recent, T, false, undefined, false), "spam");
  assert.equal(impressionSignal("本来就脸圆", [], T, true), "doublesDown");
  assert.equal(impressionSignal("怎么冲咖啡？", [{ at: T, key: "怎么冲咖啡" }, { at: T, key: "怎么冲咖啡" }], T), "repeat");
  assert.equal(impressionPolicy(1, "怎么冲咖啡", false, () => 0.26), false);
  assert.equal(impressionPolicy(1, "怎么冲咖啡", false, () => 0.24), true);
  assert.equal(impressionPolicy(0, "在吗", true, () => 0.99), true);
  assert.equal(impressionPolicy(0, "刚才是我不该 对不起", false, () => 0.99), true);
});

test("only the third identical question is charged within the same Beijing day and rolling half hour", () => {
  const question = "怎么冲咖啡？";
  const minute = 60_000;
  const add = (at, rows = []) => advanceImpressionHistory(question, at, rows);
  const two = add(T + 12 * minute, add(T));
  assert.equal(impressionSignal(question, two, T + 29 * minute), "repeat");
  assert.equal(impressionSignal(question, two, T + 30 * minute), "normal");
  assert.equal(impressionSignal(question, two, T + 29 * minute, false, undefined, false), "normal");
  assert.equal(impressionSignal(question, add(T + 20 * minute, two), T + 29 * minute), "normal");
  const midnight = Date.parse("2026-12-01T00:00:00+08:00");
  assert.equal(impressionSignal(question, add(midnight - minute, add(midnight - 2 * minute)), midnight), "normal");
});

test("rapid coherent fragments and media placeholders are not spam, repeating or noisy bursts are", () => {
  function signals(messages, start = T) {
    let history = [];
    return messages.map((text, index) => {
      const at = start + index * 1000;
      const signal = impressionSignal(text, history, at);
      history = advanceImpressionHistory(text, at, history, signal);
      return signal;
    });
  }
  const fragments = ["昨天", "我回家路上", "买了豆子", "从新店买的", "有点酸", "再磨细点", "水温降一点", "试了两杯", "第二杯好喝"];
  assert(signals(fragments).every((signal) => signal === "normal"));
  assert(signals(Array(10).fill("[图片]")).every((signal) => signal === ""));
  assert.deepEqual(signals(Array(10).fill("听我说一下")).slice(8), ["spam", "normal"]);
  assert.equal(signals(Array(9).fill("听我说一下"), Date.parse("2026-12-01T03:00:00+08:00")).at(-1), "night");
  assert.equal(signals(["！！！", "@@@@", "……！", "♂♂♂", ...fragments.slice(0, 4), "！！！"]).at(-1), "spam");
});

test("low impression prompts distinguish close members from unfamiliar and public-mode speakers", () => {
  const hooks = new Map();
  const cfg = { ownerQQ: "300", ext: { "kirino-chat": {} } };
  const chatId = "group:101", uid = "201";
  const turn = { scope: `${chatId}:user:${uid}` };
  let familiarity = 49, tier = "L2", filming = false, used = 0, band = 1;
  registerImpression({ on: (name, fn) => hooks.set(name, fn), route() {}, config: () => cfg, isOwner: () => false }, {
    bond: { applyImpression() {}, impressionView: () => ({ band }), familiarityScore: () => familiarity,
      takeImpressionJab: () => ++used <= 2 },
    relationship: { resolveTier: () => tier, replyContext: () => turn }, replyMode: () => ({ filming }),
  });
  const prompt = () => hooks.get("prompt")([], { chat: { chatId, kind: "group" }, senderId: uid, queryText: "今天出门吃什么" })[0].text;
  const reply = () => hooks.get("reply")("切 自己挑", { chatId });
  assert.match(prompt(), /礼貌/);
  assert.equal(reply(), "嗯 知道了");
  assert.equal(used, 0);
  familiarity = 50;
  assert.match(prompt(), /可嫌弃一句/);
  assert.equal(reply(), "切 自己挑");
  assert.equal(reply(), "嗯 知道了");
  band = 2;
  assert.match(prompt(), /老熟人可以嫌弃一句/);
  filming = true;
  assert.match(prompt(), /礼貌/);
  filming = false;
  tier = "L0";
  assert.match(prompt(), /礼貌/);
  tier = "L2";
  band = 1;
  familiarity = 49;
  cfg.ext["kirino-chat"].impressionTuningEnabled = false;
  assert.match(prompt(), /可嫌弃一句/);
});

test("audit records actual writes, keeps one recovery entry and survives restart without private inputs", (t) => {
  const root = mkdtempSync(join(tmpdir(), "kirino-impression-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const file = join(root, "bonds.json");
  const chatId = "group:410", uid = "211", mid = "fixture-mid", body = "测试原句只作现场匹配";
  const cfg = { ownerQQ: "300", ext: { "kirino-chat": {} } };
  const scope = `${chatId}:user:${uid}`;
  function start() {
    let flush;
    const routes = new Map();
    const api = { config: () => cfg, isOwner: (id) => id === cfg.ownerQQ, dataDir: (...parts) => join(root, ...parts),
      settings: () => ({ pythonBin: join(root, "fixture-python") }), on() {}, route: (name, fn) => routes.set(name, fn),
      later: () => () => {}, onDispose: (fn) => { flush = fn; }, log: { warn() {} } };
    const bond = registerBond(api);
    registerImpression(api, { bond, now: () => T + DAY });
    return { bond, flush, status: routes.get("/impression/status") };
  }
  const f = start();
  assert.deepEqual(f.status().recentChanges, []);
  assert.equal(existsSync(file), false);
  f.bond.applyImpression(chatId, uid, "help", T, { messageId: mid, text: body, managed: true });
  assert.equal(f.bond.repairView(chatId, uid).signal, "help");
  assert.equal(f.bond.impressionView(chatId, uid, T + DAY).score, 57);
  assert.equal(f.status().recentChanges.length, 1);
  f.bond.applyImpression(chatId, uid, "normal", T + DAY, { messageId: mid, text: body });
  f.bond.applyImpression(chatId, uid, "apology", T + DAY);
  assert.equal(f.bond.takeImpressionJab(chatId, uid, T + DAY), true);
  f.flush();
  const { impressionAuditKey: key, impressionAudit: audit } = JSON.parse(readFileSync(file, "utf8"));
  assert.deepEqual(audit.map(({ reason, before, after }) => [reason, before, after]), [["help", 50, 60], ["recovery", 60, 57], ["normal", 57, 59]]);
  const expectedRef = createHmac("sha256", Buffer.from(key, "hex"))
    .update(JSON.stringify(["message", scope, mid])).digest("hex").slice(0, 24);
  assert.equal(audit[0].messageRef, expectedRef);
  assert.equal(audit[0].messageRef, audit[2].messageRef);
  assert.equal(audit[0].scopeRef, audit[2].scopeRef);
  assert.equal(audit[1].messageRef, null);
  assert.equal(audit[2].at, T + DAY);
  const saved = readFileSync(file, "utf8");
  for (const value of [key, body, scope, mid, chatId]) assert(!JSON.stringify(f.status()).includes(value));
  assert(!saved.includes(body) && !saved.includes(mid));
  const restarted = start();
  assert.deepEqual(restarted.status().recentChanges, [...audit].reverse());
  restarted.flush();
  assert.equal(readFileSync(file, "utf8"), saved);
  restarted.bond.applyImpression(chatId, uid, "normal", T + DAY, { messageId: mid, text: body });
  restarted.bond.applyImpression("group:420", uid, "help", T + DAY, { messageId: mid, text: body });
  const changes = restarted.status().recentChanges;
  assert.equal(changes[1].messageRef, audit[0].messageRef);
  assert.notEqual(changes[0].messageRef, changes[1].messageRef);
  restarted.bond.forget(scope);
  assert.deepEqual(restarted.status().recentChanges, [changes[0]]);

  const data = JSON.parse(saved);
  data.records[scope].impression = 37;
  data.records[scope].impressionState = { ...init(37, 2), smallLoss: 6 };
  writeFileSync(file, JSON.stringify(data));
  const toggled = start();
  assert.equal(toggled.bond.impressionView(chatId, uid, T + DAY).score, 37);
  cfg.ext["kirino-chat"].impressionTuningEnabled = false;
  assert.equal(toggled.bond.impressionView(chatId, uid, T + DAY).score, 46);
  assert.equal(toggled.bond.takeImpressionJab(chatId, uid, T + DAY), true);
  assert.equal(toggled.bond.applyImpression(chatId, uid, "normal", T + DAY).score, 48);
  assert.equal(toggled.status().recentChanges[1].reason, "recovery");
  for (let i = 0; i < 110; i++) toggled.bond.applyImpression(chatId, String(100 + i), "normal", T + DAY);
  toggled.flush();
  assert.equal(JSON.parse(readFileSync(file, "utf8")).impressionAudit.length, 100);
  assert.equal(toggled.status().recentChanges.length, 30);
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
