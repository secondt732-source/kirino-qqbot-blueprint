import type { NextApiRequest, NextApiResponse } from "next";
import { getAuthToken, getSessionQq, submitFeedback } from "@/server/kirinoDb";

export default function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "POST") {
    res.status(405).json({ ok: false, error: "Method Not Allowed" });
    return;
  }

  const qq = getSessionQq(getAuthToken(req));
  if (!qq) {
    res.status(401).json({ ok: false, error: "请先登录后再提交反馈哦" });
    return;
  }

  const body = req.body && typeof req.body === "object" ? req.body : {};
  const { status, payload } = submitFeedback({
    qq,
    category: body.category,
    content: body.content,
    viewport: body.viewport,
  });
  res.status(status).json(payload);
}
