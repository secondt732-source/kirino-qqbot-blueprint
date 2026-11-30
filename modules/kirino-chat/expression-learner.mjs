// 仿 MaiBot Expression Learning：按群严格隔离，定时从群聊记录里提炼本群独有黑话/圈内梗/近期热词，越聊越懂群友。
import { aurabotPath } from "./runtime.mjs";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { askLiteJson } from './sf-lite.mjs';
import { groupScope } from './memory-scope.mjs';

const LEARN_INTERVAL_MS = 12 * 3600_000;
const BANNED_RE = /色情|黄片|女优|av|政治|习近平|台独|自杀/i;

function loadStore(file) {
  try {
    if (existsSync(file)) return JSON.parse(readFileSync(file, 'utf8')) || { groups: {} };
  } catch {}
  return { groups: {} };
}

function saveStore(file, obj) {
  try {
    mkdirSync(dirname(file), { recursive: true });
    const tmp = file + '.tmp';
    writeFileSync(tmp, JSON.stringify(obj, null, 2), { mode: 0o600 });
    renameSync(tmp, file);
  } catch {}
}

function readRecentGroupLines(chatlogDir, groupId, maxLines = 120) {
  if (!existsSync(chatlogDir)) return [];
  const files = readdirSync(chatlogDir)
    .filter((f) => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(f))
    .sort()
    .slice(-3); // last 3 days
  const target = `group:${groupId}`;
  const out = [];
  for (const f of files) {
    try {
      const lines = readFileSync(join(chatlogDir, f), 'utf8').split('\n');
      for (const l of lines) {
        if (!l.includes(target)) continue;
        const row = JSON.parse(l);
        if (row.chatId !== target || row.who === 'bot' || row.forgottenAt) continue;
        const txt = String(row.text || '').trim();
        if (!txt || /^\[.*\]$/.test(txt) || txt.length < 2) continue;
        out.push(`${row.who}: ${txt.slice(0, 80)}`);
      }
    } catch {}
  }
  return out.slice(-maxLines);
}

export function registerExpressionLearner(api) {
  const file = api.dataDir('group-slang.json');
  let store = loadStore(file);
  let learning = false;
  store.groups ||= {};
  for (const [key, value] of Object.entries(store.groups)) {
    if (!/^\d+$/.test(key)) continue;
    store.groups['group:' + key] ??= value;
    delete store.groups[key];
  }

  async function learnAllGroups() {
    if (learning) return { ok: false, message: 'learning already in progress' };
    learning = true;
    const summary = {};
    try {
      const groups = api.config().allow?.groups || [];
      for (const gid of groups) {
        const lines = readRecentGroupLines(aurabotPath(api, "chatlog"), gid, 100);
        if (lines.length < 10) {
          summary[gid] = { skipped: true, lines: lines.length };
          continue;
        }
        const res = await askLiteJson({
          system: '你是群聊语境分析器。从以下 QQ 群聊天记录里，提取最多 6 条「本群特有的圈内梗、高频黑话、常用简称或近期讨论热词」。严格忽略隐私、色情、政治与普通日常词。只输出 JSON 数组：[{"term":"词","meaning":"一句话含义","vibe":"群里怎么用"}]。没有就输出 []。',
          prompt: lines.join('\n'),
          maxTokens: 500,
          temperature: 0.2,
          timeoutMs: 12000,
        }, api);
        if (Array.isArray(res)) {
          const clean = res
            .filter((x) => x && typeof x.term === 'string' && x.term.trim().length >= 2 && x.term.trim().length <= 16)
            .filter((x) => !BANNED_RE.test(`${x.term} ${x.meaning || ''}`))
            .slice(0, 8)
            .map((x) => ({
              term: x.term.trim(),
              meaning: String(x.meaning || '').trim().slice(0, 60),
              vibe: String(x.vibe || '').trim().slice(0, 40),
              at: Date.now(),
            }));
          if (clean.length) {
            const prev = store.groups['group:' + gid]?.items || [];
            const merged = [...clean, ...prev.filter((p) => !clean.some((c) => c.term === p.term))].slice(0, 12);
            store.groups['group:' + gid] = { updatedAt: Date.now(), items: merged };
            summary[gid] = { learned: clean.length, total: merged.length };
          } else {
            summary[gid] = { learned: 0, total: (store.groups['group:' + gid]?.items || []).length };
          }
        }
      }
      saveStore(file, store);
      api.log.info('[expression-learner] 群黑话自学习完成: ' + JSON.stringify(summary));
      return { ok: true, summary };
    } finally {
      learning = false;
    }
  }

  function query(group, text) {
    if (!groupScope(group)) return [];
    const lower = text.toLowerCase();
    return (store.groups[group]?.items || []).filter((item) => item.term && lower.includes(item.term.toLowerCase()))
      .slice(0, 3).map((item) => item.term + "＝" + item.meaning);
  }

  api.later(25_000, () => { learnAllGroups().catch(() => {}); });
  api.every(LEARN_INTERVAL_MS, () => { learnAllGroups().catch(() => {}); }, '群聊表达自学习');

  api.route('/expr/status', () => ({ ok: true, groups: store.groups }));
  api.route('/expr/learn', async () => learnAllGroups());

  return { learnAllGroups, query };
}
