import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import memoryModule from "../../memory/index.mjs";
import { applyVibeDraft, chronicleActors } from "../../group-daily/index.mjs";
import { migrateRelationshipUsers, registerRelationship } from "../relationship.mjs";
import { buildMemoryBlock, PACK_LIMIT, registerMemoryPack } from "../memory-pack.mjs";
import { createProfileStore, registerProfileLearner } from "../profile-learner.mjs";
import { forgetGroupState, registerMemoryControls } from "../memory-ctl.mjs";
import { DAY, memberScope } from "../memory-scope.mjs";

const A = "group:101";
const B = "group:102";
const C = "group:103";
const UID = "201";
const OWNER = "202";
const T0 = Date.parse("2026-11-30T23:51:00+08:00");
const AS = "group:101:user:201";
const BS = "group:102:user:201";
const CS = "group:103:user:201";
const logDay = "2026-11-30";

function fact(id, chatId, text, at = T0 - 3000, extra = {}) {
  return { id, chatId, about: UID, text, at, saidAt: at, source: "auto", ...extra };
}

function fixture(t, rows = []) {
  const root = mkdtempSync(join(tmpdir(), "kirino-memory-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = join(root, "modules-data", "kirino-chat");
  mkdirSync(dir, { recursive: true });
  mkdirSync(join(root, "chatlog"));
  const hooks = new Map();
  const routes = new Map();
  const disposers = [];
  const sent = [];
  const db = new DatabaseSync(join(root, "memory.sqlite"));
  t.after(() => db.close());
  db.exec("create table items (id text primary key, json text not null); create table kv (json text)");
  const save = (state) => {
    const put = db.prepare("insert into items values (?, ?)");
    db.exec("begin; delete from items; delete from kv");
    for (const row of state.items) put.run(row.id, JSON.stringify(row));
    db.prepare("insert into kv values (?)").run(JSON.stringify({ ...state, items: undefined }));
    db.exec("commit");
  };
  const load = () => ({
    ...JSON.parse(db.prepare("select json from kv").get().json),
    items: db.prepare("select json from items").all().map(({ json }) => JSON.parse(json)),
  });
  save({ items: rows });
  const now = () => time;
  let time = T0;
  let builtinPrompts = 0;
  let builtinContexts = 0;
  let memory;
  const config = { enabled: true, ownerQQ: OWNER, botQQ: "203", allow: { groups: ["101", "102", "103"] }, memory: { enabled: true } };
  const api = {
    config: () => config,
    dataDir: (...parts) => join(dir, ...parts),
    core: { hub: { chatLogOf: () => [] } },
    log: { warn() {}, info() {} },
    route: (path, fn) => routes.set(path, fn),
    on: (event, fn) => hooks.set(event, [...(hooks.get(event) || []), fn]),
    context: () => { builtinContexts++; },
    onDispose(fn) { disposers.push(fn); },
    every() {},
    later() {},
    use: (id) => id === "memory" ? memory : null,
    reply: async (msg, text) => sent.push([msg.chatId, text]),
    sendText: async (chatId, text) => sent.push([chatId, text]),
    lib: (name) => name.includes("memory-store") ? { createMemoryStorage: () => ({ load, save, close() {} }) } : {
      default: { setup(builtinApi) {
        builtinApi.context(() => "builtin memory");
        builtinApi.on("prompt", () => { builtinPrompts++; });
        return {};
      } },
    },
  };
  memory = memoryModule.setup(api);
  return {
    api, hooks, dir, root, now, memory, routes, sent, config,
    builtinCounts: () => [builtinPrompts, builtinContexts],
    async incoming(msg) {
      for (const hook of hooks.get("message") || []) if (await hook(msg)) return true;
      return false;
    },
    dispose: () => { for (const fn of disposers) fn(); },
    advance: (ms) => { time += ms; },
  };
}

function register(t, f, options = {}) {
  const { api, dir, now, hooks } = f;
  const store = createProfileStore(join(dir, "profiles.json"), now);
  const relationship = registerRelationship(api);
  const empty = { query: () => [], view: () => null, forget() {} };
  const pack = registerMemoryPack(api, { store, relationship, bond: empty, lore: empty, slang: empty, now, ...options });
  registerMemoryControls(api, { store, relationship, bond: empty, pack, now });
  let mid = 0;
  const prompt = async (chatId, queryText, userId = UID) => {
    const groupTurn = chatId.startsWith("group:")
      ? { triggers: [{ uid: userId, mid: String(++mid), t: now(), text: queryText }] }
      : { source: "private-reply", receivedAt: now() };
    const parts = await hooks.get("prompt").at(-1)([{ type: "text", text: queryText }], {
      senderId: userId, queryText, groupTurn,
      chat: { kind: chatId.split(":")[0], chatId, userId },
    });
    return { groupTurn, block: parts.find((p) => p.text.startsWith("【记忆资料"))?.text || "", all: parts.map((p) => p.text).join("\n") };
  };
  return { prompt, store, pack, relationship };
}

test("same account uses separate relationships and only the safe global nickname in a new group", async (t) => {
  const f = fixture(t, [fact("a", A, "梅露露动画"), fact("private", "private:" + OWNER, "主人私聊资料", T0 - 100, { about: OWNER })]);
  const { prompt, store, relationship } = register(t, f);
  store.update("user:" + UID, { nick: "团子", likes: ["回合制游戏"], schedule: "晚上在线" });
  assert.equal(relationship.resolveTier(OWNER, A, "", false), "L0");
  assert.equal(relationship.resolveTier(OWNER, "private:" + OWNER, "", false), "L3");
  assert.match((await prompt(A, "梅露露动画")).block, /关系 L2|梅露露动画/);
  for (const group of [B, C]) {
    const result = await prompt(group, "今天怎样");
    assert.match(result.block, /关系 L0/);
    assert.match(result.block, /团子/);
    assert.doesNotMatch(result.block, /梅露露动画|回合制游戏|晚上在线|主人私聊资料/);
  }
  assert.doesNotMatch((await prompt(B, "主人私聊资料", OWNER)).all, /有关事实：主人私聊资料|主人私聊\)/);
  assert.deepEqual(f.builtinCounts(), [0, 0]);
  assert.equal(f.routes.get("/memory/scopes")({ socket: { remoteAddress: "192.0.2.10" } }).code, 403);
});

test("relation migration picks one verified group and never overwrites a preexisting scoped row", () => {
  const users = { [UID]: { turns: 12, otaku: true }, "999": { turns: 4 }, [AS]: { turns: 2 } };
  const bonds = { records: {
    [AS]: { uid: UID, chatId: A, msgs: 20 },
    [B + ":" + UID]: { uid: UID, chatId: B, msgs: 5 },
  } };
  const first = migrateRelationshipUsers(users, bonds, OWNER, ["101", "102"]);
  assert.deepEqual(first.next, { [AS]: { turns: 2 } });
  assert.deepEqual(first.legacy, { "legacy:999": { turns: 4 } });
  assert.deepEqual(migrateRelationshipUsers(first.next, bonds, OWNER, ["101", "102"]).next, first.next);
});

test("the memory pack keeps all admitted P0 text, applies the cap and suppresses repeat recalls for two hours", async (t) => {
  const f = fixture(t);
  const { store, prompt } = register(t, f);
  const taboos = ["旧称呼".repeat(13), "旧笑话".repeat(13)];
  const promises = [{ due: logDay, text: "棋谱约定".repeat(10) }, { due: logDay, text: "模型约定".repeat(10) }];
  store.update(AS, { taboos, promises, threads: [{ topic: "棋谱约定", at: T0, expiresAt: T0 + DAY }] });
  const first = await prompt(A, "棋谱约定");
  assert.ok([...first.block].length <= PACK_LIMIT);
  for (const entry of [...taboos, ...promises.map((p) => p.text)]) assert(first.block.includes(entry));
  assert.match(first.block, /未完话题：棋谱约定/);
  assert.match(first.block, /用自己的话.*别复述原话、日期/);
  assert.equal(f.hooks.get("reply")[0](taboos[0], { chatId: A, groupTurn: first.groupTurn }), "换个话题聊吧");
  for (const onActivity of f.hooks.get("activity")) onActivity({ kind: "out", chatId: A, confirmed: 1,
    groupTurn: first.groupTurn, answeredUids: [UID], continuityConfirmedText: promises.map(p => p.text).join(" ") });
  f.dispose();
  const restarted = register(t, f);
  const second = await restarted.prompt(A, "棋谱约定");
  assert.doesNotMatch(second.block, /未完话题：棋谱约定|今天的约定/);
  assert.equal(f.hooks.get("reply").at(-1)(taboos[0], { chatId: A, groupTurn: second.groupTurn }), "换个话题聊吧");
  f.advance(2 * 3600_000 + 1);
  assert.match((await prompt(A, "棋谱约定")).block, /未完话题：棋谱约定/);
  assert.ok([...buildMemoryBlock(["雷点"], ["字".repeat(400), "留得下"])].length <= PACK_LIMIT);
});

test("scope commands keep details private, then forget only the authenticated member in the current group", async (t) => {
  const f = fixture(t, [fact("a", A, "甲群棋谱"), fact("b", B, "乙群棋谱"), fact("other", A, "另一个群友", T0 - 10, { about: "777" })]);
  const { store, prompt } = register(t, f);
  store.update(AS, { likes: ["本群红茶"] });
  store.update(BS, { likes: ["其他群红茶"] });
  const logfile = join(f.root, "chatlog", logDay + ".jsonl");
  writeFileSync(logfile, [
    { chatId: A, uid: UID, t: T0 - 4, text: "旧来源" },
    { chatId: B, uid: UID, t: T0 - 4, text: "其他群来源" },
  ].map((r) => JSON.stringify(r)).join("\n"));
  const send = (text) => f.incoming({ chatId: A, kind: "group", userId: UID, text });
  await send("/记忆 本群");
  assert.equal(f.sent[0][0], "private:" + UID);
  assert.match(f.sent[0][1], /甲群棋谱|本群红茶/);
  assert.doesNotMatch(f.sent[0][1], /乙群棋谱|其他群红茶|另一个群友/);
  assert.doesNotMatch(f.sent[1][1], /甲群棋谱|本群红茶/);
  await send("/记忆 忘掉本群");
  assert.equal(store.entries(AS), null);
  assert(store.entries(BS));
  assert.deepEqual(f.memory.scopedState().items.map((i) => i.id), ["b", "other"]);
  const [a, b] = readFileSync(logfile, "utf8").split("\n").map(JSON.parse);
  assert(a.forgottenAt);
  assert(!b.forgottenAt);
  assert.doesNotMatch((await prompt(A, "甲群棋谱")).block, /甲群棋谱/);
});

test("nightly extraction checks evidence, limits concurrency, and ignores frozen members", async (t) => {
  const f = fixture(t);
  const body = "我喜欢红茶";
  const groupRows = ["201", "204", "205", "206"].flatMap((uid) => Array.from({ length: 5 }, () => ({
    chatId: A, uid, t: T0 - 1000, who: "团子", text: body,
  })));
  f.api.core.hub.chatLogOf = () => groupRows;
  let pending = 0;
  let peak = 0;
  const store = createProfileStore(join(f.dir, "profiles.json"), f.now);
  const learner = registerProfileLearner(f.api, { store, now: f.now, ask: async ({ prompt }) => {
    assert.match(prompt, /红茶/);
    pending++;
    peak = Math.max(pending, peak);
    await new Promise((r) => setTimeout(r, 5));
    pending--;
    return { likes: [{ text: "红茶", quote: body, source: "self-stated" }, { text: "绿茶", quote: "我喜欢绿茶", source: "self-stated" }] };
  } });
  store.membership("group:101:user:206", true);
  assert.equal((await learner.learnDay(logDay)).processed, 3);
  assert.equal(peak, 2);
  assert.deepEqual(store.entries(AS).likes, ["红茶"]);
  assert.equal(store.entries("group:101:user:206"), null);
  assert.equal((await learner.learnDay(logDay)).processed, 0);
  f.advance(30 * DAY + 1);
  store.cleanup();
  store.membership("group:101:user:206", false);
  assert.equal(store.entries("group:101:user:206"), null);
});

test("chronicle actors resolve same-group display names only when unambiguous", () => {
  const rows = [{ uid: "201", who: "同名" }, { uid: "204", who: "同名" }, { uid: "205", who: "团子" }];
  const actors = chronicleActors(rows, [{ contributors: ["同名", "团子", "不在群里"] }], []);
  assert.deepEqual(actors, { actors: ["205"], actorNames: { "205": "团子" } });
  assert.equal(memberScope("private:" + OWNER, OWNER, OWNER), "private:owner");
  assert.equal(CS, memberScope(C, UID, OWNER));
});

test("quoted opt-out validates author and group, redacts evidence, and zeroes matching facts", async (t) => {
  const f = fixture(t, [fact("a", A, "喜欢红茶"), fact("b", B, "喜欢红茶")]);
  const { store } = register(t, f);
  store.update(AS, { likes: ["红茶", "咖啡"] });
  let quotedUser = "777";
  f.api.onebot = async () => ({ message_type: "group", group_id: 101, sender: { user_id: quotedUser }, raw_message: "我喜欢红茶" });
  const request = { chatId: A, kind: "group", userId: UID, text: "/记忆 别记这个", raw: { message: [{ type: "reply", data: { id: "404" } }] } };
  await f.incoming(request);
  assert.match(f.sent.at(-1)[1], /只能引用/);
  quotedUser = UID;
  await f.incoming(request);
  assert.deepEqual(store.entries(AS).likes, ["咖啡"]);
  assert(store.blockedText(AS, "红茶"));
  assert(!store.blockedText(BS, "红茶"));
  const items = f.memory.scopedState().items;
  assert.equal(items.find((row) => row.id === "a").memoryV2.confidence, 0);
  assert.equal(items.find((row) => row.id === "b").memoryV2, undefined);
});

test("vector candidates require 0.60 similarity and embeddings only see eligible scopes", async (t) => {
  const f = fixture(t, [fact("a", A, "青花瓷"), fact("b", A, "蓝布罩"), fact("c", B, "隔壁群资料")]);
  const { prompt, pack } = register(t, f, {
    embed: async (texts) => {
      assert.doesNotMatch(texts.join(" "), /隔壁群资料/);
      return texts.map((text) => text === "青花瓷" ? [0.8, 0.6] : text === "蓝布罩" ? [0.5, Math.sqrt(0.75)] : [1, 0]);
    },
  });
  const { block } = await prompt(A, "展柜");
  assert.match(block, /青花瓷/);
  assert.doesNotMatch(block, /蓝布罩|隔壁群资料/);
  assert.equal(pack.status().metrics.vectorHitRounds, 1);
  assert.equal(pack.status().metrics.averageInjectedCharacters, [...block].length);
});

test("timeout and embedding failure both count lexical fallback rounds", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = fixture(t, [fact("a", A, "青花瓷"), fact("b", A, "蓝布罩")]);
  let calls = 0;
  let release;
  const { prompt, pack } = register(t, f, {
    embed() {
      if (++calls === 1) throw new Error("fixture vector error");
      return new Promise((resolve) => { release = resolve; });
    },
  });
  assert.match((await prompt(A, "青花瓷")).block, /青花瓷/);
  const delayed = prompt(A, "蓝布罩");
  while (!release) await Promise.resolve();
  t.mock.timers.tick(1800);
  assert.match((await delayed).block, /蓝布罩/);
  release(null);
  const { metrics } = pack.status();
  assert.equal(metrics.lexicalFallbackRounds, 2);
  assert.equal(metrics.vectorFailedRounds, 1);
  assert.equal(metrics.vectorTimeoutRounds, 1);
  assert.equal(metrics.vectorHitRounds, 0);
  assert.equal(metrics.lexicalFallbackRate, 1);
});

test("nightly group outcomes persist across retries and PII sample logs contain no raw candidates", async (t) => {
  const f = fixture(t);
  f.api.core.hub.chatLogOf = () => [A, B].flatMap((chatId) => Array.from({ length: 5 }, () => ({
    chatId, uid: UID, t: T0 - 1000, who: "团子", text: chatId === A ? "我喜欢红茶" : "我喜欢绿茶",
  })));
  let failB = true;
  const learner = registerProfileLearner(f.api, { now: f.now, ask: async ({ prompt }) => {
    if (prompt.includes("绿茶") && failB) return null;
    if (prompt.includes("绿茶")) return {};
    return { likes: [{ text: "喜欢虚构公司", quote: "我喜欢虚构公司", source: "self-stated" }] };
  } });
  const first = await learner.learnDay(logDay);
  assert.equal(first.successfulGroups, 1);
  assert.equal(first.failedGroups, 1);
  assert.equal(first.piiBlocked, 1);
  const body = readFileSync(join(f.dir, "profile-pii-audit.jsonl"), "utf8");
  assert.doesNotMatch(body, /虚构公司|红茶|团子|group:|201/);
  assert.deepEqual(JSON.parse(body).samples[0].rules, ["affiliation"]);
  failB = false;
  assert.equal((await learner.learnDay(logDay)).successfulGroups, 2);
  assert.equal(learner.store.status().failedGroups, 0);
  assert.equal(learner.store.status().piiBlocked, 1);
});

test("daily vibe draft stays in its own group and preserves a manual override and locked rules", () => {
  const manual = { vibe: "人工氛围", rules: "人工群规", rulesLocked: true };
  const state = { chats: { [A]: { ...manual }, [B]: { vibe: "另一个群" } }, groupProfiles: { [A]: { [UID]: { alias: "团子" } } } };
  assert.equal(applyVibeDraft(state, "101", logDay, "聊了棋谱", T0).changed, true);
  assert.deepEqual(state.chats[A], { ...manual, vibeDraft: "聊了棋谱", vibeDraftDate: logDay, vibeDraftUpdatedAt: T0 });
  assert.equal(applyVibeDraft(state, "101", "2026-11-29", "旧讨论", T0).changed, false);
  assert.deepEqual(state.chats[B], { vibe: "另一个群" });
  assert.deepEqual(state.groupProfiles[A], { [UID]: { alias: "团子" } });
});

test("future appointments have independent quotas and frozen scopes are purged after 30 days", (t) => {
  const f = fixture(t, [fact("a", A, "本群事实"), fact("b", B, "另一个群的事实")]);
  const purge = (scope) => {
    assert.equal(scope, AS);
    return f.memory.editScopedState((state) => forgetGroupState(state, A, UID, OWNER)).changed;
  };
  const store = createProfileStore(join(f.dir, "profiles.json"), f.now, purge);
  store.update(AS, { promises: [
    { text: "下次继续谈棋谱", due: "2026-12-01" },
    { text: "下次继续谈古书", due: "2026-12-01" },
    { text: "下次继续谈手账", due: "2026-12-01" },
    { text: "今天复盘棋局", due: logDay },
  ] });
  assert.equal(store.entries(AS).promises.length, 3);
  assert.equal(store.status().pendingPriority, 1);
  store.membership(AS, true);
  f.advance(30 * DAY - 1);
  store.cleanup();
  assert.equal(f.memory.scopedState().items.length, 2);
  f.advance(1);
  store.cleanup();
  assert.deepEqual(f.memory.scopedState().items.map((row) => row.id), ["b"]);
  assert.equal(store.entries(AS), null);
});

test("the loopback scope status endpoint counts populated SQLite scopes", (t) => {
  const f = fixture(t, [fact("one", A, "甲群事实"), fact("two", A, "甲群第二条事实"), fact("three", B, "乙群事实")]);
  const { pack } = register(t, f);
  const use = f.api.use;
  f.api.use = (id) => id === "kirino-chat" ? { memoryScopes: pack.status } : use(id);
  const state = f.routes.get("/memory/scopes")({ socket: { remoteAddress: "127.0.0.1" } });
  assert.equal(state.ok, true);
  assert.deepEqual(state.counts, { member: 3 });
  assert.deepEqual(state.perScope, { [AS]: 2, [BS]: 1 });
});

test("the read-only overview denies proxy requests and exposes whitelisted summary fields", (t) => {
  const f = fixture(t, [fact("one", A, "甲群事实")]);
  const { pack } = register(t, f);
  const use = f.api.use;
  const statuses = {
    "/bond/status": { ok: true, python: { ok: true }, trackedUsers: 2, top: [{ name: "私有账号", uid: UID }] },
    "/deai/status": { ok: true, totalReplies: 4, recentFlags: [{ chatId: A }] },
    "/behavior/status": { ok: true, groupScopes: 1 },
    "/group-lore/status": { ok: true, groupsTracked: 1, chronicles: { [A]: "私有纪事" } },
    "/media-guard/status": { ok: true, python: { ok: true } },
    "/fidelity/status": { ok: true, report: { cadence: "daily", reportDay: "2026-12-01" } },
  };
  f.api.use = (id) => {
    if (id === "kirino-chat") return {
      memoryScopes: () => ({ ...pack.status(), legacy: { inMain: 0, ok: true, archived: 0, lastArchivedAt: 0 },
        metrics: { lexicalFallbackRounds: 1, vectorEligibleRounds: 4, lexicalFallbackRate: 0.25 } }),
      registrationStatus: () => ({ bond: { status: "ok" } }),
      readStatus: (path) => statuses[path],
      groupPacing: () => ({ ownerSamples: 30, memberSamples: 40, compared: true }),
    };
    if (id === "group-daily") return { autoStatus: () => ({ ok: true, state: { results: [{ gid: "101", action: "archived_only" }] } }) };
    return use(id);
  };
  const route = f.routes.get("/memory/overview");
  const local = { socket: { remoteAddress: "127.0.0.1" }, method: "GET", headers: { host: "127.0.0.1:16190" } };
  assert.equal(route({ ...local, method: "POST" }).code, 405);
  assert.equal(route({ ...local, socket: { remoteAddress: "192.0.2.10" } }).code, 403);
  assert.equal(route({ ...local, headers: { "x-forwarded-for": "127.0.0.1" } }).code, 403);
  assert.equal(route({ ...local, headers: { host: "external.example" } }).code, 403);
  const result = route(local);
  assert.equal(result.ok, true);
  assert.equal(result.systems.bond.status, "ok");
  assert.equal(result.facts.member, 1);
  assert.equal(result.legacy.archived, 0);
  assert.equal(result.groupDaily.archivedGroups, 1);
  assert.deepEqual(result.groupPacing, { ownerSamples: 30, memberSamples: 40, compared: true });
  assert.deepEqual(result.fidelity.groupPacing, result.groupPacing);
  assert.deepEqual(result.fidelity.vectorFallback, { rounds: 1, eligibleRounds: 4, rate: 0.25 });
  assert.doesNotMatch(JSON.stringify(result), /私有|group:101|recentFlags|chronicles/);
  const health = f.routes.get("/memory/runtime");
  const fidelity = f.routes.get("/memory/fidelity");
  assert.equal(health(local).ok, true);
  assert.equal(health(local).fidelity, undefined);
  assert.equal(health({ ...local, method: "POST" }).code, 405);
  assert.equal(fidelity({ ...local, headers: { "x-forwarded-for": "127.0.0.1" } }).code, 403);
  assert.equal(fidelity(local).status, "ready");
  assert.equal(fidelity(local).systems, undefined);
  assert.equal(fidelity(local).manualReview.status, "insufficient");
  const mode = { reviewed: 1, inCharacter: 1, damaged: 0, flagged: 1, falsePositives: 1, missed: 0 };
  writeFileSync(f.api.dataDir("fidelity-manual.json"), JSON.stringify({
    day: "2026-12-01", reviewed: 2, modes: { daily: { ...mode, ignored: "私有样本" }, serious: mode }, note: "私有原句",
  }));
  assert.equal(fidelity(local).manualReview.status, "ready");
  assert.equal(fidelity(local).manualReview.modes.daily.falsePositives, 1);
  assert.doesNotMatch(JSON.stringify(fidelity(local)), /私有/);
  statuses["/fidelity/status"].report = null;
  assert.equal(fidelity(local).status, "insufficient");
  assert.equal(health(local).ok, true);
});

test("natural mode passes one meaningful state and no private cues into public turns", async (t) => {
  const f = fixture(t);
  f.config.persona = { current: "kirino-user" };
  f.config.ext = { "kirino-chat": { naturalDialogueEnabled: true } };
  const rel = registerRelationship(f.api);
  const hints = (extra) => rel.characterHints("", { tier: "L2", group: A, ...extra });
  assert.deepEqual((await hints({ axes: "刚才受挫", micro: "致谢" })).slice(1), ["刚才受挫"]);
  assert.deepEqual((await hints({ micro: "已道歉" })).slice(1), ["已道歉"]);
  assert.equal((await hints({ jealousy: "私聊线索" })).length, 1);
  assert.equal((await hints({ tier: "L0", micro: "熟人反应" })).length, 1);
  assert.deepEqual(await rel.characterHints("", { tier: "L2", axes: "受挫" }, true), []);
});

test("a retry counts blocked source rows once and accepts legacy empty extraction", async t => {
  const f = fixture(t);
  f.config.ext = { "kirino-chat": { profileLearningV2Enabled: true } };
  f.memory.groupMemoryPrivacyReady = true;
  const row = text => ({ uid: UID, chatId: A, who: "夹具", text, t: T0 });
  const atText = "@203 今天天气很好";
  f.api.core.hub.chatLogOf = () => [atText, "@204 普通文本", "我的住址", "喝茶", "下雨"].map(row);
  let attempts = 0;
  const learner = registerProfileLearner(f.api, { now: f.now, ask: async opts => {
    assert.match(opts.prompt, /天气很好/);
    assert.doesNotMatch(opts.prompt, /普通文本|@|住址/);
    return ++attempts < 3 ? null : [];
  } });
  await f.incoming({ kind: "group", chatId: A, userId: UID, atOthers: true, text: atText,
    raw: { message: [{type:"at", data:{qq:"203"}}, {type:"text", data:{text:"今天天气很好"}}] } });
  assert.equal((await learner.learnDay(logDay)).failures, 1);
  const second = await learner.learnDay(logDay);
  assert.equal(second.processed, 1);
  assert.equal(second.piiBlocked, 2);
  assert.equal(learner.store.status().attempts, 2);
  const log = readFileSync(join(f.dir, "profile-pii-audit.jsonl"), "utf8").trim().split("\n");
  assert.equal(log.length, 1);
  assert.equal(JSON.parse(log[0]).blocked, 2);
  assert.equal(learner.store.status().noEvidence, 1);
  assert.equal(attempts, 3);
});

test("vector cooldown is distinct from a failed request and always falls back locally", async t => {
  const f = fixture(t, [fact("a", A, "青花瓷")]);
  f.config.memory.vector = { enabled: true, model: "BAAI/bge-m3" };
  f.api.lib = () => ({ createVectorIndex: () => ({ embed: async () => [] }) });
  const { prompt, pack } = register(t, f);
  assert.match((await prompt(A, "青花瓷")).block, /青花瓷/);
  const m = pack.status().metrics;
  assert.equal(m.vectorCooldownRounds, 1);
  assert.equal(m.vectorFailedRounds, 0);
  assert.equal(m.lexicalFallbackRounds, 1);
});

test("rememberHits debounces disk writes for 3s, coalesces updates, and flushes on dispose", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"], now: T0 });
  const f = fixture(t);
  const { store } = register(t, f);
  const file = join(f.dir, "profiles.json");
  assert.throws(() => readFileSync(file, "utf8"), { code: "ENOENT" });

  store.rememberHits([["group:101|fact|k1", T0 + 10_000]]);
  store.rememberHits([["group:101|fact|k2", T0 + 20_000]]);
  // Not written synchronously before the 3s debounce window
  assert.throws(() => readFileSync(file, "utf8"), { code: "ENOENT" });

  t.mock.timers.tick(2999);
  assert.throws(() => readFileSync(file, "utf8"), { code: "ENOENT" });

  t.mock.timers.tick(1);
  const flushed = JSON.parse(readFileSync(file, "utf8"));
  assert.deepEqual(flushed.injections, {
    "group:101|fact|k1": T0 + 10_000,
    "group:101|fact|k2": T0 + 20_000,
  });

  // Dispose flushes pending dirty hits immediately without waiting 3s
  store.rememberHits([["group:101|fact|k3", T0 + 30_000]]);
  assert.equal(JSON.parse(readFileSync(file, "utf8")).injections["group:101|fact|k3"], undefined);
  f.dispose();
  assert.equal(JSON.parse(readFileSync(file, "utf8")).injections["group:101|fact|k3"], T0 + 30_000);
});
