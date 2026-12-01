import { readFileSync } from "node:fs";
import { saveObject } from "./memory-scope.mjs";

const MODULE = "kirino-chat";
const RULES = {
  voiceReplies: {
    private: { normalChance: [0.20, 0, 1], highEmotionChance: [0.40, 0, 1], cooldownSec: [120, 0], dailyMax: [10, 0, Infinity, true] },
    group: { normalChance: [0.10, 0, 1], highEmotionChance: [0.20, 0, 1], cooldownSec: [240, 0], dailyMax: [5, 0, Infinity, true] },
  },
  stickerReplies: { normalChance: [0.22, 0, 1], highEmotionChance: [0.38, 0, 1], cooldownSec: [45, 0] },
  impressionDeltas: {
    spam: [-8, -20, 0], night: [-10, -20, 0], repeat: [-6, -20, 0], doublesDown: [-12, -20, 0], hurry: [-5, -20, 0],
    help: [10, 0, 20], praise: [4, 0, 20], apology: [8, 0, 20], normal: [2, 0, 20],
  },
};
const AUDIT_LIMIT = 100;
const SOURCES = new Set(["startup", "host-config", "update", "rollback"]);
const isObject = (value) => value && typeof value === "object" && !Array.isArray(value);
const enabled = (config) => config?.ext?.[MODULE]?.experienceSettingsEnabled !== false;
const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);

export function experienceValues(config) {
  return {
    voiceReplies: { private: voiceReplySettings(config, "private"), group: voiceReplySettings(config, "group") },
    stickerReplies: stickerReplySettings(config),
    impressionDeltas: impressionDeltaSettings(config),
  };
}

function numericValues(rules, raw, strict = false) {
  if (Array.isArray(rules)) {
    const [fallback, min, max = Infinity, integer = false] = rules;
    if (strict && (!Number.isFinite(raw) || raw < min || raw > max || (integer && !Number.isInteger(raw)))) throw new Error("invalid value");
    const value = Number.isFinite(raw) ? Math.min(max, Math.max(min, raw)) : fallback;
    return integer ? Math.floor(value) : value;
  }
  if (strict && (!isObject(raw) || Object.keys(raw).some((key) => !Object.hasOwn(rules, key)))) throw new Error("invalid group");
  const entries = Object.entries(rules).filter(([key]) => !strict || Object.hasOwn(raw, key));
  return Object.fromEntries(entries.map(([key, child]) => [key, numericValues(child, raw?.[key], strict)]));
}

export function voiceReplySettings(config, kind) {
  return numericValues(RULES.voiceReplies[kind], config?.ext?.[MODULE]?.voiceReplies?.[kind]);
}

export function stickerReplySettings(config) {
  return numericValues(RULES.stickerReplies, enabled(config) ? config?.ext?.[MODULE]?.stickerReplies : undefined);
}

export function impressionDeltaSettings(config) {
  return numericValues(RULES.impressionDeltas, enabled(config) ? config?.ext?.[MODULE]?.impressionDeltas : undefined);
}

function readAudit(file) {
  let row;
  try { row = JSON.parse(readFileSync(file, "utf8")); }
  catch (error) {
    if (error.code === "ENOENT") return undefined;
    throw error;
  }
  function full(raw) {
    const value = numericValues(RULES, raw, true);
    if (!equal(numericValues(RULES, value), value)) throw new Error("incomplete audit");
    return value;
  }
  if (!Array.isArray(row?.changes)) throw new Error("missing audit history");
  const changes = row.changes.slice(-AUDIT_LIMIT).map(({ at, source, before, after }) => {
    if (!Number.isSafeInteger(at) || at < 0 || !SOURCES.has(source)) throw new Error("invalid audit entry");
    return { at, source, before: full(before), after: full(after) };
  });
  const current = full(row.current);
  if (changes.length && !equal(changes.at(-1).after, current)) throw new Error("audit does not match baseline");
  return { current, changes };
}

function mergePatch(base, patch) {
  const result = { ...base };
  for (const [key, value] of Object.entries(patch)) {
    result[key] = isObject(value) ? mergePatch(base?.[key], value) : value;
  }
  return result;
}

function withSettings(config, settings) {
  return { ...config, ext: { ...config.ext, [MODULE]: settings } };
}

function localRequest(req) {
  const headers = req?.headers || {};
  const local = ["::1", "127.0.0.1", "::ffff:127.0.0.1"].includes(req?.socket?.remoteAddress);
  return local && /^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d{1,5})?$/iu.test(headers.host || "") &&
    !["forwarded", "x-forwarded-for", "x-forwarded-host", "x-real-ip"].some((key) => Object.hasOwn(headers, key));
}

export function registerExperienceSettings(api, { now = Date.now } = {}) {
  const file = api.dataDir("experience-audit.json");
  let state = { current: experienceValues(api.config()), changes: [] };
  let persisted = false;
  let unreadable = false;
  let error = false;
  let source = "host-config";
  let eventResult;

  function failed(kind) {
    if (error !== kind) api.log?.warn?.("[experience] 审计不可用，继续使用上次有效参数");
    error = kind;
    return false;
  }

  function reconcile(config, reason) {
    if (unreadable) return false;
    const current = experienceValues(config);
    const same = equal(state.current, current);
    if (persisted && same) return true;
    const changes = same ? state.changes : [...state.changes, { at: now(), source: reason, before: state.current, after: current }].slice(-AUDIT_LIMIT);
    const next = { current, changes };
    try { saveObject(file, next); }
    catch { return failed("write"); }
    state = next;
    persisted = true;
    error = false;
    return true;
  }

  try {
    const saved = readAudit(file);
    if (saved) {
      state = saved;
      persisted = true;
    }
  } catch {
    unreadable = true;
    state.current = experienceValues();
    failed("read");
  }
  reconcile(api.config(), "startup");

  api.on("config", (config) => { eventResult = reconcile(config, source); });

  function status() {
    const last = state.changes.at(-1);
    return structuredClone({ ok: !error, enabled: enabled(api.config()), current: state.current,
      recentChanges: state.changes.slice(-20).reverse(),
      canRollback: Boolean(!error && last && last.source !== "rollback" && enabled(api.config())),
      pending: !equal(state.current, experienceValues(api.config())),
      ...(error && { auditError: error }),
    });
  }

  function setValues(patch, reason) {
    const before = api.config().ext?.[MODULE] || {};
    source = reason;
    eventResult = undefined;
    try {
      api.setConfig((config) => withSettings(config, mergePatch(config.ext?.[MODULE], patch)));
      if (eventResult ?? reconcile(api.config(), reason)) return true;
      api.setConfig((config) => {
        const restored = { ...config.ext?.[MODULE] };
        for (const key of Object.keys(patch)) {
          if (Object.hasOwn(before, key)) restored[key] = before[key];
          else delete restored[key];
        }
        return withSettings(config, restored);
      });
      return false;
    } catch {
      api.log?.warn?.("[experience] 宿主未完成保存体验配置");
      return false;
    } finally {
      source = "host-config";
    }
  }

  function deny(res, code, message) {
    const body = { ok: false, code, message };
    if (res && api.core?.http?.send) return api.core.http.send(res, code, body);
    return body;
  }

  api.route("/experience/status", (req, res) => {
    if (!localRequest(req)) return deny(res, 403, "仅接受本机回环请求");
    if (!["GET", "HEAD"].includes(req.method)) return deny(res, 405, "状态接口只接受 GET 或 HEAD");
    return status();
  });

  api.route("/experience/config", async (req, res) => {
    if (!localRequest(req) || req.headers?.origin || req.headers?.["sec-fetch-site"]) return deny(res, 403, "请从本机命令行操作");
    if (req.method !== "POST") return deny(res, 405, "修改接口只接受 POST");
    if (!/^application\/json(?:\s*;|$)/iu.test(req.headers?.["content-type"] || "")) return deny(res, 415, "请求体须为 JSON");
    let body;
    try { body = JSON.parse((await api.core.http.raw(req, 4096)).toString("utf8")); }
    catch { return deny(res, 400, "请求体无效或过长"); }
    if (!isObject(body) || Object.keys(body).length !== 1) return deny(res, 400, "只接受 patch 或 rollback");
    if (!enabled(api.config()) || unreadable) return deny(res, 503, "体验设置未启用或审计不可读");
    let patch;
    if (body.rollback === true) {
      const last = state.changes.at(-1);
      if (!last || last.source === "rollback") return deny(res, 409, "没有可回滚的变更");
      patch = last.before;
    } else {
      try { patch = numericValues(RULES, body.patch, true); }
      catch { return deny(res, 400, "参数键、类型或数值范围无效"); }
    }
    if (!setValues(patch, body.rollback === true ? "rollback" : "update")) return deny(res, 503, "变更未生效，请检查审计与配置写入状态");
    return status();
  });

  return { read: () => state.current };
}
