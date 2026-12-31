import type { NextApiRequest, NextApiResponse } from "next";
import {
  formatAdoption,
  getAdoption,
  getAuthToken,
  getRecentEvents,
  getSessionQq,
} from "@/server/kirinoDb";

export default function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "GET") {
    res.status(405).json({ ok: false, error: "Method Not Allowed" });
    return;
  }
  const targetQq = String(req.query.qq || "").trim();
  if (!/^\d{5,15}$/.test(targetQq)) {
    res.status(400).json({ ok: false, error: "QQ 号格式不正确" });
    return;
  }
  const target = getAdoption(targetQq);
  if (!target) {
    res.status(404).json({ ok: false, error: "这位群友还没有领养桐乃哦" });
    return;
  }
  const viewerQq = getSessionQq(getAuthToken(req));
  const isOwner = viewerQq === targetQq;
  res.status(200).json({
    ok: true,
    isOwner,
    adoption: formatAdoption(target, isOwner),
    events: getRecentEvents(targetQq, 12),
  });
}
