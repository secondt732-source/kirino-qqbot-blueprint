import { createHash } from "node:crypto";
import { DAY, groupScope, qqId, readObject, saveObject } from "./memory-scope.mjs";

// 桐乃「真性情冷战机制」(0 额外工具、防低俗骚扰刷屏、极度贴合高坂桐乃脾气)
// - 两次有效命中后进入冷战。账号状态跨群共享，按北京时间累计阶梯。
// - 冷战期间只屏蔽该账号，明确的道歉可提前结束当前一档。

const HARASS_RE = /日死你|草死你|超市你|操你|干死你|操死|母狗|骚货|发骚|舔脚|脱衣服|发裸照|给你草|草你|傻逼桐乃|sb桐乃|滚蛋吧你/i;
const APOLOGY_RE = /对不起|我错了|错了错了|抱歉|道歉|别生气|原谅我|饶了我|不敢了|赔罪/;
const REFUSES_APOLOGY_RE = /不(?:会|肯|想|需要)?道歉|拒绝道歉|道歉个[屁鬼]|凭什么.{0,8}道歉/;

const STRIKE_WINDOW_MS = 10 * 60_000;
const COLD_WAR_MS = 5 * 60_000;
const BEIJING_OFFSET = 8 * 3600_000;
const MAX_AUDIT_HISTORY = 90;
const idHash = (value) => createHash("sha256").update(String(value)).digest("hex");
const dayOf = (time) => Math.floor((time + BEIJING_OFFSET) / DAY);

function ladderSettings(cfg) {
  const settings = cfg.ext?.["kirino-chat"]?.coldWar || {};
  const seconds = (key, fallback, min = 1, max = DAY / 1000) => {
    const value = settings[key];
    return Number.isSafeInteger(value) && value >= min && value <= max ? value : fallback;
  };
  const firstSec = seconds("firstSec", 300);
  return { strikeWindowSec: seconds("strikeWindowSec", 600), firstSec,
    secondSec: Math.max(firstSec, seconds("secondSec", 1800)), ownerSec: seconds("ownerSec", 120),
  };
}

const BRUSH_OFF_LINES = [
  "烦死了 恶心人的话少说 五分钟内别跟我说话",
  "切 嘴这么欠 懒得理你了 自己凉快去吧",
  "恶心死了 离我远点 没道歉前别想我搭理你",
];

const FORGIVE_LINES = [
  "切 知道错就好 这次就勉强放过你 下不为例 哼",
  "哼 算你识相 以后再乱说话我可真不理你了",
];

export function isHarassment(text) {
  return HARASS_RE.test(String(text || ""));
}

export function registerColdWar(api, { interactions, clock = Date.now } = {}) {
  const flagFile = api.dataDir("cold-war-flags.json");
  const globalFlags = readObject(flagFile, {});
  const flagLifetime = 30 * DAY;
  const ladderEnabled = () => api.config().ext?.["kirino-chat"]?.coldWarLadderEnabled !== false;
  function prune(now) {
    for (const [id, mark] of Object.entries(globalFlags)) if (mark.at + flagLifetime <= now) delete globalFlags[id];
  }
  function persist() {
    try { saveObject(flagFile, globalFlags); } catch { api.log.warn("[cold-war] 全局标记保存失败"); }
  }
  function markGlobal(uid, now) {
    prune(now);
    const key = idHash(uid);
    const previous = globalFlags[key];
    const record = { ...previous, strikes: (previous?.strikes || 0) + 1, at: now };
    globalFlags[key] = record;
    return record;
  }
  const strikes = new Map(); // `${chatId}:${uid}` -> [ts, ...]
  const coldUntil = new Map(); // `${chatId}:${uid}` -> ts
  const running = new Map();
  const stats = { coldWarsTriggered: 0, forgivenEarly: 0, ignoredWhileCold: 0 };

  function keyOf(chatId, uid) {
    return `${chatId}:${uid}`;
  }

  function isCold(chatId, uid) {
    if (ladderEnabled()) return Boolean(groupScope(chatId) && globalFlags[idHash(uid)]?.ladder?.until > clock());
    const k = keyOf(chatId, uid);
    const until = coldUntil.get(k) || 0;
    if (!until) return false;
    if (clock() >= until) {
      coldUntil.delete(k);
      return false;
    }
    return true;
  }

  function canForgive(msg, text) {
    if ((interactions || ladderEnabled()) && (msg.atOthers || REFUSES_APOLOGY_RE.test(text))) return false;
    return msg.kind === "group" && isCold(String(msg.chatId), String(msg.userId)) &&
      APOLOGY_RE.test(text) && (msg.mentioned || /桐乃/.test(text));
  }

  async function verifiedOwnerTarget(msg, uid) {
    if (!api.isOwner(uid) || msg.atOthers) return false;
    if (msg.mentioned) return true;
    const id = Number(msg.replyId);
    const bot = qqId(msg.raw?.self_id || api.config().botQQ);
    if (!bot || !Number.isSafeInteger(id) || !id) return false;
    try {
      const response = await api.onebot("get_msg", { message_id: id }, { timeoutMs: 3000 });
      const quoted = response?.data || response;
      return quoted?.message_type === "group" && `group:${qqId(quoted.group_id)}` === msg.chatId &&
        qqId(quoted.sender?.user_id || quoted.user_id) === bot;
    } catch {
      return false;
    }
  }

  function whileActive(ladder, chatId) {
    const group = idHash(chatId).slice(0, 12);
    if ((ladder.groups || []).includes(group)) return false;
    ladder.groups = [...(ladder.groups || []), group];
    return true;
  }

  async function handleLadder(msg, uid, event, candidate, forgive) {
    const group = msg.kind === "group" && groupScope(msg.chatId);
    const now = clock();
    const key = idHash(uid);
    const policy = ladderSettings(api.config());
    const mid = String(msg.messageId || "");
    const messageKey = mid && mid !== "0" ? idHash(`${msg.chatId}:${mid}`) : "";
    const kept = candidate ? (globalFlags[key]?.recentHarassment || [])
      .filter((row) => now - row.at <= Math.max(300, policy.strikeWindowSec) * 1000) : [];
    if (candidate && messageKey && kept.some((row) => row.key === messageKey)) return { claimed: true };
    const harassment = candidate && (!interactions || interactions.take(event, "harassment"));
    const record = harassment ? markGlobal(uid, now) : globalFlags[key];
    if (harassment && messageKey) record.recentHarassment = [...kept, { key: messageKey, at: now }].slice(-MAX_AUDIT_HISTORY);
    const ladder = record?.ladder;
    if (!group) {
      if (harassment) persist();
      return { claimed: false };
    }
    if (ladder?.until > now) {
      if (forgive && (!interactions || interactions.take(event, "coldApology"))) {
        ladder.until = 0;
        ladder.hits = [];
        persist();
        stats.forgivenEarly++;
        return { claimed: true, line: FORGIVE_LINES[Math.floor(Math.random() * FORGIVE_LINES.length)], forgiven: true };
      }
      const addedGroup = whileActive(ladder, group);
      if (harassment || addedGroup) persist();
      if (msg.mentioned) stats.ignoredWhileCold++;
      return { claimed: Boolean(msg.mentioned) };
    }
    if (!harassment) return { claimed: false };

    const at = event?.at ?? now;
    const hits = (ladder?.hits || []).filter((hit) => at - hit.at <= policy.strikeWindowSec * 1000);
    if (hits.length === 0) {
      const ownerTarget = await verifiedOwnerTarget(msg, uid);
      record.ladder = { ...ladder, hits: [{ at, ownerTarget }] };
      persist();
      return { claimed: false };
    }

    const ownerException = hits.every((hit) => hit.ownerTarget) && await verifiedOwnerTarget(msg, uid);
    const start = clock();
    const day = dayOf(start);
    const level = ladder?.day === day ? Math.min(3, (ladder.level || 0) + 1) : 1;
    const untilMidnight = !ownerException && level === 3;
    const seconds = ownerException ? policy.ownerSec : level === 1 ? policy.firstSec : policy.secondSec;
    const until = untilMidnight ? ((day + 1) * DAY) - BEIJING_OFFSET : start + seconds * 1000;
    const last = { at: start, level, durationSec: Math.ceil((until - start) / 1000), ownerException };
    if (untilMidnight) last.untilMidnight = true;
    const trail = [...(ladder?.trail || []), last].slice(-MAX_AUDIT_HISTORY);
    const counts = { ...ladder?.counts, [level]: (ladder?.counts?.[level] || 0) + 1 };
    record.ladder = { day, level, until, hits: [], groups: [idHash(group).slice(0, 12)], trail, counts };
    persist();
    stats.coldWarsTriggered++;
    const duration = seconds % 60 === 0 ? `${seconds / 60} 分钟` : `${seconds} 秒`;
    const line = untilMidnight ? "今天先到这儿，明天再说。" : `先别跟我说话，${duration}后再聊。`;
    return { claimed: true, line, level };
  }

  // 1. Detect harassment strikes & apologies in group chats (never lock out owner in private chat)
  api.on("message", async (msg) => {
    if (!msg || !msg.chatId || !msg.userId) return false;
    const chatId = String(msg.chatId);
    const uid = String(msg.userId);
    const text = String(msg.text || msg.wakeText || "").replace(/^@\S+\s*/, "").trim();
    if (!text) return false;

    const event = interactions?.forMessage(msg);
    if (ladderEnabled()) {
      const candidate = interactions ? event?.type === "harassment" : isHarassment(text);
      const forgive = interactions ? event?.type === "coldApology" : canForgive(msg, text);
      const previous = running.get(uid) || Promise.resolve();
      const handle = previous.catch(() => {}).then(() => handleLadder(msg, uid, event, candidate, forgive));
      running.set(uid, handle);
      let result;
      try { result = await handle; } finally { if (running.get(uid) === handle) running.delete(uid); }
      if (result.line) {
        await api.reply(msg, result.line);
        api.log.info(result.forgiven ? "[cold-war] 道歉后解除冷战" : `[cold-war] 触发冷战第 ${result.level} 档`);
      }
      return result.claimed;
    }
    const harassment = interactions ? interactions.take(event, "harassment") : isHarassment(text);
    if (harassment) {
      markGlobal(uid, event?.at ?? clock());
      persist();
    }
    if (msg.kind !== "group") return false;
    const k = keyOf(chatId, uid);

    // If currently in cold war with this user: check if they apologize!
    if (isCold(chatId, uid)) {
      if (interactions ? interactions.take(event, "coldApology") : canForgive(msg, text)) {
        coldUntil.delete(k);
        strikes.delete(k);
        stats.forgivenEarly++;
        await api.reply(msg, FORGIVE_LINES[Math.floor(Math.random() * FORGIVE_LINES.length)]);
        api.log.info("[cold-war] 道歉后解除冷战");
        return true;
      }
      // Otherwise let group/decide silently ignore them (and if explicitly mentioned, intercept silently!)
      if (msg.mentioned) {
        stats.ignoredWhileCold++;
        return true;
      }
      return false;
    }

    // Track offensive harassment directed at Kirino or repeated in group
    if (!harassment) return false;
    const now = event?.at ?? clock();
    const arr = (strikes.get(k) || []).filter((t) => now - t <= STRIKE_WINDOW_MS);
    arr.push(now);
    strikes.set(k, arr);

    if (arr.length >= 2) {
      const dur = api.isOwner(uid) ? 2 * 60_000 : COLD_WAR_MS;
      coldUntil.set(k, now + dur);
      strikes.delete(k);
      stats.coldWarsTriggered++;
      await api.reply(msg, BRUSH_OFF_LINES[Math.floor(Math.random() * BRUSH_OFF_LINES.length)]);
      api.log.info(`[cold-war] 触发冷战 (${Math.round(dur / 60_000)}分钟)`);
      return true;
    }
    return false;
  });

  // 2. Enforce silent cold-shoulder during active cold-war window
  api.on("group/decide", (base, info) => {
    const msg = info?.msg;
    if (!msg || !msg.chatId || !msg.userId) return base;
    if (isCold(String(msg.chatId), String(msg.userId))) {
      if (ladderEnabled() && whileActive(globalFlags[idHash(msg.userId)].ladder, msg.chatId)) persist();
      stats.ignoredWhileCold++;
      return { reply: false, mode: "none", reason: "正在对该群友冷战中，不予理睬" };
    }
    return base;
  });

  function escalationSummary() {
    const levels = { 1: 0, 2: 0, 3: 0 };
    const trail = [];
    const cutoff = clock() - flagLifetime;
    for (const record of Object.values(globalFlags)) {
      if (record.at <= cutoff || !record.ladder) continue;
      for (const level of [1, 2, 3]) levels[level] += record.ladder.counts?.[level] || 0;
      for (const event of record.ladder.trail || []) {
        if (event.at <= cutoff) continue;
        const { at, level, durationSec, ownerException, untilMidnight } = event;
        trail.push({ at, level, durationSec, ownerException: ownerException === true,
          ...(untilMidnight ? { untilMidnight: true } : {}),
        });
      }
    }
    return { levels, recent: trail.sort((a, b) => b.at - a.at).slice(0, 20) };
  }

  api.route("/cold-war/status", () => {
    const now = clock();
    const active = [];
    const groups = {};
    const shared = ladderEnabled();
    if (shared) {
      for (const [key, record] of Object.entries(globalFlags)) {
        const ladder = record.ladder;
        if (!(ladder?.until > now)) continue;
        active.push({ key: key.slice(0, 12), remainSec: Math.ceil((ladder.until - now) / 1000), level: ladder.level });
        for (const group of ladder.groups || []) groups[group] = (groups[group] || 0) + 1;
      }
    } else {
      for (const [key, until] of coldUntil) {
        if (until > now) active.push({ key: idHash(key).slice(0, 12), remainSec: Math.ceil((until - now) / 1000) });
      }
    }
    prune(now);
    return { ok: true, active, groups, shared, settings: ladderSettings(api.config()),
      globalFlags: Object.keys(globalFlags).length, ...stats, escalations: escalationSummary(),
    };
  });
  return { canForgive, escalationSummary };
}
