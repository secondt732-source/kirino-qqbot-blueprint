#!/usr/bin/env node
import { mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const HUB = "src/chat/hub.js";
const HOST = "src/host.js";
const modelLog = 'log.info(`${chat.chatId} 的模型切到 ${want}`)';
const changes = {
  [HUB]: [
    ["async function agentFor(chat) {", "async function agentFor(chat, deferModel = false) {"],
    [`    // 模型 / 思考强度和设置不一致就切过去（面板改了模型，下一条消息起生效）
    const target = await resolveTarget(chat)
    assertActive()`,
      `    if (!deferModel) await selectChatModel(chat, agent)
    sessionToChat.set(sessionKey(sid), chat.chatId)
    mount(agent, chat, level)
    return { agent, sessionId: sid, level }
  }

  async function selectChatModel(chat, agent, turn) {
    const target = await resolveTarget(chat, turn)
    assertActive()`],
    [`        ${modelLog}
      }
    }
    sessionToChat.set(sessionKey(sid), chat.chatId)
    mount(agent, chat, level)
    return { agent, sessionId: sid, level }
  }`, `        if (!turn) ${modelLog}
      }
    }
  }`],
    ["function targetModel(chat) {", "function targetModel(chat, turn) {"],
    ["    let sel = t ?", "    let explicitEffort = false\n    let sel = t ?"],
    ["      if (r) sel = { provider: r.provider, model: r.model, reasoningEffort: r.reasoningEffort || cfg.model.reasoningEffort || '' }",
      `      if (r) {
        sel = { provider: r.provider, model: r.model, reasoningEffort: r.reasoningEffort || cfg.model.reasoningEffort || '' }
        explicitEffort = r.source === 'private' && Boolean(r.reasoningEffort)
      }`],
    ["        const r = hooks.model(sel, chat)", "        const r = hooks.model(sel, chat, turn && { ...turn, explicitEffort })"],
    ["async function resolveTarget(chat) {\n    const t = targetModel(chat)",
      "async function resolveTarget(chat, turn) {\n    const t = targetModel(chat, turn)"],
    ["wantsVoice(msg.text), mode, { stickerPick,", `wantsVoice(msg.text), mode, {
      reasoningText: msg.kind === 'private' && msg.messageId && String(msg.messageId) !== '0'
        ? [msg.text, voiceText].filter(Boolean).join(' ') : undefined,
      stickerPick,`],
    ["    if (extra.stickerPick) p.stickerPick =", `    if (typeof extra.reasoningText === 'string') (p.reasoningTexts ||= []).push(extra.reasoningText)
    if (extra.stickerPick) p.stickerPick =`],
    ["queryText: query, steer: true })", "queryText: query, reasoningText: p.reasoningTexts?.join('\\n'), steer: true })"],
    ["queryText: query, speakers: p.speakers", "queryText: query, reasoningText: p.reasoningTexts?.join('\\n'), speakers: p.speakers"],
    [`  async function pushToSession(chat, content, senderId, opts = {}) {
    assertActive()
    const { agent, sessionId } = await agentFor(chat)`,
      `  async function pushToSession(chat, content, senderId, opts = {}) {
    assertActive()
    const deferModel = getConfig().ext?.['kirino-chat']?.privateReasoningEnabled === true &&
      chat.kind === 'private' && senderId && String(chat.userId) === String(senderId) &&
      chat.chatId === 'private:' + senderId && typeof opts.reasoningText === 'string'
    const { agent, sessionId } = await agentFor(chat, deferModel)`],
    [`    } else {
      running.add(chat.chatId)
      await withPromptCapture(sources, () => agent.followup(message))`,
      `    } else {
      if (deferModel) await selectChatModel(chat, agent, { sessionId, senderId, text: opts.reasoningText })
      assertActive()
      running.add(chat.chatId)
      await withPromptCapture(sources, () => agent.followup(message))`],
  ],
  [HOST]: [
    ["model: (sel, chat) => mods.filterSync('model', sel, chat),",
      "model: (sel, chat, turn) => mods.filterSync('model', sel, chat, turn),"],
  ],
};

export function patchPrivateReasoningFile(name, source, revert = false) {
  if (!Object.hasOwn(changes, name)) throw new Error("未知的私聊推理档补丁文件");
  const edits = revert ? [...changes[name]].reverse() : changes[name];
  for (const [original, patched] of edits) {
    const [from, to] = revert ? [patched, original] : [original, patched];
    const fromCount = source.split(from).length - 1;
    const toCount = source.split(to).length - 1;
    if (toCount === 1 && fromCount === Number(to.includes(from))) continue;
    if (fromCount !== 1 || toCount !== Number(from.includes(to))) {
      throw new Error(`未识别到 Aurabot 1.2.1 的私聊推理档接线：${name}`);
    }
    source = source.replace(from, () => to);
  }
  return source;
}

function install(file, source) {
  const temporary = mkdtempSync(join(dirname(file.target), ".private-reasoning-"));
  try {
    const staged = join(temporary, "module.js");
    writeFileSync(staged, source, { mode: file.mode });
    renameSync(staged, file.target);
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}

function main() {
  const { values, positionals } = parseArgs({ options: { revert: { type: "boolean" } }, allowPositionals: true });
  const [root] = positionals;
  if (positionals.length !== 1) throw new Error("用法：node scripts/patch-aurabot-private-reasoning.mjs [--revert] <Aurabot 插件目录>");
  if (JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version !== "1.2.1") throw new Error("需要 Aurabot 1.2.1");
  const files = Object.keys(changes).map((name) => {
    const target = join(root, name);
    const before = readFileSync(target, "utf8");
    return { target, before, after: patchPrivateReasoningFile(name, before, values.revert), mode: statSync(target).mode & 0o777 };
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
  console.log(files.length ? (values.revert ? "已撤回私聊推理档补丁" : "已应用私聊推理档补丁") : "私聊推理档补丁已处于目标状态");
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try { main(); } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
