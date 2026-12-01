import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { LANDMINE_RE, APOLOGY_RE, EFFORT_PRAISE_RE, REAL_HELP_RE } from "./emotion.mjs";
import { DAY, readObject, saveObject } from "./memory-scope.mjs";
import { beijingDay } from "./profile-learner.mjs";
import { aurabotPath } from "./runtime.mjs";
import { inTimeWindow, timeWindows } from "./time-windows.mjs";

const WEEK = 7 * DAY;
const MAX_GAP = 2 * 60_000;
const QUESTION = /[？?]|为什么|怎么|什么|能不能|可不可以|吗[。！!]?$/u;
const BRISTLE = /^(?:……\s*)?(?:哈[？！?！]|啧|切|烦|少来|问这个干嘛|关我什么事|你还敢)/u;
const REFUSAL = /不想|不去|不答|才不|不行|没看|不知道|懒得|关我什么事/u;
const BRUSH_OFF = /^(?:……\s*)?(?:嗯+|哦+|随便|不知道|没看|懒得|就那样|你自己看)(?:[。！？?!\s]|$)/u;

function measure(numerator, denominator) {
  return { numerator, denominator, rate: denominator ? Number((numerator / denominator).toFixed(3)) : null };
}

export function buildFidelityReview(rows, now = Date.now(), random = Math.random, windows = timeWindows()) {
  const pending = new Map();
  const tails = new Map();
  const sample = [];
  let questions = 0, timed = 0, instantLong = 0;
  const tailTotals = [0, 0, 0];
  const tailHits = [0, 0, 0];
  for (const row of rows.filter((item) => item.t >= now - WEEK && item.t <= now && !item.forgottenAt).sort((a, b) => a.t - b.t)) {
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
    pending.delete(chat);
    if (state.size !== 1 || row.via) continue;
    const [[uid, incoming]] = state;
    if (row.t - incoming.t > MAX_GAP) continue;
    const clock = new Date(incoming.t + 8 * 3600_000);
    const hour = clock.getUTCHours();
    const school = clock.getUTCDay() >= 1 && clock.getUTCDay() <= 5 && hour >= 8 && hour < 12;
    if (school || inTimeWindow(hour, windows.deepSleep)) {
      timed++;
      if (row.t - incoming.t <= 2000 && [...text.replace(/\s/g, "")].length > 40) instantLong++;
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
    instantLong: measure(instantLong, timed),
    sampleSize: sample.length,
    refusals: measure(sample.filter((item) => item[0]).length, sample.length),
    brushOffs: measure(sample.filter((item) => item[1]).length, sample.length),
    counterQuestions: measure(sample.filter((item) => item[2]).length, sample.length),
    emotionTail: tailTotals.map((total, i) => measure(tailHits[i], total)),
  };
}

export function readWeek(chatlog, now) {
  const rows = [];
  for (let i = 7; i >= 0; i--) {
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

export function registerFidelityReview(api) {
  const file = api.dataDir("fidelity-weekly.json");
  let report = readObject(file, null);
  function refresh() {
    const now = Date.now();
    if (report?.generatedAt > now - WEEK) return;
    try {
      const result = buildFidelityReview(readWeek(aurabotPath(api, "chatlog"), now), now, Math.random, timeWindows(api.config()));
      saveObject(file, result);
      report = result;
    } catch {
      api.log.warn("[fidelity] 周度统计未更新");
    }
  }
  api.later(1000, refresh);
  api.every(30 * 60_000, refresh, "真人感每周三查");
  api.route("/fidelity/status", () => ({ ok: true, report }));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const root = process.argv[2];
  if (!root) throw new Error("用法: node fidelity-review.mjs AURABOT_DATA_DIR");
  const now = Date.now();
  const config = readObject(join(root, "config.json"), {});
  const report = buildFidelityReview(readWeek(join(root, "chatlog"), now), now, Math.random, timeWindows(config));
  saveObject(join(root, "modules-data/kirino-chat/fidelity-weekly.json"), report);
  console.log(JSON.stringify(report, null, 2));
}
