import { memberScope, qqId } from "./memory-scope.mjs";

const SERIOUS = /去世|离世|住院|急救|抢救|车祸|不想活|想轻生|想结束生命|撑不下去|报警|自残|自杀|被骗|抑郁|诊断|用药|求救|打款|转账|心理咨询/u;
const GUIDE_STRICT = /攻略|教程|部署|代码|脚本|报错|参数|数据|统计|查一下|查询|检索|给我查|步骤|(?:分步|逐步|一步一步)\s*(?:解释|讲解|说明|计算|解答|推导)|(?:解题|计算|推导)过程|流程|说明书|使用指南|版本号|排查|表格|列(?:个|出)清单|wiki/i;
const GUIDE_GAME_TERM = /配队|配装|阵容|通关/u;
const SEEK_HELP = /[?？]|怎么|如何|咋|求|教|帮我|推荐|哪[个套种位]|什么|思路|打法|建议|可以吗|行不行|能不能/u;
const SHARE_JOY = /终于|刚刚?|居然|太爽|好耶|过了|过啦|拿下|打卡|晒一下|太开心|完结撒花|爽了/u;
const RICH_STRUCTURE = /```|^[\t ]*\|?(?:[\t ]*:?-{2,}:?[\t ]*\|)+[\t ]*:?-{2,}:?[\t ]*\|?[\t ]*$/mu;
const MODES = ["daily", "guide", "serious"];

export function classifyOutboundMode(userText, replyText = "") {
  const input = String(userText ?? "");
  const reply = String(replyText ?? "");
  if (SERIOUS.test(input) || SERIOUS.test(reply)) return "serious";
  if (GUIDE_STRICT.test(input) || RICH_STRUCTURE.test(reply)) return "guide";
  if (GUIDE_GAME_TERM.test(input) && (SEEK_HELP.test(input) || !SHARE_JOY.test(input))) {
    // Pure celebratory sharing (e.g. "我终于通关了！") stays in daily mode; explicit questions or non-joyful lookups enter guide.
    return SEEK_HELP.test(input) || /配队|配装|阵容/u.test(input) ? "guide" : "daily";
  }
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
