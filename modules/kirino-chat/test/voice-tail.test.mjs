import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { registerVoiceTail } from "../voice-tail.mjs";
import { patchQuietFile } from "../../../scripts/patch-aurabot-quiet.mjs";
import { patchTimeWindowsFile } from "../../../scripts/patch-aurabot-time-windows.mjs";

function fixture() {
  const settings = {};
  const warnings = [];
  let processAudio, status;
  registerVoiceTail({
    config: () => ({ ext: { "kirino-chat": settings } }),
    log: { warn: (message) => warnings.push(message) },
    on: (_name, hook) => { processAudio = hook; },
    route: (_name, handler) => { status = handler; },
  });
  return { processAudio, status, settings, warnings };
}

test("voice clips keep their format and get 400 ms of quiet samples after the original audio", async (t) => {
  const ffmpeg = process.env.FFMPEG_BIN || "ffmpeg";
  const probe = spawnSync(ffmpeg, ["-hide_banner", "-encoders"], { encoding: "utf8" });
  if (probe.error?.code === "ENOENT") { t.skip("缺少 FFmpeg"); return; }
  assert.equal(probe.status, 0);
  const root = mkdtempSync(join(tmpdir(), "kirino-voice-tail-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const run = (args) => execFileSync(ffmpeg, ["-v", "error", ...args]);
  const decode = (file) => run(["-i", file, "-ar", "24000", "-ac", "1", "-f", "s16le", "pipe:1"]);
  const f = fixture();
  for (const [container, codec, header] of [
    ["wav", "pcm_s16le", "RIFF"],
    ["mp3", "libmp3lame", "ID3"],
    ["ogg", "libopus", "OggS"],
    ["ogg", "libvorbis", "OggS"],
  ]) {
    await t.test(codec, async (t) => {
      if (!probe.stdout.includes(codec)) { t.skip(`缺少 ${codec} 编码器`); return; }
      const input = join(root, `${codec}.${container}`);
      const output = join(root, `${codec}.padded.${container}`);
      run(["-f", "lavfi", "-i", "sine=frequency=440:sample_rate=24000:duration=0.5", "-c:a", codec, input]);
      const original = readFileSync(input);
      const padded = await f.processAudio(original, { ffmpeg });
      assert.notEqual(padded, original);
      assert.equal(padded.toString("ascii", 0, header.length), header);
      writeFileSync(output, padded);
      const before = decode(input);
      const after = decode(output);
      assert(Math.abs((after.length - before.length) / 2 - 9600) <= (container === "wav" ? 0 : 480));
      if (container === "wav") assert.deepEqual(after.subarray(0, before.length), before);
      const quiet = after.subarray(-7200 * 2);
      for (let offset = 0; offset < quiet.length; offset += 2) assert(Math.abs(quiet.readInt16LE(offset)) < 8);
      assert.deepEqual(readFileSync(input), original);
    });
  }
  assert.equal(f.status().originalOnFailure, 0);
  assert.equal(f.status().voiceTailMs, 400);
});

test("disabled padding, missing FFmpeg, and bad audio all keep the original voice bytes", async () => {
  const f = fixture();
  const wav = Buffer.from("RIFF0000WAVE");
  const unknown = Buffer.from("#!SILK_V3");
  f.settings.voiceTailMs = 0;
  assert.equal(await f.processAudio(wav), wav);
  f.settings.voiceTailMs = 400;
  assert.equal(await f.processAudio(unknown), unknown);
  assert.equal(await f.processAudio(wav), wav);
  assert.equal(await f.processAudio(wav), wav);
  assert.equal(await f.processAudio(wav, { ffmpeg: join(tmpdir(), "kirino-ffmpeg-nonexistent", "ffmpeg") }), wav);
  assert.equal(f.status().originalOnFailure, 4);
  assert.equal(f.status().padded, 0);
  assert.equal(f.warnings.length, 3);
});

test("the host patch sends the padded chat record, preserves subtitles and reverts cleanly", async (t) => {
  const source = process.env.AURABOT_PLUGIN_DIR;
  if (!source) { t.skip("缺少宿主路径"); return; }
  const root = mkdtempSync(join(tmpdir(), "kirino-voice-tail-host-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "src/chat"), { recursive: true });
  writeFileSync(join(root, "package.json"), readFileSync(join(source, "package.json")));
  const originals = new Map();
  for (const name of ["src/host.js", "src/chat/hub.js"]) {
    const body = readFileSync(join(source, name), "utf8");
    const base = name.endsWith("hub.js") ? patchQuietFile(name, body) : body;
    const previous = patchTimeWindowsFile(name, base);
    writeFileSync(join(root, name), previous);
    originals.set(name, previous);
  }
  const script = fileURLToPath(new URL("../../../scripts/patch-aurabot-voice-tail.mjs", import.meta.url));
  const run = (...args) => execFileSync(process.execPath, [script, ...args, root], { encoding: "utf8" });
  run();
  assert.match(run(), /已处于目标状态/);
  const hub = readFileSync(join(root, "src/chat/hub.js"), "utf8");
  const host = readFileSync(join(root, "src/host.js"), "utf8");
  assert.match(host, /mods\.filter\('voice\/audio', audio, info\)/);
  const voiceFile = (code) => code.match(/  async function sendVoiceFile\([\s\S]*?\n  }/)[0];
  assert.equal(voiceFile(hub), voiceFile(originals.get("src/chat/hub.js")));
  const { parseReply, cleanOutboundText } = await import(`${source}/src/chat/reply.js`);
  const reply = parseReply("<voice>もう！</voice>\n真是的！");
  assert.deepEqual(reply.items.map(({ kind, value }) => [kind, value]), [["voice", "もう！"], ["text", "真是的！"]]);
  const original = Buffer.from("original audio fixture");
  const padded = Buffer.from("padded audio fixture");
  const output = [];
  const warnings = [];
  const dependencies = {
    cleanOutboundText, cleaningFor: () => ({}), splitSpeakable: (spoken) => ({ spoken }),
    tts: { speak: async () => ({ file: "fixture", engine: "fixture" }) }, readFileSync: () => original,
    hooks: { voiceAudio: async () => padded }, findFfmpeg: () => "ffmpeg", getConfig: () => ({ enabled: true }),
    sendSegments: async (_chat, segments) => { output.push(segments[0]); return { message_id: "fixture" }; },
    log: { warn: (notice) => warnings.push(notice) }, bump() {}, FILE_TIMEOUT_MS: 1,
  };
  const sourceOfSend = hub.match(/  async function sendVoice\([\s\S]*?\n  }/)[0];
  const sendVoice = new Function(...Object.keys(dependencies), `${sourceOfSend}\nreturn sendVoice;`)(...Object.values(dependencies));
  assert.equal(await sendVoice("private:301", reply.items[0].value), true);
  assert.deepEqual(output[0], { type: "record", data: { file: `base64://${padded.toString("base64")}` } });
  dependencies.hooks.voiceAudio = async () => { throw new Error("fixture"); };
  assert.equal(await sendVoice("private:301", reply.items[0].value), true);
  assert.equal(output[1].data.file, `base64://${original.toString("base64")}`);
  assert.equal(warnings.length, 1);
  for (const name of originals.keys()) execFileSync(process.execPath, ["--check", join(root, name)]);
  run("--revert");
  assert.match(run("--revert"), /已处于目标状态/);
  for (const [name, original] of originals) assert.equal(readFileSync(join(root, name), "utf8"), original);
});
