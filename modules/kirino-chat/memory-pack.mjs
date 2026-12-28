import { createHash } from "node:crypto";
import { activeFact, DAY, groupScope, memberScope, memoryMetadata, normalizedText, promptSpeaker, scopeType } from "./memory-scope.mjs";
import { beijingDay, PRIORITY_COUNT, PRIORITY_VALUE_LIMIT, safeDisplayName, safeMemoryText } from "./profile-learner.mjs";
import { activeProfileFact, factText, profileLearningEnabled, strictProfileAlias, strictProfileText } from "./profile-facts.mjs";

export const PACK_LIMIT = 320;
const VECTOR_LIMIT = 12;
const LEXICAL_SLOTS = 8;
const COOLDOWN = 2 * 3600_000;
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

function validDue(entry, now) {
  return entry.due === beijingDay(now);
}

function itemKey(item) {
  const digest = createHash("sha256").update(normalizedText(item.text)).digest("hex");
  return item.scope + "|" + item.kind + "|" + digest;
}

function profileItems(profile, scope, time, v2) {
  if (!profile) return [];
  const add = (kind, field, list) => (list || []).flatMap((value) => {
    const metadata = v2 ? activeProfileFact(profile, field, value, time) : { text: factText(value) };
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
  const pendingReminders = new Map();
  const pendingCooldowns = new Map();
  const sessionTiers = new WeakMap();
  const avoid = new Map();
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

  function dropCooldown(scope) {
    for (const key of shownAt.keys()) if (key.startsWith(scope + "|")) shownAt.delete(key);
    store.forgetHits(scope);
    cacheGeneration++;
    embeddings.clear();
  }

  api.onDispose?.(() => {
    try { store.flushHits?.(); }
    catch (error) { api.log?.warn?.("[memory-pack] 刷新记忆冷却记录失败：" + (error.code || error.name)); }
  });

  function confirmedScopesFor(event) {
    const chatId = String(event?.chatId || "");
    const ownerQQ = api.config().ownerQQ;
    if (!chatId) return [];
    if (chatId.startsWith("private:")) {
      const uid = chatId.slice(8);
      const s = memberScope(chatId, uid, ownerQQ);
      return s ? [s] : [];
    }
    const uids = new Set();
    if (Array.isArray(event.answeredUids) && event.answeredUids.length) {
      for (const u of event.answeredUids) if (u) uids.add(String(u));
    } else if (event.continuityTargetUid) {
      uids.add(String(event.continuityTargetUid));
    } else if (Array.isArray(event.groupTurn?.triggers) && event.groupTurn.triggers.length) {
      const unique = new Set(event.groupTurn.triggers.map((row) => String(row.uid || "")).filter(Boolean));
      if (unique.size === 1) uids.add([...unique][0]);
    } else if (event.userId) {
      uids.add(String(event.userId));
    }
    const scopes = [];
    for (const uid of uids) {
      const s = memberScope(chatId, uid, ownerQQ);
      if (s) scopes.push(s);
    }
    return scopes;
  }

  api.on("activity", (event) => {
    if (event?.kind !== "out" || !event.confirmed) return;
    const at = now();
    const chatId = String(event.chatId || "");
    const targetScopes = confirmedScopesFor(event);
    const fallbackChatOnly = !targetScopes.length && !Array.isArray(event.answeredUids);
    const spoken = String(event.continuityConfirmedText || event.spoken || "").trim();
    const matchScopes = targetScopes.length ? targetScopes
      : fallbackChatOnly ? [...new Set([
        ...[...pendingReminders.values()].filter((row) => row.chatId === chatId).map((row) => row.scope),
        ...[...pendingCooldowns.values()].filter((row) => row.chatId === chatId).map((row) => row.scope),
      ])] : [];
    const committed = [];
    for (const scopeKey of matchScopes) {
      const rem = pendingReminders.get(scopeKey);
      if (rem && rem.chatId === chatId && at - rem.at <= 180_000) {
        for (const key of rem.keys) committed.push([key, rem.until]);
        pendingReminders.delete(scopeKey);
      }
      const cd = pendingCooldowns.get(scopeKey);
      if (cd && cd.chatId === chatId && at - cd.at <= 180_000) {
        for (const entry of cd.entries) {
          // If confirmed reply text is present, only burn cooldown when the reply actually touches that memory;
          // if no text was provided (e.g. minimal confirm event), commit normally.
          if (!spoken || lexicalSimilarity(spoken, entry.text) >= 0.12) {
            committed.push([entry.key, cd.until]);
          }
        }
        pendingCooldowns.delete(scopeKey);
      }
    }
    if (committed.length) {
      for (const [key, expires] of committed) shownAt.set(key, expires);
      store.rememberHits(committed);
    }
  });

  api.on("reply", (text, info) => {
    const rule = avoid.get(info?.chatId);
    if (!rule || now() - rule.at > 180_000 || typeof text !== "string") return text;
    const body = normalizedText(text);
    return rule.topics.some((topic) => body.includes(topic)) ? "换个话题聊吧" : text;
  });

  api.on("prompt", async (content, info) => {
    const chat = info?.chat;
    if (!Array.isArray(content) || !chat || chat.kind === "system" || !chat.chatId) return content;
    const time = now();
    const cfg = api.config();
    const uid = promptSpeaker(info);
    const chatId = String(chat.chatId);
    avoid.delete(chatId);
    const group = groupScope(chatId);
    const scope = memberScope(chatId, uid, cfg.ownerQQ);
    const revision = store.control(scope).revision || 0;
    const optedOut = group && store.control(scope).profileOptedOutAt;
    const v2 = profileLearningEnabled(cfg);
    const profile = scope && !optedOut ? store.entries(scope) : null;
    const frozen = scope && store.control(scope).frozenAt;
    const query = String(info.queryText || "").trim().slice(0, 320);
    const filming = Boolean(replyMode?.(chat, info.senderId)?.filming);
    const prepared = relationship.prepare(info, frozen ? "" : query, Boolean(scope && query && !frozen), { filming });
    sessionTiers.set(info, filming ? { ...prepared, tier: "L0" } : prepared);
    const persona = await relationship.characterHints(query, prepared, filming);
    const memory = api.use("memory");
    if (!memory?.scopedPack || cfg.memory?.enabled === false) return [...persona.map((text) => ({ type: "text", text })), ...content];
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
    for (const [key, session] of pendingReminders) if (session.at + 180_000 <= time) pendingReminders.delete(key);
    for (const [key, session] of pendingCooldowns) if (session.at + 180_000 <= time) pendingCooldowns.delete(key);
    const priority = [];
    const reminders = [];
    const tabooTopics = [];
    const mandatoryText = new Set();
    const hedged = (item) => v2 && Number.isFinite(item.confidence) && item.confidence < 0.5 ? "好像" + item.text : item.text;
    for (const kind of ["taboo", "promise"]) {
      const candidates = facts.filter((item) => item.kind === kind && item.scope === scope &&
        (kind === "taboo" || (validDue(item, time) && !(shownAt.get(keyOf(item)) > time) &&
          !pendingReminders.get(scope)?.keys.includes(keyOf(item)))));
      const preferred = new Set(profileFacts.filter((item) => item.kind === kind).map(keyOf));
      const picked = candidates.sort((a, b) => Number(preferred.has(keyOf(b))) - Number(preferred.has(keyOf(a))))
        .slice(0, PRIORITY_COUNT);
      priorityOverflow = Math.max(priorityOverflow, candidates.length - picked.length);
      for (const item of picked) {
        const label = kind === "promise" && hedged(item) !== item.text ? "可能的约定，先核实" : KIND_LABEL[kind];
        priority.push(label + "：" + hedged(item));
        mandatoryText.add(normalizedText(item.text));
        if (kind === "promise") reminders.push(keyOf(item));
        if (kind === "taboo") {
          const topic = normalizedText(item.text.replace(/^(?:别|不要|不许)(?:再)?(?:拿|提|聊|叫|喊|说)?/, "").replace(/^(?:我的|本人)/, "").replace(/(?:开玩笑|调侃|玩笑)$/, ""));
          if (topic.length >= 2) tabooTopics.push(topic);
        }
      }
    }
    for (const [key, deadline] of shownAt) if (deadline <= time) shownAt.delete(key);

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
    if (profileLearningEnabled(api.config()) !== v2 || (store.control(scope).revision || 0) !== revision) {
      return [...persona.map((text) => ({ type: "text", text })), ...content];
    }
    const configuredMin = Number(api.config()?.ext?.["kirino-chat"]?.vectorMinScore);
    const minVectorScore = Number.isFinite(configuredMin) && configuredMin >= 0.60 && configuredMin <= 0.90 ? configuredMin : 0.60;
    const scored = pool.map((item) => {
      const semantic = vectors?.get(item.text) || 0;
      const lexical = humanTurn ? item.lexical : lexicalSimilarity(query, item.text);
      const relevant = Math.max(semantic >= minVectorScore ? semantic : 0, lexical);
      const importance = item.kind === "preference" ? 0.6 : 0.4;
      const freshness = Math.max(0, 1 - Math.max(0, time - item.at) / (90 * DAY));
      const cooldown = (shownAt.get(keyOf(item)) || 0) > time ? 1 : 0;
      return { ...item, score: relevant >= 0.32 ?
        0.55 * relevant + 0.25 * importance + 0.20 * freshness - cooldown : -1 };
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
    const global = scope && !optedOut && uid ? store.entries("user:" + uid) : null;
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
    if (injectedFacts.length && scope) {
      pendingCooldowns.set(scope, {
        chatId,
        scope,
        at: time,
        until: time + COOLDOWN,
        entries: injectedFacts.map((item) => ({ key: keyOf(item), text: item.text })),
      });
    }
    for (const [key, rule] of avoid) if (rule.at + 180_000 <= time) avoid.delete(key);
    if (tabooTopics.length) avoid.set(chatId, { at: time, topics: tabooTopics });
    else avoid.delete(chatId);
    if (reminders.length && scope) pendingReminders.set(scope, { chatId, scope, keys: reminders, at: time, until: time + DAY });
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
