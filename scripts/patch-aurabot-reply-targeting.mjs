#!/usr/bin/env node
import { mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const HUB = "src/chat/hub.js";
const POLICY = "src/chat/group-policy.js";

const oldImport =
  "import { decideGroupReply, engagedHint, groupMergePlan, groupQuotePlan, groupRhythmEnabled, pickAutoReply, pickDirectRequester, policyFor, sameNameNote, topicRelevance }";
const newImport =
  "import { decideGroupReply, engagedHint, groupMergePlan, groupQuotePlan, groupRhythmEnabled, isMediaOnlyEntry, pickAutoReply, pickDirectRequester, policyFor, sameNameNote, topicRelevance }";

const oldDeliverSelect =
  "        const selected = it.replyTo ? refs[it.replyTo] : (!explicit && i === firstSendable ? opts.autoReply : null)";
const newDeliverSelect = [
  "        const rawSelected = it.replyTo ? refs[it.replyTo] : (!explicit && i === firstSendable ? opts.autoReply : null)",
  "        const skipMediaQuote = Boolean(it.replyTo && rawSelected?.mediaOnly && !rawSelected.direct && opts.groupTurn?.mode === 'interject')",
  "        const selected = skipMediaQuote ? null : rawSelected",
  "        if (skipMediaQuote) log.debug(`${chatId}：主动插话跳过对纯媒体消息 ${it.replyTo} 的误引用，改为直接发送`)",
].join("\n");

const oldTurnEndReset = [
  "      st.autoReply = null",
  "      st.groupTurn = null",
].join("\n");
const newTurnEndReset = [
  "      st.autoReply = st.pendingAutoReply || null",
  "      st.pendingAutoReply = null",
  "      st.groupTurn = st.pendingGroupTurn || null",
  "      st.pendingGroupTurn = null",
].join("\n");

const oldQuotePlanCall = [
  "    const quotePlan = tunedRhythm ? groupQuotePlan(fresh, triggers, getConfig()) : null",
  "    const refs = {}",
  "    const numbered = fresh.map((x, i) => {",
  "      if ((!quotePlan || quotePlan.allowed) && x.mid && x.mid !== '0') refs[i + 1] = { mid: x.mid, uid: x.uid, direct: Boolean(x.direct) }",
].join("\n");
const newQuotePlanCall = [
  "    const quotePlan = tunedRhythm ? groupQuotePlan(fresh, triggers, getConfig(), mode) : null",
  "    const refs = {}",
  "    const numbered = fresh.map((x, i) => {",
  "      if ((!quotePlan || quotePlan.allowed) && x.mid && x.mid !== '0') refs[i + 1] = { mid: x.mid, uid: x.uid, direct: Boolean(x.direct), mediaOnly: isMediaOnlyEntry(x) }",
].join("\n");

const oldQuoteHint =
  "          ? '多人同时聊天时，只有能确认要接谁的话才用 <reply:编号>；一次最多引用一条。\\n'";
const newQuoteHint =
  "          ? '多人同时聊天时，只有明确在接某个人那一句、且不引用会看不出对象时才用 <reply:编号>；吐槽整段话题或拿不准编号时直接说，不要硬加引用，也不要把路人发的纯表情包或图片当成讨论话题去引用；一次最多引用一条。\\n'";

const oldTurnAssign = [
  "    if (!opts.steer) {",
  "      st.autoReply = opts.autoReply || null",
  "      st.groupTurn = opts.groupTurn || (opts.source === 'speakup' ? { source: 'speakup' }",
  "        : chat.kind === 'private' && senderId ? { source: 'private-reply' } : null)",
  "    }",
  "    if (!opts.steer && chat.kind === 'group' && opts.source === 'speakup' && !st.groupTurn) st.groupTurn = { source: 'speakup' }",
].join("\n");
const newTurnAssign = [
  "    if (!opts.steer) {",
  "      const nextAutoReply = opts.autoReply || null",
  "      const nextGroupTurn = opts.groupTurn || (opts.source === 'speakup' ? { source: 'speakup' }",
  "        : chat.kind === 'private' && senderId ? { source: 'private-reply' } : null)",
  "      if (queuedNextTurn) {",
  "        st.pendingAutoReply = nextAutoReply",
  "        st.pendingGroupTurn = nextGroupTurn",
  "      } else {",
  "        st.autoReply = nextAutoReply",
  "        st.groupTurn = nextGroupTurn",
  "      }",
  "    }",
].join("\n");

const oldPolicyQuotePlan = [
  "/** 只有近期多人发言时允许引用，且自动引用只在目标唯一时发生。 */",
  "export function groupQuotePlan(fresh, triggers, cfg) {",
  "  const configured = cfg?.ext?.['kirino-chat']?.groupQuoteWindowSec",
  "  const window = Number.isFinite(configured) ? Math.max(5, Math.min(120, configured)) * 1000 : 30_000",
  "  const latest = Math.max(0, ...fresh.map((row) => Number(row.t) || 0))",
  "  const recent = fresh.filter((row) => row.uid && Number.isFinite(row.t) && latest - row.t <= window)",
  "  const speakers = new Set(recent.map((row) => String(row.uid)))",
  "  if (speakers.size <= 1) return { allowed: false, target: null }",
  "  const direct = recent.filter((row) => row.direct && row.mid && String(row.mid) !== '0')",
  "  if (direct.length) return { allowed: true, target: pickDirectRequester(direct) }",
  "  const candidates = triggers.filter((row) => row.mid && String(row.mid) !== '0' && speakers.has(String(row.uid)) && latest - row.t <= window)",
  "  const target = new Set(candidates.map((row) => String(row.uid))).size === 1 ? candidates.at(-1) : null",
  "  return { allowed: true, target: target && { mid: String(target.mid), uid: String(target.uid) } }",
  "}",
].join("\n");

const newPolicyQuotePlan = [
  "const MEDIA_ONLY_RE = /^(?:\\s*\\[(?:图片|动画表情|商城表情|QQ表情|表情(?:包)?|语音|视频|短视频|文件|合并转发)\\]\\s*)+$/u",
  "",
  "/** 判断群聊条目是否为纯媒体/纯表情（无实质正文文字）。 */",
  "export function isMediaOnlyEntry(row) {",
  "  const text = String(row?.text ?? '').trim()",
  "  if (!text || MEDIA_ONLY_RE.test(text)) return true",
  "  const hasMedia = Boolean(row?.stickers?.length || row?.images?.length)",
  "  return hasMedia && !text.replace(/\\[[^\\]]{1,24}\\]/gu, '').trim()",
  "}",
  "",
  "/** 只有近期多人发言时允许引用；自动引用仅在明确被叫且目标唯一时启用，插话与免 @ 续聊绝不强行自动引用。 */",
  "export function groupQuotePlan(fresh, triggers, cfg, mode = 'must') {",
  "  const configured = cfg?.ext?.['kirino-chat']?.groupQuoteWindowSec",
  "  const window = Number.isFinite(configured) ? Math.max(5, Math.min(120, configured)) * 1000 : 30_000",
  "  const latest = Math.max(0, ...fresh.map((row) => Number(row.t) || 0))",
  "  const recent = fresh.filter((row) => row.uid && Number.isFinite(row.t) && latest - row.t <= window)",
  "  const speakers = new Set(recent.map((row) => String(row.uid)))",
  "  if (speakers.size <= 1) return { allowed: false, target: null }",
  "  const direct = recent.filter((row) => row.direct && row.mid && String(row.mid) !== '0')",
  "  if (direct.length) return { allowed: true, target: pickDirectRequester(direct) }",
  "  if (mode !== 'must') return { allowed: true, target: null }",
  "  const candidates = (triggers || []).filter((row) => row.mid && String(row.mid) !== '0' && speakers.has(String(row.uid)) && latest - row.t <= window)",
  "  const nonMedia = candidates.filter((row) => !isMediaOnlyEntry(row))",
  "  const pool = nonMedia.length ? nonMedia : candidates",
  "  const target = new Set(pool.map((row) => String(row.uid))).size === 1 ? pool.at(-1) : null",
  "  return { allowed: true, target: target && { mid: String(target.mid), uid: String(target.uid) } }",
  "}",
].join("\n");

const changes = {
  [HUB]: [
    [oldImport, newImport],
    [oldDeliverSelect, newDeliverSelect],
    [oldTurnEndReset, newTurnEndReset],
    [oldQuotePlanCall, newQuotePlanCall],
    [oldQuoteHint, newQuoteHint],
    [oldTurnAssign, newTurnAssign],
  ],
  [POLICY]: [
    [oldPolicyQuotePlan, newPolicyQuotePlan],
  ],
};

export function patchReplyTargetingFile(name, source, revert = false) {
  if (!Object.hasOwn(changes, name)) throw new Error("未知的引用归属补丁文件");
  for (const [original, patched] of changes[name]) {
    const [from, to] = revert ? [patched, original] : [original, patched];
    const fromCount = source.split(from).length - 1;
    const toCount = source.split(to).length - 1;
    const overlap = to.includes(from) ? toCount : 0;
    if (fromCount === overlap && toCount === 1) continue;
    if (fromCount !== 1 || toCount !== Number(from.includes(to))) {
      throw new Error(`未识别到 Aurabot 1.2.1 的引用归属接线：${name}`);
    }
    source = source.replace(from, () => to);
  }
  return source;
}

function install(file, body) {
  const temporary = mkdtempSync(join(dirname(file.target), ".reply-targeting-"));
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
  if (positionals.length !== 1) throw new Error("用法：node scripts/patch-aurabot-reply-targeting.mjs [--revert] <Aurabot 插件目录>");
  if (JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version !== "1.2.1") throw new Error("需要 Aurabot 1.2.1");
  const files = Object.keys(changes).map((name) => {
    const target = join(root, name);
    const before = readFileSync(target, "utf8");
    return { target, before, after: patchReplyTargetingFile(name, before, values.revert), mode: statSync(target).mode & 0o777 };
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
  console.log(files.length ? (values.revert ? "已撤回引用归属优化补丁" : "已应用引用归属优化补丁") : "引用归属优化补丁已处于目标状态");
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try { main(); } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
