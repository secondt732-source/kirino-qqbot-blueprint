import { isHarassment } from "./cold-war.mjs";
import { isLandmine, apologizesForComment, boundaryEmotionEnabled, lastingBoundary } from "./emotion.mjs";
import { IMPRESSION_REPEAT_WINDOW, impressionSignal, advanceImpressionHistory, impressionTuningEnabled } from "./impression.mjs";
import { memberScope, normalizedText, promptSpeaker } from "./memory-scope.mjs";
import { timeWindows } from "./time-windows.mjs";

const REPLY_LOOKBACK_MS = 5 * 60_000;
const EVENT_LIMIT = 4000;
const priority = { harassment: 5, coldApology: 4, boundary: 3, landmine: 2, impression: 1, ordinary: 0 };

export function registerInteractionEvents(api, { coldWar, now = Date.now } = {}) {
  const byId = new Map();
  const byObject = new WeakMap();
  const privateMessages = new Map();
  const history = new Map();
  const totals = {};
  const key = (chatId, uid, mid) => mid && mid !== "0" ? `${chatId}:${uid}:${mid}` : "";

  function forMessage(msg) {
    if (!msg || typeof msg !== "object") return null;
    const { chatId, userId, kind } = msg;
    const cfg = api.config();
    const scope = memberScope(chatId, userId, cfg.ownerQQ);
    if (!scope) return null;
    const id = key(chatId, userId, String(msg.messageId || ""));
    const old = (id && byId.get(id)) || byObject.get(msg);
    const at = now();
    const tuned = impressionTuningEnabled(cfg);
    if (old && at - old.at < (tuned && old.question ? IMPRESSION_REPEAT_WINDOW : REPLY_LOOKBACK_MS)) return old;
    const text = String(msg.wakeText ?? msg.text ?? "").replace(/^(?:@\S+\s+)+/, "").trim();
    const boundaryTuned = boundaryEmotionEnabled(cfg);
    const boundaryRepair = boundaryTuned && apologizesForComment(text);
    const signal = boundaryRepair ? "apology" : impressionSignal(text, history.get(scope) || [], at, false, timeWindows(cfg), tuned);
    const boundary = lastingBoundary(text, boundaryTuned);
    let type = "ordinary";
    if (isHarassment(text)) type = "harassment";
    else if (kind === "group" && coldWar?.()?.canForgive?.(msg, text)) type = "coldApology";
    else if (boundary) type = "boundary";
    else if (isLandmine(text, boundaryTuned) && !boundaryRepair) type = "landmine";
    else if (signal && signal !== "normal") type = "impression";
    const event = { scope, at, text, type, signal, boundary, tuned };
    byObject.set(msg, event);
    if (id) {
      byId.set(id, event);
      if (byId.size > EVENT_LIMIT) byId.delete(byId.keys().next().value);
    }
    return event;
  }

  api.on("message", (msg) => {
    const event = forMessage(msg);
    if (!event || event.arrived) return Boolean(event?.arrived);
    event.arrived = true;
    if ((msg.kind === "private" || msg.mentioned) && !msg.atOthers) noteImpressionInput(event);
    if (msg.kind === "private") {
      const previous = privateMessages.get(event.scope) || [];
      privateMessages.delete(event.scope);
      privateMessages.set(event.scope, [...previous.filter((row) => event.at - row.at < REPLY_LOOKBACK_MS), event].slice(-20));
      if (privateMessages.size > EVENT_LIMIT) privateMessages.delete(privateMessages.keys().next().value);
    }
    return false;
  });

  function take(event, ...types) {
    if (!event || event.handled || !types.includes(event.type)) return false;
    event.handled = true;
    totals[event.type] = (totals[event.type] || 0) + 1;
    return true;
  }

  function noteImpressionInput(event) {
    if (!event || event.noted || !["ordinary", "impression"].includes(event.type)) return;
    event.noted = true;
    const previous = history.get(event.scope) || [];
    const rows = advanceImpressionHistory(event.text, event.at, previous, event.signal, event.tuned);
    event.question = rows.at(-1) !== previous.at(-1) && rows.at(-1)?.question;
    history.delete(event.scope);
    history.set(event.scope, rows);
    if (history.size > EVENT_LIMIT) history.delete(history.keys().next().value);
  }

  function forTurn(info, text) {
    const chatId = info?.chat?.chatId;
    const uid = promptSpeaker(info);
    const scope = memberScope(chatId, uid, api.config().ownerQQ);
    if (!scope || info?.source === "speakup") return null;
    const at = now();
    const combined = normalizedText(text);
    const candidates = info.chat.kind === "group"
      ? (info.groupTurn?.triggers || []).filter((row) => String(row.uid) === uid)
        .map((row) => byId.get(key(chatId, uid, String(row.mid || ""))))
      : (privateMessages.get(scope) || []).filter((row) => {
        const body = normalizedText(row.text);
        return body && combined.includes(body) && row.at >= (info.groupTurn?.receivedAt ?? at - REPLY_LOOKBACK_MS) - 1000;
      });
    return candidates.filter((row) => row && at - row.at < REPLY_LOOKBACK_MS)
      .sort((a, b) => priority[b.type] - priority[a.type] || b.at - a.at)[0] || null;
  }

  api.route("/interaction-events/status", () => ({ ok: true, handled: { ...totals } }));
  return { forMessage, forTurn, take, noteImpressionInput,
    harassmentCount: () => totals.harassment || 0,
  };
}

export function registerInteractionObserver(api, { interactions, relationship, canObserve }) {
  function observe(msg) {
    const event = interactions.forMessage(msg);
    if (event && canObserve(event.scope) && interactions.take(event, "landmine", "boundary")) {
      relationship.recordInteraction(msg, event);
    }
  }
  api.on("message", (msg) => {
    if (msg?.kind === "private") observe(msg);
    return false;
  });
  api.on("group/decide", (decision, info) => {
    if (decision?.reply && info?.msg && !info.msg.atOthers) observe(info.msg);
    return decision;
  });
}
