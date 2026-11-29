// 后台轻量小模型统一封装 (SiliconFlow Qwen/Qwen2.5-7B-Instruct)
// 把群聊边缘续聊判断、群黑话提炼、Mem0 记忆去重从 DeepSeek 分流到低成本小模型，保留 DeepSeek 预算给主对话。

import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';

const SF_CFG_PATH = '/home/ubuntu/.dsh/plugins-data/aurabot/local/siliconflow-tts.json';
const LITE_MODEL = 'Qwen/Qwen3-30B-A3B-Instruct-2507';
const WALLET_LEDGER = '/home/ubuntu/.dsh/plugins-data/aurabot/modules-data/api-wallet/ledger.jsonl';
function recordLiteSpend(usage) {
  try {
    mkdirSync('/home/ubuntu/.dsh/plugins-data/aurabot/modules-data/api-wallet', { recursive: true });
    const pt = Number(usage?.prompt_tokens || 0);
    const ct = Number(usage?.completion_tokens || 0);
    const estCny = (pt * 0.0007 + ct * 0.0028) / 1000;
    const ts = Date.now();
    const date = new Date(ts + 8 * 3600_000).toISOString().slice(0, 10);
    appendFileSync(WALLET_LEDGER, JSON.stringify({ ts, date, provider: 'siliconflow', kind: 'llm', model: LITE_MODEL, units: pt + ct, estCny }) + '\n');
  } catch {}
}

function getApiKey() {
  try {
    if (!existsSync(SF_CFG_PATH)) return '';
    return String(JSON.parse(readFileSync(SF_CFG_PATH, 'utf8')).apiKey || '').trim();
  } catch { return ''; }
}

export async function askLite({ system = '', prompt = '', maxTokens = 400, temperature = 0.2, timeoutMs = 8000 } = {}) {
  const apiKey = getApiKey();
  if (!apiKey) return null;
  const messages = [];
  if (system) messages.push({ role: 'system', content: system });
  messages.push({ role: 'user', content: String(prompt || '') });
  try {
    const res = await fetch('https://api.siliconflow.cn/v1/chat/completions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: LITE_MODEL, messages, max_tokens: maxTokens, temperature }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return null;
    const data = await res.json();
    recordLiteSpend(data?.usage);
    return String(data?.choices?.[0]?.message?.content || '').trim() || null;
  } catch {
    return null;
  }
}

export async function askLiteJson(opts) {
  const raw = await askLite(opts);
  if (!raw) return null;
  const cleaned = raw.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
  try {
    return JSON.parse(cleaned);
  } catch {
    const m = cleaned.match(/[\[{][\s\S]*[\]}]/);
    if (!m) return null;
    try { return JSON.parse(m[0]); } catch { return null; }
  }
}
