/**
 * BYOK「云端递上下文 + 本地直调用户自带 API + 纯文字回写」对话流
 * - 请求云端 /api/kirino/context 时绝不携带用户 API Key 或截图
 * - 直接从用户客户端（浏览器或桌宠 Rust 通道）请求用户自填 Base URL
 * - 回复结束后仅回传纯文字轮次到 /api/kirino/turn-sync
 */

import { completionStream } from "./completionStream";
import { chatThread, rememberByok } from "./kirinoThread";
import { Message } from "./messages";
import { ByokConfig, isKirinoPetShell, normalizeChatCompletionsUrl } from "@/utils/byokConfig";

let onByokSyncedCallback: ((data: any) => void) | null = null;

export function setOnByokTurnSynced(cb: ((data: any) => void) | null) {
  onByokSyncedCallback = cb;
}

export async function fetchKirinoContext(query: string, mode: "chat" | "vision" = "chat", receipts: string[] = []) {
  const res = await fetch("/api/kirino/context", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ query: String(query || "").slice(0, 240), mode, receipts }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data?.ok || !data?.systemPrompt) {
    throw new Error(data?.error || `获取桐乃上下文失败 (${res.status})`);
  }
  return data as {
    ok: true;
    systemPrompt: string;
    scope: string;
    receipts: string[];
    tier: string;
    slot: string;
    qqBridgeState: string;
    l3State: string;
  };
}

export async function syncKirinoTurn(
  userText: string,
  assistantText: string,
  source: "byok-chat" | "byok-vision" = "byok-chat",
  scope?: string
) {
  const thread = chatThread();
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
      scope,
    }),
  });
  const data = await res.json().catch(() => null);
  if (chatThread() === thread && data?.ok && onByokSyncedCallback) {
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
  const last = messages[messages.length - 1];
  const lastUserText = last?.role === "user" ? last.content.trim().replace(/^\[neutral\]\s*/i, "") : "";
  if (!lastUserText) throw new Error("缺少本轮用户消息");
  const endpoint = normalizeChatCompletionsUrl(cfg.baseUrl);
  if (!endpoint) throw new Error("请先填写有效的 API Base URL");

  // The server verifies opaque receipts. Only this tab has the text used as prior BYOK turns.
  const thread = chatThread();
  if (thread.endpoint !== endpoint) {
    thread.endpoint = endpoint;
    thread.byok = [];
  }
  const active = () => chatThread() === thread && thread.endpoint === endpoint;
  await thread.pending;
  if (!active()) throw new Error("会话已切换");
  const ctx = await fetchKirinoContext(lastUserText, "chat", thread.byok.map((t) => t.id));
  if (!active()) throw new Error("会话已切换");
  const requestMessages = [{ role: "system", content: ctx.systemPrompt }];
  for (const id of ctx.receipts || []) {
    const turn = thread.byok.find((t) => t.id === id);
    if (turn) requestMessages.push({ role: "user", content: turn.user }, { role: "assistant", content: turn.assistant });
  }
  requestMessages.push({ role: "user", content: lastUserText });
  const save = (reply: string) => {
    if (!active() || !reply.trim()) return;
    const user = lastUserText.slice(0, 240);
    const assistant = reply.trim().slice(0, 400);
    thread.pending = syncKirinoTurn(user, assistant, "byok-chat", ctx.scope)
      .then((data) => {
        if (data?.ok) rememberByok(thread, endpoint, { id: data.receipt, user, assistant });
      })
      .catch(() => {});
  };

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
          save(replyText);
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
  return completionStream(reader, save);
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
