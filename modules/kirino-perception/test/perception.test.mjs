import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import perception from "../index.mjs";

function makeFakeApi() {
  const routes = new Map();
  const events = [];
  return {
    routes,
    events,
    config: () => ({ ext: { "kirino-chat": { onebotStandardOnly: false } } }),
    on: (ev, fn) => { events.push([ev, fn]); return () => {}; },
    route: (path, fn) => { routes.set(path, fn); return () => routes.delete(path); },
    later: () => () => {},
    every: () => () => {},
    onDispose: () => {},
    log: { info() {}, warn() {}, error() {} },
  };
}

test("kirino-perception manifest matches entry version and registers all 6 bridges cleanly", () => {
  const manifest = JSON.parse(readFileSync(new URL("../module.json", import.meta.url), "utf8"));
  assert.equal(perception.id, manifest.id);
  assert.equal(perception.version, manifest.version);

  const api = makeFakeApi();
  const handle = perception.setup(api);
  const status = handle.registrationStatus();
  assert.deepEqual(Object.keys(status).sort(), [
    "bili-parser",
    "forward-reader",
    "img-bridge",
    "link-reader",
    "voice-stt",
    "world-facts",
  ]);
  for (const [name, info] of Object.entries(status)) {
    assert.equal(info.status, "ok", `${name} failed: ${info.error}`);
  }
  assert.equal(handle.readStatus("/world-facts/status")?.enabled, false);
  assert.equal(handle.readStatus("/img-bridge/status")?.ok, true);
  assert.equal(handle.readStatus("/link-reader/status")?.ok, true);
});

test("local title lookup respects privacy, opt-outs and ambiguous everyday words", async () => {
  const { bundledAnimeIndex } = await import("../anime-title-index.mjs");
  const index = bundledAnimeIndex();
  assert.ok(index.size > 8000);
  assert.ok(index.recognize("看过《千与千寻》吗")?.candidates.length);
  assert.equal(index.recognize("不用查《千与千寻》"), null);
  assert.equal(index.recognize("聊天记录里提到《千与千寻》"), null);
  assert.equal(index.recognize("日常"), null);
});

test("forward-reader downloads up to two images concurrently and tolerates partial failure", async () => {
  const { registerForwardReader } = await import("../forward-reader.mjs");
  const hooks = new Map();
  const api = {
    config: () => ({ ext: { "kirino-chat": { onebotStandardOnly: false } } }),
    on: (ev, fn) => { hooks.set(ev, fn); },
    route: () => {},
    log: { info() {}, warn() {}, error() {} },
    onebot: async () => ({}),
  };
  registerForwardReader(api);

  const started = [];
  const resolvers = new Map();
  const prevFetch = globalThis.fetch;
  globalThis.fetch = (url) => {
    started.push(String(url));
    return new Promise((resolve, reject) => {
      resolvers.set(String(url), { resolve, reject });
    });
  };
  try {
    const img1 = "https://example.test/1.jpg";
    const img2 = "https://example.test/2.jpg";
    const img3 = "https://example.test/3.jpg";
    await hooks.get("message")({
      chatId: "group:101",
      raw: {
        message: [{
          type: "forward",
          data: {
            content: [{
              type: "node",
              data: {
                nickname: "测试",
                content: [
                  { type: "text", data: { text: "两张图" } },
                  { type: "image", data: { url: img1 } },
                  { type: "image", data: { url: img2 } },
                  { type: "image", data: { url: img3 } },
                ],
              },
            }],
          },
        }],
      },
    });

    const promptPromise = hooks.get("prompt")(
      [{ type: "text", text: "看看" }],
      { chat: { kind: "group", chatId: "group:101" } },
    );
    await new Promise((r) => setImmediate(r));
    assert.deepEqual(started, [img1, img2]);

    resolvers.get(img1).reject(new Error("boom"));
    resolvers.get(img2).resolve(new Response(Buffer.alloc(300, 1), {
      status: 200,
      headers: { "content-type": "image/jpeg" },
    }));
    const parts = await promptPromise;
    assert.equal(parts.filter((p) => p.type === "image").length, 1);
    assert.equal(parts[0].type, "text");
    assert.match(parts[0].text, /两张图/);
  } finally {
    globalThis.fetch = prevFetch;
  }
});
