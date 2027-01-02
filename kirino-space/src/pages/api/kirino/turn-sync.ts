import type { NextApiRequest, NextApiResponse } from "next";
import { issueReceipt } from "@/server/kirinoTurns";
import { findForbiddenByokField } from "@/server/byokGuard";
import { getChatSession, handleInteract } from "@/server/kirinoDb";
import { processTurnMemoryAsync } from "@/server/kirinoExtractor";

/**
 * BYOK「回写本轮文字摘要」接口
 * - 强制校验登录态（绝不信 req.body.qq）
 * - 严禁接收/存储用户 API Key 或截图原图（命中直接 400）
 * - 强制 skipCloudLlm: true（仅更新好感/三轴情绪/0ms 规则抽取/异步回写 QQ 桥，零服务器模型扣费）
 */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "POST") {
    res.status(405).json({ ok: false, error: "Method Not Allowed" });
    return;
  }

  const session = getChatSession(req);
  if (!session) {
    res.status(401).json({ ok: false, error: "请先登录桐乃小屋后再同步对话记录" });
    return;
  }

  const forbidden = findForbiddenByokField(req.body);
  if (forbidden) {
    res.status(400).json({
      ok: false,
      error: "安全拦截：回写接口仅接收纯文字对话摘要，严禁上传 API Key 或截图",
      reason: forbidden,
    });
    return;
  }

  if (req.body?.scope !== undefined && req.body.scope !== session.scope) {
    res.status(409).json({ ok: false, error: "登录已切换，本轮不保存" });
    return;
  }
  const { qq } = session;
  const userText = String(req.body?.userText || "").trim().slice(0, 240);
  const assistantText = String(req.body?.assistantText || "").trim().slice(0, 400);
  const source = req.body?.source === "byok-vision" ? "byok-vision" : "byok-chat";

  if (!userText || !assistantText) {
    res.status(400).json({ ok: false, error: "缺少 userText 或 assistantText" });
    return;
  }

  const cleanReply = assistantText.replace(/^\[(?:happy|angry|sad|relaxed|surprised|neutral)\]\s*/i, "").trim();

  const interactRes = handleInteract(qq, {
    action: "chat_record",
    message: userText.slice(0, 80),
    reply: cleanReply.slice(0, 120),
  });

  const turn = source === "byok-chat" ? issueReceipt("byok-chat", session) : null;
  const extracted = await processTurnMemoryAsync({
    receipt: turn?.receipt,
    qq,
    userText,
    assistantText,
    nowMs: Date.now(),
    skipCloudLlm: true,
    origin: source,
  });

  res.status(200).json({
    ok: true,
    cloudLlmCalled: false,
    turnId: extracted.turnId,
    receipt: turn?.id,
    savedMemoriesCount: extracted.savedIds.length,
    adoption: interactRes.payload?.adoption,
    events: interactRes.payload?.events,
    newBadges: interactRes.payload?.newBadges || [],
  });
}
