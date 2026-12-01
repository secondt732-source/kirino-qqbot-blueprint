#!/usr/bin/env node
import { mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const TARGET = "src/chat/chat-model.js";
const ORIGINAL = "export const CHAT_MODEL_EFFORTS = ['', 'low', 'high', 'max']";
const PATCHED = "export const CHAT_MODEL_EFFORTS = ['', 'off', 'low', 'high', 'max']";

export function patchChatEffort(source, { revert = false } = {}) {
  const lines = source.split("\n");
  const matching = lines.map((line, index) => ({ line: line.replace(/\r$/, ""), index }))
    .filter(({ line }) => line === ORIGINAL || line === PATCHED);
  if (matching.length !== 1) throw new Error("未找到唯一的 Aurabot 1.2.1 聊天推理档位定义");
  const [{ index, line }] = matching;
  const replacement = revert ? ORIGINAL : PATCHED;
  if (line === replacement) return source;
  lines[index] = replacement + (lines[index].endsWith("\r") ? "\r" : "");
  return lines.join("\n");
}

function main() {
  const { values, positionals } = parseArgs({ options: { revert: { type: "boolean" } }, allowPositionals: true });
  const [directory] = positionals;
  if (positionals.length !== 1) throw new Error("用法：node scripts/patch-aurabot-chat-effort.mjs [--revert] <Aurabot 插件目录>");
  if (JSON.parse(readFileSync(join(directory, "package.json"), "utf8")).version !== "1.2.1") {
    throw new Error("此补丁仅适用于 Aurabot 1.2.1");
  }
  const file = join(directory, TARGET);
  const source = readFileSync(file, "utf8");
  const updated = patchChatEffort(source, values);
  if (source === updated) {
    console.log(values.revert ? "聊天推理档补丁已撤回" : "聊天推理档补丁已应用");
    return;
  }
  const temporary = mkdtempSync(join(dirname(file), ".chat-effort-"));
  try {
    const staged = join(temporary, "chat-model.js");
    writeFileSync(staged, updated, { mode: statSync(file).mode & 0o777 });
    if (readFileSync(file, "utf8") !== source) throw new Error("宿主文件已变化，请核对后重试");
    renameSync(staged, file);
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
  console.log(values.revert ? "已撤回聊天推理档补丁" : "已应用聊天推理档补丁");
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try { main(); } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
