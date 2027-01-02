import { createHash } from "node:crypto";
import { boundedText, groupDeliveryTarget, groupPromptTarget, ownFragments } from "./turn-context.mjs";
import { activeFact, DAY, groupScope, memberScope, memoryMetadata, normalizedText, promptSpeaker, scopeType } from "./memory-scope.mjs";
import { beijingDay, promiseDue, PRIORITY_COUNT, PRIORITY_VALUE_LIMIT, safeDisplayName, safeMemoryText } from "./profile-learner.mjs";
import { activeProfileFact, factText, profileLearningEnabled, strictProfileAlias, strictProfileText } from "./profile-facts.mjs";

export const PACK_LIMIT = 320;
const VECTOR_LIMIT = 12;
const LEXICAL_SLOTS = 8;
const COOLDOWN = 2 * 3600_000;
const TURN_TTL = 180_000;
const MAX_PENDING_TURNS = 256;
const HEAD = "【记忆资料，仅供参考】";
const RECALL_STYLE = "记结论，用自己的话，可说记不准；别复述原话、日期或主动汇报。";
const KIND_LABEL = { taboo: "避让，勿提及或调侃", promise: "今天的约定", thread: "未完话题", preference: "喜好", role: "分工", milestone: "过往事件", fact: "有关事实", joke: "本群梗" };

function chars(value) { return [...value].length; }

function grams(value) {
  const text = [...normalizedText(value)];
  return new Set(text.length <= 2 ? [text.join("")] : text.slice(1).map((c, i) => text[i] + c));
}

export function lexicalSimilarity(query, text) {
  const q = normalizedText(query);
  const s = normalizedText(text);
  if (!q || !s) return 0;
  if ((q.length >= 2 && s.includes(q)) || (s.length >= 2 && q.includes(s))) return 0.9;
  const a = grams(q);
  const b = grams(s);
  const common = [...a].filter((token) => b.has(token)).length;
  return 2 * common / (a.size + b.size);
}

// Choose only from already scoped, eligible facts. Keep room for newer
// paraphrases, and use stable ties so repeated prompts reuse cached vectors.
function shortlist(items) {
  if (items.length <= VECTOR_LIMIT) return items;
  const newest = (a, b) => b.at - a.at;
  const matches = items.filter((item) => item.lexical > 0)
    .sort((a, b) => b.lexical - a.lexical || newest(a, b));
  const selected = new Map();
  for (const item of matches) {
    selected.set(item.text, item);
    if (selected.size === LEXICAL_SLOTS) break;
  }
  for (const item of [...items].sort(newest)) {
    selected.set(item.text, item);
    if (selected.size === VECTOR_LIMIT) break;
  }
  return [...selected.values()];
}

function cosine(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || !a.length || a.length !== b.length) return 0;
  let sum = 0, left = 0, right = 0;
  for (let i = 0; i < a.length; i++) {
    sum += a[i] * b[i];
    left += a[i] ** 2;
    right += b[i] ** 2;
  }
  return left && right ? sum / Math.sqrt(left * right) : 0;
}

function groupAllowed(group, config) {
  return !group || !Array.isArray(config.allow?.groups) || config.allow.groups.some(id => "group:" + id === group);
}

function itemKey(item) {
  const digest = createHash("sha256").update(normalizedText(item.text)).digest("hex");
  return item.scope + "|" + item.kind + "|" + digest;
}

// A recall score measures relevance, not whether the reply actually mentioned the
// fact. Remove only routine prefixes, then require the remaining phrase verbatim.
function mentionNeedle(item) {
  const full = normalizedText(item.text);
  const topic = item.kind === "promise"
    ? full.replace(/^(?:我答应|我保证|我们约好|约好了?|说定了)?(?:今天|明天|后天|[0-9]{8})?/u, "")
    : full.replace(/^(?:我|本人)(?:喜欢|最爱|偏爱|打算|正在|准备|计划)/u, "");
  return chars(topic) >= 2 ? topic : full;
}

// Group triggers survive cloning. For private replies without message IDs,
// require the original turn object (same contract as life-memory). A timestamp,
// the last speaker or an identical sentence cannot prove ownership.
const messageId = row => String(row?.mid || row?.messageId || "");

function turnKey(chatId, turn) {
  if (!turn || typeof turn !== "object") return null;
  const rows = turn.triggers;
  if (groupScope(chatId) && Array.isArray(rows) && rows.length &&
      rows.every((row) => row?.uid && messageId(row) && messageId(row) !== "0")) {
    return JSON.stringify([chatId, rows.map((row) => [String(row.uid), messageId(row)])]);
  }
  return turn;
}

function confirmedFor(event, turn) {
  if (event.chatId !== turn.chatId || !(Number(event.confirmed) > 0) ||
      event.groupTurn?.continuityMixed || event.groupTurn?.source === "speakup" || event.source === "speakup" ||
      typeof event.continuityConfirmedText !== "string" || !event.continuityConfirmedText.trim()) return false;
  if (!groupScope(turn.chatId)) {
    return event.groupTurn?.source === "private-reply" && (event.userId == null || String(event.userId) === turn.uid);
  }
  return (event.continuityTargetUid != null || event.answeredUids != null) && groupDeliveryTarget(event) === turn.uid;
}

function profileItems(profile, scope, time, v2) {
  if (!profile) return [];
  const add = (kind, field, list) => (list || []).flatMap((value) => {
    const metadata = v2 ? activeProfileFact(profile, field, value, time) :
      { text: factText(value), expiresAt: value?.expiresAt };
    if (!metadata) return [];
    const at = Number.isFinite(value?.at) ? value.at : Number(profile.updatedAt) || 0;
    return [{ scope, kind, at: metadata.lastSeenAt ?? at,
      due: value?.due, source: value?.source || "self-stated", ...metadata }];
  });
  return [
    ...add("taboo", "taboos", profile.taboos),
    ...add("promise", "promises", profile.promises),
    ...add("thread", "threads", profile.threads),
    ...add("preference", "likes", profile.likes),
    ...add("role", "role", profile.role ? [profile.role] : []),
    ...add("joke", "insideJokes", profile.insideJokes),
    ...add("milestone", "milestones", profile.milestones),
  ];
}

function discoverFacts(rows, scopes, ownerQQ, now, store, strict) {
  const shared = [];
  for (const row of rows) {
    const meta = memoryMetadata(row, ownerQQ);
    if (!scopes.has(meta.scope) || !activeFact(row, meta, now) || store.control(meta.scope).frozenAt ||
        Number(row.saidAt || row.at) <= (store.control(meta.scope).forgottenAt || 0) || store.blockedText(meta.scope, row.text)) continue;
    if (scopeType(meta.scope) === "global") continue;
    const characterBoundary = meta.kind === "taboo" && row.source === "kirino" && meta.origin === "kirino-boundary";
    if (["taboo", "promise"].includes(meta.kind) && meta.source !== "self-stated" && !characterBoundary) continue;
    if (scopeType(meta.scope) === "owner" && row.about && String(row.about) !== String(ownerQQ)) continue;
    const text = (strict ? strictProfileText : safeMemoryText)(row.text, ["taboo", "promise"].includes(meta.kind) ? PRIORITY_VALUE_LIMIT : 64);
    if (!text) continue;
    shared.push({ ...meta, id: row.id, at: meta.lastSeenAt, text });
  }
  return shared;
}

export function buildMemoryBlock(priority, optional) {
  const parts = [HEAD];
  let length = chars(HEAD);
  for (const line of [...priority, ...optional]) {
    if (!line || length + 1 + chars(line) > PACK_LIMIT) continue;
    parts.push(line);
    length += chars(line) + 1;
  }
  return parts.length > 1 ? parts.join("\n") : "";
}

export function registerMemoryPack(api, { store, relationship, bond, lore, slang, replyMode, now = Date.now, embed }) {
  const shownAt = new Map(store.hits());
  const embeddings = new Map();
  const pending = new Map();
  const sessionTiers = new WeakMap();
  let vectorBusy = false;
  let vectorEngine;
  let requestCount = 0;
  let requestFailure = "";
  // Bound fetch itself, not just the caller's wait. Keep provider details private.
  async function fetchVector(url, options) {
    requestCount++;
    const timeout = AbortSignal.timeout(1650);
    const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
    try {
      const response = await fetch(url, { ...options, signal });
      if (!response.ok) requestFailure = response.status === 429 ? "rateLimit" : "http";
      return response;
    } catch (error) {
      requestFailure = timeout.aborted ? "timeout" : "network";
      throw error;
    }
  }
  let cacheGeneration = 0;
  let priorityOverflow = 0;
  const metrics = {
    rounds: 0, vectorEligibleRounds: 0, vectorHitRounds: 0,
    lexicalFallbackRounds: 0, vectorTimeoutRounds: 0, vectorFailedRounds: 0, vectorBusyRounds: 0,
    vectorSkippedRounds: 0, vectorCooldownRounds: 0, vectorErrors: {}, injectedRounds: 0, injectedCharacters: 0,
  };

  async function vectorScores(query, items, humanTurn) {
    if (!items.length || !safeMemoryText(query, 120)) return { state: "skipped" };
    let vector = embed;
    if (!vector) {
      const config = api.config().memory?.vector;
      if (!config?.enabled || (config.model && config.model !== "BAAI/bge-m3")) return { state: "skipped" };
      try {
        vectorEngine ||= api.lib("features/memory-vector.js").createVectorIndex({ getConfig: api.config, log: api.log, fetchImpl: fetchVector });
        vector = (texts) => vectorEngine.embed(texts);
      } catch { return { state: "failed" }; }
    }
    const candidates = humanTurn ? shortlist(items) : items.slice(0, VECTOR_LIMIT);
    const texts = [...new Set([query, ...candidates.map((item) => item.text)])];
    const missing = texts.filter((text) => !embeddings.has(text));
    if (missing.length) {
      if (vectorBusy) return { state: "busy" };
      vectorBusy = true;
      const generation = cacheGeneration;
      const calls = requestCount;
      requestFailure = "";
      const request = Promise.resolve().then(() => vector(missing)).then((values) => {
        if (generation !== cacheGeneration) return "skipped";
        if (!Array.isArray(values) || values.length !== missing.length) {
          if (!embed && requestCount === calls) return "cooldown";
          return requestFailure === "timeout" ? "timeout" : "failed";
        }
        missing.forEach((key, i) => {
          const value = values?.[i];
          if (Array.isArray(value) && value.length && value.every(Number.isFinite)) embeddings.set(key, value);
        });
        while (embeddings.size > 500) embeddings.delete(embeddings.keys().next().value);
        return "ready";
      }).catch(() => "failed").finally(() => { vectorBusy = false; });
      let timeout;
      let state;
      try { state = await Promise.race([request, new Promise((resolve) => { timeout = setTimeout(() => resolve("timeout"), 1800); })]); }
      finally { clearTimeout(timeout); }
      if (state !== "ready") return { state };
    }
    const queryVector = embeddings.get(query);
    const incompatible = texts.filter((text) => embeddings.get(text)?.length !== queryVector?.length);
    if (!queryVector || incompatible.length) {
      for (const text of incompatible) embeddings.delete(text);
      return { state: "failed" };
    }
    return { state: "ready", scores: new Map(candidates.map((item) => [item.text, cosine(embeddings.get(query), embeddings.get(item.text))])) };
  }

  function getTier(info) { return sessionTiers.get(info)?.tier || "L0"; }

  function prune(at) {
    for (const [key, turn] of pending) {
      if (at < turn.at || at - turn.at >= TURN_TTL || (store.control(turn.scope).revision || 0) !== turn.revision) {
        pending.delete(key);
      }
    }
  }

  function dropCooldown(scope) {
    const publicPart = "|public|" + scope + "|";
    for (const [key, turn] of pending) {
      if (turn.scope === scope || (turn.chatId === scope && !turn.ready)) pending.delete(key);
      else if (turn.chatId === scope) turn.entries = turn.entries.filter(entry => !entry.key.includes(publicPart));
    }
    for (const key of shownAt.keys()) if (key.startsWith(scope + "|") || key.includes(publicPart)) shownAt.delete(key);
    store.forgetHits(scope);
    cacheGeneration++;
    embeddings.clear();
  }

  api.onDispose?.(() => {
    pending.clear();
    try { store.flushHits?.(); }
    catch (error) { api.log?.warn?.("[memory-pack] 刷新记忆冷却记录失败：" + (error.code || error.name)); }
  });

  api.on("onebot", (event) => {
    if (event?.post_type !== "notice" || event.notice_type !== "group_recall" || !event.message_id) return;
    const chatId = "group:" + event.group_id;
    for (const [key, turn] of pending) {
      if (turn.chatId === chatId && turn.mids.includes(String(event.message_id))) pending.delete(key);
    }
  });

  api.on("activity", (event) => {
    if (event?.kind !== "out") return;
    const at = now();
    prune(at);
    const key = turnKey(event.chatId, event.groupTurn);
    const turn = pending.get(key);
    if (!turn || !confirmedFor(event, turn)) return;
    pending.delete(key);
    const cfg = api.config();
    if (cfg.memory?.enabled === false || cfg.dryRun || !groupAllowed(groupScope(turn.chatId), cfg) ||
        profileLearningEnabled(cfg) !== turn.v2 ||
        memberScope(turn.chatId, turn.uid, cfg.ownerQQ) !== turn.scope) return;
    const body = normalizedText(event.continuityConfirmedText);
    const committed = [];
    for (const entry of turn.entries) {
      if (!entry.needle || !body.includes(entry.needle) || shownAt.get(entry.key) > at) continue;
      if ((entry.due && entry.due !== beijingDay(at)) || (Number.isFinite(entry.expiresAt) && entry.expiresAt <= at)) continue;
      // Today's reminder must not suppress an identical appointment tomorrow.
      const expires = entry.due ? promiseDue(entry.due) + DAY : at + COOLDOWN;
      shownAt.set(entry.key, expires);
      committed.push([entry.key, expires]);
    }
    if (committed.length) store.rememberHits(committed);
  });

  api.on("reply", (text, info) => {
    if (typeof text !== "string" || !text) return text;
    prune(now());
    const turn = pending.get(turnKey(info?.chatId, info?.groupTurn));
    if (!turn || turn.chatId !== info.chatId || !turn.topics.length) return text;
    const body = normalizedText(text);
    return turn.topics.some((topic) => body.includes(topic)) ? "换个话题聊吧" : text;
  });

  api.on("prompt", async (content, info) => {
    const chat = info?.chat;
    if (!Array.isArray(content) || !chat || chat.kind === "system" || !chat.chatId) return content;
    const time = now();
    const cfg = api.config();
    const chatId = String(chat.chatId);
    const group = groupScope(chatId);
    const triggers = Array.isArray(info.groupTurn?.triggers) ? info.groupTurn.triggers : [];
    const uid = group && triggers.length ? groupPromptTarget(info) : promptSpeaker(info);
    if (chat.kind === "private" && (!uid || chatId !== "private:" + uid ||
        (chat.userId != null && String(chat.userId) !== uid))) return content;
    if ((chat.kind === "group" && !group) || !groupAllowed(group, cfg)) return content;
    const ambiguous = group && triggers.length && !uid;
    const scope = memberScope(chatId, uid, cfg.ownerQQ);
    const revision = store.control(scope).revision || 0;
    const optedOut = group && store.control(scope).profileOptedOutAt;
    const v2 = profileLearningEnabled(cfg);
    const frozen = scope && store.control(scope).frozenAt;
    const profile = scope && !frozen && !optedOut ? store.entries(scope) : null;
    const mixed = group && uid && triggers.some(row => String(row?.uid) !== uid);
    const isolate = mixed || (group && Number.isFinite(info.groupTurn?.continuityPivotAt));
    const query = boundedText(isolate ? ownFragments(info.groupTurn, uid).map(row => row.text).join(" ")
      : info.queryText, 320);
    const filming = Boolean(replyMode?.(chat, info.senderId)?.filming);
    const prepared = ambiguous ? { tier: "L0" } :
      relationship.prepare(info, frozen ? "" : query, Boolean(scope && query && !frozen), { filming });
    sessionTiers.set(info, filming ? { ...prepared, tier: "L0" } : prepared);
    prune(time);
    const bound = turnKey(chatId, info.groupTurn);
    const key = bound ?? Symbol();
    const turn = { chatId, uid, scope, at: time, revision, v2, entries: [], topics: [],
      mids: triggers.map(messageId) };
    const reactive = info.source !== "speakup" && info.groupTurn?.source !== "speakup";
    const enabled = cfg.memory?.enabled !== false;
    const track = enabled && (scope || group);
    if (track) {
      pending.set(key, turn);
      if (pending.size > MAX_PENDING_TURNS) pending.delete(pending.keys().next().value);
    }
    const valid = () => {
      const current = api.config();
      if (profileLearningEnabled(current) === v2 && memberScope(chatId, uid, current.ownerQQ) === scope &&
          (store.control(scope).revision || 0) === revision && (!track || pending.get(key) === turn) &&
          enabled === (current.memory?.enabled !== false) && groupAllowed(group, current)) return true;
      if (pending.get(key) === turn) pending.delete(key);
      sessionTiers.delete(info);
      return false;
    };
    const persona = ambiguous ? [] : await relationship.characterHints(query, prepared, filming);
    if (!valid()) return content;
    const memory = api.use("memory");
    if (!memory?.scopedPack || !enabled) {
      if (track) pending.delete(key);
      return [...persona.map((text) => ({ type: "text", text })), ...content];
    }
    const scopes = new Set([group, frozen || optedOut ? "" : scope].filter(Boolean));
    const state = memory.scopedState();
    const rows = state.items || [];
    const fromDb = discoverFacts(rows, scopes, cfg.ownerQQ, time, store, Boolean(group && v2));
    const profileFacts = profileItems(profile, scope, time, v2 && Boolean(group))
      .filter((item) => !store.blockedText(item.scope, item.text) && safeMemoryText(item.text));
    const keyCache = new Map();
    const keyOf = (item) => {
      const raw = item.scope + "|" + item.kind + "|" + normalizedText(item.text);
      let key = keyCache.get(raw);
      if (!key) {
        key = itemKey(item);
        keyCache.set(raw, key);
      }
      return key;
    };
    const facts = [...new Map([...fromDb.filter((item) => safeMemoryText(item.text)), ...profileFacts]
      .map((item) => [keyOf(item), item])).values()];
    const mandatoryText = new Set(facts.filter((item) => item.kind === "taboo" || item.kind === "promise")
      .map((item) => normalizedText(item.text)));
    const ordinary = query ? facts.filter((item) => !["taboo", "promise"].includes(item.kind) && !mandatoryText.has(normalizedText(item.text))) : [];
    const humanTurn = cfg.ext?.["kirino-chat"]?.humanTurnV2Enabled === true;
    const pool = humanTurn ? ordinary.map((item) => ({ ...item, lexical: lexicalSimilarity(query, item.text) })) : ordinary;
    const { state: vectorState, scores: vectors } = await vectorScores(query, pool, humanTurn);
    metrics.rounds++;
    if (vectorState === "skipped") metrics.vectorSkippedRounds++;
    else metrics.vectorEligibleRounds++;
    if (vectorState === "busy") metrics.vectorBusyRounds++;
    if (vectorState === "cooldown") metrics.vectorCooldownRounds++;
    if (["failed", "timeout", "cooldown", "busy"].includes(vectorState)) {
      metrics.lexicalFallbackRounds++;
      if (vectorState === "failed") {
        metrics.vectorFailedRounds++;
        const code = requestFailure || "invalid";
        metrics.vectorErrors[code] = (metrics.vectorErrors[code] || 0) + 1;
      } else if (vectorState === "timeout") metrics.vectorTimeoutRounds++;
    }
    const readyAt = now();
    prune(readyAt);
    if (!valid()) return content;
    turn.ready = true;
    const priority = [];
    const reminders = [];
    const tabooTopics = [];
    const reserved = new Set();
    const day = beijingDay(readyAt);
    for (const other of pending.values()) {
      if (other.scope !== scope) continue;
      for (const entry of other.entries) if (entry.due === day) reserved.add(entry.key);
    }
    const hedged = (item) => v2 && Number.isFinite(item.confidence) && item.confidence < 0.5 ? "好像" + item.text : item.text;
    for (const kind of ["taboo", "promise"]) {
      const candidates = facts.filter((item) => item.kind === kind && item.scope === scope &&
        (kind === "taboo" || (reactive && item.due === day && !(shownAt.get(keyOf(item)) > readyAt) &&
          !reserved.has(keyOf(item)))));
      const preferred = new Set(profileFacts.filter((item) => item.kind === kind).map(keyOf));
      const picked = candidates.sort((a, b) => Number(preferred.has(keyOf(b))) - Number(preferred.has(keyOf(a))))
        .slice(0, PRIORITY_COUNT);
      priorityOverflow = Math.max(priorityOverflow, candidates.length - picked.length);
      for (const item of picked) {
        const label = kind === "promise" && hedged(item) !== item.text ? "可能的约定，先核实" : KIND_LABEL[kind];
        const line = label + "：" + hedged(item);
        priority.push(line);
        if (kind === "promise") reminders.push({ item, line });
        if (kind === "taboo") {
          const topic = normalizedText(item.text.replace(/^(?:别|不要|不许)(?:再)?(?:拿|提|聊|叫|喊|说)?/, "").replace(/^(?:我的|本人)/, "").replace(/(?:开玩笑|调侃|玩笑)$/, ""));
          if (topic.length >= 2) tabooTopics.push(topic);
        }
      }
    }
    for (const [key, deadline] of shownAt) if (deadline <= readyAt) shownAt.delete(key);

    // Public facts can inform everyone, but each member has a separate repetition budget.
    const cooldownKey = (item) => item.scope === group && scope ? scope + "|public|" + keyOf(item) : keyOf(item);
    const configuredMin = Number(api.config()?.ext?.["kirino-chat"]?.vectorMinScore);
    const minVectorScore = Number.isFinite(configuredMin) && configuredMin >= 0.60 && configuredMin <= 0.90 ? configuredMin : 0.60;
    const explicitRecall = reactive && /还记得|记不记得|上次说的|之前提过的|刚才说的/u.test(query) ? normalizedText(query) : "";
    const scored = pool.map((item) => {
      const semantic = vectors?.get(item.text) || 0;
      const lexical = humanTurn ? item.lexical : lexicalSimilarity(query, item.text);
      const relevant = Math.max(semantic >= minVectorScore ? semantic : 0, lexical);
      const importance = item.kind === "preference" ? 0.6 : 0.4;
      const freshness = Math.max(0, 1 - Math.max(0, time - item.at) / (90 * DAY));
      const cooling = shownAt.get(cooldownKey(item)) > readyAt;
      const needle = cooling && explicitRecall && scope === item.scope ? mentionNeedle(item) : "";
      const requested = needle && chars(needle) >= 2 && explicitRecall.includes(needle);
      return { ...item, score: requested ? 1 : !cooling && relevant >= 0.32 ?
        0.55 * relevant + 0.25 * importance + 0.20 * freshness : -1 };
    }).filter((item) => item.score > 0).sort((a, b) => b.score - a.score || Number(b.scope === scope) - Number(a.scope === scope));
    const ranked = [];
    const selected = new Set();
    for (const item of scored) {
      const key = normalizedText(item.text);
      if (selected.has(key)) continue;
      ranked.push(item);
      selected.add(key);
      if (ranked.length === 3) break;
    }
    const threads = ranked.filter((item) => item.kind === "thread");
    const regular = ranked.filter((item) => item.kind !== "thread");
    const display = (item) => (KIND_LABEL[item.kind] || "相关记忆") + "：" + hedged(item);

    const groupBond = !frozen && !optedOut && uid ? bond?.view(chatId, uid) : null;
    const global = scope && !frozen && !optedOut && uid ? store.entries("user:" + uid) : null;
    const groupHasMemory = Boolean(!frozen && (profile || fromDb.some((item) => item.scope === scope) || groupBond));
    const coreProfile = group && !v2 && uid && !frozen && !optedOut && !store.control(scope).forgottenAt && uid !== String(cfg.ownerQQ) ?
      state.groupProfiles?.[group]?.[uid] : null;
    const nickFrom = (value) => {
      if (!v2 || !group) return safeDisplayName(value?.nick);
      const item = activeProfileFact(value, "nick", value?.nick, time, 20);
      return item?.source === "self" ? strictProfileAlias(item.text) : "";
    };
    const nick = nickFrom(profile) || safeDisplayName(coreProfile?.alias) || nickFrom(global);
    const globalValue = (field, value, limit) => {
      if (!v2 || !group) return safeMemoryText(value, limit);
      const item = activeProfileFact(global, field, value, time, limit);
      return item?.source === "self" ? item.text : "";
    };
    const globalExtras = !group || groupHasMemory ? [
      profile?.schedule ? "" : globalValue("schedule", global?.schedule, 32),
      profile?.likes?.length || fromDb.some((item) => item.scope === scope && item.kind === "preference") ? "" :
        (global?.likes || []).slice(0, 2).map((like) => globalValue("likes", like, 20)).filter(Boolean).join("、"),
    ].filter(Boolean) : [];
    const groupProfile = group ? store.entries(group) || state.chats?.[group] : null;
    const groupText = v2 ? strictProfileText : safeMemoryText;
    const grudge = v2 && group ? groupText(groupBond?.grudge) : groupBond?.grudge;

    const candidates = [
      ...(ranked.length ? [RECALL_STYLE] : []),
      ...threads.map(display),
      "关系 " + prepared.tier + (groupBond ? "｜熟络度 " + groupBond.label : ""),
      ...regular.map(display),
      ...(!priority.some((line) => line.startsWith(KIND_LABEL.taboo)) && grudge ? ["独立互动印象：" + grudge] : []),
      ...((group && query) ? [
        ...(lore?.query(group, query) || []).map((value) => ["本群纪事", groupText(value, 90)]),
        ...(slang?.query(group, query) || []).map((value) => ["本群黑话", groupText(value)]),
        ["本群规则", groupText(groupProfile?.rules)],
        ["本群氛围", groupText(groupProfile?.vibe)],
      ].filter(([, value]) => value).map(([key, value]) => key + "：" + value) : []),
      ...(nick ? ["称呼：" + nick] : []),
      ...globalExtras.map((value) => "稳定印象：" + value),
    ];
    const block = buildMemoryBlock(priority, [...new Set(candidates)]);
    const included = new Set(block.split("\n"));
    const injectedFacts = ranked.filter((item) => included.has(display(item)));
    if (injectedFacts.some((item) => (vectors?.get(item.text) || 0) >= minVectorScore)) metrics.vectorHitRounds++;
    if (block) {
      metrics.injectedRounds++;
      metrics.injectedCharacters += chars(block);
    }
    if (!bound || !scope || frozen || optedOut) pending.delete(key);
    else if (track) {
      turn.topics = tabooTopics;
      if (reactive) turn.entries = [
        ...injectedFacts.filter((item) => !(shownAt.get(cooldownKey(item)) > readyAt))
          .map((item) => ({ key: cooldownKey(item), needle: mentionNeedle(item), expiresAt: item.expiresAt })),
        ...reminders.filter(({ line }) => included.has(line)).map(({ item }) =>
          ({ key: keyOf(item), needle: mentionNeedle(item), due: item.due })),
      ];
      if (!turn.entries.length && !turn.topics.length) pending.delete(key);
    }
    return [
      ...(block ? [{ type: "text", text: block }] : []),
      ...persona.map((text) => ({ type: "text", text })),
      ...content,
    ];
  });

  function status() {
    const memory = api.use("memory");
    const { ownerQQ } = api.config();
    const rows = memory?.scopedState?.().items || [];
    const counts = {};
    const perScope = {};
    for (const row of rows) {
      const meta = memoryMetadata(row, ownerQQ);
      if (activeFact(row, meta, now())) {
        counts[scopeType(meta.scope)] = (counts[scopeType(meta.scope)] || 0) + 1;
        perScope[meta.scope] = (perScope[meta.scope] || 0) + 1;
      }
    }
    const rate = (count, total) => total ? Number((count / total).toFixed(4)) : 0;
    return {
      ok: Boolean(memory?.scopedPack), counts, perScope,
      profiles: { ...store.status(), nativePrivacyReady: memory?.groupMemoryPrivacyReady === true }, priorityOverflow,
      metrics: {
        ...metrics,
        vectorRequests: requestCount,
        vectorHitRate: rate(metrics.vectorHitRounds, metrics.vectorEligibleRounds),
        lexicalFallbackRate: rate(metrics.lexicalFallbackRounds, metrics.vectorEligibleRounds),
        averageInjectedCharacters: metrics.injectedRounds ? Number((metrics.injectedCharacters / metrics.injectedRounds).toFixed(1)) : 0,
      },
    };
  }
  return { getTier, dropCooldown, status };
}
