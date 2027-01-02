/**
 * 桐乃小屋异步轮次落库与长期记忆抽取（绝不阻塞主对话回复）
 * - SSE 完成后立即记录完整轮次，异步抽取不阻塞下一条
 * - 1) 完整轮次入 kirino_chat_turns（剥除首部表情标签，不与 events_log 重复记账）
 * - 2) 异步更新三轴情绪并刷新 L1 Prompt 缓存
 * - 3) 规则快路径（0ms LLM）抽取 taboo / promise / preference
 * - 4) 按需触发轻量 LLM（SiliconFlow Qwen3-30B）抽取，强制原话 quote 子串校验 + PII 脱敏 + 402/429 熔断
 * - 5) 异步回填新记忆的 BAAI/bge-m3 向量（3000ms 后台超时）
 */

import { db, getEmotionRow, refreshPromptCache, saveEmotionRow } from "./kirinoDb";
import {
  CIRCUIT_COOLDOWN_MS,
  fetchSiliconEmbeddings,
  isCircuitOpen,
  PRIORITY_VALUE_LIMIT,
  promiseDueMs,
  strictProfileText,
  tripVectorCircuit,
  updateMemoryEmbedding,
  upsertMemory,
  VECTOR_BG_TIMEOUT_MS,
} from "./kirinoMemory";
import { beijingDay, DAY_MS, MEMORY_KINDS, MemoryKind, nextEmotionForChat, normalizedText } from "./kirinoPrompt";
import { pushMemoryToQqAsync } from "./qqBridge";

const LITE_LLM_MODEL = "Qwen/Qwen3-30B-A3B-Instruct-2507";
const LITE_TIMEOUT_MS = 6000;

const HIGH_SIGNAL_RE = /约定|明天|后天|喜欢|讨厌|记住|下次|一起|我是|我在|最爱|平时|准备|打算|答应|别再|不要|不许|说好|介意/;
const RECALL_QUESTION_RE = /(?:还记得|记不记得)|(?:约好|说好|约定|说过|提过)(?:了)?(?:什么|啥|哪件事|来着)/;
const TABOO_RE = /(?:别|不要|不许|不想).{0,12}(?:拿|提|聊|叫|喊|说|玩笑|开玩笑|调侃)|我.{0,10}(?:介意|不喜欢被)/;
const PROMISE_RE = /(?:我(?:答应|保证)|我们约好|约好(?:了)?|说定了|约定|咱们约)/;
const RANGE_DATE_RE = /\b\d{4}-\d{2}-\d{2}\b|今天|明天|后天/;
const PREF_RE = /我(?:最?喜欢|最爱|偏爱|讨厌|受不了|不爱吃|不爱看|爱吃|爱喝|爱看|爱玩|常玩)([^，。！？；,!?;]{1,24})/;

const EXTRACT_SYSTEM = `你是严格的信息抽取器。仅从【用户本轮原话】中抽取用户明确陈述的长期事实/偏好/雷点/约定/未完话题/专属梗/分工/里程碑。
只输出严格 JSON：{"items":[{"kind":"taboo|promise|thread|preference|milestone|fact|joke|role","text":"短句结论","quote":"原话逐字子串","due_date":"YYYY-MM-DD或null"}]}
规则：
1. quote 必须是用户原话逐字子串，text 必须直接概括自 quote（保留核心用词），严禁脑补或推断他人信息。
2. 禁止抽取年龄、真实姓名、手机号、邮箱、QQ号、住址、学校公司、健康、财务、密码、密钥。
3. 无明确信息输出 {"items":[]}。`;

export interface ExtractedCandidate {
  kind: MemoryKind;
  text: string;
  quote: string;
  dueDate?: string | null;
}

export function stripLeadingEmotionTag(text: string): string {
  return String(text || "").replace(/^\[(?:happy|angry|sad|relaxed|surprised|neutral)\]\s*/i, "").trim();
}

// Questions, quotations, hypotheticals and reported speech do not assert personal facts.
const UNCONFIRMED = /[?？]|[“「『"]|(?:如果|假如|假设|你猜|你以为|你觉得|难道|要是|不是我|谁说|他说|她说|朋友说|同学说|台词|举个例子)|(?:吗|么|什么|啥|来着)[！!。\s]*$/;

export function shouldTriggerLiteExtract(userText: string): boolean {
  const clean = String(userText || "").trim();
  if (RECALL_QUESTION_RE.test(clean) || UNCONFIRMED.test(clean)) return false;
  return Array.from(clean).length >= 6 && HIGH_SIGNAL_RE.test(clean);
}

/**
 * 规则快路径（0ms LLM 成本，直接从用户本轮原话提取高确定性记忆）
 */
export function extractExplicitCandidates(userText: string, nowMs = Date.now()): ExtractedCandidate[] {
  const clean = String(userText || "").normalize("NFKC").trim();
  if (!clean || UNCONFIRMED.test(clean) || RECALL_QUESTION_RE.test(clean)) return [];
  const results: ExtractedCandidate[] = [];

  if (TABOO_RE.test(clean)) {
    const safe = strictProfileText(clean, PRIORITY_VALUE_LIMIT);
    if (safe) {
      results.push({ kind: "taboo", text: safe, quote: safe, dueDate: null });
    }
  }

  if (PROMISE_RE.test(clean)) {
    const safe = strictProfileText(clean, PRIORITY_VALUE_LIMIT);
    if (safe) {
      const timing = clean.match(RANGE_DATE_RE)?.[0] || "";
      let dueDate: string | null = null;
      if (timing) {
        const rel = ["今天", "明天", "后天"].indexOf(timing);
        const candidateDue = rel >= 0 ? beijingDay(nowMs + rel * DAY_MS) : timing;
        if (Number.isFinite(promiseDueMs(candidateDue))) dueDate = candidateDue;
      }
      const action = normalizedText(safe.replace(PROMISE_RE, "").replace(RANGE_DATE_RE, ""));
      if (action.length >= 2) {
        results.push({ kind: "promise", text: safe, quote: safe, dueDate });
      }
    }
  }

  const prefMatch = clean.match(PREF_RE);
  if (prefMatch) {
    const tail = prefMatch[1] || "";
    const phrase = prefMatch[0].trim();
    if (!/(?:什么|啥|吗|么|\?|？)\s*$/.test(tail)) {
      const safe = strictProfileText(phrase, 64);
      if (safe && normalizedText(tail).length >= 1) {
        results.push({ kind: "preference", text: safe, quote: safe, dueDate: null });
      }
    }
  }

  return results;
}

/**
 * 强制校验轻量 LLM 抽取结果：
 * 1) kind 必须在 8 类枚举内
 * 2) quote 必须逐字出现在用户原话中
 * 3) normalized(quote) 必须包含 normalized(text)（防脑补）
 * 4) text/quote 均必须通过 strictProfileText（防 PII/密钥/提示词注入）
 */
export function validateExtractedItems(rawItems: unknown, userText: string): ExtractedCandidate[] {
  if (!Array.isArray(rawItems)) return [];
  const normUser = String(userText || "").normalize("NFKC");
  const valid: ExtractedCandidate[] = [];

  for (const raw of rawItems.slice(0, 6)) {
    if (!raw || typeof raw !== "object") continue;
    const kind = String((raw as any).kind || "");
    if (!(MEMORY_KINDS as readonly string[]).includes(kind)) continue;
    const typedKind = kind as MemoryKind;

    const maxLen = typedKind === "taboo" || typedKind === "promise" ? PRIORITY_VALUE_LIMIT : 64;
    const text = strictProfileText((raw as any).text, maxLen);
    const quote = strictProfileText((raw as any).quote, 180);
    if (!text || !quote) continue;
    if (!normUser.includes(quote)) continue;
    if (!normalizedText(quote).includes(normalizedText(text))) continue;

    let dueDate: string | null = null;
    if (typedKind === "promise" && typeof (raw as any).due_date === "string" && Number.isFinite(promiseDueMs((raw as any).due_date))) {
      dueDate = (raw as any).due_date;
    }
    valid.push({ kind: typedKind, text, quote, dueDate });
  }
  return valid;
}

function parseJsonObject(raw: string): any | null {
  const cleaned = String(raw || "")
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/, "")
    .trim();
  if (!cleaned) return null;
  try {
    return JSON.parse(cleaned);
  } catch {
    const match = cleaned.match(/\{[\s\S]*\}/);
    if (!match) return null;
    try {
      return JSON.parse(match[0]);
    } catch {
      return null;
    }
  }
}

async function callLiteExtract(userText: string, nowMs: number): Promise<any[]> {
  if (isCircuitOpen(nowMs)) return [];
  const apiKey = process.env.SILICONFLOW_API_KEY || "";
  if (!apiKey) return [];

  try {
    const today = beijingDay(nowMs);
    const res = await fetch("https://api.siliconflow.cn/v1/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model: LITE_LLM_MODEL,
        temperature: 0.1,
        max_tokens: 260,
        messages: [
          { role: "system", content: EXTRACT_SYSTEM },
          { role: "user", content: `今天是${today}（北京时间）。\n【用户本轮原话】${userText}` },
        ],
      }),
      signal: AbortSignal.timeout(LITE_TIMEOUT_MS),
    });
    if (!res.ok) {
      if (res.status === 402 || res.status === 429) {
        tripVectorCircuit(Date.now(), CIRCUIT_COOLDOWN_MS);
      }
      return [];
    }
    const json = await res.json();
    const content = String(json?.choices?.[0]?.message?.content || "");
    const parsed = parseJsonObject(content);
    return Array.isArray(parsed?.items) ? parsed.items : [];
  } catch {
    return [];
  }
}

export async function processTurnMemoryAsync({
  qq,
  userText,
  assistantText,
  nowMs = Date.now(),
  skipCloudLlm = false,
  origin = "chat",
  receipt,
  liteExtract,
  embedBackfill,
}: {
  qq: string;
  userText: string;
  assistantText: string;
  nowMs?: number;
  skipCloudLlm?: boolean;
  origin?: "chat" | "byok-chat" | "byok-vision";
  receipt?: string;
  liteExtract?: (text: string) => Promise<any[]>;
  embedBackfill?: (texts: string[]) => Promise<number[][] | null>;
}): Promise<{ turnId: number; savedIds: number[] }> {
  const cleanUser = String(userText || "").trim().slice(0, 240);
  const cleanAssistant = stripLeadingEmotionTag(assistantText).slice(0, 400);
  if (!cleanUser || !/^\d{5,15}$/.test(String(qq || ""))) {
    return { turnId: 0, savedIds: [] };
  }

  // 1) 完整聊天轮次落库（不写 events_log，不重复加好感）
  const turnRes = db
    .prepare("INSERT INTO kirino_chat_turns (qq, user_text, assistant_text, created_at, receipt) VALUES (?, ?, ?, ?, ?)")
    .run(qq, cleanUser, cleanAssistant, nowMs, origin !== "byok-vision" && cleanAssistant ? receipt ?? null : null);
  const turnId = Number(turnRes.lastInsertRowid);

  // 2) 异步更新三轴情绪并刷新 L1 Prompt 缓存
  try {
    const prevEmotion = getEmotionRow(qq);
    const nextEmotion = nextEmotionForChat(prevEmotion, cleanUser, nowMs);
    saveEmotionRow(qq, nextEmotion);
    refreshPromptCache(qq, undefined, nowMs);
  } catch {
    // 吞异常，不影响抽取
  }

  // Vision screen-roast turns only record emotion/turn, never extract fake memories from prompt text
  if (origin === "byok-vision") {
    db.prepare("UPDATE kirino_chat_turns SET extracted_at = ? WHERE id = ?").run(Date.now(), turnId);
    return { turnId, savedIds: [] };
  }

  // 3) 规则快路径 + 按需轻量 LLM 抽取（BYOK 模式下强制 skipCloudLlm=true，零服务器模型扣费）
  const savedMap = new Map<number, string>();
  const bridgePushItems: Array<{ kind: MemoryKind; text: string; quote?: string; dueDate?: string | null; importance?: number }> = [];
  const explicit = extractExplicitCandidates(cleanUser, nowMs);
  for (const cand of explicit) {
    const r = upsertMemory({
      qq,
      kind: cand.kind,
      text: cand.text,
      quote: cand.quote,
      dueDate: cand.dueDate ?? null,
      source: "self-stated",
      confidence: 1.0,
      nowMs,
    });
    if (r.saved && r.id) {
      savedMap.set(r.id, cand.text);
      bridgePushItems.push({ kind: cand.kind, text: cand.text, quote: cand.quote, dueDate: cand.dueDate ?? null, importance: 0.85 });
    }
  }

  if (!skipCloudLlm && shouldTriggerLiteExtract(cleanUser)) {
    try {
      const rawItems = liteExtract
        ? await liteExtract(cleanUser)
        : await callLiteExtract(cleanUser, nowMs);
      const validated = validateExtractedItems(rawItems, cleanUser);
      for (const cand of validated) {
        const r = upsertMemory({
          qq,
          kind: cand.kind,
          text: cand.text,
          quote: cand.quote,
          dueDate: cand.dueDate ?? null,
          source: "self-stated",
          confidence: 0.9,
          nowMs,
        });
        if (r.saved && r.id) {
          savedMap.set(r.id, cand.text);
          bridgePushItems.push({ kind: cand.kind, text: cand.text, quote: cand.quote, dueDate: cand.dueDate ?? null, importance: 0.8 });
        }
      }
    } catch {
      // 忽略轻量 LLM 异常
    }
  }

  db.prepare("UPDATE kirino_chat_turns SET extracted_at = ? WHERE id = ?").run(Date.now(), turnId);

  // 3b) 异步脱敏回写至 QQ 侧对应私聊记忆（带幂等键防重，绝不回声）
  if (bridgePushItems.length > 0) {
    pushMemoryToQqAsync({
      qq,
      items: bridgePushItems,
      origin,
      nowMs,
    });
  }

  // 4) 异步补算向量（BYOK 模式跳过云端向量调用，确保零服务端 API 费用）
  const entries = Array.from(savedMap.entries());
  if (!skipCloudLlm && entries.length > 0) {
    try {
      const texts = entries.map(([, text]) => text);
      let vectors: number[][] | null = null;
      if (embedBackfill) {
        vectors = await embedBackfill(texts);
      } else {
        const res = await fetchSiliconEmbeddings(texts, { timeoutMs: VECTOR_BG_TIMEOUT_MS, nowMs: Date.now() });
        if (res.status === "ok") vectors = res.vectors;
      }
      if (vectors && vectors.length === entries.length) {
        entries.forEach(([id], i) => {
          if (Array.isArray(vectors![i]) && vectors![i].length > 0) {
            updateMemoryEmbedding(id, vectors![i]);
          }
        });
      }
    } catch {
      // 忽略向量回填异常
    }
  }

  return { turnId, savedIds: entries.map(([id]) => id) };
}
