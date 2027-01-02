// Pure offline guardrail tests for the four-layer memory isolation & persistence gateway.
// Uses synthetic data, mocked Aurabot host storage/lib, and isolated temp dirs (no network, no prod DB).
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import memoryModule from "../index.mjs";
import { planDays } from "../consolidation.mjs";
import { legacyArchive } from "../legacy-archive.mjs";

function makeHarness(t, options = {}) {
  const dir = mkdtempSync(join(tmpdir(), "kirino-mem-guard-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  let state = structuredClone(options.initialState || { rev: 1, items: [] });
  let saveCalls = 0;
  let closed = false;
  let capturedBuiltinApi = null;
  let promptHookRegistered = false;
  let toolFactory = null;
  const routes = new Map();
  const disposeHooks = [];

  const storage = {
    load: () => state,
    save: (next) => {
      saveCalls += 1;
      state = next;
    },
    close: () => {
      closed = true;
    },
  };

  const builtinMemory = {
    consolidate: async () => {
      const seenDays = capturedBuiltinApi.core.hub.chatLogDays();
      return { ok: true, incomplete: false, seenDays };
    },
  };

  const rawDays = options.days || ["2026-11-28", "2026-12-30", "2027-01-01", "2027-01-02"];
  const cfgRef = {
    current: options.config || {
      memory: { enabled: true, keepChatlogDays: 7, crossContext: true, isolateMemberProfiles: false, mergeGroups: true, extractDailyBatches: 4 },
      ext: { memory: { prioritizeRecent: true, preserveLogs: false }, "kirino-chat": { profileLearningV2Enabled: true } },
    },
  };

  const services = new Map(Object.entries(options.services || {}));
  const api = {
    log: { info() {}, warn() {}, error() {} },
    config: () => cfgRef.current,
    dataDir: (name) => join(dir, name),
    core: {
      hub: { chatLogDays: () => rawDays },
      http: { send: (res, code, body) => ({ sent: true, code, body }) },
    },
    use: (id) => services.get(id),
    route: (path, handler) => routes.set(path, handler),
    onDispose: (fn) => disposeHooks.push(fn),
    on: (event, fn) => {
      if (event === "prompt") promptHookRegistered = true;
      return () => {};
    },
    tool: (factory) => {
      toolFactory = factory;
    },
    lib: (id) => {
      if (id === "modules/memory/index.js") {
        return {
          default: {
            setup: (wrappedApi) => {
              capturedBuiltinApi = wrappedApi;
              wrappedApi.on("prompt", () => "should-be-swallowed");
              wrappedApi.tool(() => [
                { name: "remember" },
                { name: "recall_memory" },
                { name: "lookup_person" },
                { name: "safe_helper" },
              ]);
              return builtinMemory;
            },
          },
        };
      }
      if (id === "features/memory-store.js") {
        return { createMemoryStorage: () => storage };
      }
      throw new Error("unexpected lib: " + id);
    },
  };

  const exported = memoryModule.setup(api);
  return {
    dir,
    cfgRef,
    rawDays,
    routes,
    exported,
    dispose: () => disposeHooks.forEach((fn) => fn()),
    getState: () => state,
    getSaveCalls: () => saveCalls,
    isClosed: () => closed,
    getBuiltinApi: () => capturedBuiltinApi,
    wasPromptHookRegistered: () => promptHookRegistered,
    getToolFactory: () => toolFactory,
    setService: (id, svc) => services.set(id, svc),
  };
}

function makeReq({ remote = "127.0.0.1", host = "127.0.0.1:16190", method = "GET", headers = {} } = {}) {
  return { socket: { remoteAddress: remote }, method, headers: { host, ...headers } };
}

test("memory setup enforces hard isolation flags, swallows builtin prompt hook, and strips risky group tools", (t) => {
  const h = makeHarness(t);
  const effectiveCfg = h.getBuiltinApi().config();
  assert.equal(effectiveCfg.memory.crossContext, false);
  assert.equal(effectiveCfg.memory.isolateMemberProfiles, true);
  assert.equal(effectiveCfg.memory.mergeGroups, false);
  assert.equal(effectiveCfg.memory.keepChatlogDays, 7);
  assert.equal(h.wasPromptHookRegistered(), false);

  // When profileLearningV2Enabled is true, group chats must not expose raw builtin memory tools.
  const groupTools = h.getToolFactory()({ chat: { kind: "group" } }).map((x) => x.name);
  assert.deepEqual(groupTools, ["safe_helper"]);

  // Private chats still keep the tools.
  const privateTools = h.getToolFactory()({ chat: { kind: "private" } }).map((x) => x.name);
  assert.deepEqual(privateTools, ["remember", "recall_memory", "lookup_person", "safe_helper"]);

  // Disabling profileLearningV2Enabled restores group tool exposure.
  h.cfgRef.current.ext["kirino-chat"].profileLearningV2Enabled = false;
  const legacyGroupTools = h.getToolFactory()({ chat: { kind: "group" } }).map((x) => x.name);
  assert.equal(legacyGroupTools.length, 4);

  // Enabling preserveLogs keeps original logs indefinitely during catch-up.
  h.cfgRef.current.ext.memory.preserveLogs = true;
  assert.equal(h.getBuiltinApi().config().memory.keepChatlogDays, -1);

  h.dispose();
  assert.equal(h.isClosed(), true);
});

test("managerOnly blocks non-loopback, proxy headers, spoofed Host, and write methods on all memory routes", (t) => {
  const h = makeHarness(t, {
    services: {
      "kirino-chat": {
        memoryScopes: () => ({ ok: true, counts: { total: 0 } }),
        registrationStatus: () => ({ r: { status: "ok" } }),
        readStatus: (path) => {
          if (path === "/bond/status") return { ok: true, trackedUsers: 1, python: { ok: true } };
          if (path === "/media-guard/status") return { ok: true, python: { ok: true } };
          return { ok: true };
        },
      },
      "kirino-perception": { registrationStatus: () => ({ p: { status: "ok" } }) },
      "kirino-ambient": { registrationStatus: () => ({ a: { status: "ok" } }) },
      "group-daily": { autoStatus: () => ({ ok: true, python: { ok: true }, state: { results: [] } }) },
    },
  });

  for (const path of ["/memory/scopes", "/memory/overview", "/memory/runtime", "/memory/fidelity"]) {
    const handler = h.routes.get(path);
    assert.equal(typeof handler, "function", `missing route ${path}`);

    assert.equal(handler(makeReq({ remote: "127.0.0.1" }), null).ok, true, `${path} IPv4 loopback`);
    assert.equal(handler(makeReq({ remote: "::1", host: "[::1]:16190" }), null).ok, true, `${path} IPv6 loopback`);
    assert.equal(handler(makeReq({ remote: "::ffff:127.0.0.1", host: "localhost:16190" }), null).ok, true, `${path} v4-mapped loopback`);
    assert.equal(handler(makeReq({ remote: "127.0.0.1", method: "HEAD" }), null).ok, true, `${path} HEAD allowed`);

    assert.equal(handler(makeReq({ remote: "203.0.113.10" }), {}).code, 403, `${path} remote denied`);
    assert.equal(handler(makeReq({ host: "evil.example.com" }), {}).code, 403, `${path} spoofed host denied`);
    assert.equal(handler(makeReq({ headers: { "x-forwarded-for": "127.0.0.1" } }), {}).code, 403, `${path} XFF denied`);
    assert.equal(handler(makeReq({ headers: { "x-real-ip": "127.0.0.1" } }), {}).code, 403, `${path} X-Real-IP denied`);
    assert.equal(handler(makeReq({ headers: { forwarded: "for=127.0.0.1" } }), {}).code, 403, `${path} Forwarded denied`);
    assert.equal(handler(makeReq({ method: "POST" }), {}).code, 405, `${path} POST denied`);
    assert.equal(handler(makeReq({ method: "DELETE" }), {}).code, 405, `${path} DELETE denied`);
  }
});

test("editScopedState forbids async edits and bumps rev only on real mutations", (t) => {
  const h = makeHarness(t, { initialState: { rev: 5, items: [{ id: "1", text: "alpha" }] } });

  assert.throws(() => h.exported.editScopedState(async () => ({ changed: true })), /同步/);
  assert.equal(h.getState().rev, 5);
  assert.equal(h.getSaveCalls(), 0);

  const noop = h.exported.editScopedState(() => ({ ok: true, changed: false }));
  assert.equal(noop.ok, true);
  assert.equal(h.getState().rev, 5);
  assert.equal(h.getSaveCalls(), 0);

  h.exported.editScopedState((s) => {
    s.items.push({ id: "2", text: "beta" });
    return { changed: true };
  });
  assert.equal(h.getState().rev, 6);
  assert.equal(h.getSaveCalls(), 1);
});

test("archiveScopedFacts skips nullish ids, persists atomically, bumps rev, and resists corruption", (t) => {
  const h = makeHarness(t, {
    initialState: {
      rev: 10,
      items: [
        { id: "a", text: "legacy-1", scope: "legacy" },
        { id: null, text: "missing-id", scope: "legacy" },
        { text: "undef-id", scope: "legacy" },
        { id: "b", text: "keep-me", scope: "private:900000001" },
      ],
    },
  });

  const first = h.exported.archiveScopedFacts((item) => item.scope === "legacy", 1700000000000);
  assert.equal(first.ok, true);
  assert.equal(first.removed, 1);
  assert.equal(h.getState().rev, 11);
  assert.deepEqual(h.getState().items.map((x) => x.text), ["missing-id", "undef-id", "keep-me"]);
  assert.deepEqual(h.exported.legacyArchiveStatus(), { ok: true, archived: 1, lastArchivedAt: 1700000000000 });

  // Second run is a clean idempotent no-op.
  const second = h.exported.archiveScopedFacts((item) => item.scope === "legacy", 1700000005000);
  assert.equal(second.removed, 0);
  assert.equal(h.getState().rev, 11);
  assert.equal(h.getSaveCalls(), 1);

  const savedArchive = JSON.parse(readFileSync(join(h.dir, "legacy-memory-archive.json"), "utf8"));
  assert.equal(savedArchive.version, 1);
  assert.equal(savedArchive.entries.length, 1);

  // Corrupted archive file throws instead of silently wiping history.
  const badFile = join(h.dir, "corrupt-archive.json");
  writeFileSync(badFile, JSON.stringify({ version: 99, entries: [] }), "utf8");
  const bad = legacyArchive(badFile);
  assert.throws(() => bad.status(), /格式无效/);
});

test("readOverview fails closed when any subsystem or python dependency degrades, and manualReview rejects bad sums", (t) => {
  const h = makeHarness(t, {
    services: {
      "kirino-chat": {
        memoryScopes: () => ({ ok: true, counts: {} }),
        registrationStatus: () => ({ r: { status: "ok" } }),
        readStatus: (path) => {
          if (path === "/bond/status") return { ok: true, python: { ok: false, error: "pil_missing" } };
          if (path === "/media-guard/status") return { ok: true, python: { ok: true } };
          return { ok: true };
        },
      },
      "kirino-perception": { registrationStatus: () => ({ p: { status: "ok" } }) },
      "kirino-ambient": { registrationStatus: () => ({ a: { status: "ok" } }) },
      "group-daily": { autoStatus: () => ({ ok: true, state: { results: [] } }) },
    },
  });

  const overview = h.routes.get("/memory/overview")(makeReq(), null);
  assert.equal(overview.ok, false);
  assert.equal(overview.bond.python.ok, false);

  const fidelityRoute = h.routes.get("/memory/fidelity");
  assert.equal(fidelityRoute(makeReq(), null).manualReview.status, "insufficient");

  writeFileSync(
    join(h.dir, "fidelity-manual.json"),
    JSON.stringify({
      day: "2027-01-02",
      reviewed: 6,
      modes: {
        daily: { reviewed: 4, inCharacter: 4, damaged: 0, flagged: 0, falsePositives: 0, missed: 0 },
        serious: { reviewed: 1, inCharacter: 1, damaged: 0, flagged: 0, falsePositives: 0, missed: 0 },
      },
    }),
    "utf8",
  );
  assert.equal(fidelityRoute(makeReq(), null).manualReview.status, "invalid");

  writeFileSync(
    join(h.dir, "fidelity-manual.json"),
    JSON.stringify({
      day: "2027-01-02",
      reviewed: 5,
      modes: {
        daily: { reviewed: 4, inCharacter: 4, damaged: 0, flagged: 0, falsePositives: 0, missed: 0 },
        serious: { reviewed: 1, inCharacter: 1, damaged: 0, flagged: 0, falsePositives: 0, missed: 0 },
      },
    }),
    "utf8",
  );
  assert.equal(fidelityRoute(makeReq(), null).manualReview.status, "ready");
});

test("planDays and consolidationAdapter keep AsyncLocalStorage isolated and short-circuit on exhausted budget", async (t) => {
  const now = Date.parse("2027-01-02T12:00:00+08:00");
  const days = ["2026-11-28", "2026-12-30", "2027-01-01", "2027-01-02"];
  assert.deepEqual(planDays(days, now, false), ["2027-01-02", "2027-01-01", "2026-11-28", "2026-12-30"]);
  assert.deepEqual(planDays(days, now, true), ["2026-11-28", "2026-12-30", "2027-01-02", "2027-01-01"]);

  const h = makeHarness(t, {
    days,
    initialState: { rev: 1, items: [], extractBatches: { day: "2027-01-02", count: 4 } },
  });
  const deferred = await h.exported.consolidateScheduled(false);
  assert.equal(deferred.budgetExhausted, true);
  assert.equal(deferred.deferred, true);
  // Outside extraction, hub.chatLogDays() returns the untouched raw order.
  assert.deepEqual(h.getBuiltinApi().core.hub.chatLogDays(), days);
});
