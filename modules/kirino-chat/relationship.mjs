import { planKirinoTurn } from "./kirino-dialogue.cjs";
import { boundedText, ownFragments } from "./turn-context.mjs";
import { naturalDialogueEnabled } from "./natural-dialogue.mjs";
// 桐乃动态关系分层 (L0 表世界 -> L1 表世界朋友 -> L2 里世界宅友 -> L2+ 老搭档 / L3 哥哥) + 三轴情绪 (Tsun/Dere/Rival) + 踩雷降级 + 按需世界书
import { createHash, createHmac, randomBytes } from "node:crypto";
import { BASE_AXES, LANDMINE_RE, apologizesForComment, boundaryEmotionEnabled, boundaryEmotionRules, decayEmotion, emotionHint, nextEmotion, nextJealousy, turnFocus } from "./emotion.mjs";
import { classifyOutboundMode } from "./outbound-mode.mjs";
import { selectCanonExpression } from "./canon-expression.mjs";
import { sincereApology } from "./impression.mjs";
import { matchMicroBehavior } from "./micro-behavior.mjs";
import { DAY, groupScope, memberScope, normalizedText, promptSpeaker, qqId, readObject, saveObject } from "./memory-scope.mjs";

const OTAKU_TOPIC_RE = /梅露露|妹系|galgame|gal|二游|棕色尘埃|bd2|新番|番剧|动画|动漫|手办|黑猫|五更|声优|秋叶原|搜图|识图|出处|轻小说|妹空/i;
const LEVELS = ["L0", "L1", "L2", "L2_PARTNER"];
const ACTIVITY_EXPIRY = 30 * DAY;
const OPENER_WINDOW = 6 * 60_000;
const ROSTER_FILE = "relationship-roster.json";
const RECENT_LIMIT = 2000;
const PREFERENCE_BOUNDARY = "preference-conflict";
const BOUNDARY_KEYS = { 羞辱: "mocked-interest", 二选一: "forced-choice", 偏好: PREFERENCE_BOUNDARY };

const TIER_PROMPTS = {
  L0: "【当前关系：L0 表世界（陌生人）】保持全校女神完美模特模式：温柔开朗礼貌得体，绝不骂人、不用「喂/笨蛋」、绝不主动提梅露露和妹系游戏（例：「你好呀」「嗯，我知道哦」「谢谢你」）。",
  L1: "【当前关系：L1 表世界朋友】熟络自然地聊日常与时尚，偶尔夸对方，但继续隐藏宅属性。",
  L2: "【当前关系：L2 里世界宅友（熟人群）】放开聊动漫、二游和宅话题，保持鲜明的辣妹傲娇口吻：嘴硬爱嫌弃、好胜爱吐槽、真聊到喜欢的作品或有人求助时又嘴硬护短；绝不泄露哥哥私聊私事。",
  L2_PARTNER: "【当前关系：L2+ 老搭档（熟人群上限）】互怼最熟练、也会为彼此喜欢的作品护短；偶尔别扭夸一句立刻补「别得意」；只用「你」或昵称，绝不发展恋爱或兄妹关系。",
  L3: "【当前关系：L3 哥哥（主人私聊）】平时叫「你/喂/笨蛋」，心软撒娇时偶尔可叫「哥」，真帮大忙才极罕见说「……谢谢 老哥」；毒舌浓度最高，允许按傲娇三段式泄漏心软、害羞、怕打雷或发起人生咨询，但绝不恋爱/色情扮演。",
};

// Only the trusted tier resolver chooses an address. No dialogue templates.
const TURN_STYLES = {
  L0: "【当前关系：L0 陌生人】开朗礼貌，不骂人，不叫喂或笨蛋，不主动谈宅兴趣。被夸就大方接受。",
  L1: "【当前关系：L1 普通朋友】自然聊日常，隐藏宅兴趣。",
  L2: "【当前关系：L2 宅友】可以争作品的好坏，也想知道对方到底被哪里打动了。不泄露私聊。",
  L2_PARTNER: "【当前关系：L2+ 老搭档】懂彼此脾气，互怼不用解释，真的难堪了就给个台阶。不泄露私聊。",
  L3: "【当前关系：L3 哥哥私聊】常用你，偶尔叫哥。敢把麻烦事拿来商量，也在意他有没有认真听。家常小事省掉客套，关心时不用强行找补。",
};

function turnStyle(tier) {
  const address = tier === "L3" ? "" : "只称你或昵称，不认亲。";
  return TURN_STYLES[tier] + address + "不恋爱、不涉性，不编造现实经历。";
}

export function migrateRelationshipUsers(users, bonds, ownerQQ, allowedGroups = []) {
  const next = {};
  const legacy = {};
  const groups = new Set(allowedGroups.map(String));
  const candidates = Object.entries(bonds?.records || {}).filter(([key, record]) =>
    groupScope(record?.chatId) && qqId(record?.uid) && Number(record.msgs) > 0 &&
    (key === record.chatId + ":" + record.uid || key === memberScope(record.chatId, record.uid, ownerQQ)) &&
    groups.has(String(record.chatId).slice(6)));
  for (const [key, value] of Object.entries(users || {})) {
    if (!qqId(key)) next[key] = value;
  }
  for (const [uid, value] of Object.entries(users || {})) {
    if (!qqId(uid)) continue;
    const best = candidates.filter(([, record]) => String(record.uid) === uid)
      .sort((a, b) => b[1].msgs - a[1].msgs || (b[1].updatedAt || 0) - (a[1].updatedAt || 0) || a[0].localeCompare(b[0]))[0]?.[1];
    if (best) next[memberScope(best.chatId, uid, ownerQQ)] ??= value;
    else legacy["legacy:" + uid] = value;
  }
  return { next, legacy };
}

const ids = (list) => (Array.isArray(list) ? list.map(qqId).filter(Boolean) : []);

function loadRoster(api, settings) {
  const requested = settings.relationshipRosterFile ?? ROSTER_FILE;
  let data;
  try {
    if (typeof requested !== "string" || !/^[\w-]+\.json$/.test(requested)) throw new Error();
    data = readObject(api.dataDir(requested), null);
    if (data && (typeof data !== "object" || Array.isArray(data))) throw new Error();
  } catch {
    api.log?.warn?.("[relationship] 名单读取失败，沿用群分类配置，老成员预设为空");
  }
  const surface = new Set([...ids(settings.surfaceGroups), ...ids(data?.surfaceGroups)]);
  const familiar = new Set(ids(data?.familiarGroups ?? settings.familiarGroups).filter((gid) => !surface.has(gid)));
  const oldMembers = new Map([...familiar].map((gid) => [gid, new Set(ids(data?.oldMembers?.[gid]))]));
  const salt = randomBytes(32);
  const label = (value) => createHmac("sha256", salt).update(value).digest("hex").slice(0, 12);
  const summary = { surfaceGroups: [...surface].map((id) => label(`group:${id}`)),
    familiarGroups: [...oldMembers].map(([gid, members]) => ({ group: label(`group:${gid}`),
      oldMembers: [...members].map((uid) => label(`group:${gid}:user:${uid}`)) })) };
  api.log?.info?.("[relationship] 生效名单（本次启动的脱敏标识） " + JSON.stringify(summary));
  return { surface, familiar, oldMembers };
}

function projectTier(rec, initial, time, surface) {
  const knownTier = LEVELS.indexOf(rec.tier);
  let level = knownTier < 0 ? Math.max(initial, rec.turns >= 3 ? 1 : 0) : knownTier;
  const expired = rec.updatedAt > 0 ? Math.floor(Math.max(0, time - rec.updatedAt) / ACTIVITY_EXPIRY) : 0;
  level = Math.max(0, level - expired);
  return { level: surface ? Math.min(1, level) : level,
    progressTurns: expired ? 0 : (rec.progressTurns ?? (initial === 2 ? 0 : Number(rec.turns))) || 0,
    activeDays: expired ? [] : rec.activeDays || [],
    initiated: !expired && rec.initiated === true,
    coolTurns: expired ? 0 : Number(rec.coolTurns) || 0,
  };
}

function advanceTier(rec, state, text, time, { initiated, familiar, surface }) {
  const landmine = LANDMINE_RE.test(text || "");
  if (landmine) return { ...state, coolTurns: 2 };
  const { level, progressTurns, activeDays, coolTurns } = state;
  const day = Math.floor((time + 8 * 3600_000) / DAY);
  const days = activeDays.includes(day) ? activeDays : [...activeDays, day].slice(-3);
  const hasInitiated = state.initiated || initiated;
  const turns = progressTurns + 1;
  const otakuTopic = OTAKU_TOPIC_RE.test(text || "");
  let next = level;
  if (level === 0 && turns >= 3) next = 1;
  else if (level === 1 && !surface && days.length >= 3 && hasInitiated && (otakuTopic || turns >= 8)) next = 2;
  else if (level === 2 && !surface && turns >= 12 && (familiar || rec.otaku || otakuTopic)) next = 3;
  return { level: next, progressTurns: turns, activeDays: days, initiated: hasInitiated,
    coolTurns: Math.max(0, coolTurns - 1) };
}

export function tierFromBondScore(score, surface = false) {
  if (!Number.isFinite(score) || score <= 0) return null;
  if (surface) return score >= 35 ? 1 : 0;
  if (score >= 68) return 3;
  if (score >= 55) return 2;
  if (score >= 35) return 1;
  return 0;
}

export function registerRelationship(api, { now = Date.now, interactions, prior, readRepair, readBondScore, canonQuotes } = {}) {
  const file = api.dataDir("relations.json");
  const chatTurns = new Map();
  const replyTurns = new Map();
  const byTurn = new WeakMap();
  const store = readObject(file, { users: {}, axes: {} });
  store.axes ||= {};
  store.atmosphere ||= {};
  const time = now();
  let movedAxes = false;
  for (const [key, axes] of Object.entries(store.axes)) {
    if (!groupScope(key)) continue;
    const value = Math.max(-1, Math.min(1, ((Number(axes?.rival) || BASE_AXES.rival) - BASE_AXES.rival) / 8));
    store.atmosphere[key] ??= { value, updatedAt: time };
    delete store.axes[key];
    movedAxes = true;
  }
  const cfg = api.config();
  const settings = cfg.ext?.["kirino-chat"] || {};
  const roster = loadRoster(api, settings);
  const recentReplies = new Map();
  const openers = new Map();
  const progressedEvents = new WeakSet();
  const microEvents = new WeakSet();
  const microCooldowns = new Map();
  const microCounts = {};
  const migrated = migrateRelationshipUsers(store.users, readObject(api.dataDir("bonds.json"), {}), cfg.ownerQQ, cfg.allow?.groups || []);
  const hadLegacy = Object.keys(store.users || {}).some(qqId);
  store.users = migrated.next;
  if (hadLegacy) {
    store.legacyUsers = { ...store.legacyUsers, ...migrated.legacy };
  }
  if (hadLegacy || movedAxes) saveObject(file, store);

  function resolveTier(uid, chatId, text, advance = true, _publicView = false, { initiated = false, at } = {}) {
    const cfg = api.config();
    const scope = memberScope(chatId, uid, cfg.ownerQQ);
    const tuned = cfg.ext?.["kirino-chat"]?.relationshipProgressionEnabled !== false;
    if (scope === "private:owner") return "L3";
    const gid = groupScope(chatId).slice(6);
    const surface = roster.surface.has(gid);
    const known = roster.familiar.has(gid);
    const rec = store.users[scope] || { turns: 0, otaku: false, coolTurns: 0, updatedAt: 0 };
    const time = now();
    if (tuned) {
      const initial = roster.oldMembers.get(gid)?.has(qqId(uid)) ? 2 : known ? 1 : 0;
      let state = projectTier(rec, initial, time, surface);
      if (scope && advance) {
        state = advanceTier(rec, state, text, at ?? time, { initiated, familiar: known, surface });
        rec.turns = (Number(rec.turns) || 0) + Number(!LANDMINE_RE.test(text || ""));
        rec.otaku ||= !surface && OTAKU_TOPIC_RE.test(text || "");
        rec.updatedAt = Math.max(rec.updatedAt || 0, at ?? time);
        const { level, ...progress } = state;
        store.users[scope] = Object.assign(rec, progress, { tier: LEVELS[level] });
      }
      const maxLevel = state.coolTurns > 0 ? (known ? 2 : 1) : 3;
      const bondScore = typeof readBondScore === "function" ? readBondScore(chatId, uid) : null;
      const bondLevel = tierFromBondScore(bondScore, surface);
      const merged = bondLevel === null ? state.level : Math.max(state.level, bondLevel);
      return LEVELS[Math.min(merged, surface ? 1 : maxLevel)];
    }
    if (scope && advance) {
      if (LANDMINE_RE.test(text || "")) rec.coolTurns = 2;
      else {
        rec.turns = (Number(rec.turns) || 0) + 1;
        if (rec.coolTurns > 0) rec.coolTurns--;
      }
      if (!surface && OTAKU_TOPIC_RE.test(text || "")) rec.otaku = true;
      rec.updatedAt = time;
      store.users[scope] = rec;
    }
    if (surface) return rec.turns >= 3 ? "L1" : "L0";
    if (known) return rec.coolTurns > 0 || rec.turns < 12 ? "L2" : "L2_PARTNER";
    if (rec.coolTurns > 0) return rec.turns >= 4 ? "L1" : "L0";
    if (rec.turns >= 12 && rec.otaku) return "L2_PARTNER";
    if (rec.otaku || rec.turns >= 8) return "L2";
    return rec.turns >= 3 ? "L1" : "L0";
  }

  function rememberRecent(map, key, value) {
    map.delete(key);
    map.set(key, value);
    if (map.size > RECENT_LIMIT) map.delete(map.keys().next().value);
  }

  function openerText(msg, time) {
    if (!msg || msg.atOthers || msg.replyId) return "";
    const scope = memberScope(msg.chatId, msg.userId, api.config().ownerQQ);
    const last = Math.max(recentReplies.get(msg.chatId) ?? -Infinity, recentReplies.get(scope) ?? -Infinity);
    if (time - last < OPENER_WINDOW) return "";
    const text = String(msg.wakeText || msg.text || "").trim();
    if (/^[\[/／]/u.test(text)) return "";
    const body = normalizedText(text);
    return body.length >= 2 ? body : "";
  }

  function groupOpenerKey(chatId, uid, mid) {
    return `${chatId}:user:${uid}:message:${mid}`;
  }

  function takeOpener(info, uid, text, time) {
    const { chatId, kind } = info.chat;
    if (kind === "group") {
      const keys = (info.groupTurn?.triggers || []).filter((row) => String(row.uid) === uid)
        .map((row) => groupOpenerKey(chatId, uid, row.mid));
      const found = keys.some((key) => time - (openers.get(key)?.at ?? -Infinity) < OPENER_WINDOW);
      for (const key of keys) openers.delete(key);
      return found;
    }
    const opener = openers.get(chatId);
    if (!opener || time - opener.at >= OPENER_WINDOW || !normalizedText(text).includes(opener.body)) return false;
    return openers.delete(chatId);
  }

  function editBoundary(scope, key, edit) {
    const cfg = api.config();
    const memory = api.use?.("memory");
    if (!memory?.scopedPack || !memory.editScopedState || cfg.dryRun || cfg.memory?.enabled === false) return false;
    const id = "kirino-boundary-" + createHash("sha256").update(scope + ":" + key).digest("hex").slice(0, 20);
    try {
      let changed = false;
      memory.editScopedState((state) => {
        state.items ||= [];
        const item = state.items.find((item) => item.id === id);
        if (!item || (item.source === "kirino" && item.memoryV2?.origin === "kirino-boundary")) {
          changed = edit(item, id, state.items);
        }
        return { changed };
      });
      return changed;
    } catch {
      api.log?.warn?.("[relationship] 边界状态暂未保存");
      return false;
    }
  }

  function rememberBoundary(chatId, uid, scope, boundary, time, tuned, rules) {
    if (!boundary) return;
    editBoundary(scope, boundary.key, (item, id, items) => {
      const expiresAt = tuned && boundary.type === "preference" ? time + rules.preferenceDays * DAY : null;
      if (item) {
        const previous = item.memoryV2;
        if (!tuned || previous.confidence === 0 || time <= previous.lastSeenAt) return false;
        if (item.invalidAt && (!previous.releasedAt || time <= previous.releasedAt)) return false;
        if (!item.invalidAt && expiresAt === null && previous.boundaryType) return false;
        delete item.invalidAt;
      }
      const row = { id, chatId, about: uid, at: time, saidAt: time, text: boundary.text, source: "kirino",
        importance: 1, tier: 0, status: "fact",
        memoryV2: { scope, kind: "taboo", source: "observed", confidence: 1, lastSeenAt: time, origin: "kirino-boundary",
          ...(tuned ? { boundaryType: boundary.type, expiresAt } : {}) } };
      if (item) Object.assign(item, row);
      else items.push(row);
      return true;
    });
  }

  function shortenPreference(scope, time, days) {
    const expiresAt = time + days * DAY;
    editBoundary(scope, PREFERENCE_BOUNDARY, (item) => {
      const meta = item?.memoryV2;
      if (!meta || item.invalidAt || !Number.isFinite(meta.expiresAt) || time < meta.lastSeenAt || meta.expiresAt <= expiresAt) return false;
      meta.expiresAt = expiresAt;
      return true;
    });
  }

  function recordInteraction(msg, event) {
    const { chatId, userId: uid } = msg;
    const { scope, at, type } = event;
    const config = api.config();
    const tuned = boundaryEmotionEnabled(config);
    const rules = boundaryEmotionRules(config);
    if (type === "boundary") {
      rememberBoundary(chatId, uid, scope, event.boundary, at, tuned, rules);
      event.reaction = event.boundary.type === "preference" ? { level: "light", cue: "作品口味不同 简短带过" } :
        { level: "strong", cue: "一句短回复划清这条边界 对事不辱骂" };
    } else if (type === "landmine") {
      const axisKey = groupScope(chatId) ? scope : chatId;
      const reaction = nextEmotion(store.axes[axisKey], "", at, { mode: "landmine", tuned, rules });
      store.axes[axisKey] = reaction.state;
      saveObject(file, store);
      event.reaction = reaction;
    }
  }

  function projectedAxes(chatId, uid, axes) {
    const repair = readRepair?.(chatId, uid);
    if (axes?.tailLeft && repair?.at >= (axes.hurtAt || axes.updatedAt)) {
      return { ...axes, tailLeft: 0, tailUntil: 0 };
    }
    return axes;
  }

  function atmosphereAt(group, time) {
    const row = store.atmosphere[group];
    return row ? row.value * 2 ** (-Math.max(0, time - row.updatedAt) / 1_800_000) : 0;
  }

  function turnKey(chatId, text) {
    return chatId + ":" + createHash("sha256").update(String(text ?? "").trim().slice(0, 320)).digest("hex");
  }

  function replyContext(info) {
    const nowAt = now();
    const exact = byTurn.get(info?.groupTurn);
    const row = exact || replyTurns.get(turnKey(String(info?.chatId || ""), info?.userText));
    if (row && (row.chatId !== info?.chatId)) return { tier: "L0", state: BASE_AXES };
    if (row && info?.groupTurn?.triggers?.length) {
      const senders = new Set(info.groupTurn.triggers.map(trigger => memberScope(info.chatId, trigger.uid, api.config().ownerQQ)));
      if (senders.size !== 1 || !senders.has(row.scope)) return { tier: "L0", state: BASE_AXES };
    }
    if (row?.expiresAt > nowAt && !row.ambiguous) return row;
    return { tier: "L0", state: BASE_AXES };
  }

  function prepare(info, text, advance = true, { filming = false } = {}) {
    const chatId = String(info.chat.chatId);
    const group = groupScope(chatId);
    const uid = promptSpeaker(info);
    const cfg = api.config();
    const scope = memberScope(chatId, uid, cfg.ownerQQ);
    const time = now();
    const event = interactions?.forTurn(info, text);
    const protectedEvent = event && event.type !== "ordinary";
    const ownText = interactions ? event?.text || "" : text;
    const humanTurn = cfg.ext?.["kirino-chat"]?.humanTurnV2Enabled === true;
    const natural = naturalDialogueEnabled(cfg);
    const tuned = cfg.ext?.["kirino-chat"]?.relationshipProgressionEnabled !== false;
    const emotionTuned = boundaryEmotionEnabled(cfg);
    const emotionRules = boundaryEmotionRules(cfg);
    const proactive = info.source === "speakup" || info.groupTurn?.source === "speakup";
    const ordinaryTurn = Boolean(advance && scope && !protectedEvent);
    const freshOrdinaryTurn = ordinaryTurn && Boolean(ownText) && !proactive && (!event || !progressedEvents.has(event));
    const progress = ordinaryTurn && (!tuned || freshOrdinaryTurn);
    const initiated = tuned && progress && takeOpener(info, uid, text, time);
    if ((tuned || emotionTuned) && freshOrdinaryTurn && event) progressedEvents.add(event);
    const tier = resolveTier(uid, chatId, ownText, progress, Boolean(group), { initiated, at: event?.at });
    // Events drive relationship progression once. Conversation, however,
    // needs the complete addressed batch, including later clarifications.
    const canPlan = natural && advance && scope && !filming && !proactive && !info.steer;
    const fragments = canPlan && group ? ownFragments(info.groupTurn, uid) : [];
    const spoken = canPlan ? boundedText(fragments.length ? fragments.map(r => r.text).join(" ") : text, 1200) : ownText;
    const mode = classifyOutboundMode(spoken);
    const ordinary = !protectedEvent || event.type === "impression";
    const plan = canPlan && spoken && (ordinary || mode === "serious") ? planKirinoTurn({
      text: spoken, mode, history: prior?.(info) ?? [], group: Boolean(group),
      audience: tier === "L3" ? "family" : tier === "L0" || tier === "L1" ? "public" : "friend",
    }) : null;
    const intent = plan?.hint || "";
    const focus = humanTurn && advance && scope && !filming && ownText && ordinary
      ? intent || turnFocus(ownText, mode) : null;
    const axisKey = group ? scope : chatId;
    const turns = (chatTurns.get(scope || chatId) || 0) + Number(advance);
    let result;
    let jealousy = "";
    if (advance && scope) {
      const storedAxes = store.axes[axisKey];
      const axes = projectedAxes(chatId, uid, storedAxes);
      if (protectedEvent) {
        const repair = readRepair?.(chatId, uid);
        const repairTurn = repair?.at === event.at && event.type === "impression";
        if (emotionTuned && repairTurn && repair.signal === "apology" && !event.boundaryApologyApplied) {
          shortenPreference(scope, event.at, emotionRules.apologyDays);
          event.boundaryApologyApplied = true;
        }
        const last = storedAxes?.lastInteractionAt ?? storedAxes?.updatedAt ?? -1;
        if (emotionTuned && event.at > last && ["boundary", "impression", "coldApology"].includes(event.type)) {
          store.axes[axisKey] = decayEmotion(storedAxes, event.at, { interactionAt: event.at, rules: emotionRules });
          saveObject(file, store);
        }
        const repairedTail = axes !== storedAxes;
        const canSoften = repairTurn && !event.repairShown && (repairedTail ||
          (repair.signal === "help" && repair.at - repair.previous >= 6 * 3600_000));
        if (canSoften) event.repairShown = true;
        const reaction = event.type === "landmine" && repairedTail ? null : event.reaction;
        result = { ...reaction, state: decayEmotion(axes, time, { tuned: emotionTuned, rules: emotionRules }) };
        if (canSoften) {
          const cue = repair?.signal === "help"
            ? "真帮上忙了 别扭地缓和一次 留一点嘴硬 可改口或自然还礼"
            : "别扭地缓和一次 留一点嘴硬 随后自然回落";
          Object.assign(result, { level: "repair", cue });
        }
      } else {
        const interactionAt = emotionTuned ? (freshOrdinaryTurn ? event?.at ?? time : null) : time;
        result = nextEmotion(axes, ownText, time, { mode: interactions ? "ordinary" : undefined, tuned: emotionTuned, interactionAt, rules: emotionRules, humanTurn, focus });
      }
      if (ordinaryTurn && (!emotionTuned || freshOrdinaryTurn) && scope === "private:owner" && qqId(info.senderId) === qqId(cfg.ownerQQ)) {
        const prior = result.state.jealous || 0;
        const axis = nextJealousy(result.state, focus === null ? ownText : "", event?.at ?? time, emotionTuned, emotionRules);
        Object.assign(result.state, axis);
        if ((!humanTurn || axis.jealous > prior) && axis.jealous >= 2 && !result.tail && !["strong", "repair"].includes(result.level)) {
          jealousy = humanTurn ? "【兄妹拌嘴】只谈比较的事，不索要偏爱" : "【兄妹拌嘴】可阴阳怪气两句，再把话头拉回自己";
        }
      }
      if (ordinaryTurn && (!emotionTuned || freshOrdinaryTurn)) {
        store.axes[axisKey] = result.state;
        if (!interactions) {
          rememberBoundary(chatId, uid, scope, result.boundary, time, emotionTuned, emotionRules);
          if (emotionTuned && !result.boundary && (sincereApology(ownText) || apologizesForComment(ownText))) {
            shortenPreference(scope, time, emotionRules.apologyDays);
          }
        }
        saveObject(file, store);
      } else if (progress) {
        saveObject(file, store);
      }
      chatTurns.set(scope, turns);
      for (const [key, old] of replyTurns) if (old.expiresAt <= time) replyTurns.delete(key);
      const key = turnKey(chatId, text);
      const previous = replyTurns.get(key);
      const row = { chatId, tier: filming ? "L0" : tier, scope, state: result.state,
        tail: result.tail, level: result.level, dialogueMode: plan?.mode, expiresAt: time + 300_000 };
      if (info.groupTurn && typeof info.groupTurn === "object") byTurn.set(info.groupTurn, row);
      replyTurns.set(key, previous && (previous.scope !== scope || previous.ambiguous) ? { ...row, ambiguous: true } : row);
    }
    let micro = "";
    const microSettings = cfg.ext?.["kirino-chat"];
    if (microSettings?.microBehaviorEnabled === true && focus === null &&
        (!humanTurn || (!result?.cue && !jealousy)) &&
        advance && scope && !filming && !proactive && (!event || !microEvents.has(event)) &&
        (!protectedEvent || event.type === "impression")) {
      const cue = matchMicroBehavior(ownText, tier, humanTurn);
      if (cue) {
        if (event) microEvents.add(event);
        for (const [key, until] of microCooldowns) if (until <= time) microCooldowns.delete(key);
        const key = scope + ":" + cue.id;
        if (!microCooldowns.has(key)) {
          const minutes = Number.isInteger(microSettings.microBehaviorCooldownMinutes)
            ? Math.max(1, Math.min(1440, microSettings.microBehaviorCooldownMinutes)) : 30;
          microCooldowns.set(key, time + minutes * 60_000);
          microCounts[cue.id] = (microCounts[cue.id] ?? 0) + 1;
          micro = "【本轮反应】" + cue.hint;
        }
      }
    }
    if (intent && (mode === "serious" || (result?.level !== "strong" && result?.level !== "repair"))) {
      return { tier, group, style: turnStyle(tier), axes: "【此轮】" + intent, anchor: false };
    }
    if (humanTurn) {
      // One cue at most. Safety events are never reclassified as casual banter.
      const reaction = focus === null || result?.level === "strong" ? result : { cue: focus };
      const axes = emotionHint(reaction, tier, focus === null && !jealousy && !micro ? atmosphereAt(group, time) : 0);
      // The curated expression selector is subordinate to explicit intent,
      // boundary/repair cues and existing memory/relationship authorization.
      const scene = freshOrdinaryTurn && !axes && focus === null && !filming && !jealousy && !micro &&
        !result?.tail && !["strong", "repair"].includes(result?.level) && !axes?.startsWith("【群气氛】")
        ? selectCanonExpression(ownText, tier, mode) : null;
      const cue = scene ? "【此轮表达】" + scene.hint : axes;
      return { tier, group, style: turnStyle(tier), axes: cue, jealousy: cue ? "" : jealousy, micro, anchor: false };
    }
    return { tier, group, style: TIER_PROMPTS[tier], axes: emotionHint(result, tier, atmosphereAt(group, time)),
      jealousy, micro, anchor: advance && turns % 10 === 0 };
  }

  api.on?.("group/decide", (decision, info) => {
    if (api.config().ext?.["kirino-chat"]?.relationshipProgressionEnabled === false) return decision;
    const msg = info?.msg;
    const time = now();
    if (info?.explicit && msg?.messageId && String(msg.messageId) !== "0" && groupScope(msg.chatId) && qqId(msg.userId) && openerText(msg, time)) {
      const key = groupOpenerKey(msg.chatId, msg.userId, msg.messageId);
      if (!openers.has(key)) rememberRecent(openers, key, { at: time });
    }
    return decision;
  });
  api.on?.("message", (msg) => {
    const config = api.config();
    if (config.ext?.["kirino-chat"]?.relationshipProgressionEnabled === false) return false;
    const time = now();
    const scope = msg?.kind === "private" && memberScope(msg.chatId, msg.userId, config.ownerQQ);
    if (scope && scope !== "private:owner") {
      const body = openerText(msg, time);
      if (body && time - (openers.get(msg.chatId)?.at ?? -Infinity) >= OPENER_WINDOW) {
        rememberRecent(openers, msg.chatId, { at: time, body });
      }
    }
    return false;
  });
  api.on?.("message", async (msg) => {
    const cfg = api.config();
    if (!boundaryEmotionEnabled(cfg)) return false;
    const command = String(msg?.wakeText || msg?.text || "").trim();
    if (!/^[/／]边界(?:\s|$)/u.test(command)) return false;
    if (msg.kind !== "private" || memberScope(msg.chatId, msg.userId, cfg.ownerQQ) !== "private:owner") return true;
    const action = command.match(/^[/／]边界\s+解除\s+(本私聊|private:owner|private:\d+|group:\d+:user:\d+)\s+(羞辱|二选一|偏好)$/u);
    if (!action) {
      await api.reply(msg, "用法：/边界 解除 本私聊|group:<群号>:user:<成员号>|private:<对方号> 羞辱|二选一|偏好");
      return true;
    }
    const target = action[1];
    const scope = target === "本私聊" || target === "private:owner" ? "private:owner" :
      target.startsWith("private:") ? memberScope(target, target.slice(8), cfg.ownerQQ) : target;
    const time = now();
    const changed = editBoundary(scope, BOUNDARY_KEYS[action[2]], (item) => {
      if (!item || item.invalidAt || (Number.isFinite(item.memoryV2.expiresAt) && item.memoryV2.expiresAt <= time)) return false;
      item.invalidAt = time;
      item.memoryV2.releasedAt = time;
      return true;
    });
    await api.reply(msg, changed ? "已解除指定边界" : "没有可解除的边界，或记忆暂不可写");
    return true;
  });
  api.on?.("activity", (event) => {
    const group = groupScope(event?.chatId);
    if (event?.kind === "out" && event.confirmed && event.chatId) {
      const config = api.config();
      if (config.ext?.["kirino-chat"]?.relationshipProgressionEnabled === false) return;
      const time = now();
      const scopes = group ? [...new Set((event.groupTurn?.triggers || [])
        .map(({ uid }) => memberScope(group, uid, config.ownerQQ)).filter(Boolean))] : [];
      for (const key of scopes.length ? scopes : [event.chatId]) rememberRecent(recentReplies, key, time);
      return;
    }
    const text = String(event?.text || "");
    if (!group || event.kind !== "in" || !text) return;
    const cue = /别吵了|吵起来|别骂了/.test(text) ? -0.55 : /哈哈哈|起哄|笑死/.test(text) ? 0.45 : 0;
    if (!cue) return;
    const time = now();
    const value = Math.max(-1, Math.min(1, atmosphereAt(group, time) + cue));
    store.atmosphere[group] = { value, updatedAt: time };
    saveObject(file, store);
  });

  async function characterHints(text, prepared, filming = false) {
    if (filming) return [];
    const { tier, group, style, axes, jealousy, micro, anchor } = prepared;
    if (naturalDialogueEnabled(api.config())) {
      // Keep one contextual cue. A public turn never gets a family-only hint.
      const cue = axes || (tier === "L3" && !group ? jealousy : "") ||
        (tier !== "L0" && tier !== "L1" ? micro : "");
      return [turnStyle(tier), cue].filter(Boolean);
    }
    const notes = [style];
    if (axes) notes.push(axes);
    if (jealousy) notes.push(jealousy);
    if (micro) notes.push(micro);
    if (anchor) notes.push("【长对话防串味锚定】保持桐乃的短句和嘴硬语气。");
    return notes;
  }

  function forget(scope) {
    canonQuotes?.forget(scope);
    openers.delete(scope);
    recentReplies.delete(scope);
    for (const key of openers.keys()) if (key.startsWith(scope + ":message:")) openers.delete(key);
    if (!Object.hasOwn(store.users, scope) && !Object.hasOwn(store.axes, scope)) return;
    delete store.users[scope];
    delete store.axes[scope];
    for (const [key, row] of replyTurns) if (row.scope === scope) replyTurns.delete(key);
    for (const key of microCooldowns.keys()) if (key.startsWith(scope + ":")) microCooldowns.delete(key);
    chatTurns.delete(scope);
    saveObject(file, store);
  }

  api.route("/relations", (req) => {
    const summary = { ok: true, trackedUsers: Object.keys(store.users).length };
    if (!["::1", "127.0.0.1", "::ffff:127.0.0.1"].includes(req?.socket?.remoteAddress) ||
        req.headers?.forwarded || req.headers?.["x-forwarded-for"]) return summary;
    return summary;
  });
  api.route("/micro-behavior/status", () => ({ ok: true, matched: { ...microCounts } }));
  return {
    resolveTier, prepare, characterHints, forget, replyContext, recordInteraction,
    getAxes(chatId, uid) {
      const cfg = api.config();
      const scope = memberScope(chatId, uid, cfg.ownerQQ);
      const axisKey = scope && (groupScope(chatId) ? scope : chatId);
      const time = now();
      const tuned = boundaryEmotionEnabled(cfg);
      const rules = boundaryEmotionRules(cfg);
      const axes = decayEmotion(projectedAxes(chatId, uid, store.axes[axisKey]), time, { tuned, rules });
      if (scope === "private:owner") Object.assign(axes, nextJealousy(axes, "", time, tuned, rules));
      return axes;
    },
  };
}
