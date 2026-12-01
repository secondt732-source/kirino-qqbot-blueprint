const SERIOUS = /去世|离世|住院|急救|报警|自残|自杀|被骗|抑郁|诊断|用药|求救|打款|转账|道歉|对不起|抱歉|安慰|心理咨询/u;
const GUIDE = /攻略|教程|配队|配装|阵容|通关|部署|代码|脚本|报错|参数|数据|统计|查一下|查询|检索|给我查|步骤|流程|说明书|使用指南|版本号|排查|wiki/i;
const FORMATTED = /```|^\s*(?:\d+[.、)]|[-*+]\s+)\s*\S|^\s*\|[^\n]+\|\s*$/mu;

export function classifyOutboundMode(userText, replyText = "") {
  const input = String(userText ?? "");
  const reply = String(replyText ?? "");
  if (SERIOUS.test(input) || SERIOUS.test(reply)) return "serious";
  if (GUIDE.test(input) || GUIDE.test(reply) || FORMATTED.test(reply)) return "guide";
  return "daily";
}
