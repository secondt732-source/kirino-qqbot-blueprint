import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { registerQuietControls } from "../quiet-ctl.mjs";

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "kirino-quiet-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const hooks = new Map(), commands = new Map(), replies = [];
  const config = { dryRun: false }, settings = {};
  let time = Date.parse("2026-12-01T09:00:00+08:00");
  const api = {
    dataDir: (file) => join(root, file), config: () => config, settings: () => settings,
    isOwner: (uid) => uid === "801", on: (name, fn) => hooks.set(name, fn), command: ({ name, run }) => commands.set(name, run),
    reply: async (_msg, text) => replies.push(text),
  };
  const register = () => registerQuietControls(api, { now: () => time });
  const message = (text, userId = "802", chatId = "group:101") => ({ text, userId, chatId, kind: chatId.split(":")[0] });
  return { register, hooks, commands, replies, config, settings, message,
    advance: (ms) => { time += ms; }, persisted: () => JSON.parse(readFileSync(join(root, "quiet.json"), "utf8")) };
}

test("group quiet is local, survives reload, leaves explicit requests eligible and expires", async (t) => {
  const f = fixture(t);
  f.register();
  assert(await f.hooks.get("message")(f.message("/安静 1h")));
  const quiet = f.register();
  const base = { reply: true, mode: "interject" };
  const decide = f.hooks.get("group/decide");
  assert.equal(decide(base, { msg: f.message("你好") }).reply, false);
  assert.equal(decide(base, { msg: f.message("你好"), explicit: true }), base);
  assert.equal(decide(base, { msg: f.message("你好", "802", "group:102") }), base);
  assert.equal(quiet.blocksSpeakup("group:101"), true);
  f.advance(3_600_000);
  assert.equal(quiet.blocksSpeakup("group:101"), false);
  assert.equal(decide(base, { msg: f.message("你好") }), base);
  assert.match(f.commands.get("安静")("30m", f.message("", "801")), /30 分钟/);
  assert.equal(quiet.blocksSpeakup("group:101"), true);
  await f.hooks.get("message")(f.message("/取消安静"));
  assert.equal(quiet.blocksSpeakup("group:101"), false);
});

test("personal preferences apply across groups, voice falls back to text and undo stays independent", async (t) => {
  const f = fixture(t);
  const quiet = f.register();
  const receive = (command) => f.hooks.get("message")(f.message(command));
  assert(await receive("/别语音"));
  assert(await receive("/别发表情"));
  const items = [{ kind: "voice", value: "[nag] 你好" }, { kind: "sticker", value: "fixture" }];
  const itemsHook = f.hooks.get("reply/items");
  const target = { chatId: "group:102", groupTurn: { mode: "must", triggers: [{ uid: "802" }] } };
  assert.match(f.hooks.get("prompt")([], { chat: { chatId: target.chatId }, groupTurn: target.groupTurn })[0].text, /用文字回复.*别附表情包/);
  assert.deepEqual(itemsHook(items, target), [{ kind: "text", value: "你好" }]);
  assert.deepEqual(itemsHook(items, { ...target, groupTurn: { mode: "must", triggers: [{ uid: "803" }] } }), items);
  assert.deepEqual(itemsHook([...items, { kind: "text", value: "字幕" }], { chatId: "private:802" }), [{ kind: "text", value: "字幕" }]);
  assert.equal(f.hooks.get("send")([{ type: "record" }], target), null);
  assert(await receive("/别理我"));
  assert.equal(quiet.blocksSpeakup("private:802"), true);
  assert.equal(f.hooks.get("group/decide")({ reply: true, mode: "engaged" }, { msg: f.message("我接着说") }).reply, false);
  assert(await receive("/可以理我"));
  assert.equal(quiet.blocksSpeakup("private:802"), false);
  assert.deepEqual(f.persisted().users["802"], { voice: true, sticker: true });
  assert(await receive("/可以语音"));
  assert.deepEqual(itemsHook(items, target), [items[0]]);
  assert(await receive("/可以发表情"));
  assert.deepEqual(itemsHook(items, target), items);
});

test("only the owner controls global conversation scheduling and an in-flight automatic turn is blocked", async (t) => {
  const f = fixture(t);
  const quiet = f.register();
  await f.hooks.get("message")(f.message("/停止主动"));
  assert.match(f.replies.at(-1), /只有主人/);
  assert.equal(quiet.blocksSpeakup("private:803"), false);
  const owner = f.message("", "801", "private:801");
  f.config.dryRun = true;
  assert.match(f.commands.get("停止主动")("", owner), /试运行/);
  assert.equal(quiet.blocksSpeakup("group:101"), false);
  f.config.dryRun = false;
  assert.match(f.commands.get("停止主动")("", owner), /暂停/);
  const reloaded = f.register();
  assert.equal(reloaded.blocksSpeakup("private:803"), true);
  assert.equal(reloaded.blocksSpeakup("group:101"), true);
  assert.equal(f.hooks.get("prompt")([], { chat: { chatId: "group:101" }, source: "speakup" }), null);
  assert.equal(f.hooks.get("send")([{ type: "text" }], { chatId: "private:803", groupTurn: { source: "speakup" } }), null);
  assert.deepEqual(f.hooks.get("send")([{ type: "text" }], { chatId: "private:803", note: "定时提醒" }), [{ type: "text" }]);
  assert.equal(f.hooks.get("group/decide")({ reply: true, mode: "interject" }, { msg: f.message("你好") }).reply, false);
  assert.equal(f.hooks.get("group/decide")({ reply: true, mode: "engaged" }, { msg: f.message("然后呢") }).reply, true);
  f.settings.quietControlsEnabled = false;
  assert.equal(reloaded.blocksSpeakup("group:101"), true);
  f.commands.get("恢复主动")("", owner);
  assert.equal(reloaded.blocksSpeakup("group:101"), false);
});
