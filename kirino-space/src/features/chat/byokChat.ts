/**
 * BYOK「云端递上下文 + 本地直调用户自带 API + 纯文字回写」对话流
 * - 请求云端 /api/kirino/context 时绝不携带用户 API Key 或截图
 * - 直接从用户客户端（浏览器或桌宠 Rust 通道）请求用户自填 Base URL
 * - 回复结束后仅回传纯文字轮次到 /api/kirino/turn-sync
 */

import { Message } from "./messages";
import { ByokConfig, isKirinoPetShell, normalizeChatCompletionsUrl } from "@/utils/byokConfig";

let onByokSyncedCallback: ((data: any) => void) | null = null;

export function setOnByokTurnSynced(cb: ((data: any) => void) | null) {
  onByokSyncedCallback = cb;
}

export async function fetchKirinoContext(query: string, mode: "chat" | "vision" = "chat") {
  const res = await fetch("/api/kirino/context", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ query: String(query || "").slice(0, 240), mode }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data?.ok || !data?.systemPrompt) {
    throw new Error(data?.error || `获取桐乃上下文失败 (${res.status})`);
  }
  return data as {
    ok: true;
    systemPrompt: string;
    tier: string;
    slot: string;
    qqBridgeState: string;
    l3State: string;
  };
}

export async function syncKirinoTurn(
  userText: string,
  assistantText: string,
  source: "byok-chat" | "byok-vision" = "byok-chat"
) {
  const cleanUser = String(userText || "").trim().slice(0, 240);
  const cleanAssistant = String(assistantText || "").trim().slice(0, 400);
  if (!cleanUser || !cleanAssistant) return null;
  const res = await fetch("/api/kirino/turn-sync", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      userText: cleanUser,
      assistantText: cleanAssistant,
      source,
    }),
  });
  const data = await res.json().catch(() => null);
  if (data?.ok && onByokSyncedCallback) {
    try {
      onByokSyncedCallback(data);
    } catch {}
  }
  return data;
}

export async function getByokChatResponseStream(
  messages: Message[],
  cfg: ByokConfig
): Promise<ReadableStream<string>> {
  const convoMessages = messages
    .filter((m) => m && m.role !== "system" && typeof m.content === "string" && m.content.trim())
    .slice(-16)
    .map((m) => ({
      role: m.role === "assistant" ? "assistant" : "user",
      content: String(m.content),
    }));

  let lastUserText = "";
  for (let i = convoMessages.length - 1; i >= 0; i--) {
    if (convoMessages[i].role === "user") {
      lastUserText = convoMessages[i].content.replace(/^\[neutral\]\s*/i, "").trim();
      break;
    }
  }

  // 1) Fetch server-assembled persona + memory + QQ bridge context (ZERO API Key sent!)
  const ctx = await fetchKirinoContext(lastUserText, "chat");
  const requestMessages = [{ role: "system", content: ctx.systemPrompt }, ...convoMessages];
  const endpoint = normalizeChatCompletionsUrl(cfg.baseUrl);
  if (!endpoint) throw new Error("请先填写有效的 API Base URL");

  // 2) In desktop pet shell, route via Rust native command (avoids CORS & isolates API key)
  if (isKirinoPetShell()) {
    const invoke = (window as any).__TAURI_INTERNALS__?.invoke;
    if (typeof invoke === "function") {
      const replyText = String(
        await invoke("byok_chat_complete", {
          messages: requestMessages,
          maxTokens: 240,
          temperature: 0.85,
        })
      );
      return new ReadableStream<string>({
        start(controller) {
          if (replyText) controller.enqueue(replyText);
          controller.close();
          if (lastUserText && replyText.trim()) {
            void syncKirinoTurn(lastUserText, replyText, "byok-chat").catch(() => {});
          }
        },
      });
    }
  }

  // 3) Direct browser SSE call to user's own LLM endpoint (NEVER touches our server!)
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (cfg.apiKey?.trim() && cfg.apiKey !== "__STORED_IN_SHELL__") {
    headers.Authorization = `Bearer ${cfg.apiKey.trim()}`;
  }

  const res = await fetch(endpoint, {
    method: "POST",
    headers,
    body: JSON.stringify({
      model: cfg.model.trim(),
      messages: requestMessages,
      stream: true,
      max_tokens: 240,
      temperature: 0.85,
    }),
  });

  if (!res.ok || !res.body) {
    if (res.status === 401) throw new Error("自带 API Key 无效或未授权 (401)");
    if (res.status === 402) throw new Error("自带 API 账户余额不足 (402)");
    throw new Error(`自带 API 请求失败 (${res.status})`);
  }

  const reader = res.body.getReader();
  return new ReadableStream<string>({
    async start(controller) {
      const decoder = new TextDecoder("utf-8");
      let buffer = "";
      let combined = "";
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split(/\r?\n/);
          buffer = lines.pop() ?? "";
          for (const rawLine of lines) {
            const line = rawLine.trim();
            if (!line || !line.startsWith("data:")) continue;
            const payload = line.slice(5).trim();
            if (!payload || payload === "[DONE]") continue;
            try {
              const json = JSON.parse(payload);
              const piece = json?.choices?.[0]?.delta?.content;
              if (typeof piece === "string" && piece) {
                combined += piece;
                controller.enqueue(piece);
              }
            } catch {}
          }
        }
        if (lastUserText && combined.trim()) {
          void syncKirinoTurn(lastUserText, combined, "byok-chat").catch(() => {});
        }
      } catch (err) {
        controller.error(err);
      } finally {
        reader.releaseLock();
        controller.close();
      }
    },
    async cancel() {
      await reader.cancel().catch(() => {});
      reader.releaseLock();
    },
  });
}

/**
 * 网页端手动截屏发给用户自带视觉模型（截图仅驻留浏览器内存，绝不上传云端服务器）
 */
export async function webCaptureScreenAndRoast(cfg: ByokConfig, systemPrompt: string): Promise<string> {
  if (!navigator.mediaDevices?.getDisplayMedia) {
    throw new Error("当前浏览器不支持屏幕抓取，推荐使用桐乃桌宠桌面端");
  }
  const stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
  let dataUrl = "";
  try {
    const video = document.createElement("video");
    video.srcObject = stream;
    video.muted = true;
    await video.play();
    await new Promise((r) => setTimeout(r, 150));
    const maxW = 1280;
    const vw = video.videoWidth || 1280;
    const vh = video.videoHeight || 720;
    const scale = Math.min(1, maxW / vw);
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(vw * scale));
    canvas.height = Math.max(1, Math.round(vh * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("无法创建截图画布");
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    dataUrl = canvas.toDataURL("image/jpeg", 0.72);
  } finally {
    stream.getTracks().forEach((t) => t.stop());
  }

  const endpoint = normalizeChatCompletionsUrl(cfg.baseUrl);
  const model = (cfg.visionModel || cfg.model || "").trim();
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (cfg.apiKey?.trim()) headers.Authorization = `Bearer ${cfg.apiKey.trim()}`;

  const res = await fetch(endpoint, {
    method: "POST",
    headers,
    body: JSON.stringify({
      model,
      max_tokens: 180,
      temperature: 0.85,
      messages: [
        { role: "system", content: systemPrompt },
        {
          role: "user",
          content: [
            { type: "text", text: "看看我现在屏幕上在干嘛，用桐乃的口吻吐槽 1～2 句（句首带表情标签）。" },
            { type: "image_url", image_url: { url: dataUrl } },
          ],
        },
      ],
    }),
  });
  dataUrl = "";
  if (!res.ok) {
    throw new Error(`视觉模型请求失败 (${res.status})，请确认所填视觉模型支持图片输入`);
  }
  const json = await res.json();
  const reply = String(json?.choices?.[0]?.message?.content || "").trim();
  if (!reply) throw new Error("视觉模型没有返回文字");
  return reply;
}
