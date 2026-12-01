#!/usr/bin/env node
import { mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const HUB = "src/chat/hub.js";
const replyInfo = "{ chatId, userText: opts.userText || '', groupTurn: opts.groupTurn }";
const watchedInfo = replyInfo.replace(" }", ", fidelityObserve: !opts.simulate && cfg.enabled && !cfg.dryRun }");
const replyVariants = [
  ["const replyInfo = " + replyInfo, "const replyInfo = " + watchedInfo],
  ["await hooks.reply(text, " + replyInfo + ")", "await hooks.reply(text, " + watchedInfo + ")"],
];

const changes = [
  ["function logChat(chatId, who, text, uid = '', { via, at } = {})",
    "function logChat(chatId, who, text, uid = '', { via, at, replyAudit } = {})"],
  ["...(via ? { via } : {}), ...(forgotten ?",
    "...(via ? { via } : {}), ...(replyAudit ? { replyAudit } : {}), ...(forgotten ?"],
  ["        sentIds.add(String(r.message_id))", String.raw`        if (turn?.chatId === chatId && r.message_id != null && String(r.message_id) !== '0' &&
            cfg.ext?.['kirino-chat']?.fidelityDailyEnabled !== false) {
          turn.fidelityFirstAt ??= Date.now()
          for (const segment of message) {
            if (segment.type === 'text') {
              turn.fidelityChars = (turn.fidelityChars || 0) + [...String(segment.data?.text ?? '').replace(/\s/gu, '')].length
            }
          }
        }
        sentIds.add(String(r.message_id))`],
  ["    logChat(chatId, 'bot', said)", `    const auditTurn = outputScope.getStore()
    const inboundAt = opts.groupTurn?.receivedAt
    const replyAudit = cfg.ext?.['kirino-chat']?.fidelityDailyEnabled === false ? undefined : {
      firstAt: auditTurn.fidelityFirstAt ?? null,
      mode: auditTurn.outboundMode || (cfg.ext?.['kirino-chat']?.outboundModesEnabled === false ? 'daily' : undefined),
      textChars: auditTurn.fidelityChars || 0,
      complete: Boolean(auditTurn.fidelityFirstAt) && !failures.length && !auditTurn.blocked && auditTurn.confirmed === auditTurn.sent,
      reactive: opts.own === true && Boolean(opts.userText) && opts.groupTurn?.source !== 'speakup',
      ...(Number.isFinite(inboundAt) ? { receivedAt: inboundAt } : {}),
    }
    logChat(chatId, 'bot', said, '', { replyAudit })`],
];

export function patchFidelityAudit(source, { revert = false } = {}) {
  const matched = replyVariants.filter((pair) => pair.some((value) => source.includes(value)));
  if (matched.length !== 1) throw new Error("未识别到 Aurabot 1.2.1 的真人感报告接线");
  const edits = [...changes, matched[0]];
  for (const [original, patched] of revert ? edits.reverse() : edits) {
    const [from, to] = revert ? [patched, original] : [original, patched];
    const fromCount = source.split(from).length - 1;
    const toCount = source.split(to).length - 1;
    if (toCount === 1 && fromCount === Number(to.includes(from))) continue;
    if (fromCount !== 1 || toCount !== Number(from.includes(to))) {
      throw new Error("未识别到 Aurabot 1.2.1 的真人感报告接线");
    }
    source = source.replace(from, () => to);
  }
  return source;
}

function main() {
  const { values, positionals } = parseArgs({ options: { revert: { type: "boolean" } }, allowPositionals: true });
  const [root] = positionals;
  if (positionals.length !== 1) throw new Error("用法：node scripts/patch-aurabot-fidelity-audit.mjs [--revert] <Aurabot 插件目录>");
  if (JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version !== "1.2.1") throw new Error("需要 Aurabot 1.2.1");
  const file = join(root, HUB);
  const before = readFileSync(file, "utf8");
  const after = patchFidelityAudit(before, values);
  if (before !== after) {
    const temp = mkdtempSync(join(dirname(file), ".fidelity-audit-"));
    try {
      const staged = join(temp, "hub.js");
      writeFileSync(staged, after, { mode: statSync(file).mode & 0o777 });
      if (readFileSync(file, "utf8") !== before) throw new Error("宿主文件已变化，请核对后重试");
      renameSync(staged, file);
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
  }
  console.log(before === after ? "真人感报告补丁已处于目标状态" : values.revert ? "已撤回真人感报告补丁" : "已应用真人感报告补丁");
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try { main(); } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
