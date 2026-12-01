import { EFFORT_PRAISE_RE, LANDMINE_RE, REAL_HELP_RE } from "./emotion.mjs";
import { DAY, groupScope, memberScope, normalizedText, promptSpeaker } from "./memory-scope.mjs";
import { beijingHour, inTimeWindow, timeWindows } from "./time-windows.mjs";

const BANDS = [0, 15, 35, 55, 80];
const NAMES = ["avoid", "annoyed", "cool", "normal", "good"];
const DELTAS = { spam: -8, night: -10, repeat: -6, doublesDown: -12, hurry: -5, help: 10, praise: 4, apology: 8, normal: 2 };
const MESSAGES = {
  annoyed: "只回一句极短的话 不连骂 不翻旧账",
  cool: "有内容才接 简短直说 不主动延伸",
  avoid: "只简短回应对方的道歉或实事",
};
const HOUR = 3_600_000;
const day = (time) => Math.floor((time + 8 * HOUR) / DAY);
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

export function recoverImpression(record, time, owner = false) {
  const first = Number.isFinite(record?.first) ? record.first : time;
  const today = day(time);
  let score = Math.max(owner ? 20 : 0, Math.min(100, Number.isFinite(record?.score) ? record.score : 50));
  let band = Number.isInteger(record?.band) ? Math.max(0, Math.min(4, record.band)) : rawBand(score);
  const prior = Math.min(Number.isInteger(record?.day) ? record.day : today, today);
  const passed = Math.min(18, today - prior);
  let smallLoss = Math.max(0, Number(record?.smallLoss) || 0);
  for (let i = 0; i < passed; i++) {
    if (i === 0) score = Math.min(100, score + smallLoss / 2);
    score += Math.sign(55 - score) * Math.min(6, Math.abs(55 - score));
    band = nextBand(band, score);
  }
  if (passed) smallLoss = 0;
  return { score, band, day: today, first, smallLoss, earned: passed ? 0 : record?.earned || 0,
    used: passed ? 0 : record?.used || 0, counts: passed ? {} : { ...(record?.counts || {}) } };
}

export function applyImpression(record, signal, time, owner = false) {
  const state = recoverImpression(record, time, owner);
  let delta = DELTAS[signal] || 0;
  if (signal === "apology" && state.score >= 55) return state;
  if (state.band === 0 && delta > 0 && !["help", "apology"].includes(signal)) return state;
  if (delta > 0) {
    const repeats = state.counts[signal] || 0;
    delta = Math.min(delta / 2 ** Math.min(6, repeats), signal === "normal" ? 6 - (state.counts.normalPoints || 0) : 16 - state.earned);
    state.counts[signal] = repeats + 1;
    if (signal === "normal") state.counts.normalPoints = (state.counts.normalPoints || 0) + delta;
    else state.earned += delta;
  }
  if (delta < 0 && time - state.first < 3 * DAY) delta /= 2;
  const next = Math.max(owner ? 20 : 0, Math.min(100, state.score + delta));
  if (DELTAS[signal] < 0 && DELTAS[signal] >= -6) state.smallLoss += state.score - next;
  state.band = nextBand(state.band, next);
  state.score = next;
  return state;
}

export function impressionSignal(text, recent, time, upset = false, windows = timeWindows()) {
  if (sincereApology(text)) return "apology";
  if (REAL_HELP_RE.test(text) && !JOKE_RE.test(text)) return "help";
  if (EFFORT_PRAISE_RE.test(text) && !JOKE_RE.test(text)) return "praise";
  if (JOKE_RE.test(text)) return "normal";
  const lastMinutes = recent.filter((row) => time - row.at < 180_000);
  const fast = lastMinutes.filter((row) => time - row.at < 40_000).length;
  if (upset && LANDMINE_RE.test(text) && DOUBLES_RE.test(text)) return "doublesDown";
  if (fast === 8) return isDeepNight(time, windows) ? "night" : "spam";
  const key = normalizedText(text);
  if (HURRY_RE.test(text) && lastMinutes.filter((row) => row.hurry).length === 2) return "hurry";
  if (key.length >= 4 && /[?？]|怎么|为什么|什么|吗$/.test(text) && lastMinutes.filter((row) => row.key === key).length === 2) return "repeat";
  return key.length >= 2 && !HURRY_RE.test(text) ? "normal" : "";
}

export function advanceImpressionHistory(text, time, recent) {
  const active = recent.filter((row) => time - row.at < 180_000);
  if (JOKE_RE.test(text)) return active;
  return [...active, { at: time, key: normalizedText(text), hurry: HURRY_RE.test(text) }].slice(-12);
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
      return bond.applyImpression(msg.chatId, msg.userId, event.signal, event.at, { managed: true });
    }
    if (bond.harassment(text)) return null;
    for (const [key, rows] of recent) if (time - rows.at(-1)?.at >= 180_000) recent.delete(key);
    const history = recent.get(scope) || [];
    const signal = impressionSignal(text, history, time, relationship?.getAxes(msg.chatId, msg.userId)?.tailLeft > 0, timeWindows(api.config()));
    recent.set(scope, advanceImpressionHistory(text, time, history));
    return bond.applyImpression(msg.chatId, msg.userId, signal, time);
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
    const owner = api.isOwner(msg.userId);
    if (impressionPolicy(state.band, text, owner, random)) return base;
    return { reply: false, mode: "none", reason: "个人印象档暂不接话" };
  });
  api.on("prompt", (content, info) => {
    if (!Array.isArray(content) || info?.chat?.kind !== "group" || !info.queryText) return content;
    const uid = promptSpeaker(info);
    const chatId = String(info.chat.chatId);
    const scope = memberScope(chatId, uid, api.config().ownerQQ);
    if (!scope || api.isOwner(uid)) return content;
    const time = now();
    const state = bond.impressionView(chatId, uid, time);
    const intent = MESSAGES[NAMES[state.band]];
    if (!intent) return content;
    const tier = relationship?.resolveTier(uid, chatId, "", false, true) || "L0";
    const soft = ["L0", "L1"].includes(tier) || replyMode?.(info.chat, uid)?.filming;
    const replyTurn = relationship?.replyContext({ chatId, userText: info.queryText });
    const event = interactions?.forTurn(info, info.queryText);
    const owned = !event || ["ordinary", "impression"].includes(event.type);
    const allowJab = owned && state.band === 1 && !soft && replyTurn?.scope === scope && bond.takeImpressionJab(chatId, uid, time);
    if (allowJab) permission.set(replyTurn, true);
    const note = soft ? "保持表世界礼貌 短句 不毒舌" : allowJab ? "只回一句极短 可顶一句 不连骂" : intent;
    return [{ type: "text", text: "【本轮】" + note }, ...content];
  });
  api.on("reply", (text, info) => {
    const turn = relationship?.replyContext(info);
    if (!turn?.scope || !info?.chatId?.startsWith("group:")) return text;
    const uid = turn.scope.split(":").at(-1);
    if (api.isOwner(uid)) return text;
    const band = bond.impressionView(info.chatId, uid, now()).band;
    if (band > 1) return text;
    if (band === 1 && permission.get(turn) && /^[^\r\n]{1,20}$/u.test(text) && !/[|<>]/.test(text)) {
      permission.delete(turn);
      return text;
    }
    return band === 1 ? "嗯 知道了" : "嗯";
  });
  api.route("/impression/status", () => ({ ok: true, distribution: bond.impressionDistribution(now()),
    ...(interactions ? { harassmentEvents: interactions.harassmentCount() } : {}),
    ...(coldWar ? { coldWarEscalations: coldWar.escalationSummary() } : {}),
  }));
}
