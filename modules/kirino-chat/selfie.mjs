// 桐乃自拍按需联动模块（零常驻上下文开销）
// 仅当主人（哥哥）明确要自拍/近照/穿搭照时，按需注入 1 条简短拍摄与傲娇互动指引。

import { existsSync, readFileSync } from "node:fs";

const SELFIE_REQ_RE =
  /自拍|发张照|拍张照|发个照|发照片|来张照|拍一张|发一张.*照|穿搭照|日常照|近照|美照|看看穿搭|看看你(?:穿|现在|今天|在干嘛)|对镜拍|selfie/i;

function getBeijingSlot() {
  const d = new Date(Date.now() + 8 * 3600_000);
  const h = d.getUTCHours();
  const dateKey = d.toISOString().slice(0, 10);
  let slot = "prime_night";
  if (h < 6) slot = "late_night";
  else if (h < 9) slot = "morning";
  else if (h < 12) slot = "forenoon";
  else if (h < 14) slot = "noon";
  else if (h < 18) slot = "afternoon";
  else if (h < 21) slot = "evening";
  return { dateKey, slot, hour: h };
}

function getTodaySceneSnippet(api) {
  try {
    const file = api.dataDir("daily-life.json");
    if (!existsSync(file)) return "";
    const plan = JSON.parse(readFileSync(file, "utf8"));
    const { dateKey, slot } = getBeijingSlot();
    if (plan?.dateKey !== dateKey) return "";
    const s = plan.slots?.[slot] || {};
    const parts = [s.activity, plan.outfit].filter(Boolean);
    return parts.join("；").slice(0, 60);
  } catch {
    return "";
  }
}

export function registerKirinoSelfie(api) {
  api.on("prompt", (parts, info) => {
    const cfg = api.config?.() || {};
    const ownerQQ = String(cfg.ownerQQ || "");
    if (!ownerQQ) return;

    const isOwnerPrivate = info?.chat?.kind === "private" && String(info?.chat?.userId || "") === ownerQQ;
    const isOwnerSender = String(info?.senderId || "") === ownerQQ;
    if (!isOwnerPrivate && !isOwnerSender) return;

    const rawText = String(info?.queryText || "").trim() ||
      (Array.isArray(parts)
        ? parts
            .filter((p) => typeof p === "string" && !p.trimStart().startsWith("【"))
            .slice(-2)
            .join(" ")
        : "");
    if (!rawText || !SELFIE_REQ_RE.test(rawText)) return;

    const scene = getTodaySceneSnippet(api);
    const sceneTip = scene ? `可自然贴合今日日程穿搭（${scene}）` : "按当前时段和季节自然搭配服装与背景";
    parts.push(
      `【桐乃自拍触发】哥哥在要你的自拍/近照！调用 qq_draw_image（shape:"portrait"），prompt 务必以「高坂桐乃自拍，」开头，写清服装、表情、姿态与场景背景（${sceneTip}；如没提对镜拍就当普通前置自拍，别写拿着手机）。发完用桐乃傲娇口吻嘴硬补一句（例如「……就这一张，不准乱传」「恶心死了干嘛突然要看」），不要提及提示词或工具。`
    );
  });
}
