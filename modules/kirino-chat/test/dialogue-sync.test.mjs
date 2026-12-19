import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { naturalPersona, NATURAL_PERSONA } from "../natural-dialogue.mjs";
import { cleanFinalReply, guardReplyItems } from "../final-reply-guard.mjs";
import { softenDailyPunctuation } from "../deai.mjs";

test("natural dialogue recognizes the sanitized card but preserves custom personas", () => {
  const read = path => readFileSync(new URL("../../../" + path, import.meta.url), "utf8");
  const card = read("personas/kirino-user.md").split("---").slice(2).join("---").trim();
  const cfg = JSON.parse(read("config/config.example.json"));
  assert.equal(naturalPersona(card, cfg), NATURAL_PERSONA);
  assert.equal(naturalPersona(card + "自定义", cfg), card + "自定义");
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
