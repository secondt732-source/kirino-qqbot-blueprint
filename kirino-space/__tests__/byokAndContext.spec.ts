/** @jest-environment node */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeEach, describe, expect, jest, test } from "@jest/globals";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "kirino-byok-test-"));
process.env.KIRINO_DATA_DIR = tmpDir;
process.env.DEEPSEEK_API_KEY = "sk-server-must-never-be-called";
process.env.SILICONFLOW_API_KEY = "sk-server-must-never-be-called";
delete process.env.KIRINO_BOT_TOKEN;

const { findForbiddenByokField } = require("../src/server/byokGuard");
const { db, createInviteCode, registerWithInvite } = require("../src/server/kirinoDb");
const contextHandler = require("../src/pages/api/kirino/context").default;
const turnSyncHandler = require("../src/pages/api/kirino/turn-sync").default;
const {
  normalizeChatCompletionsUrl,
  isByokReady,
  isByokVisionReady,
  DEFAULT_BYOK_CONFIG,
} = require("../src/utils/byokConfig");

function createMockRes() {
  let statusCode = 200;
  let body: any = null;
  return {
    res: {
      status(code: number) {
        statusCode = code;
        return this;
      },
      json(data: any) {
        body = data;
        return this;
      },
    } as any,
    getStatus: () => statusCode,
    getBody: () => body,
  };
}

describe("BYOK context & turn-sync zero-cloud-cost APIs", () => {
  let userToken = "";
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    globalThis.fetch = jest.fn(async () => {
      throw new Error("cloud fetch MUST NOT be called in BYOK endpoints!");
    }) as any;
  });

  afterAll(() => {
    globalThis.fetch = originalFetch;
    try {
      db.close?.();
    } catch {}
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  test("byokGuard blocks API keys and screenshot payloads", () => {
    expect(findForbiddenByokField({ query: "你好" })).toBeNull();
    expect(findForbiddenByokField({ query: "你好", apiKey: "abc" })).toMatch(/apiKey/);
    expect(findForbiddenByokField({ userText: "hi", screenshot: "x" })).toMatch(/screenshot/);
    expect(findForbiddenByokField({ userText: "data:image/jpeg;base64,AAAA" })).toMatch(/forbidden_value/);
    expect(findForbiddenByokField({ userText: "my key is sk-1234567890abcdefghij" })).toMatch(/forbidden_value/);
    expect(findForbiddenByokField({ userText: "AIzaSyB123456789012345678901234567890" })).toMatch(/forbidden_value/);
    expect(findForbiddenByokField({ userText: "gsk_1234567890123456789012" })).toMatch(/forbidden_value/);
    expect(findForbiddenByokField({ userText: "A".repeat(180) })).toMatch(/forbidden_value/);
    expect(findForbiddenByokField({ a: { b: { c: { d: { e: { f: 1 } } } } } })).toBe("forbidden_depth");
  });

  test("context endpoint enforces auth, rejects secrets/images, and makes zero LLM calls", async () => {
    const unauth = createMockRes();
    await contextHandler({ method: "POST", headers: {}, body: { query: "hi" } } as any, unauth.res);
    expect(unauth.getStatus()).toBe(401);

    const inv = createInviteCode({ qq: "900000010", nickname: "BYOK友" });
    const reg = registerWithInvite({ qq: "900000010", password: "safe-password-1", code: inv.code });
    userToken = reg.token;

    const badKey = createMockRes();
    await contextHandler(
      { method: "POST", headers: { cookie: `kirino_token=${userToken}` }, body: { query: "hi", apiKey: "sk-user-key-1234567890" } } as any,
      badKey.res
    );
    expect(badKey.getStatus()).toBe(400);

    const badImg = createMockRes();
    await contextHandler(
      { method: "POST", headers: { cookie: `kirino_token=${userToken}` }, body: { query: "hi", imageData: "abc" } } as any,
      badImg.res
    );
    expect(badImg.getStatus()).toBe(400);

    const ok = createMockRes();
    await contextHandler(
      { method: "POST", headers: { cookie: `kirino_token=${userToken}` }, body: { query: "聊聊梅露露", mode: "chat" } } as any,
      ok.res
    );
    expect(ok.getStatus()).toBe(200);
    expect(ok.getBody().ok).toBe(true);
    expect(ok.getBody().cloudLlmCalled).toBe(false);
    expect(ok.getBody().systemPrompt).toContain("高坂桐乃");
    expect(ok.getBody().stats.totalTokens).toBeLessThanOrEqual(900);
    expect(globalThis.fetch).not.toHaveBeenCalled();

    const vis = createMockRes();
    await contextHandler(
      { method: "POST", headers: { cookie: `kirino_token=${userToken}` }, body: { query: "看屏幕", mode: "vision" } } as any,
      vis.res
    );
    expect(vis.getStatus()).toBe(200);
    expect(vis.getBody().systemPrompt).toContain("看屏幕吐槽模式");
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  test("turn-sync records text & rule memories with zero cloud LLM/embedding calls", async () => {
    const bad = createMockRes();
    await turnSyncHandler(
      {
        method: "POST",
        headers: { cookie: `kirino_token=${userToken}` },
        body: { userText: "hi", assistantText: "yo", api_key: "secret" },
      } as any,
      bad.res
    );
    expect(bad.getStatus()).toBe(400);

    const ok = createMockRes();
    await turnSyncHandler(
      {
        method: "POST",
        headers: { cookie: `kirino_token=${userToken}` },
        body: {
          userText: "我最喜欢草莓布丁",
          assistantText: "[happy] 哼，算你有点眼光！",
          source: "byok-chat",
        },
      } as any,
      ok.res
    );
    expect(ok.getStatus()).toBe(200);
    expect(ok.getBody().ok).toBe(true);
    expect(ok.getBody().cloudLlmCalled).toBe(false);
    expect(ok.getBody().savedMemoriesCount).toBeGreaterThanOrEqual(1);
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  test("BYOK follow-ups use receipts only and stale login replies stay out of storage", async () => {
    const headers = { cookie: `kirino_token=${userToken}` };
    const chat = { userText: "蓝色和绿色", assistantText: "[neutral] 我挑海蓝色。" };
    const post = async (handler: any, body: any) => {
      const mock = createMockRes();
      await handler({ method: "POST", headers, body }, mock.res);
      return mock;
    };
    const initial = (await post(contextHandler, { query: "蓝色和绿色" })).getBody();
    expect((await post(turnSyncHandler, { ...chat, scope: "changed" })).getStatus()).toBe(409);
    const saved = (await post(turnSyncHandler, { ...chat, scope: initial.scope })).getBody();
    expect(saved.receipt).toBeTruthy();
    const follow = { query: "为什么", receipts: [saved.receipt] };
    const ctx = (await post(contextHandler, follow)).getBody();
    expect(ctx.receipts).toEqual(follow.receipts);
    expect(ctx.systemPrompt).toContain("【这次】");
    expect(JSON.stringify(ctx)).not.toContain("海蓝色");
    expect((await post(contextHandler, { ...follow, mode: "vision" })).getBody().receipts).toEqual([]);
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  test("byokConfig helpers normalize URLs and gate vision cleanly", () => {
    expect(normalizeChatCompletionsUrl("https://api.deepseek.com")).toBe("https://api.deepseek.com/v1/chat/completions");
    expect(normalizeChatCompletionsUrl("https://api.deepseek.com/v1")).toBe("https://api.deepseek.com/v1/chat/completions");
    expect(normalizeChatCompletionsUrl("https://api.deepseek.com/v1/chat/completions")).toBe("https://api.deepseek.com/v1/chat/completions");

    expect(isByokReady({ ...DEFAULT_BYOK_CONFIG, enabled: false })).toBe(false);
    expect(isByokReady({ ...DEFAULT_BYOK_CONFIG, enabled: true, apiKey: "" })).toBe(false);
    expect(isByokReady({ ...DEFAULT_BYOK_CONFIG, enabled: true, apiKey: "user-key" })).toBe(true);
    expect(isByokReady({ enabled: true, preset: "ollama", baseUrl: "http://127.0.0.1:11434/v1", apiKey: "", model: "qwen2.5:7b", visionModel: "llava" })).toBe(true);
    expect(isByokVisionReady({ ...DEFAULT_BYOK_CONFIG, enabled: true, apiKey: "user-key", visionModel: "" })).toBe(false);
    expect(isByokVisionReady({ ...DEFAULT_BYOK_CONFIG, enabled: true, apiKey: "user-key", visionModel: "Qwen/Qwen2.5-VL-72B-Instruct" })).toBe(true);
  });
});
