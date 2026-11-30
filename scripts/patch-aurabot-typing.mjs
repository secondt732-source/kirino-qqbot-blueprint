#!/usr/bin/env node
import { readFileSync, statSync, writeFileSync, renameSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const before = /  const typing = new Map\(\) \/\/ sessionKey → timer\n  function startTyping\(key, chat\) \{[\s\S]*?\n  function stopTyping\(key\) \{\n    const t = typing\.get\(key\)\n    if \(t\) clearInterval\(t\)\n    typing\.delete\(key\)\n  \}/g;
const after = `  const typing = new Set() // sessionKey；每轮只发一次输入状态
  function startTyping(key, chat) {
    if (disposed) return
    const cfg = getConfig()
    if (chat.kind !== 'private' || !cfg.enabled || cfg.dryRun || typing.has(key)) return
    if (cfg.ext?.['kirino-chat']?.onebotStandardOnly === true) return
    typing.add(key)
    onebot.call('set_input_status', { user_id: Number(chat.userId), event_type: 1 }, { timeoutMs: 5000 }).catch(() => {})
  }
  function stopTyping(key) {
    typing.delete(key)
  }`;

export function patchTyping(source) {
  if (source.includes(after)) return source;
  const matches = [...source.matchAll(before)];
  if (matches.length !== 1 || !matches[0][0].includes("}, 15_000)") || !matches[0][0].includes("set_input_status")) {
    throw new Error("未识别到 Aurabot 1.2.1 的输入状态循环");
  }
  return source.replace(before, () => after);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const directory = process.argv[2];
  if (!directory || JSON.parse(readFileSync(join(directory, "package.json"), "utf8")).version !== "1.2.1") {
    throw new Error("请提供经过备份的 Aurabot 1.2.1 插件目录");
  }
  const file = join(directory, "src/chat/hub.js");
  const source = readFileSync(file, "utf8");
  const updated = patchTyping(source);
  if (source !== updated) {
    const temp = file + ".typing.tmp";
    writeFileSync(temp, updated, { mode: statSync(file).mode & 0o777 });
    renameSync(temp, file);
  }
}
