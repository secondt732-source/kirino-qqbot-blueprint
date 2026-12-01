#!/usr/bin/env node
import { mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const HUB = "src/chat/hub.js";
const SPEAKUP = "src/modules/speakup/index.js";

const changes = {
  [HUB]: [
    ["await hooks.items(items, { chatId, text, userText: opts.userText || '' })", "await hooks.items(items, { chatId, text, userText: opts.userText || '', groupTurn: opts.groupTurn })"],
    ["      st.groupTurn = opts.groupTurn || null", `      st.groupTurn = opts.groupTurn || (opts.source === 'speakup' ? { source: 'speakup' }
        : chat.kind === 'private' && senderId ? { source: 'private-reply' } : null)`],
  ],
  [SPEAKUP]: [
    ["    const speakUp = createSpeakUp({ getConfig: api.config, hub, log: api.log, isMuted: (chatId) => mutes.muted(chatId), memory: () => api.use('memory') })",
      `    const options = { getConfig: api.config, log: api.log, memory: () => api.use('memory') }
    const automaticHub = Object.create(hub, { pushToSession: { value: (chat, content, sender, opts) =>
      hub.pushToSession(chat, content, sender, { ...opts, source: 'speakup' }) } })
    const speakUp = createSpeakUp({ ...options, hub: automaticHub, isMuted: (chatId) =>
      mutes.muted(chatId) || api.use('kirino-chat')?.quiet?.blocksSpeakup(chatId) === true })
    const manualSpeakUp = createSpeakUp({ ...options, hub, isMuted: (chatId) => mutes.muted(chatId) })`],
    ["      await speakUp.fire('手动')", "      await manualSpeakUp.fire('手动')"],
  ],
};

export function patchQuietFile(name, source, revert = false) {
  for (const [original, patched] of changes[name]) {
    const from = revert ? patched : original;
    const to = revert ? original : patched;
    const fromCount = source.split(from).length - 1;
    const toCount = source.split(to).length - 1;
    if (!fromCount && toCount === 1) continue;
    if (fromCount !== 1 || toCount) throw new Error(`未识别到 Aurabot 1.2.1 的安静控制接线：${name}`);
    source = source.replace(from, () => to);
  }
  return source;
}

function main() {
  const { values, positionals } = parseArgs({ options: { revert: { type: "boolean" } }, allowPositionals: true });
  const [root] = positionals;
  if (positionals.length !== 1) throw new Error("用法：node scripts/patch-aurabot-quiet.mjs [--revert] <Aurabot 插件目录>");
  if (JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version !== "1.2.1") throw new Error("需要 Aurabot 1.2.1");
  const files = Object.keys(changes).map((name) => {
    const target = join(root, name);
    const before = readFileSync(target, "utf8");
    return { target, before, after: patchQuietFile(name, before, values.revert), mode: statSync(target).mode & 0o777 };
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
  console.log(files.length ? (values.revert ? "已撤回安静控制补丁" : "已应用安静控制补丁") : "安静控制补丁已处于目标状态");
}

function replaceAtomically(target, body, mode) {
  const temporary = mkdtempSync(join(dirname(target), ".quiet-"));
  try {
    const staged = join(temporary, "module.js");
    writeFileSync(staged, body, { mode });
    renameSync(staged, target);
  } finally { rmSync(temporary, { recursive: true, force: true }); }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try { main(); } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
