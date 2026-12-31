import type { NextApiRequest, NextApiResponse } from "next";
import {
  BADGE_CATALOG,
  formatAdoption,
  getRecentEvents,
  isAdminQq,
  OUTFIT_CATALOG,
  redeemInviteCode,
  syncRowBadges,
} from "@/server/kirinoDb";

export default function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "POST") {
    res.status(405).json({ ok: false, error: "Method Not Allowed" });
    return;
  }

  const { qq, code, password } = req.body || {};
  const result = redeemInviteCode({
    qq: String(qq || ""),
    code: String(code || ""),
    password: password ? String(password) : undefined,
  });
  if (!result.ok) {
    res.status(400).json(result);
    return;
  }

  const { newBadges } = syncRowBadges(result.adoption);
  res.setHeader(
    "Set-Cookie",
    `kirino_token=${result.token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000`
  );
  res.status(200).json({
    ok: true,
    isNew: result.isNew,
    token: result.token,
    isAdmin: isAdminQq(result.adoption.qq),
    adoption: formatAdoption(result.adoption, true),
    outfits: OUTFIT_CATALOG,
    events: getRecentEvents(result.adoption.qq, 15),
    badgeCatalog: BADGE_CATALOG,
    newBadges,
  });
}
