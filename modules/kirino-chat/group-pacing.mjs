import { DAY, groupScope, qqId, readObject, saveObject } from "./memory-scope.mjs";
import { beijingDay } from "./profile-learner.mjs";

const PERIOD_DAYS = 7;
const MIN_SAMPLES = 30;
const TARGET = 0.20;
const metrics = ["firstReplyMs", "textChars", "expression", "voice"];
const empty = () => ({ count: 0, firstReplyMs: 0, textChars: 0, expression: 0, voice: 0 });

export const groupPacingEnabled = (config) => config?.ext?.["kirino-chat"]?.groupPacingEnabled === true;

function activeDays(days, time) {
  const first = beijingDay(time - (PERIOD_DAYS - 1) * DAY);
  const last = beijingDay(time);
  return Object.entries(days).filter(([day]) => /^\d{4}-\d{2}-\d{2}$/.test(day) && day >= first && day <= last);
}

export function summarizeGroupPacing(days, time) {
  const totals = { owner: empty(), member: empty() };
  for (const [, day] of activeDays(days, time)) {
    for (const role of ["owner", "member"]) {
      for (const field of Object.keys(totals[role])) {
        const value = day?.[role]?.[field];
        if (Number.isFinite(value) && value >= 0) totals[role][field] += value;
      }
    }
  }
  const ready = totals.owner.count >= MIN_SAMPLES && totals.member.count >= MIN_SAMPLES;
  const round = (value) => Number(value.toFixed(4));
  const measures = {};
  for (const key of metrics) {
    const owner = totals.owner.count ? totals.owner[key] / totals.owner.count : null;
    const member = totals.member.count ? totals.member[key] / totals.member.count : null;
    const gap = ready && member > 0 ? Math.abs(owner - member) / member : null;
    measures[key] = {
      owner: owner === null ? null : round(owner), member: member === null ? null : round(member),
      relativeGap: gap === null ? (ready && owner === 0 && member === 0 ? 0 : null) : round(gap),
      withinTarget: !ready ? null : member === 0 ? owner === 0 : gap <= TARGET + Number.EPSILON,
    };
  }
  return { periodDays: PERIOD_DAYS, minSamplesPerRole: MIN_SAMPLES, target: TARGET, compared: ready,
    ownerSamples: totals.owner.count, memberSamples: totals.member.count, measures };
}

export function registerGroupPacing(api, now = Date.now) {
  const file = api.dataDir("group-pacing.json");
  let days = readObject(file, {});
  let dirty = false;
  function flush() {
    const active = activeDays(days, now());
    if (!dirty && active.length === Object.keys(days).length) return;
    try {
      const current = Object.fromEntries(active);
      saveObject(file, current);
      days = current;
      dirty = false;
    } catch {
      api.log?.warn?.("[group-pacing] 群聊节奏统计未落盘");
    }
  }
  api.every(60_000, flush, "保存群聊节奏统计");
  api.onDispose(flush);
  api.on("activity", (event) => {
    const cfg = api.config();
    const owner = qqId(cfg.ownerQQ);
    const group = groupScope(event?.chatId);
    const pace = event?.groupPacing;
    const triggers = event?.groupTurn?.triggers;
    if (!groupPacingEnabled(cfg) || !owner || !group || event.kind !== "out" || !event.confirmed ||
        !pace || pace.ambiguous || event.groupTurn?.singleSpeaker !== true || !Array.isArray(triggers) || !triggers.length) return;
    const uid = qqId(triggers[0]?.uid);
    if (!uid || triggers.some((row) => qqId(row?.uid) !== uid || !row?.mid || String(row.mid) === "0" ||
        !Number.isFinite(row.t))) return;
    const start = Math.min(...triggers.map((row) => row.t));
    if (!Number.isFinite(pace.firstAt) || pace.firstAt < start || !Number.isSafeInteger(pace.textChars) || pace.textChars < 0 ||
        typeof pace.voice !== "boolean" || typeof pace.expression !== "boolean") return;
    const day = beijingDay(pace.firstAt);
    const bucket = days[day] ??= { owner: empty(), member: empty() };
    const row = bucket[uid === owner ? "owner" : "member"];
    row.count++;
    row.firstReplyMs += pace.firstAt - start;
    row.textChars += pace.textChars;
    row.expression += Number(pace.expression);
    row.voice += Number(pace.voice);
    dirty = true;
  });
  return () => groupPacingEnabled(api.config()) ? summarizeGroupPacing(days, now()) : null;
}
