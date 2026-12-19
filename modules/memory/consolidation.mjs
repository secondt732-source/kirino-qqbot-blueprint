// The host consumes one shared budget, including gist compression. Schedule
// extraction independently without modifying its transactions or checkpoints.
import { AsyncLocalStorage } from "node:async_hooks";

const DAY = 86400_000;
const dateOf = ms => new Date(ms + 8 * 3600_000).toISOString().slice(0, 10);

export function planDays(days, time, historyFirst = false) {
  const today = dateOf(time), yesterday = dateOf(time - DAY);
  const recent = [today, yesterday].filter(d => days.includes(d));
  const history = days.filter(d => d < yesterday).sort();
  return historyFirst ? [...history, ...recent] : [...recent, ...history];
}

export function consolidationAdapter(api, storage, now = Date.now) {
  const hub = api.core?.hub;
  const active = new AsyncLocalStorage();
  const enabled = () => api.config().ext?.["memory"]?.prioritizeRecent === true;
  const scopedHub = hub && Object.create(hub, {
    chatLogDays: { value() {
      const scope = active.getStore();
      const days = hub.chatLogDays();
      return scope ? planDays(days, scope.at, scope.historyFirst) : days;
    } },
  });
  const core = hub ? Object.create(api.core, { hub: { value: scopedHub } }) : api.core;
  function budget() {
    const at = now();
    const state = storage.load();
    const used = row => row?.day === dateOf(at) ? row.count : 0;
    const processed = Object.keys(state.processed || {}).sort();
    return {
      day: dateOf(at), used: used(state.extractBatches), gistUsed: used(state.gistBatches),
      limit: api.config().memory.extractDailyBatches ?? 24,
      latestStartedDay: processed.at(-1) ?? null,
      daysWithCheckpoint: processed.length,
    };
  }
  async function run(memory, historyFirst) {
    if (!enabled()) return memory.consolidate({ includeToday: true });
    const before = budget();
    if (before.used >= before.limit) return { ok: true, budgetExhausted: true, deferred: true };
    return active.run({ at: now(), historyFirst }, () => memory.consolidate({ includeToday: true }));
  }
  return { core, run, budget, enabled, extracting: () => Boolean(active.getStore()) };
}
