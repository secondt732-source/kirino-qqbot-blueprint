import { readFileSync } from "node:fs";
import { memberScope, normalizedText, qqId } from "./memory-scope.mjs";
import { classifyOutboundMode, outboundModeFor } from "./outbound-mode.mjs";

const TYPO_PROB = 0.038;
const CHAT_COOLDOWN_MS = 30 * 60_000;
const REPLY_WINDOW_MS = 3_000;
const CONFIRM_WINDOW_MS = 120_000;
const MAX_PENDING_CHATS = 1000;
const SKIP_RE = /\p{N}|https?:\/\/|www\.|(?:[a-z0-9-]+\.)+(?:com|net|org|cn|io|tv)\b|链接|```|<voice>|°C|提醒|取消|总结/iu;
const MONEY = /[￥¥$€£]|人民币|美元|港币|台币|日元|预算|块钱|(?:[零一二两三四五六七八九十百千万亿半]+|几|多少)(?:元|块|毛|角)/u;
const NAMED = /[@＠《》]|\p{Script=Latin}|\p{Script=Katakana}|桐乃|桐桐|黑猫|沙织|绫濑|綾瀬|加奈子|真奈美|京介|梅露露|俺妹|妹[☆星]?空|秋叶原|棕色尘埃|欧阳|诸葛|上官|司马|小[明红芳军刚王李赵陈刘周]|(?:^|[，。！？\s]|找|问|等|和|跟|见|叫|约|给|喊)[赵钱孙李周吴郑王冯陈褚卫蒋沈韩杨朱秦尤许何吕张孔曹严华金魏陶姜谢邹苏潘彭刘林黄罗郭高梁宋唐许邓萧叶马程傅曾][\p{Script=Han}]{1,2}(?=今天|明天|昨晚|应该|可以|已经|说|问|叫|去|来|是谁|的|[，。！？\s]|$)/u;
const CANON = (() => {
  try {
    const rows = JSON.parse(readFileSync(new URL("./kirino-canon-lines.json", import.meta.url), "utf8"));
    const lines = rows.filter(({ grade }) => grade === "A" || grade === "B").map(({ line }) => normalizedText(line)).filter(Boolean);
    return lines.length ? lines : null;
  } catch { return null; }
})();

function protectedText(text) {
  if (!CANON || SKIP_RE.test(text) || MONEY.test(text) || NAMED.test(text)) return true;
  const body = normalizedText(text);
  return CANON.some((line) => body.includes(line));
}

// 真实手机拼音输入法最容易手滑选错的同音词对（贴合桐乃高频词汇）
const TYPO_PAIRS = [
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
  (w) => `是${w}啦 手滑了别笑`,
  (w) => `*${w}`,
];

export function tryInjectTypo(text, random = Math.random) {
  const s = String(text || "");
  if (s.length < 6 || s.length > 30 || protectedText(s) || classifyOutboundMode("", s) !== "daily") return null;
  const hits = TYPO_PAIRS.filter(([good]) => s.includes(good));
  if (!hits.length) return null;
  const [good, bad] = hits[Math.floor(random() * hits.length)];
  const mutated = s.replace(good, bad);
  if (mutated === s) return null;
  const fix = FIX_TEMPLATES[Math.floor(random() * FIX_TEMPLATES.length)](good);
  return { good, bad, mutated, fix };
}

export function registerTypoHumanizer(api, { replyContext, clock = Date.now, random = Math.random } = {}) {
  const cooldownByChat = new Map();
  const recentPrivate = new Map();
  const pending = new Map();
  const stats = { triggered: 0, corrected: 0, cancelled: 0, sendFailed: 0 };

  function remember(map, chatId, value) {
    map.delete(chatId);
    map.set(chatId, value);
    if (map.size > MAX_PENDING_CHATS) map.delete(map.keys().next().value);
  }

  function target(info, chatId, time) {
    const ctx = replyContext?.(info);
    if (!ctx?.scope || !["L1", "L2", "L2_PARTNER", "L3"].includes(ctx.tier)) return "";
    const owner = api.config().ownerQQ;
    const uid = ctx.scope === "private:owner" ? qqId(owner) : qqId(ctx.scope.split(":").at(-1));
    if (!uid || memberScope(chatId, uid, owner) !== ctx.scope) return "";
    const turn = info.groupTurn;
    if (chatId.startsWith("group:")) {
      const triggers = turn?.triggers;
      if (!triggers?.length || triggers.some((row) => String(row.uid) !== uid || row.mentioned !== false)) return "";
    } else if (turn?.source !== "private-reply") {
      const recent = recentPrivate.get(chatId);
      if (turn?.source || !recent || time - recent.at > CONFIRM_WINDOW_MS || !normalizedText(info.userText).includes(recent.body)) return "";
    }
    return uid;
  }

  function filterItems(items, info) {
    if (!Array.isArray(items) || items.length !== 1) return items;
    if (items[0]?.kind !== "text") return items;
    const config = api.config();
    if (config.dryRun || config.ext?.["kirino-chat"]?.typoHumanizerEnabled === false) return items;
    const chatId = String(info?.chatId || "");
    if (chatId.startsWith("group:") && items[0].replyTo) return items;
    const at = clock();
    if (at - (cooldownByChat.get(chatId) ?? -Infinity) < CHAT_COOLDOWN_MS) return items;
    const uid = target(info || {}, chatId, at);
    const input = String(info?.userText || "");
    const original = String(items[0].value || "").trim();
    if (!uid || !input.trim() || protectedText(input) || outboundModeFor(info, info?.text || original) !== "daily" || random() >= TYPO_PROB) return items;
    const res = tryInjectTypo(original, random);
    if (!res) return items;
    remember(pending, chatId, { uid, at, mutated: res.mutated, fix: res.fix });
    return [{ ...items[0], value: res.mutated }];
  }

  function cancelCorrection(chatId, uid, at) {
    const entry = pending.get(chatId);
    if (entry?.uid === uid && entry.deadline >= at) {
      entry.cancel?.();
      pending.delete(chatId);
      stats.cancelled++;
    }
  }

  api.on("onebot", (event) => {
    if (event?.post_type !== "message") return;
    const uid = qqId(event.user_id);
    const bot = qqId(api.config().botQQ);
    if (!uid || uid === bot || String(event.message_id) === "0") return;
    if (bot && qqId(event.self_id) && qqId(event.self_id) !== bot) return;
    if (event.message_type === "private") cancelCorrection(`private:${uid}`, uid, clock());
    else if (event.message_type === "group" && qqId(event.group_id)) cancelCorrection(`group:${event.group_id}`, uid, clock());
  });

  api.on("message", (msg) => {
    const chatId = msg?.chatId;
    const uid = qqId(msg?.userId);
    if (!uid || String(msg?.messageId) === "0" || uid === qqId(api.config().botQQ)) return false;
    const at = clock();
    cancelCorrection(chatId, uid, at);
    if (chatId === `private:${uid}`) {
      const body = normalizedText(msg.wakeText || msg.text);
      if (body) remember(recentPrivate, chatId, { body, at });
    }
    return false;
  });

  api.on("activity", (event) => {
    const chatId = event?.chatId;
    const entry = pending.get(chatId);
    if (event?.kind !== "out" || !entry || entry.deadline) return;
    const at = clock();
    if (at - entry.at > CONFIRM_WINDOW_MS) return pending.delete(chatId);
    if (!event.confirmed || String(event.spoken || "").trim() !== entry.mutated) return;
    entry.deadline = at + REPLY_WINDOW_MS;
    remember(cooldownByChat, chatId, at);
    stats.triggered++;
    entry.cancel = api.later(REPLY_WINDOW_MS + 50, async () => {
      if (pending.get(chatId) !== entry) return;
      pending.delete(chatId);
      const config = api.config();
      if (config.dryRun || config.ext?.["kirino-chat"]?.typoHumanizerEnabled === false) return;
      try {
        await api.sendText(chatId, entry.fix);
        stats.corrected++;
      } catch { stats.sendFailed++; }
    });
  });
  api.onDispose?.(() => {
    for (const entry of pending.values()) entry.cancel?.();
    pending.clear();
  });
  api.on("reply/items", filterItems);

  api.route("/typo/status", () => ({
    ok: true,
    prob: TYPO_PROB,
    cooldownMin: CHAT_COOLDOWN_MS / 60_000,
    correctionWindowMs: REPLY_WINDOW_MS,
    canonReady: Boolean(CANON),
    pairsCount: TYPO_PAIRS.length,
    ...stats,
  }));

  api.route("/typo/test", () => ({
    ok: true,
    sample1: tryInjectTypo("切 才不是懒得理你啦"),
    sample2: tryInjectTypo("明天周末去买手办和周边"),
    skippedNumber: tryInjectTypo("明天早上 8:30 提醒我起床"),
  }));
}
