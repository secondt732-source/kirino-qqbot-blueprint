#!/usr/bin/env node
import { mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const HUB = "src/chat/hub.js";
const POLICY = "src/chat/group-policy.js";
const SCHEDULE = "src/features/companion.js";
const outgoingGroup = `    if (inGroup) {
      const gid = chatId.slice(6)
      const said = (groupSaid.get(gid) || []).filter((t) => Date.now() - t < 3600_000)
      said.push(Date.now())
      groupSaid.set(gid, said)
      groupEngaged.set(gid, Date.now() + ENGAGE_MS) // 在群里说了话 = 加入了话题
    }`;
const oldQuoteNote = `      '大多数时候直接说就行。只有想专门接其中某一条、而直接说别人会看不出你在回谁时（比如那条已经被后面的话刷上去了、或者你在回某个人随口一提的事），才在那句话开头写 <reply:编号>，会以「引用回复」发出；一次最多引用一条。\\n' +`;

const changes = {
  [HUB]: [
    ["import { decideGroupReply, engagedHint, pickAutoReply, pickDirectRequester, policyFor, sameNameNote, topicRelevance }",
      "import { decideGroupReply, engagedHint, groupMergePlan, groupQuotePlan, groupRhythmEnabled, pickAutoReply, pickDirectRequester, policyFor, sameNameNote, topicRelevance }"],
    [outgoingGroup, `    if (inGroup && !(groupRhythmEnabled(cfg) && opts.groupTurn?.source === 'speakup')) {
      const gid = chatId.slice(6)
      const at = Date.now()
      const said = (groupSaid.get(gid) || []).filter((t) => at - t < 3600_000)
      said.push(at)
      groupSaid.set(gid, said)
      groupEngaged.set(gid, at + (groupRhythmEnabled(cfg) ? 180_000 : ENGAGE_MS))
    }`],
    ["    if (chatId.startsWith('group:')) lastGroupAt.set(chatId.slice(6), Date.now())",
      "    if (inGroup && !groupRhythmEnabled(cfg)) lastGroupAt.set(chatId.slice(6), Date.now())"],
    ["    // 文件先记着，她要读的时候用 qq_read_file 取\n    if (msg.files.length) {",
      "    // 仅白名单中的真人群消息刷新定时搭话的群活跃时间。\n    if (msg.kind === 'group' && msg.groupId && msg.messageId && String(msg.messageId) !== '0' && groupRhythmEnabled(cfg)) {\n      lastGroupAt.set(String(msg.groupId), Math.max(now, lastGroupAt.get(String(msg.groupId)) || 0))\n    }\n    // 文件先记着，她要读的时候用 qq_read_file 取\n    if (msg.files.length) {"],
    ["if (msg.kind === 'group' && msg.groupId) lastGroupAt.set(String(msg.groupId), now)",
      "if (msg.kind === 'group' && msg.groupId && !groupRhythmEnabled(cfg)) lastGroupAt.set(String(msg.groupId), now)"],
    ["async function groupPrompt(chat, mode, imageRoom = 0) {",
      "async function groupPrompt(chat, mode, imageRoom = 0, triggers = []) {"],
    ["    const refs = {}\n    const numbered = fresh.map((x, i) => {\n      if (x.mid && x.mid !== '0') refs[i + 1]",
      "    const tunedRhythm = groupRhythmEnabled(getConfig())\n    const quotePlan = tunedRhythm ? groupQuotePlan(fresh, triggers, getConfig()) : null\n    const refs = {}\n    const numbered = fresh.map((x, i) => {\n      if ((!quotePlan || quotePlan.allowed) && x.mid && x.mid !== '0') refs[i + 1]"],
    [oldQuoteNote, `      (!quotePlan
        ? ${oldQuoteNote.trim().slice(0, -2)}
        : quotePlan.allowed
          ? '多人同时聊天时，只有能确认要接谁的话才用 <reply:编号>；一次最多引用一条。\\n'
          : '这一段直接回复，不使用引用标签。\\n') +`],
    ["autoReply: pickAutoReply(fresh), directRequester: pickDirectRequester(fresh)",
      "autoReply: quotePlan ? quotePlan.target : pickAutoReply(fresh), directRequester: pickDirectRequester(fresh)"],
    ["      const gp = await groupPrompt(p.chat, p.mode, Math.max(0, 4 - p.images.length))",
      "      const gp = await groupPrompt(p.chat, p.mode, Math.max(0, 4 - p.images.length), p.groupTriggers)"],
    ["  function enqueue(chat, content, senderId, wantVoice, mode = 'must', extra = {}) {", `  function trackGroupMerge(chatId, pendingTurn, trigger, merge) {
    const now = Date.now()
    const before = pendingTurn.groupMerge?.deadline
    pendingTurn.groupMerge = groupMergePlan(pendingTurn.groupMerge, trigger, pendingTurn.firstAt, merge, now)
    if (before === pendingTurn.groupMerge.deadline && pendingTurn.timer) return
    clearTimeout(pendingTurn.timer)
    pendingTurn.timer = setTimeout(() => flush(chatId), Math.max(0, pendingTurn.groupMerge.deadline - now))
    pendingTurn.timer.unref?.()
  }

  function enqueue(chat, content, senderId, wantVoice, mode = 'must', extra = {}) {`],
    [`    clearTimeout(p.timer)
    if (!m.enabled) return flush(chat.chatId)
    // 群里大家一来一回说得慢，多等一会儿把一段话攒齐
    const group = chat.kind === 'group'
    const wait = (group ? m.groupWaitSec : m.waitSec) * 1000`,
      `    if (!m.enabled) {
      clearTimeout(p.timer)
      return flush(chat.chatId)
    }
    const group = chat.kind === 'group'
    if (group && groupRhythmEnabled(getConfig())) return trackGroupMerge(chat.chatId, p, extra.groupTrigger, m)
    clearTimeout(p.timer)
    const wait = (group ? m.groupWaitSec : m.waitSec) * 1000`],
    ["        if (pending.has(msg.chatId)) await addGroupImages(msg, groupEntry)", `        const pendingTurn = pending.get(msg.chatId)
        if (pendingTurn) {
          if (groupRhythmEnabled(cfg) && cfg.merge.enabled) {
            const uid = msg.atOthers || msg.replyId || decision.stopGroupFollowup ? '' : String(msg.userId || '')
            trackGroupMerge(msg.chatId, pendingTurn, { uid, t: now, canExtend: pendingTurn.senders.has(uid) }, cfg.merge)
          }
          await addGroupImages(msg, groupEntry)
        }`],
    ["joinTopic: (gid) => groupEngaged.set(String(gid), Date.now() + ENGAGE_MS)",
      "joinTopic: (gid) => groupEngaged.set(String(gid), Date.now() + (groupRhythmEnabled(getConfig()) ? 180_000 : ENGAGE_MS))"],
    ["    turnState.set(key, st)\n    content = await seedHistoryOnce(sessionId, chat, content)",
      "    if (!opts.steer && chat.kind === 'group' && opts.source === 'speakup' && !st.groupTurn) st.groupTurn = { source: 'speakup' }\n    turnState.set(key, st)\n    content = await seedHistoryOnce(sessionId, chat, content)"],
  ],
  [POLICY]: [
    ["/** 接话时给她的提示：告诉她已经连着说了几次没人理，让她自己判断要不要停。 */\nexport function engagedHint", `export function groupRhythmEnabled(cfg) {
  return cfg?.ext?.['kirino-chat']?.groupRhythmEnabled !== false
}

/** 同一发言人短时连续来信才续等，整批保留固定最晚截止时间。 */
export function groupMergePlan(previous, trigger, firstAt, merge, now) {
  const cap = (seconds, upper) => Number.isFinite(seconds) ? Math.max(0, Math.min(upper, seconds * 1000)) : upper
  const hardAt = firstAt + cap(merge.groupMaxSec, 5000)
  const wait = cap(merge.groupWaitSec, 2000)
  const deadline = previous ? Math.min(previous.deadline, hardAt) : Math.min(firstAt + wait, hardAt)
  const sender = trigger?.uid ? String(trigger.uid) : ''
  const at = Number.isFinite(trigger?.t) ? trigger.t : null
  if (previous?.at != null && at != null && at < previous.at) return { ...previous, deadline }
  const fast = trigger?.canExtend !== false && sender && sender === previous?.sender &&
    at != null && previous.at != null && at - previous.at <= 1500
  return { sender, at, deadline: fast && now < deadline ? Math.max(deadline, Math.min(now + wait, hardAt)) : deadline }
}

/** 只有近期多人发言时允许引用，且自动引用只在目标唯一时发生。 */
export function groupQuotePlan(fresh, triggers, cfg) {
  const configured = cfg?.ext?.['kirino-chat']?.groupQuoteWindowSec
  const window = Number.isFinite(configured) ? Math.max(5, Math.min(120, configured)) * 1000 : 30_000
  const latest = Math.max(0, ...fresh.map((row) => Number(row.t) || 0))
  const recent = fresh.filter((row) => row.uid && Number.isFinite(row.t) && latest - row.t <= window)
  const speakers = new Set(recent.map((row) => String(row.uid)))
  if (speakers.size <= 1) return { allowed: false, target: null }
  const direct = recent.filter((row) => row.direct && row.mid && String(row.mid) !== '0')
  if (direct.length) return { allowed: true, target: pickDirectRequester(direct) }
  const candidates = triggers.filter((row) => row.mid && String(row.mid) !== '0' && speakers.has(String(row.uid)) && latest - row.t <= window)
  const target = new Set(candidates.map((row) => String(row.uid))).size === 1 ? candidates.at(-1) : null
  return { allowed: true, target: target && { mid: String(target.mid), uid: String(target.uid) } }
}

/** 免 @ 续聊的提示和停止条件。 */
export function engagedHint`],
  ],
  [SCHEDULE]: [
    ["    const limit = Number.isFinite(Number(c.groupMaxPerDay)) ? Number(c.groupMaxPerDay) : 2",
      `    const configuredLimit = Number.isFinite(Number(c.groupMaxPerDay)) ? Number(c.groupMaxPerDay) : 2
    const limit = cfg.ext?.['kirino-chat']?.groupRhythmEnabled === false ? configuredLimit : Math.min(2, Math.floor(configuredLimit))`],
    ["await hub.pushToSession({ chatId: `group:\${gid}`, kind: 'group', groupId: String(gid), userId: '', nickname: '' }, [{ type: 'text', text: prompt }], '')",
      "await hub.pushToSession({ chatId: `group:\${gid}`, kind: 'group', groupId: String(gid), userId: '', nickname: '' }, [{ type: 'text', text: prompt }], '', { source: 'speakup' })"],
  ],
};

export function patchGroupRhythmFile(name, source, revert = false) {
  if (!Object.hasOwn(changes, name)) throw new Error("未知的群节奏补丁文件");
  for (const [original, patched] of changes[name]) {
    const [from, to] = revert ? [patched, original] : [original, patched];
    const fromCount = source.split(from).length - 1;
    const toCount = source.split(to).length - 1;
    const overlap = to.includes(from) ? toCount : 0;
    if (fromCount === overlap && toCount === 1) continue;
    if (fromCount !== 1 || toCount !== Number(from.includes(to))) throw new Error(`未识别到 Aurabot 1.2.1 的群节奏接线：${name}`);
    source = source.replace(from, () => to);
  }
  return source;
}

function install(file, body) {
  const temporary = mkdtempSync(join(dirname(file.target), ".group-rhythm-"));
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
  if (positionals.length !== 1) throw new Error("用法：node scripts/patch-aurabot-group-rhythm.mjs [--revert] <Aurabot 插件目录>");
  if (JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version !== "1.2.1") throw new Error("需要 Aurabot 1.2.1");
  const files = Object.keys(changes).map((name) => {
    const target = join(root, name);
    const before = readFileSync(target, "utf8");
    return { target, before, after: patchGroupRhythmFile(name, before, values.revert), mode: statSync(target).mode & 0o777 };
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
  console.log(files.length ? (values.revert ? "已撤回群节奏补丁" : "已应用群节奏补丁") : "群节奏补丁已处于目标状态");
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try { main(); } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
