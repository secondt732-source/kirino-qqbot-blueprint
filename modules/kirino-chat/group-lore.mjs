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

  api.context(({ chat }) => {
    if (!chat || chat.kind !== "group") return "";
    const gid = String(chat.groupId || String(chat.chatId || "").replace(/^group:/, ""));
    if (!gid) return "";
    const recent = getGroupEntries(gid).slice(-3);
    if (!recent.length) return "";

    const parts = recent.map((e) => {
      const topics = (e.topTopics || []).slice(0, 2).join("；");
      const quote = e.topQuote ? `｜金句:${e.topQuote}` : "";
      return `[${e.date}] ${e.headline || ""}${topics ? `(${topics})` : ""}${quote}`;
    });
    const line = parts.join(" / ").slice(0, 240);
    return `【本群近日老梗纪事（仅限本群记忆，聊到相关人或事可自然接梗，绝不生硬复述）】${line}`;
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
