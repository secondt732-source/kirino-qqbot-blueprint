import test from "node:test";
import assert from "node:assert/strict";
import { parseKirinoSpaceCommand, registerKirinoSpaceInvite } from "../kirino-space-invite.mjs";

function makeApi(cfg = {}) {
  const handlers = [];
  const routes = new Map();
  const replies = [];
  const logs = [];
  return {
    replies,
    logs,
    routes,
    config: () => ({
      botQQ: "900001",
      ext: {
        "kirino-chat": {
          kirinoSpaceApi: "http://127.0.0.1:3918",
          kirinoSpaceToken: "synthetic-test-token",
        },
      },
      ...cfg,
    }),
    on(event, fn) {
      if (event === "message") handlers.push(fn);
    },
    route(path, fn) {
      routes.set(path, fn);
    },
    async reply(msg, text) {
      replies.push({ msg, text });
    },
    log: {
      info: (m) => logs.push(["info", m]),
      warn: (m) => logs.push(["warn", m]),
    },
    async dispatch(msg) {
      for (const fn of handlers) {
        if (await fn(msg)) return true;
      }
      return false;
    },
  };
}

test("parseKirinoSpaceCommand matches @bot in group, slash in group, and bare private text", () => {
  assert.equal(
    parseKirinoSpaceCommand({ kind: "group", chatId: "group:1001", userId: "100001", mentioned: true, text: "@桐乃 领养桐乃" }, "900001").matched,
    true
  );
  assert.equal(
    parseKirinoSpaceCommand({ kind: "group", chatId: "group:1001", userId: "100001", mentioned: false, text: "领养桐乃" }, "900001").matched,
    false
  );
  assert.equal(
    parseKirinoSpaceCommand({ kind: "group", chatId: "group:1001", userId: "100001", mentioned: false, text: "/领养桐乃" }, "900001").matched,
    true
  );
  assert.equal(
    parseKirinoSpaceCommand({ kind: "private", chatId: "private:100001", userId: "100001", text: "桐乃小屋" }, "900001").matched,
    true
  );
  assert.equal(
    parseKirinoSpaceCommand({ kind: "private", chatId: "private:100001", userId: "100001", text: "今天天气不错" }, "900001").matched,
    false
  );
});

test("registerKirinoSpaceInvite issues one-time invite code and enforces cooldown", async () => {
  const calls = [];
  let now = 1_000_000;
  const api = makeApi();
  registerKirinoSpaceInvite(api, {
    now: () => now,
    cooldownMs: 20_000,
    fetchImpl: async (url, init) => {
      calls.push({ url, headers: init.headers, body: JSON.parse(init.body) });
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          code: "KRN-TEST01",
          replyText: "一次性注册邀请码：【KRN-TEST01】去 https://kirinokoya.com 注册吧！",
        }),
      };
    },
  });

  const handled1 = await api.dispatch({
    kind: "group",
    chatId: "group:2002",
    groupId: "2002",
    userId: "123456",
    nickname: "合成测试君",
    mentioned: true,
    text: "@桐乃 领养桐乃",
  });
  assert.equal(handled1, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "http://127.0.0.1:3918/api/bot/invite");
  assert.equal(calls[0].headers["X-Bot-Token"], "synthetic-test-token");
  assert.deepEqual(calls[0].body, { qq: "123456", nickname: "合成测试君", groupId: "2002" });
  assert.match(api.replies[0].text, /KRN-TEST01/);

  // Immediate repeat triggers cooldown without calling backend again
  now += 5_000;
  const handled2 = await api.dispatch({
    kind: "group",
    chatId: "group:2002",
    userId: "123456",
    mentioned: true,
    text: "@桐乃 领养桐乃",
  });
  assert.equal(handled2, true);
  assert.equal(calls.length, 1);
  assert.match(api.replies[1].text, /刚才/);

  // Status route exposes no token
  const status = api.routes.get("/kirino-space/status")();
  assert.equal(status.ok, true);
  assert.equal(status.configured, true);
  assert.equal(status.issuedCount, 1);
  assert.equal(JSON.stringify(status).includes("synthetic-test-token"), false);
});

test("registerKirinoSpaceInvite skips cleanly when token is not configured", async () => {
  const api = makeApi({ ext: { "kirino-chat": {} } });
  registerKirinoSpaceInvite(api, { env: {} });
  const handled = await api.dispatch({
    kind: "private",
    chatId: "private:123456",
    userId: "123456",
    text: "领养桐乃",
  });
  assert.equal(handled, false);
  assert.equal(api.replies.length, 0);
});
