import { qqId } from "./memory-scope.mjs";
import { classifyOutboundMode } from "./outbound-mode.mjs";

const CONSULTATION = /人生咨询|想听听你的建议|帮我出个主意|不知道该怎么办|(?:我|该)怎么选|(?:辞职|转行|升学|休学|退学|分手|搬家|找工作).{0,12}(?:要不要|怎么办|怎么选)|(?:要不要|该不该|纠结).{0,12}(?:辞职|转行|升学|休学|退学|分手|搬家|找工作)/u;
const CONFLICT = /(?:吵架|冷战|闹矛盾|闹翻|闹掰|被误会|被孤立|被排挤|被欺负|心里很难受|好委屈|我很生气|我真的生气了|你这样说我很难受|怎么和好|怎么开口道歉|怎么跟.{0,8}沟通)/u;
const SWITCH_TOPIC = /^(?:换个话题|说点别的|不说(?:这个|这件事)了|对了[，,、：:]|话说[，,、：:])/u;
const FOLLOWUP = /^(?:嗯+|然后呢|接着呢|后来呢|还有呢|继续(?:说)?|再说(?:具体|详细)点|那(?:个呢|怎么办|我呢|要怎么做|我该怎么(?:做|选|说|办|回)|下一步呢)|怎么办|为什么(?:呢|呀)?|怎么(?:办|做|说|回)(?:呢|呀)?|能(?:再)?举个例子(?:吗)?|这样(?:做)?(?:可以吗|行吗|行不行)|这样呢|那如果.{1,12}呢)$/u;
const MAX_SESSIONS = 256;

function isShortFollowup(text) {
  return text.length > 0 && text.length <= 40 && !SWITCH_TOPIC.test(text) &&
    text.split(/\s*\n\s*/u).every((part) => FOLLOWUP.test(part.replace(/[\s\p{P}]+$/u, "")));
}

export function registerPrivateReasoning(api, now = Date.now) {
  const active = new Map();
  const decided = new WeakMap();
  api.on("model", (selection, chat, turn) => {
    const config = api.config().ext?.["kirino-chat"];
    if (config?.privateReasoningEnabled !== true) {
      active.clear();
      return;
    }
    const uid = qqId(turn?.senderId);
    if (!selection || chat?.kind !== "private" || !uid || uid !== qqId(chat.userId) ||
        chat.chatId !== `private:${uid}` || !turn.sessionId || typeof turn.text !== "string") return;
    const key = chat.chatId;
    if (turn.explicitEffort) {
      active.delete(key);
      decided.delete(turn);
      return;
    }
    if (decided.has(turn)) return { ...selection, reasoningEffort: decided.get(turn) };
    const at = now();
    const minutes = Number.isFinite(config.privateReasoningFollowupMinutes)
      ? Math.min(30, Math.max(1, config.privateReasoningFollowupMinutes)) : 10;
    const turns = Number.isInteger(config.privateReasoningFollowupTurns)
      ? Math.min(5, Math.max(0, config.privateReasoningFollowupTurns)) : 3;
    const text = turn.text.normalize("NFKC").trim();
    const previous = active.get(key);
    active.delete(key);
    let effort = "medium";
    if (classifyOutboundMode(text) !== "daily" || CONSULTATION.test(text) || CONFLICT.test(text)) {
      effort = "high";
      if (turns) active.set(key, { sessionId: turn.sessionId, until: at + minutes * 60_000, left: turns });
      if (active.size > MAX_SESSIONS) active.delete(active.keys().next().value);
    } else if (previous?.sessionId === turn.sessionId && at < previous.until && isShortFollowup(text)) {
      effort = "high";
      if (previous.left > 1) active.set(key, { ...previous, left: previous.left - 1 });
    }
    decided.set(turn, effort);
    return { ...selection, reasoningEffort: effort };
  });
}
