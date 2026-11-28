// 桐乃追番与放送日历模块 v1.1.0 (AniList airingSchedules + 分会话追番清单)

import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import { dirname } from 'node:path';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126.0.0.0 Safari/537.36';

function readJson(file, fallback) {
  try {
    if (existsSync(file)) return JSON.parse(readFileSync(file, 'utf8')) ?? fallback;
  } catch {}
  return fallback;
}

function writeJsonAtomic(file, obj) {
  try {
    mkdirSync(dirname(file), { recursive: true });
    const tmp = file + '.tmp';
    writeFileSync(tmp, JSON.stringify(obj, null, 2), 'utf8');
    renameSync(tmp, file);
  } catch {}
}

function fmtBjTime(unixSec) {
  const d = new Date((unixSec + 8 * 3600) * 1000);
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(d.getUTCDate()).padStart(2, '0');
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mi = String(d.getUTCMinutes()).padStart(2, '0');
  const diffMin = Math.max(0, Math.round((unixSec * 1000 - Date.now()) / 60_000));
  const dh = Math.floor(diffMin / 60);
  const dm = diffMin % 60;
  const cd = dh >= 24 ? `${Math.floor(dh / 24)}天${dh % 24}小时后` : (dh > 0 ? `${dh}小时${dm}分后` : `${dm}分钟后`);
  return `${mm}-${dd} ${hh}:${mi}（${cd}）`;
}

async function queryAniList(query, variables = {}, timeoutMs = 8000) {
  const res = await fetch('https://graphql.anilist.co', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'User-Agent': UA },
    body: JSON.stringify({ query, variables }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`AniList HTTP ${res.status}`);
  return (await res.json())?.data || {};
}

export default {
  id: 'kirino-play',
  name: '桐乃追番与放送日历',
  version: '1.1.0',
  api: 1,
  defaults: { enabled: true },

  setup(api) {
    const watchlistFile = api.dataDir('watchlists.json');

    async function getAiringSchedule(days = 1, keyword = '') {
      const span = Math.max(1, Math.min(7, Number(days) || 1));
      const now = Math.floor(Date.now() / 1000);
      const kw = String(keyword || '').trim();

      if (kw) {
        const q = 'query($s:String){Media(search:$s,type:ANIME){id title{native romaji} status episodes nextAiringEpisode{episode airingAt} averageScore}}';
        const m = (await queryAniList(q, { s: kw }))?.Media;
        if (!m) return `没查到「${kw}」的放送信息 别逼我瞎编`;
        const name = m.title?.native || m.title?.romaji;
        const nxt = m.nextAiringEpisode;
        const link = `https://anilist.co/anime/${m.id}`;
        if (nxt) {
          return `《${name}》下一集是第 ${nxt.episode} 集 放送时间 ${fmtBjTime(nxt.airingAt)}\n${link}`;
        }
        return `《${name}》当前状态 ${m.status || '未知'}（共 ${m.episodes || '?'} 集 评分 ${m.averageScore || '?'}） 暂无待播集数\n${link}`;
      }

      const q = 'query($s:Int,$e:Int){Page(page:1,perPage:20){airingSchedules(airingAt_greater:$s,airingAt_lesser:$e,sort:TIME){episode airingAt media{id title{native romaji} format averageScore isAdult}}}}';
      const data = await queryAniList(q, { s: now, e: now + span * 86400 });
      const list = (data?.Page?.airingSchedules || [])
        .filter((x) => !x.media?.isAdult && ['TV', 'ONA', 'TV_SHORT'].includes(x.media?.format || 'TV'))
        .slice(0, 8);
      if (!list.length) return `未来 ${span} 天内暂无待播新番记录`;
      const lines = list.map((x, i) => {
        const name = x.media?.title?.native || x.media?.title?.romaji || '未知';
        return `${i + 1}. 《${name}》 第${x.episode}集 | ${fmtBjTime(x.airingAt)}`;
      });
      return `【未来 ${span} 天新番放送日历（北京时间）】\n` + lines.join('\n') + '\n来源：AniList';
    }

    async function manageWatchlist(chatId, action, animeTitle = '') {
      const all = readJson(watchlistFile, {});
      const list = Array.isArray(all[chatId]) ? all[chatId] : [];
      const act = String(action || 'list').toLowerCase();
      const title = String(animeTitle || '').trim();

      if (act === 'add') {
        if (!title) return '要加哪部番 名字说清楚啊';
        const q = 'query($s:String){Media(search:$s,type:ANIME){id title{native romaji} status nextAiringEpisode{episode airingAt} isAdult}}';
        const m = (await queryAniList(q, { s: title }))?.Media;
        if (!m || m.isAdult) return `没找到合适的番剧「${title}」`;
        const entry = { id: m.id, title: m.title?.native || m.title?.romaji || title, addedAt: Date.now() };
        const next = [entry, ...list.filter((x) => x.id !== entry.id)].slice(0, 20);
        all[chatId] = next;
        writeJsonAtomic(watchlistFile, all);
        const cd = m.nextAiringEpisode ? ` 下一集第${m.nextAiringEpisode.episode}集 ${fmtBjTime(m.nextAiringEpisode.airingAt)}` : '';
        return `记下了 《${entry.title}》 已加入本会话追番清单${cd}`;
      }

      if (act === 'remove' || act === 'del') {
        if (!title) return '要删哪部番？';
        const next = list.filter((x) => !x.title.toLowerCase().includes(title.toLowerCase()));
        if (next.length === list.length) return `追番清单里本来就没有「${title}」`;
        all[chatId] = next;
        writeJsonAtomic(watchlistFile, all);
        return `行吧 从追番清单里去掉了「${title}」`;
      }

      if (!list.length) return '追番清单现在是空的 跟我说「追番 加 番名」就能记下来';
      const ids = list.slice(0, 10).map((x) => x.id);
      const q = 'query($ids:[Int]){Page(page:1,perPage:10){media(id_in:$ids,type:ANIME){id title{native romaji} status nextAiringEpisode{episode airingAt}}}}';
      const rows = (await queryAniList(q, { ids }))?.Page?.media || [];
      const byId = new Map(rows.map((r) => [r.id, r]));
      const lines = list.slice(0, 10).map((it, i) => {
        const m = byId.get(it.id);
        const nxt = m?.nextAiringEpisode;
        const st = nxt ? `第${nxt.episode}集 ${fmtBjTime(nxt.airingAt)}` : (m?.status || '完结/待定');
        return `${i + 1}. 《${it.title}》 | ${st}`;
      });
      return `【追番清单（共 ${list.length} 部）】\n` + lines.join('\n');
    }

    api.on('message', async (msg) => {
      const text = String(msg?.text || msg?.wakeText || '').trim();
      const chatId = String(msg?.chatId || '');
      if (!text || !chatId) return false;
      if (/^[/／]?(新番表|今晚新番|放送日历)$/i.test(text)) {
        await api.reply(msg, await getAiringSchedule(1, ''));
        return true;
      }
      const wlAdd = text.match(/^[/／]?追番\s+(?:加|添加|add)\s+(.+)$/i);
      if (wlAdd) {
        await api.reply(msg, await manageWatchlist(chatId, 'add', wlAdd[1]));
        return true;
      }
      const wlDel = text.match(/^[/／]?追番\s+(?:删|删除|取消|del|rm)\s+(.+)$/i);
      if (wlDel) {
        await api.reply(msg, await manageWatchlist(chatId, 'remove', wlDel[1]));
        return true;
      }
      if (/^[/／]?(追番|追番清单|我的追番)$/i.test(text)) {
        await api.reply(msg, await manageWatchlist(chatId, 'list', ''));
        return true;
      }
      return false;
    });

    api.tool(({ chat }) => {
      if (chat?.kind === 'system') return [];
      const chatId = String(chat?.chatId || 'private:unknown');
      return [
        api.defineTool({
          name: 'get_airing_schedule',
          description: '查询 AniList 今晚或未来 1-7 天新番放送日历，或查询某部指定番剧的下一集更新倒计时（北京时间）。',
          properties: {
            days: { type: 'number', description: '查询未来天数（1-7，默认1）' },
            keyword: { type: 'string', description: '可选：指定番剧名查询其下一集更新时间' },
          },
          execute: async ({ days = 1, keyword = '' }) => ({ ok: true, result: await getAiringSchedule(days, keyword) }),
        }),
        api.defineTool({
          name: 'manage_watchlist',
          description: '管理本群/本会话的追番清单（添加、删除、查看待播倒计时）。',
          properties: {
            action: { type: 'string', description: 'list | add | remove' },
            anime_title: { type: 'string', description: '添加或删除时的番剧名称' },
          },
          required: ['action'],
          execute: async ({ action, anime_title = '' }) => ({ ok: true, result: await manageWatchlist(chatId, action, anime_title) }),
        }),
      ];
    });

    api.rule(() => [
      '【追番日历】群友问今晚/本周新番更新或追番倒计时调 get_airing_schedule / manage_watchlist，用桐乃口吻简短转述。',
    ]);

    api.route('/smoke', async () => {
      const cal = await getAiringSchedule(2, '').catch((e) => 'ERR:' + e.message);
      return { ok: true, cal_ok: typeof cal === 'string' && cal.includes('新番放送日历'), cal_preview: String(cal).slice(0, 120) };
    });

    api.log.info('[kirino-play] loaded v1.1.0: airing_calendar, watchlist');
  },
};
