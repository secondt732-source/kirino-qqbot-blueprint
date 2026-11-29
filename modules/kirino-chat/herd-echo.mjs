// 桐乃群聊情境复读跟风 v2.0（关闭复读打断，改为看情况自然复读一次 + 严格防钓鱼/防踩雷守卫）
// 0 LLM 工具、0 Token 开销；仅在安全轻松的群聊队形中自然 +1 复读一次，绝不打断施法、绝不被谐音/认亲/雷区队形钓鱼。

const GROUP_COOLDOWN_MS = 12 * 60_000;
const PHRASE_COOLDOWN_MS = 30 * 60_000;
const WINDOW_MS = 2 * 60_000;

const UNSAFE_OR_TRAP_RE =
  /http|www\.|死|操|草泥马|傻逼|sb\b|日死|超市你|逼|滚|撤回|提醒|总结|印象|海龟汤|猜番|运势|词云|入典|敲打|摸头|爸爸|巴巴|霸霸|爹|爷|义父|干爹|主人|老公|达令|欧尼酱|お兄ちゃん|哥哥|宝宝|老婆|叫我|喊我|跟我念|倒着念|笔名|网名|外号|喜欢你|表白|告白|交往|脸圆|圆脸|胖了|人机|机器人|bot\b|梅露露.*垃圾|吵起来|去世|住院|抑郁|分手|被骗|报警|禁言|踢人|退群|补款|转账|收款|扫码|地址|电话/i;

const FUN_SHORT_RE =
  /^(?:好耶|确实|草+|笑死|绷不住了|牛的|牛逼|nb|666+|赢麻了|太对了|赞同|附议|支持|同意|冲冲冲|冲啊|来了|晚安|早安|加油|厉害|绝了|离谱|太抽象了|抽象|典|乐|麻了|寄|润了|真香|优雅|太强了|呜呜呜|泪目|恭迎|欢迎|祝贺|恭喜|生日快乐|新年快乐|好可爱|可爱|好看|太好看了|wc|卧槽|啊这|懂了|原来如此|好家伙|什么鬼|逆天|无敌|神回|神作)+[!！~～]*$/i;

export function normalizePhrase(raw) {
  let s = String(raw || "").trim();
  if (!s || s.startsWith("[") || s.startsWith("/") || s.startsWith("／") || s.startsWith("@")) return null;
  if (s.length < 2 || s.length > 18) return null;
  if (UNSAFE_OR_TRAP_RE.test(s)) return null;
  // 跳过普通问句（纯刷“？？？”不算正常问句但也不盲目复读）
  if (/[?？]/.test(s)) return null;
  const norm = s
    .toLowerCase()
    .replace(/肯德基/g, "kfc")
    .replace(/[\s，。！!~～]+/g, "");
  return norm.length >= 2 ? { raw: s, norm } : null;
}

export function shouldEchoNow(parsed, distinctCount, rand = Math.random) {
  if (!parsed || distinctCount < 2) return false;
  const isFunShort = FUN_SHORT_RE.test(parsed.raw) || parsed.raw.length <= 8;
  // 3 人及以上成队形：高概率自然跟风一次；2 人刚起头：轻松短梗适度跟风，长句更克制
  let chance;
  if (distinctCount >= 3) {
    chance = isFunShort ? 0.72 : 0.55;
  } else {
    chance = isFunShort ? 0.45 : 0.25;
  }
  return rand() < chance;
}

export function registerHerdEcho(api) {
  const recentByGroup = new Map();   // gid -> [{ norm, raw, uid, at }]
  const cooldownByGroup = new Map(); // gid -> last echo ts
  const echoedPhraseAt = new Map();  // `${gid}:${norm}` -> ts（同一句只复读一次）
  const stats = { joined: 0, skipped: 0 };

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
    recentByGroup.set(gid, list.slice(-24));

    // 群冷却中，或同一句 30 分钟内已经复读过一次 -> 不再重复跟风
    if (now - (cooldownByGroup.get(gid) || 0) < GROUP_COOLDOWN_MS) return false;
    const phraseKey = `${gid}:${parsed.norm}`;
    if (now - (echoedPhraseAt.get(phraseKey) || 0) < PHRASE_COOLDOWN_MS) return false;

    const matched = list.filter((x) => x.norm === parsed.norm);
    const distinctUsers = new Set(matched.map((x) => x.uid));
    if (distinctUsers.size < 2) return false;

    if (!shouldEchoNow(parsed, distinctUsers.size)) {
      stats.skipped++;
      return false;
    }

    cooldownByGroup.set(gid, now);
    echoedPhraseAt.set(phraseKey, now);
    recentByGroup.set(gid, list.filter((x) => x.norm !== parsed.norm));

    const replyText = parsed.raw;
    const chatId = msg.chatId;
    setTimeout(async () => {
      try {
        await api.sendText(chatId, replyText);
        stats.joined++;
        api.log.info(`[herd-echo v2] group=${gid} users=${distinctUsers.size} echo="${replyText}"`);
      } catch {}
    }, 1400 + Math.floor(Math.random() * 1800));

    return false;
  });

  api.route("/herd/status", () => ({
    ok: true,
    version: "2.0.0",
    mode: "echo_once_contextual",
    breakEnabled: false,
    ...stats,
    cooldownMin: GROUP_COOLDOWN_MS / 60_000,
  }));
}
