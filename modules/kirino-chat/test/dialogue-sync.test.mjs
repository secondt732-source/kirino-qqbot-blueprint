import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { naturalPersona, NATURAL_PERSONA, NATURAL_FORMAT } from "../natural-dialogue.mjs";
import { cleanFinalReply, guardReplyItems } from "../final-reply-guard.mjs";
import { softenDailyPunctuation } from "../deai.mjs";

test("natural dialogue recognizes the sanitized card but preserves custom personas", () => {
  const read = path => readFileSync(new URL("../../../" + path, import.meta.url), "utf8");
  const card = read("personas/kirino-user.md").split("---").slice(2).join("---").trim();
  const cfg = JSON.parse(read("config/config.example.json"));
  assert.equal(naturalPersona(card, cfg), NATURAL_PERSONA);
  assert.equal(naturalPersona(card + "自定义", cfg), card + "自定义");
  assert.doesNotMatch(NATURAL_PERSONA, /我不认|我认|真是的|「|」/);
  assert.match(NATURAL_PERSONA, /\|\|\|/);
  assert.match(NATURAL_PERSONA, /<voice>/);
  assert.match(NATURAL_FORMAT, /空格短句/);
  cfg.ext["kirino-chat"].naturalDialogueEnabled = false;
  assert.equal(naturalPersona(card, cfg), card);
});

test("final guard removes model drafts without editing fenced examples or dropping faces", () => {
  assert.equal(cleanFinalReply("<think>草稿</think>答案"), "答案");
  const code = "```xml\n<think>示例</think>\n```";
  assert.equal(cleanFinalReply(code), code);
  const face = { kind: "face", value: "14" };
  assert.deepEqual(guardReplyItems([{ kind: "text", value: "<analysis>草稿" }, face]), [face]);
});

test("daily punctuation drops terminal periods but keeps sentence boundaries and emphasis", () => {
  assert.equal(softenDailyPunctuation("先看题。再计算。|||懂了！？"), "先看题。再计算|||懂了！？");
});

test("preserve English explanations and avoid truncating a genuine compliment reply", async () => {
  const { groundPhotoCompliment } = await import("../deai.mjs");
  const answer = "这句英文是 I need to check the user manual before use. 意思是使用前先看说明书。";
  assert.equal(cleanFinalReply(answer), answer);
  assert.equal(cleanFinalReply("I need to check the QQ sticker.\nFinal answer: 好呀"), "好呀");
  assert.equal(cleanFinalReply("```js\nconst x = 1"), "```js\nconst x = 1");
  const thanks = "谢谢，摄影师也给我发了教程。";
  assert.equal(groundPhotoCompliment(thanks, "你的照片好看"), thanks);
  assert.equal(softenDailyPunctuation("走啦，快点。"), "走啦，快点");
});

test("sf-lite trips balance circuit on HTTP 402 and skips redundant retries during cooldown", async () => {
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { askLite, resetLiteCircuit } = await import("../sf-lite.mjs");
  resetLiteCircuit();
  const root = mkdtempSync(join(tmpdir(), "kirino-sf-lite-"));
  mkdirSync(join(root, "local"), { recursive: true });
  writeFileSync(join(root, "local", "siliconflow-tts.json"), JSON.stringify({ apiKey: "test-key" }), "utf8");
  const prevFetch = globalThis.fetch;
  let calls = 0;
  const errors = [];
  globalThis.fetch = async () => {
    calls++;
    return { ok: false, status: 402, json: async () => ({ code: 30001 }) };
  };
  try {
    const api = { dataDir: (...p) => join(root, "modules-data", "kirino-chat", ...p), log: { warn() {} } };
    const r1 = await askLite({ prompt: "hi", onError: (e) => errors.push(e) }, api);
    const r2 = await askLite({ prompt: "hi again", onError: (e) => errors.push(e) }, api);
    assert.equal(r1, null);
    assert.equal(r2, null);
    assert.equal(calls, 1);
    assert.deepEqual(errors, ["balance", "balance"]);
  } finally {
    globalThis.fetch = prevFetch;
    resetLiteCircuit();
    rmSync(root, { recursive: true, force: true });
  }
});
