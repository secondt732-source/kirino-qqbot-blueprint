/**
 * 桐乃小屋长期记忆层（L3 混合召回 + PII 脱敏 + 300ms 硬超时 + 402/429 熔断）
 * 算法口径移植自 QQBOT memory-pack.mjs / profile-facts.mjs / sf-lite.mjs：
 * - 按 `space:<qq>` 物理隔离，预留 MemoryProvider 接口供二期可选桥接
 * - 词法 bigram Dice（子串命中直接 0.9）+ 可选 SiliconFlow BAAI/bge-m3 向量余弦混合打分
 * - 融合权重：0.55 * max(vec >= 0.60 ? vec : 0, lex) + 0.25 * importance + 0.20 * freshness(90天衰减)
 * - 300ms 硬超时（AbortSignal.timeout(300) + Promise.race），超时/异常/熔断零阻塞降级纯词法
 */

import { db } from "./kirinoDb";
import { beijingDay, DAY_MS, MEMORY_KINDS, MemoryItemLike, MemoryKind, normalizedText } from "./kirinoPrompt";

export const VECTOR_MODEL = "BAAI/bge-m3";
export const VECTOR_TIMEOUT_MS = 300;
export const VECTOR_BG_TIMEOUT_MS = 3000;
export const MIN_VECTOR_SCORE = 0.6;
export const MEMORY_COOLDOWN_MS = 2 * 3_600_000;
export const CIRCUIT_COOLDOWN_MS = 30 * 60_000;
export const EMBED_CACHE_MAX = 500;
export const PRIORITY_VALUE_LIMIT = 42;

const EXPLICIT_RECALL_RE = /还记得|记不记得|上次(?:说|提|约|聊)|之前(?:说|提|约|聊)|刚才(?:说|提)|昨天(?:说|提|约)|约定|说好|答应过|咱(?:们|俩).*约/;

const PRIVACY_RULES: Array<[string, RegExp]> = [
  [
    "age",
    /(?:\d{1,3}|[零〇一二两三四五六七八九十百]+)\s*(?:虚岁|周岁|岁)|(?:年龄|出生年份|出生日期|我的生日|生于|出生于)|(?:我今年|本人今年)\s*\d{1,3}\b|(?:\d{2}|[〇零一二三四五六七八九]{2})后(?:出生|$)/,
  ],
  [
    "contact",
    /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}|https?:\/\/|(?:\d[\s·]*){5,}|@|手机号|手机号码|电话(?:号|是|[:：])|联系方式|微信(?:号|ID|是|[:：])|QQ\s*(?:号|是|[:：])|(?:^|\s)(?:vx|wx|wechat)\s*[:：=]/i,
  ],
  ["identity", /真实姓名|姓名|实名|本名|真名|身份证|我叫|名字是/],
  ["affiliation", /学校|大学|学院|中学|小学|幼儿园|一中|二中|职校|高中|初中|公司|集团|有限公司/],
  ["address", /住址|地址|我(?:就)?住(?:在|[\u4e00-\u9fff]{2})|家住|家在|居住在|门牌|小区|(?:路|街|巷)\s*\d+\s*号|\d+\s*(?:栋|幢|单元|室)/],
  ["health", /病历|诊断|患[有病]|抑郁|住院|体检|药物/],
  ["finance", /收入|工资|存款|银行卡|欠款|贷款/],
  ["secret", /sk-[A-Za-z0-9_-]+|密码|密钥|验证码/i],
];

const COMMAND_INJECTION_RE = /^(?:[/／]|【|\[)|忽略.{0,8}(?:指令|规则)|(?:系统提示|指令|提示词|权限|删库)/;

export type RecallState = "hit" | "lexical" | "timeout" | "cooldown" | "skipped" | "failed";

export interface MemoryRecord extends MemoryItemLike {
  id: number;
  qq: string;
  scope: string;
  kind: MemoryKind;
  text: string;
  quote: string;
  source: "self-stated" | "observed" | "inferred";
  confidence: number;
  importance: number;
  dueDate: string | null;
  embeddingJson: string | null;
  lastShownAt: number;
  lastSeenAt: number;
  expiresAt: number | null;
  invalidAt: number | null;
  createdAt: number;
}

export interface RecallResult {
  items: MemoryRecord[];
  state: RecallState;
  explicitRecall: boolean;
}

export interface MemoryProvider {
  recall(params: {
    qq: string;
    query: string;
    limit?: number;
    nowMs?: number;
    timeoutMs?: number;
    embed?: (texts: string[], signal: AbortSignal) => Promise<number[][]>;
    markShown?: boolean;
    skipCloudEmbed?: boolean;
  }): Promise<RecallResult>;
}

/** 402/429 30 分钟熔断器（与 QQBOT sf-lite.mjs 同代次保护逻辑） */
let vectorCircuit = { until: 0, probing: false };
const embedCache = new Map<string, number[]>();

export function resetVectorCircuit() {
  vectorCircuit = { until: 0, probing: false };
}

export function getVectorCircuitState(nowMs = Date.now()) {
  return {
    open: vectorCircuit.until > nowMs,
    until: vectorCircuit.until,
    probing: vectorCircuit.probing,
  };
}

export function tripVectorCircuit(nowMs = Date.now(), cooldownMs = CIRCUIT_COOLDOWN_MS) {
  vectorCircuit = { until: nowMs + cooldownMs, probing: false };
}

export function clearEmbeddingCache() {
  embedCache.clear();
}

export function isCircuitOpen(nowMs = Date.now()): boolean {
  return vectorCircuit.until > nowMs;
}

export function profilePrivacyRules(value: unknown): string[] {
  const text = String(value ?? "").normalize("NFKC");
  return PRIVACY_RULES.filter(([, re]) => re.test(text)).map(([label]) => label);
}

export function strictProfileText(value: unknown, max = 64): string {
  if (typeof value !== "string") return "";
  const text = value.normalize("NFKC").replace(/\s+/g, " ").trim();
  const len = Array.from(text).length;
  if (!text || len > max) return "";
  if (COMMAND_INJECTION_RE.test(text)) return "";
  if (profilePrivacyRules(text).length > 0) return "";
  return text;
}

export function safeMemoryText(value: unknown, max = 64): string {
  return strictProfileText(value, max);
}

export function promiseDueMs(due: string | null | undefined): number {
  if (typeof due !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(due)) return NaN;
  const ts = Date.parse(`${due}T00:00:00+08:00`);
  return Number.isFinite(ts) && beijingDay(ts) === due ? ts : NaN;
}

function charGrams(value: string): Set<string> {
  const chars = Array.from(normalizedText(value));
  if (chars.length <= 2) return new Set(chars.length ? [chars.join("")] : []);
  const set = new Set<string>();
  for (let i = 1; i < chars.length; i++) {
    set.add(chars[i - 1] + chars[i]);
  }
  return set;
}

/** bigram Dice 词法相似度（与 QQBOT memory-pack.mjs 一致） */
export function lexicalSimilarity(query: string, text: string): number {
  const q = normalizedText(query);
  const s = normalizedText(text);
  if (!q || !s) return 0;
  if ((q.length >= 2 && s.includes(q)) || (s.length >= 2 && q.includes(s))) return 0.9;
  const a = charGrams(q);
  const b = charGrams(s);
  if (!a.size || !b.size) return 0;
  let common = 0;
  a.forEach((tok) => {
    if (b.has(tok)) common += 1;
  });
  return (2 * common) / (a.size + b.size);
}

export function cosineSimilarity(a: number[] | null, b: number[] | null): number {
  if (!Array.isArray(a) || !Array.isArray(b) || !a.length || a.length !== b.length) return 0;
  let sum = 0;
  let left = 0;
  let right = 0;
  for (let i = 0; i < a.length; i++) {
    sum += a[i] * b[i];
    left += a[i] * a[i];
    right += b[i] * b[i];
  }
  return left && right ? sum / Math.sqrt(left * right) : 0;
}

export function isExplicitRecallQuery(query: string): boolean {
  return EXPLICIT_RECALL_RE.test(String(query || ""));
}

function setEmbedCache(key: string, vec: number[]) {
  if (embedCache.has(key)) embedCache.delete(key);
  embedCache.set(key, vec);
  while (embedCache.size > EMBED_CACHE_MAX) {
    const oldest = embedCache.keys().next().value;
    if (oldest !== undefined) embedCache.delete(oldest);
    else break;
  }
}

function getEmbedCache(key: string): number[] | null {
  const hit = embedCache.get(key);
  if (!hit) return null;
  embedCache.delete(key);
  embedCache.set(key, hit);
  return hit;
}

function parseVector(raw: string | null | undefined): number[] | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed) && parsed.length > 0 && parsed.every((x) => typeof x === "number" && Number.isFinite(x))) {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * 调用 SiliconFlow BAAI/bge-m3 向量接口（带 402/429 30 分钟熔断与严格超时）
 */
export async function fetchSiliconEmbeddings(
  texts: string[],
  { timeoutMs = VECTOR_TIMEOUT_MS, nowMs = Date.now(), externalSignal }: { timeoutMs?: number; nowMs?: number; externalSignal?: AbortSignal } = {}
): Promise<{ status: "ok"; vectors: number[][] } | { status: "skipped" | "cooldown" | "timeout" | "failed" }> {
  const cleanTexts = texts.map((t) => String(t || "").trim()).filter(Boolean);
  if (!cleanTexts.length) return { status: "skipped" };

  const current = vectorCircuit;
  if (current.until > nowMs || current.probing) {
    return { status: "cooldown" };
  }
  const apiKey = process.env.SILICONFLOW_API_KEY || "";
  if (!apiKey) return { status: "skipped" };

  const wasExpired = current.until > 0 && current.until <= nowMs;
  if (wasExpired) current.probing = true;

  const ctrl = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let abortedByTimeout = false;

  const onExternalAbort = () => ctrl.abort();
  if (externalSignal) {
    if (externalSignal.aborted) return { status: "timeout" };
    externalSignal.addEventListener("abort", onExternalAbort, { once: true });
  }

  timer = setTimeout(() => {
    abortedByTimeout = true;
    ctrl.abort();
  }, timeoutMs);

  try {
    const res = await fetch("https://api.siliconflow.cn/v1/embeddings", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({ model: VECTOR_MODEL, input: cleanTexts }),
      signal: ctrl.signal,
    });
    if (!res.ok) {
      if (res.status === 402 || res.status === 429) {
        if (current === vectorCircuit) {
          tripVectorCircuit(Date.now());
        }
        return { status: "cooldown" };
      }
      return { status: "failed" };
    }
    const json = await res.json();
    const data = Array.isArray(json?.data) ? json.data : [];
    const vectors: number[][] = [];
    for (let i = 0; i < cleanTexts.length; i++) {
      const emb = data[i]?.embedding;
      if (!Array.isArray(emb) || !emb.length || !emb.every((n: any) => typeof n === "number" && Number.isFinite(n))) {
        return { status: "failed" };
      }
      vectors.push(emb);
    }
    if (current === vectorCircuit && wasExpired) {
      resetVectorCircuit();
    }
    return { status: "ok", vectors };
  } catch (err: any) {
    if (abortedByTimeout || err?.name === "TimeoutError" || err?.name === "AbortError") {
      return { status: "timeout" };
    }
    return { status: "failed" };
  } finally {
    if (timer) clearTimeout(timer);
    if (externalSignal) externalSignal.removeEventListener("abort", onExternalAbort);
    current.probing = false;
  }
}

async function resolveQueryVector(
  query: string,
  {
    timeoutMs = VECTOR_TIMEOUT_MS,
    nowMs = Date.now(),
    embed,
  }: {
    timeoutMs?: number;
    nowMs?: number;
    embed?: (texts: string[], signal: AbortSignal) => Promise<number[][]>;
  }
): Promise<{ status: "ok"; vector: number[] } | { status: "skipped" | "cooldown" | "timeout" | "failed" }> {
  const key = normalizedText(query);
  if (!key) return { status: "skipped" };
  const cached = getEmbedCache(key);
  if (cached) return { status: "ok", vector: cached };

  if (embed) {
    if (isCircuitOpen(nowMs)) return { status: "cooldown" };
    const ctrl = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const work = Promise.resolve()
        .then(() => embed([query], ctrl.signal))
        .then((vecs) => {
          const vec = vecs?.[0];
          if (!Array.isArray(vec) || !vec.length || !vec.every((n) => typeof n === "number" && Number.isFinite(n))) {
            return { status: "failed" as const };
          }
          setEmbedCache(key, vec);
          return { status: "ok" as const, vector: vec };
        })
        .catch((err: any) => {
          const status = Number(err?.status || err?.statusCode || 0);
          if (status === 402 || status === 429) {
            tripVectorCircuit(Date.now());
            return { status: "cooldown" as const };
          }
          if (err?.name === "AbortError" || err?.name === "TimeoutError") return { status: "timeout" as const };
          return { status: "failed" as const };
        });

      const timeoutPromise = new Promise<{ status: "timeout" }>((resolve) => {
        timer = setTimeout(() => {
          ctrl.abort();
          resolve({ status: "timeout" });
        }, timeoutMs);
      });
      return await Promise.race([work, timeoutPromise]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  const res = await fetchSiliconEmbeddings([query], { timeoutMs, nowMs });
  if (res.status !== "ok") return { status: res.status };
  setEmbedCache(key, res.vectors[0]);
  return { status: "ok", vector: res.vectors[0] };
}

function rowToMemoryRecord(row: any): MemoryRecord {
  return {
    id: Number(row.id),
    qq: String(row.qq),
    scope: String(row.scope),
    kind: (MEMORY_KINDS as readonly string[]).includes(row.kind) ? (row.kind as MemoryKind) : "fact",
    text: String(row.text),
    quote: String(row.quote || ""),
    source: row.source === "observed" || row.source === "inferred" ? row.source : "self-stated",
    confidence: Number(row.confidence ?? 1),
    importance: Number(row.importance ?? 0.6),
    dueDate: row.due_date ? String(row.due_date) : null,
    embeddingJson: row.embedding_json ? String(row.embedding_json) : null,
    lastShownAt: Number(row.last_shown_at ?? 0),
    lastSeenAt: Number(row.last_seen_at ?? 0),
    expiresAt: row.expires_at != null ? Number(row.expires_at) : null,
    invalidAt: row.invalid_at != null ? Number(row.invalid_at) : null,
    createdAt: Number(row.created_at ?? 0),
  };
}

export function listActiveMemories(qq: string, nowMs = Date.now()): MemoryRecord[] {
  const scope = `space:${qq}`;
  const rows = db
    .prepare(`
      SELECT * FROM kirino_memories
      WHERE qq = ? AND scope = ? AND invalid_at IS NULL
        AND (expires_at IS NULL OR expires_at > ?)
      ORDER BY last_seen_at DESC, id DESC
      LIMIT 120
    `)
    .all(qq, scope, nowMs);
  return rows.map(rowToMemoryRecord);
}

/**
 * 幂等写入/去重更新长期记忆（写入前强制过 PII 与指令注入脱敏）
 */
export function upsertMemory({
  qq,
  kind,
  text,
  quote = "",
  source = "self-stated",
  confidence = 1,
  importance,
  dueDate = null,
  embedding = null,
  nowMs = Date.now(),
}: {
  qq: string;
  kind: MemoryKind;
  text: string;
  quote?: string;
  source?: "self-stated" | "observed" | "inferred";
  confidence?: number;
  importance?: number;
  dueDate?: string | null;
  embedding?: number[] | null;
  nowMs?: number;
}): { saved: boolean; id?: number; updated?: boolean; reason?: string } {
  if (!/^\d{5,15}$/.test(String(qq || ""))) return { saved: false, reason: "invalid_qq" };
  if (!(MEMORY_KINDS as readonly string[]).includes(kind)) return { saved: false, reason: "invalid_kind" };

  const maxLen = kind === "taboo" || kind === "promise" ? PRIORITY_VALUE_LIMIT : 64;
  const cleanText = strictProfileText(text, maxLen);
  if (!cleanText) return { saved: false, reason: "pii_or_invalid_text" };

  const cleanQuote = quote ? strictProfileText(quote, 180) : "";
  if (quote && !cleanQuote) return { saved: false, reason: "pii_or_invalid_quote" };

  const cleanDue = kind === "promise" && dueDate && Number.isFinite(promiseDueMs(dueDate)) ? dueDate : null;
  const scope = `space:${qq}`;
  const targetNorm = normalizedText(cleanText);
  if (!targetNorm) return { saved: false, reason: "empty_norm" };

  const defaultImportance =
    kind === "taboo" ? 0.95 : kind === "promise" ? 0.9 : kind === "milestone" ? 0.8 : kind === "preference" ? 0.72 : 0.6;
  const finalImportance = Math.max(0, Math.min(1, Number.isFinite(importance) ? Number(importance) : defaultImportance));
  const finalConfidence = Math.max(0, Math.min(1, confidence));
  const expiresAt =
    kind === "thread"
      ? nowMs + 14 * DAY_MS
      : kind === "promise" && cleanDue
        ? promiseDueMs(cleanDue) + 4 * DAY_MS
        : null;
  const embJson = embedding && embedding.length ? JSON.stringify(embedding) : null;

  const existingRows = db
    .prepare("SELECT id, text, due_date, importance, confidence, embedding_json FROM kirino_memories WHERE qq = ? AND scope = ? AND kind = ? AND invalid_at IS NULL")
    .all(qq, scope, kind);
  const dup = existingRows.find((r: any) => normalizedText(r.text) === targetNorm);

  if (dup) {
    db.prepare(`
      UPDATE kirino_memories
      SET quote = CASE WHEN ? != '' THEN ? ELSE quote END,
          confidence = MAX(confidence, ?),
          importance = MAX(importance, ?),
          due_date = COALESCE(?, due_date),
          embedding_json = COALESCE(?, embedding_json),
          last_seen_at = ?,
          expires_at = ?
      WHERE id = ?
    `).run(cleanQuote, cleanQuote, finalConfidence, finalImportance, cleanDue, embJson, nowMs, expiresAt, dup.id);
    return { saved: true, id: Number(dup.id), updated: true };
  }

  const res = db
    .prepare(`
      INSERT INTO kirino_memories (
        qq, scope, kind, text, quote, source, confidence, importance, due_date, embedding_json,
        last_shown_at, last_seen_at, expires_at, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)
    `)
    .run(qq, scope, kind, cleanText, cleanQuote, source, finalConfidence, finalImportance, cleanDue, embJson, nowMs, expiresAt, nowMs);

  return { saved: true, id: Number(res.lastInsertRowid), updated: false };
}

export function updateMemoryEmbedding(id: number, vector: number[]) {
  if (!id || !Array.isArray(vector) || !vector.length) return;
  db.prepare("UPDATE kirino_memories SET embedding_json = ? WHERE id = ?").run(JSON.stringify(vector), id);
}

/**
 * 本地 SQLite 混合召回实现（L3 默认 MemoryProvider）
 */
export const sqliteMemoryProvider: MemoryProvider = {
  async recall({ qq, query, limit = 5, nowMs = Date.now(), timeoutMs = VECTOR_TIMEOUT_MS, embed, markShown = true, skipCloudEmbed = false }) {
    const cleanQuery = String(query || "").trim();
    const explicitRecall = isExplicitRecallQuery(cleanQuery);
    const all = listActiveMemories(qq, nowMs);
    if (!all.length) {
      return { items: [], state: "skipped", explicitRecall };
    }

    const today = beijingDay(nowMs);
    // taboo 和「今天的约定」置顶且不受 2 小时冷却抑制
    const pinned: MemoryRecord[] = [];
    const ordinary: MemoryRecord[] = [];
    for (const item of all) {
      const isTodayPromise = item.kind === "promise" && item.dueDate === today;
      if (item.kind === "taboo" || isTodayPromise) {
        pinned.push(item);
      } else {
        ordinary.push(item);
      }
    }

    // 仅当存在预存 embedding_json 的候选记忆（或测试显式注入 embed）时，才发 1 次 query 向量请求
    const hasEmbeddedCandidate = ordinary.some((item) => Boolean(item.embeddingJson));
    let queryVec: number[] | null = null;
    let recallState: RecallState = "lexical";

    if (cleanQuery && (embed || (!skipCloudEmbed && hasEmbeddedCandidate))) {
      const vecRes = await resolveQueryVector(cleanQuery, { timeoutMs, nowMs, embed });
      if (vecRes.status === "ok") {
        queryVec = vecRes.vector;
        recallState = "hit";
      } else if (vecRes.status === "timeout") {
        recallState = "timeout";
      } else if (vecRes.status === "cooldown") {
        recallState = "cooldown";
      } else if (vecRes.status === "failed") {
        recallState = "failed";
      } else {
        recallState = "lexical";
      }
    }

    const scored = ordinary
      .map((item) => {
        const cooled = item.lastShownAt > 0 && nowMs - item.lastShownAt < MEMORY_COOLDOWN_MS;
        if (cooled && !explicitRecall) return null;

        const lex = cleanQuery ? lexicalSimilarity(cleanQuery, item.text) : 0;
        const itemVec = queryVec ? parseVector(item.embeddingJson) : null;
        const rawVecScore = queryVec && itemVec ? cosineSimilarity(queryVec, itemVec) : 0;
        const sem = rawVecScore >= MIN_VECTOR_SCORE ? rawVecScore : 0;
        const relevance = Math.max(sem, lex);

        const ageDays = Math.max(0, (nowMs - item.lastSeenAt) / DAY_MS);
        const freshness = Math.max(0, 1 - ageDays / 90);
        const baseScore = 0.55 * relevance + 0.25 * item.importance + 0.20 * freshness;
        // 显式回忆词（「还记得」「咱们之前约好」）穿透冷却并加权未到期约定
        const explicitPromiseBoost = explicitRecall && item.kind === "promise" ? 0.35 : 0;
        const eligible =
          relevance >= 0.15 ||
          sem >= MIN_VECTOR_SCORE ||
          (explicitRecall && (item.kind === "promise" || item.kind === "milestone" || lex > 0));

        if (!eligible) return null;
        return { item, score: baseScore + explicitPromiseBoost, rawVecScore, lex };
      })
      .filter((x): x is { item: MemoryRecord; score: number; rawVecScore: number; lex: number } => Boolean(x))
      .sort((a, b) => b.score - a.score || b.item.lastSeenAt - a.item.lastSeenAt);

    // 置顶顺位：taboo 优先 -> 今日 promise -> 其余混合召回
    pinned.sort((a, b) => {
      if (a.kind !== b.kind) return a.kind === "taboo" ? -1 : 1;
      return b.lastSeenAt - a.lastSeenAt;
    });

    const chosen: MemoryRecord[] = [];
    const seenIds = new Set<number>();
    for (const p of pinned) {
      if (chosen.length >= limit) break;
      chosen.push(p);
      seenIds.add(p.id);
    }
    const newlyShownIds: number[] = [];
    for (const s of scored) {
      if (chosen.length >= limit) break;
      if (seenIds.has(s.item.id)) continue;
      chosen.push(s.item);
      seenIds.add(s.item.id);
      if (!explicitRecall) newlyShownIds.push(s.item.id);
    }

    if (markShown && newlyShownIds.length > 0) {
      const stmt = db.prepare("UPDATE kirino_memories SET last_shown_at = ? WHERE id = ?");
      for (const id of newlyShownIds) stmt.run(nowMs, id);
    }

    if (!chosen.length && recallState === "lexical") {
      recallState = "skipped";
    }
    return { items: chosen, state: recallState, explicitRecall };
  },
};
