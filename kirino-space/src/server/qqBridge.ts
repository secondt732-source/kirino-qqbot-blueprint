/**
 * 桐乃小屋 ↔ QQBOT 双向记忆桥客户端
 * - 走本机回环 http://127.0.0.1:16190/aurabot/api/ext/kirino-chat/kirino-space/memory/*
 * - 凭证仅读云端私有环境变量 KIRINO_BOT_TOKEN，未配置时静默跳过，零阻塞
 * - 拉取：400ms 硬超时 + 20s TTL 短期缓存 + 连续 2 次失败熔断 60s
 * - 隔离：校验返回 qq 与请求 qq 严格一致；标注 source="qq-bridge" 绝不回声回写
 * - 回写：异步脱敏 + 确定性幂等键，失败静默吞错不影响互动与聊天
 */

import crypto from "node:crypto";
import { strictProfileText } from "./kirinoMemory";
import { beijingDay, MEMORY_KINDS, MemoryItemLike, MemoryKind, normalizedText } from "./kirinoPrompt";

export const DEFAULT_QQ_BRIDGE_BASE = "http://127.0.0.1:16190/aurabot/api/ext/kirino-chat/kirino-space/memory";
export const QQ_BRIDGE_PULL_TIMEOUT_MS = 400;
export const QQ_BRIDGE_PUSH_TIMEOUT_MS = 2000;
export const QQ_BRIDGE_CACHE_TTL_MS = 20_000;
export const QQ_BRIDGE_CIRCUIT_FAIL_THRESHOLD = 2;
export const QQ_BRIDGE_CIRCUIT_OPEN_MS = 60_000;

export type QqBridgePullState = "ok" | "disabled" | "cache" | "timeout" | "cooldown" | "failed" | "empty";

export interface QqBridgeMemoryItem extends MemoryItemLike {
  kind: MemoryKind;
  text: string;
  dueDate?: string | null;
  importance?: number;
  lastSeenAt?: number;
  source: "qq-bridge";
}

export interface QqBridgeSummaryLine {
  text: string;
  at: number;
  day: string;
}

export interface QqBridgePullResult {
  state: QqBridgePullState;
  items: QqBridgeMemoryItem[];
  recentSummary: QqBridgeSummaryLine[];
  latencyMs: number;
}

const pullCache = new Map<string, { expiresAt: number; items: QqBridgeMemoryItem[]; recentSummary: QqBridgeSummaryLine[] }>();
let bridgeCircuit = { failCount: 0, openUntil: 0 };

export function resetQqBridgeState() {
  pullCache.clear();
  bridgeCircuit = { failCount: 0, openUntil: 0 };
}

export function getQqBridgeCircuitState(nowMs = Date.now()) {
  return {
    open: bridgeCircuit.openUntil > nowMs,
    failCount: bridgeCircuit.failCount,
    openUntil: bridgeCircuit.openUntil,
  };
}

function resolveBridgeConfig(env: NodeJS.ProcessEnv = process.env) {
  const base = String(env.QQ_BRIDGE_URL || DEFAULT_QQ_BRIDGE_BASE).replace(/\/+$/, "");
  const token = String(env.KIRINO_BOT_TOKEN || "").trim();
  const enabled = env.QQ_BRIDGE_ENABLED !== "0";
  return { base, token, configured: enabled && token.length >= 8 };
}

function recordBridgeFailure(nowMs: number) {
  bridgeCircuit.failCount += 1;
  if (bridgeCircuit.failCount >= QQ_BRIDGE_CIRCUIT_FAIL_THRESHOLD) {
    bridgeCircuit.openUntil = nowMs + QQ_BRIDGE_CIRCUIT_OPEN_MS;
  }
}

function recordBridgeSuccess() {
  bridgeCircuit.failCount = 0;
  bridgeCircuit.openUntil = 0;
}

export function makeBridgeIdempotencyKey(qq: string, kind: string, text: string, bucket: string): string {
  return crypto
    .createHash("sha256")
    .update(`${qq}|${kind}|${normalizedText(text)}|${bucket}`)
    .digest("hex")
    .slice(0, 32);
}

/**
 * 拉取 QQ 侧隔离记忆与私聊摘要（400ms 硬超时 + 熔断降级）
 */
export async function pullQqMemoryForPrompt(
  qq: string,
  {
    limit = 6,
    nowMs = Date.now(),
    timeoutMs = QQ_BRIDGE_PULL_TIMEOUT_MS,
    fetchImpl = globalThis.fetch,
    env = process.env,
    bypassCache = false,
  }: {
    limit?: number;
    nowMs?: number;
    timeoutMs?: number;
    fetchImpl?: typeof fetch;
    env?: NodeJS.ProcessEnv;
    bypassCache?: boolean;
  } = {}
): Promise<QqBridgePullResult> {
  const start = Date.now();
  const cleanQq = String(qq || "").trim();
  if (!/^\d{5,15}$/.test(cleanQq)) {
    return { state: "disabled", items: [], recentSummary: [], latencyMs: 0 };
  }

  const cfg = resolveBridgeConfig(env);
  if (!cfg.configured) {
    return { state: "disabled", items: [], recentSummary: [], latencyMs: 0 };
  }

  if (!bypassCache) {
    const cached = pullCache.get(cleanQq);
    if (cached && cached.expiresAt > nowMs) {
      return {
        state: cached.items.length || cached.recentSummary.length ? "cache" : "empty",
        items: cached.items,
        recentSummary: cached.recentSummary,
        latencyMs: Date.now() - start,
      };
    }
  }

  if (bridgeCircuit.openUntil > nowMs) {
    return { state: "cooldown", items: [], recentSummary: [], latencyMs: Date.now() - start };
  }

  const ctrl = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let timedOut = false;

  try {
    const fetchWork = (async () => {
      const res = await fetchImpl(`${cfg.base}/pull`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Bot-Token": cfg.token,
        },
        body: JSON.stringify({ qq: cleanQq, limit }),
        signal: ctrl.signal,
      });
      if (!res.ok) return { kind: "failed" as const };
      const data = await res.json();
      if (!data?.ok || String(data.qq || "") !== cleanQq) {
        return { kind: "failed" as const };
      }
      return { kind: "ok" as const, data };
    })();

    const timeoutWork = new Promise<{ kind: "timeout" }>((resolve) => {
      timer = setTimeout(() => {
        timedOut = true;
        ctrl.abort();
        resolve({ kind: "timeout" });
      }, timeoutMs);
    });

    const outcome = await Promise.race([fetchWork, timeoutWork]);
    if (outcome.kind !== "ok") {
      recordBridgeFailure(Date.now());
      return {
        state: outcome.kind === "timeout" || timedOut ? "timeout" : "failed",
        items: [],
        recentSummary: [],
        latencyMs: Date.now() - start,
      };
    }

    recordBridgeSuccess();
    const rawItems = Array.isArray(outcome.data.items) ? outcome.data.items : [];
    const items: QqBridgeMemoryItem[] = [];
    for (const raw of rawItems.slice(0, limit)) {
      const kind: MemoryKind = (MEMORY_KINDS as readonly string[]).includes(raw?.kind) ? raw.kind : "fact";
      const text = strictProfileText(raw?.text, kind === "taboo" || kind === "promise" ? 42 : 64);
      if (!text) continue;
      items.push({
        kind,
        text,
        dueDate: typeof raw?.dueDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(raw.dueDate) ? raw.dueDate : null,
        importance: Number.isFinite(Number(raw?.importance)) ? Number(raw.importance) : 0.6,
        lastSeenAt: Number.isFinite(Number(raw?.lastSeenAt)) ? Number(raw.lastSeenAt) : 0,
        source: "qq-bridge",
      });
    }

    const rawSummaries = Array.isArray(outcome.data.recentSummary) ? outcome.data.recentSummary : [];
    const recentSummary: QqBridgeSummaryLine[] = [];
    for (const s of rawSummaries.slice(0, 3)) {
      const text = strictProfileText(s?.text, 64);
      if (!text) continue;
      recentSummary.push({
        text,
        at: Number.isFinite(Number(s?.at)) ? Number(s.at) : nowMs,
        day: typeof s?.day === "string" ? s.day : beijingDay(nowMs),
      });
    }

    pullCache.set(cleanQq, {
      expiresAt: nowMs + QQ_BRIDGE_CACHE_TTL_MS,
      items,
      recentSummary,
    });
    if (pullCache.size > 200) {
      const oldest = pullCache.keys().next().value;
      if (oldest) pullCache.delete(oldest);
    }

    return {
      state: items.length || recentSummary.length ? "ok" : "empty",
      items,
      recentSummary,
      latencyMs: Date.now() - start,
    };
  } catch {
    recordBridgeFailure(Date.now());
    return {
      state: timedOut ? "timeout" : "failed",
      items: [],
      recentSummary: [],
      latencyMs: Date.now() - start,
    };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export interface BridgePushItem {
  kind: MemoryKind;
  text: string;
  quote?: string;
  dueDate?: string | null;
  importance?: number;
  source?: string;
}

/**
 * 异步脱敏回写小屋/桌宠记忆至 QQ 侧（带幂等键 + 防回声）
 */
export async function pushMemoryToQq({
  qq,
  items,
  idempotencyKey,
  origin = "kirino-space",
  nowMs = Date.now(),
  timeoutMs = QQ_BRIDGE_PUSH_TIMEOUT_MS,
  fetchImpl = globalThis.fetch,
  env = process.env,
}: {
  qq: string;
  items: BridgePushItem[];
  idempotencyKey?: string;
  origin?: string;
  nowMs?: number;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  env?: NodeJS.ProcessEnv;
}): Promise<{ ok: boolean; skipped?: string; written?: number; deduped?: boolean }> {
  const cleanQq = String(qq || "").trim();
  if (!/^\d{5,15}$/.test(cleanQq)) return { ok: false, skipped: "invalid_qq" };
  if (String(origin || "").toLowerCase() === "qq-bridge") return { ok: true, skipped: "echo_blocked" };

  const cfg = resolveBridgeConfig(env);
  if (!cfg.configured) return { ok: true, skipped: "disabled" };
  if (bridgeCircuit.openUntil > nowMs) return { ok: true, skipped: "cooldown" };

  const cleanItems = (Array.isArray(items) ? items : [])
    .filter((item) => item && String(item.source || "").toLowerCase() !== "qq-bridge")
    .map((item) => {
      const kind: MemoryKind = (MEMORY_KINDS as readonly string[]).includes(item.kind) ? item.kind : "fact";
      const text = strictProfileText(item.text, kind === "taboo" || kind === "promise" ? 42 : 64);
      if (!text) return null;
      return {
        kind,
        text,
        quote: item.quote ? strictProfileText(item.quote, 120) : "",
        dueDate: item.dueDate && /^\d{4}-\d{2}-\d{2}$/.test(item.dueDate) ? item.dueDate : null,
        importance: Number.isFinite(Number(item.importance)) ? Number(item.importance) : 0.7,
        at: nowMs,
      };
    })
    .filter((x): x is NonNullable<typeof x> => Boolean(x))
    .slice(0, 6);

  if (!cleanItems.length) return { ok: true, skipped: "no_safe_items" };

  const bucket = beijingDay(nowMs);
  const key =
    idempotencyKey && idempotencyKey.length >= 8
      ? idempotencyKey.slice(0, 128)
      : makeBridgeIdempotencyKey(cleanQq, cleanItems[0].kind, cleanItems[0].text, bucket);

  try {
    const res = await fetchImpl(`${cfg.base}/push`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Bot-Token": cfg.token,
      },
      body: JSON.stringify({
        qq: cleanQq,
        idempotencyKey: key,
        source: "kirino-space",
        items: cleanItems,
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) {
      recordBridgeFailure(Date.now());
      return { ok: false, skipped: `http_${res.status}` };
    }
    recordBridgeSuccess();
    const data = await res.json().catch(() => ({}));
    return {
      ok: Boolean(data?.ok),
      written: Number(data?.written || 0),
      deduped: Boolean(data?.deduped),
    };
  } catch {
    recordBridgeFailure(Date.now());
    return { ok: false, skipped: "network_or_timeout" };
  }
}

export function pushMemoryToQqAsync(params: Parameters<typeof pushMemoryToQq>[0]): void {
  setImmediate(() => {
    void pushMemoryToQq(params).catch(() => {});
  });
}
