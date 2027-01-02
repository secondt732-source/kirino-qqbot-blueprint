import type { NextApiRequest, NextApiResponse } from "next";
import { buildKirinoTurnContext } from "@/server/kirinoContext";
import { getChatSession } from "@/server/kirinoDb";
import { confirmedHistory, issueReceipt } from "@/server/kirinoTurns";
import { processTurnMemoryAsync } from "@/server/kirinoExtractor";

/**
 * Server-side Kirino Chat Proxy (OpenAI-compatible /v1/chat/completions)
 * - Enforces authenticated session (`kirino_token` cookie or valid Bearer token; never trusts req.body.qq)
 * - Uses shared buildKirinoTurnContext (L0 -> L1 -> L2 + QQ summary -> L3 + QQ bridge memories <=900t)
 * - Keeps DEEPSEEK_API_KEY / SILICONFLOW_API_KEY strictly server-side
 * - After SSE ends, asynchronously persists turn, extracts long-term memories & pushes safely to QQ bridge
 */

export const config = {
  api: {
    bodyParser: true,
    responseLimit: false,
  },
};

function extractDeltaContent(line: string): { content?: string; usage?: { promptTokens?: number; cacheHitTokens?: number } } {
  const trimmed = line.trim();
  if (!trimmed.startsWith("data:")) return {};
  const payload = trimmed.slice(5).trim();
  if (!payload || payload === "[DONE]") return {};
  try {
    const json = JSON.parse(payload);
    const content = typeof json?.choices?.[0]?.delta?.content === "string" ? json.choices[0].delta.content : undefined;
    const usage = json?.usage
      ? {
          promptTokens: Number(json.usage.prompt_tokens ?? 0),
          cacheHitTokens: Number(json.usage.prompt_cache_hit_tokens ?? 0),
        }
      : undefined;
    return { content, usage };
  } catch {
    return {};
  }
}

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "POST") {
    res.status(405).json({ error: "Method Not Allowed" });
    return;
  }

  // Mandatory login verification (NEVER trust req.body.qq or client system messages)
  const session = getChatSession(req);
  if (!session) {
    res.status(401).json({ error: "请先登录桐乃小屋后再聊天" });
    return;
  }

  const deepseekKey = process.env.DEEPSEEK_API_KEY || "";
  const siliconKey = process.env.SILICONFLOW_API_KEY || "";
  const useDeepseek = Boolean(deepseekKey);
  const apiKey = useDeepseek ? deepseekKey : siliconKey;

  if (!apiKey) {
    res.status(500).json({ error: "Server LLM API key not configured in .env.local" });
    return;
  }

  const upstreamUrl = useDeepseek
    ? "https://api.deepseek.com/v1/chat/completions"
    : "https://api.siliconflow.cn/v1/chat/completions";
  const upstreamModel = useDeepseek
    ? process.env.KIRINO_DEEPSEEK_MODEL || "deepseek-chat"
    : process.env.KIRINO_SILICON_MODEL || "Qwen/Qwen2.5-7B-Instruct";

  const { qq } = session;
  const incoming = Array.isArray(req.body?.messages) ? req.body.messages : [];
  const last = incoming.at(-1);
  const lastUserText = last?.role === "user" && typeof last.content === "string"
    ? last.content.trim().replace(/^\[neutral\]\s*/i, "")
    : "";
  if (!lastUserText) {
    res.status(400).json({ error: "缺少本轮用户消息" });
    return;
  }
  const history = confirmedHistory(session, "chat", req.body?.receipts);
  const convoMessages = history.flatMap(({ user, assistant }) => [
    { role: "user", content: user },
    { role: "assistant", content: assistant },
  ]);
  convoMessages.push({ role: "user", content: lastUserText });

  const built = await buildKirinoTurnContext({
    qq,
    query: lastUserText,
    history,
    mode: "chat",
    nowMs: Date.now(),
    markShown: true,
  });
  if (!built) {
    res.status(404).json({ error: "未找到领养档案，请重新登录后再试" });
    return;
  }

  const { systemPrompt, stats, tier, slot, l3State, qqBridgeState, recallMs, qqBridgeMs } = built;

  const payload: Record<string, any> = {
    model: upstreamModel,
    messages: [{ role: "system", content: systemPrompt }, ...convoMessages],
    stream: true,
    max_tokens: 240,
    temperature: 0.85,
  };
  if (useDeepseek) {
    payload.stream_options = { include_usage: true };
  }

  try {
    const upstreamRes = await fetch(upstreamUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(payload),
    });

    if (!upstreamRes.ok || !upstreamRes.body) {
      const errText = await upstreamRes.text().catch(() => "");
      res.status(upstreamRes.status || 502).json({
        error: `Upstream LLM error (${upstreamRes.status})`,
        detail: errText.slice(0, 200),
      });
      return;
    }

    const { id, receipt } = issueReceipt("chat", session);
    res.setHeader("X-Kirino-Turn", id);
    res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");

    const reader = upstreamRes.body.getReader();
    const decoder = new TextDecoder("utf-8");
    let sseBuffer = "";
    let assistantReply = "";
    let completed = false;
    let promptTokens = 0;
    let cacheHitTokens = 0;

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = decoder.decode(value, { stream: true });
      sseBuffer += chunk;
      const lines = sseBuffer.split(/\r?\n/);
      sseBuffer = lines.pop() ?? "";
      for (const line of lines) {
        const trimmed = line.trim();
        if (trimmed.startsWith("data:") && trimmed.slice(5).trim() === "[DONE]") completed = true;
        const parsed = extractDeltaContent(line);
        if (parsed.content) assistantReply += parsed.content;
        if (parsed.usage) {
          promptTokens = parsed.usage.promptTokens || promptTokens;
          cacheHitTokens = parsed.usage.cacheHitTokens || cacheHitTokens;
        }
      }
      res.write(chunk);
    }
    if (sseBuffer.trim()) {
      const trimmedTail = sseBuffer.trim();
      if (trimmedTail.startsWith("data:") && trimmedTail.slice(5).trim() === "[DONE]") completed = true;
      const parsed = extractDeltaContent(sseBuffer);
      if (parsed.content) assistantReply += parsed.content;
      if (parsed.usage) {
        promptTokens = parsed.usage.promptTokens || promptTokens;
        cacheHitTokens = parsed.usage.cacheHitTokens || cacheHitTokens;
      }
    }
    res.end();

    // 脱敏统计日志（不含用户文本、回复内容或 QQ 号）
    console.info(
      "[kirino-chat]",
      JSON.stringify({
        tier,
        slot,
        l0: stats.l0Tokens,
        l1: stats.l1Tokens,
        l2: stats.l2Tokens,
        l3: stats.l3Tokens,
        total: stats.totalTokens,
        l2Count: stats.l2Count,
        l3Count: stats.l3Count,
        l3State,
        qqBridgeState,
        recallMs,
        qqBridgeMs,
        promptTokens,
        cacheHitTokens,
      })
    );

    // Insert synchronously after ending SSE so a fast follow-up sees this turn.
    // Keep remote extraction asynchronous and never store a truncated stream as a reply.
    if (completed && assistantReply.trim()) {
      void processTurnMemoryAsync({
        qq,
        userText: lastUserText,
        assistantText: assistantReply,
        receipt,
      }).catch(() => {
        console.warn("[kirino-chat] async memory extraction failed");
      });
    }
  } catch (err: any) {
    if (!res.headersSent) {
      res.status(500).json({ error: err?.message || "Kirino chat proxy failed" });
    } else {
      res.end();
    }
  }
}
