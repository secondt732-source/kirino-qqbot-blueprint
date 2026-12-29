// 桐乃隐性好感与群友印象卡系统 (0 个额外 LLM 工具！Typst 0.15 杂志风手写卡片)
// - 为每位群友按群维护隐性熟络度 (0–100)、每日涨跌上限防刷分、AI 印象标签与桐乃私密毒舌评价
// - 严格守护哥哥 (ownerQQ <YOUR_OWNER_QQ>) 唯一的 L3 专属兄长档位，绝不越界！

import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, statSync, unlinkSync, writeFileSync, renameSync } from "node:fs";
import { tmpdir } from "node:os";
import { probePython } from "./runtime.mjs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { promisify } from "node:util";
import { askDeepSeekJson, askLiteJson } from "./sf-lite.mjs";
import { memberScope } from "./memory-scope.mjs";
import {
  IMPRESSION_NEUTRAL_SCORE,
  IMPRESSION_NEWCOMER_SCORE,
  IMPRESSION_OWNER_FLOOR,
  applyImpression,
  impressionTuningEnabled,
  recoverImpression,
} from "./impression.mjs";
import { impressionDeltaSettings } from "./runtime.mjs";
import { isHarassment } from "./cold-war.mjs";

const execFileAsync = promisify(execFile);

const OTAKU_RE = /梅露露|俺妹|桐乃|黑猫|绫濑|沙织|galgame|gal|二游|棕色尘埃|bd2|新番|番剧|动画|动漫|手办|谷子|周边|声优|秋叶原|轻小说/i;
const PRAISE_RE = /可爱|厉害|聪明|谢谢|谢啦|辛苦|好看|天使|真棒|帮大忙|最喜欢桐乃|权威/;
const PROVOKE_RE = /笨蛋|变态|滚|sb\b|吃屁|脸圆|圆脸|胖了|儿童动画|垃圾番/i;
const GRUDGE_RULES = [
  { re: /笔名.*(?:巴|爸)|喊我.*(?:巴|爸|主|公|爹|爷)|叫我.*(?:巴|爸|主|公|爹|义父)|我是你.*(?:爹|爸|义父)/i, note: "试图拿谐音笔名占我便宜" },
  { re: /脸圆|圆脸|胖了|婴儿肥|儿童动画|梅露露.*(?:幼稚|垃圾)/i, note: "嘴欠吐槽我脸圆或黑梅露露" },
  { re: /人机|像ai|机器人|人工智障/i, note: "嘴欠说我像人机" },
  { re: /一发入魂|双黄|十连出货|欧皇|晒欧/i, note: "在我面前嚣张晒抽卡欧气" },
];
const FAVOR_RULES = [
  { re: /梅露露.*(?:神|好看|最棒|可爱|超燃)|妹空.*(?:好看|神作)|桐乃.*(?:努力|厉害|超可爱|好看)/i, note: "很有眼光地夸过梅露露或我的努力" },
  { re: /早点睡|注意休息|别太累|辛苦了|给你带|买梅露露/i, note: "嘴笨但还挺会关心人" },
];
const GRUDGE_TTL_MS = 7 * 86400_000;
const FAVOR_TTL_MS = 14 * 86400_000;
const IMPRESSION_AUDIT_LIMIT = 100;

const MANUAL_REFRESH_COOLDOWN_MS = 60_000;
const CLICHE_WORD_RE = /反差萌|小能手|吐槽帝|佛系|潜水党|隐形人|冷场王|精算师|气氛组|社牛|社恐/;

export const CAST_PERSONAS = {
  kirino: {
    name: "高坂桐乃",
    role: "主笔",
    traits: "14岁潮流杂志模特兼隐性宅，现代辣妹傲娇、语速快、护短又嘴硬；专攻紧扣真实发言的短平快贴脸暴击与别扭收尾。",
    ownerRule: "对象是唯一哥哥：嘴毒嫌弃但本质护短，严禁恋爱/色情。",
    memberRule: "对象是QQ群友：现代辣妹损友吐槽感，绝不发展恋爱或兄妹关系。",
  },
  kuroneko: {
    name: "黑猫（五更琉璃）",
    role: "旁听拆台",
    traits: "表面冷静优雅、略带哥特/命运/咒术文艺腔，实则毒舌敏锐、好胜心强；擅长用华丽而刻薄的措辞一针见血拆穿对方本质，偶尔还会顺带损一句桐乃。",
    avoid: "严禁无脑复读「库库库」「区区凡人」「吾之使魔」等脸谱套话，必须结合对方真实发言里的具体梗下优雅毒舌的命运判词。",
  },
  ayase: {
    name: "新垣绫濑",
    role: "微笑护短",
    traits: "表里极度反差的礼貌优等生（全程用敬语「您/请/呢」），极度护着桐乃；察觉可疑或敷衍气息时，会保持温和微笑说出让人背后发凉的礼貌质问与威慑。",
    avoid: "严禁每张卡都复读「报警/叫警察」套话；用礼貌敬语+温和压迫感+护桐乃立场输出原著味，严禁血腥暴力或色情。",
  },
};

function bjDateStr(ts = Date.now()) {
  return new Date(Number(ts) + 8 * 3600_000).toISOString().slice(0, 10);
}

function bjHour(ts = Date.now()) {
  return new Date(Number(ts) + 8 * 3600_000).getUTCHours();
}

export function formatUpdatedDate(summaryAt) {
  const ts = Number(summaryAt || 0);
  return ts > 0 ? bjDateStr(ts) : "";
}

export function normalizeQuote(raw) {
  const s = String(raw || "")
    .replace(/^[\s「」『』“”"'‘’]+|[\s「」『』“”"'‘’]+$/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!s || s === "无" || s === "暂无" || s === "空") return "";
  return s.slice(0, 32);
}

export function normalizeFormula(raw) {
  if (!Array.isArray(raw)) return [];
  const items = [];
  for (const x of raw) {
    if (!x || typeof x !== "object") continue;
    const label = String(x.label || x.name || "")
      .replace(/[#\s]+/g, "")
      .slice(0, 10);
    const pct = Math.round(Number(x.pct ?? x.percent ?? 0));
    if (!label || !Number.isFinite(pct) || pct <= 0 || CLICHE_WORD_RE.test(label)) continue;
    items.push({ label, pct });
    if (items.length >= 3) break;
  }
  if (items.length < 2) return [];
  const sum = items.reduce((acc, x) => acc + x.pct, 0);
  if (sum <= 0) return [];
  const scaled = items.map((x) => Math.max(5, Math.round((x.pct * 100) / sum)));
  const diff = 100 - scaled.reduce((a, b) => a + b, 0);
  scaled[0] = Math.max(5, scaled[0] + diff);
  return items.map((x, i) => ({ label: x.label, pct: scaled[i] }));
}

export function buildBehavioralTraits(rec) {
  const msgs = Math.max(0, Number(rec.msgs || 0));
  const mediaMsgs = Math.max(0, Number(rec.mediaMsgs || 0));
  const mediaPct = msgs > 0 ? Math.round((mediaMsgs * 100) / msgs) : 0;
  const nightMsgs = Math.max(0, Number(rec.nightMsgs || 0));
  const repeatHits = Math.max(0, Number(rec.repeatHits || 0));
  const traits = [];
  if (mediaMsgs >= 5 && mediaPct >= 35) traits.push("极度依赖表情包和怪图糊弄聊天");
  else if (mediaMsgs >= 10) traits.push("经常在群里甩图斗图");
  if (nightMsgs >= 3) traits.push("经常深更半夜不睡觉在群里鬼混");
  if (repeatHits >= 2) traits.push("爱当人类复读机");
  if (Number(rec.otakuHits || 0) >= 3) traits.push("聊起二次元/动画就会来劲");
  if (Number(rec.teased || 0) >= 2) traits.push("平时嘴欠爱跟桐乃拌嘴");
  return traits;
}

export function normalizeRoastCard(j) {
  if (!j || typeof j !== "object") return null;
  const cleanText = (v, max) => String(v || "").replace(/\s+/g, " ").trim().slice(0, max);
  const stripCliche = (s) => (s && !CLICHE_WORD_RE.test(s) ? s : "");
  const out = {};
  if (Array.isArray(j.tags) && j.tags.length) {
    const cleanTags = j.tags.map((t) => stripCliche(cleanText(t, 10))).filter(Boolean).slice(0, 3);
    if (cleanTags.length) out.tags = cleanTags;
  }
  const formula = normalizeFormula(j.formula);
  if (formula.length) out.formula = formula;
  if ("quote" in j) out.quote = normalizeQuote(j.quote);
  const title = stripCliche(cleanText(j.title, 14));
  if (title) out.title = title;
  const stamp = stripCliche(cleanText(j.stamp, 6));
  if (stamp) out.stamp = stamp;
  const valuation = cleanText(j.valuation, 20);
  if (valuation) out.valuation = valuation;
  const diagnosis = cleanText(j.diagnosis, 18);
  if (diagnosis) out.diagnosis = diagnosis;
  const prescription = cleanText(j.prescription, 38);
  if (prescription) out.prescription = prescription;
  const kuroneko = cleanText(j.kuroneko, 42);
  if (kuroneko) out.kuroneko = kuroneko;
  const ayase = cleanText(j.ayase, 42);
  if (ayase) out.ayase = ayase;
  const verdict = cleanText(j.verdict, 86);
  if (verdict) out.verdict = verdict;
  return out;
}

export function buildPersonaReviewPrompt(rec, isOwner) {
  const blackHistory = (rec.bondDeductions || [])
    .slice(-3)
    .map((x) => (x.snippet ? `${x.reason}(「${x.snippet}」)` : x.reason))
    .join("、");
  const traits = buildBehavioralTraits(rec);
  const samples = (rec.samples || []).filter(Boolean);
  const roleRule = isOwner ? CAST_PERSONAS.kirino.ownerRule : CAST_PERSONAS.kirino.memberRule;
  const system = [
    "你是《我的妹妹哪有这么可爱》「KIRINO WEEKLY · 里世界八卦特刊」编辑部，由高坂桐乃主笔，黑猫（五更琉璃）与新垣绫濑各自在秘密笔记本里接龙补刀。",
    "【三人正式人设（必须严格区分口吻，绝不串味）】",
    `- ${CAST_PERSONAS.kirino.name}（${CAST_PERSONAS.kirino.role}）：${CAST_PERSONAS.kirino.traits} ${roleRule}`,
    `- ${CAST_PERSONAS.kuroneko.name}（${CAST_PERSONAS.kuroneko.role}）：${CAST_PERSONAS.kuroneko.traits} ${CAST_PERSONAS.kuroneko.avoid}`,
    `- ${CAST_PERSONAS.ayase.name}（${CAST_PERSONAS.ayase.role}）：${CAST_PERSONAS.ayase.traits} ${CAST_PERSONAS.ayase.avoid}`,
    "【绝对禁令（违者作废）】",
    "1) 严禁报统计数字！绝不准写「XX条消息」「零拌嘴」「零复读」「凌晨0-5点」「活跃X天」「发了X次图」这种体检报告式废话！",
    "2) 严禁 AI 评委腔、说教腔和烂大街词（「反差萌」「小能手」「吐槽帝」「佛系」「潜水党」「隐形人」「冷场王」「精算师」「气氛组」）。",
    "3) 严禁编造对方没说过的原话；quote 必须从真实发言里原样挑一句最抽象/最有反差的话，没有合适的就留空字符串。",
    "【整活字段要求（抽象、荒诞、一本正经胡说八道，让人看了想截图发群里互晒）】",
    "- title（头版神人称号）：6到10字极度抽象的群内物种/神人称号（例：「晚安盖章打卡机」「轻音部在逃通缉犯」）。",
    "- stamp（动态贴纸印章）：2到4字荒诞定性章（例：「建议放生」「已确诊」「重度嘴硬」「救不了了」）。",
    "- valuation（离谱估值）：8到16字荒诞身价或稀有度（例：「闲鱼 ¥3.5 包邮」「废纸回收 2 毛/斤」「建议当场放生」）。",
    "- diagnosis（精神诊断病名）：6到14字一本正经的离谱病名（例：「重度晚安仪式强迫症」「白天装死夜间诈尸症」）。",
    "- prescription（桐乃处方）：14到32字荒诞辣妹药方（例：「没收表情包三天，罚抄梅露露设定集十遍」）。",
    "- formula（成分配方）：3项抽象成分，百分比总和刚好 100。",
    "- verdict（桐乃主评）：短平快 2–3 句（30到62字），死盯对方的真实发言梗或奇葩习惯直接贴脸开大，别写小作文！",
    "- kuroneko（黑猫补刀）：16到38字，符合五更琉璃优雅毒舌/哥特文艺拆台口吻，严禁无脑库库库。",
    "- ayase（绫濑补刀）：16到38字，符合新垣绫濑全程敬语+微笑压迫+护桐乃口吻，严禁无脑喊报警。",
    "输出严格 JSON：{\"tags\":[\"4到6字外号1\",\"外号2\",\"外号3\"],\"title\":\"神人称号\",\"stamp\":\"2到4字定性章\",\"valuation\":\"离谱估值\",\"diagnosis\":\"确诊病名\",\"prescription\":\"桐乃处方\",\"formula\":[{\"label\":\"抽象成分1\",\"pct\":45},{\"label\":\"抽象成分2\",\"pct\":35},{\"label\":\"抽象成分3\",\"pct\":20}],\"quote\":\"原样摘录真实发言(28字内，无则留空)\",\"verdict\":\"30到62字桐乃短平快狠活锐评\",\"kuroneko\":\"黑猫优雅毒舌补刀\",\"ayase\":\"绫濑礼貌微笑施压补刀\"}",
  ].join("\n");
  const prompt = [
    `昵称：${rec.name}`,
    `关系档位：${tierInfo(rec.score, isOwner).label}`,
    traits.length ? `观察到的显眼毛病：${traits.join("；")}` : "观察到的显眼毛病：暂时藏得挺深，请直接死盯下面的真实发言开大",
    blackHistory ? `近期作死黑历史：${blackHistory}` : "",
    `近期真实发言（请从中抓具体梗和反差，绝不编造）：${samples.join(" / ") || "发言很少，像刚路过的神秘NPC"}`,
  ].filter(Boolean).join("\n");
  return { system, prompt };
}

function tierInfo(score, isOwner) {
  if (isOwner) return { label: "L3 · 唯一哥哥", accent: "#e85d3f" };
  if (score >= 75) return { label: "核心死党", accent: "#f76707" };
  if (score >= 50) return { label: "里世界熟人", accent: "#e64980" };
  if (score >= 25) return { label: "偶尔拌嘴", accent: "#339af0" };
  return { label: "表世界路人", accent: "#7950f2" };
}

async function fetchAvatar(qq, avatarCache) {
  const clean = String(qq || "").replace(/\D/g, "");
  if (!clean) return "";
  const f = join(avatarCache, `${clean}.jpg`);
  if (existsSync(f)) {
    try {
      if (Date.now() - statSync(f).mtimeMs < 30 * 60_000 && statSync(f).size > 500) return f;
    } catch {}
  }
  try {
    const r = await fetch(`https://q1.qlogo.cn/g?b=qq&nk=${clean}&s=640`, { signal: AbortSignal.timeout(5000) });
    if (!r.ok) return "";
    writeFileSync(f, Buffer.from(await r.arrayBuffer()));
    return f;
  } catch {
    return "";
  }
}

const IMPRESSION_BAND_LABELS = ["回避", "厌烦", "偏冷", "正常", "好感"];
const REASON_LABELS = {
  help: "实质帮忙",
  praise: "夸奖",
  apology: "道歉",
  normal: "日常互动",
  recovery: "每日回归",
  spam: "刷屏",
  night: "深夜打扰",
  repeat: "重复提问",
  doublesDown: "顶撞",
  hurry: "催回复",
};

function fmtSigned(n) {
  const num = Math.round(Number(n) || 0);
  return num > 0 ? `+${num}` : String(num);
}

export function metricLabelFor(isOwner = false) {
  return isOwner ? "好感度" : "友谊力";
}

export function formatBondSummary({ score, dailyDelta = 0, isOwner = false, recentChanges = [] }) {
  const label = metricLabelFor(isOwner);
  const todayStr = dailyDelta ? `（今日 ${fmtSigned(dailyDelta)}）` : "";
  const base = `${label} ${Math.round(score)}/100${todayStr}`;
  const clean = (recentChanges || []).filter(Boolean);
  if (!clean.length) return base;
  return `${base}\n近期变动：${clean.slice(0, 4).join(" · ")}`;
}

const MEMBER_SCORE_CEIL = 100;
const DEDUCTION_TTL_MS = 14 * 24 * 3600_000;
const ZOMBIE_TTL_MS = 30 * 24 * 3600_000;
const BOUNDARY_TITLE_RE = /(?:叫|喊|称呼|叫我|喊我).{0,6}(?:爸爸|巴巴|爹|爷|义父|主人|老公|宝宝)|(?:叫|喊).{0,4}(?:哥哥|欧尼酱|お兄ちゃん)/i;
const MOCK_OTAKU_RE = /(?:梅露露|妹系|妹游|galgame|二次元|动画|宅).{0,8}(?:幼稚|恶心|垃圾|傻逼|无聊|低能|死宅|臭宅)/i;
const FACE_ROUND_RE = /(?:脸.{0,3}(?:圆|胖|大)|腿粗|模特.{0,4}(?:不行|丑|假))/i;
const RUDE_INSULT_RE = /(?:傻逼|煞笔|滚蛋|去死|闭嘴吧你|神经病|智障|废物)/i;
const KIRINO_MENTION_RE = /桐乃|小桐桐|kirino|理乃/i;

export function pruneZombieBonds(records, nowMs = Date.now(), ownerQQ = "") {
  if (!records || typeof records !== "object") return 0;
  let removed = 0;
  for (const [key, rec] of Object.entries(records)) {
    if (key === "private:owner") continue;
    if (ownerQQ && String(rec?.uid || "") === String(ownerQQ)) continue;
    const msgs = Number(rec?.msgs || 0);
    const updatedAt = Number(rec?.updatedAt || 0);
    if (msgs <= 2 && updatedAt > 0 && nowMs - updatedAt > ZOMBIE_TTL_MS) {
      delete records[key];
      removed++;
    }
  }
  return removed;
}

export function classifyBondDelta(rawText, { isDirect = false, isOwner = false, isOwnerUid = false, score = 28, dailyDelta = 0, random = Math.random } = {}) {
  const text = String(rawText || "");
  if (!isOwner && !isOwnerUid && BOUNDARY_TITLE_RE.test(text)) return { delta: -4, reason: "占便宜越界" };
  if (MOCK_OTAKU_RE.test(text)) return { delta: -3, reason: "贬低二次元" };
  if (FACE_ROUND_RE.test(text)) return { delta: -2, reason: "踩脸圆雷点" };
  if (isHarassment(text) || RUDE_INSULT_RE.test(text)) return { delta: -3, reason: "嘴欠骚扰" };
  if (PROVOKE_RE.test(text)) return { delta: -1, reason: "拌嘴", teased: true };
  if (isDirect) {
    const step = score >= 55 ? 1 : 2;
    if (OTAKU_RE.test(text)) return { delta: step, reason: "二次元共鸣", otaku: true };
    if (PRAISE_RE.test(text)) return { delta: step, reason: "夸奖" };
    if (text.length >= 6) return { delta: 1, reason: "互动聊天" };
    return { delta: 0, reason: "" };
  }
  // Passive group chatter (not addressing Kirino): at most +1/day to prevent farming
  if (dailyDelta === 0 && text.length >= 6 && random() < 0.25) {
    return { delta: 1, reason: "群里眼熟" };
  }
  return { delta: 0, reason: "" };
}
export const DEDUCTION_QUERY_RE =
  /(?:为什么|干嘛|咋|怎么|啥|哪儿?|哪里|凭啥|凭什么).{0,8}(?:扣分|减分|扣了?我|减了?我|熟络度.{0,4}(?:降|少|跌|低|扣|减)|好感.{0,4}(?:降|少|跌|低|扣|减)|生气|不高兴|不理|讨厌|记仇)|(?:扣分|减分|熟络度(?:降|少|跌|扣|减)|好感(?:降|少|跌|低|扣|减)).{0,6}(?:原因|理由|干嘛|怎么回事|为啥|为什么|记录)|(?:哪里|哪儿)惹(?:你|到你|着你)/;

export function recordBondDeduction(rec, { at = Date.now(), reason = "", delta = -1, snippet = "" } = {}) {
  if (!rec || !reason || Number(delta) >= 0) return;
  const cleanSnippet = String(snippet || "")
    .replace(/\[CQ:[^\]]+\]/g, "")
    .replace(/https?:\/\/\S+/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 18);
  const prev = Array.isArray(rec.bondDeductions) ? rec.bondDeductions : [];
  rec.bondDeductions = [
    ...prev,
    { at, reason: String(reason).slice(0, 16), delta: Number(delta), ...(cleanSnippet ? { snippet: cleanSnippet } : {}) },
  ].slice(-5);
}

export function buildBondDeductionPromptHint(rec, { isOwner = false, queryText = "", nowMs = Date.now() } = {}) {
  if (!queryText || !DEDUCTION_QUERY_RE.test(String(queryText))) return "";
  const score = Number.isFinite(Number(rec?.score)) ? Number(rec.score) : (isOwner ? 92 : 28);
  const tone = isOwner
    ? "哥哥私聊（嘴硬心软傲娇拌嘴，别太凶，绝不报具体分数）"
    : score < 35
      ? "初识/不太熟（礼貌疏离带过，不骂人不露宅，绝不报具体分数）"
      : score < 60
        ? "刚熟一点（略带傲娇嫌弃，点到为止，绝不报具体分数）"
        : "熟人群友（傲娇毒舌吐槽翻旧账，绝不报具体分数）";
  const items = (Array.isArray(rec?.bondDeductions) ? rec.bondDeductions : [])
    .filter((x) => x && x.reason && nowMs - Number(x.at || 0) <= DEDUCTION_TTL_MS)
    .slice(-3)
    .reverse();
  if (!items.length) {
    return `【熟络度减分备忘（仅本轮参考）】近期没有减分记录，当前关系：${tone}。顺手用高坂桐乃的自然傲娇口吻否认或敷衍即可。`;
  }
  const summary = items
    .map((x) => (x.snippet ? `${x.reason}（提到「${x.snippet}」）` : x.reason))
    .join("；");
  return `【熟络度减分备忘（仅本轮参考，绝不报数字或照念条目）】当前关系：${tone}。近期减分事项：${summary}。请用高坂桐乃符合当前关系的自然口吻说出来。`;
}

export function evolveBondScore(score, dailyDelta, delta, isOwner, floor = isOwner ? 88 : 5, ceil = isOwner ? 100 : MEMBER_SCORE_CEIL, maxPos = 8) {
  const nextDaily = Math.max(-8, Math.min(maxPos, dailyDelta + delta));
  return {
    dailyDelta: nextDaily,
    score: Math.max(floor, Math.min(ceil, score + nextDaily - dailyDelta)),
  };
}

export function initialBondImpression(record, time) {
  const firstSeen = record?.days?.[0] ? Date.parse(record.days[0] + "T00:00:00+08:00") : undefined;
  return {
    first: firstSeen ?? record?.updatedAt ?? time,
    ...record?.impressionState,
    score: record?.impression ?? (record?.msgs > 0 ? IMPRESSION_NEUTRAL_SCORE : IMPRESSION_NEWCOMER_SCORE),
  };
}

export function registerBond(api, { interactions, experience, askReview } = {}) {
  const python = probePython(api, "印象卡", ["PIL", "typst"]);
  const avatarCache = join(tmpdir(), "kirino-meme-avatars");
  const outputDir = join(tmpdir(), "kirino-bond-out");
  const storeFile = api.dataDir("bonds.json");
  let store = { records: {} };
  let saveTimer = null;

  try {
    if (existsSync(storeFile)) store = JSON.parse(readFileSync(storeFile, "utf8")) || { records: {} };
    if (!store.records) store.records = {};
    if (pruneZombieBonds(store.records, Date.now(), api.config?.()?.ownerQQ) > 0) scheduleSave();
  } catch {
    store = { records: {} };
  }

  function save() {
    saveTimer = null;
    try {
      mkdirSync(dirname(storeFile), { recursive: true });
      const tmp = storeFile + ".tmp";
      writeFileSync(tmp, JSON.stringify(store, null, 2), { mode: 0o600 });
      renameSync(tmp, storeFile);
    } catch (error) {
      api.log?.warn?.("[bond] 写入好感数据失败：" + error.code);
    }
  }

  function scheduleSave() {
    if (saveTimer) return;
    if (api.later) saveTimer = api.later(3000, save) || true;
    else {
      const timer = setTimeout(save, 3000);
      timer.unref?.();
      saveTimer = () => clearTimeout(timer);
    }
  }
  api.onDispose?.(() => {
    if (!saveTimer) return;
    if (typeof saveTimer === "function") saveTimer();
    save();
  });

  for (const [key, rec] of Object.entries(store.records)) {
    const uid = String(rec?.uid || "");
    const owner = String(api.config().ownerQQ || "");
    const oldPrivate = uid && uid === owner && key === "owner:" + uid;
    const next = oldPrivate ? "private:owner" : memberScope(rec?.chatId, uid, owner);
    if (!next || key === next) continue;
    if (oldPrivate) {
      store.legacyOwnerBond ||= rec;
      store.records[next] ??= { ...rec, chatId: "private:" + uid, tags: ["笨蛋哥哥"], samples: [], grudges: [], favors: [] };
    } else store.records[next] ??= rec;
    delete store.records[key];
    scheduleSave();
  }

  function getOrCreate(chatId, uid, nick = "", time = Date.now()) {
    const ownerQQ = String(api.config().ownerQQ || "<YOUR_OWNER_QQ>");
    const key = memberScope(chatId, uid, ownerQQ);
    const isOwner = key === "private:owner";
    const isOwnerUid = api.isOwner?.(uid) || (ownerQQ !== "<YOUR_OWNER_QQ>" && String(uid) === ownerQQ);
    let rec = store.records[key];
    if (!rec) {
      rec = {
        uid: String(uid),
        chatId: String(chatId),
        name: String(nick || uid).slice(0, 16),
        score: isOwner ? 92 : isOwnerUid ? IMPRESSION_OWNER_FLOOR : 28,
        impression: isOwnerUid ? IMPRESSION_OWNER_FLOOR : IMPRESSION_NEWCOMER_SCORE,
        impressionState: { first: time },
        msgs: 0,
        mediaMsgs: 0,
        otakuHits: 0,
        teased: 0,
        days: [],
        dailyKey: "",
        dailyDelta: 0,
        samples: [],
        tags: isOwner ? ["笨蛋哥哥", "嘴硬心软对象", "专属咨询员"] : ["刚眼熟的群友"],
        verdict: isOwner
          ? "哼 虽然平时又笨又爱熬夜 但毕竟是我哥 勉强给你留个最高评价吧！"
          : "还在观察中 平时别光潜水 多聊点像样的二次元话题呀。",
        summaryAt: 0,
        updatedAt: time,
      };
      store.records[key] = rec;
    }
    if (nick && nick !== "user") rec.name = String(nick).slice(0, 16);
    if (isOwner && rec.score < 88) rec.score = 92;
    else if (isOwnerUid && (!Number.isFinite(rec.score) || rec.score < IMPRESSION_OWNER_FLOOR)) {
      rec.score = IMPRESSION_OWNER_FLOOR;
      scheduleSave();
    } else if (!isOwner && !isOwnerUid && Number.isFinite(rec.score) && rec.score > MEMBER_SCORE_CEIL) {
      rec.score = MEMBER_SCORE_CEIL;
      scheduleSave();
    }
    if (isOwnerUid && (!Number.isFinite(rec.impression) || rec.impression < IMPRESSION_OWNER_FLOOR)) {
      rec.impression = IMPRESSION_OWNER_FLOOR;
      scheduleSave();
    } else if (!isOwnerUid && Number.isFinite(rec.impression) && rec.impression > 100) {
      rec.impression = 100;
      scheduleSave();
    }
    return { key, rec, isOwner, isOwnerUid };
  }

  async function refreshPersonaNote(rec, isOwner) {
    const { system, prompt } = buildPersonaReviewPrompt(rec, isOwner);
    const req = { system, prompt, maxTokens: 520, temperature: 0.95, timeoutMs: 14000 };
    let j = null;
    if (typeof askReview === "function") {
      j = await askReview(req, api);
    } else {
      j = await askDeepSeekJson(req, api);
      if (!j) j = await askLiteJson({ ...req, timeoutMs: 9000 }, api);
    }
    const parsed = normalizeRoastCard(j);
    if (parsed) {
      Object.assign(rec, parsed);
      rec.summaryAt = Date.now();
      scheduleSave();
      return true;
    }
    return false;
  }

  async function renderCardPng(rec, isOwner, scopeLabel, extra = {}) {
    if (!python.ok) throw new Error(python.error);
    mkdirSync(avatarCache, { recursive: true });
    mkdirSync(outputDir, { recursive: true });
    const t = tierInfo(rec.score, isOwner);
    const avatarPath = await fetchAvatar(rec.uid, avatarCache);
    const id = randomUUID().slice(0, 10);
    const jf = join(outputDir, `bond_${id}.json`);
    const pf = join(outputDir, `bond_${id}.png`);
    const script = join(api.dir || dirname(fileURLToPath(import.meta.url)), "render_bond_card.py");
    try {
      writeFileSync(jf, JSON.stringify({
        name: rec.name,
        tierLabel: t.label,
        scopeLabel,
        accentHex: t.accent,
        metricLabel: extra.metricLabel || metricLabelFor(isOwner),
        score: Math.round(rec.score),
        dailyDelta: Number(rec.dailyDelta || 0),
        recentChanges: Array.isArray(extra.recentChanges) ? extra.recentChanges : [],
        msgs: rec.msgs,
        days: Math.max(1, (rec.days || []).length),
        otakuHits: rec.otakuHits || 0,
        tags: rec.tags || [],
        title: rec.title || "",
        stamp: rec.stamp || "",
        valuation: rec.valuation || "",
        diagnosis: rec.diagnosis || "",
        prescription: rec.prescription || "",
        formula: rec.formula || [],
        quote: rec.quote || "",
        verdict: rec.verdict || "",
        kuroneko: rec.kuroneko || "",
        ayase: rec.ayase || "",
        updatedDate: formatUpdatedDate(rec.summaryAt),
        avatarPath,
      }), "utf8");
      await execFileAsync(python.bin, [script, jf, pf], { timeout: 20_000 });
      return readFileSync(pf);
    } finally {
      try { unlinkSync(jf); } catch {}
      try { unlinkSync(pf); } catch {}
    }
  }

  // 1. Passive tracking + command handler for impression card
  api.on("message", async (msg) => {
    if (!msg || !memberScope(msg.chatId, msg.userId, api.config().ownerQQ)) return false;
    const rawText = String(msg.text || msg.wakeText || "").trim();
    const cleanCmd = rawText.replace(/^@\S+\s*/, "").trim();
    const { rec, isOwner, isOwnerUid } = getOrCreate(msg.chatId, msg.userId, msg.nickname);

    // Check direct impression card command FIRST
    const cardMatch = cleanCmd.match(/^[/／]?(?:我的印象|好感度|桐乃对我的印象|印象卡|好感卡)(?:\s+(.*))?$/);
    if (cardMatch) {
      let targetUid = String(msg.userId);
      let targetNick = String(msg.nickname || "");
      // Check if @-ing another member in raw message segments
      const botQQ = String(api.config().botQQ || "");
      const segs = Array.isArray(msg.raw?.message) ? msg.raw.message : [];
      const atOther = segs.find((s) => s?.type === "at" && String(s.data?.qq || "") !== botQQ && String(s.data?.qq || "") !== "all");
      if (atOther && memberScope(msg.chatId, atOther.data.qq, api.config().ownerQQ)) {
        targetUid = String(atOther.data.qq);
        targetNick = "";
      }
      const target = getOrCreate(msg.chatId, targetUid, targetNick);
      const forceRefresh = /(?:刷新|重抽|重写|换一个)/i.test(String(cardMatch[1] || ""));
      const nowMs = Date.now();
      const canManualRefresh = forceRefresh && nowMs - (target.rec.manualRefreshAt || 0) >= MANUAL_REFRESH_COOLDOWN_MS;
      const needsAutoRefresh = nowMs - (target.rec.summaryAt || 0) > 6 * 3600_000 || (target.rec.tags || []).length < 2 || !target.rec.title || !target.rec.diagnosis || !target.rec.stamp;
      let refreshFailed = false;
      if (canManualRefresh || needsAutoRefresh) {
        if (canManualRefresh) target.rec.manualRefreshAt = nowMs;
        const ok = await refreshPersonaNote(target.rec, target.isOwner);
        if (!ok && forceRefresh) refreshFailed = true;
      }
      const ownerMetric = target.isOwner || target.isOwnerUid;
      const metricLabel = metricLabelFor(ownerMetric);
      const bondChanges = (target.rec.recentBondChanges || [])
        .filter((c) => Math.round(Number(c?.delta || 0)) !== 0)
        .slice(-3)
        .reverse()
        .map((c) => `${c.reason}${fmtSigned(c.delta)}`);
      const impChanges = recentImpressionChangesFor(target.key, 3)
        .filter((c) => Math.round(Number(c.after - c.before)) !== 0)
        .map((c) => `${REASON_LABELS[c.reason] || c.reason}${fmtSigned(c.after - c.before)}`);
      const recentChanges = [...new Set([...bondChanges, ...impChanges])].slice(0, 4);
      const summaryText = formatBondSummary({
        score: target.rec.score,
        dailyDelta: target.rec.dailyKey === bjDateStr() ? target.rec.dailyDelta : 0,
        isOwner: ownerMetric,
        recentChanges,
      }) + (refreshFailed ? "\n（小本本暂时没翻新，先看上一版）" : "");
      try {
        const scopeLabel = msg.kind === "private" ? "私聊专属档案" : "本群互动档案";
        const png = await renderCardPng(target.rec, target.isOwner, scopeLabel, {
          metricLabel,
          recentChanges,
        });
        await api.sendSegments(msg.chatId, [
          { type: "image", data: { file: "base64://" + png.toString("base64") } },
          { type: "text", data: { text: summaryText } },
        ], "kirino-bond-card");
        api.log.info(`[bond] 已发送印象卡 (${png.length}B)`);
      } catch (err) {
        api.log.warn(`[bond] 印象卡渲染失败: ${err.message}`);
        await api.reply(msg, `${summaryText}\n评价（${tierInfo(target.rec.score, target.isOwner).label}）：${target.rec.verdict}`);
      }
      return true;
    }

    // Passive score evolution (strict ±8/day cap!)
    const today = bjDateStr();
    if (rec.dailyKey !== today) {
      rec.dailyKey = today;
      rec.dailyDelta = 0;
    }
    if (!rec.days.includes(today)) {
      rec.days.push(today);
      if (rec.days.length > 90) rec.days = rec.days.slice(-90);
    }
    rec.msgs++;
    rec.updatedAt = Date.now();
    const event = interactions?.forMessage(msg);
    if (event && event.type !== "ordinary") {
      scheduleSave();
      return false;
    }
    if (bjHour(rec.updatedAt) < 6) rec.nightMsgs = (rec.nightMsgs || 0) + 1;
    if (/^\[(?:图片|动画表情|表情|表情包|合并转发|视频)\]/.test(rawText) || (msg.images && msg.images.length > 0)) {
      rec.mediaMsgs = (rec.mediaMsgs || 0) + 1;
    } else if (rawText && rawText.length >= 2) {
      const sample = rawText.slice(0, 56);
      if (rec.lastSample && rec.lastSample === sample) rec.repeatHits = (rec.repeatHits || 0) + 1;
      rec.lastSample = sample;
      rec.samples = [...(rec.samples || []), sample].slice(-12);
    }

    const botQQ = String(api.config().botQQ || "");
    const segs = Array.isArray(msg.raw?.message) ? msg.raw.message : [];
    const atBot = Boolean(msg.mentioned || (botQQ && segs.some((s) => s?.type === "at" && String(s.data?.qq || "") === botQQ)));
    const isDirect = msg.kind === "private" || atBot || KIRINO_MENTION_RE.test(rawText);

    const outcome = classifyBondDelta(rawText, {
      isDirect,
      isOwner,
      isOwnerUid,
      score: rec.score,
      dailyDelta: rec.dailyDelta,
    });
    const delta = outcome.delta;
    const deltaReason = outcome.reason;
    if (outcome.otaku) rec.otakuHits++;
    if (outcome.teased) rec.teased++;

    // Kirino grudge & favor private notebook (0 extra LLM cost!)
    const nowTs = Date.now();
    rec.grudges = (rec.grudges || []).filter((x) => nowTs - (x.at || 0) < GRUDGE_TTL_MS);
    rec.favors = (rec.favors || []).filter((x) => nowTs - (x.at || 0) < FAVOR_TTL_MS);
    for (const gr of GRUDGE_RULES) {
      if (gr.re.test(rawText)) {
        rec.grudges = [{ note: gr.note, at: nowTs }, ...rec.grudges.filter((x) => x.note !== gr.note)].slice(0, 3);
        break;
      }
    }
    for (const fv of FAVOR_RULES) {
      if (fv.re.test(rawText)) {
        rec.favors = [{ note: fv.note, at: nowTs }, ...rec.favors.filter((x) => x.note !== fv.note)].slice(0, 3);
        break;
      }
    }

    if (delta !== 0) {
      const prevScore = rec.score;
      Object.assign(
        rec,
        evolveBondScore(
          rec.score,
          rec.dailyDelta,
          delta,
          isOwner,
          isOwner ? 88 : isOwnerUid ? IMPRESSION_OWNER_FLOOR : 5,
          isOwner || isOwnerUid ? 100 : MEMBER_SCORE_CEIL,
          isOwner || isOwnerUid ? 8 : 4
        )
      );
      const actualDelta = rec.score - prevScore;
      if (actualDelta !== 0 && deltaReason) {
        rec.recentBondChanges = [...(rec.recentBondChanges || []), { at: nowTs, reason: deltaReason, delta: actualDelta }].slice(-6);
        if (actualDelta < 0) recordBondDeduction(rec, { at: nowTs, reason: deltaReason, delta: actualDelta, snippet: rawText });
      }
    }

    // Lazy background impression refresh every 15 interactions
    if (rec.msgs % 15 === 0 && Date.now() - (rec.summaryAt || 0) > 4 * 3600_000) {
      refreshPersonaNote(rec, isOwner).catch(() => {});
    }
    scheduleSave();
    return false;
  });

  // 按需检索熟络度减分记录（仅问到扣分/生气原因时临时注入，平时 0 Token）
  api.on("prompt", (content, info) => {
    if (!Array.isArray(content) || !info?.chat || info.chat.kind === "system") return content;
    const queryText = String(info.queryText || content.filter((c) => c?.type === "text").map((c) => c.text || "").join(" "));
    if (!DEDUCTION_QUERY_RE.test(queryText)) return content;
    const uid = String(info.senderId || info.chat.userId || "");
    if (!uid) return content;
    const scope = memberScope(info.chat.chatId, uid, api.config().ownerQQ);
    const hint = buildBondDeductionPromptHint(store.records[scope], {
      isOwner: scope === "private:owner",
      queryText,
    });
    return hint ? [{ type: "text", text: hint }, ...content] : content;
  });

  function view(chatId, uid) {
    const scope = memberScope(chatId, uid, api.config().ownerQQ);
    const rec = store.records[scope];
    if (!rec || (scope !== "private:owner" && rec.msgs < 3)) return null;
    const owner = scope === "private:owner";
    const mood = tierInfo(rec.score, owner);
    const now = Date.now();
    return {
      label: mood.label, name: rec.name, samples: rec.samples || [],
      grudge: (rec.grudges || []).find((x) => now - x.at < GRUDGE_TTL_MS)?.note || "",
      favor: (rec.favors || []).find((x) => now - x.at < FAVOR_TTL_MS)?.note || "",
    };
  }

  function impressionView(chatId, uid, time = Date.now()) {
    const config = api.config();
    const scope = memberScope(chatId, uid, config.ownerQQ);
    return recoverImpression(initialBondImpression(store.records[scope], time), time, api.isOwner(uid), impressionTuningEnabled(config));
  }

  function auditRef(fields) {
    const key = Buffer.from(store.impressionAuditKey, "hex");
    return createHmac("sha256", key).update(JSON.stringify(fields)).digest("hex").slice(0, 24);
  }

  function recentImpressionChangesFor(scope, limit = 2) {
    if (!store.impressionAuditKey || !Array.isArray(store.impressionAudit) || !store.impressionAudit.length) return [];
    const targetRef = auditRef(["scope", scope]);
    return store.impressionAudit
      .filter((row) => row?.scopeRef === targetRef && row.before !== row.after)
      .slice(-limit)
      .reverse();
  }

  function recordImpressionChange(scope, reason, before, after, at, { messageId, text } = {}) {
    if (before === after) return;
    store.impressionAuditKey ||= randomBytes(32).toString("hex");
    store.impressionAudit ||= [];
    const mid = String(messageId ?? "");
    const messageRef = mid && mid !== "0" ? auditRef(["message", scope, mid]) :
      text ? auditRef(["text", scope, at, text]) : null;
    store.impressionAudit.push({ at, reason, before, after, scopeRef: auditRef(["scope", scope]), messageRef });
    if (store.impressionAudit.length > IMPRESSION_AUDIT_LIMIT) store.impressionAudit.shift();
  }

  function persistImpression(rec, { score, ...state }) {
    rec.impression = score;
    rec.impressionState = state;
    scheduleSave();
    return { score, ...state };
  }

  function changeImpression(chatId, uid, signal, time = Date.now(), { managed = false, messageId, text } = {}) {
    const { key, rec } = getOrCreate(chatId, uid, "", time);
    const initial = initialBondImpression(rec, time);
    const owner = api.isOwner(uid);
    const config = api.config();
    const tuned = impressionTuningEnabled(config);
    const deltas = experience?.read().impressionDeltas ?? impressionDeltaSettings(config);
    const recovered = recoverImpression(initial, time, owner, tuned);
    const next = applyImpression(recovered, signal, time, owner, tuned, deltas);
    recordImpressionChange(key, "recovery", initial.score, recovered.score, time);
    recordImpressionChange(key, signal, recovered.score, next.score, time, { messageId, text });
    if (managed && ["apology", "help", "praise"].includes(signal)) {
      const previous = rec.impressionRepair?.at || 0;
      rec.impressionRepair = { at: time, signal, previous };
    }
    // Fold meaningful integer impression deltas into the single unified score
    const foldedDelta = Math.round(next.score - recovered.score);
    if (foldedDelta !== 0 && signal !== "normal") {
      const today = bjDateStr();
      if (rec.dailyKey !== today) { rec.dailyKey = today; rec.dailyDelta = 0; }
      const isPrivateOwner = key === "private:owner";
      const prevUnified = rec.score;
      Object.assign(
        rec,
        evolveBondScore(
          rec.score,
          rec.dailyDelta,
          foldedDelta,
          isPrivateOwner,
          isPrivateOwner ? 88 : owner ? IMPRESSION_OWNER_FLOOR : 5,
          isPrivateOwner || owner ? 100 : MEMBER_SCORE_CEIL,
          isPrivateOwner || owner ? 8 : 4
        )
      );
      const actual = rec.score - prevUnified;
      if (actual !== 0) {
        const lbl = REASON_LABELS[signal] || signal;
        rec.recentBondChanges = [...(rec.recentBondChanges || []), { at: time, reason: lbl, delta: actual }].slice(-6);
        if (actual < 0) recordBondDeduction(rec, { at: time, reason: lbl, delta: actual, snippet: text });
      }
    }
    return persistImpression(rec, next);
  }

  function takeImpressionJab(chatId, uid, time) {
    const { key, rec } = getOrCreate(chatId, uid, "", time);
    const state = impressionView(chatId, uid, time);
    if (state.used >= 2) return false;
    state.used++;
    recordImpressionChange(key, "recovery", initialBondImpression(rec, time).score, state.score, time);
    persistImpression(rec, state);
    return true;
  }

  function impressionDistribution(time) {
    const counts = { avoid: 0, annoyed: 0, cool: 0, normal: 0, good: 0 };
    for (const [key, rec] of Object.entries(store.records)) {
      if (!key.startsWith("group:")) continue;
      const state = impressionView(rec.chatId, rec.uid, time);
      counts[Object.keys(counts)[state.band]]++;
    }
    return counts;
  }

  function forget(scope) {
    delete store.records[scope];
    if (store.impressionAuditKey && store.impressionAudit?.length) {
      const scopeRef = auditRef(["scope", scope]);
      store.impressionAudit = store.impressionAudit.filter((row) => row.scopeRef !== scopeRef);
    }
    scheduleSave();
  }

  function status() {
    return { ok: true, python, trackedUsers: Object.keys(store.records).length };
  }

  api.route("/bond/status", () => {
    const today = bjDateStr();
    const ownerQQ = String(api.config().ownerQQ || "");
    const todayMovers = Object.entries(store.records)
      .filter(([key, r]) => key !== "private:owner" && (!ownerQQ || String(r.uid) !== ownerQQ) && r.dailyKey === today && Number(r.dailyDelta || 0) !== 0)
      .sort((a, b) => Math.abs(b[1].dailyDelta) - Math.abs(a[1].dailyDelta))
      .slice(0, 3)
      .map(([, r]) => ({ name: r.name, score: Math.round(r.score), dailyDelta: Number(r.dailyDelta) }));
    return {
      ...status(),
      todayMovers,
      top: Object.values(store.records)
        .sort((a, b) => b.score - a.score)
        .slice(0, 8)
        .map((r) => ({ uid: r.uid, name: r.name, score: r.score, msgs: r.msgs, tags: r.tags })),
    };
  });

  api.route("/bond/smoke", async () => {
    if (!python.ok) return { ok: false, error: python.error };
    const ownerQQ = String(api.config().ownerQQ || "<YOUR_OWNER_QQ>");
    const { rec, isOwner } = getOrCreate(`private:${ownerQQ}`, ownerQQ, "哥哥");
    const buf = await renderCardPng(rec, isOwner, "私聊专属档案");
    writeFileSync(join(outputDir, "last_bond_smoke.png"), buf);
    return { ok: true, bytes: buf.length, score: rec.score, tags: rec.tags, verdict: rec.verdict };
  });
  const repairView = (chatId, uid) => store.records[memberScope(chatId, uid, api.config().ownerQQ)]?.impressionRepair;
  const familiarityScore = (chatId, uid) => store.records[memberScope(chatId, uid, api.config().ownerQQ)]?.score ?? 0;
  const impressionChanges = () => (store.impressionAudit || []).slice(-30).reverse().map((row) => ({ ...row }));
  return { view, forget, status, impressionView, repairView, familiarityScore, impressionChanges,
    applyImpression: changeImpression, takeImpressionJab, impressionDistribution, harassment: isHarassment };
}
