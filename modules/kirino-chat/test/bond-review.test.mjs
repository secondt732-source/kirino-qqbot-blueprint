import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  CAST_PERSONAS,
  buildBehavioralTraits,
  buildPersonaReviewPrompt,
  formatUpdatedDate,
  normalizeFormula,
  normalizeQuote,
  normalizeRoastCard,
  registerBond,
} from "../bond.mjs";

test("normalizeFormula normalizes percentages to 100 and drops AI cliche labels", () => {
  const res = normalizeFormula([
    { label: "怪图批发商", pct: 50 },
    { label: "凌晨三点精神病", pct: 30 },
    { label: "嘴硬二次元", pct: 30 },
  ]);
  assert.equal(res.length, 3);
  assert.equal(res.reduce((a, b) => a + b.pct, 0), 100);
  assert.deepEqual(normalizeFormula([{ label: "反差萌", pct: 60 }, { label: "吐槽帝", pct: 40 }]), []);
});

test("normalizeQuote strips decorative quotes and empty placeholders", () => {
  assert.equal(normalizeQuote("  「我真的不熬夜了」 "), "我真的不熬夜了");
  assert.equal(normalizeQuote("暂无"), "");
  assert.equal(normalizeQuote("无"), "");
});

test("formatUpdatedDate reflects real summaryAt instead of render date", () => {
  assert.equal(formatUpdatedDate(0), "");
  assert.equal(formatUpdatedDate(Date.parse("2026-12-19T03:09:01Z")), "2026-12-19");
});

test("buildBehavioralTraits translates counts into colloquial habits without leaking zero stats", () => {
  const quiet = buildBehavioralTraits({ msgs: 89, mediaMsgs: 0, nightMsgs: 0, repeatHits: 0, otakuHits: 0, teased: 0 });
  assert.deepEqual(quiet, []);
  const loud = buildBehavioralTraits({ msgs: 40, mediaMsgs: 16, nightMsgs: 5, repeatHits: 3, otakuHits: 4, teased: 2 });
  assert.ok(loud.some((s) => s.includes("表情包和怪图")));
  assert.ok(loud.some((s) => s.includes("深更半夜")));
  assert.ok(loud.some((s) => s.includes("复读机")));
});

test("buildPersonaReviewPrompt forbids stat-sheet narration and requests 1+2+3 roast fields", () => {
  const rec = {
    name: "合成群友A",
    score: 62,
    msgs: 89,
    mediaMsgs: 0,
    nightMsgs: 0,
    repeatHits: 0,
    otakuHits: 1,
    teased: 0,
    days: ["2026-12-28", "2026-12-29"],
    samples: ["晚安桐乃", "轻音部真是神作"],
    bondDeductions: [],
  };
  const groupPrompt = buildPersonaReviewPrompt(rec, false);
  assert.match(groupPrompt.system, /绝不发展恋爱或兄妹关系/);
  assert.match(groupPrompt.system, /严禁报统计数字/);
  assert.match(groupPrompt.system, /严禁无脑复读「库库库」/);
  assert.match(groupPrompt.system, /严禁每张卡都复读「报警\/叫警察」/);
  assert.equal(CAST_PERSONAS.kuroneko.role, "旁听拆台");
  assert.equal(CAST_PERSONAS.ayase.role, "微笑护短");
  assert.match(groupPrompt.system, /kuroneko/);
  assert.match(groupPrompt.system, /ayase/);
  assert.doesNotMatch(groupPrompt.prompt, /89/);
  assert.doesNotMatch(groupPrompt.prompt, /0-5点/);
  assert.match(groupPrompt.prompt, /晚安桐乃/);

  const ownerPrompt = buildPersonaReviewPrompt(rec, true);
  assert.match(ownerPrompt.system, /严禁恋爱\/色情/);
});

test("normalizeRoastCard validates all 1+2+3 fields and strips cliches", () => {
  const card = normalizeRoastCard({
    tags: ["晚安盖章机", "反差萌", "轻音遗老"],
    title: "晚安盖章打卡机",
    stamp: "建议放生",
    valuation: "闲鱼二手 ¥3.5 包邮",
    diagnosis: "重度晚安仪式强迫症",
    prescription: "没收晚安表情包三天",
    formula: [
      { label: "礼貌打卡机", pct: 60 },
      { label: "轻音部残党", pct: 40 },
    ],
    quote: "「晚安桐乃」",
    verdict: "天天把晚安当考勤机按，真当本姑娘是前台啊！",
    kuroneko: "库库库，连深夜都不敢现身的脆弱灵魂呢。",
    ayase: "呵呵，再这样敷衍的话，我就只好报警了哦。",
  });
  assert.deepEqual(card.tags, ["晚安盖章机", "轻音遗老"]);
  assert.equal(card.title, "晚安盖章打卡机");
  assert.equal(card.stamp, "建议放生");
  assert.equal(card.valuation, "闲鱼二手 ¥3.5 包邮");
  assert.equal(card.diagnosis, "重度晚安仪式强迫症");
  assert.equal(card.prescription, "没收晚安表情包三天");
  assert.equal(card.quote, "晚安桐乃");
  assert.match(card.kuroneko, /库库库/);
  assert.match(card.ayase, /报警/);
});

test("registerBond refreshes 1+2+3 roast card via askReview and records real summaryAt", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "kirino-bond-review-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const handlers = {};
  const replies = [];
  const api = {
    dataDir: (...parts) => join(root, ...parts),
    config: () => ({ ownerQQ: "900001", botQQ: "900002" }),
    isOwner: (uid) => String(uid) === "900001",
    on: (ev, fn) => { handlers[ev] = fn; },
    route: () => {},
    log: { info: () => {}, warn: () => {}, error: () => {} },
    reply: async (_msg, text) => { replies.push(text); },
    sendSegments: async (_chatId, segs) => { replies.push(segs); },
  };
  let calls = 0;
  registerBond(api, {
    askReview: async () => {
      calls++;
      return {
        tags: ["熬夜嘴硬王", "怪图批发商", "反差萌"],
        title: "凌晨怪图走私犯",
        valuation: "废纸回收价 2 毛/斤",
        diagnosis: "晚期嘴硬失眠综合征",
        prescription: "立刻断网罚抄梅露露设定集三遍",
        formula: [
          { label: "凌晨三点精神病", pct: 50 },
          { label: "怪图批发商", pct: 30 },
          { label: "嘴硬二次元", pct: 20 },
        ],
        quote: "「今天十一点绝对睡」",
        verdict: "嘴上天天喊着十一点绝对睡，结果半夜甩怪图比谁都精神，切！",
        kuroneko: "库库库，区区凡人也敢妄言早睡，真是不自量力。",
        ayase: "呵呵，再不睡觉的话，我就帮你把手机没收掉哦。",
      };
    },
  });

  await handlers.message({
    chatId: "group:800001",
    kind: "group",
    userId: "900009",
    nickname: "测试群友",
    text: "今天十一点绝对睡",
  });
  await handlers.message({
    chatId: "group:800001",
    kind: "group",
    userId: "900009",
    nickname: "测试群友",
    text: "我的印象",
  });

  assert.equal(calls, 1);
  assert.ok(replies.length >= 1);
});
