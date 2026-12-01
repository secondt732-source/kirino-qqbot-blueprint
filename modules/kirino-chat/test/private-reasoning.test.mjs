import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate as settle, setTimeout as wait } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import test from "node:test";
import { registerPrivateReasoning } from "../private-reasoning.mjs";
import { patchChatEffort } from "../../../scripts/patch-aurabot-chat-effort.mjs";
import { patchGroupRhythmFile } from "../../../scripts/patch-aurabot-group-rhythm.mjs";
import { patchOutboundFile } from "../../../scripts/patch-aurabot-outbound-mode.mjs";
import { patchPrivateReasoningFile } from "../../../scripts/patch-aurabot-private-reasoning.mjs";
import { patchQuietFile } from "../../../scripts/patch-aurabot-quiet.mjs";
import { patchTimeWindowsFile } from "../../../scripts/patch-aurabot-time-windows.mjs";
import { patchTyping } from "../../../scripts/patch-aurabot-typing.mjs";
import { patchVoiceTailFile } from "../../../scripts/patch-aurabot-voice-tail.mjs";

const ALICE = { kind: "private", chatId: "private:201", userId: "201" };
const BOB = { kind: "private", chatId: "private:202", userId: "202" };
const GROUP = { kind: "group", chatId: "group:101", groupId: "101", userId: ALICE.userId };
const MODEL = { provider: "fixture", model: "fixture", reasoningEffort: "high" };
const body = (text) => [{ type: "text", text }];
const turnFor = (text, chat = ALICE) => ({ text, senderId: chat.userId, sessionId: "session-" + chat.userId });

function router(settings = { privateReasoningEnabled: true }) {
  const config = { ext: { "kirino-chat": settings } };
  let hook;
  let at = 0;
  registerPrivateReasoning({ config: () => config, on: (name, fn) => {
    assert.equal(name, "model");
    hook = fn;
  } }, () => at);
  return {
    hook, config,
    route: (text, chat = ALICE, turn = turnFor(text, chat)) => hook(MODEL, chat, turn)?.reasoningEffort,
    elapse: (ms) => { at += ms; },
  };
}

test("private intent rules request medium for chat and high for consultation, conflict and guides", () => {
  const { route } = router();
  assert.equal(route("今天吃了面"), "medium");
  for (const input of ["想找你做个人生咨询", "我和朋友吵架了", "要不要转行", "有纯水队通关攻略吗", "先想想\n给我个配队思路"]) {
    assert.equal(route(input), "high", input);
  }
});

test("short merged follow-ups stay high up to three turns and repeated lookups do not consume extra turns", () => {
  const { hook, route } = router();
  assert.equal(route("想听听你的建议"), "high");
  const next = turnFor("嗯嗯\n然后呢？");
  assert.equal(hook(MODEL, ALICE, next).reasoningEffort, "high");
  assert.equal(hook(MODEL, ALICE), undefined);
  assert.equal(hook(MODEL, ALICE, next).reasoningEffort, "high");
  assert.equal(route("那我该怎么说？"), "high");
  assert.equal(route("还有呢？"), "high");
  assert.equal(route("继续"), "medium");
});

test("the follow-up window does not leak across peers, reset sessions, topic switches, timeouts or overrides", () => {
  const { route, elapse } = router();
  assert.equal(route("人生咨询"), "high");
  assert.equal(route("然后呢？", BOB), "medium");
  assert.equal(route("然后呢？"), "high");
  assert.equal(route("换个话题，今天下雨吗"), "medium");
  assert.equal(route("然后呢？"), "medium");
  assert.equal(route("人生咨询"), "high");
  assert.equal(route("然后呢？", ALICE, { ...turnFor("然后呢？"), sessionId: "new-session" }), "medium");
  assert.equal(route("人生咨询"), "high");
  elapse(10 * 60_000);
  assert.equal(route("然后呢？"), "medium");
  assert.equal(route("人生咨询"), "high");
  assert.equal(route("然后呢？", ALICE, { ...turnFor("然后呢？"), explicitEffort: true }), undefined);
  assert.equal(route("然后呢？"), "medium");
});

test("disabled routing and inputs without a verified private sender retain the original model selection", () => {
  const { hook, route, config } = router();
  assert.equal(hook(MODEL, GROUP, turnFor("人生咨询")), undefined);
  assert.equal(hook(MODEL, ALICE, { ...turnFor("人生咨询"), senderId: BOB.userId }), undefined);
  assert.equal(hook(MODEL, { ...ALICE, chatId: BOB.chatId }, turnFor("人生咨询")), undefined);
  assert.equal(hook(MODEL, ALICE, { ...turnFor("人生咨询"), sessionId: "" }), undefined);
  assert.equal(route("人生咨询"), "high");
  config.ext["kirino-chat"].privateReasoningEnabled = false;
  assert.equal(route("人生咨询"), undefined);
  config.ext["kirino-chat"].privateReasoningEnabled = true;
  assert.equal(route("然后呢？"), "medium");
  assert.equal(router({}).route("人生咨询"), undefined);
});

const HUB = "src/chat/hub.js";
const HOST = "src/host.js";
const POLICY = "src/chat/group-policy.js";
const CHAT_MODEL = "src/chat/chat-model.js";
const importFrom = (root, file) => import(pathToFileURL(join(root, file)).href);

function hostFixture(t) {
  const base = process.env.AURABOT_PLUGIN_DIR;
  if (!base) { t.skip("缺少宿主路径"); return undefined; }
  const root = mkdtempSync(join(tmpdir(), "kirino-private-reasoning-host-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  cpSync(join(base, "src"), join(root, "src"), { recursive: true });
  cpSync(join(base, "package.json"), join(root, "package.json"));
  const read = (file) => readFileSync(join(root, file), "utf8");
  const write = (file, source) => writeFileSync(join(root, file), source);
  const cli = fileURLToPath(new URL("../../../scripts/patch-aurabot-private-reasoning.mjs", import.meta.url));
  const run = (...args) => execFileSync(process.execPath, [cli, ...args, root], { encoding: "utf8" });
  let hub = read(HUB);
  for (const patch of [patchQuietFile, patchTimeWindowsFile]) hub = patch(HUB, hub);
  hub = patchTyping(hub);
  for (const patch of [patchVoiceTailFile, patchOutboundFile, patchGroupRhythmFile]) hub = patch(HUB, hub);
  write(HUB, hub);
  write(POLICY, patchGroupRhythmFile(POLICY, read(POLICY)));
  const reply = "src/chat/reply.js";
  write(reply, patchOutboundFile(reply, read(reply)));
  write(CHAT_MODEL, patchChatEffort(read(CHAT_MODEL)));
  return { root, read, run };
}

test("private reasoning patch applies idempotently and rolls back byte for byte with earlier patches", (t) => {
  const f = hostFixture(t);
  if (!f) return;
  const before = [f.read(HUB), f.read(HOST)];
  f.run();
  const applied = [f.read(HUB), f.read(HOST)];
  assert.match(applied[1], /filterSync\('model', sel, chat, turn\)/);
  for (const path of [HUB, HOST]) execFileSync(process.execPath, ["--check", join(f.root, path)]);
  f.run();
  assert.deepEqual([f.read(HUB), f.read(HOST)], applied);
  f.run("--revert");
  f.run("--revert");
  assert.deepEqual([f.read(HUB), f.read(HOST)], before);
  assert.throws(() => patchPrivateReasoningFile(HUB, "incompatible host"), /未识别/);
});

test("patched Aurabot selects from actual private queues at followup and preserves steer, group, proactive and unsupported paths", async (t) => {
  const f = hostFixture(t);
  if (!f) return;
  f.run();
  const { createHub } = await importFrom(f.root, HUB);
  const { normalize } = await importFrom(f.root, "src/core/config.js");
  const previousData = process.env.AURABOT_DATA_DIR;
  process.env.AURABOT_DATA_DIR = join(f.root, "data");
  t.after(() => {
    if (previousData === undefined) delete process.env.AURABOT_DATA_DIR;
    else process.env.AURABOT_DATA_DIR = previousData;
  });
  const config = normalize({
    enabled: true, dryRun: true, ownerQQ: ALICE.userId, botQQ: "199", workspaceDir: join(f.root, "workspace"),
    allow: { private: [BOB.userId], groups: [GROUP.groupId] },
    model: MODEL, chatModels: { privateDefault: MODEL, groupDefault: { ...MODEL, reasoningEffort: "off" } },
    ext: { "kirino-chat": { privateReasoningEnabled: true } },
  });
  Object.assign(config.merge, { enabled: false, waitSec: 0.02, maxSec: 0.06 });
  const agents = new Map();
  const requests = [];
  const selected = [];
  const routed = [];
  const controller = {
    async create() {
      const id = "fixture-" + agents.size;
      const agent = { session: { id }, ctx: { systemPrompt: { context: () => () => {} } },
        async followup() { requests.push([id, "followup", this.target]); },
        async steer() { requests.push([id, "steer", this.target]); } };
      agents.set(id, agent);
      return { sessionId: id };
    },
    async rename() {},
    agents: { selectForNextRequest: (agent, selection) => {
      selected.push(selection); agent.target = selection;
    } },
  };
  const { hook } = router(config.ext["kirino-chat"]);
  const dsh = {
    agents,
    get: (name) => name === "sessionController" ? controller : undefined,
    workspaceRegistry: { list: () => [{ path: config.workspaceDir, id: "fixture-workspace" }] },
    llm: { async resolveModelInfo(_provider, model) {
      if (model === "without-efforts") return {};
      const efforts = model === "high-only" ? ["high"] : ["off", "low", "medium", "high"];
      return { reasoning: { defaultEffort: "high", efforts: efforts.map((id) => ({ id })) } };
    } },
  };
  const errors = [];
  const hub = createHub({ dsh, getConfig: () => config,
    log: { info() {}, debug() {}, warn() {}, error: (...args) => errors.push(args) },
    onebot: { async call(action) {
      assert.equal(action, "get_msg");
      return { message: [{ type: "text", data: { text: "人生咨询的旧引用" } }], sender: { user_id: ALICE.userId } };
    } },
    hooks: {
      prompt: (content, info) => info.queryText?.includes("阻拦本轮") ? null : content,
      model: (sel, chat, turn) => {
        if (turn) routed.push(turn);
        return hook(sel, chat, turn);
      },
    },
  });
  t.after(() => hub.dispose());
  let messageId = 0;
  const send = async (text, chat = ALICE, prefix = []) => {
    await hub.onMessage({ message_id: ++messageId,
      self_id: config.botQQ, user_id: chat.userId, message_type: "private", sub_type: "friend",
      sender: { nickname: "样本" }, message: [...prefix, { type: "text", data: { text } }] });
    await settle();
  };
  const finish = () => hub.onSessionEvent({ id: requests.at(-1)[0] }, { type: "turn/end", data: { reason: { kind: "completed" } } });
  const effort = () => requests.at(-1)?.[2]?.reasoningEffort;

  await send("今天吃面", ALICE, [{ type: "reply", data: { id: "91" } }]);
  assert.equal(effort(), "medium", JSON.stringify(errors));
  assert.equal(routed.at(-1).text, "今天吃面");
  await send("我和朋友吵架了");
  assert.equal(requests.at(-1)[1], "steer");
  assert.equal(effort(), "medium");
  assert.equal(routed.length, 1);
  finish();

  await send("人生咨询，阻拦本轮");
  assert.equal(routed.length, 1);
  await send("然后呢？");
  assert.equal(effort(), "medium");
  finish();
  config.merge.enabled = true;
  await Promise.all([send("我想请教"), send("怎么处理吵架这件事")]);
  await wait(100);
  assert.equal(effort(), "high");
  assert.equal(routed.at(-1).text, "我想请教\n怎么处理吵架这件事");
  finish();
  config.merge.enabled = false;
  assert.equal(hub.modelFor(ALICE).reasoningEffort, "high");
  await send("然后呢？");
  assert.equal(effort(), "high");
  finish();
  await send("然后呢？", BOB);
  assert.equal(effort(), "medium");
  finish();

  const beforePassive = routed.length;
  await hub.pushToSession(ALICE, body("主动搭话的攻略"), "", { source: "speakup" });
  assert.equal(effort(), "high");
  finish();
  await hub.pushToSession(GROUP, body("攻略"), ALICE.userId, { reasoningText: "攻略" });
  assert.equal(effort(), "off");
  finish();
  assert.equal(routed.length, beforePassive);

  config.chatModels.privates[ALICE.userId] = { ...MODEL, model: "custom", reasoningEffort: "low" };
  await send("人生咨询");
  assert.equal(effort(), "low");
  assert.equal(requests.at(-1)[2].model, "custom");
  finish();
  delete config.chatModels.privates[ALICE.userId];
  config.chatModels.privateDefault.model = "high-only";
  await send("今天吃了面");
  assert.equal(effort(), "high");
  finish();
  config.chatModels.privateDefault.model = "without-efforts";
  await send("人生咨询");
  assert.equal(effort(), undefined);
  assert.equal(selected.at(-1).model, "without-efforts");
  assert.deepEqual(errors, []);
});
