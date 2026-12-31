/** @jest-environment node */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeEach, describe, expect, jest, test } from "@jest/globals";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "kirino-bridge-test-"));
process.env.KIRINO_DATA_DIR = tmpDir;
process.env.KIRINO_ADMIN_QQ = "900000001";

const {
  pullQqMemoryForPrompt,
  pushMemoryToQq,
  resetQqBridgeState,
  getQqBridgeCircuitState,
} = require("../src/server/qqBridge");
const { buildKirinoTurnContext } = require("../src/server/kirinoContext");
const { db, registerWithInvite, createInviteCode } = require("../src/server/kirinoDb");

describe("qqBridge bidirectional memory & isolation", () => {
  beforeEach(() => {
    resetQqBridgeState();
  });

  afterAll(() => {
    try {
      db.close?.();
    } catch {}
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  test("pulls scoped QQ memories and refuses mismatched QQ payload", async () => {
    const fetchOk = jest.fn(async () => ({
      ok: true,
      json: async () => ({
        ok: true,
        qq: "900000002",
        items: [
          { kind: "preference", text: "喜欢草莓拿铁", importance: 0.8 },
          { kind: "fact", text: "我的手机是13800138000", importance: 0.8 },
        ],
        recentSummary: [{ text: "聊了周末看展", at: Date.now(), day: "2026-12-31" }],
      }),
    })) as any;

    const r = await pullQqMemoryForPrompt("900000002", {
      fetchImpl: fetchOk,
      env: { KIRINO_BOT_TOKEN: "test-intranet-token-1234" },
    });
    expect(r.state).toBe("ok");
    expect(r.items.map((x: any) => x.text)).toEqual(["喜欢草莓拿铁"]);
    expect(r.items[0].source).toBe("qq-bridge");
    expect(r.recentSummary.map((x: any) => x.text)).toEqual(["聊了周末看展"]);

    // Misrouted payload belonging to another QQ must be discarded
    const fetchMismatch = jest.fn(async () => ({
      ok: true,
      json: async () => ({
        ok: true,
        qq: "900000001",
        items: [{ kind: "fact", text: "主人的私密记录" }],
        recentSummary: [],
      }),
    })) as any;
    const mismatch = await pullQqMemoryForPrompt("900000002", {
      bypassCache: true,
      fetchImpl: fetchMismatch,
      env: { KIRINO_BOT_TOKEN: "test-intranet-token-1234" },
    });
    expect(mismatch.state).toBe("failed");
    expect(mismatch.items).toEqual([]);
  });

  test("timeout degrades immediately and opens circuit breaker after 2 failures", async () => {
    const slowFetch = jest.fn(
      (_url: string, init: any) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
        })
    ) as any;
    const env = { KIRINO_BOT_TOKEN: "test-intranet-token-1234" };

    const t1 = await pullQqMemoryForPrompt("900000002", { fetchImpl: slowFetch, env, timeoutMs: 30 });
    expect(t1.state).toBe("timeout");
    expect(getQqBridgeCircuitState().open).toBe(false);

    const t2 = await pullQqMemoryForPrompt("900000002", { fetchImpl: slowFetch, env, timeoutMs: 30 });
    expect(t2.state).toBe("timeout");
    expect(getQqBridgeCircuitState().open).toBe(true);

    // 3rd call hits circuit breaker without calling fetch
    const callsBefore = slowFetch.mock.calls.length;
    const t3 = await pullQqMemoryForPrompt("900000002", { fetchImpl: slowFetch, env, timeoutMs: 30 });
    expect(t3.state).toBe("cooldown");
    expect(slowFetch.mock.calls.length).toBe(callsBefore);
  });

  test("pushMemoryToQq blocks echo loops and sanitizes PII", async () => {
    const fetchMock = jest.fn(async () => ({
      ok: true,
      json: async () => ({ ok: true, written: 1, deduped: false }),
    })) as any;
    const env = { KIRINO_BOT_TOKEN: "test-intranet-token-1234" };

    const echo = await pushMemoryToQq({
      qq: "900000002",
      origin: "qq-bridge",
      items: [{ kind: "milestone", text: "不应回声" }],
      fetchImpl: fetchMock,
      env,
    });
    expect(echo.skipped).toBe("echo_blocked");
    expect(fetchMock).not.toHaveBeenCalled();

    const pushed = await pushMemoryToQq({
      qq: "900000002",
      items: [
        { kind: "milestone", text: "在桐乃小屋投喂了草莓布丁" },
        { kind: "fact", text: "密码是secret123" },
        { kind: "fact", text: "来自桥的回声", source: "qq-bridge" },
      ],
      fetchImpl: fetchMock,
      env,
    });
    expect(pushed.ok).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const sent = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(sent.items.map((x: any) => x.text)).toEqual(["在桐乃小屋投喂了草莓布丁"]);
    expect(sent.idempotencyKey.length).toBeGreaterThanOrEqual(8);
  });

  test("buildKirinoTurnContext merges QQ memory within 900 token budget", async () => {
    const inv = createInviteCode({ qq: "900000002", nickname: "测试友" });
    registerWithInvite({ qq: "900000002", password: "safe-password-1", code: inv.code });

    const built = await buildKirinoTurnContext({
      qq: "900000002",
      query: "你好呀",
      mode: "chat",
      markShown: false,
      qqPullImpl: async () => ({
        state: "ok",
        items: [{ kind: "preference", text: "喜欢草莓布丁", source: "qq-bridge" }],
        recentSummary: [{ text: "刚聊了动画新番", at: Date.now(), day: "2026-12-31" }],
        latencyMs: 12,
      }),
    });

    expect(built).not.toBeNull();
    expect(built!.systemPrompt).toContain("喜欢草莓布丁");
    expect(built!.systemPrompt).toContain("QQ私聊近况：刚聊了动画新番");
    expect(built!.stats.totalTokens).toBeLessThanOrEqual(900);
    expect(built!.qqBridgeState).toBe("ok");
  });
});
