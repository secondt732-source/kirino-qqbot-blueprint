import { closeSync, fsyncSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

function readArchive(file) {
  try {
    const archive = JSON.parse(readFileSync(file, "utf8"));
    if (archive?.version !== 1 || !Array.isArray(archive.entries)) throw new Error("旧记忆归档格式无效");
    return archive;
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    return { version: 1, lastArchivedAt: null, entries: [] };
  }
}

function syncPath(file) {
  const fd = openSync(file, "r");
  try { fsyncSync(fd); } finally { closeSync(fd); }
}

export function legacyArchive(file) {
  let current;
  const load = () => current ??= readArchive(file);
  return {
    status() {
      const archive = load();
      return { archived: archive.entries.length, lastArchivedAt: archive.lastArchivedAt };
    },
    append(items, now) {
      if (!items.length) return this.status();
      const archive = load();
      const entries = new Map(archive.entries.map((entry) => [String(entry.item.id), entry]));
      for (const item of items) {
        const key = String(item.id);
        const previous = entries.get(key);
        if (!previous || JSON.stringify(previous.item) !== JSON.stringify(item)) entries.set(key, { archivedAt: now, item });
      }
      const next = { version: 1, lastArchivedAt: now, entries: [...entries.values()] };
      const temporary = file + "." + process.pid + ".tmp";
      try {
        const encoded = JSON.stringify(next) + "\n";
        writeFileSync(temporary, encoded, { mode: 0o600, flush: true });
        if (readFileSync(temporary, "utf8") !== encoded) throw new Error("旧记忆归档校验失败");
        renameSync(temporary, file);
        syncPath(dirname(file));
      } finally {
        try { unlinkSync(temporary); } catch (error) { if (error.code !== "ENOENT") throw error; }
      }
      current = next;
      return this.status();
    },
  };
}
