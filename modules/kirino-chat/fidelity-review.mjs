import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { LANDMINE_RE, APOLOGY_RE, EFFORT_PRAISE_RE, REAL_HELP_RE } from "./emotion.mjs";
import { DAY, readObject, saveObject } from "./memory-scope.mjs";
import { beijingDay } from "./profile-learner.mjs";
import { aurabotPath } from "./runtime.mjs";
import { inTimeWindow, timeWindows } from "./time-windows.mjs";
import { classifyOutboundMode } from "./outbound-mode.mjs";
import { buildGroupMetrics, FIDELITY_MODES, fidelityDailyEnabled, impressionDrift, impressionSnapshot, measure, replyTime, summarizeCleaning } from "./fidelity-metrics.mjs";

const WEEK = 7 * DAY;
const MAX_GAP = 2 * 60_000;
const QUESTION = /[？?]|为什么|怎么|什么|能不能|可不可以|吗[。！!]?$/u;
const BRISTLE = /^(?:……\s*)?(?:哈[？！?！]|啧|切|烦|少来|问这个干嘛|关我什么事|你还敢)/u;
const REFUSAL = /不想|不去|不答|才不|不行|没看|不知道|懒得|关我什么事/u;
const BRUSH_OFF = /^(?:……\s*)?(?:嗯+|哦+|随便|不知道|没看|懒得|就那样|你自己看)(?:[。！？?!\s]|$)/u;

export function buildFidelityReview(rows, now = Date.now(), random = Math.random, windows = timeWindows(), { findMemes, daily = true } = {}) {
  const pending = new Map();
  const tails = new Map();
  const sample = [];
  let questions = 0;
  const timing = { daily: [0, 0], serious: [0, 0] };
  const tailTotals = [0, 0, 0];
  const tailHits = [0, 0, 0];
  for (const row of rows.filter((item) => item && replyTime(item) >= now - WEEK && replyTime(item) <= now && !item.forgottenAt)
    .sort((a, b) => replyTime(a) - replyTime(b))) {
    const chat = String(row.chatId || "");
    const text = String(row.text || "").trim();
    if (!text || !/^(?:group|private):\d+$/.test(chat)) continue;
    const state = pending.get(chat) || new Map();
    if (row.who !== "bot") {
      if (!row.uid || row.kind === "seen") continue;
      const uid = String(row.uid);
      for (const [member, prev] of state) if (row.t - prev.t > MAX_GAP) state.delete(member);
      state.set(uid, { t: row.t, text });
      pending.set(chat, state);
      continue;
    }
    if (row.replyAudit && (row.replyAudit.complete === false || !Number.isFinite(row.replyAudit.firstAt) || !row.replyAudit.reactive)) continue;
    pending.delete(chat);
    if (state.size !== 1 || row.via) continue;
    const [[uid, incoming]] = state;
    const delivered = replyTime(row);
    const start = row.replyAudit?.receivedAt;
    const startedAt = Number.isFinite(start) && start <= incoming.t && start >= delivered - MAX_GAP ? start : incoming.t;
    const elapsed = delivered - startedAt;
    if (elapsed > MAX_GAP || elapsed < 0) continue;
    const clock = new Date(startedAt + 8 * 3600_000);
    const hour = clock.getUTCHours();
    const school = clock.getUTCDay() >= 1 && clock.getUTCDay() <= 5 && hour >= 8 && hour < 12;
    const mode = FIDELITY_MODES.includes(row.replyAudit?.mode) ? row.replyAudit.mode : classifyOutboundMode(incoming.text, text);
    const bucket = daily ? timing[mode] : timing.daily;
    if (bucket && (school || inTimeWindow(hour, windows.deepSleep))) {
      bucket[1]++;
      const chars = Number.isSafeInteger(row.replyAudit?.textChars) ? row.replyAudit.textChars : [...text.replace(/\s/g, "")].length;
      if (elapsed <= 2000 && chars > 40) bucket[0]++;
    }
    if (QUESTION.test(incoming.text)) {
      questions++;
      const item = [REFUSAL.test(text), BRUSH_OFF.test(text), QUESTION.test(text)];
      if (sample.length < 30) sample.push(item);
      else {
        const slot = Math.floor(random() * questions);
        if (slot < 30) sample[slot] = item;
      }
    }
    const key = chat + ":" + uid;
    if (APOLOGY_RE.test(incoming.text) || EFFORT_PRAISE_RE.test(incoming.text) || REAL_HELP_RE.test(incoming.text)) {
      tails.delete(key);
    } else if (LANDMINE_RE.test(incoming.text)) {
      tails.set(key, { count: 0, expires: incoming.t + 6 * 3600_000 });
    } else {
      const tail = tails.get(key);
      if (!tail) continue;
      if (tail.expires <= incoming.t) { tails.delete(key); continue; }
      const i = tail.count++;
      tailTotals[i]++;
      if ([...text].length <= 28 && BRISTLE.test(text)) tailHits[i]++;
      if (tail.count >= 3) tails.delete(key);
    }
  }
  return {
    generatedAt: now, periodDays: 7,
    instantLong: measure(timing.daily[0] + timing.serious[0], timing.daily[1] + timing.serious[1]),
    ...(daily ? { instantLongByMode: { daily: measure(...timing.daily), serious: measure(...timing.serious) },
      ...buildGroupMetrics(rows, now, findMemes) } : {}),
    sampleSize: sample.length,
    refusals: measure(sample.filter((item) => item[0]).length, sample.length),
    brushOffs: measure(sample.filter((item) => item[1]).length, sample.length),
    counterQuestions: measure(sample.filter((item) => item[2]).length, sample.length),
    emotionTail: tailTotals.map((total, i) => measure(tailHits[i], total)),
  };
}

export function readWeek(chatlog, now) {
  const rows = [];
  for (let i = 8; i >= -1; i--) {
    const name = beijingDay(now - i * DAY);
    let data;
    try { data = readFileSync(join(chatlog, name + ".jsonl"), "utf8"); }
    catch (error) { if (error.code === "ENOENT") continue; throw error; }
    for (const line of data.split("\n")) {
      if (line) try { rows.push(JSON.parse(line)); } catch {}
    }
  }
  return rows;
}

export function registerFidelityReview(api, { now = Date.now, random = Math.random, findMemes, getImpression } = {}) {
  const weeklyFile = api.dataDir("fidelity-weekly.json");
  const dailyFile = api.dataDir("fidelity-daily.json");
  const metricsFile = api.dataDir("fidelity-metrics.json");
  let weekly = readObject(weeklyFile, null);
  let daily = readObject(dailyFile, null);
  let metrics = readObject(metricsFile, {});
  metrics = { cleaning: metrics.cleaning || {}, impression: metrics.impression || {}, alertedOn: metrics.alertedOn || "" };
  let dirty = false;

  function prune(days, at) {
    const earliest = beijingDay(at - 7 * DAY);
    return Object.fromEntries(Object.entries(days).filter(([day]) => day >= earliest && day <= beijingDay(at)));
  }

  function persist(at = now()) {
    if (!dirty) return true;
    try {
      const current = { ...metrics, cleaning: prune(metrics.cleaning, at), impression: prune(metrics.impression, at) };
      saveObject(metricsFile, current);
      metrics = current;
      dirty = false;
      return true;
    } catch {
      api.log?.warn?.("[fidelity] 指标未落盘");
      return false;
    }
  }

  function noteCleaning(mode, { changed, possibleDamage }, at = now()) {
    if (!fidelityDailyEnabled(api.config()) || !FIDELITY_MODES.includes(mode)) return;
    const day = metrics.cleaning[beijingDay(at)] ||= {};
    const row = day[mode] ||= { rounds: 0, changed: 0, possibleDamage: 0 };
    row.rounds++;
    if (changed) row.changed++;
    if (changed && possibleDamage) row.possibleDamage++;
    dirty = true;
  }

  function readDrift(at, config) {
    const day = beijingDay(at), previousDay = beijingDay(at - DAY);
    return { day, previousDay, ...impressionDrift(metrics.impression[day], metrics.impression[previousDay], config) };
  }

  function tickImpression(at, config) {
    const day = beijingDay(at);
    const snapshot = impressionSnapshot(getImpression?.(at));
    const previous = metrics.impression[day];
    if (snapshot && (previous?.total !== snapshot.total || previous?.severe !== snapshot.severe)) {
      metrics.impression[day] = snapshot;
      dirty = true;
    }
    const drift = readDrift(at, config);
    const alert = drift.alert && metrics.alertedOn !== day;
    if (alert) {
      metrics.alertedOn = day;
      dirty = true;
      api.log?.warn?.(`[fidelity] 印象分漂移：厌烦或回避新增 ${drift.severeIncrease}，占比上升 ${(drift.rateDelta * 100).toFixed(1)} 个百分点`);
    }
  }

  function refresh() {
    const at = now();
    const config = api.config();
    const useDaily = fidelityDailyEnabled(config);
    try {
      if (useDaily) {
        try { tickImpression(at, config); }
        catch { api.log?.warn?.("[fidelity] 印象分采样未更新"); }
        persist(at);
        if (daily?.reportDay === beijingDay(at)) return;
      } else if (weekly?.generatedAt > at - WEEK) return;
      const result = buildFidelityReview(readWeek(aurabotPath(api, "chatlog"), at), at, random, timeWindows(config), { findMemes, daily: useDaily });
      if (useDaily) {
        const next = { ...result, cadence: "daily", reportDay: beijingDay(at) };
        saveObject(dailyFile, next);
        daily = next;
      } else {
        saveObject(weeklyFile, result);
        weekly = result;
      }
    } catch {
      api.log?.warn?.("[fidelity] 报告未更新");
    }
  }
  api.later(1000, refresh);
  api.every(60_000, refresh, "真人感日报与印象分漂移");
  api.onDispose?.(() => persist());
  api.route("/fidelity/status", () => {
    const config = api.config();
    if (!fidelityDailyEnabled(config)) return { ok: true, report: weekly };
    const at = now();
    return { ok: true, report: daily ? { ...daily, outboundCleaning: summarizeCleaning(metrics.cleaning, at),
      impressionDrift: readDrift(at, config) } : weekly };
  });
  return { noteCleaning };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const root = process.argv[2];
  if (!root) throw new Error("用法: node fidelity-review.mjs AURABOT_DATA_DIR");
  const now = Date.now();
  const config = readObject(join(root, "config.json"), {});
  const daily = fidelityDailyEnabled(config);
  const data = buildFidelityReview(readWeek(join(root, "chatlog"), now), now, Math.random, timeWindows(config), { daily });
  const report = daily ? { ...data, cadence: "daily", reportDay: beijingDay(now) } : data;
  saveObject(join(root, "modules-data/kirino-chat", daily ? "fidelity-daily.json" : "fidelity-weekly.json"), report);
  console.log(JSON.stringify(report, null, 2));
}
