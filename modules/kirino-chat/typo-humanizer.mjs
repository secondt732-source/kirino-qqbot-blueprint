// 仿 MaiBot 招牌「极低概率手滑打错字 + 1.5s 补改」拟人彩蛋 (0 额外工具)
// 严格克制：概率 3.8%、单聊天 30 分钟冷却、仅限 6–28 字纯闲聊短句，绝不碰 URL/数字/时间/代码/语音/严肃内容！

const TYPO_PROB = 0.038;
const CHAT_COOLDOWN_MS = 30 * 60_000;
const SKIP_RE = /https?:\/\/|```|<voice>|\d{2,}|°C|对不起|抱歉|安慰|去世|住院|报警|提醒|取消|总结/;

// 真实手机拼音输入法最容易手滑选错的同音词对（贴合桐乃高频词汇）
const TYPO_PAIRS = [
  ["梅露露", "没露露"],
  ["手办", "手班"],
  ["周边", "周编"],
  ["懒得", "蓝得"],
  ["笨蛋", "本蛋"],
  ["烦死了", "反死了"],
  ["当然", "当燃"],
  ["肯定", "肯顶"],
  ["觉得", "觉的"],
  ["什么", "深么"],
  ["明天", "名天"],
  ["晚上", "碗上"],
  ["今天", "金天"],
  ["现在", "线在"],
  ["周末", "周摸"],
  ["游戏", "游系"],
  ["动漫", "动满"],
  ["喜欢", "喜换"],
  ["厉害", "利害"],
  ["刚才", "刚财"],
  ["知道", "纸道"],
  ["其实", "气实"],
  ["无语", "舞语"],
  ["确实", "缺实"],
  ["奇怪", "气怪"],
  ["随便", "碎便"],
  ["以为", "已为"],
  ["怎么", "怎摸"],
  ["拍摄", "拍社"],
  ["杂志", "杂至"],
  ["黑猫", "黑毛"],
  ["沙织", "沙只"],
  ["熬夜", "熬页"],
  ["早点", "早电"],
  ["睡觉", "水觉"],
  ["开心", "开新"],
  ["傲娇", "傲交"],
  ["抽卡", "抽咔"],
  ["出货", "出火"],
  ["谷子", "骨子"],
  ["新番", "新翻"],
  ["厉害", "利害"],
];

const FIX_TEMPLATES = [
  (w) => `*${w} 切 打错字了`,
  (w) => `*${w} 烦死了输入法又抽风`,
  (w) => `是${w}啦 手滑了别笑 (¬_¬ )`,
  (w) => `*${w}`,
];

export function tryInjectTypo(text) {
  const s = String(text || "");
  if (!s || s.length < 6 || s.length > 30 || SKIP_RE.test(s)) return null;
  const hits = TYPO_PAIRS.filter(([good]) => s.includes(good));
  if (!hits.length) return null;
  const [good, bad] = hits[Math.floor(Math.random() * hits.length)];
  const mutated = s.replace(good, bad);
  if (mutated === s) return null;
  const fix = FIX_TEMPLATES[Math.floor(Math.random() * FIX_TEMPLATES.length)](good);
  return { good, bad, mutated, fix };
}

export function registerTypoHumanizer(api) {
  const cooldownByChat = new Map();
  const stats = { triggered: 0, lastExample: null };

  api.on("reply/items", (items, info) => {
    if (!Array.isArray(items) || items.length !== 1) return items;
    if (items[0]?.kind !== "text") return items;
    const chatId = String(info?.chatId || "");
    if (!chatId || chatId.startsWith("system:")) return items;

    const now = Date.now();
    if (now - (cooldownByChat.get(chatId) || 0) < CHAT_COOLDOWN_MS) return items;
    if (Math.random() > TYPO_PROB) return items;

    const original = String(items[0].value || "").trim();
    const res = tryInjectTypo(original);
    if (!res) return items;

    cooldownByChat.set(chatId, now);
    stats.triggered++;
    stats.lastExample = { chatId, good: res.good, bad: res.bad, fix: res.fix, at: new Date().toISOString() };
    api.log.info(`[typo] 手滑彩蛋 ${chatId}: ${res.good} -> ${res.bad} (将补发: ${res.fix})`);

    // Send human follow-up correction 1.5–2.4s later
    const delay = 1500 + Math.floor(Math.random() * 900);
    setTimeout(async () => {
      try {
        await api.sendText(chatId, res.fix);
      } catch {}
    }, delay);

    return [{ ...items[0], value: res.mutated }];
  });

  api.route("/typo/status", () => ({
    ok: true,
    prob: TYPO_PROB,
    cooldownMin: CHAT_COOLDOWN_MS / 60_000,
    pairsCount: TYPO_PAIRS.length,
    ...stats,
  }));

  api.route("/typo/test", () => ({
    ok: true,
    sample1: tryInjectTypo("切 才不是在看梅露露呢 懒得理你"),
    sample2: tryInjectTypo("明天周末去秋叶原买手办和周边"),
    skippedNumber: tryInjectTypo("明天早上 8:30 提醒我起床"),
  }));
}
