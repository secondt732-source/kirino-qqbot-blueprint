import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ambient from "../index.mjs";

function makeFakeApi() {
  const routes = new Map();
  const events = [];
  const tools = [];
  return {
    routes,
    events,
    tools,
    config: () => ({ ext: { "kirino-chat": { onebotStandardOnly: false } } }),
    on: (ev, fn) => { events.push([ev, fn]); return () => {}; },
    route: (path, fn) => { routes.set(path, fn); return () => routes.delete(path); },
    tool: (def) => { tools.push(def); return () => {}; },
    context: () => () => {},
    rule: () => () => {},
    command: () => () => {},
    later: () => () => {},
    every: () => () => {},
    onDispose: () => {},
    log: { info() {}, warn() {}, error() {} },
  };
}

test("kirino-ambient manifest matches entry version and registers all 4 subsystems cleanly", () => {
  const manifest = JSON.parse(readFileSync(new URL("../module.json", import.meta.url), "utf8"));
  assert.equal(ambient.id, manifest.id);
  assert.equal(ambient.version, manifest.version);

  const api = makeFakeApi();
  const handle = ambient.setup(api);
  const status = handle.registrationStatus();
  assert.deepEqual(Object.keys(status).sort(), [
    "active-poke",
    "gal-bgm",
    "herd-echo",
    "social-radar",
  ]);
  for (const [name, info] of Object.entries(status)) {
    assert.equal(info.status, "ok", `${name} failed: ${info.error}`);
  }
});
