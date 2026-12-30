// 桐乃小屋（Kirino Space）一次性注册/重置邀请码自动发码子模块
// 触发条件：群聊 @桐乃 发送「领养桐乃 / 桐乃小屋 / 桐乃空间 / 我的桐乃」（或带 / 前缀），或私聊发送上述关键词。
// 凭证与地址仅从宿主私有配置 ext.kirino-chat 或环境变量读取，未配置令牌时静默跳过。

const DEFAULT_API_BASE = "http://127.0.0.1:3918";
const TRIGGER_RE = /^([/／])?(?:领养桐乃|桐乃小屋|桐乃空间|我的桐乃)$/;
const COOLDOWN_MS = 20_000;

export function parseKirinoSpaceCommand(msg, botQQ = "") {
  if (!msg || !msg.chatId || !msg.userId) return { matched: false };
  const raw = String(msg.wakeText ?? msg.text ?? "").trim();
  if (!raw) return { matched: false };

  const clean = raw.replace(/^(?:@\S+\s*)+/, "").trim();
  const match = clean.match(TRIGGER_RE);
  if (!match) return { matched: false };

  const hasSlash = Boolean(match[1]);
  if (msg.kind === "private") {
    return { matched: true, clean };
  }
  if (msg.kind !== "group") {
    return { matched: false };
  }

  const segs = Array.isArray(msg.raw?.message) ? msg.raw.message : [];
  const cleanBotQQ = String(botQQ || "");
  const atBot = Boolean(
    msg.mentioned === true ||
      (cleanBotQQ && segs.some((s) => s?.type === "at" && String(s.data?.qq || "") === cleanBotQQ))
  );
  if (!atBot && !hasSlash) {
    return { matched: false };
  }
  if (msg.atOthers && !atBot) {
    return { matched: false };
  }
  return { matched: true, clean };
}

export function resolveKirinoSpaceConfig(cfg = {}, env = process.env) {
  const ext = cfg?.ext?.["kirino-chat"] || {};
  const enabled = ext.kirinoSpaceEnabled !== false;
  const apiBase = String(ext.kirinoSpaceApi || env.KIRINO_SPACE_API || DEFAULT_API_BASE).replace(/\/+$/, "");
  const token = String(ext.kirinoSpaceToken || env.KIRINO_BOT_TOKEN || "").trim();
  return { enabled, apiBase, token, configured: enabled && Boolean(token) };
}

export function registerKirinoSpaceInvite(api, opts = {}) {
  const fetchImpl = opts.fetchImpl || globalThis.fetch;
  const nowFn = opts.now || Date.now;
  const cooldownMs = Number.isFinite(opts.cooldownMs) ? opts.cooldownMs : COOLDOWN_MS;
  const lastByUser = new Map();
  let issuedCount = 0;
  let lastIssuedAt = null;
  let lastError = null;

  api.on("message", async (msg) => {
    const cfg = api.config?.() || {};
    const spaceCfg = resolveKirinoSpaceConfig(cfg, opts.env || process.env);
    if (!spaceCfg.configured) return false;

    const parsed = parseKirinoSpaceCommand(msg, cfg.botQQ);
    if (!parsed.matched) return false;

    const uid = String(msg.userId || "").trim();
    if (!/^\d{5,15}$/.test(uid)) return false;

    const now = nowFn();
    const prev = lastByUser.get(uid) || 0;
    if (cooldownMs > 0 && now - prev < cooldownMs) {
      await api.reply(msg, "刚才不是才给你发过一次性邀请码吗？直接拿刚才那个去注册就行啦，别刷屏！哼");
      return true;
    }

    const groupId = msg.kind === "group"
      ? String(msg.groupId || msg.chatId || "").replace(/^group:/, "")
      : "";
    const nickname = String(msg.nickname || "").trim().slice(0, 32);

    try {
      const res = await fetchImpl(`${spaceCfg.apiBase}/api/bot/invite`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Bot-Token": spaceCfg.token,
        },
        body: JSON.stringify({ qq: uid, nickname, groupId }),
        signal: AbortSignal.timeout(8000),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.ok || !data?.replyText) {
        const errMsg = data?.error || `HTTP ${res.status}`;
        lastError = errMsg;
        api.log?.warn?.(`[kirino-space-invite] 签发邀请码失败: ${errMsg}`);
        await api.reply(msg, "呜……桐乃小屋后台刚才开了点小差，稍等几秒再喊我一次「领养桐乃」吧！");
        return true;
      }

      lastByUser.set(uid, now);
      issuedCount += 1;
      lastIssuedAt = now;
      lastError = null;
      await api.reply(msg, String(data.replyText));
      api.log?.info?.(`[kirino-space-invite] 已向群友签发一次性小屋邀请码 (kind=${msg.kind})`);
      return true;
    } catch (err) {
      lastError = String(err?.message || err);
      api.log?.warn?.(`[kirino-space-invite] 请求小屋接口异常: ${lastError}`);
      await api.reply(msg, "呜……连不上桐乃小屋后台啦，稍等片刻再试试吧！");
      return true;
    }
  });

  api.route?.("/kirino-space/status", () => {
    const cfg = api.config?.() || {};
    const spaceCfg = resolveKirinoSpaceConfig(cfg, opts.env || process.env);
    return {
      ok: true,
      enabled: spaceCfg.enabled,
      configured: spaceCfg.configured,
      apiBase: spaceCfg.apiBase,
      issuedCount,
      lastIssuedAt,
      lastError,
    };
  });
}
