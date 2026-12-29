import { closesConversation, wantsSpace } from "./turn-intent.mjs";
import { memberScope } from "./memory-scope.mjs";
import { profileLearningEnabled, strictProfileText } from "./profile-facts.mjs";
import { beijingHour, inTimeWindow, timeWindows } from "./time-windows.mjs";

// The optional perception plugin owns the reviewed catalog. No web lookup or private transcript.
const worldFacts = cfg => cfg.ext?.["kirino-perception"]?.worldFactsEnabled === true;
export const guardedOwner = cfg => cfg.ext?.["kirino-chat"]?.lifeContinuityV2Enabled === true && profileLearningEnabled(cfg);
const CLOSE = /晚安|睡了|别(?:再)?(?:问|发|聊|打扰)|不用(?:再)?问|先不聊|不想聊|不说了|到这吧|算了|回头再说|我先忙|不要打扰|别烦|住院|去世|难受|撑不住/u;
// A background summary does not establish specific scenes, reveals or lines.
const SCENE_CLAIM = /那(?:一)?段|那一幕|那(?:个|场)桥段|那(?:个|场)场景|被拆穿|拆穿身份|揭穿|早就看出来|真相大白|最后(?:一幕|结局)|告白时|原话|台词|说过.{0,8}[「“"]/u;
const FABRICATION = /(?:我|刚才|昨晚|今天|刚刚).{0,6}(?:看过|玩过|看了|玩了|刚看|刚玩|通关|刷完|看完|去过|回来)|还记得我们|咱俩上次|怎么不回|你人呢|NO_REPLY|[<【]|\[CQ:|\|\|\|/iu;

function interest(text, cfg, discussionCard) {
  if (!worldFacts(cfg) || !strictProfileText(text, 64)) return;
  const hit = /^(?:(?:回头|晚点|下次|等会儿?)(?:咱们|我们)?(?:再|继续|接着)?聊聊?|我(?:很|超|真|好|最)?(?:喜欢|爱看|想聊聊?))\s*《?([^《》\n]{1,32}?)》?[。！!~～呀吧呢]*$/u.exec(text);
  const card = hit && discussionCard(hit[1]);
  if (!card?.focus || !card.official || !["anime", "vn", "game"].includes(card.kind)) return;
  return card;
}

// A veto only on existing owner-private speakup turns. Never schedules or sends a message.
export function registerOwnerSpeakup(api, lifeMem, clock, sceneAvailable) {
  let latest, offer, pausedChat;
  const paused = (chatId, turn) => Boolean(pausedChat && pausedChat === chatId && turn?.source === "speakup");
  const discussionCard = term => {
    try { return api.use?.("kirino-perception")?.discussionCard?.(term) || null; }
    catch { return null; }
  };
  const allowed = (chat, at, cfg) => {
    const hour = beijingHour(at), windows = timeWindows(cfg);
    return guardedOwner(cfg) && !cfg.dryRun && cfg.enabled !== false && cfg.memory?.enabled !== false &&
      cfg.speakup?.enabled !== false && cfg.speakUp?.enabled !== false &&
      chat?.kind === "private" && api.isOwner(chat.userId) && memberScope(chat.chatId, chat.userId, cfg.ownerQQ) === "private:owner" &&
      !inTimeWindow(hour, windows.quiet) && !inTimeWindow(hour, windows.deepSleep) && sceneAvailable(chat, at);
  };

  api.on("activity", ev => {
    const cfg = api.config();
    if (ev?.kind !== "in" || memberScope(ev.chatId, ev.userId, cfg.ownerQQ) !== "private:owner") return;
    offer = undefined;
    latest = undefined;
    const text = String(ev.text || "").trim();
    // Respect a request for space even with profile learning switched off.
    if (text && !/^[/／【\[]/u.test(text)) {
      pausedChat = closesConversation(text) || CLOSE.test(text) || wantsSpace(text) ? ev.chatId : undefined;
    }
    if (!guardedOwner(cfg) || cfg.dryRun || cfg.enabled === false || cfg.memory?.enabled === false) return;
    const closed = !text || CLOSE.test(text) || /^[/／【\[]/u.test(text);
    latest = { id: ev.chatId, at: clock(), closed, card: closed ? undefined : interest(text, cfg, discussionCard) };
  });

  function check(value, info, sending) {
    const turn = info?.groupTurn, cfg = api.config();
    if (paused(info?.chatId, turn)) return null;
    if (turn?.source !== "speakup" || !info?.chatId?.startsWith("private:") ||
        (!guardedOwner(cfg) && !offer)) return value;
    const at = clock();
    if (!offer || offer.turn !== turn || info.chatId !== offer.chat.chatId) return null;
    const text = sending ? (Array.isArray(value) && value.every(s => s?.type === "text") ?
      value.map(s => s.data?.text).join("") : "") : value;
    const ok = at >= offer.at && at - offer.at < 180_000 && allowed(offer.chat, at, cfg) &&
      typeof text === "string" && text.length <= 160 && !FABRICATION.test(text) && offer.matches(text, cfg);
    if (!ok || sending) offer = undefined;
    return ok ? value : null;
  }
  api.on("reply", (text, info) => check(text, info, false));
  // The live host can randomly convert plain text to voice or add a sticker
  // before this hook. Restore exactly one validated text item before TTS.
  api.on("reply/items", (items, info) => {
    if (paused(info?.chatId, info?.groupTurn)) return null;
    if (info?.groupTurn?.source !== "speakup" || !info?.chatId?.startsWith("private:") ||
        (!guardedOwner(api.config()) && !offer)) return items;
    if (!Array.isArray(items)) return null;
    const text = items.filter(i => i?.kind === "text" || i?.kind === "voice").map(i => String(i.value || "")).join(" ");
    if (!check(text, info, false)) return null;
    return [{ kind: "text", value: text }];
  });
  api.on("send", (segments, info) => check(segments, info, true));

  return (content, info) => {
    const { chat, groupTurn: turn } = info, cfg = api.config();
    if (paused(chat.chatId, turn) || (pausedChat === chat.chatId && info.source === "speakup")) return null;
    if (!guardedOwner(cfg) || chat.kind !== "private" ||
        (info.source !== "speakup" && turn?.source !== "speakup")) return undefined;
    const at = clock();
    if (turn?.source !== "speakup" || info.senderId || !allowed(chat, at, cfg) ||
        (offer && at - offer.at < 180_000) || (latest && (latest.id !== chat.chatId ||
          latest.closed || at - latest.at < 30 * 60_000))) return null;
    const card = latest?.card && at - latest.at < 6 * 3600_000 && worldFacts(cfg) ? discussionCard(latest.card.title) : null;
    let hint;
    if (card) {
      const names = [card.title, ...card.aliases].filter(s => s.length >= 2);
      offer = { turn, chat, at, matches: (text, c) => worldFacts(c) && !!discussionCard(card.title) && names.some(name => text.includes(name)) && !SCENE_CLAIM.test(text) };
      hint = "【接上兴趣】《" + card.title + "》：" + card.focus +
        " 点出作品名，只评论上述已证实的设定或关系，用具体理由，不描述任何某一段、某一幕、身份揭晓、结局或台词；不编亲历和对方观点，不必反问。";
    } else {
      const topic = lifeMem?.takeConcernFollowup?.(chat, at, turn);
      if (!topic) return null;
      offer = { turn, chat, at, matches: text => lifeMem.matchesFollowup(topic, text) };
      hint = "【续话题】围绕「" + topic + "」用自己的话问一句，不催，不替对方下结论。";
    }
    // One opportunity per incoming turn, even if generation or delivery later fails.
    latest = { id: chat.chatId, at, closed: true };
    return [{ type: "text", text: hint }, ...content];
  };
}
