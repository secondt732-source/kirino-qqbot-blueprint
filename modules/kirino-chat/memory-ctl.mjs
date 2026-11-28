// 用户可控记忆命令 (/记忆 查看|删除|清空) + chatlog 60天自动清理（严格按用户隔离隐私）
import { existsSync, readdirSync, unlinkSync } from "node:fs";
import { join } from "node:path";

const MEM_DB_PATH = "/home/ubuntu/.dsh/plugins-data/aurabot/memory.sqlite";
const CHATLOG_DIR = "/home/ubuntu/.dsh/plugins-data/aurabot/chatlog";
const RETENTION_DAYS = 60;

async function openDb() {
  const { DatabaseSync } = await import("node:sqlite");
  return new DatabaseSync(MEM_DB_PATH);
}

function readAllItems(db) {
  const rows = db.prepare("SELECT id, json FROM items").all();
  return rows.map((r) => {
    try { return { id: r.id, ...JSON.parse(r.json) }; }
    catch { return null; }
  }).filter(Boolean).sort((a, b) => Number(b.at || b.saidAt || 0) - Number(a.at || a.saidAt || 0));
}

export function cleanupOldChatlogs(log) {
  try {
    if (!existsSync(CHATLOG_DIR)) return 0;
    const cutoff = Date.now() - RETENTION_DAYS * 86400_000;
    let removed = 0;
    for (const f of readdirSync(CHATLOG_DIR)) {
      const m = f.match(/^(\d{4}-\d{2}-\d{2})\.jsonl$/);
      if (!m) continue;
      const ts = Date.parse(m[1] + "T00:00:00Z");
      if (Number.isFinite(ts) && ts < cutoff) {
        unlinkSync(join(CHATLOG_DIR, f));
        removed++;
      }
    }
    if (removed > 0) log?.info(`[kirino-chat] 已自动清理超过 ${RETENTION_DAYS} 天的 chatlog 文件 ${removed} 个`);
    return removed;
  } catch { return 0; }
}

export function registerMemoryControls(api) {
  api.later(5000, () => cleanupOldChatlogs(api.log));
  api.every(24 * 3600_000, () => cleanupOldChatlogs(api.log), "chatlog-60d-cleanup");

  api.on("message", async (msg) => {
    const raw = String(msg?.text || msg?.wakeText || "").trim();
    const m = raw.match(/^[/／]记忆(?:\s+(.*))?$/);
    if (!m) return false;

    const uid = String(msg.userId || "");
    const ownerQQ = String(api.config().ownerQQ || "<YOUR_OWNER_QQ>");
    const isOwner = uid === ownerQQ;
    const arg = String(m[1] || "查看").trim();

    let db;
    try {
      db = await openDb();
      const all = readAllItems(db);
      const mine = isOwner
        ? all
        : all.filter((it) => String(it.about || "") === uid);

      // 1. 查看
      if (!arg || /^(查看|列表|list)$/i.test(arg)) {
        if (!mine.length) {
          await api.reply(msg, "关于你的记忆现在是空的 没记什么");
          return true;
        }
        const lines = mine.slice(0, 12).map((it) => {
          const idShort = String(it.id).slice(0, 6);
          const text = String(it.text || "").replace(/\s+/g, " ").slice(0, 48);
          const tag = it.aboutName ? `[${it.aboutName}] ` : "";
          return `${idShort} | ${tag}${text}`;
        });
        await api.reply(msg, `共 ${mine.length} 条记忆（显示最近 ${lines.length} 条）\n` + lines.join("\n") + "\n发 /记忆 删除 <编号或关键词> 可删掉");
        return true;
      }

      // 2. 删除
      const delMatch = arg.match(/^(?:删除|删|del|rm)\s+(.+)$/i);
      if (delMatch) {
        const key = delMatch[1].trim();
        const targets = mine.filter((it) => String(it.id).startsWith(key) || String(it.text || "").includes(key));
        if (!targets.length) {
          await api.reply(msg, `没找到匹配「${key}」的记忆`);
          return true;
        }
        const stmt = db.prepare("DELETE FROM items WHERE id = ?");
        for (const t of targets.slice(0, 10)) stmt.run(t.id);
        await api.reply(msg, `删掉了 ${Math.min(targets.length, 10)} 条记忆 满意了吧`);
        return true;
      }

      // 3. 清空
      if (/^(清空|clear)/i.test(arg)) {
        if (isOwner && !/确认/.test(arg)) {
          await api.reply(msg, `主人清空全部 ${mine.length} 条记忆请发 /记忆 清空 确认`);
          return true;
        }
        const stmt = db.prepare("DELETE FROM items WHERE id = ?");
        for (const t of mine) stmt.run(t.id);
        await api.reply(msg, `行吧 关于你的 ${mine.length} 条记忆全清掉了`);
        return true;
      }

      await api.reply(msg, "用法：/记忆 查看 | /记忆 删除 <编号或关键词> | /记忆 清空");
      return true;
    } catch (err) {
      await api.reply(msg, "记忆库读取失败：" + err.message);
      return true;
    } finally {
      try { db?.close(); } catch {}
    }
  });
}
