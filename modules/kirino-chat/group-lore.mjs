// 桐乃「群聊日报 → 本群长期记忆」自动沉淀闭环 (严格按群隔离，绝不跨群串消息！)
// 读取 group-daily v2 自动写入的本群近 7 天纪事 (chronicle.json)，在群聊中轻量注入最近 3 天核心事件与老梗。

import { existsSync, readFileSync } from "node:fs";
import { groupScope } from "./memory-scope.mjs";
import { safeDisplayName } from "./profile-learner.mjs";

const CHRONICLE_FILE = "/home/ubuntu/.dsh/plugins-data/aurabot/modules-data/group-daily/chronicle.json";

function loadChronicle(file) {
  try {
    if (!existsSync(file)) return {};
    const d = JSON.parse(readFileSync(file, "utf8"));
    return d && typeof d === "object" ? d : {};
  } catch {
    return {};
  }
}

export function registerGroupLore(api, { file = CHRONICLE_FILE, nameFor } = {}) {
  let cache = {};
  let cacheAt = 0;

  function getGroupEntries(gid) {
    const now = Date.now();
    if (now - cacheAt > 30_000) {
      cache = loadChronicle(file);
      cacheAt = now;
    }
    const arr = cache[String(gid)] || cache[String(gid).replace(/^group:/, "")];
    return Array.isArray(arr) ? arr : [];
  }

  const LORE_TIME_RE = /昨天|前天|前几天|最近|那天|上次|日报|纪事|还记得/;
  function query(group, uText) {
    if (!groupScope(group)) return [];
    const recent = getGroupEntries(group).slice(-3);
    if (uText.length < 2) return [];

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
    if (!matched.length) return [];

    return matched.map((entry) => {
      const topics = (entry.topTopics || []).slice(0, 2).join("、");
      const actors = (entry.actors || []).map((uid) => {
        const known = nameFor?.(group, String(uid));
        return known === false ? "" : safeDisplayName(known || entry.actorNames?.[uid]);
      }).filter(Boolean).slice(0, 3);
      return [entry.headline, topics, actors.length ? "相关群友 " + actors.join("、") : ""].filter(Boolean).join("｜");
    });
  }

  api.route("/group-lore/status", () => {
    const all = loadChronicle(file);
    const summary = {};
    for (const [gid, arr] of Object.entries(all)) {
      summary[gid] = Array.isArray(arr) ? arr.map((e) => ({ date: e.date, headline: e.headline, topics: e.topTopics })) : [];
    }
    return { ok: true, groupsTracked: Object.keys(summary).length, chronicles: summary };
  });
  return { query, getGroupEntries };
}
