import { qqId } from "./memory-scope.mjs";
import { voiceReplySettings } from "./experience-settings.mjs";

export { voiceReplySettings };

export const VOICE_REPLY_HINT = "只念不超过15字的情绪短句，如「もう！」「うるさいな！」「べ、別に！」「バカじゃないの！」「しょうがないな」。别念数字、链接和专名，拿不准就用文字。";
const MAX_SPOKEN_CHARS = 15;
const EMOTION_TAG = /^\[(?:default|angry|nag|shy|excited|smug|cry)\][ \t]*/i;
const SEPARATORS = /[\s。！？!?…，、,.]+/u;

// Whole clauses keep unrecognized names and instructions out of TTS without guessing at names.
const EXPRESSIONS = new Set([
  "もう", "もー", "もうっ", "ったく", "まったく", "うるさい", "うるさいな", "うるさーい", "うっさい",
  "バカ", "ばか", "ばーか", "バカバカ", "バカバカっ", "バカじゃないの", "あんたバカ", "あんたね",
  "やめて", "やめてってば", "やめてよ", "ふざけないで", "だめ", "ダメ", "やだ", "いやだ", "むかつく",
  "はぁ", "はあ", "えっ", "ええっ", "へえ", "ふん", "ふふん", "べ", "別に", "べつに",
  "ちょっと", "ちょっと待って", "待ってよ", "ほんとに", "本当に", "マジで", "信じられない",
  "きもい", "キモい", "キモッ", "最悪", "しょうがないな", "仕方ないな", "やっぱ", "やっぱり",
  "本気なの", "冗談でしょ", "うそでしょ", "何それ", "なによ", "何言ってんの", "知らない", "知らないってば",
  "知ってるよ", "わかったよ", "分かったよ", "はいはい", "じゃあね", "またね",
  "大丈夫", "大丈夫だよ", "気にしないで", "そのままでいいよ", "ありのまま話して",
  "やった", "やったね", "すごい", "すごいじゃん", "いいじゃん", "最高", "かわいい", "可愛い", "超かわいい",
  "おつかれ", "お疲れ", "お疲れさま", "おはよう", "おっはよ", "おやすみ", "早く寝なよ", "眠い", "疲れた",
  "ありがとう", "ありがと", "ありがとうね", "本当にありがとう", "どういたしまして", "ごめん",
  "がんばって", "頑張って", "当然でしょ", "でしょ", "へへ", "ずるい", "ひどい", "ひどいよ", "許さない",
  "よかった", "良かった", "うれしい", "嬉しい", "恥ずかしい", "照れるじゃん", "見ないで", "見ないでよ",
  "真是的", "笨蛋", "笨蛋啊", "大笨蛋", "哼", "欸", "诶", "啊", "哈", "嗯", "唔", "呜", "啧", "切", "糟了", "少来", "别闹",
  "吵死了", "烦死了", "气死了", "讨厌", "够了", "别吵", "停下", "不会吧", "真的假的", "好耶", "太好了", "好厉害", "好可爱",
  "加油", "没事", "别担心", "不用谢", "谢谢", "谢了", "谢谢你", "抱歉", "辛苦了", "早安", "晚安", "快睡", "快去睡觉",
]);
const OWNER_VOCATIVES = new Set(["哥", "哥哥", "老哥", "お兄ちゃん", "おにいちゃん", "お兄さん"]);

function stripEmotion(text) {
  return String(text ?? "").trim().replace(EMOTION_TAG, "").trim();
}

export function eligibleVoiceText(text, ownerPrivate = false) {
  const body = stripEmotion(text);
  const clauses = body.normalize("NFKC").split(SEPARATORS).filter(Boolean);
  if (!clauses.some((clause) => EXPRESSIONS.has(clause))) return "";
  if ([...clauses.join("")].length > MAX_SPOKEN_CHARS) return "";
  if (!clauses.every((clause) => EXPRESSIONS.has(clause) || (ownerPrivate && OWNER_VOCATIVES.has(clause)))) return "";
  return body;
}

export function voiceAsText(items, voices, chatId, sanitizeAddress) {
  const text = items.filter((item) => item.kind === "text" && String(item.value ?? "").trim());
  if (text.length) {
    const replyTo = voices.find((item) => item.replyTo)?.replyTo;
    if (replyTo && !text.some((item) => item.replyTo)) text[0] = { ...text[0], replyTo };
    return text;
  }
  const restored = voices.map((item) => {
    const value = stripEmotion(item.value);
    return { ...item, kind: "text", value: sanitizeAddress?.(value, chatId) ?? value };
  }).filter((item) => item.value);
  return restored.length ? restored : [{ kind: "text", value: "这句我先不说了" }];
}

export function registerVoiceReplies(api, { blocksVoice, sanitizeAddress, experience } = {}) {
  const stats = { allowed: 0, textFallbacks: 0 };
  // The host reaches this hook after both explicit-request and automatic text-to-voice conversion.
  api.on("reply/items", (items, info) => {
    if (!Array.isArray(items)) return items;
    const voices = items.filter((item) => item.kind === "voice");
    if (!voices.length) return items;
    const chatId = info?.chatId;
    const owner = qqId(api.config().ownerQQ);
    const ownerPrivate = Boolean(owner && chatId === `private:${owner}`);
    const value = voices.length === 1 && !blocksVoice?.(chatId) ? eligibleVoiceText(voices[0].value, ownerPrivate) : "";
    if (!value) {
      stats.textFallbacks++;
      return voiceAsText(items, voices, chatId, sanitizeAddress);
    }
    stats.allowed++;
    return items.map((item) => item === voices[0] ? { ...item, value } : item);
  });
  api.route("/voice-replies/status", () => ({
    ok: true, maxSpokenChars: MAX_SPOKEN_CHARS, ...stats,
    private: experience?.read().voiceReplies.private ?? voiceReplySettings(api.config(), "private"),
    group: experience?.read().voiceReplies.group ?? voiceReplySettings(api.config(), "group"),
  }));
}
