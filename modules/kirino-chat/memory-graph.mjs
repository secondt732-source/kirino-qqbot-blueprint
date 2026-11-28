// 仿 Mem0 (ADD/UPDATE/DELETE) + Graphiti (双时序 invalidAt 有效窗口) 记忆冲突覆写与去重器
// 按 about 用户隔离整理 memory.sqlite，避免旧事实与新事实打架。

import { askLiteJson } from './sf-lite.mjs';

const MEM_DB_PATH = '/home/ubuntu/.dsh/plugins-data/aurabot/memory.sqlite';
const DEDUPE_INTERVAL_MS = 24 * 3600_000;

async function openDb() {
  const { DatabaseSync } = await import('node:sqlite');
  return new DatabaseSync(MEM_DB_PATH);
}

export function registerMemoryGraph(api) {
  let running = false;

  async function dedupeMemory() {
    if (running) return { ok: false, message: 'already running' };
    running = true;
    let db;
    try {
      db = await openDb();
      const rows = db.prepare('SELECT id, json FROM items').all();
      const parsed = rows.map((r) => {
        try { return { id: r.id, obj: JSON.parse(r.json) }; }
        catch { return null; }
      }).filter((x) => x && !x.obj.invalidAt);

      // Group active items by `about` (strict user isolation!)
      const buckets = new Map();
      for (const it of parsed) {
        const key = String(it.obj.about || '_self');
        if (!buckets.has(key)) buckets.set(key, []);
        buckets.get(key).push(it);
      }

      let supersededCount = 0;
      let checkedBuckets = 0;
      const updateStmt = db.prepare('UPDATE items SET json = ? WHERE id = ?');

      for (const [about, list] of buckets.entries()) {
        if (list.length < 3) continue;
        checkedBuckets++;
        list.sort((a, b) => Number(a.obj.at || a.obj.saidAt || 0) - Number(b.obj.at || b.obj.saidAt || 0));
        const recent = list.slice(-25);
        const prompt = recent.map((x) => {
          const dt = new Date(Number(x.obj.at || x.obj.saidAt || Date.now())).toISOString().slice(0, 10);
          return `${x.id} [${dt}] ${String(x.obj.text || '').slice(0, 120)}`;
        }).join('\n');

        const res = await askLiteJson({
          system: '你是 Mem0 记忆冲突整理器。检查按时间顺序排列的记忆条目，只找出「完全重复的旧条目」或「已被后面新条目推翻/过时的旧事实」。绝不删掉不冲突的不同经历。输出 JSON：{"supersede":[{"oldId":"旧id","byId":"新id","reason":"简短原因"}]}，没有冲突输出 {"supersede":[]}。',
          prompt,
          maxTokens: 400,
          temperature: 0.1,
          timeoutMs: 12000,
        });

        const ops = Array.isArray(res?.supersede) ? res.supersede : [];
        const byId = new Map(recent.map((x) => [x.id, x]));
        for (const op of ops) {
          const oldItem = byId.get(String(op.oldId || ''));
          const newItem = byId.get(String(op.byId || ''));
          if (!oldItem || !newItem || oldItem.id === newItem.id) continue;
          // Only supersede older by newer
          const tOld = Number(oldItem.obj.at || oldItem.obj.saidAt || 0);
          const tNew = Number(newItem.obj.at || newItem.obj.saidAt || 0);
          if (tOld > tNew) continue;
          oldItem.obj.invalidAt = Date.now();
          oldItem.obj.supersededBy = newItem.id;
          oldItem.obj.supersededReason = String(op.reason || 'mem0-dedupe').slice(0, 60);
          updateStmt.run(JSON.stringify(oldItem.obj), oldItem.id);
          supersededCount++;
        }
      }

      api.log.info(`[memory-graph] Mem0/Graphiti 整理完成: checked=${checkedBuckets}, superseded=${supersededCount}`);
      return { ok: true, totalActive: parsed.length, checkedBuckets, supersededCount };
    } catch (err) {
      return { ok: false, error: err.message };
    } finally {
      try { db?.close(); } catch {}
      running = false;
    }
  }

  async function health() {
    let db;
    try {
      db = await openDb();
      const rows = db.prepare('SELECT json FROM items').all();
      let active = 0, superseded = 0;
      for (const r of rows) {
        try {
          const o = JSON.parse(r.json);
          if (o.invalidAt) superseded++; else active++;
        } catch {}
      }
      return { ok: true, total: rows.length, active, superseded };
    } catch (err) {
      return { ok: false, error: err.message };
    } finally {
      try { db?.close(); } catch {}
    }
  }

  api.every(DEDUPE_INTERVAL_MS, () => { dedupeMemory().catch(() => {}); }, 'Mem0记忆冲突整理');
  api.route('/memory/health', () => health());
  api.route('/memory/dedupe', () => dedupeMemory());

  return { dedupeMemory, health };
}
