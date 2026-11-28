// 桐乃群聊复读机跟风与打断施法 (0 LLM 工具、0 Token 开销、纯群聊活人感)
// 当 2 位以上不同群友在 2 分钟内复读同一句短梗时，桐乃偶尔打断施法或傲娇跟风 +1！

const GROUP_COOLDOWN_MS = 15 * 60_000;
const WINDOW_MS = 2 * 60_000;
const UNSAFE_RE = /http|www\.|死|操|草泥马|傻逼|sb\b|日死|超市你|逼|滚|撤回|提醒|总结|印象|海龟汤|猜番|运势|词云|入典|敲打|摸头/i;

const BREAK_LINES = [
  "够了啊 复读机上瘾是不是 (¬_¬ )",
  "打断施法！你们烦不烦啊 (╬◣д◢)",
  "全群就剩复读机了吗 笨蛋们 (￣へ￣)",
  "喂 别刷屏复读了 幼稚死了 (¬_¬)",
  "到此为止！再复读我可要翻白眼了 (；一_一)",
];

function normalizePhrase(raw) {
  let s = String(raw || "").trim();
  if (!s || s.startsWith("[") || s.startsWith("/") || s.startsWith("／")) return "";
  // Strip leading @mention
  s = s.replace(/^(?:@\S+\s*)+/, "").trim();
  if (s.length < 2 || s.length > 26 || UNSAFE_RE.test(s)) return "";
  const norm = s
    .toLowerCase()
    .replace(/肯德基/g, "kfc")
    .replace(/[\s，。！？!?~～]+/g, "");
  return norm.length >= 2 ? { raw: s, norm } : null;
}

export function registerHerdEcho(api) {
  const recentByGroup = new Map(); // gid -> [{ norm, raw, uid, at }]
  const cooldownByGroup = new Map();
  const stats = { broken: 0, joined: 0 };

  api.on("message", (msg) => {
    if (!msg || msg.kind !== "group" || !msg.groupId || !msg.userId) return false;
    const cfg = api.config();
    if (!cfg.enabled || cfg.dryRun) return false;

    const gid = String(msg.groupId);
    const allow = cfg.allow?.groups || [];
    if (allow.length && !allow.includes(gid)) return false;

    const bjHour = new Date(Date.now() + 8 * 3600_000).getUTCHours();
    if (bjHour >= 23 || bjHour < 7) return false;

    const parsed = normalizePhrase(msg.text || msg.wakeText || "");
    if (!parsed) return false;

    const now = Date.now();
    const list = (recentByGroup.get(gid) || []).filter((x) => now - x.at <= WINDOW_MS);
    list.push({ norm: parsed.norm, raw: parsed.raw, uid: String(msg.userId), at: now });
    recentByGroup.set(gid, list.slice(-20));

    // Check cooldown
    if (now - (cooldownByGroup.get(gid) || 0) < GROUP_COOLDOWN_MS) return false;

    // Count distinct users repeating this exact normalized phrase
    const matched = list.filter((x) => x.norm === parsed.norm);
    const distinctUsers = new Set(matched.map((x) => x.uid));
    if (distinctUsers.size < 2) return false;
    // Wait until 3rd repeat OR 2nd repeat with 55% chance
    if (matched.length < 3 && Math.random() > 0.55) return false;

    cooldownByGroup.set(gid, now);
    recentByGroup.set(gid, list.filter((x) => x.norm !== parsed.norm));

    const shouldJoin = parsed.raw.length <= 12 && Math.random() < 0.42;
    const replyText = shouldJoin
      ? `${parsed.raw} (￣∀￣)`
      : BREAK_LINES[Math.floor(Math.random() * BREAK_LINES.length)];

    const chatId = msg.chatId;
    setTimeout(async () => {
      try {
        await api.sendText(chatId, replyText);
        if (shouldJoin) stats.joined++;
        else stats.broken++;
        api.log.info(`[herd-echo] group=${gid} mode=${shouldJoin ? "join" : "break"} phrase=${parsed.raw}`);
      } catch {}
    }, 1500 + Math.floor(Math.random() * 2000));

    return false;
  });

  api.route("/herd/status", () => ({
    ok: true,
    ...stats,
    cooldownMin: GROUP_COOLDOWN_MS / 60_000,
  }));
}
