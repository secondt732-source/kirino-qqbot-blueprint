import type { NextApiRequest, NextApiResponse } from "next";
import { createInviteCode, isDemoBotEnabled } from "@/server/kirinoDb";

const BOT_TOKEN = process.env.KIRINO_BOT_TOKEN || "dev-kirino-bot-token";
const PUBLIC_URL = process.env.KIRINO_PUBLIC_URL || "http://localhost:3000";

export default function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "POST") {
    res.status(405).json({ ok: false, error: "Method Not Allowed" });
    return;
  }

  const token = String(req.headers["x-bot-token"] || "");
  const body = req.body || {};
  const isLocalDemo = isDemoBotEnabled() && body.demo === true;

  if (!isLocalDemo && token !== BOT_TOKEN) {
    res.status(401).json({ ok: false, error: "Unauthorized bot token" });
    return;
  }

  try {
    const result = createInviteCode({
      qq: String(body.qq || ""),
      nickname: String(body.nickname || ""),
      groupId: String(body.groupId || ""),
    });
    const replyText = result.alreadyAdopted && result.hasPassword
      ? `哼，忘记小屋密码了吗？拿好这个一次性重置邀请码：【${result.code}】（仅限你的 QQ 号使用，30分钟有效、用完即作废），去 ${PUBLIC_URL} 点「忘记密码/重置」重设密码就行（存档不会丢，⚠️请勿使用真实 QQ 密码）。记得密码的话直接用 QQ 号+自设密码登录就好！`
      : result.alreadyAdopted
        ? `你之前领养过小屋但还没设置密码哦！一次性邀请码：【${result.code}】（仅限你的 QQ 号使用，30分钟有效），去 ${PUBLIC_URL} 用 QQ 号 + 自设密码 + 邀请码补设密码即可保留原存档继续玩（⚠️切勿使用真实 QQ 密码）！`
        : `哼，既然你这么诚心想照顾我，我就勉为其难给你一把钥匙吧！一次性注册邀请码：【${result.code}】（仅限你的 QQ 号使用，30分钟有效、用完即作废），快去 ${PUBLIC_URL} 用你的 QQ 号 + 自设密码 + 邀请码完成注册！（⚠️切勿填真实 QQ 密码，随便设个本站专用密码就行）`;
    res.status(200).json({ ok: true, ...result, url: PUBLIC_URL, replyText });
  } catch (err: any) {
    res.status(400).json({ ok: false, error: err?.message || "生成邀请码失败" });
  }
}
