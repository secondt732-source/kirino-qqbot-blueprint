// 桐乃私聊真实「对方正在输入…」状态 + 自动已读 (NapCat set_input_status / mark_msg_as_read)
// - 0 个额外 LLM 工具，私聊发消息后 QQ 顶部真实显示“对方正在输入…”，直到桐乃回复发出为止！

const MAX_TYPING_MS = 18_000;
const REFRESH_MS = 4_500;

export function registerTypingPresence(api) {
  const activeTimers = new Map(); // chatId -> { interval, stopTimer }
  const stats = { typingStarted: 0, markedRead: 0, errors: 0 };

  function stopTyping(chatId) {
    const t = activeTimers.get(chatId);
    if (!t) return;
    clearInterval(t.interval);
    clearTimeout(t.stopTimer);
    activeTimers.delete(chatId);
  }

  function pulseTyping(uid) {
    api.onebot("set_input_status", { user_id: Number(uid), event_type: 1 }, { timeoutMs: 3000 })
      .catch(() => { stats.errors++; });
  }

  // 1. Trigger mark_msg_as_read + private typing indicator when a real message arrives
  api.on("message", (msg) => {
    if (!msg || !msg.chatId || !msg.userId) return false;
    const cfg = api.config();
    if (!cfg.enabled || cfg.dryRun) return false;

    if (msg.kind === "private") {
      const uid = String(msg.userId);
      const chatId = String(msg.chatId);

      // Mark private chat read naturally
      api.onebot("mark_msg_as_read", { user_id: Number(uid) }, { timeoutMs: 3000 })
        .then(() => { stats.markedRead++; })
        .catch(() => {});

      // Start realistic typing indicator (small 350ms read pause, then pulse until reply sends)
      stopTyping(chatId);
      const startDelay = setTimeout(() => {
        pulseTyping(uid);
        stats.typingStarted++;
        const interval = setInterval(() => pulseTyping(uid), REFRESH_MS);
        const stopTimer = setTimeout(() => stopTyping(chatId), MAX_TYPING_MS);
        activeTimers.set(chatId, { interval, stopTimer });
      }, 350);
      activeTimers.set(chatId, { interval: startDelay, stopTimer: setTimeout(() => stopTyping(chatId), MAX_TYPING_MS + 500) });
      return false;
    }

    // Group chat: only mark read when explicitly mentioned
    if (msg.kind === "group" && msg.mentioned && msg.groupId) {
      api.onebot("mark_msg_as_read", { group_id: Number(msg.groupId) }, { timeoutMs: 3000 })
        .then(() => { stats.markedRead++; })
        .catch(() => {});
    }
    return false;
  });

  // 2. Stop typing indicator as soon as outgoing reply sends
  api.on("send", (segments, info) => {
    const cid = String(info?.chatId || "");
    if (cid && activeTimers.has(cid)) stopTyping(cid);
    return segments;
  });

  api.onDispose(() => {
    for (const cid of [...activeTimers.keys()]) stopTyping(cid);
  });

  api.route("/typing/status", () => ({
    ok: true,
    activePrivateTyping: activeTimers.size,
    ...stats,
  }));
}
