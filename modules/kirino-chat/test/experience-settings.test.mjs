import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { registerBond } from "../bond.mjs";
import { registerCircadian } from "../circadian.mjs";
import { experienceValues, registerExperienceSettings } from "../experience-settings.mjs";
import { registerKirinoExpressions } from "../kirino-expressions.mjs";
import { registerVoiceReplies } from "../voice-replies.mjs";

const T0 = Date.parse("2026-12-01T12:30:00+08:00");
const MODULE = "kirino-chat";

function harness(t, settings = {}) {
  const dir = mkdtempSync(join(tmpdir(), "kirino-experience-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const root = join(dir, "modules-data", MODULE);
  mkdirSync(root, { recursive: true });
  let config = { ownerQQ: "300", voice: { enabled: true }, ext: { [MODULE]: { voiceTailMs: 400, ...settings },
    other: { privateFixture: "private-fixture" } } };
  let time = T0;
  let hooks, routes, experience;
  const logs = [];
  const file = join(root, "experience-audit.json");
  const api = {
    config: () => config, settings: () => ({ ...config.ext[MODULE], pythonBin: join(dir, "fixture-python") }),
    setConfig(update) {
      const before = config;
      config = update(config);
      for (const listener of hooks.get("config") || []) listener(config, before);
      return config;
    },
    dataDir: (...parts) => join(root, ...parts), isOwner: (uid) => uid === config.ownerQQ,
    on: (name, fn) => hooks.set(name, [...(hooks.get(name) || []), fn]), route: (name, fn) => routes.set(name, fn),
    context() {}, use() {}, every() {}, later() {}, rule() {}, onDispose() {},
    log: { info() {}, warn: (line) => logs.push(line) },
    core: { http: { raw: async (req, max) => {
      const bytes = Buffer.from(req.body ?? "");
      if (bytes.length > max) throw new Error("oversize");
      return bytes;
    } } },
  };
  function start() {
    hooks = new Map();
    routes = new Map();
    experience = registerExperienceSettings(api, { now: () => time });
    return experience;
  }
  start();

  function request(method, body, { headers, ip = "127.0.0.1", raw } = {}) {
    return { method, socket: { remoteAddress: ip }, headers: { host: "localhost:16190", "content-type": "application/json", ...headers },
      body: raw ?? JSON.stringify(body) };
  }
  return { api, dir, file, logs, start,
    read: () => experience.read(), audit: () => JSON.parse(readFileSync(file, "utf8")),
    get: (options) => routes.get("/experience/status")(request("GET", {}, options)),
    post: (body, options) => routes.get("/experience/config")(request("POST", body, options)),
    wrongMethod: () => routes.get("/experience/config")(request("GET", {})),
    clock: () => time, tick: (ms = 1) => { time += ms; }, hook: (name) => hooks.get(name).at(-1), route: (name) => routes.get(name),
    direct: (patch) => api.setConfig((cfg) => ({ ...cfg, ext: { ...cfg.ext, [MODULE]: { ...cfg.ext[MODULE], ...patch } } })),
  };
}

test("all three feature entry points use an audited change immediately and one-step rollback restores them", async (t) => {
  const f = harness(t, { voiceReplies: { private: { normalChance: 0 } } });
  const experience = { read: f.read };
  mkdirSync(join(f.dir, "stickers"));
  writeFileSync(join(f.dir, "stickers", "index.json"), JSON.stringify({ items: [{ file: "fixture.png", tags: ["微笑"] }] }));
  t.mock.method(Math, "random", () => 0.5);
  registerCircadian(f.api, null, { experience, clock: f.clock, random: () => 0.5 });
  const circadianPrompt = f.hook("prompt");
  registerKirinoExpressions(f.api, () => ({ tier: "L2" }), { experience, clock: f.clock, random: () => 0.24 });
  const decorate = f.hook("reply/items");
  registerVoiceReplies(f.api, { experience });
  const bond = registerBond(f.api, { experience });
  const cue = () => {
    const content = [{ type: "text", text: "今天风挺大" }];
    const chat = { kind: "private", chatId: "private:300", userId: "300" };
    return circadianPrompt(content, { chat, senderId: "300", queryText: content[0].text }).some(({ text }) => text.includes("【本轮可用语音"));
  };
  const sticker = () => decorate([{ kind: "text", value: "今天风挺大" }], { chatId: "group:401" }).some(({ kind }) => kind === "sticker");
  const score = (uid) => bond.applyImpression("group:401", uid, "normal", f.clock()).score;
  assert.equal(cue(), false);
  assert.equal(sticker(), false);
  assert.equal(score("221"), 52);
  f.tick();
  const updated = await f.post({ patch: { voiceReplies: { private: { normalChance: 1 } }, stickerReplies: { normalChance: 1 }, impressionDeltas: { normal: 4 } } });
  assert.equal(updated.ok, true);
  assert.equal(cue(), true);
  assert.equal(sticker(), true);
  assert.equal(score("222"), 54);
  assert.equal(f.route("/voice-replies/status")().private.normalChance, 1);
  assert.equal(f.api.config().ext[MODULE].voiceReplies.private.normalChance, 1);
  assert.equal(f.api.config().ext[MODULE].voiceTailMs, 400);
  const change = f.audit().changes[0];
  assert.deepEqual([change.at, change.source, change.before.impressionDeltas.normal, change.after.impressionDeltas.normal], [f.clock(), "update", 2, 4]);
  assert.doesNotMatch(JSON.stringify(f.audit()), /private-fixture|voiceTailMs|ownerQQ/u);
  f.tick();
  const restored = await f.post({ rollback: true });
  assert.deepEqual(restored.current, change.before);
  assert.equal(f.route("/voice-replies/status")().private.normalChance, 0);
  assert.equal(cue(), false);
  assert.equal(sticker(), false);
  assert.equal(score("223"), 52);
  assert.equal(f.audit().changes.at(-1).source, "rollback");
  assert.equal(f.api.config().ext.other.privateFixture, "private-fixture");
  assert.equal((await f.post({ rollback: true })).code, 409);
});

test("host saves and cold-start differences are audited once, and rollback survives a restart", async (t) => {
  const f = harness(t);
  assert.deepEqual(f.get().recentChanges, []);
  f.direct({ mentionOnly: true });
  assert.deepEqual(f.get().recentChanges, []);
  f.tick();
  f.direct({ stickerReplies: { cooldownSec: 90, normalChance: 0.5 } });
  assert.equal(f.read().stickerReplies.normalChance, 0.5);
  assert.equal(f.get().recentChanges[0].source, "host-config");
  f.start();
  assert.equal(f.get().recentChanges.length, 1);
  assert.equal(f.get().canRollback, true);
  f.api.config().ext[MODULE].stickerReplies = { cooldownSec: 30, normalChance: 0.1 };
  f.tick();
  f.start();
  assert.equal(f.get().recentChanges[0].source, "startup");
  assert.equal(f.read().stickerReplies.cooldownSec, 30);
  const restored = await f.post({ rollback: true });
  assert.equal(restored.current.stickerReplies.cooldownSec, 90);
  assert.equal(f.api.config().ext[MODULE].mentionOnly, true);
});

test("the example defaults match runtime and simultaneous requests preserve unrelated values", async (t) => {
  const example = JSON.parse(readFileSync(new URL("../../../config/config.example.json", import.meta.url), "utf8"));
  assert.deepEqual(experienceValues(example), experienceValues());
  const f = harness(t);
  const results = await Promise.all([
    f.post({ patch: { voiceReplies: { group: { normalChance: 0.3 } } } }),
    f.post({ patch: { voiceReplies: { group: { highEmotionChance: 0.7 } } } }),
  ]);
  assert(results.every(({ ok }) => ok));
  assert.deepEqual(f.read().voiceReplies.group, { normalChance: 0.3, highEmotionChance: 0.7, cooldownSec: 240, dailyMax: 5 });
  const [first, second] = f.audit().changes;
  assert.deepEqual(first.after, second.before);
  assert.deepEqual(second.after, f.read());
});

test("write failures leave the last audit checkpoint active and restore failed route edits in host config", async (t) => {
  const f = harness(t);
  const previous = f.read();
  mkdirSync(f.file + ".tmp");
  const failed = await f.post({ patch: { stickerReplies: { cooldownSec: 80 } } });
  assert.equal(failed.code, 503);
  assert.equal(f.api.config().ext[MODULE].stickerReplies, undefined);
  assert.deepEqual(f.read(), previous);
  f.direct({ stickerReplies: { cooldownSec: 70 } });
  assert.equal(f.get().pending, true);
  assert.equal(f.get().auditError, "write");
  assert.equal(f.read().stickerReplies.cooldownSec, 45);
  assert.deepEqual(f.audit().changes, []);
  rmSync(f.file + ".tmp", { recursive: true });
  f.direct({ stickerReplies: { cooldownSec: 70 } });
  assert.equal(f.get().pending, false);
  assert.equal(f.get().ok, true);
  assert.equal(f.read().stickerReplies.cooldownSec, 70);
  assert.equal(f.audit().changes.length, 1);
  assert.equal(f.audit().changes[0].after.stickerReplies.cooldownSec, 70);
});

test("invalid keys, methods, forwarded callers and untrusted origins cannot modify host settings", async (t) => {
  const f = harness(t);
  const patch = { patch: { stickerReplies: { normalChance: 0.6 } } };
  assert.equal(f.get({ ip: "192.0.2.10", headers: { "x-forwarded-for": "127.0.0.1" } }).code, 403);
  assert.equal(f.get({ headers: { "x-forwarded-host": "localhost" } }).code, 403);
  assert.equal((await f.post(patch, { headers: { origin: "https://example.test" } })).code, 403);
  assert.equal((await f.post(patch, { headers: { host: "example.test" } })).code, 403);
  assert.equal((await f.post(patch, { headers: { "sec-fetch-site": "cross-site" } })).code, 403);
  assert.equal((await f.post(patch, { headers: { "content-type": "text/plain" } })).code, 415);
  assert.equal((await f.wrongMethod()).code, 405);
  for (const invalid of [{ patch: { voiceReplies: { private: { dailyMax: 2.5 } } } }, { patch: { impressionDeltas: { spam: 8 } } },
    { patch: { stickerReplies: { normalChance: "0.6" } } }, { patch: { ownerQQ: "fixture" } }, { patch: { stickerReplies: { secret: "private-fixture" } } }]) {
    assert.equal((await f.post(invalid)).code, 400);
  }
  assert.equal((await f.post(undefined, { raw: "{" })).code, 400);
  assert.equal((await f.post(undefined, { raw: " ".repeat(4100) })).code, 400);
  assert.deepEqual(f.read(), experienceValues());
  assert.equal(f.api.config().ownerQQ, "300");
  assert.deepEqual(f.get().recentChanges, []);
});

test("the feature switch keeps existing voice settings and defaults other groups, while corrupt audit is preserved", async (t) => {
  const f = harness(t, { experienceSettingsEnabled: false, voiceReplies: { group: { normalChance: 0.3 } },
    stickerReplies: { normalChance: 0.6 }, impressionDeltas: { normal: 5 } });
  assert.equal(f.read().voiceReplies.group.normalChance, 0.3);
  assert.equal(f.read().stickerReplies.normalChance, 0.22);
  assert.equal(f.read().impressionDeltas.normal, 2);
  assert.equal((await f.post({ patch: { stickerReplies: { cooldownSec: 90 } } })).code, 503);
  writeFileSync(f.file, "{fixture-corrupt}");
  f.start();
  assert.equal(f.get().auditError, "read");
  assert.equal(readFileSync(f.file, "utf8"), "{fixture-corrupt}");
  assert.deepEqual(f.read(), experienceValues());
});
