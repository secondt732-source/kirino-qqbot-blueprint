// 后台轻量小模型统一封装 (SiliconFlow Qwen3)
// 把群聊边缘续聊判断、群黑话提炼、Mem0 记忆去重从 DeepSeek 分流到低成本小模型，保留 DeepSeek 预算给主对话。

import { aurabotPath, deepSeekKey, siliconFlowKey } from './runtime.mjs';
import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

const LITE_MODEL = 'Qwen/Qwen3-30B-A3B-Instruct-2507';
const BALANCE_COOLDOWN_MS = 30 * 60_000;
// Each trip starts a new generation. A late 200/402 from the previous batch
// must neither unlock the circuit nor extend the cooldown.
let circuit = { until: 0, probing: false };

export function resetLiteCircuit() {
  circuit = { until: 0, probing: false };
}

function recordLiteSpend(usage, api) {
  try {
    const ledger = aurabotPath(api, 'modules-data', 'api-wallet', 'ledger.jsonl');
    mkdirSync(dirname(ledger), { recursive: true });
    const pt = Number(usage?.prompt_tokens || 0);
    const ct = Number(usage?.completion_tokens || 0);
    const estCny = (pt * 0.0007 + ct * 0.0028) / 1000;
    const ts = Date.now();
    const date = new Date(ts + 8 * 3600_000).toISOString().slice(0, 10);
    appendFileSync(ledger, JSON.stringify({ ts, date, provider: 'siliconflow', kind: 'llm', model: LITE_MODEL, units: pt + ct, estCny }) + '\n');
  } catch {}
}

export async function askLite({ system = '', prompt = '', maxTokens = 400, temperature = 0.2, timeoutMs = 8000, onError } = {}, api) {
  const current = circuit;
  if (current.until > Date.now() || current.probing) { onError?.("balance"); return null; }
  const apiKey = siliconFlowKey(api);
  if (!apiKey) { onError?.("configuration"); return null; }
  const messages = [];
  if (system) messages.push({ role: 'system', content: system });
  messages.push({ role: 'user', content: String(prompt || '') });
  // Preserve normal parallelism. After a 402 only the first caller tests recovery.
  if (current.until) current.probing = true;
  try {
    const res = await fetch('https://api.siliconflow.cn/v1/chat/completions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: LITE_MODEL, messages, max_tokens: maxTokens, temperature }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) {
      if (res.status === 402) {
        if (current === circuit) {
          circuit = { until: Date.now() + BALANCE_COOLDOWN_MS, probing: false };
          api?.log?.warn?.('[sf-lite] SiliconFlow 余额不足(402)，轻量模型熔断冷却 30 分钟');
        }
        onError?.("balance");
      } else {
        onError?.(res.status === 429 ? "rateLimit" : "http");
      }
      return null;
    }
    const data = await res.json();
    if (current === circuit && current.probing) resetLiteCircuit();
    recordLiteSpend(data?.usage, api);
    return String(data?.choices?.[0]?.message?.content || '').trim() || null;
  } catch (err) {
    onError?.(err?.name === "TimeoutError" ? "timeout" : "transport");
    return null;
  } finally {
    current.probing = false;
  }
}

function parseJsonPayload(raw, onError) {
  if (!raw) return null;
  const cleaned = raw.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
  try {
    return JSON.parse(cleaned);
  } catch {
    const m = cleaned.match(/[\[{][\s\S]*[\]}]/);
    if (!m) { onError?.("format"); return null; }
    try { return JSON.parse(m[0]); } catch { onError?.("format"); return null; }
  }
}

export async function askLiteJson(opts, api) {
  const raw = await askLite(opts, api);
  return parseJsonPayload(raw, opts?.onError);
}

export async function askDeepSeek({ system = '', prompt = '', maxTokens = 450, temperature = 0.85, timeoutMs = 12000, model = 'deepseek-chat', onError } = {}, api) {
  const apiKey = deepSeekKey(api);
  if (!apiKey) { onError?.("configuration"); return null; }
  const messages = [];
  if (system) messages.push({ role: 'system', content: system });
  messages.push({ role: 'user', content: String(prompt || '') });
  try {
    const res = await fetch('https://api.deepseek.com/chat/completions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, messages, max_tokens: maxTokens, temperature }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) {
      onError?.(res.status === 402 ? "balance" : res.status === 429 ? "rateLimit" : "http");
      return null;
    }
    const data = await res.json();
    return String(data?.choices?.[0]?.message?.content || '').trim() || null;
  } catch (err) {
    onError?.(err?.name === "TimeoutError" ? "timeout" : "transport");
    return null;
  }
}

export async function askDeepSeekJson(opts, api) {
  const raw = await askDeepSeek(opts, api);
  return parseJsonPayload(raw, opts?.onError);
}
