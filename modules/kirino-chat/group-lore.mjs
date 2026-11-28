// 桐乃「群聊日报 → 本群长期记忆」自动沉淀闭环 (严格按群隔离，绝不跨群串消息！)
// 读取 group-daily v2 自动写入的本群近 7 天纪事 (chronicle.json)，在群聊中轻量注入最近 3 天核心事件与老梗。

import { existsSync, readFileSync } from "node:fs";

const CHRONICLE_FILE = "/home/ubuntu/.dsh/plugins-data/aurabot/modules-data/group-daily/chronicle.json";

function loadChronicle() {
  try {
    if (!existsSync(CHRONICLE_FILE)) return {};
    const d = JSON.parse(readFileSync(CHRONICLE_FILE, "utf8"));
    return d && typeof d === "object" ? d : {};
  } catch {
    return {};
  }
}

export function registerGroupLore(api) {
  let cache = {};
  let cacheAt = 0;

  function getGroupEntries(gid) {
    const now = Date.now();
    if (now - cacheAt > 30_000) {
      cache = loadChronicle();
      cacheAt = now;
    }
    const arr = cache[String(gid)];
    return Array.isArray(arr) ? arr : [];
  }

  const LORE_TIME_RE = /昨天|前天|前几天|最近|那天|上次|日报|纪事|还记得/;
  api.on("prompt", (content, info) => {
    if (!Array.isArray(content) || !info?.chat || info.chat.kind !== "group") return content;
    const gid = String(info.chat.groupId || String(info.chat.chatId || "").replace(/^group:/, ""));
    if (!gid) return content;
    const recent = getGroupEntries(gid).slice(-3);
    if (!recent.length) return content;

    const uText = content
      .filter((c) => c?.type === "text" && typeof c.text === "string")
      .flatMap((c) => c.text.split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("【")))
      .slice(-3)
      .join(" ");
    if (uText.length < 2) return content;

    let matched = [];
    if (LORE_TIME_RE.test(uText)) {
      matched = recent.slice(-2);
    } else {
      const cleanU = uText.replace(/[^\u4e00-\u9fffA-Za-z0-9]/g, "").toLowerCase();
      if (cleanU.length >= 2) {
        matched = recent.filter((e) => {
          const hay = `${e.headline || ""} ${(e.topTopics || []).join(" ")} ${e.topQuote || ""}`
            .replace(/[^\u4e00-\u9fffA-Za-z0-9]/g, "").toLowerCase();
          for (let i = 0; i <= cleanU.length - 2; i++) {
            if (hay.includes(cleanU.slice(i, i + 2))) return true;
          }
          return false;
        }).slice(-2);
      }
    }
    if (!matched.length) return content;

    const parts = matched.map((e) => {
      const topics = (e.topTopics || []).slice(0, 2).join("；");
      return `[${e.date}] ${e.headline || ""}${topics ? `(${topics})` : ""}`;
    });
    return [{ type: "text", text: `【本群近日纪事】${parts.join(" / ").slice(0, 150)}` }, ...content];
  });

  api.route("/group-lore/status", () => {
    const all = loadChronicle();
    const summary = {};
    for (const [gid, arr] of Object.entries(all)) {
      summary[gid] = Array.isArray(arr) ? arr.map((e) => ({ date: e.date, headline: e.headline, topics: e.topTopics })) : [];
    }
    return { ok: true, groupsTracked: Object.keys(summary).length, chronicles: summary };
  });
}
