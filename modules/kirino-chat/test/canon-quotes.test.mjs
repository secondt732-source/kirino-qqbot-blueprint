import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { registerCanonQuotes } from "../lorebook.mjs";
import { DAY } from "../memory-scope.mjs";

test("confirmed canon quotes use a rolling group limit that survives restart", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "kirino-canon-quotes-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const hooks = new Map();
  const api = {
    dataDir: (file) => join(dir, file), config: () => ({ ext: { "kirino-chat": { canonQuoteLimitsEnabled: true } } }), on: (name, fn) => {
      hooks.set(name, fn);
    },
  };
  const start = Date.parse("2026-12-01T00:00:00+08:00");
  let time = start;
  let tally = registerCanonQuotes(api, { now: () => time });
  const entries = JSON.parse(readFileSync(new URL("../kirino-canon-lines.json", import.meta.url), "utf8"));
  const verified = entries.filter(({ grade }) => grade === "A" || grade === "B");
  const info = { chatId: "group:101", groupTurn: { triggers: [{ uid: "201" }] } };
  const filter = (line) => hooks.get("send")([{ type: "text", data: { text: line } }], info)[0].data.text;
  const confirm = (confirmedText) => hooks.get("activity")({ ...info, kind: "canon/confirmed", confirmedText });
  const [first, second, privateOnly, third] = verified;
  assert.equal(filter(first.line), first.line);
  assert.notEqual(filter(privateOnly.line), privateOnly.line);
  confirm("只是转述了作品观点");
  assert.equal(tally.permits("group:101", first.id), true);
  confirm(first.line);
  assert.equal(tally.permits("group:101", first.id), false);
  assert.match(filter(first.line), /商量/);
  assert.equal(tally.permits("group:102", first.id), true);
  confirm(second.line);
  confirm(third.line);
  tally = registerCanonQuotes(api, { now: () => time });
  assert.equal(tally.permits("group:101", privateOnly.id), false);
  tally.forget("group:101:user:201");
  const records = JSON.parse(readFileSync(api.dataDir("canon-quotes.json"), "utf8"));
  assert.ok(records["group:101"].every(({ scope }) => scope === ""));
  assert.equal(tally.permits("group:101", privateOnly.id), false);
  time = start + 7 * DAY;
  assert.equal(tally.permits("group:101", first.id), true);
});
