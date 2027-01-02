import type { NextApiRequest, NextApiResponse } from "next";
import { confirmedHistory } from "@/server/kirinoTurns";
import { findForbiddenByokField } from "@/server/byokGuard";
import { buildKirinoTurnContext } from "@/server/kirinoContext";
import { formatAdoption, getAdoption, getChatSession } from "@/server/kirinoDb";

/**
 * BYOK「云端递上下文」接口
 * - 强制校验登录态（绝不信 req.body.qq）
 * - 严禁接收/存储用户 API Key 或桌面截图原图（命中直接 400）
 * - 仅返回组装好的桐乃人设 + 状态 + 本人隔离记忆 + QQ 桥记忆
 * - 不调用任何云端 LLM / 向量费用接口（仅本地缓存与可选 QQ 桥内网拉取；零模型扣费）
 */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "POST") {
    res.status(405).json({ ok: false, error: "Method Not Allowed" });
    return;
  }

  const session = getChatSession(req);
  if (!session) {
    res.status(401).json({ ok: false, error: "请先登录桐乃小屋后再获取上下文" });
    return;
  }

  const forbidden = findForbiddenByokField(req.body);
  if (forbidden) {
    res.status(400).json({
      ok: false,
      error: "安全拦截：本接口不接收 API Key 或截图原图，请仅在本地调用你自己的模型",
      reason: forbidden,
    });
    return;
  }

  const query = String(req.body?.query || "").trim().slice(0, 240);
  const mode = req.body?.mode === "vision" ? "vision" : "chat";

  const { qq, scope } = session;
  const history = mode === "vision" ? [] : confirmedHistory(session, "byok-chat", req.body?.receipts);
  const built = await buildKirinoTurnContext({
    history,
    qq,
    query,
    mode,
    nowMs: Date.now(),
    markShown: mode !== "vision",
    skipCloudEmbed: true,
  });
  if (!built) {
    res.status(404).json({ ok: false, error: "未找到领养档案，请重新登录后再试" });
    return;
  }

  const row = getAdoption(qq);
  const adoption = row ? formatAdoption(row, true) : null;

  res.status(200).json({
    ok: true,
    mode,
    systemPrompt: built.systemPrompt,
    scope,
    receipts: history.map((turn) => turn.id),
    stats: built.stats,
    tier: built.tier,
    slot: built.slot,
    l3State: built.l3State,
    qqBridgeState: built.qqBridgeState,
    cloudLlmCalled: false,
    adoption: adoption
      ? {
          nickname: adoption.nickname,
          outfit: adoption.roomState.outfit,
          affection: adoption.affection,
          mood: adoption.mood,
          energy: adoption.energy,
          hunger: adoption.hunger,
          closetUnlocked: adoption.closetUnlocked,
          closetOpen: adoption.closetOpen,
        }
      : null,
  });
}
