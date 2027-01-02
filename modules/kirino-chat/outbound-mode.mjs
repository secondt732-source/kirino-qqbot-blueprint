import { memberScope, qqId } from "./memory-scope.mjs";
import { classifyOutboundMode } from "./kirino-dialogue.cjs";
export { classifyOutboundMode };
const MODES = ["daily", "guide", "serious"];

export function outboundModeFor(info, reply = info?.text) {
  return MODES.includes(info?.outboundMode) ? info.outboundMode : classifyOutboundMode(info?.userText, reply);
}

export const outboundModesEnabled = (config) => config?.ext?.["kirino-chat"]?.outboundModesEnabled !== false;

export function familiarOutbound(chatId, turn, ownerQQ) {
  const owner = qqId(ownerQQ);
  if (!turn?.scope) return Boolean(owner && chatId === `private:${owner}`);
  const uid = turn.scope === "private:owner" ? owner : turn.scope.split(":").at(-1);
  return ["L2", "L2_PARTNER", "L3"].includes(turn.tier) && memberScope(chatId, uid, owner) === turn.scope;
}

export function dailyBubbleDelay(config, random = Math.random) {
  const limits = config?.ext?.["kirino-chat"]?.dailyBubbleDelayMs;
  const bounded = (value, fallback) => Number.isFinite(value) ? Math.round(Math.max(800, Math.min(2000, value))) : fallback;
  const min = bounded(limits?.[0], 800);
  const max = Math.max(min, bounded(limits?.[1], 2000));
  return Math.min(max, min + Math.floor(random() * (max - min + 1)));
}
