#!/usr/bin/env node
import { mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const changes = {
  "src/host.js": [
    "      items: (items, info) => mods.filter('reply/items', items, info),\n      send:",
    "      items: (items, info) => mods.filter('reply/items', items, info),\n      voiceAudio: (audio, info) => mods.filter('voice/audio', audio, info),\n      send:",
  ],
  "src/chat/hub.js": [
    "      b64 = readFileSync(voice.file).toString('base64')",
    `      const audio = readFileSync(voice.file)
      let prepared = audio
      if (hooks?.voiceAudio) {
        try {
          const padded = await hooks.voiceAudio(audio, { ffmpeg: findFfmpeg(getConfig().bili?.ffmpegPath || '') })
          if (Buffer.isBuffer(padded) && padded.length) prepared = padded
        } catch {
          log.warn('语音尾部处理失败，发送原音频')
        }
      }
      b64 = prepared.toString('base64')`,
  ],
};

export function patchVoiceTailFile(name, source, revert = false) {
  const [original, patched] = changes[name];
  const [from, to] = revert ? [patched, original] : [original, patched];
  const fromCount = source.split(from).length - 1;
  const toCount = source.split(to).length - 1;
  if (!fromCount && toCount === 1) return source;
  if (fromCount !== 1 || toCount) throw new Error(`未识别到 Aurabot 1.2.1 的语音尾部接线：${name}`);
  return source.replace(from, () => to);
}

function install(file, body) {
  const temporary = mkdtempSync(join(dirname(file.target), ".voice-tail-"));
  try {
    const staged = join(temporary, "module.js");
    writeFileSync(staged, body, { mode: file.mode });
    renameSync(staged, file.target);
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}

function main() {
  const { values, positionals } = parseArgs({ options: { revert: { type: "boolean" } }, allowPositionals: true });
  const [root] = positionals;
  if (positionals.length !== 1) throw new Error("用法：node scripts/patch-aurabot-voice-tail.mjs [--revert] <Aurabot 插件目录>");
  if (JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version !== "1.2.1") throw new Error("需要 Aurabot 1.2.1");
  const files = Object.keys(changes).map((name) => {
    const target = join(root, name);
    const before = readFileSync(target, "utf8");
    return { target, before, after: patchVoiceTailFile(name, before, values.revert), mode: statSync(target).mode & 0o777 };
  }).filter(({ before, after }) => before !== after);
  const installed = [];
  try {
    for (const file of files) {
      if (readFileSync(file.target, "utf8") !== file.before) throw new Error("宿主文件已变化，请核对后重试");
      install(file, file.after);
      installed.push(file);
    }
  } catch (error) {
    for (const file of installed.reverse()) install(file, file.before);
    throw error;
  }
  console.log(files.length ? (values.revert ? "已撤回语音尾部补丁" : "已应用语音尾部补丁") : "语音尾部补丁已处于目标状态");
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try { main(); } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
