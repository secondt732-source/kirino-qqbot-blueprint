import type { NextApiRequest, NextApiResponse } from "next";
import { listPlaza, parseRoomState } from "@/server/kirinoDb";

export default function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "GET") {
    res.status(405).json({ ok: false, error: "Method Not Allowed" });
    return;
  }
  const rows = listPlaza(30);
  res.status(200).json({
    ok: true,
    rooms: rows.map((r: any) => {
      const rs = parseRoomState(r.room_state_json);
      return {
        qq: r.qq,
        nickname: r.nickname,
        affection: r.affection,
        mood: r.mood,
        outfit: rs.outfit,
        closetUnlocked: Boolean(r.closet_unlocked),
        lastActiveAt: r.last_active_at,
      };
    }),
  });
}
