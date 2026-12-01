import { groupScope, qqId, readObject, saveObject } from "./memory-scope.mjs";

const PERSONAL = {
  别理我: ["ignore", true, "知道了 有事你叫我"],
  可以理我: ["ignore", false, "嗯 记住了"],
  别语音: ["voice", true, "行 给你发文字"],
  可以语音: ["voice", false, "行 可以发语音了"],
  别发表情: ["sticker", true, "好 表情包先收起来"],
  可以发表情: ["sticker", false, "知道了 可以发了"],
};
const OWNER = { 停止主动: true, 恢复主动: false };
const COMMANDS = ["安静", "取消安静", ...Object.keys(PERSONAL), ...Object.keys(OWNER)];

function privateUser(chatId) {
  return /^private:(\d+)$/.exec(String(chatId || ""))?.[1] || "";
}

function turnUsers(chatId, turn) {
  const uid = privateUser(chatId);
  if (uid) return [uid];
  return (turn?.triggers || []).map(({ uid }) => qqId(uid)).filter(Boolean);
}

function durationMs(text) {
  const match = /^(\d+)(m|h)$/i.exec(text || "1h");
  if (!match) return 0;
  const result = Number(match[1]) * (match[2].toLowerCase() === "h" ? 3_600_000 : 60_000);
  return Number.isSafeInteger(result) && result <= 7 * 86_400_000 ? result : 0;
}

export function registerQuietControls(api, { now = Date.now } = {}) {
  const path = api.dataDir("quiet.json");
  const loaded = readObject(path, {});
  let state = { globalPaused: loaded.globalPaused === true, groups: { ...loaded.groups }, users: { ...loaded.users } };
  const enabled = () => api.settings?.()?.quietControlsEnabled !== false;
  const groupQuiet = (chatId) => enabled() && Number(state.groups[groupScope(chatId)]) > now();
  const preferences = (uid) => (enabled() && uid && state.users[uid]) || {};
  const blocksSpeakup = (chatId) => state.globalPaused || groupQuiet(chatId) || preferences(privateUser(chatId)).ignore === true;

  function change(name, arg, msg, hostCommand = false) {
    const uid = qqId(msg?.userId);
    if (!uid) return null;
    if (Object.hasOwn(OWNER, name)) {
      if (!api.isOwner(uid)) return "这个命令只有主人能用";
      if (arg) return `用法：/${name}`;
      const globalPaused = OWNER[name];
      persist({ ...state, globalPaused });
      return globalPaused ? "好 先暂停主动搭话" : "好 可以主动搭话了";
    }
    if (!enabled()) return "当前关闭了安静和个人偏好命令";
    if (Object.hasOwn(PERSONAL, name)) {
      if (arg) return `用法：/${name}`;
      const [field, value, answer] = PERSONAL[name];
      const users = { ...state.users };
      const next = { ...users[uid] };
      if (value) next[field] = true;
      else delete next[field];
      if (Object.keys(next).length) users[uid] = next;
      else delete users[uid];
      persist({ ...state, users });
      return answer;
    }
    const group = groupScope(msg.chatId);
    if (!group && hostCommand && name === "安静" && api.core?.mutes && api.isOwner(uid)) {
      // Keep the existing owner-only private alias for the host mute command.
      const minutes = Math.max(0, Math.min(7 * 24 * 60, Number.parseInt(arg, 10) || 0));
      api.core.mutes.set(msg.chatId, minutes);
      api.use?.("mood")?.nudge?.(-6, "主人让她闭嘴");
      return minutes ? `好，我在这里安静 ${minutes} 分钟` : "好，我在这里先不说话了，想我了发 /active";
    }
    if (!group || msg.kind !== "group") return "这个命令要在群里用";
    const groups = Object.fromEntries(Object.entries(state.groups).filter(([, expiry]) => expiry > now()));
    if (name === "取消安静") {
      if (arg) return "用法：/取消安静";
      delete groups[group];
      persist({ ...state, groups });
      return "好 恢复本群聊天";
    }
    const ms = durationMs(arg);
    if (!ms) return "用法：/安静 1h 或 /安静 30m，最长 7 天";
    groups[group] = now() + ms;
    persist({ ...state, groups });
    return `好 安静 ${ms / 60_000} 分钟 有事就叫我`;
  }

  function persist(next) {
    saveObject(path, next);
    state = next;
  }

  function command(name, arg, msg, hostCommand = false) {
    if (api.config().dryRun) return "当前是试运行 设置未写入";
    try { return change(name, arg, msg, hostCommand); }
    catch { return "设置保存失败 稍后再试"; }
  }

  // The host handles owner commands before message listeners, including its old 安静 alias.
  for (const name of COMMANDS) api.command?.({ name, run: (arg, msg) => command(name, arg, msg, true) });
  api.on("message", async (msg) => {
    const match = /^[/／]([^\s]+)(?:\s+(.+))?$/.exec(String(msg?.text || "").trim());
    if (!match || !COMMANDS.includes(match[1])) return false;
    const answer = command(match[1], (match[2] || "").trim(), msg);
    if (!answer) return false;
    await api.reply(msg, answer);
    return true;
  });

  function passiveBlocked(chatId, mode, users) {
    if (mode === "must") return false;
    return groupQuiet(chatId) || (state.globalPaused && mode === "interject") ||
      users.some((uid) => preferences(uid).ignore === true);
  }

  function turnBlocked(chatId, turn) {
    if (turn?.source === "speakup") return blocksSpeakup(chatId);
    return Boolean(turn?.triggers?.length && passiveBlocked(chatId, turn.mode, turnUsers(chatId, turn)));
  }

  function mediaPreferences(chatId, turn) {
    const opts = turnUsers(chatId, turn).map(preferences);
    return { noVoice: opts.some((item) => item.voice || item.ignore), noSticker: opts.some((item) => item.sticker || item.ignore) };
  }

  api.on("group/decide", (decision, info) => {
    if (!info?.msg || info.explicit || !decision?.reply) return decision;
    if (!passiveBlocked(info.msg.chatId, decision.mode, [qqId(info.msg.userId)])) return decision;
    return { reply: false, mode: "none", reason: "安静偏好暂停主动接话" };
  });
  api.on("prompt", (content, info) => {
    const chatId = info?.chat?.chatId;
    if (info?.source === "speakup" && blocksSpeakup(chatId)) return null;
    if (turnBlocked(chatId, info?.groupTurn)) return null;
    if (!Array.isArray(content)) return content;
    const { noVoice, noSticker } = mediaPreferences(chatId, info?.groupTurn);
    const note = [noVoice && "用文字回复", noSticker && "别附表情包"].filter(Boolean).join("，");
    return note ? [{ type: "text", text: "【当事人偏好】" + note }, ...content] : content;
  });
  api.on("reply/items", (items, info) => {
    if (!Array.isArray(items)) return items;
    if (turnBlocked(info?.chatId, info?.groupTurn)) return null;
    const { noVoice, noSticker } = mediaPreferences(info?.chatId, info?.groupTurn);
    const hasText = items.some((item) => item.kind === "text" && String(item.value || "").trim());
    return items.flatMap((item) => {
      if (noSticker && item.kind === "sticker") return [];
      if (!noVoice || item.kind !== "voice") return [item];
      if (hasText) return [];
      const value = String(item.value || "").replace(/^\[[a-z_-]+\]\s*/i, "").trim();
      return value ? [{ ...item, kind: "text", value }] : [];
    });
  });
  api.on("send", (segments, info) => {
    const turn = info?.groupTurn;
    if (turnBlocked(info?.chatId, turn)) return null;
    if (!Array.isArray(segments) || !turn) return segments;
    const { noVoice, noSticker } = mediaPreferences(info.chatId, turn);
    if ((noVoice && segments.some((segment) => segment.type === "record")) ||
        (noSticker && /^\[表情\]/.test(info.note || ""))) return null;
    return segments;
  });
  return { blocksSpeakup };
}
