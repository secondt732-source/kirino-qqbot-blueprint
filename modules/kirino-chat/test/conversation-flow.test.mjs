import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import chatModule from "../index.mjs";
import { registerRhythm } from "../behavior.mjs";
import { registerRelationship } from "../relationship.mjs";
import { registerOwnerSpeakup } from "../owner-speakup.mjs";
import { downshiftBrotherAddress } from "../deai.mjs";
import { createTurnContext } from "../turn-context.mjs";
import { NATURAL_PERSONA } from "../natural-dialogue.mjs";
import { classifyOutboundMode } from "../outbound-mode.mjs";
import { registerImpression } from "../impression.mjs";

const chatId = "group:101", a = "201", b = "202";
const chat = { chatId, kind: "group" };
const start = Date.parse("2026-12-01T06:00:00Z");

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "kirino-flow-"));
  const dir = join(root, "modules-data", "kirino-chat");
  mkdirSync(dir, { recursive: true });
  const hooks = {}, routes = {}, dispose = [];
  t.after(() => { for (const fn of dispose.reverse()) fn(); rmSync(root, { recursive: true, force: true }); });
  const cfg = { enabled: true, ownerQQ: "303", botQQ: "300", allow: { groups: [101] }, memory: { enabled: true },
    persona: { current: "kirino-user" }, ext: { "kirino-chat": { naturalDialogueEnabled: true, humanTurnV2Enabled: true } } };
  const noop = () => {};
  const api = {
    on(name, fn) { (hooks[name] ??= []).push(fn); }, route(name, fn) { routes[name] = fn; },
    later: noop, every: noop, command: noop, tool: noop, context: noop, rule: noop, dshTool: noop,
    core: { hub: {} }, dataDir: (...args) => join(dir, ...args), config: () => cfg, use: noop,
    onDispose(fn) { dispose.push(fn); }, isOwner: uid => uid === cfg.ownerQQ,
    log: { info: noop, debug: noop, warn: noop, error: noop }, ask: async () => "否",
  };
  let now = start;
  const turn = (uid, mid, text) => ({ mode: "must", receivedAt: now, triggers: [{ uid, t: now, mid, text }] });
  const info = groupTurn => ({ chatId, chat, groupTurn, senderId: groupTurn.triggers[0].uid, queryText: groupTurn.triggers[0].text });
  const confirm = (groupTurn, text, uid = groupTurn.triggers[0].uid) => ({
    kind: "out", chatId, groupTurn, confirmed: 1, answeredUids: [uid], continuityTargetUid: uid,
    continuityConfirmedText: text, spoken: "未经确认的内容", at: now,
  });
  return { api, cfg, hooks, routes, turn, info, confirm, clock: () => now, tick: () => now += 1000,
    send: (turn, sentCount = 0) => hooks.send[0]("稿", { ...info(turn), sentCount }),
    decide: (userId, wakeText, explicit = false, history = []) => hooks["group/decide"][0]({}, {
      msg: { chatId, userId, wakeText }, now, explicit, history, policy: { interjectChance: 0.1 }, timeWindowsHour: 12,
    }) };
}

test("registered hooks apply one natural persona, preserve custom cards and report only their source", t => {
  const f = fixture(t);
  const mod = chatModule.setup(f.api);
  const failed = Object.entries(mod.registrationStatus()).filter(([, v]) => v.status !== "ok");
  assert.deepEqual(failed, []);
  const card = readFileSync(new URL("../../../personas/kirino-user.md", import.meta.url), "utf8").split("---").slice(2).join("---").trim();
  const persona = text => f.hooks.persona.reduce((prior, fn) => fn(prior), text);
  assert.equal(persona(card), NATURAL_PERSONA);
  assert.deepEqual(mod.readStatus("/dialogue/status"), { enabled: true, lastSource: "natural" });
  assert.equal(persona(card + "修改"), card + "修改");
  assert.equal(mod.readStatus("/dialogue/status").lastSource, "custom");
  f.cfg.ext["kirino-chat"].naturalDialogueEnabled = false;
  assert.equal(persona(card), card);
});

test("role cues distinguish listening, practical help, mixed feelings and correction without rewarding familiarity", async t => {
  const f = fixture(t);
  const rel = registerRelationship(f.api, { now: f.clock });
  for (const [text, expectation] of [
    ["没进决赛，可我刷新了自己的纪录", /成绩和遗憾/],
    ["我就想吐槽，别教我怎么做", /不追问/],
    ["能帮我想个不用出门就能暂时把模型修好的办法吗", /用得上的一步/],
    ["我说的是封面，不是封底", /最新更正/],
    ["你会选哪款外套", /取舍/],
  ]) {
    const prepared = rel.prepare(f.info(f.turn(a, "12", text)), text);
    const notes = await rel.characterHints(text, prepared);
    assert.equal(notes.length, 2);
    assert.match(notes[1], expectation);
    assert.doesNotMatch(notes.join(""), /哥哥私聊/);
  }
});

test("same text in parallel turns retains the verified member or falls back to public style", t => {
  const f = fixture(t), rel = registerRelationship(f.api, { now: f.clock });
  const one = f.turn(a, "1", "有空吗"), two = f.turn(b, "2", "有空吗");
  for (const row of [one, two]) rel.prepare(f.info(row), "有空吗");
  const read = groupTurn => rel.replyContext({ chatId, userText: "有空吗", groupTurn }).scope;
  assert.equal(read(one), chatId + ":user:" + a);
  assert.equal(read(two), chatId + ":user:" + b);
  assert.equal(read(undefined), undefined);
});

test("corrections supersede a draft, but never cancel a merged reply that includes the update", async t => {
  const f = fixture(t);
  registerRhythm(f.api, f.clock);
  const old = f.turn(a, "1", "发车是明天");
  f.hooks.prompt[0]([], f.info(old));
  f.tick();
  assert.equal((await f.decide(a, "不对，改到后天了")).mode, "engaged");
  assert.equal(f.send(old), null);
  const merged = { ...old, triggers: [...old.triggers, ...f.turn(a, "2", "不对，改到后天了").triggers] };
  assert.equal(f.send(merged, 1), "稿");
  f.cfg.allow.groups = [];
  assert.equal(f.send(merged), null);
});

test("a pivot is local to one member, a stop invalidates affected batches even after reopening", async t => {
  const f = fixture(t);
  registerRhythm(f.api, f.clock);
  const old = f.turn(a, "1", "封面的配色"), other = f.turn(b, "2", "晚饭");
  f.hooks.activity[0](f.confirm(old, "选蓝色"));
  f.tick();
  await f.decide(a, "换个话题");
  assert.equal(f.send({ ...other, mode: "engaged" }), "稿");
  f.tick();
  await f.decide(a, "别再回我了");
  assert.equal(f.send({ ...old, triggers: [...old.triggers, ...other.triggers] }), null);
  f.tick();
  await f.decide(a, "时间呢", true);
  f.hooks.activity[0](f.confirm(f.turn(a, "3", "时间呢"), "明天"));
  assert.equal(f.send(old), null);
  assert.equal(f.send(other), "稿");
});

test("recalling an earlier source invalidates derived drafts, group erasure invalidates all pending members", t => {
  const f = fixture(t);
  const rhythm = registerRhythm(f.api, f.clock);
  for (const mid of ["1", "2"]) {
    f.hooks.activity[0](f.confirm(f.turn(a, mid, "标签"), "红色"));
    f.tick();
  }
  const old = f.turn(a, "3", "那就这样"), other = f.turn(b, "4", "另一件事");
  assert.match(f.hooks.prompt[0]([], f.info(old))[0].text, /红色/);
  f.tick();
  f.hooks.onebot[0]({ post_type: "notice", notice_type: "group_recall", group_id: 101, message_id: 1 });
  assert.equal(f.send(old), null);
  assert.equal(f.send(other), "稿");
  rhythm.invalidate(chatId);
  assert.equal(f.send(other), null);
});

test("prompt history rejects duplicate, contradictory, late and unbound confirmations", t => {
  const f = fixture(t);
  const ctx = createTurnContext({ clock: f.clock });
  const old = f.turn(a, "1", "草图");
  f.tick();
  const next = f.turn(a, "2", "成稿");
  const ack = f.confirm(next, "喜欢成稿");
  assert.equal(ctx.observe({ ...ack, continuityTargetUid: b }), false);
  assert.equal(ctx.observe({ ...ack, answeredUids: [a, b] }), false);
  assert.equal(ctx.observe(ack), true);
  assert.equal(ctx.observe(structuredClone(ack)), false);
  assert.equal(ctx.observe(f.confirm(old, "喜欢草图")), false);
  const mixed = { ...next, triggers: [...next.triggers, ...f.turn(b, "4", "晚饭").triggers] };
  assert.deepEqual(ctx.prior(f.info(mixed)), []);
  assert.deepEqual(ctx.prior({ ...f.info(mixed), directRequester: { uid: a, mid: "4" } }), []);
  assert.deepEqual(ctx.prior(f.info(next)), [{ user: "成稿", assistant: "喜欢成稿" }]);
});

test("late relevance verdict cannot close a new topic or suppress another member's answer", async t => {
  const f = fixture(t);
  let resolve, ready;
  const judging = new Promise(done => { ready = done; });
  f.api.ask = () => new Promise(done => { resolve = done; ready(); });
  registerRhythm(f.api, f.clock);
  f.hooks.activity[0](f.confirm(f.turn(a, "1", "晚饭"), "我喜欢咖喱"));
  f.tick();
  const pending = f.decide(a, "明天社团活动提前到早上");
  await judging;
  f.tick();
  const latest = f.turn(a, "2", "海报颜色");
  f.hooks.activity[0](f.confirm(latest, "颜色选蓝还是红？"));
  resolve("否");
  assert.equal((await pending).reply, false);
  f.tick();
  assert.match(f.hooks.prompt[0]([], f.info(f.turn(a, "3", "红")))[0].text, /颜色选蓝/);
  assert.equal((await f.decide(b, "哈哈")).reply, false);
});

test("owner request for space pauses proactive prompts even with learning disabled", t => {
  const f = fixture(t);
  const owner = { kind: "private", userId: "303", chatId: "private:303" };
  const prompt = registerOwnerSpeakup(f.api, null, f.clock, () => true);
  const groupTurn = { source: "speakup" };
  f.hooks.activity[0]({ ...owner, kind: "in", text: "先别问结果" });
  assert.equal(prompt([], { chat: owner, groupTurn }), null);
  assert.equal(f.hooks.send[0]([], { chatId: owner.chatId, groupTurn }), null);
  assert.equal(prompt([], { chat: owner, senderId: "303", groupTurn: { source: "private-reply" } }), undefined);
});

test("low impression cannot revive silence or flatten a serious answer", t => {
  const f = fixture(t);
  registerImpression(f.api, { bond: { applyImpression() {}, impressionView: () => ({ band: 0 }) },
    relationship: { replyContext: () => ({ scope: chatId + ":user:" + a }) } });
  assert.equal(f.hooks.reply[0](null, { chatId }), null);
  assert.equal(classifyOutboundMode("我不想活了"), "serious");
  assert.equal(f.hooks.reply[0]("先保证安全", { chatId, userText: "刚出车祸" }), "先保证安全");
  assert.equal(downshiftBrotherAddress("谢谢哥哥，你是我亲哥！"), "谢谢你，你是我的朋友！");
  assert.equal(downshiftBrotherAddress("电影里，他哥哥说了，哥斯拉来了"), "电影里，他哥哥说了，哥斯拉来了");
});

test("registered QQ hooks use confirmed family history, consume a short answer and leave it out of groups", async t => {
  const f = fixture(t);
  t.mock.timers.enable({ apis: ["Date"], now: f.clock() });
  f.api.onebot = async action => { assert.equal(action, "mark_msg_as_read"); };
  f.cfg.voice = { enabled: false };
  chatModule.setup(f.api);
  const uid = f.cfg.ownerQQ;
  const dm = { kind: "private", userId: uid, chatId: "private:" + uid };
  async function build(queryText, groupTurn, chat = dm) {
    const info = { chat, chatId: chat.chatId, senderId: uid, queryText, groupTurn };
    const msg = { ...chat, userId: uid, text: queryText, wakeText: queryText, mentioned: true };
    for (const hook of f.hooks.message) await hook(msg);
    let parts = [{ type: "text", text: queryText }];
    for (const hook of f.hooks.prompt) parts = await hook(parts, info);
    return parts.map(p => p.text).join("\n");
  }
  const initial = "帮我挑个挂件";
  const first = { source: "private-reply", receivedAt: f.clock() };
  assert.match(await build(initial, first), /哥哥私聊/);
  for (const hook of f.hooks.activity) await hook({ kind: "out", chatId: dm.chatId, userId: uid, userText: initial,
    groupTurn: first, confirmed: 1, continuityConfirmedText: "是挂包上还是放笔袋上？", at: f.clock() });
  f.tick();
  const next = await build("挂包上", { source: "private-reply", receivedAt: f.clock() });
  assert.match(next, /笔袋/);
  assert.match(next, /刚补上的信息/);
  const groupReply = await build("挂包上", f.turn(uid, "29", "挂包上"), chat);
  assert.doesNotMatch(groupReply, /哥哥私聊|笔袋|刚补上的信息/);
  f.cfg.ext["kirino-chat"].dialogueContinuityEnabled = false;
  assert.doesNotMatch(await build("挂包上", { source: "private-reply", receivedAt: f.clock() }), /笔袋|刚补上的信息/);
});

test("a late request for space in the same batch beats a more salient earlier keyword", async t => {
  const f = fixture(t);
  const rel = registerRelationship(f.api, { now: f.clock, interactions: {
    forTurn: () => ({ type: "impression", text: "梅露露", at: f.clock() }),
  } });
  const turn = f.turn(a, "1", "梅露露");
  turn.triggers.push(...f.turn(a, "2", "我只是想吐槽，别给我建议").triggers);
  const notes = await rel.characterHints("", rel.prepare(f.info(turn), "梅露露"));
  assert.match(notes.join(""), /不追问/);
  assert.doesNotMatch(notes.join(""), /兴奋短句/);
});
