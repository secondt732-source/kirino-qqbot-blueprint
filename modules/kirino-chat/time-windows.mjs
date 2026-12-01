import { DAY, memberScope } from "./memory-scope.mjs";

const HOUR = 3_600_000;
const BEIJING_OFFSET = 8 * HOUR;
const DEFAULT_WINDOWS = Object.freeze({ quiet: Object.freeze([23, 8]), noDelay: Object.freeze([0, 2]), deepSleep: Object.freeze([2, 6]) });
const SLEEP_NOTE = "昨晚睡着了……";

function validWindow(window) {
  return Array.isArray(window) && window.length === 2 && window.every((hour) => Number.isInteger(hour) && hour >= 0 && hour < 24);
}

export function timeWindows(config, groupId) {
  const custom = config?.ext?.["kirino-chat"]?.timeWindows;
  const groupQuiet = config?.group?.overrides?.[groupId]?.quietHours;
  const quiet = [groupQuiet, custom?.quiet, config?.group?.quietHours].find(validWindow) ?? DEFAULT_WINDOWS.quiet;
  return {
    quiet,
    noDelay: validWindow(custom?.noDelay) ? custom.noDelay : DEFAULT_WINDOWS.noDelay,
    deepSleep: validWindow(custom?.deepSleep) ? custom.deepSleep : DEFAULT_WINDOWS.deepSleep,
  };
}

export function beijingHour(time) {
  return new Date(time + BEIJING_OFFSET).getUTCHours();
}

export function inTimeWindow(hour, window) {
  if (!validWindow(window)) return false;
  const [start, end] = window;
  return start <= end ? hour >= start && hour < end : hour >= start || hour < end;
}

export function deepSleepBehaviorEnabled(config) {
  return config?.ext?.["kirino-chat"]?.deepSleepBehaviorEnabled === true;
}

function skipChance(config) {
  const chance = config?.ext?.["kirino-chat"]?.deepSleepSkipChance;
  return Number.isFinite(chance) ? Math.max(0, Math.min(1, chance)) : 0.30;
}

export function registerTimeWindows(api, { clock = Date.now, random = Math.random } = {}) {
  const pending = new Map();
  const stats = { skippedPrivate: 0, skippedGroup: 0, noted: 0 };

  function sweep(at) {
    for (const [scope, row] of pending) if (at >= row.wakeAt + DAY) pending.delete(scope);
  }

  function skip(msg, at) {
    const cfg = api.config();
    if (!deepSleepBehaviorEnabled(cfg) || msg.mentioned) return false;
    const scope = memberScope(msg.chatId, msg.userId, cfg.ownerQQ);
    if (!scope || scope === "private:owner") return false;
    const { deepSleep } = timeWindows(cfg);
    const hour = beijingHour(at);
    if (!inTimeWindow(hour, deepSleep) || random() >= skipChance(cfg)) return false;
    sweep(at);
    const hoursToWake = (deepSleep[1] - hour + 24) % 24;
    const wakeAt = Math.floor(at / HOUR) * HOUR + hoursToWake * HOUR;
    pending.set(scope, { at, wakeAt });
    stats[msg.kind === "group" ? "skippedGroup" : "skippedPrivate"]++;
    api.log?.info?.(`[timeWindows.deepSleep] 跳过一次${msg.kind === "group" ? "群聊" : "私聊"}回复`);
    return true;
  }

  // The host claims a skipped private message before it can enqueue a turn or emit input status.
  api.on("message", (msg) => msg?.kind === "private" && Number.isFinite(msg.timeWindowsAt) && skip(msg, msg.timeWindowsAt));
  api.on("group/decide", (decision, info) => {
    if (!decision?.reply || !info?.msg || !Number.isFinite(info.timeWindowsHour) || !skip(info.msg, info.now)) return decision;
    return { reply: false, mode: "none", reason: "timeWindows.deepSleep" };
  });

  function turnScope(chatId, turn) {
    if (turn?.source === "private-reply" && /^private:\d+$/.test(chatId)) return chatId;
    const uids = new Set(turn?.triggers?.map(({ uid }) => String(uid)));
    return uids.size === 1 ? memberScope(chatId, [...uids][0], api.config().ownerQQ) : "";
  }

  function pendingFor(chatId, turn) {
    const scope = turnScope(chatId, turn);
    const row = pending.get(scope);
    return row && turn.receivedAt > row.at && turn.receivedAt < row.wakeAt + DAY ? { scope, row } : null;
  }

  api.on("reply/items", (items, info) => {
    if (!deepSleepBehaviorEnabled(api.config()) || !Array.isArray(items) || items[0]?.kind !== "text") return items;
    const match = pendingFor(info?.chatId, info?.groupTurn);
    if (!match || info.groupTurn.receivedAt < match.row.wakeAt || clock() >= match.row.wakeAt + DAY) return items;
    if (inTimeWindow(beijingHour(clock()), timeWindows(api.config()).deepSleep)) return items;
    const first = items[0];
    if (first.replyTo && !info.groupTurn.triggers?.some(({ mid }) => String(mid) === String(first.replyTo))) return items;
    return [{ ...first, value: SLEEP_NOTE + first.value }, ...items.slice(1)];
  });

  api.on("activity", (event) => {
    if (event?.kind !== "out" || !event.confirmed) return;
    const match = pendingFor(event.chatId, event.groupTurn);
    if (!match) return;
    if (event.spoken?.startsWith(SLEEP_NOTE)) stats.noted++;
    pending.delete(match.scope);
  });

  api.every(30 * 60_000, () => sweep(clock()), "清理深睡回复临时状态");
  api.route("/time-windows/status", () => {
    const cfg = api.config();
    return { ok: true, timeWindows: timeWindows(cfg), deepSleepBehaviorEnabled: deepSleepBehaviorEnabled(cfg), deepSleepSkipChance: skipChance(cfg), ...stats };
  });
  api.log?.info?.(`[timeWindows] ${JSON.stringify(timeWindows(api.config()))}`);
  return {
    groupQuiet(groupId, now) {
      return { quietHours: timeWindows(api.config(), groupId).quiet, hour: beijingHour(now) };
    },
  };
}
