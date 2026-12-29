import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  buildPersonaReviewPrompt,
  formatUpdatedDate,
  normalizeFormula,
  normalizeQuote,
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

test("buildPersonaReviewPrompt includes behavioral signals and strict boundaries", () => {
  const rec = {
    name: "合成群友A",
    score: 62,
    msgs: 40,
    mediaMsgs: 16,
    nightMsgs: 9,
    repeatHits: 4,
    otakuHits: 7,
    teased: 3,
    days: ["2026-12-28", "2026-12-29"],
    samples: ["今天一定早睡", "凌晨三点再看一集"],
    bondDeductions: [{ reason: "踩脸圆雷点", snippet: "脸圆" }],
  };
  const groupPrompt = buildPersonaReviewPrompt(rec, false);
  assert.match(groupPrompt.system, /绝不发展恋爱或兄妹关系/);
  assert.match(groupPrompt.system, /formula/);
  assert.match(groupPrompt.prompt, /发图\/表情包\/转发 16 次（约 40%）/);
  assert.match(groupPrompt.prompt, /凌晨0-5点出没 9 次/);
  assert.match(groupPrompt.prompt, /连续复读 4 次/);
  assert.match(groupPrompt.prompt, /凌晨三点再看一集/);

  const ownerPrompt = buildPersonaReviewPrompt(rec, true);
  assert.match(ownerPrompt.system, /严禁恋爱\/色情/);
  assert.match(ownerPrompt.prompt, /好感度：62\/100/);
});

test("registerBond refreshes formula/quote/verdict via askReview and records real summaryAt", async (t) => {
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
        formula: [
          { label: "凌晨三点精神病", pct: 50 },
          { label: "怪图批发商", pct: 30 },
          { label: "嘴硬二次元", pct: 20 },
        ],
        quote: "「今天十一点绝对睡」",
        verdict: "嘴上天天喊着十一点绝对睡 结果凌晨三点发怪图比谁都精神 切 下次顶着黑眼圈可别找我哭",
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
