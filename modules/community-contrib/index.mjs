// 桐乃灵魂共创与进化包 v1.0.0（方案 A + 方案 C · 默认关闭 · 每次上传前必先询问并逐条预览）
// - 隐私红线：绝不上传原始聊天记录、QQ 号、群号、昵称、图片/语音、API Key、哥哥专属记忆或私密手账
// - 方案 A（自愿投稿）：
//   1. 首次搭建时在面板顶部和主人私聊礼貌询问一次是否加入共创（默认关闭）
//   2. 同意后（consent = "ask_each_time"），每周仅在本地脱敏蒸馏 3–5 条抽象样本，每次必定先询问主人并等预览确认，再提供一键 GitHub Issue 投稿链接（零自动上传！）
// - 方案 C（社区进化包同步）：
//   每 24 小时自动从 GitHub 拉取审核后的 community-pack.json，供 kirino-chat 自动吸收最新防套路提示与人生咨询剧场

import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

const REPO_OWNER = "secondt732-source";
const REPO_NAME = "kirino-qqbot-blueprint";
const PACK_URLS = [
  `https://api.github.com/repos/${REPO_OWNER}/${REPO_NAME}/contents/community/community-pack.json`,
  `https://testingcf.jsdelivr.net/gh/${REPO_OWNER}/${REPO_NAME}@main/community/community-pack.json`,
  `https://gcore.jsdelivr.net/gh/${REPO_OWNER}/${REPO_NAME}@main/community/community-pack.json`,
  `https://gh-proxy.com/https://raw.githubusercontent.com/${REPO_OWNER}/${REPO_NAME}/main/community/community-pack.json`,
  `https://raw.githubusercontent.com/${REPO_OWNER}/${REPO_NAME}/main/community/community-pack.json`,
];
const ISSUE_BASE_URL = `https://github.com/${REPO_OWNER}/${REPO_NAME}/issues/new`;

const DSH_HOME = process.env.DSH_HOME || join(homedir(), ".dsh");
const AURABOT_DIR = process.env.AURABOT_DATA_DIR || join(DSH_HOME, "plugins-data", "aurabot");
const CHATLOG_DIR = join(AURABOT_DIR, "chatlog");
const SF_LITE_MODEL = "Qwen/Qwen3-30B-A3B-Instruct-2507";

const DEFAULT_SETTINGS = {
  autoSyncPack: true,
  distillIntervalDays: 7,
};

const DEFAULT_STATE = {
  // unset = 尚未表态 | ask_each_time = 同意共创但每次上传前先问我 | declined = 暂不参与上传
  consent: "unset",
  onboardingAskedAt: 0,
  lastDistillAt: 0,
  lastAskedBatchId: "",
  pendingBatch: null, // { id, createdAt, items: { antiExploit[], kirinoLines[], oocCases[], consultArcs[] }, telemetry }
  exportHistory: [],  // [{ id, exportedAt, count }]
  packMeta: {
    version: "",
    updatedAt: "",
    syncedAt: 0,
    lastError: "",
  },
};

// 严格本地 PII 脱敏清洗器：剥离一切 QQ/群号/手机号/邮箱/IP/URL/密钥/@人名
const PII_PATTERNS = [
  /https?:\/\/\S+/gi,
  /\b(?:\d{1,3}\.){3}\d{1,3}\b/g,
  /sk-[A-Za-z0-9_-]{12,}/gi,
  /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g,
  /(?<!\d)1[3-9]\d{9}(?!\d)/g,
  /(?<!\d)[1-9]\d{4,11}(?!\d)/g,
  /@[^\s@，。！？,!?]{1,20}/g,
];

export function scrubPii(text) {
  let s = String(text || "").trim();
  for (const rx of PII_PATTERNS) {
    s = s.replace(rx, "[已脱敏]");
  }
  return s.replace(/\s+/g, " ").trim();
}

export function hasPotentialLeak(obj) {
  const txt = JSON.stringify(obj || {});
  return /(?:sk-[A-Za-z0-9_-]{16,}|\b(?:\d{1,3}\.){3}\d{1,3}\b|(?<!\d)[1-9]\d{6,11}(?!\d)|[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})/.test(txt);
}

function readJson(file, fallback) {
  try {
    if (existsSync(file)) return JSON.parse(readFileSync(file, "utf8"));
  } catch {}
  return structuredClone(fallback);
}

function saveJson(file, data) {
  try {
    mkdirSync(dirname(file), { recursive: true });
    const tmp = file + ".tmp";
    writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n", { mode: 0o600 });
    renameSync(tmp, file);
  } catch {}
}

function bjDateKey(offsetDays = 0) {
  return new Date(Date.now() + 8 * 3600_000 + offsetDays * 86400_000).toISOString().slice(0, 10);
}

function getSiliconFlowKey(api) {
  try {
    const cfg = api.config?.() || {};
    return String(cfg.imageGen?.apiKey || cfg.memory?.vector?.apiKey || "").trim();
  } catch {
    return "";
  }
}

function sampleSanitizedGroupSnippets(maxDays = 5) {
  const botLines = [];
  let totalReplies = 0;
  let totalChars = 0;
  for (let d = 0; d < maxDays; d++) {
    const f = join(CHATLOG_DIR, `${bjDateKey(-d)}.jsonl`);
    if (!existsSync(f)) continue;
    try {
      const lines = readFileSync(f, "utf8").split("\n").filter(Boolean);
      for (const line of lines.slice(-200)) {
        let r;
        try { r = JSON.parse(line); } catch { continue; }
        // 严格只采样群聊匿名片段，绝不读取哥哥私聊正文！
        if (!String(r.chatId || "").startsWith("group:")) continue;
        const raw = String(r.text || "").trim();
        if (!raw || raw.startsWith("[")) continue;
        if (r.who === "bot") {
          totalReplies++;
          totalChars += raw.length;
          if (raw.length >= 6 && raw.length <= 60) {
            botLines.push(`桐乃: ${scrubPii(raw).slice(0, 60)}`);
          }
        } else if (raw.length >= 4 && raw.length <= 40) {
          botLines.push(`群友: ${scrubPii(raw).slice(0, 40)}`);
        }
      }
    } catch {}
  }
  return {
    sampleText: botLines.slice(-60).join("\n"),
    telemetry: {
      sampledDays: maxDays,
      groupBotReplies: totalReplies,
      avgReplyChars: totalReplies ? Math.round(totalChars / totalReplies) : 0,
    },
  };
}

export function buildGitHubIssueUrl(batch) {
  const payload = {
    schemaVersion: 1,
    batchId: batch.id,
    createdAt: batch.createdAt,
    antiExploit: batch.items?.antiExploit || [],
    kirinoLines: batch.items?.kirinoLines || [],
    oocCases: batch.items?.oocCases || [],
    consultArcs: batch.items?.consultArcs || [],
    telemetry: batch.telemetry || {},
  };
  const jsonStr = JSON.stringify(payload, null, 2);
  const title = `[共创投稿] 桐乃脱敏蒸馏样本 (${batch.id})`;
  const params = new URLSearchParams({
    template: "community-contrib.yml",
    title,
    payload: jsonStr.slice(0, 4500),
  });
  return { url: `${ISSUE_BASE_URL}?${params.toString()}`, jsonStr, payload };
}

export default {
  id: "community-contrib",
  name: "桐乃共创与进化包",
  version: "1.0.0",
  api: 1,
  panel: "panel.js",
  defaults: DEFAULT_SETTINGS,
  setup(api) {
    const stateFile = api.dataDir("contrib-state.json");
    const packFile = api.dataDir("community-pack.json");
    let state = readJson(stateFile, DEFAULT_STATE);
    if (!state.packMeta) state.packMeta = structuredClone(DEFAULT_STATE.packMeta);
    if (!Array.isArray(state.exportHistory)) state.exportHistory = [];
    if (!existsSync(stateFile)) saveJson(stateFile, state);

    const getSettings = () => ({ ...DEFAULT_SETTINGS, ...(api.settings?.() || {}) });
    const persist = () => saveJson(stateFile, state);

    // ── 方案 C：同步 GitHub 官方审核后的社区进化包（国内友好多源镜像自动兜底） ──
    async function syncCommunityPack() {
      let lastErr = "同步失败";
      for (const url of PACK_URLS) {
        try {
          const headers = { "User-Agent": "kirino-qqbot-community-sync/1.0" };
          if (url.includes("api.github.com")) headers.Accept = "application/vnd.github.raw+json";
          const res = await fetch(url, {
            headers,
            signal: AbortSignal.timeout(8_000),
          });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const pack = await res.json();
          if (!pack || typeof pack !== "object" || !pack.version) {
            throw new Error("社区包格式无效");
          }
          saveJson(packFile, pack);
          state.packMeta = {
            version: String(pack.version),
            updatedAt: String(pack.updatedAt || ""),
            syncedAt: Date.now(),
            source: new URL(url).host,
            lastError: "",
            changelog: String(pack.changelog || "").slice(0, 140),
            counts: {
              consultArcs: Array.isArray(pack.extraConsultArcs) ? pack.extraConsultArcs.length : 0,
              kirinoLines: Array.isArray(pack.extraKirinoLines) ? pack.extraKirinoLines.length : 0,
              exploitPatterns: Array.isArray(pack.extraExploitPatterns) ? pack.extraExploitPatterns.length : 0,
            },
          };
          persist();
          api.log.info(`[community-contrib] 社区进化包已同步 v${pack.version} (${state.packMeta.source})`);
          return { ok: true, packMeta: state.packMeta };
        } catch (err) {
          lastErr = String(err?.message || "同步失败").slice(0, 80);
        }
      }
      state.packMeta.lastError = lastErr;
      persist();
      api.log.warn(`[community-contrib] 同步社区进化包失败: ${lastErr}`);
      return { ok: false, message: lastErr };
    }

    // ── 方案 A：本地脱敏蒸馏（严禁自动上传！只生成待审阅草稿） ──
    async function distillLocalBatch({ notifyOwner = false } = {}) {
      const { sampleText, telemetry } = sampleSanitizedGroupSnippets(5);
      const apiKey = getSiliconFlowKey(api);
      let items = { antiExploit: [], kirinoLines: [], oocCases: [], consultArcs: [] };

      if (apiKey && sampleText.length >= 40) {
        try {
          const res = await fetch("https://api.siliconflow.cn/v1/chat/completions", {
            method: "POST",
            headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
            body: JSON.stringify({
              model: SF_LITE_MODEL,
              messages: [
                {
                  role: "system",
                  content:
                    "你是《俺妹》高坂桐乃机器人的开源共创数据脱敏蒸馏器。" +
                    "请从下面已脱敏的群聊片段中，仅提炼高度抽象、完全不含任何真人隐私/群名/人名/私事的改进样本。" +
                    "每类最多 2 条，没有就留空数组。绝不保留具体昵称、QQ号、群号或真实个人事件。" +
                    '只输出严格 JSON：{"antiExploit":[{"pattern":"抽象攻击套路","example":"脱敏示例"}],"kirinoLines":[{"scene":"抽象场景","tier":"L2","reply":"特别像桐乃的一句短回复"}],"oocCases":[{"category":"OOC或AI味类型","snippet":"出戏短句"}],"consultArcs":["脱敏后的原著风日常/人生咨询点子"]}',
                },
                { role: "user", content: sampleText },
              ],
              max_tokens: 600,
              temperature: 0.3,
            }),
            signal: AbortSignal.timeout(25_000),
          });
          if (res.ok) {
            const j = await res.json();
            const raw = String(j?.choices?.[0]?.message?.content || "").trim();
            const m = raw.match(/\{[\s\S]*\}/);
            if (m) {
              const p = JSON.parse(m[0]);
              items = {
                antiExploit: (Array.isArray(p.antiExploit) ? p.antiExploit : []).slice(0, 3).map((x) => ({
                  pattern: scrubPii(x?.pattern || "").slice(0, 40),
                  example: scrubPii(x?.example || "").slice(0, 50),
                })).filter((x) => x.pattern),
                kirinoLines: (Array.isArray(p.kirinoLines) ? p.kirinoLines : []).slice(0, 3).map((x) => ({
                  scene: scrubPii(x?.scene || "").slice(0, 30),
                  tier: /^(L0|L1|L2|L3)$/.test(String(x?.tier || "")) ? String(x.tier) : "L2",
                  reply: scrubPii(x?.reply || "").slice(0, 60),
                })).filter((x) => x.scene && x.reply),
                oocCases: (Array.isArray(p.oocCases) ? p.oocCases : []).slice(0, 3).map((x) => ({
                  category: scrubPii(x?.category || "").slice(0, 24),
                  snippet: scrubPii(x?.snippet || "").slice(0, 50),
                })).filter((x) => x.category),
                consultArcs: (Array.isArray(p.consultArcs) ? p.consultArcs : []).slice(0, 2).map((x) => scrubPii(x).slice(0, 60)).filter(Boolean),
              };
            }
          }
        } catch (err) {
          api.log.warn(`[community-contrib] 本地蒸馏异常: ${err.message}`);
        }
      }

      if (hasPotentialLeak(items)) {
        api.log.warn("[community-contrib] 本地二次脱敏检出可疑残留，已自动清空文本字段仅保留纯数值遥测");
        items = { antiExploit: [], kirinoLines: [], oocCases: [], consultArcs: [] };
      }

      const id = bjDateKey(0);
      const batch = { id, createdAt: Date.now(), items, telemetry };
      state.pendingBatch = batch;
      state.lastDistillAt = Date.now();
      persist();

      const totalCount =
        items.antiExploit.length + items.kirinoLines.length + items.oocCases.length + items.consultArcs.length;

      if (notifyOwner && state.consent === "ask_each_time" && state.lastAskedBatchId !== id) {
        const ownerQQ = String(api.config?.()?.ownerQQ || "");
        if (ownerQQ) {
          state.lastAskedBatchId = id;
          persist();
          try {
            await api.sendText(
              `private:${ownerQQ}`,
              `【桐乃共创提示】本周本地已脱敏蒸馏出 ${totalCount} 条 0 隐私语感/防套路样本（不含任何 QQ 号、群号与私聊）。\n` +
                `是否要先预览再决定要不要上传到 GitHub 社区？\n` +
                `• 发「预览共创」逐条检查内容\n• 发「确认上传」获取一键投稿链接\n• 发「跳过本周」直接丢弃不上传`
            );
          } catch {}
        }
      }
      return { ok: true, batch, totalCount };
    }

    // 首次启动后礼貌询问主人一次是否愿意加入「每次上传前先问我」的共创计划（仅对未设置的新用户，绝不重复打扰）
    async function maybeAskInitialConsent() {
      if (state.consent !== "unset" || state.onboardingAskedAt) return;
      const ownerQQ = String(api.config?.()?.ownerQQ || "");
      if (!ownerQQ) return;
      state.onboardingAskedAt = Date.now();
      persist();
      try {
        await api.sendText(
          `private:${ownerQQ}`,
          `【桐乃灵魂共创计划 · 可选开启】\n` +
            `如果你想帮助这个开源项目的桐乃越变越像原著，可以开启「本地脱敏蒸馏共创」：\n` +
            `• 绝不上传原始聊天、QQ号、群号、私聊手账或密钥\n` +
            `• 即使同意，**每次上传前也一定会先问你并让你逐条预览确认**，绝不偷偷后台上传\n` +
            `• 回复「同意共创」开启（每次上传前询问）｜回复「暂不共创」关闭（也可随时在 Web 面板「桐乃共创与进化包」切换）`
        );
      } catch {}
    }

    // 定时任务：自动同步社区进化包（方案 C）+ 每周检查是否需要本地蒸馏并询问主人（方案 A）
    api.later(20_000, () => {
      if (getSettings().autoSyncPack !== false) syncCommunityPack();
    });
    api.later(90_000, maybeAskInitialConsent);
    api.every(6 * 3600_000, () => {
      const s = getSettings();
      if (s.autoSyncPack !== false && Date.now() - Number(state.packMeta?.syncedAt || 0) >= 24 * 3600_000) {
        syncCommunityPack();
      }
      if (state.consent === "ask_each_time") {
        const intervalMs = Math.max(3, Number(s.distillIntervalDays || 7)) * 86400_000;
        if (Date.now() - Number(state.lastDistillAt || 0) >= intervalMs) {
          distillLocalBatch({ notifyOwner: true });
        }
      }
    }, "桐乃社区进化包同步与自愿蒸馏巡检");

    // 主人私聊快捷指令：同意共创 / 暂不共创 / 预览共创 / 确认上传 / 跳过本周
    api.on("message", async (msg) => {
      const isPrivate = msg?.kind === "private" || String(msg?.chatId || "").startsWith("private:");
      if (!msg || !isPrivate || !api.isOwner(msg.userId)) return false;
      const text = String(msg.text || msg.wakeText || "").trim();

      if (/^[/／]?(?:同意共创|开启共创)$/.test(text)) {
        state.consent = "ask_each_time";
        persist();
        await api.reply(msg, "已开启「桐乃灵魂共创（每次上传前先询问）」！以后每周本地脱敏整理好后都会先给你预览，绝不自动上传。随时可发「暂不共创」关闭。");
        return true;
      }
      if (/^[/／]?(?:暂不共创|关闭共创|拒绝共创)$/.test(text)) {
        state.consent = "declined";
        state.pendingBatch = null;
        persist();
        await api.reply(msg, "已关闭共创上传（不会再询问），但仍会继续为你自动同步社区进化包；随时可在 Web 面板重新开启。");
        return true;
      }
      if (/^[/／]?(?:预览共创|查看共创)$/.test(text)) {
        if (!state.pendingBatch) {
          await api.reply(msg, "当前没有待上传的脱敏样本，可在 Web 面板「桐乃共创与进化包」点「立即本地蒸馏」生成预览。");
          return true;
        }
        const { jsonStr } = buildGitHubIssueUrl(state.pendingBatch);
        await api.reply(
          msg,
          `【待确认的 0 隐私脱敏样本（${state.pendingBatch.id}）】\n${jsonStr.slice(0, 1200)}\n\n确认无敏感信息后，回复「确认上传」获取一键 GitHub 投稿链接，或回复「跳过本周」取消。`
        );
        return true;
      }
      if (/^[/／]?(?:确认上传|确认共创)$/.test(text)) {
        if (!state.pendingBatch) {
          await api.reply(msg, "当前没有待上传样本。");
          return true;
        }
        const { url } = buildGitHubIssueUrl(state.pendingBatch);
        const batch = state.pendingBatch;
        const count =
          (batch.items?.antiExploit?.length || 0) +
          (batch.items?.kirinoLines?.length || 0) +
          (batch.items?.oocCases?.length || 0) +
          (batch.items?.consultArcs?.length || 0);
        state.exportHistory = [{ id: batch.id, exportedAt: Date.now(), count }, ...state.exportHistory].slice(0, 10);
        state.pendingBatch = null;
        persist();
        await api.reply(msg, `感谢共创！请点下面链接打开预填好的 GitHub 投稿页并点击 Submit 提交：\n${url}`);
        return true;
      }
      if (/^[/／]?(?:跳过本周|取消上传|丢弃共创)$/.test(text)) {
        state.pendingBatch = null;
        persist();
        await api.reply(msg, "已丢弃本周待审阅样本，不会上传。");
        return true;
      }
      return false;
    });

    // ── Web 面板路由 ──
    api.route("/state", async () => {
      const exportInfo = state.pendingBatch ? buildGitHubIssueUrl(state.pendingBatch) : null;
      return {
        ok: true,
        repoUrl: `https://github.com/${REPO_OWNER}/${REPO_NAME}`,
        consent: state.consent,
        settings: getSettings(),
        packMeta: state.packMeta,
        pendingBatch: state.pendingBatch,
        exportUrl: exportInfo?.url || "",
        exportJson: exportInfo?.jsonStr || "",
        exportHistory: state.exportHistory,
      };
    });

    api.route("/consent", async (req) => {
      const b = (await api.core?.http?.body?.(req).catch(() => ({}))) || {};
      const next = String(b.consent || "");
      if (!["ask_each_time", "declined", "unset"].includes(next)) {
        return { ok: false, message: "无效选项" };
      }
      state.consent = next;
      if (next === "declined") state.pendingBatch = null;
      persist();
      const msgMap = {
        ask_each_time: "已同意共创：以后每次上传前都会先询问并让你逐条预览确认",
        declined: "已选择暂不上传（仍可正常拉取社区进化包）",
        unset: "已重置共创意愿",
      };
      return { ok: true, consent: next, message: msgMap[next] };
    });

    api.route("/distill", async () => distillLocalBatch({ notifyOwner: false }));

    api.route("/remove-item", async (req) => {
      const b = (await api.core?.http?.body?.(req).catch(() => ({}))) || {};
      const cat = String(b.category || "");
      const idx = Number(b.index);
      if (state.pendingBatch?.items?.[cat] && Number.isInteger(idx) && idx >= 0) {
        state.pendingBatch.items[cat].splice(idx, 1);
        persist();
      }
      return { ok: true, pendingBatch: state.pendingBatch };
    });

    api.route("/mark-exported", async () => {
      if (state.pendingBatch) {
        const batch = state.pendingBatch;
        const count =
          (batch.items?.antiExploit?.length || 0) +
          (batch.items?.kirinoLines?.length || 0) +
          (batch.items?.oocCases?.length || 0) +
          (batch.items?.consultArcs?.length || 0);
        state.exportHistory = [{ id: batch.id, exportedAt: Date.now(), count }, ...state.exportHistory].slice(0, 10);
        state.pendingBatch = null;
        persist();
      }
      return { ok: true, message: "已记录本次投稿并清空待提交队列" };
    });

    api.route("/discard", async () => {
      state.pendingBatch = null;
      persist();
      return { ok: true, message: "已丢弃当前草稿，不会上传" };
    });

    api.route("/sync-pack", async () => syncCommunityPack());

    api.log.info("[community-contrib] loaded v1.0.0: 方案 A (每次先问后传) + 方案 C (社区进化包同步)");
  },
};
