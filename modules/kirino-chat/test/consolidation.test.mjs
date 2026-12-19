import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { consolidationAdapter } from "../../memory/consolidation.mjs";
import { registerMemoryCycle } from "../index.mjs";

test("catch-up alternates dates without changing other readers and stops at shared budget", async t => {
  let time = Date.parse("2026-12-19T10:00:00+08:00");
  const days = ["2026-11-28", "2026-12-18", "2026-12-19"];
  const root = mkdtempSync(join(tmpdir(), "cycle-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const state = { extractBatches: { day: days[2], count: 0 } };
  const api = { config: () => ({ enabled: true, ext: { memory: { prioritizeRecent: true } },
    memory: { enabled: true, extractDailyBatches: 48 } }),
    dataDir: f => join(root, f), core: { hub: { chatLogDays: () => days } },
    use: () => memory, every() {}, later() {}, log: { info() {}, warn() {} } };
  const adapter = consolidationAdapter(api, {load: () => state}, () => time);
  const first = [];
  const memory = { async consolidate() {
    await Promise.resolve();
    first.push(adapter.core.hub.chatLogDays()[0]);
    state.extractBatches.count += 12;
    return { ok: true, incomplete: true };
  }, consolidateScheduled: h => adapter.run(memory, h), consolidationBudget: adapter.budget };
  const tick = registerMemoryCycle(api, () => time);
  for (let i = 0; i < 6; i++) {
    await tick();
    assert.deepEqual(adapter.core.hub.chatLogDays(), days);
    time += 300000;
  }
  assert.deepEqual(first, [days[2], days[0], days[2], days[0]]);
  const saved = JSON.parse(readFileSync(api.dataDir("memory-cycle.json")));
  assert.equal(saved.status, "budget");
  assert.equal(saved.retryAt, Date.parse("2026-12-20T00:05:00+08:00"));
  assert.equal((await adapter.run(memory, false)).deferred, true);
  assert.equal(state.extractBatches.count, 48);
});
