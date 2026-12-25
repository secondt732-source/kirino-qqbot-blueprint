import assert from "node:assert/strict";
import test from "node:test";
import { scoreFollowup } from "../behavior.mjs";
import { evolveBondScore } from "../bond.mjs";
import { registrationFor } from "../registration.mjs";
import { probePython } from "../runtime.mjs";

test("follow-up score rewards a direct continuation and discounts a competing conversation", () => {
  const last = { at: 1_000, answered: new Set(["101"]), text: "试试燕麦牛奶", question: "咖啡怎么配" };
  const query = { userId: "101", wakeText: "那你觉得燕麦牛奶怎么配？" };
  assert.equal(scoreFollowup(query, [], last, 10_000), 9.4);
  const interruptions = [
    { uid: "102", text: "合照照片好看", t: 12_000 },
    { uid: "103", text: "看看合照照片呗", t: 13_000 },
  ];
  assert.ok(scoreFollowup({ userId: "104", wakeText: "合照照片好看吗" }, interruptions, last, 60_000) < 0);
});

test("bond evolution caps the signed daily change at eight and preserves score limits", () => {
  for (const [delta, finalScore] of [[2, 36], [-2, 20]]) {
    let state = { score: 28, dailyDelta: 0 };
    for (let i = 0; i < 20; i++) state = evolveBondScore(state.score, state.dailyDelta, delta, false);
    assert.deepEqual(state, { score: finalScore, dailyDelta: Math.sign(delta) * 8 });
  }
  assert.equal(evolveBondScore(74, 0, 4, false).score, 78);
  assert.equal(evolveBondScore(98, 0, 5, false).score, 100);
  assert.equal(evolveBondScore(90, 0, -9, true).score, 88);
  assert.equal(evolveBondScore(99, 0, 9, true).score, 100);
});

test("partial subsystem registration rolls back in reverse and preserves later dialogue hooks", () => {
  const undo = [];
  const dispose = [];
  const logger = [];
  const registry = registrationFor({
    on: (name) => () => undo.push(name),
    every: () => () => undo.push("timer"),
    route: (path) => () => undo.push(path),
    onDispose: (handler) => { dispose.push(handler); return handler; },
    log: { info: (message) => logger.push(message), error: (message) => logger.push(message) },
  });
  registry.start("optional", (api) => {
    api.on("prompt", () => {});
    api.every(1_000, () => {});
    api.route("/optional/status", () => ({ ok: true }));
    api.onDispose(() => undo.push("dispose"));
    throw new Error("fixture failure");
  });
  registry.start("dialogue", (api) => api.on("reply", () => {}));
  assert.deepEqual(undo, ["dispose", "/optional/status", "timer", "prompt"]);
  dispose.forEach((handler) => handler());
  assert.equal(undo.length, 4);
  assert.equal(registry.readStatus("/optional/status"), undefined);
  assert.deepEqual(registry.systems(), { optional: { status: "failed", error: "fixture failure" }, dialogue: { status: "ok" } });
  assert.equal(logger.length, 2);
});

test("Python startup probe reports a missing explicit interpreter", () => {
  const logs = [];
  const status = probePython({ settings: () => ({ pythonBin: "/fixture/missing/python" }), log: { error: (line) => logs.push(line) } }, "印象卡", ["typst"]);
  assert.equal(status.ok, false);
  assert.match(status.error, /🔴.*印象卡.*ENOENT/);
  assert.deepEqual(logs, [status.error]);
});
