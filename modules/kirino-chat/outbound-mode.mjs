import { memberScope, qqId } from "./memory-scope.mjs";

const SERIOUS = /去世|离世|住院|急救|报警|自残|自杀|被骗|抑郁|诊断|用药|求救|打款|转账|道歉|对不起|抱歉|安慰|心理咨询/u;
const GUIDE = /攻略|教程|配队|配装|阵容|通关|部署|代码|脚本|报错|参数|数据|统计|查一下|查询|检索|给我查|步骤|(?:分步|逐步|一步一步)\s*(?:解释|讲解|说明|计算|解答|推导)|(?:解题|计算|推导)过程|流程|说明书|使用指南|版本号|排查|表格|列(?:个|出)清单|wiki/i;
const RICH_STRUCTURE = /```|^[\t ]*\|?(?:[\t ]*:?-{2,}:?[\t ]*\|)+[\t ]*:?-{2,}:?[\t ]*\|?[\t ]*$/mu;
const MODES = ["daily", "guide", "serious"];

export function classifyOutboundMode(userText, replyText = "") {
  const input = String(userText ?? "");
  const reply = String(replyText ?? "");
  if (SERIOUS.test(input) || SERIOUS.test(reply)) return "serious";
  if (GUIDE.test(input) || RICH_STRUCTURE.test(reply)) return "guide";
  return "daily";
}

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
