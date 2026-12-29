import { qqId } from "./memory-scope.mjs";
import { voiceReplySettings } from "./runtime.mjs";

export { voiceReplySettings };

export const VOICE_REPLY_HINT = "第一行务必用 <voice>[情绪] 15字内自然日语情绪短句</voice>（如「もう！」「うるさいな！」「べ、別に！」「バカじゃないの！」「へぇ、やるじゃん！」），第二行配同情绪中文短句。别念数字、链接和专名。";
const MAX_SPOKEN_CHARS = 24;
const EMOTION_TAG = /^\[(default|angry|nag|shy|excited|smug|cry)\][ \t]*/i;
const UNKNOWN_TAG = /^\[[^\]]+\]/;
const SEPARATORS = /[\s。！？!?…，、,.]+/u;
const FORBIDDEN_VOICE_CONTENT = /https?:\/\/|[0-9０-９]|[a-zA-Z]|@|《|》|<|>|\[|\]|2️⃣|[一二三四五六七八九十百千万]次|攻略|教程|代码|报错|链接|网址|梅露露|桐乃|高坂|京介|黑猫|绫濑|沙织|真奈美|東京|新宿|シンジュク|みさき|阿白|阿明|小明|爸爸|巴巴|霸霸|爸比|粑粑|义父|干爹|爹地|主人|老公|达令|パパ|ぱぱ|ママ|ご主人|ダーリン|マスター/i;
const NON_OWNER_BROTHER = /(?:老哥|哥哥|兄贵|欧尼酱|お兄ちゃん|おにいちゃん|お兄さん|おにいさま|(?:^|[\s，、。！？!?])哥(?=$|[\s，、。！？!?]))/u;
const VALID_SPOKEN_CHAR = /[\u3040-\u30ff\u4e00-\u9fff]/u;

function stripEmotion(text) {
  return String(text ?? "").trim().replace(EMOTION_TAG, "").trim();
}

export function eligibleVoiceText(text, ownerPrivate = false, { requireKana = false } = {}) {
  const raw = String(text ?? "").trim();
  if (!raw) return "";
  const body = stripEmotion(raw);
  if (!body || UNKNOWN_TAG.test(body)) return "";
  const normalized = body.normalize("NFKC");
  if (FORBIDDEN_VOICE_CONTENT.test(normalized)) return "";
  if (!ownerPrivate && NON_OWNER_BROTHER.test(normalized)) return "";
  const clauses = normalized.split(SEPARATORS).filter(Boolean);
  if (!clauses.length) return "";
  const spoken = clauses.join("");
  if (!VALID_SPOKEN_CHAR.test(spoken)) return "";
  // Han-only text is ambiguous; prefer the text fallback to reading Chinese as Japanese.
  if (requireKana && !/[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(spoken)) return "";
  const chars = [...spoken].length;
  if (chars < 1 || chars > MAX_SPOKEN_CHARS) return "";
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
    const cfg = api.config();
    const owner = qqId(cfg.ownerQQ);
    const v2 = cfg.ext?.["kirino-chat"]?.humanTurnV2Enabled === true;
    const ownerPrivate = Boolean(owner && chatId === `private:${owner}`);
    const allowed = voices.length === 1 && !blocksVoice?.(chatId, info?.groupTurn) && !["guide", "serious"].includes(info?.outboundMode);
    const body = allowed ? eligibleVoiceText(voices[0].value, ownerPrivate, { requireKana: v2 }) : "";
    if (!body) {
      stats.textFallbacks++;
      return voiceAsText(items, voices, chatId, sanitizeAddress);
    }
    // local/tts.mjs accepts six explicit moods. Legacy [cry] is not a TTS command.
    const mood = v2 && String(voices[0].value).trim().match(EMOTION_TAG)?.[1]?.toLowerCase();
    const value = mood && mood !== "cry" ? `[${mood}] ${body}` : body;
    stats.allowed++;
    return items.map((item) => item === voices[0] ? { ...item, value } : item);
  });
  api.route("/voice-replies/status", () => ({
    ok: true, maxSpokenChars: MAX_SPOKEN_CHARS, ...stats,
    private: experience?.read().voiceReplies.private ?? voiceReplySettings(api.config(), "private"),
    group: experience?.read().voiceReplies.group ?? voiceReplySettings(api.config(), "group"),
  }));
}
