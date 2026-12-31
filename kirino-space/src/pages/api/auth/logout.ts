import type { NextApiRequest, NextApiResponse } from "next";
import { db, getAuthToken } from "@/server/kirinoDb";

export default function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "POST") {
    res.status(405).json({ ok: false, error: "Method Not Allowed" });
    return;
  }
  const token = getAuthToken(req);
  if (token) {
    db.prepare("DELETE FROM sessions WHERE token = ?").run(token);
  }
  res.setHeader("Set-Cookie", "kirino_token=; Path=/; HttpOnly; Max-Age=0");
  res.status(200).json({ ok: true });
}
