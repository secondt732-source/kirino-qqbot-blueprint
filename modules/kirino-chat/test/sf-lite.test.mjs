import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { askLite, resetLiteCircuit } from "../sf-lite.mjs";

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "kirino-lite-test-"));
  t.after(() => {
    resetLiteCircuit();
    rmSync(root, { recursive: true, force: true });
  });
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 11, 29) });
  const pending = [], warnings = [], errors = [];
  const api = {
    dataDir: () => join(root, "modules-data", "kirino-chat"),
    log: { warn: (message) => warnings.push(message) },
  };
  mkdirSync(join(root, "local"));
  writeFileSync(join(root, "local", "siliconflow-tts.json"), JSON.stringify({ apiKey: "fixture" }));
  t.mock.method(globalThis, "fetch", () => {
    const request = Promise.withResolvers();
    pending.push(request);
    return request.promise;
  });
  const ask = () => askLite({ prompt: "模拟问题", onError: (code) => errors.push(code) }, api);
  return { ask, pending, errors, warnings };
}

const noBalance = { ok: false, status: 402 };
const success = { ok: true, json: async () => ({ choices: [{ message: { content: "答复" } }] }) };
const delay = 30 * 60_000;

test("overlapping 402s warn once, late successes cannot lift the block, and one recovery request gets through", async (t) => {
  const { ask, pending, errors, warnings } = fixture(t);
  const first = ask(), lateOk = ask(), lateFail = ask();
  assert.equal(pending.length, 3);
  pending[0].resolve(noBalance);
  assert.equal(await first, null);
  t.mock.timers.tick(500);
  pending[2].resolve(noBalance);
  assert.equal(await lateFail, null);
  pending[1].resolve(success);
  assert.equal(await lateOk, "答复");
  assert.equal(warnings.length, 1);
  assert.equal(await ask(), null);
  assert.equal(pending.length, 3);
  t.mock.timers.tick(delay - 500);
  const probe = ask();
  const others = await Promise.all(Array.from({ length: 10 }, ask));
  assert.deepEqual(others, Array(10).fill(null));
  assert.equal(pending.length, 4);
  assert.deepEqual(errors, Array(13).fill("balance"));
  pending[3].resolve(success);
  assert.equal(await probe, "答复");
  const normal = [ask(), ask()];
  assert.equal(pending.length, 6);
  pending[4].resolve(success);
  pending[5].resolve(success);
  assert.deepEqual(await Promise.all(normal), ["答复", "答复"]);
});

test("failed recovery releases the probe and old replies cannot trip a freshly reset circuit", async (t) => {
  const { ask, pending, errors, warnings } = fixture(t);
  const first = ask();
  pending[0].resolve(noBalance);
  await first;
  t.mock.timers.tick(delay);
  const recovery = ask();
  pending[1].reject(new DOMException("fixture", "TimeoutError"));
  assert.equal(await recovery, null);
  const next = ask();
  assert.equal(pending.length, 3);
  resetLiteCircuit();
  pending[2].resolve(noBalance);
  await next;
  const normal = ask();
  assert.equal(pending.length, 4);
  pending[3].resolve(success);
  assert.equal(await normal, "答复");
  assert.deepEqual(errors, ["balance", "timeout", "balance"]);
  assert.equal(warnings.length, 1);
});
