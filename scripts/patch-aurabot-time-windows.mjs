#!/usr/bin/env node
import { mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const HOST = "src/host.js";
const HUB = "src/chat/hub.js";
const changes = {
  [HOST]: [
    ["      groupDecide: (decision, info) => mods.filter('group/decide', decision, info),\n      prompt:",
      "      groupDecide: (decision, info) => mods.filter('group/decide', decision, info),\n      groupQuiet: (groupId, now) => use('kirino-chat')?.timeWindows?.groupQuiet(groupId, now),\n      prompt:"],
  ],
  [HUB]: [
    ["await hooks.message({ ...msg, raw: event })",
      "await hooks.message({ ...msg, raw: event, timeWindowsAt: hooks.groupQuiet ? now : undefined })"],
    ["      const pol0 = policyFor(cfg.group, cfg.group.overrides, msg.groupId)",
      `      const groupQuiet = hooks?.groupQuiet?.(msg.groupId, now)
      const basePolicy = policyFor(cfg.group, cfg.group.overrides, msg.groupId)
      const pol0 = groupQuiet ? { ...basePolicy, quietHours: groupQuiet.quietHours } : basePolicy`],
    ["        hour: new Date().getHours(),", "        hour: groupQuiet?.hour ?? new Date(now).getHours(),"],
    ["{ msg, policy: pol, recentTexts, memScore, explicit, history, now, capped }",
      "{ msg, policy: pol, recentTexts, memScore, explicit, history, now, capped, timeWindowsHour: groupQuiet?.hour }"],
    ["{ stickerPick, groupTrigger: groupEntry ? { mid: msg.messageId, uid: msg.userId, t: now, text: msg.wakeText } : null }",
      "{ stickerPick, receivedAt: now, groupTrigger: groupEntry ? { mid: msg.messageId, uid: msg.userId, t: now, text: msg.wakeText, mentioned: msg.mentioned } : null }"],
    ["    p.chat = chat\n    p.count++", "    p.chat = chat\n    p.receivedAt = Math.min(p.receivedAt ?? Infinity, extra.receivedAt ?? p.firstAt)\n    p.count++"],
    ["groupTurn: p.groupTriggers ? { triggers: p.groupTriggers, mode: p.mode } : null",
      "groupTurn: p.groupTriggers ? { triggers: p.groupTriggers, mode: p.mode, receivedAt: p.receivedAt } : { source: 'private-reply', receivedAt: p.receivedAt }"],
  ],
};

export function patchTimeWindowsFile(name, source, revert = false) {
  for (const [original, patched] of changes[name]) {
    const from = revert ? patched : original;
    const to = revert ? original : patched;
    const fromCount = source.split(from).length - 1;
    const toCount = source.split(to).length - 1;
    if (!fromCount && toCount === 1) continue;
    if (fromCount !== 1 || toCount) throw new Error(`未识别到 Aurabot 1.2.1 的 timeWindows 接线：${name}`);
    source = source.replace(from, () => to);
  }
  return source;
}

function replaceAtomically(target, body, mode) {
  const temporary = mkdtempSync(join(dirname(target), ".time-windows-"));
  try {
    const staged = join(temporary, "module.js");
    writeFileSync(staged, body, { mode });
    renameSync(staged, target);
  } finally { rmSync(temporary, { recursive: true, force: true }); }
}

function main() {
  const { values, positionals } = parseArgs({ options: { revert: { type: "boolean" } }, allowPositionals: true });
  const [root] = positionals;
  if (positionals.length !== 1) throw new Error("用法：node scripts/patch-aurabot-time-windows.mjs [--revert] <Aurabot 插件目录>");
  if (JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version !== "1.2.1") throw new Error("需要 Aurabot 1.2.1");
  const files = Object.keys(changes).map((name) => {
    const target = join(root, name);
    const before = readFileSync(target, "utf8");
    if (name === HUB && !values.revert && !before.includes("await hooks.items(items, { chatId, text, userText: opts.userText || '', groupTurn: opts.groupTurn })")) {
      throw new Error("请先应用 P0-4 的安静控制补丁");
    }
    return { target, before, after: patchTimeWindowsFile(name, before, values.revert), mode: statSync(target).mode & 0o777 };
  }).filter(({ before, after }) => before !== after);
  const installed = [];
  try {
    for (const file of files) {
      if (readFileSync(file.target, "utf8") !== file.before) throw new Error("宿主文件已变化，请核对后重试");
      replaceAtomically(file.target, file.after, file.mode);
      installed.push(file);
    }
  } catch (error) {
    for (const file of installed.reverse()) replaceAtomically(file.target, file.before, file.mode);
    throw error;
  }
  console.log(files.length ? (values.revert ? "已撤回 timeWindows 补丁" : "已应用 timeWindows 补丁") : "timeWindows 补丁已处于目标状态");
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try { main(); } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
