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
