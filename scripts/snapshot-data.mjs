#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { chmod, copyFile, lstat, mkdir, mkdtemp, readdir, realpath, rm, writeFile, link } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { parseArgs } from "node:util";
import { DatabaseSync } from "node:sqlite";

const DATABASES = ["memory.sqlite", "memory.sqlite-wal", "memory.sqlite-shm", "memories.json", "memory-json-fallback.json"];
const { values } = parseArgs({ options: {
  "data-dir": { type: "string" },
  output: { type: "string" },
  service: { type: "string" },
  offline: { type: "boolean" },
  help: { type: "boolean" },
} });

function usage() {
  console.log("node scripts/snapshot-data.mjs --output SNAPSHOT.tar.gz [--data-dir PATH] [--service dsh-aurabot | --offline]");
}

async function copyTree(source, destination, { optional = false } = {}) {
  let info;
  try {
    info = await lstat(source);
  } catch (error) {
    if (optional && error.code === "ENOENT") return;
    throw error;
  }
  if (info.isDirectory()) {
    await mkdir(destination, { mode: 0o700 });
    for (const name of (await readdir(source)).sort()) await copyTree(join(source, name), join(destination, name));
    return;
  }
  if (!info.isFile()) throw new Error("不支持快照中的特殊文件：" + basename(source));
  await copyFile(source, destination);
  await chmod(destination, 0o600);
}

async function checksum(file) {
  const hash = createHash("sha256");
  for await (const part of createReadStream(file)) hash.update(part);
  return hash.digest("hex");
}

async function manifest(directory, root = directory) {
  const entries = [];
  for (const item of (await readdir(directory, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
    const path = join(directory, item.name);
    if (item.isDirectory()) {
      entries.push(...await manifest(path, root));
    } else {
      const name = relative(root, path);
      if (/[\r\n\\]/.test(name)) throw new Error("快照文件名不能含换行或反斜杠");
      entries.push(await checksum(path) + "  " + name);
    }
  }
  return entries;
}

async function verifySQLite(directory) {
  const database = join(directory, DATABASES[0]);
  try {
    await lstat(database);
  } catch (error) {
    if (error.code === "ENOENT") return;
    throw error;
  }
  const verifyDir = await mkdtemp(join(tmpdir(), "aurabot-snapshot-verify-"));
  try {
    for (const name of DATABASES.slice(0, 3)) await copyTree(join(directory, name), join(verifyDir, name), { optional: true });
    const db = new DatabaseSync(join(verifyDir, DATABASES[0]), { readOnly: true });
    try {
      const result = db.prepare("PRAGMA integrity_check").all();
      if (result.length !== 1 || result[0].integrity_check !== "ok") throw new Error("SQLite 完整性校验失败");
    } finally {
      db.close();
    }
  } finally {
    await rm(verifyDir, { recursive: true, force: true });
  }
}

function serviceState(service) {
  const properties = execFileSync("systemctl", ["show", "--property=LoadState", "--property=ActiveState", service], { encoding: "utf8" })
    .trim().split("\n").map((row) => row.split("="));
  const state = Object.fromEntries(properties);
  if (state.LoadState !== "loaded") throw new Error("找不到要暂停的服务：" + service);
  return state.ActiveState;
}

async function collect(dataRoot, destination, service) {
  const state = service ? serviceState(service) : "inactive";
  if (!["active", "inactive", "failed"].includes(state)) throw new Error("服务尚未稳定：" + state);
  const restart = state === "active";
  let interrupted = false;
  const interrupt = () => { interrupted = true; };
  for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, interrupt);
  try {
    if (restart) execFileSync("systemctl", ["stop", service], { stdio: "inherit" });
    if (service && !["inactive", "failed"].includes(serviceState(service))) throw new Error("写入服务仍在运行");
    for (const name of DATABASES) await copyTree(join(dataRoot, name), join(destination, name), { optional: true });
    await copyTree(join(dataRoot, "modules-data"), join(destination, "modules-data"));
  } finally {
    try {
      if (restart) execFileSync("systemctl", ["start", service], { stdio: "inherit" });
    } finally {
      for (const signal of ["SIGINT", "SIGTERM"]) process.off(signal, interrupt);
    }
  }
  if (interrupted) throw new Error("已中断快照");
}

async function snapshot() {
  if (!values.output || Boolean(values.service) === Boolean(values.offline)) {
    usage();
    throw new Error("指定输出文件，并选用 --service 或 --offline");
  }
  if (values.service && !/^[a-zA-Z0-9][a-zA-Z0-9_.@-]*$/.test(values.service)) throw new Error("无效的 systemd 服务名");
  const dataRoot = await realpath(values["data-dir"] || process.env.AURABOT_DATA_DIR ||
    join(process.env.DSH_HOME || join(homedir(), ".dsh"), "plugins-data", "aurabot"));
  const requested = resolve(values.output);
  const outputDir = await realpath(dirname(requested));
  if (outputDir === dataRoot || outputDir.startsWith(dataRoot + sep)) throw new Error("快照目录须在 Aurabot 数据目录之外");
  const output = join(outputDir, basename(requested));
  try {
    await lstat(output);
    throw new Error("快照文件已存在");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  const temporary = await mkdtemp(join(outputDir, ".aurabot-snapshot-"));
  const files = join(temporary, "files");
  const archive = join(temporary, "snapshot.tar.gz");
  try {
    await mkdir(files, { mode: 0o700 });
    await collect(dataRoot, files, values.service);
    await verifySQLite(files);
    await writeFile(join(files, "SHA256SUMS"), (await manifest(files)).join("\n") + "\n", { mode: 0o600 });
    await writeFile(archive, "", { mode: 0o600, flag: "wx" });
    execFileSync("tar", ["-czf", archive, "-C", files, "."], { stdio: "inherit" });
    await link(archive, output);
    console.log("快照已保存 " + output);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

if (values.help) usage();
else {
  try {
    await snapshot();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
