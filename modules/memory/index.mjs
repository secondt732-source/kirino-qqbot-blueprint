// Reuse Aurabot's supported builtin-module replacement and storage interfaces.
import { readFileSync } from "node:fs";
import { consolidationAdapter } from "./consolidation.mjs";
import { legacyArchive } from "./legacy-archive.mjs";

const { version } = JSON.parse(readFileSync(new URL("./module.json", import.meta.url), "utf8"));
const ignored = () => () => {};

function managerOnly(api, read) {
  return (req, res) => {
    const remote = req?.socket?.remoteAddress;
    const local = ["::1", "127.0.0.1", "::ffff:127.0.0.1"].includes(remote);
    const forwarded = ["forwarded", "x-forwarded-for", "x-real-ip"].some((name) => Object.hasOwn(req?.headers || {}, name));
    const host = req?.headers?.host;
    const localHost = !host || /^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d{1,5})?$/i.test(host);
    const code = !local || !localHost || forwarded ? 403 : req.method && !["GET", "HEAD"].includes(req.method) ? 405 : null;
    if (!code) return read();
    const response = { ok: false, code, message: code === 403 ? "请从管理端 SSH 隧道访问" : "状态接口只接受 GET 或 HEAD" };
    if (res && api.core?.http?.send) return api.core.http.send(res, code, response);
    return response;
  };
}

function readOverview(api, scopes) {
  const chat = api.use("kirino-chat");
  const perception = api.use("kirino-perception");
  const ambient = api.use("kirino-ambient");
  const systems = chat?.registrationStatus?.() || {};
  const perceptionSystems = perception?.registrationStatus?.() || {};
  const ambientSystems = ambient?.registrationStatus?.() || {};
  const status = (path) => {
    try { return chat?.readStatus?.(path) || {}; }
    catch { return { ok: false }; }
  };
  const allOk = (map) => Object.values(map).every((item) => item.status === "ok");
  const bond = status("/bond/status");
  const deai = status("/deai/status");
  const behavior = status("/behavior/status");
  const lore = status("/group-lore/status");
  const media = status("/media-guard/status");
  let daily;
  try { daily = api.use("group-daily")?.autoStatus?.(); }
  catch { daily = { ok: false }; }
  const profiles = scopes.profiles || {};
  const recall = scopes.metrics || null;
  const groupPacing = chat?.groupPacing?.() || null;
  const fidelity = status("/fidelity/status").report || null;
  const python = (result) => result ? { ok: result.ok, ...(result.error ? { error: result.error } : {}) } : null;
  const dailyResults = Array.isArray(daily?.state?.results) ? daily.state.results : [];
  return {
    ok: scopes.ok === true && allOk(systems) && allOk(perceptionSystems) && allOk(ambientSystems) &&
      bond.python?.ok === true && media.python?.ok === true && daily?.ok === true && scopes.legacy?.ok !== false,
    systems,
    perceptionSystems,
    ambientSystems,
    facts: scopes.counts || {},
    legacy: scopes.legacy || { inMain: null, archived: null, lastArchivedAt: null },
    lastDedupe: scopes.lastDedupe || null,
    nightly: {
      day: profiles.nightlyDay ?? null, lastRun: profiles.lastRun ?? null,
      successfulGroups: profiles.successfulGroups ?? null, failedGroups: profiles.failedGroups ?? null,
      attempts: profiles.attempts ?? null, errors: profiles.errors || {}, noEvidence: profiles.noEvidence ?? null,
      piiBlocked: profiles.piiBlocked ?? null, pendingPriority: profiles.pendingPriority ?? null,
    },
    recall,
    impression: status("/impression/status").distribution || null,
    fidelity: fidelity?.cadence === "daily" ? { ...fidelity, groupPacing, vectorFallback: recall ? {
      rounds: recall.lexicalFallbackRounds ?? null, eligibleRounds: recall.vectorEligibleRounds ?? null,
      rate: recall.vectorEligibleRounds ? recall.lexicalFallbackRate : null,
    } : null } : fidelity,
    groupPacing,
    bond: { ok: bond.ok === true, trackedUsers: bond.trackedUsers ?? null, python: python(bond.python) },
    deai: { ok: deai.ok === true, totalReplies: deai.totalReplies ?? null, rawBlacklistRatePercent: deai.rawBlacklistRatePercent ?? null, leakRatePercent: deai.leakRatePercent ?? null },
    behavior: { ok: behavior.ok === true, groupScopes: behavior.groupScopes ?? null },
    groupLore: { ok: lore.ok === true, groups: lore.groupsTracked ?? null },
    mediaGuard: { ok: media.ok === true, python: python(media.python) },
    groupDaily: {
      ok: daily?.ok === true, python: python(daily?.python),
      lastRunDate: daily?.state?.lastRunDate || null,
      archivedGroups: dailyResults.filter(({ action }) => action === "archived_only" || action === "archived+sent").length,
      failedGroups: dailyResults.filter(({ action }) => action === "failed" || action?.startsWith("error:")).length,
    },
  };
}

function readManualReview(file) {
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8"));
    if (!/^\d{4}-\d{2}-\d{2}$/.test(parsed?.day || "") || !Number.isSafeInteger(parsed.reviewed) ||
        parsed.reviewed < 1 || parsed.reviewed > 20) return { status: "insufficient" };
    const modes = {};
    for (const mode of ["daily", "serious"]) {
      const row = parsed.modes?.[mode] || {};
      const fields = ["reviewed", "inCharacter", "damaged", "flagged", "falsePositives", "missed"];
      if (fields.some((field) => !Number.isSafeInteger(row[field]) || row[field] < 0 || row[field] > parsed.reviewed) ||
          fields.slice(1).some((field) => row[field] > row.reviewed)) return { status: "invalid" };
      modes[mode] = Object.fromEntries(fields.map((field) => [field, row[field]]));
    }
    if (modes.daily.reviewed + modes.serious.reviewed !== parsed.reviewed) return { status: "invalid" };
    return { status: "ready", day: parsed.day, reviewed: parsed.reviewed, modes };
  } catch (error) {
    return { status: error.code === "ENOENT" ? "insufficient" : "invalid" };
  }
}

export default {
  id: "memory",
  name: "记忆（四层作用域）",
  version,
  api: 1,
  setup(api) {
    const builtin = api.lib("modules/memory/index.js").default;
    const storage = api.lib("features/memory-store.js").createMemoryStorage({ log: api.log });
    const archive = legacyArchive(api.dataDir("legacy-memory-archive.json"));
    const cycle = consolidationAdapter(api, storage);
    const memoryConfig = () => {
      const cfg = api.config();
      return { ...cfg, memory: { ...cfg.memory,
        // Keep original logs during catch-up, including the builtin cleanup tick.
        ...(cycle.extracting() || (cycle.enabled() && cfg.ext.memory.preserveLogs === true) ? { keepChatlogDays: -1 } : {}),
        crossContext: false, isolateMemberProfiles: true, mergeGroups: false } };
    };
    const memory = builtin.setup({
      ...api,
      core: cycle.core,
      config: memoryConfig,
      groupMemoryPrivacy: (...args) => api.use("kirino-chat")?.groupMemoryPrivacy?.(...args) || "",
      context: ignored,
      on: (event, fn) => event === "prompt" ? ignored() : api.on(event, fn),
      tool: (factory) => api.tool((where) => {
        const tools = factory(where);
        if (where?.chat?.kind !== "group" || api.config().ext?.["kirino-chat"]?.profileLearningV2Enabled !== true) return tools;
        return tools.filter((tool) => !["remember", "recall_memory", "lookup_person"].includes(tool.name));
      }),
    });
    api.onDispose(() => storage.close());
    const scopes = () => api.use("kirino-chat")?.memoryScopes?.() || { ok: false, message: "记忆打包器尚未就绪" };
    api.route("/memory/scopes", managerOnly(api, scopes));
    const chatCycleStatus = () => api.use("kirino-chat")?.readStatus?.("/memory-cycle/status") || {};
    const overview = () => {
      let data;
      try { data = scopes(); } catch { data = { ok: false }; }
      const result = readOverview(api, data);
      if (cycle.enabled()) result.consolidation = { ...cycle.budget(), ...chatCycleStatus() };
      return result;
    };
    api.route("/memory/overview", managerOnly(api, overview));
    api.route("/memory/runtime", managerOnly(api, () => {
      const { fidelity, groupPacing, ...health } = overview();
      return health;
    }));
    api.route("/memory/fidelity", managerOnly(api, () => {
      const { fidelity, groupPacing, impression, recall } = overview();
      const manualReview = readManualReview(api.dataDir("fidelity-manual.json"));
      return { ok: true, status: fidelity ? "ready" : "insufficient", fidelity, groupPacing, impression, recall, manualReview };
    }));

    function editScopedState(edit) {
      const state = storage.load();
      const result = edit(state);
      if (typeof result?.then === "function") throw new Error("记忆变更必须同步");
      if (result?.changed) {
        state.rev = (state.rev || 0) + 1;
        storage.save(state);
      }
      return result;
    }

    // Edits must remain synchronous between load/save. Bump the same revision used
    // by the host so the next recall sees deletions and changes to existing IDs.
    return Object.assign(memory, {
      scopedPack: true,
      consolidateScheduled: historyFirst => cycle.run(memory, historyFirst),
      consolidationBudget: cycle.budget,
      scopedState: () => storage.load(),
      editScopedState,
      legacyArchiveStatus() {
        try { return { ok: true, ...archive.status() }; }
        catch { return { ok: false, archived: null, lastArchivedAt: null }; }
      },
      archiveScopedFacts(select, now) {
        return editScopedState((state) => {
          const items = state.items || [];
          const selected = items.filter((item) => item.id !== undefined && item.id !== null && select(item));
          if (!selected.length) return { ok: true, removed: 0, changed: false };
          const record = archive.append(selected, now);
          const ids = new Set(selected.map(({ id }) => id));
          state.items = items.filter(({ id }) => !ids.has(id));
          state.memoryV2Maintenance = { ...state.memoryV2Maintenance, lastArchive: record.lastArchivedAt };
          return { ok: true, removed: selected.length, changed: true };
        });
      },
    });
  },
};
