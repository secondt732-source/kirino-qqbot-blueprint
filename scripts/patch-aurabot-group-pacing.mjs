#!/usr/bin/env node
import { mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const HUB = "src/chat/hub.js";
const oldHint = "      : '（有人在叫你，看完这一段再回；不是主人又不想理，就只回 [沉默]）'";
const turnSource = "triggers: p.groupTriggers, mode: p.mode";
const output = "return outputScope.run({ chatId, sources, sent: 0, confirmed: 0, groupTurn: opts.groupTurn, blocked: false, allowPromptEcho: false }, () => deliverTurn(chatId, text, opts))";

const changes = [
  [oldHint, `      : groupPacingEnabled(getConfig())
        ? '（有人在叫你，看完整段，按本群公开关系和同一套节奏接话。拿不准就回 [沉默]。）'
  ${oldHint}`],
  [turnSource, turnSource + ", singleSpeaker: p.speakers?.length === 1 && p.groupTriggers.every((row) => row.uid === p.speakers[0])"],
  ["        if (turn?.chatId === chatId) turn.confirmed++", `        if (turn?.chatId === chatId) {
          turn.confirmed++
          if (turn.groupPacing) collectGroupPacing(turn.groupPacing, message, note, turn.groupTurn.triggers[0].uid)
        }`],
  ["  /** 一轮回复落地：拆条、语音、表情。 */", String.raw`  function groupPacingEnabled(cfg) {
    return cfg.ext?.['kirino-chat']?.groupPacingEnabled === true
  }

  const expressionText = /\p{Extended_Pictographic}|\p{Regional_Indicator}|ｗ{3,}|\/{4,}|～{2,}|[（(][^()（）\n]{0,24}[ωдД╯╰¬≧≦ಠಥ﹏＿ヽ٩★☆▽ᴗ•_^][^()（）\n]{0,24}[)）]/u
  function collectGroupPacing(pace, message, note, speaker) {
    pace.firstAt ??= Date.now()
    for (const seg of message) {
      if (seg.type === 'at' && String(seg.data?.qq) !== String(speaker)) pace.ambiguous = true
      if (seg.type === 'record') pace.voice = true
      if (seg.type === 'face' || seg.type === 'mface' || (seg.type === 'image' &&
        (String(note).startsWith('[表情]') || seg.data?.emoji_id || String(seg.data?.sub_type) === '1'))) pace.expression = true
      if (seg.type === 'text') {
        const value = String(seg.data?.text ?? '')
        pace.textChars += [...value.replace(/\s/gu, '')].length
        if (!pace.expression && expressionText.test(value)) pace.expression = true
      }
    }
  }

  /** 一轮回复落地：拆条、语音、表情。 */`],
  [output, `const groupPacing = opts.own && !opts.simulate && chatId.startsWith('group:') &&
      opts.groupTurn?.singleSpeaker && opts.groupTurn.triggers?.length && groupPacingEnabled(getConfig())
      ? { firstAt: null, textChars: 0, expression: false, voice: false, ambiguous: false } : undefined
    return outputScope.run({ chatId, sources, sent: 0, confirmed: 0, groupTurn: opts.groupTurn, groupPacing, blocked: false, allowPromptEcho: false }, () => deliverTurn(chatId, text, opts))`],
  ["    onActivity?.({\n      kind: 'out',", `    const pace = outputScope.getStore().groupPacing
    onActivity?.({
      ...(pace?.firstAt && !pace.ambiguous ? { groupPacing: pace } : {}),
      kind: 'out',`],
];

export function patchGroupPacing(source, { revert = false } = {}) {
  for (const [old, next] of changes) {
    const [from, to] = revert ? [next, old] : [old, next];
    const fromCount = source.split(from).length - 1;
    const toCount = source.split(to).length - 1;
    if (toCount === 1 && fromCount === Number(to.includes(from))) continue;
    if (fromCount !== 1 || toCount !== Number(from.includes(to))) {
      throw new Error("未识别到 Aurabot 1.2.1 的群聊节奏接线");
    }
    source = source.replace(from, () => to);
  }
  return source;
}

function main() {
  const { values, positionals } = parseArgs({ options: { revert: { type: "boolean" } }, allowPositionals: true });
  const [root] = positionals;
  if (positionals.length !== 1) throw new Error("用法：node scripts/patch-aurabot-group-pacing.mjs [--revert] <Aurabot 插件目录>");
  if (JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version !== "1.2.1") throw new Error("需要 Aurabot 1.2.1");
  const file = join(root, HUB);
  const before = readFileSync(file, "utf8");
  const after = patchGroupPacing(before, values);
  if (before === after) {
    console.log("群聊节奏对齐补丁已处于目标状态");
    return;
  }
  const temp = mkdtempSync(join(dirname(file), ".group-pacing-"));
  try {
    const staged = join(temp, "hub.js");
    writeFileSync(staged, after, { mode: statSync(file).mode & 0o777 });
    if (readFileSync(file, "utf8") !== before) throw new Error("宿主文件已变化，请核对后重试");
    renameSync(staged, file);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
  console.log(values.revert ? "已撤回群聊节奏对齐补丁" : "已应用群聊节奏对齐补丁");
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try { main(); } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
