// 贴合高坂桐乃「重度妹系 Galgame + 轻小说 + 动画宅」人设：
// 聚合 VNDB API v2（全球最全 Galgame 库）+ AniList GraphQL（动画/轻小说评分、制作公司、集数），提供 `gal <名>` 与 `评分 <名>` 快捷检索！

const UA = 'KirinoBot/1.9 (https://github.com/aurabot)';

export async function searchAniListQuick(keyword, type = null) {
  const kw = String(keyword || '').trim();
  if (!kw) return [];
  const query = `
    query ($search: String, $type: MediaType) {
      Page(page: 1, perPage: 3) {
        media(search: $search, type: $type, sort: POPULARITY_DESC) {
          id type format episodes volumes averageScore status
          startDate { year month }
          title { native romaji english }
          studios(isMain: true) { nodes { name } }
          siteUrl
        }
      }
    }
  `;
  const r = await fetch('https://graphql.anilist.co', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'User-Agent': UA },
    body: JSON.stringify({ query, variables: { search: kw, ...(type ? { type } : {}) } }),
    signal: AbortSignal.timeout(8000),
  });
  if (!r.ok) return [];
  const j = await r.json();
  const list = j?.data?.Page?.media || [];
  return list.map((m) => ({
    id: m.id,
    name: m.title?.native || m.title?.romaji || m.title?.english || kw,
    romaji: m.title?.romaji || '',
    type: m.format || m.type || 'ACG',
    score: m.averageScore ? (m.averageScore / 10).toFixed(1) : '--',
    date: m.startDate?.year ? `${m.startDate.year}${m.startDate.month ? '-' + String(m.startDate.month).padStart(2, '0') : ''}` : '未知',
    studio: (m.studios?.nodes || []).map((s) => s.name).join('/') || '',
    episodes: m.episodes || m.volumes || 0,
    url: m.siteUrl || `https://anilist.co/anime/${m.id}`,
  }));
}

export async function searchVndbQuick(keyword) {
  const kw = String(keyword || '').trim();
  if (!kw) return [];
  const r = await fetch('https://api.vndb.org/kana/vn', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'User-Agent': UA },
    body: JSON.stringify({
      filters: ['search', '=', kw],
      fields: 'id,title,alttitle,rating,released,developers.name,length_minutes,description',
      sort: 'rating',
      reverse: true,
      results: 3,
    }),
    signal: AbortSignal.timeout(8000),
  });
  if (!r.ok) return [];
  const data = await r.json();
  return Array.isArray(data?.results) ? data.results : [];
}

export function registerGalBgm(api) {
  // Fast chat commands: `gal <名>` / `查gal <名>` / `评分 <名>` / `查番 <名>`
  api.on('message', async (msg) => {
    const raw = String(msg.text || msg.wakeText || '').trim().replace(/^@\S+\s*/, '').trim();
    const galM = raw.match(/^[/／]?(?:gal|查gal|vndb)\s+(.+)$/i);
    if (galM) {
      const kw = galM[1].trim();
      const vns = await searchVndbQuick(kw).catch(() => []);
      if (!vns?.length) {
        await api.reply(msg, `切 VNDB 没搜到「${kw}」 试试原名或者英文罗马音`);
        return true;
      }
      const lines = [`🎮 Galgame 档案（VNDB）：${kw}`];
      for (const v of vns.slice(0, 2)) {
        const devs = (v.developers || []).map((d) => d.name).join('/') || '未知会社';
        const score = v.rating ? (v.rating / 10).toFixed(2) : '--';
        const hrs = v.length_minutes ? `约 ${Math.round(v.length_minutes / 60)}h` : '';
        lines.push(`• ${v.alttitle || v.title}（${v.title}）`);
        lines.push(`  会社：${devs} ｜ 发售：${v.released || '未知'} ｜ 评分：★${score}/10 ${hrs}`);
        lines.push(`  https://vndb.org/${v.id}`);
      }
      await api.reply(msg, lines.join('\n'));
      return true;
    }

    const rateM = raw.match(/^[/／]?(?:评分|查番|轻小说|anilist)\s+(.+)$/i);
    if (rateM) {
      const kw = rateM[1].trim();
      const items = await searchAniListQuick(kw).catch(() => []);
      if (!items?.length) {
        await api.reply(msg, `AniList 没查到「${kw}」`);
        return true;
      }
      const lines = items.slice(0, 3).map((b, i) =>
        `${i + 1}. [${b.type}] ${b.name}（${b.date}）★${b.score}${b.studio ? ` ｜ ${b.studio}` : ''}\n   ${b.url}`
      );
      await api.reply(msg, `📚 ACG 评分检索：${kw}\n` + lines.join('\n'));
      return true;
    }
    return false;
  });
  // LLM 查询工具已统一收归 acg-master (search_anime / search_galgame)，此处保留群内手打 gal/评分 快捷指令。

  api.route('/bgm/smoke', async () => {
    const [a, v] = await Promise.all([
      searchAniListQuick('Oreimo', 'ANIME').catch(() => []),
      searchVndbQuick('Clannad').catch(() => []),
    ]);
    return {
      ok: Boolean(a?.length && v?.length),
      anilistTop: a?.[0] ? { name: a[0].name, score: a[0].score, studio: a[0].studio } : null,
      vndbTop: v?.[0] ? { title: v[0].title, rating: v[0].rating } : null,
    };
  });
}
