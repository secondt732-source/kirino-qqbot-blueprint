import assert from "node:assert/strict";
import test from "node:test";
import { registerMemoryPack } from "../memory-pack.mjs";
import { beijingDay } from "../profile-learner.mjs";

const CHAT = "group:101", A = "201", B = "202";
const scope = (uid) => CHAT + ":user:" + uid;
const START = Date.parse("2026-10-01T23:59:00+08:00");

function fixture({ rows = [], profiles = {}, embed } = {}) {
  let time = START, id = 0;
  const now = () => time;
  const hooks = {}, controls = {}, hits = new Map();
  const config = { ownerQQ: A, memory: { enabled: true } };
  const memory = { scopedPack: true, scopedState: () => ({ items: rows }) };
  const store = {
    entries: key => profiles[key], control: key => controls[key] || {}, blockedText: () => false,
    hits: () => [...hits],
    rememberHits: entries => { for (const [key, expiry] of entries) hits.set(key, expiry); },
    forgetHits: name => { for (const key of hits.keys()) if (key.startsWith(name + "|")) hits.delete(key); },
  };
  const pack = registerMemoryPack({
    config: () => config, use: () => memory, on: (name, fn) => { hooks[name] = fn; },
  }, { store, now, embed, relationship: { prepare: () => ({ tier: "L1" }), characterHints: async () => [] } });
  const ask = async (uid, queryText, options = {}) => {
    const chatId = options.chatId || CHAT, direct = chatId.startsWith("private:");
    const groupTurn = options.groupTurn || (direct ? { source: "private-reply", receivedAt: now() }
      : { triggers: [{ uid, mid: String(++id), text: queryText, t: now() }], receivedAt: now() });
    const info = { senderId: uid, queryText, groupTurn, directRequester: options.directRequester,
      chat: { chatId, kind: direct ? "private" : "group", userId: uid } };
    const parts = await hooks.prompt([], info);
    const event = { kind: "out", chatId, confirmed: 1, groupTurn,
      ...(direct ? { userId: uid } : { answeredUids: [uid], continuityTargetUid: uid }) };
    return {
      block: parts.map(part => part.text).join("\n"), groupTurn,
      reply: text => hooks.reply(text, { chatId, groupTurn }),
      confirm: (continuityConfirmedText, changes = {}) => hooks.activity({ ...event, continuityConfirmedText, ...changes }),
    };
  };
  const recall = (mid) => hooks.onebot({ post_type: "notice", notice_type: "group_recall", group_id: "101", message_id: mid });
  return { ask, hits, controls, config, pack, recall, advance: ms => { time += ms; } };
}

const promise = text => ({ text, due: beijingDay(START) });

test("confirmation needs an unambiguous destination, matching turn and acknowledged text", async () => {
  const f = fixture({ profiles: { [scope(A)]: { promises: [promise("我答应今天去拿画册")] } } });
  const p = await f.ask(A, "日程");
  const ack = "别忘了去拿画册";
  p.confirm(ack, { confirmed: 0 });
  p.confirm(ack, { chatId: "group:102" });
  p.confirm(ack, { groupTurn: null });
  p.confirm(ack, { groupTurn: { triggers: [{ uid: A, mid: "99" }] } });
  p.confirm(ack, { answeredUids: [B] });
  p.confirm(ack, { answeredUids: [A, B] });
  p.confirm(ack, { continuityTargetUid: B });
  p.confirm(ack, { source: "speakup" });
  p.confirm(ack, { groupTurn: { ...p.groupTurn, continuityMixed: true } });
  p.confirm(undefined, { spoken: ack }); // May include undelivered fragments.
  assert.equal(f.hits.size, 0);
  p.confirm(ack, { groupTurn: structuredClone(p.groupTurn) });
  assert.equal(f.hits.size, 1);
  assert.equal([...f.hits.values()][0], START + 60_000);
  p.confirm(ack);
  assert.equal(f.hits.size, 1);
});

test("credit only the confirmed appointment or fact, never the whole prompt or a shared bigram", async () => {
  const f = fixture({ profiles: { [scope(A)]: { likes: ["棋谱红茶", "棋谱装订"],
    promises: [promise("我答应今天发棋谱"), promise("我答应今天还画笔")] } } });
  const first = await f.ask(A, "棋谱");
  assert.match(first.block, /还画笔/);
  assert.match(first.block, /棋谱装订/);
  first.confirm("发棋谱的时候带上棋谱红茶", { spoken: "还有还画笔和棋谱装订" });
  assert.equal(f.hits.size, 2);
  const second = await f.ask(A, "棋谱");
  assert.match(second.block, /还画笔/);
  assert.match(second.block, /棋谱装订/);
  assert.doesNotMatch(second.block, /发棋谱|棋谱红茶/);
  second.confirm("今天换个话题吧");
  assert.match((await f.ask(A, "棋谱")).block, /还画笔/);
  assert.equal(f.hits.size, 2);
});

test("out-of-order same-member receipts cannot consume the other turn, even at the same time", async () => {
  const f = fixture({ profiles: { [scope(A)]: { likes: ["木刻版画", "星空摄影"] } } });
  const older = await f.ask(A, "木刻版画");
  const newer = await f.ask(A, "星空摄影");
  newer.confirm("星空摄影");
  older.confirm("木刻版画");
  assert.equal(f.hits.size, 2);
  f.advance(10_000);
  older.confirm("木刻版画");
  assert.deepEqual([...f.hits.values()], [START + 7200_000, START + 7200_000]);
});

test("private receipts use the original turn, not a shared timestamp, and reject owner changes", async () => {
  const f = fixture({ profiles: { "private:owner": { likes: ["烤布丁", "跳远比赛"] } } });
  const a = await f.ask(A, "烤布丁", { chatId: "private:" + A });
  const b = await f.ask(A, "跳远比赛", { chatId: "private:" + A });
  a.confirm("烤布丁", { groupTurn: b.groupTurn, userId: B });
  a.confirm("烤布丁", { groupTurn: { ...a.groupTurn } });
  assert.equal(f.hits.size, 0);
  a.confirm("烤布丁");
  assert.equal(f.hits.size, 1);
  f.config.ownerQQ = B;
  b.confirm("跳远比赛");
  assert.equal(f.hits.size, 1);
});

test("taboo filters survive interleaved prompts but stop on recall, opt-out, expiry or forgetting", async () => {
  const f = fixture({ profiles: {
    [scope(A)]: { taboos: ["别提迟到记录"], likes: ["布丁"] },
    [scope(B)]: { taboos: ["别提远足糗事"], likes: ["布丁"] },
  } });
  const a = await f.ask(A, "布丁");
  const b = await f.ask(B, "布丁");
  assert.equal(a.reply("迟到记录"), "换个话题聊吧");
  assert.equal(a.reply("远足糗事"), "远足糗事");
  assert.equal(b.reply("迟到记录"), "迟到记录");
  assert.equal(b.reply("远足糗事"), "换个话题聊吧");
  f.recall(a.groupTurn.triggers[0].mid);
  assert.equal(a.reply("迟到记录"), "迟到记录");
  assert.equal(b.reply("远足糗事"), "换个话题聊吧");
  a.confirm("布丁");
  f.controls[scope(B)] = { profileOptedOutAt: START, revision: 1 };
  b.confirm("布丁");
  const c = await f.ask(A, "布丁");
  f.pack.dropCooldown(scope(A));
  c.confirm("布丁");
  const d = await f.ask(A, "布丁");
  f.advance(180_000);
  d.confirm("布丁");
  assert.equal(d.reply("迟到记录"), "迟到记录");
  assert.equal(f.hits.size, 0);
});

test("simultaneous prompts reserve a reminder once and an unrelated receipt cannot release it", async () => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const f = fixture({ profiles: { [scope(A)]: { likes: ["手帐"], promises: [promise("借画笔")] } },
    embed: async texts => { await gate; return texts.map(() => [1, 0]); } });
  const first = f.ask(A, "手帐");
  const second = await f.ask(A, "手帐");
  release();
  const earlier = await first;
  assert.match(second.block, /借画笔/);
  assert.doesNotMatch(earlier.block, /借画笔/);
  earlier.confirm("借画笔");
  assert.equal(f.hits.size, 0);
  assert.doesNotMatch((await f.ask(A, "手帐")).block, /借画笔/);
  second.confirm("借画笔");
  assert.equal(f.hits.size, 1);
});

test("a public fact remains usable by another member after a confirmed mention", async () => {
  const f = fixture({ rows: [{ scope: "group", chatId: CHAT, text: "周末读书会", at: START - 1000 }] });
  const a = await f.ask(A, "周末读书会");
  assert.match(a.block, /周末读书会/);
  a.confirm("周末读书会");
  assert.doesNotMatch((await f.ask(A, "周末读书会")).block, /周末读书会/);
  assert.match((await f.ask(B, "周末读书会")).block, /周末读书会/);
});

test("mixed prompts use only the verified member's own query and unambiguous receipts", async () => {
  const f = fixture({ profiles: { [scope(A)]: { nick: "小羽", likes: ["跳远比赛", "樱花杯子"] } } });
  const groupTurn = { triggers: [{ uid: A, mid: "77", text: "跳远比赛" }, { uid: B, mid: "78", text: "樱花杯子" }] };
  const query = "跳远比赛 樱花杯子";
  const vague = await f.ask(A, query, { groupTurn });
  assert.doesNotMatch(vague.block, /小羽|跳远比赛|樱花杯子/);
  const clear = await f.ask(A, query, { groupTurn, directRequester: { uid: A, mid: "77" } });
  assert.match(clear.block, /跳远比赛/);
  assert.doesNotMatch(clear.block, /樱花杯子/);
  clear.confirm("跳远比赛", { answeredUids: [B], continuityTargetUid: B });
  assert.equal(f.hits.size, 0);
  clear.confirm("跳远比赛");
  assert.equal(f.hits.size, 1);
});

test("a named follow-up can recall the member's own fact without extending the repetition cooldown", async () => {
  const f = fixture({ profiles: { [scope(A)]: { likes: ["星空摄影", "手作饼干"] } } });
  const a = await f.ask(A, "星空摄影");
  a.confirm("星空摄影");
  assert.equal(f.hits.size, 1);
  f.advance(30_000);
  assert.doesNotMatch((await f.ask(A, "星空摄影")).block, /星空摄影/);
  assert.doesNotMatch((await f.ask(B, "还记得星空摄影吗")).block, /星空摄影/);
  const b = await f.ask(A, "你还记得我上次说的星空摄影吗");
  assert.match(b.block, /星空摄影/);
  b.confirm("星空摄影");
  assert.deepEqual([...f.hits.values()], [START + 7200_000]);
});

test("owner changes while waiting for embeddings remove the private context before injection", async () => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const f = fixture({ profiles: { "private:owner": { likes: ["四叶草书签"] } },
    embed: async texts => { await gate; return texts.map(() => [1, 0]); } });
  const waiting = f.ask(A, "四叶草书签", { chatId: "private:" + A });
  await Promise.resolve();
  f.config.ownerQQ = B;
  release();
  assert.equal((await waiting).block, "");
});

test("memory disable and group removal during recall discard all uncommitted candidates", async () => {
  for (const change of [cfg => { cfg.memory.enabled = false; }, cfg => { cfg.allow = { groups: [] }; }]) {
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    const f = fixture({ profiles: { [scope(A)]: { likes: ["图书角"] } },
      embed: async texts => { await gate; return texts.map(() => [1, 0]); } });
    const waiting = f.ask(A, "图书角");
    await Promise.resolve();
    change(f.config);
    release();
    const p = await waiting;
    assert.equal(p.block, "");
    p.confirm("图书角");
    assert.equal(f.hits.size, 0);
  }
});

test("forgetting a public fact cancels its pending credit but preserves unrelated member facts", async () => {
  const f = fixture({ rows: [{ scope: "group", chatId: CHAT, text: "读书会", at: START - 1000 }],
    profiles: { [scope(A)]: { likes: ["读书笔记"] } } });
  const both = await f.ask(A, "读书");
  assert.match(both.block, /读书会/);
  assert.match(both.block, /读书笔记/);
  f.pack.dropCooldown(CHAT);
  both.confirm("读书会 读书笔记");
  assert.equal(f.hits.size, 1);
  assert.match([...f.hits.keys()][0], /\|preference\|/);
});
