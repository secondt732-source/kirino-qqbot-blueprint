#!/usr/bin/env node
import { lstatSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { migrateProfileFactsDocument } from "../modules/kirino-chat/profile-facts.mjs";

try {
  const { values, positionals } = parseArgs({ options: { write: { type: "boolean" } }, allowPositionals: true });
  const [file] = positionals;
  if (positionals.length !== 1) throw new Error("用法：node scripts/migrate-profile-facts.mjs [--write] <profiles.json>");
  if (!lstatSync(file).isFile()) throw new Error("群档案迁移只接收普通文件");
  const before = readFileSync(file, "utf8");
  const raw = JSON.parse(before);
  if (!raw || Array.isArray(raw) || typeof raw !== "object" ||
      (Object.hasOwn(raw, "profiles") && (!raw.profiles || Array.isArray(raw.profiles) || typeof raw.profiles !== "object"))) {
    throw new Error("群档案格式无效");
  }
  const next = migrateProfileFactsDocument(raw, Date.now());
  const changed = JSON.stringify(raw) !== JSON.stringify(next);
  if (changed && values.write) {
    const temporary = mkdtempSync(join(dirname(file), ".profile-facts-"));
    try {
      const staged = join(temporary, "profiles.json");
      writeFileSync(staged, JSON.stringify(next, null, 2) + "\n", { mode: 0o600 });
      if (readFileSync(file, "utf8") !== before) throw new Error("群档案已变化，请停写后重试");
      renameSync(staged, file);
    } finally {
      rmSync(temporary, { recursive: true, force: true });
    }
  }
  console.log(!changed ? "群档案元数据已齐备" : values.write ? "已补群档案事实元数据" : "预览：可补群档案事实元数据");
} catch (error) {
  console.error(error?.code ? "群档案迁移失败：" + error.code : error instanceof SyntaxError ? "群档案 JSON 无效" : error.message);
  process.exitCode = 1;
}
