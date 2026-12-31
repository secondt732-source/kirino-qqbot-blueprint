import type { NextApiRequest, NextApiResponse } from "next";
import { isDemoBotEnabled, OUTFIT_CATALOG } from "@/server/kirinoDb";

export default function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "GET") {
    res.status(405).json({ ok: false, error: "Method Not Allowed" });
    return;
  }
  res.status(200).json({
    ok: true,
    service: "kirino-amica",
    version: "vrm1-kirino-room-v2-pet-byok",
    demoBotButton: isDemoBotEnabled(),
    outfitsCount: OUTFIT_CATALOG.length,
  });
}
