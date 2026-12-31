import type { NextApiRequest, NextApiResponse } from "next";
import {
  addEvent,
  db,
  getAdoption,
  getAuthToken,
  getRecentEvents,
  getSessionQq,
} from "@/server/kirinoDb";

export default function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "POST") {
    res.status(405).json({ ok: false, error: "Method Not Allowed" });
    return;
  }
  const targetQq = String(req.query.qq || "").trim();
  const target = getAdoption(targetQq);
  if (!target) {
    res.status(404).json({ ok: false, error: "这位群友还没有领养桐乃哦" });
    return;
  }
  const viewerQq = getSessionQq(getAuthToken(req));
  if (!viewerQq) {
    res.status(401).json({ ok: false, error: "请先解锁自己的小屋再串门哦" });
    return;
  }
  const viewer = getAdoption(viewerQq);
  const note = String(req.body?.message || "来串门摸了摸桐乃！").trim().slice(0, 60);
  const newMood = Math.min(100, target.mood + 2);
  db.prepare("UPDATE adoptions SET mood = ? WHERE qq = ?").run(newMood, targetQq);
  addEvent(targetQq, viewerQq, viewer?.nickname || viewerQq, "visit", `串门留言：${note}`);
  res.status(200).json({
    ok: true,
    reply: `哦，是 ${viewer?.nickname || "群友"} 来串门呀？欢迎参观，不过不许乱翻我东西哦！`,
    vrma: "peaceSign.vrma",
    expression: "happy",
    events: getRecentEvents(targetQq, 12),
  });
}
