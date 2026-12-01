#!/usr/bin/env node
import { mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const HUB = "src/chat/hub.js";
const REPLY = "src/chat/reply.js";
const filesToPatch = [HUB, REPLY];
const itemsHook = "const next = await hooks.items(items, { chatId, text, userText: opts.userText || ''";
const itemsSuffixes = [" })", ", groupTurn: opts.groupTurn })"];

const changes = {
  [HUB]: [
    ["    if (text.trim() && hooks?.reply) {\n      try {\n        const next = await hooks.reply(text, { chatId, userText: opts.userText || '', groupTurn: opts.groupTurn })",
      "    const replyInfo = { chatId, userText: opts.userText || '', groupTurn: opts.groupTurn }\n    if (text.trim() && hooks?.reply) {\n      try {\n        const next = await hooks.reply(text, replyInfo)"],
    ["    const r = parseReply(text, cleaningFor(chatId))",
      "    const preserveFormatting = replyInfo.outboundMode === 'guide' || replyInfo.outboundMode === 'serious'\n    outputScope.getStore().outboundMode = replyInfo.outboundMode\n    const r = parseReply(text, { ...cleaningFor(chatId), preserveFormatting })"],
    ["if (opts.wantVoice && cfg.voice.enabled && !items.some", "if (!preserveFormatting && opts.wantVoice && cfg.voice.enabled && !items.some"],
    ["if (cfg.voice.enabled && items.length === texts.length && texts.length > 0)", "if (!preserveFormatting && cfg.voice.enabled && items.length === texts.length && texts.length > 0)"],
    ["if (cfg.stickers.enabled && !items.some((i) => i.kind === 'sticker')", "if (!preserveFormatting && cfg.stickers.enabled && !items.some((i) => i.kind === 'sticker')"],
    ["        if (it.kind === 'text') await sendText(chatId, it.value, replyId, missedAt, userId)",
      "        if (it.kind === 'text') await sendText(chatId, it.value, replyId, missedAt, userId, { preserveFormatting })"],
    ["    let segs = getConfig().stickers.faces ? textToSegments(text, faces.idOf) : [{ type: 'text', data: { text: stripFaceTags(text) } }]",
      "    let segs = opts.preserveFormatting ? [{ type: 'text', data: { text } }]\n      : getConfig().stickers.faces ? textToSegments(text, faces.idOf) : [{ type: 'text', data: { text: stripFaceTags(text) } }]"],
    ["    if (chatId.startsWith('group:') && hasMention(text)) segs = expandMentions", "    if (!opts.preserveFormatting && chatId.startsWith('group:') && hasMention(text)) segs = expandMentions"],
    ["groupTurn: outputScope.getStore()?.groupTurn })", "groupTurn: outputScope.getStore()?.groupTurn, outboundMode: outputScope.getStore()?.outboundMode })"],
    ["        if (i < items.length - 1 && !opts.simulate) await pause(bubbleDelay(items[i + 1].kind === 'text' ? items[i + 1].value : '') * mood().delay)",
      `        if (i < items.length - 1 && !opts.simulate) {
          const next = items[i + 1]
          const dailyText = replyInfo.outboundMode === 'daily' && it.kind === 'text' && next.kind === 'text'
          const planned = replyInfo.dailyBubbleDelayMs
          await pause(dailyText && Number.isFinite(planned) && planned >= 800 && planned <= 2000
            ? planned : bubbleDelay(next.kind === 'text' ? next.value : '') * mood().delay)
        }`],
  ],
  [REPLY]: [
    ["export function parseReply(text, options) {\n  // 模型偶尔把换行", `function parseFormattedReply(raw) {
  const literal = codeRanges(raw)
  let replyTo = ''
  const body = raw.replace(/\\|\\|\\||<reply:\\s*(\\d+)\\s*>|<voice>([\\s\\S]*?)<\\/voice>|<sticker:[^>]+>(?:<\\/sticker>)?|<poke\\s*\\/?>/gi,
    (part, reply, spoken, offset) => {
      if (insideCode(literal, offset, offset + part.length)) return part
      if (part === '|||') {
        const lineStart = raw.lastIndexOf('\\n', offset - 1) + 1
        return /^[ \\t]*\\|/.test(raw.slice(lineStart, offset + part.length)) ? part : '\\n\\n'
      }
      if (reply && !replyTo) replyTo = reply
      return spoken === undefined ? '' : spoken.replace(/^\\s*\\[[a-z_-]+\\]\\s*/i, '')
    }).trim()
  if (isSilence(body)) return { silent: true, items: [] }
  return { silent: false, items: [{ kind: 'text', value: body, ...(replyTo && { replyTo }) }] }
}

export function parseReply(text, options) {
  // 结构化回复也要先通过相同的出站安全清洗。
  // 模型偶尔把换行`],
    ["  const cleaned = cleanOutboundText(text, options)\n  const code = codeRanges(cleaned)",
      "  const cleaned = cleanOutboundText(text, options)\n  if (options?.preserveFormatting) return parseFormattedReply(cleaned.trim())\n  const code = codeRanges(cleaned)"],
  ],
};

function replacePatch(name, source, original, patched, revert) {
  const [from, to] = revert ? [patched, original] : [original, patched];
  const fromCount = source.split(from).length - 1;
  const toCount = source.split(to).length - 1;
  if (!fromCount && toCount === 1) return source;
  if (fromCount !== 1 || toCount) throw new Error(`未识别到 Aurabot 1.2.1 的出站接线：${name}`);
  return source.replace(from, () => to);
}

export function patchOutboundFile(name, source, revert = false) {
  if (!Object.hasOwn(changes, name)) throw new Error("未知的出站补丁文件");
  if (name === HUB) {
    const variants = itemsSuffixes.map((suffix) => [itemsHook + suffix,
      itemsHook + suffix.replace(" })", ", outboundMode: replyInfo.outboundMode })")]);
    const matched = variants.filter((pair) => pair.some((value) => source.includes(value)));
    if (matched.length !== 1) throw new Error("未识别到 Aurabot 1.2.1 的出站条目钩子");
    source = replacePatch(name, source, ...matched[0], revert);
  }
  for (const [original, patched] of changes[name]) {
    source = replacePatch(name, source, original, patched, revert);
  }
  return source;
}

function install(file, body) {
  const temporary = mkdtempSync(join(dirname(file.target), ".outbound-mode-"));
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
  if (positionals.length !== 1) throw new Error("用法：node scripts/patch-aurabot-outbound-mode.mjs [--revert] <Aurabot 插件目录>");
  if (JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version !== "1.2.1") throw new Error("需要 Aurabot 1.2.1");
  const files = filesToPatch.map((name) => {
    const target = join(root, name);
    const before = readFileSync(target, "utf8");
    return { target, before, after: patchOutboundFile(name, before, values.revert), mode: statSync(target).mode & 0o777 };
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
  console.log(files.length ? (values.revert ? "已撤回出站补丁" : "已应用出站补丁") : "出站补丁已处于目标状态");
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try { main(); } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
