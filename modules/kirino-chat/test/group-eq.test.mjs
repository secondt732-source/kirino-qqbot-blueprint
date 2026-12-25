import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { registerGroupEq, staggerMorningSpeakups } from "../group-eq.mjs";

function setupEq(t) {
  const root = mkdtempSync(join(tmpdir(), "kirino-group-eq-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dataDirRoot = join(root, "modules-data", "kirino-chat");
  mkdirSync(dataDirRoot, { recursive: true });
  const speakupFile = join(root, "speakup.json");
  const hooks = new Map();
  const routes = new Map();
  const logs = [];
  const api = {
    dataDir: (...parts) => join(dataDirRoot, ...parts),
    on: (name, fn) => hooks.set(name, fn),
    context: () => {},
    rule: () => {},
    route: (path, fn) => routes.set(path, fn),
    log: { info: (m) => logs.push(m), warn: (m) => logs.push(m) },
  };
  registerGroupEq(api);
  return { root, speakupFile, hooks, routes, logs };
}

test("group-eq silences proactive replies on serious topics unless explicitly @-ed", (t) => {
  const { hooks } = setupEq(t);
  const decide = hooks.get("group/decide");
  const base = { reply: true, mode: "interject" };

  const silent = decide(base, { msg: { text: "大家别开玩笑，刚刚出车祸住院了", groupId: "1001" }, explicit: false });
  assert.equal(silent.reply, false);
  assert.equal(silent.mode, "none");

  const direct = decide(base, { msg: { text: "桐乃，刚才住院了怎么办", groupId: "1001" }, explicit: true });
  assert.deepEqual(direct, base);
});

test("group-eq respects quiet hours and direct replies to other members on showoff images", (t) => {
  const { hooks } = setupEq(t);
  const decide = hooks.get("group/decide");
  const base = { reply: false, mode: "none" };
  const msg = { text: "十连出货啦 [图片]", groupId: "1002", images: [{ url: "x" }] };

  const quietRes = decide(base, { msg, explicit: false, capped: false, policy: { quietHours: [23, 8] }, timeWindowsHour: 3 });
  assert.equal(quietRes.reply, false);

  const otherRes = decide(base, { msg: { ...msg, atOthers: true }, explicit: false, capped: false, timeWindowsHour: 14 });
  assert.equal(otherRes.reply, false);

  const activeRes = decide(base, { msg, explicit: false, capped: false, timeWindowsHour: 14 });
  assert.equal(activeRes.reply, true);
  assert.equal(activeRes.mode, "interject");
});

test("group-eq backs off speakup nextAt by +4h after 2 ignored speakups and resets on user reply", (t) => {
  const { speakupFile, hooks, routes } = setupEq(t);
  const activity = hooks.get("activity");
  const status = routes.get("/eq/status");
  const gid = "90001";
  const chatId = `group:${gid}`;
  const initialNextAt = Date.now() - 1000;
  writeFileSync(speakupFile, JSON.stringify({ groups: { [gid]: { nextAt: initialNextAt } } }), "utf8");

  // 1st ignored speakup -> no backoff yet
  activity({ chatId, kind: "out", source: "speakup" });
  assert.equal(status().ignoredSpeakups[chatId], 1);
  assert.equal(JSON.parse(readFileSync(speakupFile, "utf8")).groups[gid].nextAt, initialNextAt);

  // 2nd consecutive ignored speakup -> nextAt pushed forward by ~4h
  const before = Date.now();
  activity({ chatId, kind: "out", source: "speakup" });
  assert.equal(status().ignoredSpeakups[chatId], 2);
  const updatedNextAt = JSON.parse(readFileSync(speakupFile, "utf8")).groups[gid].nextAt;
  assert.ok(updatedNextAt >= before + 4 * 3600_000 - 1000, `expected +4h backoff, got ${updatedNextAt - before}ms`);

  // User message resets consecutive ignored count to 0
  activity({ chatId, kind: "in" });
  assert.equal(status().ignoredSpeakups[chatId], 0);
});

test("staggerMorningSpeakups spreads clustered pre-08:15 group speakups into staggered morning slots", (t) => {
  const { speakupFile } = setupEq(t);
  const at0745 = Date.parse("2026-12-26T07:45:00+08:00");
  const at0750 = Date.parse("2026-12-26T07:50:00+08:00");
  writeFileSync(speakupFile, JSON.stringify({
    groups: {
      "100": { nextAt: at0750 },
      "200": { nextAt: at0750 },
      "300": { nextAt: at0750 },
    },
  }), "utf8");
  const moved = staggerMorningSpeakups(speakupFile, at0745, () => 0);
  assert.equal(moved, 3);
  const updated = JSON.parse(readFileSync(speakupFile, "utf8")).groups;
  const wStart = Date.parse("2026-12-26T08:15:00+08:00");
  assert.equal(updated["100"].nextAt, wStart);
  assert.equal(updated["200"].nextAt, wStart + 22 * 60_000);
  assert.equal(updated["300"].nextAt, wStart + 44 * 60_000);
  // After 08:15 it becomes a no-op
  assert.equal(staggerMorningSpeakups(speakupFile, wStart + 60_000, () => 0), 0);
});
