// 高坂桐乃海马体情景记忆引擎 (HippoRAG 2-Hop PPR 联想扩散 + Generative Agents 重要度/防复读冷却 + BAAI/bge-m3)
// - 将正作 1–12 卷蒸馏的 ~170 段「第一人称亲身回忆」织成实体↔情景二分图
// - 每次聊天毫秒级完成「向量语义检索 + 实体共现 2 跳扩散联想 + 重要度加权 + 2小时防复读冷却」
// - 严格隐私分级：L0 陌生人绝不唤醒宅/私人回忆；L2 群聊仅唤醒 general 回忆，绝不泄露 L3 哥哥私密回忆！
// - 0 额外 LLM 工具；平时闲聊无高相关性时 0 字注入，命中时仅注入 Top 1–2 段最鲜活回忆（~130 字）！

import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { embedQuery as sharedEmbedQuery } from "./lorebook.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const SF_CFG_PATH = "/home/ubuntu/.dsh/plugins-data/aurabot/local/siliconflow-tts.json";
const EPISODES_PATH = join(HERE, "kirino-episodes.json");
const INDEX_PATH = "/home/ubuntu/.dsh/plugins-data/aurabot/modules-data/kirino-chat/hippo-index.json";
const EMBED_MODEL = "BAAI/bge-m3";

const MIN_RECALL_SCORE = 0.46;
const REFRACTORY_MS = 90 * 60_000; // 2 hours anti-repetition suppression per chat
const MAX_RECALLED = 2;

// Colloquial QQ slang -> Vol 1-12 canonical entity aliases so everyday chat naturally triggers lived memories!
const COLLOQUIAL_ALIAS_RULES = [
  { re: /熬夜|通宵|肝游戏|偷玩|妹游|galgame|推gal/i, ents: ["妹系游戏", "和妹妹谈恋爱吧", "真妹大歼", "暗格"] },
  { re: /被发现|抓包|搜房间|藏东西|我爸|老爸|老爹|管得严/i, ents: ["高坂大介", "人生咨询", "暗格", "美少女游戏"] },
  { re: /漫展|摆摊|同人展|同人本|出cos|cosplay|本子/i, ents: ["夏漫展", "Comiket", "黑猫", "沙织"] },
  { re: /写小说|赶稿|卡文|轻小说|投稿|编辑|笔名|黑历史|动画化/i, ents: ["妹☆空", "理乃", "小Fete", "熊谷龙之介"] },
  { re: /模特|拍摄|杂志|穿搭|原宿|涉谷|逛街|衣服/i, ents: ["读者模特", "绫濑", "新垣绫濑"] },
  { re: /吵架|绝交|和好|中二|夜魔|神猫|五更/i, ents: ["黑猫", "五更琉璃", "MASCHERA"] },
  { re: /梅露露|手办|秋叶原|谷子|周边|限定|克拉拉/i, ents: ["梅露露", "星尘☆小魔女梅露露", "秋叶原", "沙织"] },
  { re: /田径|跑步|比赛|留学|美国|训练|天才/i, ents: ["田径", "留学", "莉娅"] },
  { re: /老哥|哥哥|兄贵|人生咨询|吵架了|帮忙/i, ents: ["老哥", "高坂京介", "人生咨询"] },
];

const EMO_CN = {
  proud: "得意",
  angry: "气鼓鼓",
  shy: "有点害羞",
  touched: "嘴硬心软",
  embarrassed: "有点窘",
  nostalgic: "有点怀念",
  frustrated: "有点不甘",
};

function getSfKey() {
  try {
    if (!existsSync(SF_CFG_PATH)) return "";
    return String(JSON.parse(readFileSync(SF_CFG_PATH, "utf8")).apiKey || "").trim();
  } catch { return ""; }
}

function cosine(a, b) {
  if (!a || !b || a.length !== b.length) return 0;
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return na && nb ? dot / (Math.sqrt(na) * Math.sqrt(nb)) : 0;
}

export function registerHippocampus(api, { allowTier } = {}) {
  let episodes = [];
  let epById = new Map();
  let entityToEps = {};
  let vectors = {};
  const queryVecCache = new Map(); // text -> { ts, vec }
  const recentRecalled = new Map(); // chatId -> Map(epId -> ts)
  const stats = { queries: 0, hits: 0, multiHopBoosts: 0 };

  function loadBank() {
    try {
      if (existsSync(EPISODES_PATH)) {
        episodes = JSON.parse(readFileSync(EPISODES_PATH, "utf8")) || [];
        epById = new Map(episodes.map((e) => [e.id, e]));
      }
      if (existsSync(INDEX_PATH)) {
        const idx = JSON.parse(readFileSync(INDEX_PATH, "utf8")) || {};
        entityToEps = idx.entityToEps || {};
        vectors = idx.vectors || {};
      }
      api.log.info(`[hippo] 海马体记忆库就绪: ${episodes.length} 段第一人称回忆, ${Object.keys(entityToEps).length} 个联想实体`);
    } catch (err) {
      api.log.warn(`[hippo] 加载失败: ${err.message}`);
    }
  }

  loadBank();

  async function embedQuery(text) {
    const key = String(text || "").trim().slice(0, 160);
    if (key.length < 3) return null;
    const cached = queryVecCache.get(key);
    if (cached && Date.now() - cached.ts < 300_000) return cached.vec;
    const apiKey = getSfKey();
    if (!apiKey) return null;
    try {
      const res = await fetch("https://api.siliconflow.cn/v1/embeddings", {
        method: "POST",
        headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({ model: EMBED_MODEL, input: [key] }),
        signal: AbortSignal.timeout(2200),
      });
      if (!res.ok) return null;
      const vec = (await res.json())?.data?.[0]?.embedding;
      if (!Array.isArray(vec)) return null;
      if (queryVecCache.size >= 120) queryVecCache.delete(queryVecCache.keys().next().value);
      queryVecCache.set(key, { ts: Date.now(), vec });
      return vec;
    } catch {
      return null;
    }
  }

  // HippoRAG 2-Hop Personalized PageRank Spreading Activation + Generative Agents Composite Scoring
  async function recallAssociative(queryText, { chatId = "", allowBrotherPrivate = false, recordUsage = true } = {}) {
    if (!episodes.length) return [];
    const q = String(queryText || "").trim();
    if (q.length < 3) return [];
    stats.queries++;

    const eligible = episodes.filter((e) => allowBrotherPrivate || e.scope !== "private_brother");
    if (!eligible.length) return [];

    // 1. Direct vector similarity seed
    const qVec = await sharedEmbedQuery(q);
    const vecScore = new Map();
    if (qVec) {
      for (const ep of eligible) {
        const v = vectors[ep.id];
        if (v) vecScore.set(ep.id, Math.max(0, cosine(qVec, v)));
      }
    }

    // 2. Direct entity activation seed (IDF-weighted so rare specific entities like "夏漫展"/"小Fete" shine!)
    const entityAct = new Map();
    const totalEps = Math.max(1, episodes.length);
    const qLow = q.toLowerCase();
    for (const [ent, epIds] of Object.entries(entityToEps)) {
      if (ent.length >= 2 && qLow.includes(ent.toLowerCase())) {
        const idf = Math.log(1 + totalEps / Math.max(1, epIds.length));
        entityAct.set(ent, (entityAct.get(ent) || 0) + idf);
      }
    }
    // Colloquial alias bridge -> boost matching canonical entities
    for (const rule of COLLOQUIAL_ALIAS_RULES) {
      if (!rule.re.test(q)) continue;
      for (const aliasEnt of rule.ents) {
        const aLow = aliasEnt.toLowerCase();
        for (const [ent, epIds] of Object.entries(entityToEps)) {
          if (ent.toLowerCase().includes(aLow) || aLow.includes(ent.toLowerCase())) {
            const idf = Math.log(1 + totalEps / Math.max(1, epIds.length));
            entityAct.set(ent, (entityAct.get(ent) || 0) + 0.72 * idf);
          }
        }
      }
    }

    // 3. HippoRAG 2-Hop Spreading Activation:
    //    Hop 1: Top semantic episodes activate their entities (with damping 0.5)
    const topVecSeeds = [...vecScore.entries()]
      .filter(([, s]) => s >= 0.43)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 6);

    for (const [epId, sim] of topVecSeeds) {
      const ep = epById.get(epId);
      if (!ep) continue;
      for (const ent of ep.entities || []) {
        const deg = (entityToEps[ent] || []).length || 1;
        const idf = Math.log(1 + totalEps / deg);
        entityAct.set(ent, (entityAct.get(ent) || 0) + 0.5 * sim * idf);
      }
    }

    //    Hop 2: Activated entities spread energy back to ALL connected episodes!
    const pprRaw = new Map();
    let maxPpr = 0;
    for (const [ent, energy] of entityAct) {
      const linked = entityToEps[ent] || [];
      const share = energy / Math.sqrt(Math.max(1, linked.length));
      for (const epId of linked) {
        const next = (pprRaw.get(epId) || 0) + share;
        pprRaw.set(epId, next);
        if (next > maxPpr) maxPpr = next;
      }
    }

    // 4. Composite Generative Agents score + Refractory cooldown
    const now = Date.now();
    const chatRec = chatId ? recentRecalled.get(chatId) : null;
    const ranked = [];

    for (const ep of eligible) {
      const vs = vecScore.get(ep.id) || 0;
      const pprNorm = maxPpr > 0 ? (pprRaw.get(ep.id) || 0) / maxPpr : 0;
      const impNorm = (ep.importance || 7) / 10;

      // Require real semantic OR entity relevance (never fire solely on importance!)
      if (vs < 0.39 && pprNorm < 0.25) continue;

      let score = 0.58 * vs + 0.28 * pprNorm + 0.14 * impNorm;

      // Anti-repetition refractory suppression (recently told anecdote fades for 2h)
      const lastUsed = chatRec?.get(ep.id) || 0;
      if (lastUsed && now - lastUsed < REFRACTORY_MS) {
        score *= 0.35;
      }

      if (score >= MIN_RECALL_SCORE) {
        ranked.push({
          ep,
          score: Number(score.toFixed(3)),
          vecSim: Number(vs.toFixed(3)),
          pprNorm: Number(pprNorm.toFixed(3)),
          isMultiHop: vs < 0.52 && pprNorm >= 0.45,
        });
      }
    }

    ranked.sort((a, b) => b.score - a.score);
    const chosen = ranked.slice(0, MAX_RECALLED);

    if (chosen.length && recordUsage) {
      stats.hits++;
      if (chosen.some((x) => x.isMultiHop)) stats.multiHopBoosts++;
      if (chatId) {
        const m = recentRecalled.get(chatId) || new Map();
        for (const x of chosen) m.set(x.ep.id, now);
        recentRecalled.set(chatId, m);
      }
    }
    return chosen;
  }

  // Hook into prompt: inject Top 1-2 lived Kirino autobiographical memories naturally
  api.on("prompt", async (content, info) => {
    if (!Array.isArray(content) || !info?.chat || info.chat.kind === "system") return content;
    const chatId = String(info.chat.chatId || "");
    const senderId = String(info.senderId || info.chat.userId || "");
    const isOwner = api.isOwner(senderId);
    const isWhitelistedGroup = info.chat.kind === "group" && (api.config().allow?.groups || []).includes(String(info.chat.groupId || ""));

    // Privacy guard: NEVER recall secret otaku/brother autobiography for L0 strangers!
    if ((!isOwner && !isWhitelistedGroup) || (info.chat.kind === "group" && allowTier && !allowTier(info))) return content;

    const rawUserLines = content
      .filter((c) => c?.type === "text" && typeof c.text === "string")
      .flatMap((c) => c.text.split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("【")));
    const queryText = String(info.queryText || "").trim() || rawUserLines.slice(-3).join(" ").slice(-160);
    if (!queryText || queryText.length < 3) return content;

    const recalled = await recallAssociative(queryText, {
      chatId,
      allowBrotherPrivate: isOwner && info.chat.kind === "private",
      recordUsage: true,
    });
    if (!recalled.length) return content;

    const lines = recalled.map((r, i) => {
      const emo = EMO_CN[r.ep.emotion] || "往事";
      const feel = r.ep.innerFeeling ? `（心底想法：${r.ep.innerFeeling}）` : "";
      return `${i + 1}. [第${r.ep.vol}卷·${emo}] ${r.ep.memory}${feel}`;
    });
    const block = `【亲身往事回忆（仅你过去经历，非眼前群友；搭上话再顺口带一嘴，绝不背百科）】\n${lines.join("\n")}`;
    api.log.info(`[hippo] 唤醒原著回忆 (${chatId}): ${recalled.map((r) => `Vol.${r.ep.vol}:${r.ep.title}(${r.score})`).join(" | ")}`);
    return [{ type: "text", text: block }, ...content];
  });

  api.route("/hippo/status", () => ({
    ok: true,
    episodes: episodes.length,
    entities: Object.keys(entityToEps).length,
    vectorsLoaded: Object.keys(vectors).length,
    ...stats,
  }));

  api.route("/hippo/query", async (req) => {
    const q = api.core?.http?.query?.(req)?.q || "夏漫展陪黑猫摆摊";
    const priv = api.core?.http?.query?.(req)?.priv === "1";
    const res = await recallAssociative(q, { allowBrotherPrivate: priv, recordUsage: false });
    return {
      ok: true,
      query: q,
      results: res.map((r) => ({
        id: r.ep.id,
        vol: r.ep.vol,
        title: r.ep.title,
        score: r.score,
        vecSim: r.vecSim,
        pprNorm: r.pprNorm,
        multiHop: r.isMultiHop,
        entities: r.ep.entities,
        memory: r.ep.memory,
        innerFeeling: r.ep.innerFeeling,
      })),
    };
  });
}
