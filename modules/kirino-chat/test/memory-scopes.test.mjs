import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import memoryModule from "../../memory/index.mjs";
import { chronicleActors } from "../../group-daily/index.mjs";
import { migrateRelationshipUsers, registerRelationship } from "../relationship.mjs";
import { editMetadata, registerMemoryGraph } from "../memory-graph.mjs";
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
    onDispose() {},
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
  const prompt = async (chatId, queryText, userId = UID) => {
    const parts = await hooks.get("prompt").at(-1)([{ type: "text", text: queryText }], {
      senderId: userId, queryText,
      chat: { kind: chatId.split(":")[0], chatId, userId },
    });
    return { block: parts.find((p) => p.text.startsWith("【记忆资料"))?.text || "", all: parts.map((p) => p.text).join("\n") };
  };
  return { prompt, store, pack, relationship };
}

test("same account uses separate relationships and only the safe global nickname in a new group", async (t) => {
  const f = fixture(t, [fact("a", A, "梅露露动画"), fact("private", "private:" + OWNER, "主人私聊资料", T0 - 100, { about: OWNER })]);
  const { prompt, store, relationship } = register(t, f);
  store.update("user:" + UID, { nick: "团子", likes: ["回合制游戏"], schedule: "晚上在线" });
  assert.equal(relationship.resolveTier(OWNER, A, ""), "L3");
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

test("SQLite migration and dedupe retain native fields and only supersede in the same scope and kind", async (t) => {
  const f = fixture(t, [
    fact("old", A, "喜欢旧棋谱", T0 - 4000), fact("new", A, "已换新棋谱", T0 - 3000),
    fact("other", B, "喜欢旧棋谱", T0 - 4000),
    fact("boundary", A, "别拿它开玩笑", T0 - 5000, { memoryV2: { kind: "taboo" } }),
    fact("event", "", "事件", T0 - 5000, { source: "event", kind: "seen" }),
    fact("unknown", "", "来源不明", T0 - 5000),
  ]);
  const graph = registerMemoryGraph(f.api, { now: f.now, ask: async () => ({
    supersede: [{ oldId: "old", byId: "new" }, { oldId: "boundary", byId: "new" }, { oldId: "other", byId: "new" }],
  }) });
  assert.equal((await graph.dedupeMemory()).superseded, 1);
  const byId = Object.fromEntries(f.memory.scopedState().items.map((m) => [m.id, m]));
  assert.equal(byId.old.supersededBy, "new");
  assert.equal(byId.old.memoryV2.scope, AS);
  assert.equal(byId.old.source, "auto");
  assert.equal(byId.other.memoryV2.scope, BS);
  assert.equal(byId.other.invalidAt, undefined);
  assert.equal(byId.boundary.invalidAt, undefined);
  assert.equal(byId.event.kind, "seen");
  assert.equal(byId.event.memoryV2, undefined);
  assert.match(byId.unknown.memoryV2.scope, /^legacy:/);
  assert.equal(editMetadata(f.memory.scopedState(), OWNER).changed, false);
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
  for (const onActivity of f.hooks.get("activity")) onActivity({ kind: "out", chatId: A, confirmed: 1 });
  const restarted = register(t, f);
  const second = await restarted.prompt(A, "棋谱约定");
  assert.doesNotMatch(second.block, /未完话题：棋谱约定|今天的约定/);
  assert.equal(f.hooks.get("reply")[0](taboos[0], { chatId: A }), "换个话题聊吧");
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
  const send = (text) => f.hooks.get("message")[0]({ chatId: A, kind: "group", userId: UID, text });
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
  await f.hooks.get("message")[0](request);
  assert.match(f.sent.at(-1)[1], /只能引用/);
  quotedUser = UID;
  await f.hooks.get("message")[0](request);
  assert.deepEqual(store.entries(AS).likes, ["咖啡"]);
  assert(store.blockedText(AS, "红茶"));
  assert(!store.blockedText(BS, "红茶"));
  const items = f.memory.scopedState().items;
  assert.equal(items.find((row) => row.id === "a").memoryV2.confidence, 0);
  assert.equal(items.find((row) => row.id === "b").memoryV2, undefined);
});

test("vector candidates require 0.60 similarity and embeddings only see eligible scopes", async (t) => {
  const f = fixture(t, [fact("a", A, "青花瓷"), fact("b", A, "蓝布罩"), fact("c", B, "隔壁群资料")]);
  const { prompt } = register(t, f, {
    embed: async (texts) => {
      assert.doesNotMatch(texts.join(" "), /隔壁群资料/);
      return texts.map((text) => text === "青花瓷" ? [0.8, 0.6] : text === "蓝布罩" ? [0.5, Math.sqrt(0.75)] : [1, 0]);
    },
  });
  const { block } = await prompt(A, "展柜");
  assert.match(block, /青花瓷/);
  assert.doesNotMatch(block, /蓝布罩|隔壁群资料/);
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
