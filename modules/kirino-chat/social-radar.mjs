// 桐乃群动态雷达：撤回抓包调侃 + 新人 L0 优雅欢迎 + 改群名片察觉
// - 0 个 LLM 工具、纯 OneBot 事件驱动、严格冷却防刷屏、绝不泄露用户隐私原文！

const RECALL_COOLDOWN_MS = 8 * 60_000;
const WELCOME_COOLDOWN_MS = 2 * 60_000;
const CARD_COOLDOWN_MS = 15 * 60_000;
const CACHE_TTL_MS = 3 * 60_000;
const CACHE_MAX = 500;

const RECALL_IMG_LINES = [
  "哈？刚才撤回什么图了 手速这么快心虚啊 (¬_¬)",
  "切 撤回图干嘛 以为我没刷到吗 (￣へ￣)",
  "手速挺快嘛 刚才发了什么见不得人的图啊 (¬_¬ )",
];

const RECALL_TXT_LINES = [
  "哈？刚才撤回啥了 以为我没看见啊 (¬_¬)",
  "切 撤得倒挺快 说错话心虚了吧 (￣へ￣)",
  "喂 撤回什么呢 藏着掖着怪可疑的 (¬_¬ )",
  "手滑了还是后悔了 刚才那句我都瞄到了哦 (￣∀￣)",
];

const WELCOME_L0_LINES = [
  "欢迎新朋友进群呀 有什么想聊的随便说就好 (*´∀｀)",
  "欢迎新人进群～ 大家平时都挺好相处的 别拘束哦 (o´▽`o)",
  "新朋友来啦 欢迎欢迎！多来群里一起聊天呀 (*´∀`)",
];

function pick(arr) {
  return arr[Math.floor(Math.random() * arr.length)];
}

export function registerSocialRadar(api) {
  const recentMsgs = new Map(); // msgId -> { chatId, groupId, userId, nickname, hasImg, at }
  const recallCd = new Map();
  const welcomeCd = new Map();
  const cardCd = new Map();
  const stats = { recallsCaught: 0, welcomesSent: 0, cardNotices: 0 };

  function isAllowedGroup(gid) {
    const allow = api.config().allow?.groups || [];
    return allow.length === 0 || allow.includes(String(gid));
  }

  function isQuietNight() {
    const h = new Date(Date.now() + 8 * 3600_000).getUTCHours();
    return h >= 23 || h < 7;
  }

  // Record minimal metadata in RAM only (zero raw text stored!)
  api.on("message", (msg) => {
    if (!msg || msg.kind !== "group" || !msg.messageId) return false;
    const mid = String(msg.messageId);
    const hasImg = Boolean((msg.images && msg.images.length > 0) || /\[(?:图片|动画表情|表情包)\]/.test(String(msg.text || "")));
    recentMsgs.set(mid, {
      chatId: msg.chatId,
      groupId: String(msg.groupId || ""),
      userId: String(msg.userId || ""),
      nickname: String(msg.nickname || "").slice(0, 14),
      hasImg,
      at: Date.now(),
    });
    if (recentMsgs.size > CACHE_MAX) {
      const now = Date.now();
      for (const [k, v] of recentMsgs) {
        if (now - v.at > CACHE_TTL_MS || recentMsgs.size > CACHE_MAX * 0.8) recentMsgs.delete(k);
        if (recentMsgs.size <= CACHE_MAX * 0.8) break;
      }
    }
    return false;
  });

  api.on("onebot", (ev) => {
    if (!ev || ev.post_type !== "notice") return;
    const cfg = api.config();
    if (!cfg.enabled || cfg.dryRun) return;
    const botQQ = String(cfg.botQQ || "");

    // 1. Group message recall catcher
    if (ev.notice_type === "group_recall") {
      const gid = String(ev.group_id || "");
      const uid = String(ev.user_id || "");
      const op = String(ev.operator_id || "");
      const mid = String(ev.message_id || "");
      if (!gid || !isAllowedGroup(gid) || uid === botQQ || op === botQQ || isQuietNight()) return;
      // Only tease self-recall (skip admin deletions)
      if (op && uid && op !== uid) return;

      const now = Date.now();
      if (now - (recallCd.get(gid) || 0) < RECALL_COOLDOWN_MS) return;

      const meta = recentMsgs.get(mid);
      if (meta) recentMsgs.delete(mid);
      // Only react if recalled quickly (< 2 min)
      if (meta && now - meta.at > 120_000) return;
      if (Math.random() > 0.62) return;

      recallCd.set(gid, now);
      const line = meta?.hasImg ? pick(RECALL_IMG_LINES) : pick(RECALL_TXT_LINES);
      const chatId = `group:${gid}`;
      setTimeout(async () => {
        try {
          await api.sendSegments(chatId, [
            { type: "at", data: { qq: uid } },
            { type: "text", data: { text: ` ${line}` } },
          ], "social-radar-recall");
          stats.recallsCaught++;
          api.log.info(`[social-radar] 撤回抓包 group=${gid} user=${uid}`);
        } catch {}
      }, 1600 + Math.floor(Math.random() * 1800));
      return;
    }

    // 2. New member welcome (L0 surface model Kirino)
    if (ev.notice_type === "group_increase") {
      const gid = String(ev.group_id || "");
      const uid = String(ev.user_id || "");
      if (!gid || !uid || uid === botQQ || !isAllowedGroup(gid) || isQuietNight()) return;
      const now = Date.now();
      if (now - (welcomeCd.get(gid) || 0) < WELCOME_COOLDOWN_MS) return;
      welcomeCd.set(gid, now);
      const chatId = `group:${gid}`;
      setTimeout(async () => {
        try {
          await api.sendSegments(chatId, [
            { type: "at", data: { qq: uid } },
            { type: "text", data: { text: ` ${pick(WELCOME_L0_LINES)}` } },
          ], "social-radar-welcome");
          stats.welcomesSent++;
          api.log.info(`[social-radar] 新人欢迎 group=${gid} user=${uid}`);
        } catch {}
      }, 2500 + Math.floor(Math.random() * 2000));
      return;
    }

    // 3. Group card change notice
    if (ev.notice_type === "group_card") {
      const gid = String(ev.group_id || "");
      const uid = String(ev.user_id || "");
      const oldC = String(ev.card_old || "").trim();
      const newC = String(ev.card_new || "").trim();
      if (!gid || !uid || uid === botQQ || !isAllowedGroup(gid) || isQuietNight()) return;
      if (!oldC || !newC || oldC === newC || newC.length > 20) return;
      const now = Date.now();
      if (now - (cardCd.get(gid) || 0) < CARD_COOLDOWN_MS) return;
      if (Math.random() > 0.45) return;
      cardCd.set(gid, now);
      const chatId = `group:${gid}`;
      setTimeout(async () => {
        try {
          await api.sendText(chatId, `咦 刚改名叫「${newC}」了？这新名字什么品味啊 (¬_¬)`);
          stats.cardNotices++;
          api.log.info(`[social-radar] 改名察觉 group=${gid} ${oldC} -> ${newC}`);
        } catch {}
      }, 2200);
    }
  });

  api.route("/radar/status", () => ({
    ok: true,
    bufferedMsgs: recentMsgs.size,
    ...stats,
  }));
}
