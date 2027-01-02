import { classifyOutboundMode } from "./outbound-mode.mjs";
import { naturalDialogueEnabled } from "./natural-dialogue.mjs";
import { EFFORT_PRAISE_RE, LANDMINE_RE, REAL_HELP_RE } from "./emotion.mjs";
import { impressionDeltaSettings, groupPacingEnabled } from "./runtime.mjs";
import { DAY, groupScope, memberScope, normalizedText, promptSpeaker } from "./memory-scope.mjs";
import { beijingHour, inTimeWindow, timeWindows } from "./time-windows.mjs";

const BANDS = [0, 15, 35, 55, 80];
const NAMES = ["avoid", "annoyed", "cool", "normal", "good"];
export const IMPRESSION_NEWCOMER_SCORE = 50; // 新成员初始分（cool 档偏高，保持初见距离感）
export const IMPRESSION_COOL_FLOOR = BANDS[2]; // 35：低分日回归上限
export const IMPRESSION_NEUTRAL_SCORE = BANDS[3]; // 55：既有成员种子分、高分日回归下限与道歉回血上限
export const IMPRESSION_OWNER_FLOOR = BANDS[4]; // 80：主人（哥哥）全群及私聊印象分下限（good 档）
const MEMBER_CEIL = 100;
const DEFAULT_DELTAS = impressionDeltaSettings();
const MESSAGES = {
  annoyed: "只回一句极短的话 不连骂 不翻旧账",
  cool: "有内容才接 简短直说 不主动延伸",
  avoid: "只简短回应对方的道歉或实事",
};
const HOUR = 3_600_000;
const day = (time) => Math.floor((time + 8 * HOUR) / DAY);
const CONTACT_WINDOW = 180_000;
const BURST_WINDOW = 40_000;
export const IMPRESSION_REPEAT_WINDOW = 30 * 60_000;
const HISTORY_LIMIT = 256;
const QUESTION_RE = /[?？]|怎么|为什么|什么|吗$/u;
const MEDIA_ONLY_RE = /^(?:\[(?:图片|动画表情|表情|表情包|合并转发|视频|语音)\]\s*)+$/u;
export const impressionTuningEnabled = (config) => config?.ext?.["kirino-chat"]?.impressionTuningEnabled !== false;
export { beijingHour };
export const isDeepNight = (time, windows = timeWindows()) => inTimeWindow(beijingHour(time), windows.deepSleep);
export const sincereApology = (text) => /(?:对不起|抱歉|我错了|给你道歉).{0,14}(?:刚才|不该|说错|让你)|(?:刚才|不该|说错).{0,14}(?:对不起|抱歉|我错了|不该)/.test(text);
const HURRY_RE = /^(?:在吗|快点|人呢|回我|怎么不回|[?？]+)[。！!？?\s]*$/u;
const JOKE_RE = /哈哈|笑死|玩笑|开玩笑|[狗哈]头|友军|串个梗/u;
const DOUBLES_RE = /本来就|我就说|说实话|哪说错|不让说|还不承认|事实啊|你急了/u;

function rawBand(value) { return BANDS.findLastIndex((limit) => value >= limit); }

function nextBand(prior, value) {
  const target = rawBand(value);
  if (target < prior) return prior - 1;
  if (target > prior && value >= BANDS[prior + 1] + 5) return prior + 1;
  return prior;
}

export function recoverImpression(record, time, owner = false, tuned = true) {
  const first = Number.isFinite(record?.first) ? record.first : time;
  const today = day(time);
  const floor = owner ? IMPRESSION_OWNER_FLOOR : 0;
  const ceil = owner ? 100 : MEMBER_CEIL;
  let score = Math.max(floor, Math.min(ceil, Number.isFinite(record?.score) ? record.score : IMPRESSION_NEWCOMER_SCORE));
  let band = Number.isInteger(record?.band) ? Math.max(rawBand(floor), Math.min(rawBand(ceil), record.band)) : rawBand(score);
  const prior = Math.min(Number.isInteger(record?.day) ? record.day : today, today);
  const passed = Math.min(18, today - prior);
  let smallLoss = Math.max(0, Number(record?.smallLoss) || 0);
  for (let i = 0; i < passed; i++) {
    if (tuned) {
      if (score < IMPRESSION_COOL_FLOOR) score = Math.min(IMPRESSION_COOL_FLOOR, score + 3);
      else if (i >= 7 && score > Math.max(floor, IMPRESSION_NEUTRAL_SCORE)) score = Math.max(floor, IMPRESSION_NEUTRAL_SCORE, score - 1);
    } else {
      if (i === 0) score = Math.min(ceil, score + smallLoss / 2);
      const target = Math.max(floor, IMPRESSION_NEUTRAL_SCORE);
      score += Math.sign(target - score) * Math.min(6, Math.abs(target - score));
    }
    score = Math.max(floor, Math.min(ceil, score));
    band = nextBand(band, score);
  }
  if (passed) smallLoss = 0;
  return { score, band, day: today, first, smallLoss, earned: passed ? 0 : record?.earned || 0,
    used: passed ? 0 : record?.used || 0, counts: passed ? {} : { ...(record?.counts || {}) } };
}

export function applyImpression(record, signal, time, owner = false, tuned = true, deltas = DEFAULT_DELTAS) {
  const state = recoverImpression(record, time, owner, tuned);
  const amount = Object.hasOwn(deltas, signal) ? deltas[signal] : 0;
  let delta = amount;
  if (signal === "apology" && state.score >= IMPRESSION_NEUTRAL_SCORE) return state;
  if (state.band === 0 && delta > 0 && !["help", "apology"].includes(signal)) return state;
  if (delta > 0) {
    const repeats = state.counts[signal] || 0;
    delta = Math.min(delta / 2 ** Math.min(6, repeats), signal === "normal" ? 6 - (state.counts.normalPoints || 0) : 16 - state.earned);
    state.counts[signal] = repeats + 1;
    if (signal === "normal") state.counts.normalPoints = (state.counts.normalPoints || 0) + delta;
    else state.earned += delta;
  }
  if (delta < 0 && time - state.first < 3 * DAY) delta /= 2;
  const ceil = owner ? 100 : MEMBER_CEIL;
  const next = Math.max(owner ? IMPRESSION_OWNER_FLOOR : 0, Math.min(ceil, state.score + delta));
  if (!tuned && amount < 0 && amount >= -6) state.smallLoss += state.score - next;
  state.band = nextBand(state.band, next);
  state.score = next;
  return state;
}

function within(row, time, window) {
  const elapsed = time - row.at;
  return elapsed >= 0 && elapsed < window;
}

function noise(text, key) {
  const visible = [...String(text).replace(/\s/gu, "")];
  if (visible.length < 3) return false;
  const symbols = visible.filter((char) => /[\p{P}\p{S}]/u.test(char)).length;
  const repeated = [...key];
  return symbols / visible.length >= 0.60 ||
    (repeated.length >= 4 && repeated.every((char) => char === repeated[0]));
}

export function impressionSignal(text, recent, time, upset = false, windows = timeWindows(), tuned = true) {
  if (sincereApology(text)) return "apology";
  if (REAL_HELP_RE.test(text) && !JOKE_RE.test(text)) return "help";
  if (EFFORT_PRAISE_RE.test(text) && !JOKE_RE.test(text)) return "praise";
  if (JOKE_RE.test(text)) return "normal";
  if (tuned && MEDIA_ONLY_RE.test(text)) return "";
  const lastMinutes = recent.filter((row) => within(row, time, CONTACT_WINDOW));
  const fast = lastMinutes.filter((row) => within(row, time, BURST_WINDOW));
  if (upset && LANDMINE_RE.test(text) && DOUBLES_RE.test(text)) return "doublesDown";
  const key = normalizedText(text);
  const majority = Math.ceil(fast.length / 2);
  const burst = tuned ? fast.length >= 8 && !fast.some((row) => row.burst) && (
    (key.length >= 2 && fast.filter((row) => row.key === key).length >= majority) ||
    (noise(text, key) && fast.filter((row) => row.noise).length >= majority)
  ) : fast.length === 8;
  if (burst) return isDeepNight(time, windows) ? "night" : "spam";
  if (HURRY_RE.test(text) && lastMinutes.filter((row) => row.hurry).length === 2) return "hurry";
  if (key.length >= 4 && QUESTION_RE.test(text)) {
    const sameQuestion = tuned ? recent.filter((row) => within(row, time, IMPRESSION_REPEAT_WINDOW) && day(row.at) === day(time) && row.question !== false) : lastMinutes;
    if (sameQuestion.filter((row) => row.key === key).length === 2) return "repeat";
  }
  return key.length >= 2 && !HURRY_RE.test(text) ? "normal" : "";
}

export function advanceImpressionHistory(text, time, recent, signal, tuned = true) {
  const active = recent.filter((row) => within(row, time, tuned && row.question ? IMPRESSION_REPEAT_WINDOW : CONTACT_WINDOW));
  if (JOKE_RE.test(text) || (tuned && MEDIA_ONLY_RE.test(text))) return active;
  const key = normalizedText(text);
  const row = { at: time, key, hurry: HURRY_RE.test(text) };
  if (!tuned) return [...active, row].slice(-12);
  return [...active, { ...row, question: QUESTION_RE.test(text), noise: noise(text, key), burst: signal === "spam" || signal === "night" }].slice(-HISTORY_LIMIT);
}

export function impressionPolicy(band, text, owner, random = Math.random) {
  if (owner || band >= 3) return true;
  if (sincereApology(text) || REAL_HELP_RE.test(text)) return true;
  if (band === 0) return false;
  const substantive = normalizedText(text).length >= 4 && !HURRY_RE.test(text) && !/^\[/.test(text);
  return substantive && random() < (band === 1 ? 0.25 : 0.5);
}

export function registerImpression(api, { bond, relationship, replyMode, interactions, coldWar, random = Math.random, now = Date.now } = {}) {
  const recent = new Map();
  const permission = new WeakMap();
  if (!bond?.applyImpression) throw new Error("缺少好感数据接口");

  function directRecord(msg, explicit = false) {
    return (msg.kind === "private" || explicit || msg.mentioned) && !msg.atOthers;
  }

  function scopeFor(msg) { return memberScope(msg.chatId, msg.userId, api.config().ownerQQ); }

  // Count direct interaction when the host makes a group decision; owner private turns never lose replies.
  function update(msg, text, time) {
    const scope = scopeFor(msg);
    if (!scope) return null;
    if (interactions) {
      const event = interactions.forMessage(msg);
      interactions.noteImpressionInput(event);
      if (!interactions.take(event, "ordinary", "impression")) return null;
      return bond.applyImpression(msg.chatId, msg.userId, event.signal, event.at, {
        managed: true, messageId: msg.messageId, text: event.text,
      });
    }
    if (bond.harassment(text)) return null;
    for (const [key, rows] of recent) {
      if (!rows.length || time - rows.at(-1).at >= IMPRESSION_REPEAT_WINDOW) recent.delete(key);
    }
    const history = recent.get(scope) || [];
    const config = api.config();
    const tuned = impressionTuningEnabled(config);
    const signal = impressionSignal(text, history, time, relationship?.getAxes(msg.chatId, msg.userId)?.tailLeft > 0, timeWindows(config), tuned);
    recent.set(scope, advanceImpressionHistory(text, time, history, signal, tuned));
    return bond.applyImpression(msg.chatId, msg.userId, signal, time, { messageId: msg.messageId, text });
  }

  api.on("message", (msg) => {
    if (msg?.kind === "private" && directRecord(msg)) update(msg, String(msg.wakeText || msg.text || "").trim(), now());
    return false;
  });
  api.on("group/decide", (base, info) => {
    const msg = info?.msg;
    if (!msg?.chatId || !groupScope(msg.chatId) || !msg.userId) return base;
    const text = String(msg.wakeText || msg.text || "").trim();
    const time = now();
    const direct = directRecord(msg, info.explicit);
    const state = direct ? update(msg, text, time) : bond.impressionView(msg.chatId, msg.userId, time);
    if (!base.reply || !state || replyMode?.({ kind: "group", chatId: msg.chatId }, msg.userId)?.keepReply) return base;
    if (info.explicit && classifyOutboundMode(text) === "serious") return base;
    const owner = api.isOwner(msg.userId);
    if (impressionPolicy(state.band, text, owner, random)) return base;
    return { reply: false, mode: "none", reason: "个人印象档暂不接话" };
  });
  api.on("prompt", (content, info) => {
    if (!Array.isArray(content) || info?.chat?.kind !== "group" || !info.queryText) return content;
    const mode = classifyOutboundMode(info.queryText);
    if (mode !== "daily") return content;
    // The turn planner already has the verified speaker, audience and context.
    // A second instruction to act cold must not override the actual exchange.
    if (naturalDialogueEnabled(api.config())) return content;
    const uid = promptSpeaker(info);
    const chatId = String(info.chat.chatId);
    const scope = memberScope(chatId, uid, api.config().ownerQQ);
    if (!scope || (api.isOwner(uid) && !groupPacingEnabled(api.config()))) return content;
    const time = now();
    const state = bond.impressionView(chatId, uid, time);
    const intent = MESSAGES[NAMES[state.band]];
    if (!intent) return content;
    const tier = relationship?.resolveTier(uid, chatId, "", false, true) || "L0";
    const soft = ["L0", "L1"].includes(tier) || replyMode?.(info.chat, uid)?.filming;
    const replyTurn = relationship?.replyContext({ chatId, userText: info.queryText, groupTurn: info.groupTurn });
    const event = interactions?.forTurn(info, info.queryText);
    const owned = !event || ["ordinary", "impression"].includes(event.type);
    const tuned = impressionTuningEnabled(api.config());
    const familiar = !tuned || (bond.familiarityScore?.(chatId, uid) ?? 0) >= 50;
    const allowJab = owned && state.band === 1 && !soft && familiar && replyTurn?.scope === scope && bond.takeImpressionJab(chatId, uid, time);
    if (allowJab) permission.set(replyTurn, true);
    const newcomerSurface = tier === "L0" && state.band === 2 && !replyMode?.(info.chat, uid)?.filming &&
      (state.score === undefined || state.score >= IMPRESSION_NEWCOMER_SCORE);
    const note = newcomerSurface ? "表世界礼貌自然回应 语气友善得体 不冷淡不毒舌" :
      soft || !familiar ? "保持礼貌 只回必要的一句" : allowJab ? "只回一句极短 可嫌弃一句 不连骂" :
      tuned && state.band === 2 ? "老熟人可以嫌弃一句 只说眼前的事" : intent;
    return [{ type: "text", text: "【本轮】" + note }, ...content];
  });
  api.on("reply", (text, info) => {
    if (typeof text !== "string" || !text.trim() || classifyOutboundMode(info?.userText, text) !== "daily") return text;
    // Admission still follows impressionPolicy. Once admitted, keep the
    // response to this message instead of replacing it with a canned grunt.
    if (naturalDialogueEnabled(api.config())) return text;
    const turn = relationship?.replyContext(info);
    if (!turn?.scope || !info?.chatId?.startsWith("group:")) return text;
    const uid = turn.scope.split(":").at(-1);
    if (api.isOwner(uid) && !groupPacingEnabled(api.config())) return text;
    const band = bond.impressionView(info.chatId, uid, now()).band;
    if (band > 1) return text;
    if (band === 1 && permission.get(turn) && /^[^\r\n]{1,20}$/u.test(text) && !/[|<>]/.test(text)) {
      permission.delete(turn);
      return text;
    }
    return band === 1 ? "嗯 知道了" : "嗯";
  });
  api.route("/impression/status", () => ({ ok: true, distribution: bond.impressionDistribution(now()),
    ...(bond.impressionChanges ? { recentChanges: bond.impressionChanges() } : {}),
    ...(interactions ? { harassmentEvents: interactions.harassmentCount() } : {}),
    ...(coldWar ? { coldWarEscalations: coldWar.escalationSummary() } : {}),
  }));
}
