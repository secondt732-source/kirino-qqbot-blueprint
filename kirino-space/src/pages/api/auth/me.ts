import type { NextApiRequest, NextApiResponse } from "next";
import {
  BADGE_CATALOG,
  formatAdoption,
  getAdoption,
  getAuthToken,
  getRecentEvents,
  getSessionQq,
  isAdminQq,
  isDemoBotEnabled,
  OUTFIT_CATALOG,
  syncRowBadges,
} from "@/server/kirinoDb";

export default function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "GET") {
    res.status(405).json({ ok: false, error: "Method Not Allowed" });
    return;
  }

  const qq = getSessionQq(getAuthToken(req));
  if (!qq) {
    res.status(200).json({
      ok: true,
      authenticated: false,
      isAdmin: false,
      demoBotButton: isDemoBotEnabled(),
      outfits: OUTFIT_CATALOG,
      badgeCatalog: BADGE_CATALOG,
    });
    return;
  }

  const adoption = getAdoption(qq);
  if (!adoption) {
    res.status(200).json({
      ok: true,
      authenticated: false,
      isAdmin: false,
      demoBotButton: isDemoBotEnabled(),
      outfits: OUTFIT_CATALOG,
      badgeCatalog: BADGE_CATALOG,
    });
    return;
  }

  const { newBadges } = syncRowBadges(adoption);
  res.status(200).json({
    ok: true,
    authenticated: true,
    isAdmin: isAdminQq(qq),
    demoBotButton: isDemoBotEnabled(),
    adoption: formatAdoption(adoption, true),
    outfits: OUTFIT_CATALOG,
    events: getRecentEvents(qq, 15),
    badgeCatalog: BADGE_CATALOG,
    newBadges,
  });
}
