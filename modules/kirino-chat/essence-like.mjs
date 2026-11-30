// 桐乃群精华消息记忆 + QQ 资料卡互赞 (NapCat get_essence_msg_list + send_like)
// - 0 个额外 LLM 工具、严格按群隔离精华老梗、每人每天限赞 1 次防风控

import { gatewayExtensionsEnabled } from "./runtime.mjs";
import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync } from "node:fs";
import { dirname } from "node:path";

const REFRESH_MS = 24 * 3600_000;

function bjDateKey() {
  return new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
}

function extractEssenceText(item) {
  const parts = Array.isArray(item?.content) ? item.content : [];
  const texts = [];
  for (const p of parts) {
    if (p?.type === "text" && p.data?.text) texts.push(String(p.data.text).trim());
  }
  const joined = texts.join(" ").replace(/\s+/g, " ").trim();
  if (!joined || joined.length < 4) return "";
  const nick = String(item?.sender_nick || "群友").slice(0, 10);
  return `${nick}: ${joined.slice(0, 42)}`;
}

export function registerEssenceAndLike(api) {
  const essenceFile = api.dataDir("essence.json");
  const likeDayMap = new Map(); // `${day}:${uid}` -> true
  let essenceCache = {};
  const stats = { groupsSynced: 0, totalEssences: 0, likesSent: 0 };

  try {
    if (existsSync(essenceFile)) essenceCache = JSON.parse(readFileSync(essenceFile, "utf8")) || {};
  } catch { essenceCache = {}; }

  function saveEssence() {
    try {
      mkdirSync(dirname(essenceFile), { recursive: true });
      const tmp = essenceFile + ".tmp";
      writeFileSync(tmp, JSON.stringify(essenceCache, null, 2), "utf8");
      renameSync(tmp, essenceFile);
    } catch {}
  }

  async function syncAllGroupEssences() {
    if (!gatewayExtensionsEnabled(api)) return;
    const groups = api.config().allow?.groups || [];
    if (!groups.length) return;
    let synced = 0;
    let total = 0;
    for (const gid of groups) {
      try {
        const res = await api.onebot("get_essence_msg_list", { group_id: Number(gid) }, { timeoutMs: 6000 });
        const arr = Array.isArray(res) ? res : (Array.isArray(res?.data) ? res.data : []);
        const snippets = [];
        for (const it of arr.slice(0, 20)) {
          const line = extractEssenceText(it);
          if (line && !snippets.includes(line)) snippets.push(line);
          if (snippets.length >= 5) break;
        }
        essenceCache[String(gid)] = { at: Date.now(), items: snippets };
        synced++;
        total += snippets.length;
      } catch {}
    }
    stats.groupsSynced = synced;
    stats.totalEssences = total;
    saveEssence();
    api.log.info(`[essence] 已同步 ${synced} 个群的精华消息（共提取 ${total} 条老梗）`);
  }

  api.later(12_000, () => syncAllGroupEssences());
  api.every(REFRESH_MS, () => syncAllGroupEssences(), "同步群精华老梗");

  // 1. On-demand per-group essence highlights (0 chars when unrelated; injects only matching gems!)
  const ESS_TRIGGER_RE = /精华|镇群|名言|入典|老梗|圣经|语录/;
  api.on("prompt", (content, info) => {
    if (!gatewayExtensionsEnabled(api) || !Array.isArray(content) || !info?.chat || info.chat.kind !== "group") return content;
    const gid = String(info.chat.groupId || String(info.chat.chatId || "").replace(/^group:/, ""));
    const items = essenceCache[gid]?.items || [];
    if (!items.length) return content;
    const uText = content
      .filter((c) => c?.type === "text" && typeof c.text === "string")
      .flatMap((c) => c.text.split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("【")))
      .slice(-3)
      .join(" ");
    if (uText.length < 2) return content;
    let picked = [];
    if (ESS_TRIGGER_RE.test(uText)) {
      picked = items.slice(0, 3);
    } else {
      const cleanU = uText.replace(/[^\u4e00-\u9fffA-Za-z0-9]/g, "").toLowerCase();
      if (cleanU.length >= 2) {
        picked = items.filter((it) => {
          const ci = it.replace(/[^\u4e00-\u9fffA-Za-z0-9]/g, "").toLowerCase();
          for (let i = 0; i <= cleanU.length - 2; i++) {
            if (ci.includes(cleanU.slice(i, i + 2))) return true;
          }
          return false;
        }).slice(0, 2);
      }
    }
    if (!picked.length) return content;
    return [{ type: "text", text: `【本群精华】${picked.join("｜").slice(0, 140)}` }, ...content];
  });

  // 2. Direct QQ profile like command ("赞我" / "给我点赞" / "互赞")
  api.on("message", async (msg) => {
    if (!msg || !msg.chatId || !msg.userId) return false;
    const text = String(msg.text || msg.wakeText || "").replace(/^@\S+\s*/, "").trim();
    if (!/^[/／]?(?:赞我|给我点赞|点个赞|互赞|资料卡点赞)$/.test(text)) return false;

    const uid = String(msg.userId);
    const dk = `${bjDateKey()}:${uid}`;
    if (likeDayMap.has(dk)) {
      await api.reply(msg, "今天已经给你点过十个赞了 贪心鬼！(￣へ￣)");
      return true;
    }

    try {
      await api.onebot("send_like", { user_id: Number(uid), times: 10 }, { timeoutMs: 6000 });
      likeDayMap.set(dk, true);
      stats.likesSent++;
      const reply = api.isOwner(uid)
        ? "哼 顺手给你资料卡点了十个赞 别得意忘形哦 笨蛋哥 (¬_¬ )"
        : "切 顺手给你资料卡点了十个赞 别得意忘形哦 (¬_¬ )";
      await api.reply(msg, reply);
      api.log.info(`[send-like] 已为 ${uid} 点赞 10 次`);
    } catch (err) {
      const m = String(err?.message || err);
      if (/上限|already|limit|赞过/i.test(m)) {
        likeDayMap.set(dk, true);
        await api.reply(msg, "今天赞已经到上限啦 明天再说吧 (￣へ￣)");
      } else {
        await api.reply(msg, "咦 点赞没点上 可能是你资料卡权限限制或者没加好友哦 (´･_･`)");
      }
    }
    return true;
  });

  api.route("/essence-like/status", () => ({
    ok: true,
    ...stats,
    essenceCounts: Object.fromEntries(Object.entries(essenceCache).map(([g, v]) => [g, (v?.items || []).length])),
  }));

  api.route("/essence-like/sync", async () => {
    await syncAllGroupEssences();
    return { ok: true, ...stats };
  });
}
