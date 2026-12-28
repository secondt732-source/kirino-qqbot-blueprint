#!/usr/bin/env node
import { mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const HUB = "src/chat/hub.js";

const oldSendHook =
  "const next = await hooks.send(message, { chatId, note, force, groupTurn: outputScope.getStore()?.groupTurn, outboundMode: outputScope.getStore()?.outboundMode })";
const newSendHook =
  "const next = await hooks.send(message, { chatId, note, force, groupTurn: outputScope.getStore()?.groupTurn, outboundMode: outputScope.getStore()?.outboundMode, sentCount: outputScope.getStore()?.sent || 0 })";

const oldContinuityText =
  "      ...(opts.own && !opts.groupTurn?.continuityMixed && (!inGroup || (opts.groupTurn?.singleSpeaker && auditTurn.answeredUids.size === 1 && auditTurn.answeredUids.has(String(opts.groupTurn.triggers?.[0]?.uid)))) && !failures.length && !auditTurn.blocked && auditTurn.continuityAcks === auditTurn.sent && auditTurn.continuityText ? { continuityConfirmedText: auditTurn.continuityText } : {}),";
const newContinuityText =
  "      ...(opts.own && !opts.groupTurn?.continuityMixed && (!inGroup || auditTurn.answeredUids.size === 1) && !failures.length && !auditTurn.blocked && auditTurn.continuityAcks === auditTurn.sent && auditTurn.continuityText ? { continuityConfirmedText: auditTurn.continuityText, ...(inGroup && auditTurn.answeredUids.size === 1 ? { continuityTargetUid: [...auditTurn.answeredUids][0] } : {}) } : {}),";

const changes = {
  [HUB]: [
    [oldSendHook, newSendHook],
    [oldContinuityText, newContinuityText],
  ],
};

export function patchTurnContinuityFile(name, source, revert = false) {
  if (!Object.hasOwn(changes, name)) throw new Error("未知的轮次连续性补丁文件");
  for (const [original, patched] of changes[name]) {
    const [from, to] = revert ? [patched, original] : [original, patched];
    const fromCount = source.split(from).length - 1;
    const toCount = source.split(to).length - 1;
    const overlap = to.includes(from) ? toCount : 0;
    if (fromCount === overlap && toCount === 1) continue;
    if (fromCount !== 1 || toCount !== Number(from.includes(to))) {
      throw new Error(`未识别到 Aurabot 1.2.1 的轮次连续性接线：${name}`);
    }
    source = source.replace(from, () => to);
  }
  return source;
}

function install(file, body) {
  const temporary = mkdtempSync(join(dirname(file.target), ".turn-continuity-"));
  try {
    const staged = join(temporary, "module.js");
    writeFileSync(staged, body, { mode: file.mode });
    renameSync(staged, file.target);
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}

function main() {
  const { values, positionals } = parseArgs({ options: { revert: { type: "boolean" } }, allowPositionals: true });
  const [root] = positionals;
  if (positionals.length !== 1) throw new Error("用法：node scripts/patch-aurabot-turn-continuity.mjs [--revert] <Aurabot 插件目录>");
  if (JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version !== "1.2.1") throw new Error("需要 Aurabot 1.2.1");
  const files = Object.keys(changes).map((name) => {
    const target = join(root, name);
    const before = readFileSync(target, "utf8");
    return { target, before, after: patchTurnContinuityFile(name, before, values.revert), mode: statSync(target).mode & 0o777 };
  }).filter(({ before, after }) => before !== after);
  const installed = [];
  try {
    for (const file of files) {
      if (readFileSync(file.target, "utf8") !== file.before) throw new Error("宿主文件已变化，请核对后重试");
      install(file, file.after);
      installed.push(file);
    }
  } catch (error) {
    for (const file of installed.reverse()) install(file, file.before);
    throw error;
  }
  console.log(files.length ? (values.revert ? "已撤回轮次连续性补丁" : "已应用轮次连续性补丁") : "轮次连续性补丁已处于目标状态");
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try { main(); } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
