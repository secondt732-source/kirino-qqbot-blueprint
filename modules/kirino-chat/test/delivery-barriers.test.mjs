import assert from "node:assert/strict";
import test from "node:test";
import { registerRhythm } from "../behavior.mjs";

const group = "group:101", a = "201", b = "202";
function fixture() {
  let now = 1000;
  const hooks = {};
  const settings = { naturalDialogueEnabled: true };
  const rhythm = registerRhythm({
    config: () => ({ persona: { current: "kirino-user" }, ext: { "kirino-chat": settings } }),
    on: (name, fn) => { hooks[name] = fn; },
    route() {},
  }, () => now);
  function input(kind, text, uid = a) {
    const chatId = kind === "group" ? group : "private:" + uid;
    const receivedAt = ++now;
    const groupTurn = kind === "group"
      ? { mode: "must", receivedAt, triggers: [{ uid, text, t: now, mid: String(now) }] }
      : { source: "private-reply", receivedAt };
    return { chat: { kind, chatId, userId: uid }, chatId, senderId: uid, queryText: text, groupTurn };
  }
  return {
    settings, prior: rhythm.prior,
    group: (text, uid) => input("group", text, uid),
    dm: (text, uid) => input("private", text, uid),
    prompt: info => hooks.prompt([], info),
    message: (text, uid = a) => hooks.message({
      kind: "private", chatId: "private:" + uid, userId: uid, wakeText: text, timeWindowsAt: ++now,
    }),
    decide: (info, explicit = true) => hooks["group/decide"]({}, {
      msg: { chatId: group, userId: info.senderId, wakeText: info.queryText }, explicit, history: [],
      now: info.groupTurn.receivedAt, policy: { interjectChance: 0.1 }, timeWindowsHour: 12,
    }),
    reply: info => hooks.reply("稿", info),
    send: (info, sentCount = 0) => hooks.send("稿", { ...info, sentCount }),
    confirm: (info, text) => hooks.activity({
      kind: "out", chatId: info.chatId, groupTurn: info.groupTurn, confirmed: 1, at: ++now,
      userId: info.senderId, userText: info.queryText, spoken: "没送达的问句？", continuityConfirmedText: text,
      ...(info.chat.kind === "group" && { answeredUids: [info.senderId], continuityTargetUid: info.senderId }),
    }),
  };
}

test("a partial delivery cannot turn a draft question into an invitation", async () => {
  const f = fixture();
  f.confirm(f.group("挑颜色"), "你挑红的？");
  const late = f.group("色卡");
  f.confirm(f.group("还没想好"), undefined);
  f.confirm(late, "有喜欢的吗？");
  const ack = f.group("嗯");
  assert.equal((await f.decide(ack, false)).reply, false);
  assert.deepEqual(f.prior(ack).map(row => row.assistant), ["你挑红的？"]);
  f.confirm(f.group("再看看"), "色卡".repeat(160) + "那就蓝的？");
  assert.equal((await f.decide(f.group("嗯"), false)).reply, true);
  f.settings.naturalDialogueEnabled = false;
  f.confirm(f.group("旧宿主"), undefined);
  assert.equal((await f.decide(f.group("嗯"), false)).reply, true);
});

test("a private correction stops in-flight bubbles even during merging, preserving confirmed context", () => {
  const f = fixture();
  f.confirm(f.dm("约个时间"), "周几？");
  const old = f.dm("周二"), other = f.dm("周五", b);
  f.prompt(old);
  f.prompt(other);
  const merged = f.dm("下午\n不对，周三");
  assert.equal(f.message("不对，周三"), false);
  assert.equal(f.send(old, 1), null);
  assert.equal(f.send(other, 1), "稿");
  assert.match(f.prompt(merged)[0].text, /周几/);
  assert.equal(f.send(merged), "稿");
  f.confirm(merged, "那就周三");
  f.confirm(old, "周二见");
  const next = f.dm("几点");
  assert.equal(f.prior(next).at(-1).assistant, "那就周三");
  assert.doesNotMatch(JSON.stringify(f.prior(next)), /周二见/);
  f.settings.dialogueContinuityEnabled = false;
  assert.deepEqual(f.prior(next), []);
});

test("private prompt alone invalidates stale first replies, but only a pivot discards prior context", () => {
  const f = fixture();
  f.confirm(f.dm("剪片子"), "还剩两秒？");
  const old = f.dm("片尾"), edit = f.dm("我说的是片头"), pivot = f.dm("换个话题，晚饭呢");
  f.prompt(old);
  assert.match(f.prompt(edit)[0].text, /两秒/);
  assert.equal(f.reply(old), null);
  assert.equal(f.send(old), null);
  assert.equal(f.send(edit), "稿");
  assert.deepEqual(f.prompt(pivot), []);
  assert.equal(f.send(edit), null);
  assert.equal(f.send(pivot), "稿");
  f.confirm(pivot, "咖喱");
  f.confirm(edit, "片头");
  assert.deepEqual(f.prior(f.dm("辣吗")), [{ user: pivot.queryText, assistant: "咖喱" }]);
});

test("corrections do not cancel strangers, proactive messages or legacy private turns", () => {
  const f = fixture();
  const old = f.dm("周二");
  f.prompt(old);
  f.message("不对，周三", b);
  assert.equal(f.send(old, 1), "稿");
  f.message("不对，周四");
  assert.equal(f.send(old, 1), null);
  assert.equal(f.send({ ...old, groupTurn: { ...old.groupTurn, source: "speakup" } }), "稿");
  f.settings.naturalDialogueEnabled = false;
  const legacy = f.dm("红色");
  f.prompt(legacy);
  f.message("不对，蓝色");
  f.prompt(f.dm("不对，蓝色"));
  assert.equal(f.send(legacy, 1), "稿");
});

test("explicit group pivots block only the old sender's draft, including late confirmations", async () => {
  const f = fixture();
  f.confirm(f.group("接力"), "第三棒？");
  const old = f.group("是啊"), other = f.group("挑颜色", b), edit = f.group("不对，第四棒");
  await f.decide(edit);
  assert.equal(f.send(old), null);
  assert.match(f.prompt(edit)[0].text, /第三棒/);
  const pivot = f.group("换个话题，晚饭呢");
  await f.decide(pivot);
  assert.equal(f.send(edit), null);
  assert.equal(f.send(other, 1), "稿");
  assert.deepEqual(f.prompt(pivot), []);
  assert.equal(f.send(pivot), "稿");
  f.confirm(pivot, "亲子饭");
  f.confirm(edit, "接力赛");
  assert.deepEqual(f.prior(f.group("好吃吗")), [{ user: pivot.queryText, assistant: "亲子饭" }]);
});

test("merged group pivot keeps only the new topic and does not erase a different direct requester's context", async () => {
  const f = fixture();
  f.confirm(f.group("封面", b), "蓝色");
  const old = f.group("接力赛"), pivot = f.group("换个话题，午饭"), other = f.group("选什么", b);
  await f.decide(pivot);
  const merged = { ...pivot, groupTurn: { ...old.groupTurn, triggers: [...old.groupTurn.triggers, ...pivot.groupTurn.triggers] } };
  assert.deepEqual(f.prompt(merged), []);
  assert.equal(f.send(merged), "稿");
  f.confirm(merged, "咖喱");
  assert.deepEqual(f.prior(f.group("几人份")), [{ user: pivot.queryText, assistant: "咖喱" }]);
  const mixed = { ...other, queryText: pivot.queryText, directRequester: other.groupTurn.triggers[0],
    groupTurn: { ...other.groupTurn, triggers: [...pivot.groupTurn.triggers, ...other.groupTurn.triggers] } };
  assert.match(f.prompt(mixed)[0].text, /蓝色/);
});
