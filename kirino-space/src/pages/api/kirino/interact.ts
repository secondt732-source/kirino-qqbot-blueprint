import type { NextApiRequest, NextApiResponse } from "next";
import { getAuthToken, getSessionQq, handleInteract } from "@/server/kirinoDb";

export default function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "POST") {
    res.status(405).json({ ok: false, error: "Method Not Allowed" });
    return;
  }
  const qq = getSessionQq(getAuthToken(req));
  if (!qq) {
    res.status(401).json({ ok: false, error: "请先输入 QQ 号和邀请码解锁小屋" });
    return;
  }
  const { status, payload } = handleInteract(qq, req.body || {});
  res.status(status).json(payload);
}
