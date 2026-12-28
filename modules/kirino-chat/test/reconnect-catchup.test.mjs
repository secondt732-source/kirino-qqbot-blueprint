import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { registerReconnectCatchup } from "../reconnect-catchup.mjs";

const BOT_QQ = "203";
const OWNER_QQ = "202";
const OTHER_QQ = "201";
const THIRD_QQ = "204";
const GROUP_A = "101";
const GROUP_B = "102";
const T0 = Date.parse("2026-12-27T12:00:00+08:00");
const SEC = (ms) => Math.floor(ms / 1000);

function textSeg(text) {
  return { type: "text", data: { text } };
}

function atSeg(qq) {
  return { type: "at", data: { qq: String(qq) } };
}

function createHarness(t, options = {}) {
  const dir = options.dir || mkdtempSync(join(tmpdir(), "kirino-catchup-"));
  if (!options.dir) t.after(() => rmSync(dir, { recursive: true, force: true }));

  const config = {
    enabled: true,
    dryRun: false,
    botQQ: BOT_QQ,
    ownerQQ: OWNER_QQ,
    allow: { groups: [GROUP_A, GROUP_B] },
    group: { wakeWords: ["桐乃", "高坂桐乃"] },
    ext: { "kirino-chat": {} },
    ...options.config,
  };

  const hooks = new Map();
  const routes = new Map();
  const intervals = [];
  const laters = [];
  const disposers = [];
  const logs = [];
  const calls = {
    onebot: [],
    think: [],
    sendText: [],
    sendSegments: [],
    reply: [],
  };

  let onebotState = options.onebotState ?? "connected";
  const histories = options.histories || {};
  const thinkImpl = options.thinkImpl || (async (prompt) => {
    calls.think.push(prompt);
    return "刚掉线没收到 刚才说啥啦";
  });
  const onebotImpl = options.onebotImpl || (async (action, params) => {
    calls.onebot.push({ action, params });
    if (action === "get_friend_msg_history") return { messages: histories[`private:${params.user_id}`] || [] };
    if (action === "get_group_msg_history") return { messages: histories[`group:${params.group_id}`] || [] };
    return {};
  });

  const api = {
    config: () => config,
    dataDir: (name) => join(dir, name),
    isOwner: (uid) => String(uid) === OWNER_QQ,
    core: {
      onebot: { get state() { return onebotState; } },
      http: { query: (req) => req?.query || {} },
    },
    log: {
      info: (m) => logs.push(["info", m]),
      warn: (m) => logs.push(["warn", m]),
      error: (m) => logs.push(["error", m]),
    },
    on: (name, fn) => hooks.set(name, [...(hooks.get(name) || []), fn]),
    route: (path, fn) => routes.set(path, fn),
    every: (ms, fn, label) => { intervals.push({ ms, fn, label }); return () => {}; },
    later: (ms, fn) => { laters.push({ ms, fn }); return () => {}; },
    onDispose: (fn) => { disposers.push(fn); return () => {}; },
    onebot: (action, params, opts) => onebotImpl(action, params, opts),
    think: (prompt, opts) => thinkImpl(prompt, opts),
    sendText: async (chatId, text) => { calls.sendText.push({ chatId, text }); },
    sendSegments: async (chatId, segs, tag) => { calls.sendSegments.push({ chatId, segs, tag }); },
    reply: async (msg, text) => { calls.reply.push({ msg, text }); },
  };

  registerReconnectCatchup(api);

  return {
    dir,
    api,
    config,
    calls,
    logs,
    intervals,
    laters,
    hooks,
    routes,
    histories,
    setOnebotState: (s) => { onebotState = s; },
    emitMessage: async (msg) => {
      let handled = false;
      for (const fn of hooks.get("message") || []) {
        if (await fn(msg)) handled = true;
      }
      return handled;
    },
    emitSend: (segs, info) => (hooks.get("send") || []).reduce((acc, fn) => fn(acc, info), segs),
    emitOnebot: (ev) => { for (const fn of hooks.get("onebot") || []) fn(ev); },
    runRoute: (path, query = {}) => routes.get(path)({ query }),
    dispose: () => { for (const fn of disposers) fn(); },
  };
}

test("owner private catch-up filters strictly, caps at four, persists handledIds, and sends one reply", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: T0 });
  const histories = {
    [`private:${OWNER_QQ}`]: [
      // Too old (>6h)
      { message_id: "p-old", user_id: OWNER_QQ, time: SEC(T0 - 7 * 3600_000), message: [textSeg("太早了")] },
      // Before bot's latest reply in history
      { message_id: "p-before-bot", user_id: OWNER_QQ, time: SEC(T0 - 3 * 3600_000), message: [textSeg("已回过")] },
      { message_id: "p-bot", user_id: BOT_QQ, time: SEC(T0 - 2 * 3600_000), message: [textSeg("收到啦")] },
      // Non-owner mixed in private history must be ignored
      { message_id: "p-stranger", user_id: OTHER_QQ, time: SEC(T0 - 90 * 60_000), message: [textSeg("冒充消息")] },
      // Already handled live
      { message_id: "p-seen", user_id: OWNER_QQ, time: SEC(T0 - 80 * 60_000), message: [textSeg("已实时处理")] },
      // Command skipped
      { message_id: "p-cmd", user_id: OWNER_QQ, time: SEC(T0 - 70 * 60_000), message: [textSeg("/群日报")] },
      // 5 valid missed owner messages -> only last 4 kept
      { message_id: "p-1", user_id: OWNER_QQ, time: SEC(T0 - 60 * 60_000), message: [textSeg("第一条")] },
      { message_id: "p-2", user_id: OWNER_QQ, time: SEC(T0 - 50 * 60_000), message: [textSeg("第二条 "), { type: "image", data: { summary: "[截图]" } }] },
      { message_id: "p-3", user_id: OWNER_QQ, time: SEC(T0 - 40 * 60_000), message: [{ type: "record", data: {} }] },
      { message_id: "p-4", user_id: OWNER_QQ, time: SEC(T0 - 30 * 60_000), message: [{ type: "forward", data: {} }] },
      { message_id: "p-5", user_id: OWNER_QQ, time: SEC(T0 - 20 * 60_000), message: [textSeg("第五条")] },
      // Inside 25s live grace window
      { message_id: "p-live", user_id: OWNER_QQ, time: SEC(T0 - 10_000), message: [textSeg("刚发的别抢")] },
    ],
  };

  const h = createHarness(t, { histories });
  await h.emitMessage({ chatId: `private:${OWNER_QQ}`, userId: OWNER_QQ, messageId: "p-seen", text: "已实时处理" });

  const report = await h.runRoute("/catchup/run");
  assert.equal(report.ok, true);
  assert.equal(report.recoveredChats, 1);
  assert.equal(report.recoveredMsgs, 4);
  assert.equal(h.calls.think.length, 1);
  assert.doesNotMatch(h.calls.think[0], /第一条|太早了|已回过|冒充消息|已实时处理|群日报|刚发的别抢/);
  assert.match(h.calls.think[0], /第二条 \[截图\]/);
  assert.match(h.calls.think[0], /\[语音\]/);
  assert.match(h.calls.think[0], /\[合并转发\]/);
  assert.match(h.calls.think[0], /第五条/);
  assert.equal(h.calls.sendText.length, 1);
  assert.equal(h.calls.sendText[0].chatId, `private:${OWNER_QQ}`);
  assert.equal(h.calls.sendSegments.length, 0);

  const saved = JSON.parse(readFileSync(join(h.dir, "catchup-state.json"), "utf8"));
  for (const id of ["p-seen", "p-2", "p-3", "p-4", "p-5"]) {
    assert.ok(saved.handledIds.includes(id), `expected handledIds to contain ${id}`);
  }
  assert.equal(saved.stats.privateRecovered, 4);

  // Re-running with force must not double-reply to the same messages
  const second = await h.runRoute("/catchup/run");
  assert.equal(second.recoveredChats, 0);
  assert.equal(h.calls.sendText.length, 1);
});

test("group catch-up requires explicit mention or wake word, targets single sender with @, and drops @ for multiple senders", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: T0 });
  const histories = {
    [`group:${GROUP_A}`]: [
      // Too old (>3h) even though it mentions Kirino
      { message_id: "g-old", user_id: OTHER_QQ, time: SEC(T0 - 4 * 3600_000), message: [textSeg("桐乃早")] },
      // Before bot's latest group reply in history -> must ignore
      { message_id: "ga-before-bot", user_id: OTHER_QQ, time: SEC(T0 - 70 * 60_000), message: [textSeg("桐乃之前")] },
      { message_id: "ga-bot", user_id: BOT_QQ, time: SEC(T0 - 60 * 60_000), message: [textSeg("我在呢")] },
      // Normal chatter without @ or wake word -> must ignore
      { message_id: "g-noise", user_id: OTHER_QQ, time: SEC(T0 - 50 * 60_000), message: [textSeg("今晚吃啥")] },
      // Command mentioning wake word -> skipped
      { message_id: "g-cmd", user_id: OTHER_QQ, time: SEC(T0 - 45 * 60_000), message: [textSeg("/好感度 桐乃")] },
      // Single sender, 4 valid hits -> caps at last 3
      { message_id: "ga-1", user_id: OTHER_QQ, sender: { card: "群友甲" }, time: SEC(T0 - 40 * 60_000), message: [textSeg("桐乃1")] },
      { message_id: "ga-2", user_id: OTHER_QQ, sender: { card: "群友甲" }, time: SEC(T0 - 35 * 60_000), message: [atSeg(BOT_QQ), textSeg(" 在吗")] },
      { message_id: "ga-3", user_id: OTHER_QQ, sender: { card: "群友甲" }, time: SEC(T0 - 30 * 60_000), message: [textSeg("高坂桐乃看图")] },
      { message_id: "ga-4", user_id: OTHER_QQ, sender: { card: "群友甲" }, time: SEC(T0 - 25 * 60_000), message: [textSeg("桐乃最后一条")] },
      // Live grace window (<25s)
      { message_id: "ga-live", user_id: OTHER_QQ, time: SEC(T0 - 5_000), message: [atSeg(BOT_QQ), textSeg("刚发")] },
    ],
    [`group:${GROUP_B}`]: [
      { message_id: "gb-1", user_id: OTHER_QQ, sender: { nickname: "甲" }, time: SEC(T0 - 30 * 60_000), message: [textSeg("桐乃在不在")] },
      { message_id: "gb-2", user_id: THIRD_QQ, sender: { nickname: "乙" }, time: SEC(T0 - 20 * 60_000), message: [atSeg(BOT_QQ), textSeg(" 帮看看")] },
    ],
  };

  const h = createHarness(t, { histories });
  const runPromise = h.runRoute("/catchup/run");
  // Advance past the two 3.5s per-group stagger sleeps cleanly
  for (let i = 0; i < 6; i++) {
    await Promise.resolve();
    t.mock.timers.tick(3600);
    await new Promise((r) => setImmediate(r));
  }
  const report = await runPromise;

  assert.equal(report.ok, true);
  assert.equal(report.recoveredChats, 2);
  assert.equal(report.recoveredMsgs, 5);

  // Group A: single sender -> sendSegments with at segment
  assert.equal(h.calls.sendSegments.length, 1);
  assert.equal(h.calls.sendSegments[0].chatId, `group:${GROUP_A}`);
  assert.deepEqual(h.calls.sendSegments[0].segs[0], { type: "at", data: { qq: OTHER_QQ } });
  assert.equal(h.calls.sendSegments[0].tag, "reconnect-catchup");
  assert.doesNotMatch(h.calls.think[0], /桐乃早|桐乃之前|今晚吃啥|好感度|桐乃1|刚发/);
  assert.match(h.calls.think[0], /桐乃最后一条/);

  // Group B: multiple senders -> sendText without @
  assert.equal(h.calls.sendText.length, 1);
  assert.equal(h.calls.sendText[0].chatId, `group:${GROUP_B}`);
});

test("dryRun, disabled, standard-only, disconnected, and concurrency lock all block outbound writes", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: T0 });
  const histories = {
    [`private:${OWNER_QQ}`]: [
      { message_id: "p-1", user_id: OWNER_QQ, time: SEC(T0 - 600_000), message: [textSeg("漏掉的话")] },
    ],
  };

  const h = createHarness(t, { histories });

  // dry=1 previews without side effects
  const dry = await h.runRoute("/catchup/run", { dry: "1" });
  assert.equal(dry.ok, true);
  assert.equal(dry.dryRun, true);
  assert.equal(dry.recoveredChats, 1);
  assert.equal(dry.recoveredMsgs, 1);
  assert.equal(h.calls.think.length, 0);
  assert.equal(h.calls.sendText.length, 0);
  assert.equal(existsSync(join(h.dir, "catchup-state.json")), false);

  // Disconnected
  h.setOnebotState("disconnected");
  assert.deepEqual(await h.runRoute("/catchup/run"), {
    ok: false, reason: "onebot not connected", recoveredChats: 0, recoveredMsgs: 0,
  });
  h.setOnebotState("connected");

  // Bot disabled / dryRun config
  h.config.enabled = false;
  assert.equal((await h.runRoute("/catchup/run")).reason, "bot disabled");
  h.config.enabled = true;
  h.config.dryRun = true;
  assert.equal((await h.runRoute("/catchup/run")).reason, "bot disabled");
  h.config.dryRun = false;

  // Standard-only gateway mode
  h.config.ext["kirino-chat"].onebotStandardOnly = true;
  assert.deepEqual(await h.runRoute("/catchup/run"), {
    ok: true, skipped: true, reason: "standard-only", recoveredChats: 0, recoveredMsgs: 0,
  });
  delete h.config.ext["kirino-chat"].onebotStandardOnly;

  // Concurrency lock when a run is in flight
  let releaseThink;
  const hLock = createHarness(t, {
    histories,
    thinkImpl: () => new Promise((resolve) => { releaseThink = () => resolve("回复"); }),
  });
  const firstRun = hLock.runRoute("/catchup/run");
  await new Promise((r) => setImmediate(r));
  const concurrent = await hLock.runRoute("/catchup/run");
  assert.deepEqual(concurrent, { ok: false, reason: "already running", recoveredChats: 0, recoveredMsgs: 0 });
  releaseThink();
  await firstRun;
  assert.equal(hLock.calls.sendText.length, 1);
});

test("manual catch-up command is owner-only and live send hook prevents catching up older messages", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: T0 });
  const histories = {
    [`private:${OWNER_QQ}`]: [
      { message_id: "p-old-live", user_id: OWNER_QQ, time: SEC(T0 - 600_000), message: [textSeg("已被实时回复")] },
    ],
  };

  const h = createHarness(t, { histories });

  // Non-owner cannot trigger manual catch-up
  const nonOwnerHandled = await h.emitMessage({ chatId: `group:${GROUP_A}`, userId: OTHER_QQ, text: "补漏" });
  assert.equal(nonOwnerHandled, false);
  assert.equal(h.calls.onebot.length, 0);
  assert.equal(h.calls.reply.length, 0);

  // Live outgoing reply updates lastBotReplyAt -> older message is not recovered
  h.emitSend([textSeg("ok")], { chatId: `private:${OWNER_QQ}` });
  const ownerHandled = await h.emitMessage({ chatId: `private:${OWNER_QQ}`, userId: OWNER_QQ, text: "/补漏" });
  assert.equal(ownerHandled, true);
  assert.equal(h.calls.think.length, 0);
  assert.equal(h.calls.reply.length, 1);
  assert.match(h.calls.reply[0].text, /没有漏回/);

  // With a fresh missed message strictly after lastBotReplyAt (T0) and >25s old at T0+90s
  histories[`private:${OWNER_QQ}`].push({
    message_id: "p-new", user_id: OWNER_QQ, time: SEC(T0 + 30_000), message: [textSeg("新消息")],
  });
  t.mock.timers.tick(90_000);
  const ownerSecond = await h.emitMessage({ chatId: `private:${OWNER_QQ}`, userId: OWNER_QQ, text: "重连补漏" });
  assert.equal(ownerSecond, true);
  assert.equal(h.calls.sendText.length, 1);
  assert.match(h.calls.reply[1].text, /1 个聊天.*1 条/);
});

test("state persists across restart, ring buffer caps handledIds, and corrupt state file fails safe", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: T0 });
  const dir = mkdtempSync(join(tmpdir(), "kirino-catchup-persist-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const histories = {
    [`private:${OWNER_QQ}`]: [
      { message_id: "live-460", user_id: OWNER_QQ, time: SEC(T0 - 600_000), message: [textSeg("已见过")] },
    ],
  };

  const h1 = createHarness(t, { dir, histories });
  for (let i = 1; i <= 460; i++) {
    await h1.emitMessage({ chatId: `group:${GROUP_A}`, userId: OTHER_QQ, messageId: `live-${i}`, text: "hi" });
  }
  h1.dispose();

  const saved = JSON.parse(readFileSync(join(dir, "catchup-state.json"), "utf8"));
  assert.equal(saved.handledIds.length, 400);
  assert.ok(saved.handledIds.includes("live-460"));
  assert.ok(!saved.handledIds.includes("live-1"));

  // Fresh instance loads persisted handledIds and skips live-460
  const h2 = createHarness(t, { dir, histories });
  const report = await h2.runRoute("/catchup/run");
  assert.equal(report.recoveredChats, 0);
  assert.equal(h2.runRoute("/catchup/status").trackedHandledIds, 400);

  // Corrupt JSON state file does not crash registration
  const badDir = mkdtempSync(join(tmpdir(), "kirino-catchup-bad-"));
  t.after(() => rmSync(badDir, { recursive: true, force: true }));
  writeFileSync(join(badDir, "catchup-state.json"), "{not-valid-json", "utf8");
  const hBad = createHarness(t, { dir: badDir, histories: {} });
  assert.equal(hBad.runRoute("/catchup/status").trackedHandledIds, 0);
});

test("automatic triggers debounce reconnects, respect 5m cooldown, respond to state transitions, and clean up on dispose", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: T0 });
  const h = createHarness(t, { onebotState: "disconnected", histories: {} });

  // Boot check establishes prevObState = "disconnected"
  const boot = h.laters.find((x) => x.ms === 18_000);
  assert.ok(boot);
  boot.fn();
  assert.equal(h.calls.onebot.length, 0);

  // Poll detects disconnected -> connected and schedules catch-up in 12s
  const poll = h.intervals.find((x) => x.ms === 15_000);
  assert.ok(poll);
  h.setOnebotState("connected");
  poll.fn();
  // Lifecycle connect event shortly after debounces/replaces the previous timer
  h.emitOnebot({ post_type: "meta_event", meta_event_type: "lifecycle", sub_type: "connect" });

  t.mock.timers.tick(12_000);
  await new Promise((r) => setImmediate(r));
  // 1 owner private + 2 groups = 3 history lookups
  assert.equal(h.calls.onebot.length, 3);

  // Immediate second lifecycle connect hits 5-minute AUTO_COOLDOWN_MS
  h.emitOnebot({ post_type: "meta_event", meta_event_type: "lifecycle", sub_type: "connect" });
  t.mock.timers.tick(12_000);
  await new Promise((r) => setImmediate(r));
  assert.equal(h.calls.onebot.length, 3);

  // Dispose cancels pending scheduled timer
  h.emitOnebot({ post_type: "meta_event", meta_event_type: "lifecycle", sub_type: "connect" });
  h.dispose();
  t.mock.timers.tick(6 * 60_000);
  await new Promise((r) => setImmediate(r));
  assert.equal(h.calls.onebot.length, 3);

  // Boot check triggers automatically when already connected at startup
  const hBoot = createHarness(t, { onebotState: "connected", histories: {} });
  const bootConnected = hBoot.laters.find((x) => x.ms === 18_000);
  assert.ok(bootConnected);
  bootConnected.fn();
  await new Promise((r) => setImmediate(r));
  assert.equal(hBoot.calls.onebot.length, 3);
});

test("history fetch errors and empty or failed think calls stay isolated and release running lock", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: T0 });
  let thinkCount = 0;
  const h = createHarness(t, {
    onebotImpl: async (action, params) => {
      if (action === "get_friend_msg_history") throw new Error("owner hist boom");
      if (params.group_id === Number(GROUP_A)) throw new Error("group A boom");
      return {
        messages: [
          { message_id: "gb-ok", user_id: OTHER_QQ, time: SEC(T0 - 60_000), message: [textSeg("桐乃测试")] },
        ],
      };
    },
    thinkImpl: async () => {
      thinkCount++;
      if (thinkCount === 1) return "   ";
      throw new Error("llm timeout");
    },
  });

  const run1 = h.runRoute("/catchup/run");
  for (let i = 0; i < 4; i++) {
    await Promise.resolve();
    t.mock.timers.tick(3600);
    await new Promise((r) => setImmediate(r));
  }
  const res1 = await run1;
  assert.equal(res1.ok, true);
  assert.equal(res1.recoveredChats, 1);
  assert.equal(h.calls.sendText.length, 0);
  assert.equal(h.calls.sendSegments.length, 0);
  assert.ok(h.logs.some(([lvl, m]) => lvl === "warn" && m.includes("私聊历史检索失败")));
  assert.ok(h.logs.some(([lvl, m]) => lvl === "warn" && m.includes(`群 ${GROUP_A} 历史检索失败`)));

  // Lock must be released; a later run executes cleanly instead of reporting "already running"
  const res2 = await h.runRoute("/catchup/run");
  assert.equal(res2.ok, true);
  assert.equal(res2.recoveredChats, 0);
  assert.equal(h.runRoute("/catchup/status").ok, true);
});

test("empty or whitespace botQQ never matches missing @ target or missing history sender", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: T0 });
  for (const botQQ of ["", "   ", undefined]) {
    const histories = {
      [`private:${OWNER_QQ}`]: [
        // Missing user_id must not be mistaken for bot reply when botQQ is empty
        { message_id: "p-no-uid", time: SEC(T0 - 5 * 60_000), message: [textSeg("无发送者")] },
        { message_id: "p-owner", user_id: OWNER_QQ, time: SEC(T0 - 10 * 60_000), message: [textSeg("主人漏信")] },
      ],
      [`group:${GROUP_A}`]: [
        // Missing or empty data.qq on @ segment must not match empty botQQ
        { message_id: "ga-empty-at", user_id: OTHER_QQ, time: SEC(T0 - 60_000), message: [{ type: "at", data: {} }, textSeg(" 大家好")] },
        { message_id: "ga-blank-at", user_id: OTHER_QQ, time: SEC(T0 - 50_000), message: [{ type: "at", data: { qq: "" } }, textSeg(" 有人吗")] },
      ],
      [`group:${GROUP_B}`]: [
        // Missing user_id must not advance lastBotTs, and wake word still triggers catch-up
        { message_id: "gb-no-uid", time: SEC(T0 - 60_000), message: [textSeg("系统占位")] },
        { message_id: "gb-wake", user_id: OTHER_QQ, time: SEC(T0 - 120_000), message: [textSeg("桐乃帮看看")] },
      ],
    };

    const h = createHarness(t, { config: { botQQ }, histories });
    const runPromise = h.runRoute("/catchup/run");
    for (let i = 0; i < 4; i++) {
      await Promise.resolve();
      t.mock.timers.tick(3600);
      await new Promise((r) => setImmediate(r));
    }
    const report = await runPromise;

    assert.equal(report.ok, true);
    assert.equal(report.recoveredChats, 2);
    assert.equal(report.recoveredMsgs, 2);
    assert.deepEqual(report.details.map((d) => d.chatId), [`private:${OWNER_QQ}`, `group:${GROUP_B}`]);
    assert.equal(h.calls.sendText.length, 1);
    assert.equal(h.calls.sendText[0].chatId, `private:${OWNER_QQ}`);
    assert.equal(h.calls.sendSegments.length, 1);
    assert.equal(h.calls.sendSegments[0].chatId, `group:${GROUP_B}`);
  }
});

test("group history reads run concurrently while outbound group sends stay staggered", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: T0 });
  const started = [];
  const resolvers = new Map();
  const h = createHarness(t, {
    onebotImpl: (action, params) => {
      if (action === "get_friend_msg_history") return Promise.resolve({ messages: [] });
      if (action === "get_group_msg_history") {
        started.push(String(params.group_id));
        return new Promise((resolve) => { resolvers.set(String(params.group_id), resolve); });
      }
      return Promise.resolve({});
    },
  });

  const runPromise = h.runRoute("/catchup/run");
  await new Promise((r) => setImmediate(r));
  // Both group read-only history fetches must be in flight before either resolves
  assert.deepEqual(started.sort(), [GROUP_A, GROUP_B]);

  resolvers.get(GROUP_A)({
    messages: [{ message_id: "ga-1", user_id: OTHER_QQ, time: SEC(T0 - 60_000), message: [textSeg("桐乃A")] }],
  });
  resolvers.get(GROUP_B)({
    messages: [{ message_id: "gb-1", user_id: OTHER_QQ, time: SEC(T0 - 60_000), message: [textSeg("桐乃B")] }],
  });
  await new Promise((r) => setImmediate(r));

  // Group A sent, Group B held back by 3.5s send stagger
  assert.equal(h.calls.sendSegments.length, 1);
  assert.equal(h.calls.sendSegments[0].chatId, `group:${GROUP_A}`);
  t.mock.timers.tick(3400);
  await new Promise((r) => setImmediate(r));
  assert.equal(h.calls.sendSegments.length, 1);
  t.mock.timers.tick(200);
  await new Promise((r) => setImmediate(r));
  assert.equal(h.calls.sendSegments.length, 2);
  assert.equal(h.calls.sendSegments[1].chatId, `group:${GROUP_B}`);
  t.mock.timers.tick(3600);
  await new Promise((r) => setImmediate(r));
  const report = await runPromise;
  assert.equal(report.recoveredChats, 2);
});
