// 自动省钱 / 上下文瘦身优化模块
// 1. 监控各 QQ 会话与后台 system:* 会话的 DSH 上下文膨胀，超过软上限且空闲时自动轮转（利用 Aurabot seedHistory 无感续接最近 20 条）
// 2. 自动将 system:* 后台会话推理档降为 off，防止后台任务消耗 high/low 思考额度
// 3. 提供 /省钱（/优化状态）、/立即瘦身（/立即优化）哥哥私聊命令与 /token-optimizer/status 状态路由

import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { aurabotPath } from "./runtime.mjs";

const TOKENS_PER_KB_ZSTD = 300;
const MIN_ACTIVE_GUARD_MS = 60_000;
const FORCE_ACTIVE_GUARD_MS = 10_000;

export const DEFAULT_OPTIMIZER_CONFIG = Object.freeze({
  enabled: true,
  downgradeSystemReasoning: true,
  sweepIntervalMs: 15 * 60 * 1000,
  tokensPerKb: TOKENS_PER_KB_ZSTD,
  groupSoftCapTokens: 60_000,
  privateSoftCapTokens: 60_000,
  ownerPrivateSoftCapTokens: 120_000,
  systemSoftCapTokens: 20_000,
  systemIdleTokens: 12_000,
  hardCapMultiplier: 2.5,
  idleBeforeResetMs: 15 * 60 * 1000,
  systemIdleBeforeResetMs: 10 * 60 * 1000,
  nightSweepHourStart: 4,
  nightSweepHourEnd: 5,
  nightGroupCapTokens: 35_000,
  nightOwnerCapTokens: 80_000,
  nightSystemCapTokens: 8_000,
});

function posNum(v, fallback) {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

export function resolveOptimizerConfig(cfg) {
  const raw = cfg?.ext?.["kirino-chat"]?.tokenOptimizer;
  if (!raw || typeof raw !== "object") return { ...DEFAULT_OPTIMIZER_CONFIG };
  return {
    enabled: raw.enabled !== false,
    downgradeSystemReasoning: raw.downgradeSystemReasoning !== false,
    sweepIntervalMs: posNum(raw.sweepIntervalMs, DEFAULT_OPTIMIZER_CONFIG.sweepIntervalMs),
    tokensPerKb: posNum(raw.tokensPerKb, DEFAULT_OPTIMIZER_CONFIG.tokensPerKb),
    groupSoftCapTokens: posNum(raw.groupSoftCapTokens, DEFAULT_OPTIMIZER_CONFIG.groupSoftCapTokens),
    privateSoftCapTokens: posNum(raw.privateSoftCapTokens, DEFAULT_OPTIMIZER_CONFIG.privateSoftCapTokens),
    ownerPrivateSoftCapTokens: posNum(raw.ownerPrivateSoftCapTokens, DEFAULT_OPTIMIZER_CONFIG.ownerPrivateSoftCapTokens),
    systemSoftCapTokens: posNum(raw.systemSoftCapTokens, DEFAULT_OPTIMIZER_CONFIG.systemSoftCapTokens),
    systemIdleTokens: posNum(raw.systemIdleTokens, DEFAULT_OPTIMIZER_CONFIG.systemIdleTokens),
    hardCapMultiplier: posNum(raw.hardCapMultiplier, DEFAULT_OPTIMIZER_CONFIG.hardCapMultiplier),
    idleBeforeResetMs: posNum(raw.idleBeforeResetMs, DEFAULT_OPTIMIZER_CONFIG.idleBeforeResetMs),
    systemIdleBeforeResetMs: posNum(raw.systemIdleBeforeResetMs, DEFAULT_OPTIMIZER_CONFIG.systemIdleBeforeResetMs),
    nightSweepHourStart: Number.isFinite(Number(raw.nightSweepHourStart)) ? Number(raw.nightSweepHourStart) : DEFAULT_OPTIMIZER_CONFIG.nightSweepHourStart,
    nightSweepHourEnd: Number.isFinite(Number(raw.nightSweepHourEnd)) ? Number(raw.nightSweepHourEnd) : DEFAULT_OPTIMIZER_CONFIG.nightSweepHourEnd,
    nightGroupCapTokens: posNum(raw.nightGroupCapTokens, DEFAULT_OPTIMIZER_CONFIG.nightGroupCapTokens),
    nightOwnerCapTokens: posNum(raw.nightOwnerCapTokens, DEFAULT_OPTIMIZER_CONFIG.nightOwnerCapTokens),
    nightSystemCapTokens: posNum(raw.nightSystemCapTokens, DEFAULT_OPTIMIZER_CONFIG.nightSystemCapTokens),
  };
}

export function classifyChatKind(chatId, ownerQQ) {
  const id = String(chatId || "");
  if (id.startsWith("system:")) return "system";
  if (id.startsWith("group:")) return "group";
  if (id.startsWith("private:")) {
    const uid = id.slice("private:".length);
    if (ownerQQ && String(ownerQQ) === uid) return "owner_private";
    return "private";
  }
  return "group";
}

export function estimateTokensFromBytes(bytes, tokensPerKb = TOKENS_PER_KB_ZSTD) {
  const b = Number(bytes || 0);
  if (!Number.isFinite(b) || b <= 0) return 0;
  return Math.round((b / 1024) * tokensPerKb);
}

export function softCapForKind(kind, opts = DEFAULT_OPTIMIZER_CONFIG) {
  if (kind === "system") return opts.systemSoftCapTokens;
  if (kind === "owner_private") return opts.ownerPrivateSoftCapTokens;
  if (kind === "private") return opts.privateSoftCapTokens;
  return opts.groupSoftCapTokens;
}

export function nightCapForKind(kind, opts = DEFAULT_OPTIMIZER_CONFIG) {
  if (kind === "system") return opts.nightSystemCapTokens;
  if (kind === "owner_private") return opts.nightOwnerCapTokens;
  return opts.nightGroupCapTokens;
}

export function isBeijingNightWindow(nowMs, opts = DEFAULT_OPTIMIZER_CONFIG) {
  const bjHour = new Date(nowMs + 8 * 3600_000).getUTCHours();
  return bjHour >= opts.nightSweepHourStart && bjHour < opts.nightSweepHourEnd;
}

export function shouldRotateSession({ kind, estimatedTokens, idleMs, isNightWindow = false, force = false, opts = DEFAULT_OPTIMIZER_CONFIG }) {
  if (!opts.enabled && !force) return { rotate: false, reason: "disabled" };
  const tokens = Number(estimatedTokens || 0);
  const idle = Number(idleMs || 0);
  const softCap = softCapForKind(kind, opts);
  const hardCap = Math.round(softCap * opts.hardCapMultiplier);
  const idleReq = kind === "system" ? opts.systemIdleBeforeResetMs : opts.idleBeforeResetMs;

  if (force) {
    if (idle < FORCE_ACTIVE_GUARD_MS) return { rotate: false, reason: "active-guard" };
    const forceCap = kind === "system" ? opts.nightSystemCapTokens : softCap;
    if (tokens >= forceCap) return { rotate: true, reason: "manual-force" };
    return { rotate: false, reason: "below-cap" };
  }

  if (tokens >= hardCap && idle >= MIN_ACTIVE_GUARD_MS) {
    return { rotate: true, reason: "hard-cap" };
  }
  if (tokens >= softCap && idle >= idleReq) {
    return { rotate: true, reason: "soft-cap-idle" };
  }
  if (kind === "system" && tokens >= opts.systemIdleTokens && idle >= idleReq) {
    return { rotate: true, reason: "system-idle" };
  }
  if (isNightWindow && tokens >= nightCapForKind(kind, opts) && idle >= idleReq) {
    return { rotate: true, reason: "night-sweep" };
  }
  return { rotate: false, reason: "ok" };
}

export function downgradeSystemReasoning(sel, chat, opts = DEFAULT_OPTIMIZER_CONFIG) {
  if (!sel || !opts.downgradeSystemReasoning) return sel;
  const isSystem = chat?.kind === "system" || String(chat?.chatId || "").startsWith("system:");
  if (!isSystem) return sel;
  if (sel.reasoningEffort === "off") return sel;
  return { ...sel, reasoningEffort: "off" };
}

function fmtK(tokens) {
  const n = Number(tokens || 0);
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${Math.round(n / 1_000)}K`;
  return String(n);
}

export function formatOptimizerReport(status) {
  const cfg = status.config || DEFAULT_OPTIMIZER_CONFIG;
  const lines = [
    `【自动省钱优化看板】`,
    `• 状态：${cfg.enabled ? "运行中" : "已暂停"}｜后台推理降级：${cfg.downgradeSystemReasoning ? "已开启 (off)" : "关闭"}`,
    `• 上下文软上限：群聊 ${fmtK(cfg.groupSoftCapTokens)}｜哥哥私聊 ${fmtK(cfg.ownerPrivateSoftCapTokens)}｜后台任务 ${fmtK(cfg.systemSoftCapTokens)}`,
    `• 累计自动瘦身：${status.totalRotations} 次（预估少发 ~${fmtK(status.estimatedTokensSaved)} 输入 token）`,
    `• 当前活跃会话：${status.activeSessions} 个｜最高水位 ${fmtK(status.maxEstimatedTokens)}（平均 ${fmtK(status.avgEstimatedTokens)}）`,
  ];
  if (status.topSessions?.length) {
    lines.push("• 当前上下文 Top 3：");
    for (const s of status.topSessions.slice(0, 3)) {
      const label = s.kind === "owner_private" ? "哥哥私聊" : s.kind === "system" ? s.label : s.kind === "group" ? `群聊(${s.shortId})` : `私聊(${s.shortId})`;
      lines.push(`  - ${label}：约 ${fmtK(s.estimatedTokens)} / 上限 ${fmtK(s.softCap)}`);
    }
  }
  lines.push("发「/立即瘦身」可马上压缩所有超标会话，不会丢长期记忆");
  return lines.join("\n");
}

function locateSessionFile(sessionsRoot, sessionId) {
  if (!sessionsRoot || !sessionId || !existsSync(sessionsRoot)) return null;
  const dirName = sessionId.startsWith("session-") ? sessionId : `session-${sessionId}`;
  try {
    for (const slug of readdirSync(sessionsRoot)) {
      const candidate = join(sessionsRoot, slug, dirName, "session.v4.jsonl.zstd");
      if (existsSync(candidate)) return candidate;
    }
  } catch {}
  return null;
}

const STATUS_CMD_RE = /^[/／]?(?:省钱|优化状态|省钱状态|token状态|上下文状态)$/i;
const FORCE_CMD_RE = /^[/／]?(?:立即优化|立即瘦身|会话瘦身|清理上下文)$/i;

export function registerTokenOptimizer(api, deps = {}) {
  const now = deps.now || Date.now;
  const stateFile = api.dataDir("token-optimizer.json");
  const dshHome = deps.dshHome || process.env.DSH_HOME || resolve(aurabotPath(api), "..", "..");
  const sessionsRoot = deps.sessionsRoot || join(dshHome, "sessions");
  const lastActivity = new Map();
  const pathCache = new Map();

  let state = {
    totalRotations: 0,
    estimatedTokensSaved: 0,
    lastSweepAt: 0,
    byKind: { group: 0, private: 0, owner_private: 0, system: 0 },
    history: [],
  };

  try {
    if (existsSync(stateFile)) {
      const parsed = JSON.parse(readFileSync(stateFile, "utf8"));
      if (parsed && typeof parsed === "object") {
        state = {
          totalRotations: Number(parsed.totalRotations || 0),
          estimatedTokensSaved: Number(parsed.estimatedTokensSaved || 0),
          lastSweepAt: Number(parsed.lastSweepAt || 0),
          byKind: { group: 0, private: 0, owner_private: 0, system: 0, ...(parsed.byKind || {}) },
          history: Array.isArray(parsed.history) ? parsed.history.slice(-20) : [],
        };
      }
    }
  } catch {}

  function persist() {
    try {
      mkdirSync(dirname(stateFile), { recursive: true });
      const tmp = stateFile + ".tmp";
      writeFileSync(tmp, JSON.stringify(state, null, 2) + "\n", { mode: 0o600 });
      renameSync(tmp, stateFile);
    } catch (err) {
      api.log?.warn?.(`[token-optimizer] 保存状态失败: ${err?.message || err}`);
    }
  }

  function getHub() {
    return api.core?.hub || api.hub;
  }

  function inspectSessions() {
    const cfg = api.config?.() || {};
    const opts = resolveOptimizerConfig(cfg);
    const ownerQQ = cfg.ownerQQ;
    const rawSessions = getHub()?.sessions?.() || {};
    const t = now();
    const list = [];

    for (const [chatId, entry] of Object.entries(rawSessions)) {
      const sid = String(entry?.sessionId || "");
      if (!sid) continue;
      let fp = pathCache.get(sid);
      if (fp && !existsSync(fp)) {
        pathCache.delete(sid);
        fp = null;
      }
      if (!fp) {
        fp = locateSessionFile(sessionsRoot, sid);
        if (fp) pathCache.set(sid, fp);
      }
      let sizeBytes = 0;
      let mtimeMs = 0;
      if (fp) {
        try {
          const st = statSync(fp);
          sizeBytes = st.size;
          mtimeMs = st.mtimeMs;
        } catch {}
      }
      const kind = classifyChatKind(chatId, ownerQQ);
      const estimatedTokens = estimateTokensFromBytes(sizeBytes, opts.tokensPerKb);
      const lastAct = Math.max(lastActivity.get(chatId) || 0, mtimeMs || 0);
      const idleMs = lastAct > 0 ? Math.max(0, t - lastAct) : opts.idleBeforeResetMs;
      const shortId = kind === "system" ? chatId : sid.replace(/^session-/, "").slice(0, 6);
      list.push({
        chatId,
        sessionId: sid,
        kind,
        label: kind === "system" ? chatId : `${kind}#${shortId}`,
        shortId,
        sizeBytes,
        estimatedTokens,
        softCap: softCapForKind(kind, opts),
        idleMs,
      });
    }
    return { opts, list };
  }

  function sweep({ force = false } = {}) {
    const cfg = api.config?.() || {};
    const opts = resolveOptimizerConfig(cfg);
    if (!force && !opts.enabled) return { ok: true, rotated: [], skipped: "disabled" };
    const hub = getHub();
    if (typeof hub?.resetChat !== "function") return { ok: false, rotated: [], error: "no-resetChat" };

    const t = now();
    const night = isBeijingNightWindow(t, opts);
    const { list } = inspectSessions();
    const rotated = [];

    for (const item of list) {
      const decision = shouldRotateSession({
        kind: item.kind,
        estimatedTokens: item.estimatedTokens,
        idleMs: item.idleMs,
        isNightWindow: night,
        force,
        opts,
      });
      if (!decision.rotate) continue;
      try {
        const done = hub.resetChat(item.chatId);
        if (!done) continue;
        pathCache.delete(item.sessionId);
        // 每次轮转保守估算未来 5 轮可少发的冗余上下文 token
        const saved = Math.max(0, (item.estimatedTokens - 12_000) * 5);
        state.totalRotations += 1;
        state.estimatedTokensSaved += saved;
        state.byKind[item.kind] = (state.byKind[item.kind] || 0) + 1;
        const ev = {
          at: t,
          kind: item.kind,
          label: item.label,
          estimatedTokens: item.estimatedTokens,
          reason: decision.reason,
        };
        state.history = [...state.history.slice(-19), ev];
        rotated.push(ev);
        api.log?.info?.(`[token-optimizer] 自动瘦身 ${item.label} (~${fmtK(item.estimatedTokens)} tokens, reason=${decision.reason})`);
      } catch (err) {
        api.log?.warn?.(`[token-optimizer] 轮转 ${item.label} 失败: ${err?.message || err}`);
      }
    }

    state.lastSweepAt = t;
    if (rotated.length > 0 || !existsSync(stateFile)) persist();
    return { ok: true, rotated, scanned: list.length };
  }

  function getStatus() {
    const { opts, list } = inspectSessions();
    const sorted = [...list].sort((a, b) => b.estimatedTokens - a.estimatedTokens);
    const maxEstimatedTokens = sorted[0]?.estimatedTokens || 0;
    const avgEstimatedTokens = list.length
      ? Math.round(list.reduce((sum, x) => sum + x.estimatedTokens, 0) / list.length)
      : 0;
    return {
      ok: true,
      enabled: opts.enabled,
      config: opts,
      activeSessions: list.length,
      maxEstimatedTokens,
      avgEstimatedTokens,
      totalRotations: state.totalRotations,
      estimatedTokensSaved: state.estimatedTokensSaved,
      lastSweepAt: state.lastSweepAt,
      byKind: { ...state.byKind },
      topSessions: sorted.slice(0, 5).map(({ kind, label, shortId, estimatedTokens, softCap, sizeBytes }) => ({
        kind,
        label,
        shortId,
        estimatedTokens,
        softCap,
        sizeKb: Math.round(sizeBytes / 1024),
      })),
      recentRotations: state.history.slice(-5),
    };
  }

  // 1. 后台系统会话推理降级
  api.on("model", (sel, chat) => downgradeSystemReasoning(sel, chat, resolveOptimizerConfig(api.config?.())));

  // 2. 活跃时间追踪 + 哥哥私聊管理命令
  api.on("message", async (msg) => {
    if (!msg?.chatId) return false;
    lastActivity.set(msg.chatId, now());
    if (msg.kind !== "private" || !api.isOwner?.(msg.userId)) return false;
    const text = String(msg.text || msg.wakeText || "").replace(/^@\S+\s*/, "").trim();
    if (STATUS_CMD_RE.test(text)) {
      await api.reply(msg, formatOptimizerReport(getStatus()));
      return true;
    }
    if (FORCE_CMD_RE.test(text)) {
      const res = sweep({ force: true });
      const msgText = res.rotated.length
        ? `已立刻瘦身 ${res.rotated.length} 个超标会话（${res.rotated.map((r) => `${r.label} ~${fmtK(r.estimatedTokens)}`).join("、")}），长期记忆与最近 20 条记录都会自动保留 哼`
        : `当前所有会话都在安全水位内（共扫描 ${res.scanned || 0} 个），不需要瘦身啦`;
      await api.reply(msg, msgText);
      return true;
    }
    return false;
  });

  api.on("send", (ev) => {
    if (ev?.chatId) lastActivity.set(ev.chatId, now());
  });

  // 3. 定时巡检
  const initOpts = resolveOptimizerConfig(api.config?.());
  api.later?.(30_000, () => sweep());
  api.every?.(initOpts.sweepIntervalMs, () => sweep(), "token-optimizer");

  // 4. 状态与手动触发路由
  api.route?.("/token-optimizer/status", () => getStatus());
  api.route?.("/token-optimizer/sweep", () => sweep({ force: true }));

  return { sweep, getStatus };
}
