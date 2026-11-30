// 桐乃 QQ 原生贴表情回应 + 反向表情感知 (NapCat set_msg_emoji_like / group_msg_emoji_like)
// - 0 个额外 LLM 工具占用，纯轻量事件驱动，在不插嘴的消息里也能像真人一样顺手贴个表情刷存在感！

const SERIOUS_RE = /吵起来|滚出去|真生气了|别开玩笑|严肃点|报警|去世|住院|抢救|抑郁|不想活|自杀|自残|分手了|裁员|被骗|出车祸|救命啊/i;

// 经 NapCat/QQ 验证的标准系统表情 ID
const REACT_RULES = [
  { name: "love_acg", re: /梅露露|高坂桐乃|桐乃超可爱|俺妹|妹空|黑猫可爱/, faces: ["66", "76", "319"], prob: 0.55 },
  { name: "showoff",  re: /出货|十连|单抽|保底|满命|欧皇|手办|谷子|景品|周边|到货|立牌/, faces: ["76", "277", "319"], prob: 0.42 },
  { name: "funny",    re: /哈哈{1,}|笑死|离谱|抽象|绷不住|草$|逆天|典中典|乐子/, faces: ["182", "277"], prob: 0.24 },
  { name: "provoke",  re: /笨蛋桐乃|变态|滚啊|吃屁|傻逼|sb\b|菜死了/i, faces: ["38", "146"], prob: 0.45 },
  { name: "question", re: /[?？]{3,}|啥玩意|什么鬼/, faces: ["32"], prob: 0.25 },
];

const FACE_LABEL = {
  "66": "爱心", "76": "赞", "182": "笑哭", "277": "狗头", "319": "比心",
  "38": "敲打", "146": "爆筋生气", "32": "疑问", "59": "便便", "282": "敬礼",
};

const GROUP_COOLDOWN_MS = 90_000;
const MAX_PER_GROUP_DAY = 24;

function bjDateKey() {
  return new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
}

import { gatewayExtensionsEnabled } from "./runtime.mjs";
export function registerEmojiReact(api) {
  const lastReactAt = new Map();     // groupId -> ts
  const dailyCount = new Map();      // `${day}:${groupId}` -> count
  const inboundNote = new Map();     // chatId -> { text, at }
  const stats = { sent: 0, failed: 0, inboundSeen: 0, lastError: "" };

  // 1. Outbound natural emoji reaction on whitelisted group messages (non-blocking, never steals message!)
  api.on("message", (msg) => {
    if (!gatewayExtensionsEnabled(api) || !msg || msg.kind !== "group" || !msg.messageId) return false;
    const text = String(msg.text || msg.wakeText || "").trim();
    if (!text || text.length < 2 || SERIOUS_RE.test(text)) return false;

    const gid = String(msg.groupId || "");
    if (!gid) return false;
    const allowGroups = api.config().allow?.groups || [];
    if (allowGroups.length && !allowGroups.includes(gid)) return false;

    const now = Date.now();
    if (now - (lastReactAt.get(gid) || 0) < GROUP_COOLDOWN_MS) return false;

    const dayKey = `${bjDateKey()}:${gid}`;
    const used = dailyCount.get(dayKey) || 0;
    if (used >= MAX_PER_GROUP_DAY) return false;

    for (const rule of REACT_RULES) {
      if (!rule.re.test(text)) continue;
      if (Math.random() > rule.prob) break;

      const faceId = rule.faces[Math.floor(Math.random() * rule.faces.length)];
      lastReactAt.set(gid, now);
      dailyCount.set(dayKey, used + 1);

      // Delay 1.2–3.5s like a real human reading & tapping
      const delay = 1200 + Math.floor(Math.random() * 2300);
      api.later(delay, async () => {
        if (!gatewayExtensionsEnabled(api)) return;
        try {
          await api.onebot("set_msg_emoji_like", {
            message_id: Number(msg.messageId),
            emoji_id: String(faceId),
          }, { timeoutMs: 5000 });
          stats.sent++;
          api.log.info(`[emoji-react] group=${gid} msg=${msg.messageId} face=${faceId}(${FACE_LABEL[faceId] || faceId}) rule=${rule.name}`);
        } catch (err) {
          stats.failed++;
          stats.lastError = String(err?.message || err);
        }
      });
      break;
    }
    return false; // NEVER intercept message handling
  });

  // 2. Inbound emoji-like notice awareness (when someone reacts to a group message)
  api.on("onebot", (ev) => {
    if (!gatewayExtensionsEnabled(api) || !ev || ev.post_type !== "notice" || ev.notice_type !== "group_msg_emoji_like") return;
    const gid = String(ev.group_id || "");
    const uid = String(ev.user_id || "");
    const botQQ = String(api.config().botQQ || "");
    if (!gid || !uid || uid === botQQ) return;
    const likes = Array.isArray(ev.likes) ? ev.likes : [];
    const firstId = String(likes[0]?.emoji_id || "");
    const label = FACE_LABEL[firstId] || `表情#${firstId || "?"}`;
    stats.inboundSeen++;
    inboundNote.set(`group:${gid}`, {
      text: `【群友刚贴了表情回应】有群友刚给群里消息贴了「${label}」表情（如正好在和你说话可顺口傲娇调侃一句，没聊到就忽略）。`,
      at: Date.now(),
    });
  });

  // Inject recent inbound emoji reaction note cleanly (TTL 90s)
  api.on("prompt", (content, info) => {
    if (!Array.isArray(content) || !info?.chat || info.chat.kind !== "group") return content;
    const note = inboundNote.get(info.chat.chatId);
    if (!note) return content;
    inboundNote.delete(info.chat.chatId);
    if (Date.now() - note.at > 90_000) return content;
    return [{ type: "text", text: note.text }, ...content];
  });

  api.route("/emoji-react/status", () => ({
    ok: true, extensionsEnabled: gatewayExtensionsEnabled(api),
    ...stats,
    cooldownSec: GROUP_COOLDOWN_MS / 1000,
    maxPerGroupDay: MAX_PER_GROUP_DAY,
  }));
}
