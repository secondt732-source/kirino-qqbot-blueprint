#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { chmod, copyFile, link, lstat, mkdir, mkdtemp, open, readFile, readdir, realpath, rename, rm, rmdir, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { DatabaseSync, backup as sqliteBackup } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { setTimeout as delay } from "node:timers/promises";

const DATABASE = "memory.sqlite";
const SOURCES = [DATABASE, ...[
  "relations.json", "bonds.json", "profiles.json", "life-arcs.json", "kirino-diary.json", "owner-memory.json",
].map((name) => "modules-data/kirino-chat/" + name)];
const SIDECARS = ["-wal", "-shm", "-journal"].map((suffix) => DATABASE + suffix);
const MANIFEST = "manifest.json";
const ARCHIVE = /^persona-state-\d{8}T\d{9}Z-[a-f0-9]{8}\.tar\.gz$/;
const DAY = 86_400_000;

async function digest(file) {
  const hash = createHash("sha256");
  for await (const part of createReadStream(file)) hash.update(part);
  return hash.digest("hex");
}

async function sourceDigests(directory, files, optional = []) {
  const entries = {};
  for (const name of [...files, ...optional]) {
    const file = join(directory, name);
    try {
      const info = await lstat(file);
      if (!info.isFile()) throw new Error("备份输入必须是普通文件：" + name);
      entries[name] = await digest(file);
    } catch (error) {
      if (error.code !== "ENOENT" || !optional.includes(name)) throw error;
    }
  }
  return entries;
}

// Capture stable file bytes without opening the live SQLite database or changing its WAL.
async function capture(root, directory) {
  let stable = false;
  for (let attempt = 0; attempt < 6; attempt++) {
    const before = await sourceDigests(root, SOURCES, SIDECARS);
    for (const name of SIDECARS) await rm(join(directory, name), { force: true });
    try {
      for (const name of Object.keys(before)) {
        const target = join(directory, name);
        await mkdir(dirname(target), { recursive: true, mode: 0o700 });
        await copyFile(join(root, name), target);
        await chmod(target, 0o600);
      }
      const copy = await sourceDigests(directory, SOURCES, SIDECARS);
      const after = await sourceDigests(root, SOURCES, SIDECARS);
      if (JSON.stringify(before) === JSON.stringify(copy) && JSON.stringify(before) === JSON.stringify(after)) {
        stable = true;
        break;
      }
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    if (attempt < 5) await delay(250);
  }
  if (!stable) throw new Error("连续六次未取得稳定读取窗口，请在写入较少时重试");

  const snapshot = join(directory, "normalized.sqlite");
  const copiedDb = new DatabaseSync(join(directory, DATABASE));
  try { await sqliteBackup(copiedDb, snapshot); } finally { copiedDb.close(); }
  await chmod(snapshot, 0o600);
  for (const name of SIDECARS) await rm(join(directory, name), { force: true });
  await rename(snapshot, join(directory, DATABASE));
  return sourceDigests(directory, SOURCES);
}

function tar(args, options = {}) {
  return execFileSync("tar", args, { stdio: ["ignore", "pipe", "ignore"], ...options });
}

function readRecord(path) {
  const name = basename(path);
  if (!ARCHIVE.test(name)) throw new Error("备份文件名无效");
  const members = tar(["-tzf", path], { encoding: "utf8" }).trim().split("\n");
  if (members.filter((item) => item === MANIFEST).length !== 1 || new Set(members).size !== members.length ||
      members.some((item) => item !== MANIFEST && !SOURCES.includes(item))) throw new Error("归档包含未知或重复文件");
  const manifest = JSON.parse(tar(["-xOzf", path, MANIFEST], { encoding: "utf8" }));
  const files = manifest?.files;
  if (manifest?.version !== 1 || !Number.isFinite(Date.parse(manifest.createdAt)) || !files ||
      Object.keys(files).length !== SOURCES.length || SOURCES.some((item) => !/^[a-f0-9]{64}$/.test(files[item] ?? "")) ||
      !(manifest.parent === null || (typeof manifest.parent === "string" && ARCHIVE.test(manifest.parent)))) {
    throw new Error("备份清单格式无效");
  }
  return { ...manifest, path, name, members: members.filter((item) => item !== MANIFEST).sort() };
}

function readChain(archive, repoDir = dirname(archive)) {
  const chain = [];
  const seen = new Set();
  let current = readRecord(archive);
  while (true) {
    if (seen.has(current.name)) throw new Error("增量备份链形成循环");
    seen.add(current.name);
    chain.unshift(current);
    if (!current.parent) break;
    current = readRecord(join(repoDir, current.parent));
  }
  return chain;
}

async function materialize(chain, directory) {
  let previous;
  for (const record of chain) {
    const changed = SOURCES.filter((name) => record.files[name] !== previous?.[name]).sort();
    if (JSON.stringify(changed) !== JSON.stringify(record.members)) throw new Error("归档内容与应有的增量不符");
    for (const name of changed) {
      const destination = join(directory, name);
      await mkdir(dirname(destination), { recursive: true, mode: 0o700 });
      const output = await open(destination, "w", 0o600);
      try { tar(["-xOzf", record.path, name], { stdio: ["ignore", output.fd, "ignore"] }); }
      finally { await output.close(); }
      if (await digest(destination) !== record.files[name]) throw new Error("SHA-256 校验失败：" + name);
    }
    previous = record.files;
  }
  for (const name of SOURCES.slice(1)) JSON.parse(await readFile(join(directory, name), "utf8"));
  const db = new DatabaseSync(join(directory, DATABASE), { readOnly: true });
  try {
    const rows = db.prepare("PRAGMA integrity_check").all();
    if (rows.length !== 1 || rows[0].integrity_check !== "ok") throw new Error("SQLite 完整性校验失败");
  } finally { db.close(); }
  for (const name of SIDECARS) await rm(join(directory, name), { force: true });
  return previous;
}

export function retainedArchives(records, cutoff) {
  const byName = new Map(records.map((record) => [record.name, record]));
  const keep = new Set();
  for (const record of records) {
    if (Date.parse(record.createdAt) < cutoff) continue;
    let current = record;
    while (current && !keep.has(current.name)) {
      keep.add(current.name);
      if (current.parent && !byName.has(current.parent)) throw new Error("保留范围内的增量备份缺少父归档");
      current = byName.get(current.parent);
    }
  }
  return keep;
}

async function canonical(path) {
  try { return await realpath(path); }
  catch (error) {
    if (error.code !== "ENOENT" || dirname(path) === path) throw error;
    return join(await canonical(dirname(path)), basename(path));
  }
}

function inside(root, path) {
  const rel = relative(root, path);
  return rel === "" || (rel !== ".." && !rel.startsWith(".." + sep));
}

async function lock(directory, operation) {
  const path = join(directory, ".persona-state.lock");
  let handle;
  try { handle = await open(path, "wx", 0o600); }
  catch (error) {
    if (error.code === "EEXIST") throw new Error("备份目录已锁定，请确认上一项备份或恢复已结束");
    throw error;
  }
  try {
    await handle.writeFile(process.pid + "\n");
    return await operation();
  } finally {
    await handle.close();
    await unlink(path);
  }
}

async function createBackup(root, directory, mode, retainDays) {
  const timestamp = new Date();
  const stamp = timestamp.toISOString().replace(/[-:.]/g, "");
  const name = `persona-state-${stamp}-${randomUUID().slice(0, 8)}.tar.gz`;
  const inventory = (await readdir(directory)).filter((file) => ARCHIVE.test(file)).sort();
  const parent = mode === "incremental" && inventory.length ? readRecord(join(directory, inventory.at(-1))) : null;
  const work = await mkdtemp(join(directory, ".persona-work-"));
  try {
    const input = join(work, "input");
    const files = await capture(root, input);
    const changes = SOURCES.filter((file) => files[file] !== parent?.files[file]);
    await writeFile(join(input, MANIFEST), JSON.stringify({ version: 1, createdAt: timestamp.toISOString(), parent: parent?.name ?? null, files }, null, 2) + "\n", { mode: 0o600 });
    const staging = join(work, name);
    await writeFile(staging, "", { flag: "wx", mode: 0o600 });
    tar(["-czf", staging, "-C", input, MANIFEST, ...changes]);
    await chmod(staging, 0o600);
    await materialize(readChain(staging, directory), join(work, "verified"));
    const archive = join(directory, name);
    await link(staging, archive);
    let pruned = 0;
    if (retainDays > 0) {
      try {
        const records = [...inventory, name].map((entry) => readRecord(join(directory, entry)));
        const keep = retainedArchives(records, timestamp.getTime() - retainDays * DAY);
        for (const record of records) {
          if (keep.has(record.name)) continue;
          await unlink(record.path);
          pruned++;
        }
      } catch (error) {
        console.warn("备份已验证，留存清理未完成：" + error.message);
      }
    }
    console.log(JSON.stringify({ archive, mode: parent ? "incremental" : "full", files: changes.length, verified: true, pruned }));
  } finally { await rm(work, { recursive: true, force: true }); }
}

async function restoreBackup(archive, target) {
  try {
    await lstat(target);
    throw new Error("恢复目标已存在，请指定新的隔离目录");
  } catch (error) { if (error.code !== "ENOENT") throw error; }
  const work = await mkdtemp(join(dirname(target), ".persona-restore-"));
  try {
    const content = join(work, "state");
    const chain = readChain(archive);
    await materialize(chain, content);
    await mkdir(target, { mode: 0o700 });
    try { await rename(content, target); }
    catch (error) { await rmdir(target).catch(() => {}); throw error; }
    console.log(JSON.stringify({ target, archives: chain.length, files: SOURCES.length, verified: true }));
  } finally { await rm(work, { recursive: true, force: true }); }
}

async function main() {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: {
    "data-dir": { type: "string" }, "backup-dir": { type: "string" }, mode: { type: "string", default: "incremental" },
    "retain-days": { type: "string", default: "35" }, archive: { type: "string" }, target: { type: "string" },
    help: { type: "boolean" },
  } });
  if (values.help) {
    console.log("node scripts/backup-persona-state.mjs backup [--data-dir PATH] [--backup-dir PATH] [--mode incremental|full] [--retain-days 35]\nnode scripts/backup-persona-state.mjs restore --archive FILE --target NEW_DIRECTORY");
    return;
  }
  const [command] = positionals;
  if (positionals.length !== 1 || !["backup", "restore"].includes(command)) throw new Error("使用 backup 或 restore 子命令，详见 --help");
  const dshHome = process.env.DSH_HOME || join(homedir(), ".dsh");
  if (command === "restore") {
    if (!values.archive || !values.target) throw new Error("restore 需要 --archive 和 --target");
    const archive = resolve(values.archive);
    const target = resolve(values.target);
    return lock(await realpath(dirname(archive)), () => restoreBackup(archive, target));
  }
  const retainDays = Number(values["retain-days"]);
  if (!/^\d+$/.test(values["retain-days"]) || !Number.isSafeInteger(retainDays) || !["incremental", "full"].includes(values.mode)) {
    throw new Error("--mode 使用 incremental 或 full，--retain-days 使用非负整数");
  }
  const root = await realpath(resolve(values["data-dir"] || process.env.AURABOT_DATA_DIR || join(dshHome, "plugins-data", "aurabot")));
  const directory = await canonical(resolve(values["backup-dir"] || join(dshHome, "backups", "kirino-persona-state")));
  if (inside(root, directory)) throw new Error("备份目录须在生产数据目录之外");
  await mkdir(directory, { recursive: true, mode: 0o700 });
  return lock(directory, () => createBackup(root, directory, values.mode, retainDays));
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try { await main(); } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
