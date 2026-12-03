import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DEFAULT_OPTIMIZER_CONFIG,
  classifyChatKind,
  downgradeSystemReasoning,
  estimateTokensFromBytes,
  formatOptimizerReport,
  registerTokenOptimizer,
  resolveOptimizerConfig,
  shouldRotateSession,
} from "../token-optimizer.mjs";

test("token-optimizer classifies chat kinds and estimates tokens linearly from zstd size", () => {
  assert.equal(classifyChatKind("group:12345", "99999"), "group");
  assert.equal(classifyChatKind("private:99999", "99999"), "owner_private");
  assert.equal(classifyChatKind("private:88888", "99999"), "private");
  assert.equal(classifyChatKind("system:ext-kirino-chat", "99999"), "system");
  assert.equal(estimateTokensFromBytes(200 * 1024), 60_000);
  assert.equal(estimateTokensFromBytes(0), 0);
});

test("token-optimizer rotation rules enforce idle guard, soft cap, hard cap, system idle, and night sweep", () => {
  const opts = resolveOptimizerConfig({});
  // Active group right under hard cap (75K) should wait for idle
  assert.deepEqual(
    shouldRotateSession({ kind: "group", estimatedTokens: 40_000, idleMs: 3 * 60_000, opts }),
    { rotate: false, reason: "ok" }
  );
  // Idle group above 30K soft cap rotates
  assert.deepEqual(
    shouldRotateSession({ kind: "group", estimatedTokens: 35_000, idleMs: 20 * 60_000, opts }),
    { rotate: true, reason: "soft-cap-idle" }
  );
  // Emergency hard cap (75K) rotates even after 2 minutes
  assert.deepEqual(
    shouldRotateSession({ kind: "group", estimatedTokens: 80_000, idleMs: 120_000, opts }),
    { rotate: true, reason: "hard-cap" }
  );
  // Owner private gets higher 120K soft cap
  assert.deepEqual(
    shouldRotateSession({ kind: "owner_private", estimatedTokens: 90_000, idleMs: 30 * 60_000, opts }),
    { rotate: false, reason: "ok" }
  );
  // System session rotates at 12K once idle 10 min
  assert.deepEqual(
    shouldRotateSession({ kind: "system", estimatedTokens: 15_000, idleMs: 11 * 60_000, opts }),
    { rotate: true, reason: "system-idle" }
  );
  // Night sweep rotates 25K group chat when idle
  assert.deepEqual(
    shouldRotateSession({ kind: "group", estimatedTokens: 25_000, idleMs: 20 * 60_000, isNightWindow: true, opts }),
    { rotate: true, reason: "night-sweep" }
  );
});

test("token-optimizer downgrades reasoningEffort to off only for system sessions", () => {
  const opts = DEFAULT_OPTIMIZER_CONFIG;
  assert.deepEqual(
    downgradeSystemReasoning({ provider: "deepseek-official", model: "deepseek-flash", reasoningEffort: "high" }, { chatId: "system:ext-kirino-chat", kind: "system" }, opts),
    { provider: "deepseek-official", model: "deepseek-flash", reasoningEffort: "off" }
  );
  assert.deepEqual(
    downgradeSystemReasoning({ provider: "deepseek-official", model: "deepseek-flash", reasoningEffort: "high" }, { chatId: "private:99999", kind: "private" }, opts),
    { provider: "deepseek-official", model: "deepseek-flash", reasoningEffort: "high" }
  );
});

test("registerTokenOptimizer sweeps bloated sessions, preserves active ones, and serves owner commands", async () => {
  const dir = mkdtempSync(join(tmpdir(), "kirino-opt-"));
  try {
    const sessionsRoot = join(dir, "sessions");
    const slugDir = join(sessionsRoot, "--workspace--");
    const makeSess = (sid, kb) => {
      const sdir = join(slugDir, sid);
      mkdirSync(sdir, { recursive: true });
      writeFileSync(join(sdir, "session.v4.jsonl.zstd"), Buffer.alloc(kb * 1024, 1));
    };
    makeSess("session-aaa111", 150); // ~45K group -> should rotate when idle
    makeSess("session-bbb222", 60);  // ~18K group -> keep
    makeSess("session-sys333", 80);  // ~24K system -> rotate

    const sessions = {
      "group:1001": { sessionId: "session-aaa111" },
      "group:1002": { sessionId: "session-bbb222" },
      "system:ext-kirino-chat": { sessionId: "session-sys333" },
    };
    const resetCalls = [];
    const hooks = new Map();
    const replies = [];
    let fakeNow = Date.now() + 30 * 60_000; // 30m after file mtime -> idle

    const api = {
      dataDir: (f = "") => join(dir, "data", f),
      config: () => ({ ownerQQ: "99999", ext: { "kirino-chat": {} } }),
      isOwner: (uid) => String(uid) === "99999",
      hub: {
        sessions: () => sessions,
        resetChat: (chatId) => {
          resetCalls.push(chatId);
          delete sessions[chatId];
          return true;
        },
      },
      on: (name, fn) => hooks.set(name, fn),
      later: () => {},
      every: () => {},
      route: () => {},
      reply: async (_msg, text) => replies.push(text),
      log: { info: () => {}, warn: () => {} },
    };

    const opt = registerTokenOptimizer(api, { sessionsRoot, now: () => fakeNow });
    const res = opt.sweep();
    assert.equal(res.ok, true);
    assert.deepEqual(resetCalls.sort(), ["group:1001", "system:ext-kirino-chat"]);

    const status = opt.getStatus();
    assert.equal(status.totalRotations, 2);
    assert.equal(status.activeSessions, 1);
    assert.match(formatOptimizerReport(status), /自动省钱优化看板/);

    // Owner /省钱 command works, non-owner ignored
    const onMsg = hooks.get("message");
    assert.equal(await onMsg({ kind: "private", chatId: "private:88888", userId: "88888", text: "/省钱" }), false);
    assert.equal(await onMsg({ kind: "private", chatId: "private:99999", userId: "99999", text: "/省钱" }), true);
    assert.match(replies[0], /自动省钱优化看板/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
