import { createHash, createHmac, randomBytes } from "node:crypto";
import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const MODULES = ["kirino-chat", "kirino-perception", "kirino-ambient", "memory"];

function sortKeys(value) {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, sortKeys(value[key])]));
  }
  return value;
}

function fileAt(root, entry) {
  if (!/^(?:[\w.-]+\/)*[\w.-]+$/.test(entry) || entry.split("/").includes("..")) throw new Error("Invalid relative file");
  const base = realpathSync(root);
  const file = realpathSync(resolve(base, entry));
  const location = relative(base, file);
  if (isAbsolute(location) || location === ".." || location.startsWith(".." + sep)) throw new Error("File is outside the release root");
  return readFileSync(file);
}

function configValue(config, field) {
  if (!/^[A-Za-z][\w-]*(?:\.[A-Za-z][\w-]*)*$/.test(field)) throw new Error("Invalid setting path");
  return field.split(".").reduce((value, key) => value && Object.hasOwn(value, key) ? value[key] : undefined, config);
}

function fingerprint(config, field, salt) {
  const value = configValue(config, field);
  return createHmac("sha256", salt).update(JSON.stringify([sortKeys(value), value !== undefined])).digest("hex");
}

export function captureRelease({ dataDir, hostDir, files, fields, salt = randomBytes(32).toString("hex") }) {
  const config = JSON.parse(fileAt(dataDir, "config.json"));
  return {
    modules: Object.fromEntries(MODULES.map((id) => [id, JSON.parse(fileAt(dataDir, `modules/${id}/module.json`)).version])),
    host: Object.fromEntries(files.map((file) => [file, createHash("sha256").update(fileAt(hostDir, file)).digest("hex")])),
    config: Object.fromEntries(fields.map((field) => [field, fingerprint(config, field, salt)])),
    salt,
  };
}

export function checkRelease(manifest, { dataDir, hostDir, loaded, effectiveConfig }) {
  const config = effectiveConfig || JSON.parse(fileAt(dataDir, "config.json"));
  const report = [];
  for (const id of MODULES) {
    const actual = loaded.find((entry) => entry.id === id && entry.running)?.version;
    report.push({ kind: "module", key: id, status: typeof actual === "string" && actual === manifest.modules[id] ? "ok" : "drift" });
  }
  for (const [file, expected] of Object.entries(manifest.host)) {
    let actual;
    try { actual = createHash("sha256").update(fileAt(hostDir, file)).digest("hex"); } catch {}
    report.push({ kind: "host", key: file, status: actual === expected ? "ok" : "drift" });
  }
  for (const [field, expected] of Object.entries(manifest.config)) {
    report.push({ kind: "config", key: field, status: fingerprint(config, field, manifest.salt) === expected ? "ok" : "drift" });
  }
  return { ok: report.every(({ status }) => status === "ok"), report };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const { positionals, values: args } = parseArgs({ allowPositionals: true, options: {
      "data-dir": { type: "string" }, "host-dir": { type: "string" }, manifest: { type: "string" },
      files: { type: "string", multiple: true }, fields: { type: "string", multiple: true }, port: { type: "string", default: "16190" },
    } });
    const [operation] = positionals;
    const options = { dataDir: args["data-dir"], hostDir: args["host-dir"], files: args.files, fields: args.fields };
    if (positionals.length !== 1 || !options.dataDir || !options.hostDir || !args.manifest) throw new Error();
    if (operation === "capture" && options.files?.length && options.fields?.length) {
      const manifest = captureRelease(options);
      writeFileSync(args.manifest, JSON.stringify(manifest, null, 2) + "\n", { flag: "wx", mode: 0o600 });
      console.log(JSON.stringify({ ok: true, modules: MODULES.length, files: options.files.length, fields: options.fields.length }));
    } else if (operation === "check" && /^\d{1,5}$/.test(args.port) && Number(args.port) > 0 && Number(args.port) <= 65535) {
      const result = await fetch(`http://127.0.0.1:${args.port}/aurabot/api/state`, { redirect: "error", signal: AbortSignal.timeout(5000) });
      if (!result.ok) throw new Error();
      const state = await result.json();
      if (!state.ok || !Array.isArray(state.modules) || !state.config) throw new Error();
      const manifest = JSON.parse(readFileSync(args.manifest, "utf8"));
      const report = checkRelease(manifest, { ...options, loaded: state.modules, effectiveConfig: state.config });
      console.log(JSON.stringify(report, null, 2));
      if (!report.ok) process.exitCode = 1;
    } else {
      throw new Error();
    }
  } catch {
    console.error("配置漂移检查未完成，请检查参数、清单和回环状态接口");
    process.exitCode = 1;
  }
}
