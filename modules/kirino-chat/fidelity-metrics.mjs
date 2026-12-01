import { DAY, groupScope, normalizedText, qqId } from "./memory-scope.mjs";
import { beijingDay } from "./profile-learner.mjs";

export const FIDELITY_MODES = ["daily", "guide", "serious"];
const ACTIVITY_WINDOW = 5 * 60_000;
const NEGATION = /(?:不应|不能|不要|不必|不肯|不好|不会|不是|不许|没法|没有|未能|禁止)/gu;
const VALUE = /[+-]?\d+(?:[.:/\-]\d+)*(?:%|[年月日时分秒天元万个]|ms\b|kg\b|km\b|mb\b|gb\b)?/giu;
const PROTECTED = /https?:\/\/[^\s，。！？；）】》"']+|```[\s\S]*?```|`[^`\n]+`/giu;

export const fidelityDailyEnabled = (config) => config?.ext?.["kirino-chat"]?.fidelityDailyEnabled !== false;
export const round = (value) => Number(value.toFixed(4));

export function measure(numerator, denominator) {
  return { numerator, denominator, rate: denominator ? Number((numerator / denominator).toFixed(3)) : null };
}

export function replyTime(row) {
  return Number.isFinite(row?.replyAudit?.firstAt) ? row.replyAudit.firstAt : row?.t;
}

export function observeCleaning(before, after) {
  const input = before.trim();
  const output = after.trim();
  if (!input || input === output) return { changed: false, possibleDamage: false };
  const plain = (text) => text.normalize("NFKC").replace(/^[\t ]*\d+[.、][\t ]+/gmu, "");
  const original = plain(input);
  const cleaned = plain(output);
  const containsTokens = (pattern) => {
    const tokens = new Map();
    for (const token of cleaned.match(pattern) || []) {
      const key = token.toLowerCase();
      tokens.set(key, (tokens.get(key) || 0) + 1);
    }
    for (const token of original.match(pattern) || []) {
      const key = token.toLowerCase();
      if (!tokens.get(key)) return false;
      tokens.set(key, tokens.get(key) - 1);
    }
    return true;
  };
  const payload = normalizedText(original);
  const kept = normalizedText(cleaned);
  const fallback = kept === "这句我先不说了" && payload !== kept;
  const missingLinkOrCode = (original.match(PROTECTED) || []).some((token) => !cleaned.includes(token) &&
    !(token.startsWith("`") && !token.startsWith("```") && cleaned.includes(token.slice(1, -1))));
  return { changed: true, possibleDamage: fallback || missingLinkOrCode || !containsTokens(VALUE) ||
    !containsTokens(NEGATION) || (payload.length >= 16 && kept.length < payload.length * 0.5) };
}

function beforeIndex(times, at) {
  let lo = 0, hi = times.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (times[mid] < at) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function recordOccurrences(counts, values) {
  for (const value of new Set(values.map(normalizedText))) {
    if (value.length >= 2) counts.set(value, (counts.get(value) || 0) + 1);
  }
}

function occurrences(counts) {
  let mentions = 0, repeats = 0, repeatedTerms = 0;
  for (const count of counts.values()) {
    mentions += count;
    if (count <= 1) continue;
    repeats += count - 1;
    repeatedTerms++;
  }
  return { mentions, repeats, repeatedTerms };
}

export function buildGroupMetrics(rows, now, findMemes) {
  const groups = new Map();
  const start = now - 7 * DAY;
  for (const row of rows) {
    const group = groupScope(row?.chatId);
    const at = replyTime(row);
    if (!group || row.forgottenAt || row.kind === "seen" || row.via || !Number.isFinite(at) || at < start || at > now) continue;
    const state = groups.get(group) || { human: [], bot: [] };
    if (row.who === "bot") {
      if (!Number.isFinite(row.replyAudit?.firstAt)) continue;
      state.bot.push(row);
    } else if (qqId(row.uid)) state.human.push(at);
    else continue;
    groups.set(group, state);
  }
  let samples = 0, before = 0, after = 0, replySamples = 0;
  let memesAvailable = typeof findMemes === "function";
  const total = () => ({ mentions: 0, repeats: 0, repeatedTerms: 0 });
  const sentenceStats = total(), memeStats = total();
  for (const [group, { human, bot }] of groups) {
    human.sort((a, b) => a - b);
    bot.sort((a, b) => replyTime(a) - replyTime(b));
    let lastSample = -Infinity;
    const sentences = new Map(), memes = new Map();
    for (const row of bot) {
      const at = replyTime(row);
      if (at - ACTIVITY_WINDOW >= start && at + ACTIVITY_WINDOW <= now && at - lastSample >= 2 * ACTIVITY_WINDOW) {
        const middle = beforeIndex(human, at);
        before += middle - beforeIndex(human, at - ACTIVITY_WINDOW);
        after += beforeIndex(human, at + ACTIVITY_WINDOW) - middle;
        samples++;
        lastSample = at;
      }
      if (row.replyAudit.complete !== true || !row.text) continue;
      const text = String(row.text).replace(/\[(?:sticker|image|voice|poke)\]/gi, "").trim();
      if (!text) continue;
      replySamples++;
      recordOccurrences(sentences, text.split(/[。！？!?\n]+/u));
      if (memesAvailable) {
        try { recordOccurrences(memes, findMemes(group, text) || []); }
        catch { memesAvailable = false; }
      }
    }
    for (const [totals, counts] of [[sentenceStats, sentences], [memeStats, memes]]) {
      for (const [field, count] of Object.entries(occurrences(counts))) totals[field] += count;
    }
  }
  return {
    groupActivity: { windowMinutes: 5, samples, before, after, difference: samples ? after - before : null,
      relativeChange: before ? round((after - before) / before) : null },
    repetition: { periodDays: 7, replySamples,
      sentences: { ...sentenceStats, rate: measure(sentenceStats.repeats, sentenceStats.mentions).rate },
      memes: memesAvailable ? { ...memeStats, rate: measure(memeStats.repeats, memeStats.mentions).rate, source: "group-slang" } : null },
  };
}

export function impressionSnapshot(distribution) {
  if (!distribution) return null;
  const count = (key) => Number.isSafeInteger(distribution[key]) && distribution[key] > 0 ? distribution[key] : 0;
  return { total: ["avoid", "annoyed", "cool", "normal", "good"].reduce((sum, key) => sum + count(key), 0),
    severe: count("annoyed") + count("avoid") };
}

export function impressionDrift(current, baseline, config) {
  const custom = config?.ext?.["kirino-chat"]?.fidelityImpressionDrift;
  const minMembers = Number.isInteger(custom?.minMembers) && custom.minMembers > 0 ? custom.minMembers : 20;
  const minIncrease = Number.isInteger(custom?.minIncrease) && custom.minIncrease > 0 ? custom.minIncrease : 5;
  const minRateDelta = Number.isFinite(custom?.minRateDelta) && custom.minRateDelta > 0 && custom.minRateDelta <= 1 ? custom.minRateDelta : 0.15;
  const compared = Boolean(current?.total >= minMembers && baseline?.total >= minMembers);
  const severeIncrease = compared ? current.severe - baseline.severe : null;
  const delta = compared ? current.severe / current.total - baseline.severe / baseline.total : null;
  return { compared, current: current || null, baseline: baseline || null, severeIncrease,
    rateDelta: delta === null ? null : round(delta),
    alert: compared && severeIncrease >= minIncrease && delta >= minRateDelta - Number.EPSILON,
    thresholds: { minMembers, minIncrease, minRateDelta } };
}

export function summarizeCleaning(days, now) {
  const low = beijingDay(now - 6 * DAY), high = beijingDay(now);
  const total = () => ({ rounds: 0, changed: 0, possibleDamage: 0 });
  const byMode = Object.fromEntries(FIDELITY_MODES.map((mode) => [mode, total()]));
  for (const [day, modes] of Object.entries(days)) {
    if (day < low || day > high) continue;
    for (const mode of FIDELITY_MODES) {
      for (const key of Object.keys(byMode[mode])) byMode[mode][key] += modes?.[mode]?.[key] || 0;
    }
  }
  const summarize = ({ rounds, changed, possibleDamage }) => ({ rounds, changed, possibleDamage,
    cleaningRate: measure(changed, rounds).rate, possibleDamageRate: measure(possibleDamage, changed).rate });
  const all = Object.values(byMode).reduce((sum, mode) => ({
    rounds: sum.rounds + mode.rounds, changed: sum.changed + mode.changed, possibleDamage: sum.possibleDamage + mode.possibleDamage,
  }), total());
  return { periodDays: 7, ...summarize(all), byMode: Object.fromEntries(FIDELITY_MODES.map((mode) => [mode, summarize(byMode[mode])])) };
}
