import { createHash } from "node:crypto";
import { readObject, saveObject } from "./memory-scope.mjs";

// 桐乃「真性情冷战机制」(0 额外工具、防低俗骚扰刷屏、极度贴合高坂桐乃脾气)
// - 同一群友 10 分钟内连续发 2 次低俗/恶意骚扰词（或极端脏话），桐乃直接扔一句嫌弃并进入 5 分钟冷战不理他
// - 冷战期间只屏蔽该群友，完全不影响群里其他人正常聊天；对方发「对不起/错了/道歉」可提前傲娇原谅

const HARASS_RE = /日死你|草死你|超市你|操你|干死你|操死|母狗|骚货|发骚|舔脚|脱衣服|发裸照|给你草|草你|傻逼桐乃|sb桐乃|滚蛋吧你/i;
const APOLOGY_RE = /对不起|我错了|错了错了|抱歉|道歉|别生气|原谅我|饶了我|不敢了|赔罪/;
const REFUSES_APOLOGY_RE = /不(?:会|肯|想|需要)?道歉|拒绝道歉|道歉个[屁鬼]|凭什么.{0,8}道歉/;

const STRIKE_WINDOW_MS = 10 * 60_000;
const COLD_WAR_MS = 5 * 60_000;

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
  const flagLifetime = 30 * 24 * 3600_000;
  function prune(now) {
    for (const [id, mark] of Object.entries(globalFlags)) if (mark.at + flagLifetime <= now) delete globalFlags[id];
  }
  function markGlobal(uid, now) {
    prune(now);
    const key = createHash("sha256").update(uid).digest("hex");
    globalFlags[key] = { strikes: (globalFlags[key]?.strikes || 0) + 1, at: now };
    try { saveObject(flagFile, globalFlags); } catch { api.log.warn("[cold-war] 全局标记保存失败"); }
  }
  const strikes = new Map(); // `${chatId}:${uid}` -> [ts, ...]
  const coldUntil = new Map(); // `${chatId}:${uid}` -> ts
  const stats = { coldWarsTriggered: 0, forgivenEarly: 0, ignoredWhileCold: 0 };

  function keyOf(chatId, uid) {
    return `${chatId}:${uid}`;
  }

  function isCold(chatId, uid) {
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
    if (interactions && (msg.atOthers || REFUSES_APOLOGY_RE.test(text))) return false;
    return msg.kind === "group" && isCold(String(msg.chatId), String(msg.userId)) &&
      APOLOGY_RE.test(text) && (msg.mentioned || /桐乃/.test(text));
  }

  // 1. Detect harassment strikes & apologies in group chats (never lock out owner in private chat)
  api.on("message", async (msg) => {
    if (!msg || !msg.chatId || !msg.userId) return false;
    const chatId = String(msg.chatId);
    const uid = String(msg.userId);
    const text = String(msg.text || msg.wakeText || "").replace(/^@\S+\s*/, "").trim();
    if (!text) return false;

    const event = interactions?.forMessage(msg);
    const harassment = interactions ? interactions.take(event, "harassment") : isHarassment(text);
    if (harassment) markGlobal(uid, event?.at ?? clock());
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
      stats.ignoredWhileCold++;
      return { reply: false, mode: "none", reason: "正在对该群友冷战中，不予理睬" };
    }
    return base;
  });

  api.route("/cold-war/status", () => {
    const now = clock();
    const active = [];
    for (const [k, until] of coldUntil) {
      if (until > now) active.push({ key: k, remainSec: Math.round((until - now) / 1000) });
    }
    prune(now);
    return { ok: true, active, globalFlags: Object.keys(globalFlags).length, ...stats };
  });
  return { canForgive };
}
