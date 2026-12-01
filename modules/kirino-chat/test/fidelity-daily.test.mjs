import assert from "node:assert/strict";
import { patchCanonDelivery } from "../../../scripts/patch-aurabot-canon-delivery.mjs";
import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import test from "node:test";
import { registerDeAi } from "../deai.mjs";
import { buildGroupMetrics, impressionDrift, observeCleaning } from "../fidelity-metrics.mjs";
import { buildFidelityReview, registerFidelityReview } from "../fidelity-review.mjs";
import { patchFidelityAudit } from "../../../scripts/patch-aurabot-fidelity-audit.mjs";
import { patchOutboundFile } from "../../../scripts/patch-aurabot-outbound-mode.mjs";

const M = 60_000;
const T = Date.parse("2026-12-01T09:00:00+08:00");
const A = "group:101", B = "group:102";
const human = (t, chatId, text = "夹具消息") => ({ t, chatId, text, uid: "201", who: "fixture" });
const bot = (t, chatId, text, audit = {}) => ({ t, chatId, text, who: "bot",
  replyAudit: { firstAt: t, reactive: true, complete: true, ...audit } });

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "kirino-fidelity-daily-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

test("instant long uses the actual mode, first acknowledgement and sent characters; guide is excluded", () => {
  const pair = (i, query, mode, sentChars, delay, extra) => {
    const time = T + i * M;
    return [human(time, A, query), bot(time + 20_000, A, "夹具短句", {
      firstAt: time + delay, receivedAt: time, mode, textChars: sentChars, ...extra,
    })];
  };
  const rows = [
    ...pair(0, "今天干嘛", "daily", 50, 1500),
    ...pair(1, "需要向朋友道歉", "serious", 41, 2000),
    ...pair(2, "你好吗", "guide", 100, 500),
    ...pair(3, "今天开心吗", "daily", 40, 1000),
    ...pair(4, "解释一下", "serious", 70, 2100),
    ...pair(5, "今天聊什么", "daily", 60, 600, { firstAt: null }),
    ...pair(6, "今天聊什么", "daily", 60, 600, { reactive: false }),
    human(T + 7 * M, B, "给我攻略"), { t: T + 7 * M + 100, chatId: B, who: "bot", text: "旧流水内容" },
  ];
  const report = buildFidelityReview(rows, T + 8 * M);
  assert.deepEqual(report.instantLong, { numerator: 2, denominator: 4, rate: 0.5 });
  for (const mode of ["daily", "serious"]) {
    assert.deepEqual(report.instantLongByMode[mode], { numerator: 1, denominator: 2, rate: 0.5 });
  }
  assert.equal("guide" in report.instantLongByMode, false);
});

test("group activity excludes incomplete windows, and repeats stay within each group", () => {
  const rows = [
    human(T + M, A), human(T + 2 * M, A), bot(T + 5 * M, A, "真会接梗！真会接梗。"),
    human(T + 6 * M, A), bot(T + 7 * M, A, "真会接梗！"),
    human(T + 13 * M, A), bot(T + 16 * M, A, "真会接梗！", { complete: false }),
    human(T + 17 * M, A), human(T + 19 * M, A), human(T + 20 * M, A),
    bot(T + 24 * M, A, "未确认", { firstAt: null }),
    bot(T + 25 * M, A, "剩余窗口不完整"),
    bot(T + 5 * M, B, "真会接梗！"),
    human(T + 6 * M, B), { ...human(T + 7 * M, B), forgottenAt: T + 8 * M },
    { t: T + 8 * M, chatId: B, who: "bot", text: "旧回复" },
  ];
  const result = buildGroupMetrics(rows, T + 28 * M, (_group, text) => text.includes("接梗") ? ["样本梗"] : []);
  assert.deepEqual(result.groupActivity, { windowMinutes: 5, samples: 3, before: 3, after: 5, difference: 2, relativeChange: 0.6667 });
  assert.deepEqual(result.repetition.sentences, { mentions: 4, repeats: 1, repeatedTerms: 1, rate: 0.25 });
  assert.deepEqual(result.repetition.memes, { mentions: 3, repeats: 1, repeatedTerms: 1, rate: 0.333, source: "group-slang" });
  assert.equal(buildGroupMetrics(rows, T + 28 * M, () => { throw Error("fixture"); }).repetition.memes, null);
  assert.doesNotMatch(JSON.stringify(result), /样本梗|夹具消息|group:101/u);
});

test("cleaning audit detects potential loss separately from formatting changes", async () => {
  assert.deepEqual(observeCleaning("**好呀**。", "好呀"), { changed: true, possibleDamage: false });
  assert.deepEqual(observeCleaning("好呀", "好呀"), { changed: false, possibleDamage: false });
  for (const [before, after] of [
    ["只能用 -1.5", "只能用 1.5"], ["不能发这个", "发这个"], ["参考 https://example.test/a", "参考这条"],
    ["一二三四五六七八九十甲乙丙丁戊己", "一二三"], ["拿走这条内容", "这句我先不说了"],
  ]) assert.equal(observeCleaning(before, after).possibleDamage, true);
  assert.equal(observeCleaning("1. 写 `value`", "写 value").possibleDamage, false);

  const hooks = new Map();
  const seen = [];
  const config = {};
  registerDeAi({ config: () => config, log: { info() {} }, on: (name, fn) => hooks.set(name, fn), rule() {}, route() {} },
    { clock: () => T, wait: () => {}, noteCleaning: (...args) => seen.push(args) });
  const reply = hooks.get("reply");
  await reply("**好呀**。", { chatId: A, userText: "今天不错", fidelityObserve: false });
  await reply("**好呀**。", { chatId: A, userText: "今天不错", fidelityObserve: true });
  await reply("**保留 Markdown**。", { chatId: A, userText: "这份攻略", fidelityObserve: true });
  assert.deepEqual(seen, [
    ["daily", { changed: true, possibleDamage: false }, T],
    ["guide", { changed: false, possibleDamage: false }, T],
  ]);
});

test("drift needs a meaningful sample and increase", () => {
  const baseline = { total: 20, severe: 2 };
  assert.equal(impressionDrift({ total: 20, severe: 7 }, baseline).alert, true);
  assert.equal(impressionDrift({ total: 200, severe: 20 }, baseline).alert, false);
  assert.equal(impressionDrift({ total: 19, severe: 10 }, baseline).compared, false);
  assert.equal(impressionDrift({ total: 20, severe: 6 }, baseline, {
    ext: { "kirino-chat": { fidelityImpressionDrift: { minMembers: 10, minIncrease: 2, minRateDelta: 0.1 } } },
  }).alert, true);
});

test("daily report rolls over by Beijing date, persists cleanliness and deduplicates drift alerts across restarts", (t) => {
  const root = fixture(t);
  const dataDir = (...parts) => join(root, "modules-data", "kirino-chat", ...parts);
  const cfg = {};
  let at = Date.parse("2026-12-01T23:59:00+08:00");
  let bands = { annoyed: 1, avoid: 1, normal: 20 };
  let refresh, route, service;
  const warnings = [];
  const start = () => {
    service = registerFidelityReview({
      dataDir, config: () => cfg, later() {}, every: (_ms, fn) => { refresh = fn; },
      route: (_path, fn) => { route = fn; }, log: { warn: (text) => warnings.push(text) },
    }, { now: () => at, getImpression: () => bands });
  };
  start();
  refresh();
  assert.equal(route().report.reportDay, "2026-12-01");
  const first = route().report.generatedAt;
  service.noteCleaning("daily", { changed: true, possibleDamage: true });
  service.noteCleaning("daily", { changed: false, possibleDamage: false });
  at += 10_000;
  refresh();
  assert.equal(route().report.generatedAt, first);
  assert.equal(route().report.outboundCleaning.cleaningRate, 0.5);
  assert.equal(route().report.outboundCleaning.possibleDamageRate, 1);
  at += M;
  bands = { annoyed: 7, normal: 15 };
  refresh();
  assert.equal(route().report.reportDay, "2026-12-02");
  assert.equal(route().report.impressionDrift.alert, true);
  assert.equal(warnings.length, 1);
  start();
  refresh();
  assert.equal(warnings.length, 1);
  assert.equal(route().report.outboundCleaning.byMode.daily.rounds, 2);
  assert.equal(route().report.outboundCleaning.byMode.guide.possibleDamageRate, null);
  const stored = readFileSync(dataDir("fidelity-metrics.json"), "utf8");
  assert.doesNotMatch(stored, /夹具|group:/u);
  cfg.ext = { "kirino-chat": { fidelityDailyEnabled: false } };
  refresh();
  assert.equal(route().report.cadence, undefined);
  assert.equal(route().report.instantLongByMode, undefined);
});

test("host audit records confirmed timestamps and modes, and remains reversible with earlier output hooks", async (t) => {
  const host = process.env.AURABOT_PLUGIN_DIR;
  if (!host) return t.skip("缺少宿主路径");
  const root = fixture(t);
  cpSync(join(host, "src"), join(root, "src"), { recursive: true });
  cpSync(join(host, "package.json"), join(root, "package.json"));
  const hubPath = "src/chat/hub.js", replyPath = "src/chat/reply.js";
  const source = (name) => readFileSync(join(root, name), "utf8");
  const prelude = patchOutboundFile(hubPath, source(hubPath));
  writeFileSync(join(root, hubPath), prelude);
  writeFileSync(join(root, replyPath), patchOutboundFile(replyPath, source(replyPath)));
  const cli = fileURLToPath(new URL("../../../scripts/patch-aurabot-fidelity-audit.mjs", import.meta.url));
  const run = (...args) => execFileSync(process.execPath, [cli, ...args, root]);
  run();
  const patched = source(hubPath);
  run();
  assert.equal(source(hubPath), patched);
  run("--revert");
  run("--revert");
  assert.equal(source(hubPath), prelude);
  assert.throws(() => patchFidelityAudit("未知宿主"), /未识别/u);
  run();
  const confirmedPatch = patchCanonDelivery(source(hubPath));
  assert.equal(patchCanonDelivery(confirmedPatch), confirmedPatch);
  assert.equal(patchCanonDelivery(confirmedPatch, { revert: true }), patched);
  writeFileSync(join(root, hubPath), confirmedPatch);

  const { createHub } = await import(pathToFileURL(join(root, hubPath)).href);
  const { normalize } = await import(pathToFileURL(join(root, "src/core/config.js")).href);
  const cfg = normalize({ enabled: true, dryRun: false, voice: { enabled: false }, stickers: { enabled: false } });
  cfg.ext = { "kirino-chat": { canonQuoteLimitsEnabled: true } };
  const previous = process.env.AURABOT_DATA_DIR;
  process.env.AURABOT_DATA_DIR = join(root, "data");
  t.after(() => {
    if (previous === undefined) delete process.env.AURABOT_DATA_DIR;
    else process.env.AURABOT_DATA_DIR = previous;
  });
  let confirmed = true;
  const seen = [];
  const received = [];
  const hub = createHub({
    dsh: {}, getConfig: () => cfg, log: { info() {}, debug() {}, warn() {} },
    onebot: { async call() { return confirmed ? { message_id: "71" } : {}; } },
    onActivity: (event) => { if (event.kind === "canon/confirmed") received.push(event.confirmedText); },
    hooks: { reply: (text, info) => { seen.push(info.fidelityObserve); info.outboundMode = "serious"; return text; } },
  });
  t.after(() => hub.dispose());
  const at = Date.now();
  const opts = { own: true, userText: "严肃请求", groupTurn: { receivedAt: at - 10 } };
  await hub.deliver(A, "你好呀", opts);
  confirmed = false;
  await hub.deliver(A, "未确认", opts);
  cfg.dryRun = true;
  await hub.deliver(A, "试运行", opts);
  const rows = hub.chatLogOf(hub.chatLogDays().at(-1));
  assert.equal(rows[0].replyAudit.mode, "serious");
  assert.equal(rows[0].replyAudit.complete, true);
  assert.equal(rows[0].replyAudit.receivedAt, at - 10);
  assert.equal(rows[0].replyAudit.textChars, 3);
  assert(rows[0].replyAudit.firstAt >= at);
  assert.equal(rows[1].replyAudit.firstAt, null);
  assert.equal(rows[2].replyAudit.firstAt, null);
  assert.deepEqual(seen, [true, true, false]);
  assert.deepEqual(received, ["你好呀"]);
});
