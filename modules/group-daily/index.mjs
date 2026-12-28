// 仿 SXP-Simon/astrbot_plugin_qq_group_daily_analysis v2.0（Typst 杂志级矢量排版 + 4 大并行 AI 分析器）
// 1. 6 维核心统计指标 + 24 小时活跃度分布柱状图
// 2. 并行 4 大深度分析器（Qwen/Qwen3-30B-A3B-Instruct-2507）：
//    ① 群聊质量多维占比评估（彩色堆叠条 + 维度点评）
//    ② 核心热门话题深度剖析（标题 + 参与者 + 脉络）
//    ③ 群友专属趣味称号 + MBTI 性格评定（真实 QQ 头像 + 行为画像）
//    ④ 今日群聊圣经 / 金句大赏（原话 + 发言人 + 入选理由）
// 3. 高频词云 + 高坂桐乃毒舌终评，严格按群隔离！

import { execFile, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, statSync, unlinkSync, writeFileSync, renameSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const ANALYZER_MODEL = 'Qwen/Qwen3-30B-A3B-Instruct-2507';
const { version } = JSON.parse(readFileSync(new URL('./module.json', import.meta.url), 'utf8'));

function probeRenderer(api) {
  const configured = api.settings?.()?.pythonBin || process.env.AURABOT_PYTHON;
  const candidates = configured ? [configured] : [join(homedir(), 'Aurabot', 'pyenv', 'bin', 'python'), 'python3', 'python'];
  const errors = [];
  for (const bin of candidates) {
    const result = spawnSync(bin, ['-c', 'import PIL, typst, jieba, wordcloud'], { encoding: 'utf8', timeout: 3000 });
    if (result.status === 0) return { ok: true, bin };
    const detail = result.error?.code || result.stderr?.trim().split('\n').at(-1) || '退出码 ' + result.status;
    errors.push(bin + ' (' + detail + ')');
  }
  const error = '🔴 日报 Python 不可用，需 PIL、typst、jieba、wordcloud。已尝试 ' + errors.join('；');
  (api.log?.error || api.log?.warn)?.(error);
  return { ok: false, bin: null, error };
}

export function chronicleActors(rows, topics, quotes) {
  const names = new Map();
  const actorNames = {};
  for (const row of rows) {
    const uid = String(row.uid || row.userId || "");
    const name = String(row.who || "").trim();
    if (!/^\d+$/.test(uid) || !name || name === "bot" || name === "user") continue;
    for (const label of new Set([name, name.slice(0, 12), name.slice(0, 16), name.slice(0, 18)])) {
      if (!names.has(label)) names.set(label, new Set());
      names.get(label).add(uid);
    }
    actorNames[uid] = name.slice(0, 18);
  }
  const refs = [...topics.flatMap((topic) => topic.contributors || []), ...quotes.map((quote) => quote.sender)];
  const actors = [...new Set(refs.flatMap((name) => names.get(name)?.size === 1 ? [...names.get(name)] : []))].slice(0, 6);
  return { actors, actorNames: Object.fromEntries(actors.map((uid) => [uid, actorNames[uid]])) };
}

export function applyVibeDraft(state, groupId, date, summary, now = Date.now()) {
  const gid = String(groupId);
  if (!/^\d+$/.test(gid) || !/^\d{4}-\d{2}-\d{2}$/.test(date) || typeof summary !== "string") return { changed: false };
  const draft = [...summary.replace(/\s+/g, " ").trim()].slice(0, 110).join("");
  if (!draft) return { changed: false };
  const key = "group:" + gid;
  const current = state.chats?.[key] || {};
  if (current.vibeDraftDate > date || (current.vibeDraftDate === date && current.vibeDraft === draft)) return { changed: false };
  state.chats ||= {};
  state.chats[key] = { ...current, vibeDraft: draft, vibeDraftDate: date, vibeDraftUpdatedAt: now };
  return { changed: true };
}

function saveGroupChronicle(chronicleFile, groupId, dateStr, quality, topics, quotes, titles, rows, { onlyIfMissing = false } = {}) {
  try {
    mkdirSync(dirname(chronicleFile), { recursive: true });
    let store = {};
    if (existsSync(chronicleFile)) {
      try { store = JSON.parse(readFileSync(chronicleFile, "utf8")) || {}; } catch { store = {}; }
    }
    const gid = String(groupId);
    const key = "group:" + gid;
    const prior = store[key] || store[gid] || [];
    if (onlyIfMissing && prior.some((x) => x?.date === dateStr)) return false;
    const list = prior.filter((x) => x && x.date !== dateStr);
    const entry = {
      date: dateStr,
      headline: String(quality?.title || "").slice(0, 18),
      topTopics: (topics || []).slice(0, 2).map((t) => String(t.title || "").slice(0, 20)).filter(Boolean),
      topQuote: quotes?.[0] ? `${String(quotes[0].sender || "").slice(0, 10)}: ${String(quotes[0].content || "").slice(0, 32)}` : "",
      mvps: (titles || []).slice(0, 2).map((u) => `${String(u.name || "").slice(0, 10)}(${String(u.title || "").slice(0, 10)})`),
      ...chronicleActors(rows, topics || [], quotes || []),
      savedAt: Date.now(),
    };
    list.push(entry);
    list.sort((a, b) => String(a.date).localeCompare(String(b.date)));
    store[key] = list.slice(-7);
    delete store[gid];
    const temporary = chronicleFile + ".tmp";
    writeFileSync(temporary, JSON.stringify(store, null, 2), { mode: 0o600 });
    renameSync(temporary, chronicleFile);
    return true;
  } catch { return false; }
}


// Cheap, non-identifying group topic snapshot. No transcript/quotes/models or public messages.
const TOPIC_BUCKETS = [
  ["动画与漫画", /动漫|动画|番剧|新番|漫画|声优|作画|轻小说/iu],
  ["游戏", /游戏|抽卡|二游|手游|steam|galgame|攻略|副本|配队/iu],
  ["数码与开发", /代码|编程|github|服务器|电脑|软件|手机|接口|模型/iu],
  ["生活与闲聊", /吃饭|上班|下班|睡觉|天气|周末|工作|学习|考试/iu],
  ["兴趣与创作", /画画|插画|绘画|摄影|穿搭|音乐|手工|创作/iu],
];
export function compactGroupTopics(rows) {
  const scores = new Map(TOPIC_BUCKETS.map(([topic]) => [topic, 0]));
  for (const row of Array.isArray(rows) ? rows.slice(-300) : []) {
    if (row?.who === "bot") continue;
    const text = String(row?.text || "").trim().slice(0, 300);
    if (!text || /^[/／\[]/.test(text)) continue;
    for (const [topic, re] of TOPIC_BUCKETS) if (re.test(text)) scores.set(topic, scores.get(topic) + 1);
  }
  return [...scores].filter(([, count]) => count >= 2).sort((a, b) => b[1] - a[1]).slice(0, 2)
    .map(([title]) => ({ title }));
}
export function dailyAutoMode(cfg) {
  const v = cfg.ext?.["group-daily"]?.autoMode;
  return ["light", "off", "full"].includes(v) ? v : "full";
}

async function askAnalyzerJson(configFile, { system = '', prompt = '', maxTokens = 900, temperature = 0.35, timeoutMs = 25_000 } = {}) {
  let apiKey = '';
  try {
    if (existsSync(configFile)) apiKey = String(JSON.parse(readFileSync(configFile, 'utf8')).apiKey || '').trim();
  } catch {}
  if (!apiKey) return null;
  try {
    const r = await fetch('https://api.siliconflow.cn/v1/chat/completions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: ANALYZER_MODEL,
        messages: [{ role: 'system', content: system }, { role: 'user', content: prompt }],
        max_tokens: maxTokens,
        temperature,
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!r.ok) return null;
    const raw = String((await r.json())?.choices?.[0]?.message?.content || '').trim();
    const cleaned = raw.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
    try { return JSON.parse(cleaned); } catch {
      const m = cleaned.match(/[\[{][\s\S]*[\]}]/);
      return m ? JSON.parse(m[0]) : null;
    }
  } catch { return null; }
}

function bjDateStr(offsetDays = 0) {
  const d = new Date(Date.now() + 8 * 3600_000 + offsetDays * 86400_000);
  return d.toISOString().slice(0, 10);
}

async function fetchAvatarSafe(avatarCache, qq) {
  const clean = String(qq || '').replace(/\D/g, '');
  if (!clean) return '';
  const f = join(avatarCache, `${clean}.jpg`);
  if (existsSync(f)) {
    try {
      if (Date.now() - statSync(f).mtimeMs < 20 * 60_000 && statSync(f).size > 500) return f;
    } catch {}
  }
  try {
    const r = await fetch(`https://q1.qlogo.cn/g?b=qq&nk=${clean}&s=640`, { signal: AbortSignal.timeout(5000) });
    if (!r.ok) return '';
    writeFileSync(f, Buffer.from(await r.arrayBuffer()));
    return f;
  } catch {
    return '';
  }
}

async function fetchAvatarsConcurrent(avatarCache, qqs) {
  const unique = [...new Set(qqs.filter(Boolean))];
  const results = await Promise.allSettled(unique.map((qq) => fetchAvatarSafe(avatarCache, qq)));
  const map = new Map();
  unique.forEach((qq, idx) => {
    map.set(qq, results[idx].status === 'fulfilled' ? results[idx].value : '');
  });
  return qqs.map((qq) => map.get(qq) || '');
}

function readGroupDayChatlog(chatlogDir, groupId, dateStr) {
  const file = join(chatlogDir, `${dateStr}.jsonl`);
  if (!existsSync(file)) return [];
  const target = `group:${groupId}`;
  const rows = [];
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    if (!line.includes(target)) continue;
    try {
      const r = JSON.parse(line);
      if (r.chatId !== target || r.who === 'bot' || r.forgottenAt) continue;
      rows.push(r);
    } catch {}
  }
  return rows;
}

async function buildDailyPosterV2(api, runtime, groupId, dateStr, mode = 'full') {
  const { chatlogDir, configFile, avatarCache, outputDir, chronicleFile } = runtime;
  const python = runtime.python?.ok ? runtime.python : (runtime.python = probeRenderer(api));
  const rows = readGroupDayChatlog(chatlogDir, groupId, dateStr);
  if (!python.ok) return { ok: false, error: '日报渲染环境不可用，请管理员查看运行体检', totalMsgs: rows.length };
  mkdirSync(avatarCache, { recursive: true });
  mkdirSync(outputDir, { recursive: true });
  if (rows.length < 5) {
    return { ok: false, error: `本群 ${dateStr} 有效聊天记录太少（仅 ${rows.length} 条），攒点水群记录再来总结吧` };
  }

  // Resolve real group name & member map
  let groupName = `QQ群 ${groupId}`;
  try {
    const gi = await api.onebot('get_group_info', { group_id: Number(groupId) }, { timeoutMs: 4000 });
    const gname = gi?.group_name || gi?.data?.group_name;
    if (gname) groupName = String(gname).trim();
  } catch {}

  const userMap = new Map();
  const hourly = new Array(24).fill(0);
  const texts = [];
  const chatLines = [];
  let totalChars = 0;
  let mediaCount = 0;
  let nightCount = 0;

  for (const r of rows) {
    const uid = String(r.uid || r.userId || '');
    const key = uid || String(r.who || '神秘群友');
    const name = String(r.who && r.who !== 'user' ? r.who : key).slice(0, 18);
    const u = userMap.get(key) || { key, qq: uid, name, count: 0, chars: 0, media: 0, night: 0, samples: [] };
    u.count++;
    if (name) u.name = name;

    const ts = Number(r.t || r.at || r.ts || 0);
    let hr = 12;
    if (ts > 1e12) {
      hr = new Date(ts + 8 * 3600_000).getUTCHours();
      hourly[hr]++;
      if (hr >= 23 || hr < 5) { nightCount++; u.night++; }
    }

    const txt = String(r.text || '').trim();
    const isMedia = /^\[(?:图片|动画表情|表情|表情包|语音|视频|合并转发)\]$/.test(txt);
    const isDailyCmd = /^[/／]?(?:今日总结|群聊总结|群总结|总结群聊|群日报|今日日报|水群日报|每日总结|群分析|昨日总结|昨日日报|昨天总结|今日词云|群词云|词云)$/.test(txt);
    if (isMedia) {
      mediaCount++;
      u.media++;
    } else if (txt && !isDailyCmd) {
      totalChars += txt.length;
      u.chars += txt.length;
      texts.push(txt);
      const hhmm = ts > 1e12 ? new Date(ts + 8 * 3600_000).toISOString().slice(11, 16) : '';
      chatLines.push(`[${hhmm}] ${u.name}: ${txt.slice(0, 90)}`);
      if (u.samples.length < 6) u.samples.push(txt.slice(0, 45));
    }
    userMap.set(key, u);
  }

  const sortedUsers = [...userMap.values()].sort((a, b) => b.count - a.count);
  const topSpeaker = sortedUsers[0] || { name: '无', count: 0 };
  let peakHour = 0;
  for (let h = 1; h < 24; h++) {
    if (hourly[h] > hourly[peakHour]) peakHour = h;
  }

  const stats = {
    totalMsgs: rows.length,
    activeUsers: userMap.size,
    totalChars,
    mediaCount,
    topSpeakerName: topSpeaker.name.slice(0, 8),
    topSpeakerCount: topSpeaker.count,
    peakHour: String(peakHour).padStart(2, '0'),
    nightPct: Math.round((nightCount / Math.max(1, rows.length)) * 100),
  };

  if (mode === 'wordcloud') {
    const id = randomUUID().slice(0, 10);
    const jf = join(outputDir, `wc_${id}.json`);
    const pf = join(outputDir, `wc_${id}.png`);
    const renderScript = join(api.dir || dirname(fileURLToPath(import.meta.url)), 'render_daily_v2.py');
    try {
      writeFileSync(jf, JSON.stringify({ mode: 'wordcloud', groupName, date: dateStr, stats, texts }), 'utf8');
      await execFileAsync(python.bin, [renderScript, jf, pf], { timeout: 25_000 });
      const buf = readFileSync(pf);
      return { ok: true, buf, bytes: buf.length, totalMsgs: rows.length };
    } finally {
      try { unlinkSync(jf); } catch {}
      try { unlinkSync(pf); } catch {}
    }
  }

  // Parallel 4 SXP-Simon Analyzers via Qwen3-30B-A3B!
  const transcript = chatLines.slice(-180).join('\n');
  const candidateUsers = sortedUsers.slice(0, 6);

  // Resolve missing QQs from group member list if needed
  let memberMap = new Map();
  if (candidateUsers.some((u) => !u.qq)) {
    try {
      const ml = await api.onebot('get_group_member_list', { group_id: Number(groupId) }, { timeoutMs: 5000 });
      const arr = Array.isArray(ml) ? ml : (ml?.data || []);
      for (const m of arr) {
        if (m.card) memberMap.set(String(m.card), String(m.user_id));
        if (m.nickname) memberMap.set(String(m.nickname), String(m.user_id));
      }
    } catch {}
  }

  const userProfilesForLlm = candidateUsers.map((u) => ({
    name: u.name,
    messages: u.count,
    avgChars: Number((u.chars / Math.max(1, u.count - u.media)).toFixed(1)),
    mediaPct: Math.round((u.media / Math.max(1, u.count)) * 100),
    nightPct: Math.round((u.night / Math.max(1, u.count)) * 100),
    samples: u.samples,
  }));

  const [topicsRaw, titlesRaw, quotesRaw, qualityRaw] = await Promise.all([
    // Analyzer 1: TopicAnalyzer
    askAnalyzerJson(configFile, {
      system: '你是专业 QQ 群聊话题分析师。从聊天记录中提炼 3 到 4 个最具讨论度的核心话题（严格基于真实记录，绝不编造）。只输出严格 JSON 数组：[{"title":"简短吸睛话题标题(14字内)","contributors":["主要参与群友1","群友2"],"detail":"50到80字概括这个话题怎么起的、大家聊了什么观点或笑点"}]',
      prompt: transcript,
      maxTokens: 750,
    }),
    // Analyzer 2: UserTitleAnalyzer (with MBTI!)
    askAnalyzerJson(configFile, {
      system: '你是二次元群聊人物志评委。根据以下核心群友的发言统计和发言样本，为其中 4 位（不足 4 位则全评）颁发创意趣味称号、推测 MBTI 性格类型（如 ENTP/INTJ/INFP 等）并写一句风趣精准的评语。只输出严格 JSON 数组：[{"name":"必须与输入name完全一致","title":"4到8字创意称号","mbti":"4字母MBTI","reason":"25到45字幽默评定理由"}]',
      prompt: JSON.stringify(userProfilesForLlm, null, 1),
      maxTokens: 700,
    }),
    // Analyzer 3: GoldenQuoteAnalyzer
    askAnalyzerJson(configFile, {
      system: '你是 QQ 群聊「圣经金句」评审。从聊天记录里挑出 2 到 3 条最抽象、最爆笑、最扎心或最有梗的真实原话（必须是原话，绝不编造，跳过单纯的表情和无意义单字）。只输出严格 JSON 数组：[{"content":"原话(45字内)","sender":"原话发言人昵称","reason":"15到30字点评为什么好笑或值得入典"}]',
      prompt: transcript,
      maxTokens: 500,
    }),
    // Analyzer 4: ChatQualityAnalyzer + Kirino Verdict
    askAnalyzerJson(configFile, {
      system: '你是 QQ 群聊质量评估师兼毒舌傲娇二次元少女「高坂桐乃」。对今天群聊做多维度结构拆解（4个维度，4个百分比之和必须严格等于100），并给出客观总结和一句高坂桐乃口吻的毒舌总评。只输出严格 JSON 对象：{"title":"今天群聊定性标题(10字内，如：二游狂欢与摸鱼日)","subtitle":"一句话氛围副标题(18字内)","dimensions":[{"name":"维度名(4到6字)","percentage":35,"comment":"18到32字犀利简评"}],"summary":"45到70字群聊整体氛围与质量点评","verdict":"高坂桐乃傲娇毒舌口吻写的35到55字今日总评"}',
      prompt: `群名：${groupName}\n统计：总消息${stats.totalMsgs}条，活跃${stats.activeUsers}人，高峰${stats.peakHour}:00，图/表情${stats.mediaCount}条\n\n聊天记录：\n${transcript}`,
      maxTokens: 750,
    }),
  ]);

  // Fetch avatars concurrently for titled users (deduplicated per QQ)
  const userByName = new Map(candidateUsers.map((u) => [u.name, u]));
  const titles = [];
  const matchedTitles = [];
  const rawTitleArr = Array.isArray(titlesRaw) ? titlesRaw : [];
  for (const t of rawTitleArr.slice(0, 4)) {
    const matched = userByName.get(String(t.name || '')) || candidateUsers[matchedTitles.length];
    if (!matched) continue;
    matchedTitles.push({ t, matched, qq: matched.qq || memberMap.get(matched.name) || '' });
  }
  if (matchedTitles.length) {
    const avatars = await fetchAvatarsConcurrent(avatarCache, matchedTitles.map((item) => item.qq));
    matchedTitles.forEach(({ t, matched }, idx) => {
      const avgC = (matched.chars / Math.max(1, matched.count - matched.media)).toFixed(0);
      titles.push({
        name: matched.name,
        title: String(t.title || '活跃水群家'),
        mbti: String(t.mbti || 'ENTP').toUpperCase().slice(0, 4),
        metrics: `${matched.count} 条发言 · 均 ${avgC} 字 · 夜间 ${Math.round((matched.night / Math.max(1, matched.count)) * 100)}%`,
        reason: String(t.reason || '今天在群里存在感拉满。'),
        avatarPath: avatars[idx],
      });
    });
  } else {
    // Fallback if LLM title analyzer returned empty
    const fallbackUsers = candidateUsers.slice(0, 4);
    const avatars = await fetchAvatarsConcurrent(
      avatarCache,
      fallbackUsers.map((u) => u.qq || memberMap.get(u.name) || '')
    );
    fallbackUsers.forEach((u, idx) => {
      titles.push({
        name: u.name,
        title: u === topSpeaker ? '今日水群龙王' : '高频活跃分子',
        mbti: 'ENTP',
        metrics: `${u.count} 条发言 · 图/表情 ${u.media} 次`,
        reason: '稳居今日群聊活跃前排，贡献了大量话题与互动。',
        avatarPath: avatars[idx],
      });
    });
  }

  const topics = (Array.isArray(topicsRaw) ? topicsRaw : [])
    .filter((x) => x && x.title)
    .slice(0, 4)
    .map((x) => ({
      title: String(x.title).slice(0, 22),
      contributors: Array.isArray(x.contributors) ? x.contributors.map((c) => String(c).slice(0, 12)).slice(0, 4) : [],
      detail: String(x.detail || '').slice(0, 130),
    }));

  const quotes = (Array.isArray(quotesRaw) ? quotesRaw : [])
    .filter((x) => x && x.content)
    .slice(0, 3)
    .map((x) => ({
      content: String(x.content).slice(0, 70),
      sender: String(x.sender || '群友').slice(0, 16),
      reason: String(x.reason || '神级发言，建议直接入典。').slice(0, 55),
    }));

  let quality = null;
  if (qualityRaw && typeof qualityRaw === 'object') {
    const dims = (Array.isArray(qualityRaw.dimensions) ? qualityRaw.dimensions : [])
      .filter((d) => d && d.name)
      .slice(0, 6)
      .map((d) => ({
        name: String(d.name).slice(0, 10),
        percentage: Math.max(5, Math.min(95, Number(d.percentage) || 25)),
        comment: String(d.comment || '').slice(0, 55),
      }));
    quality = {
      title: String(qualityRaw.title || '今日群聊质量分析').slice(0, 18),
      subtitle: String(qualityRaw.subtitle || '多维内容结构拆解').slice(0, 28),
      dimensions: dims,
      summary: String(qualityRaw.summary || '今日群内讨论氛围活跃，话题跨度丰富。').slice(0, 110),
    };
  }

  const verdict = String(qualityRaw?.verdict || '切 一群人水了一天群也没见谁请我喝奶茶 明天记得早点睡啊笨蛋！').slice(0, 95);

  // Persist strictly per-group daily highlights to chronicle.json for long-term group lore recall
  saveGroupChronicle(chronicleFile, groupId, dateStr, quality, topics, quotes, titles, rows);
  try {
    api.use?.("memory")?.editScopedState?.((state) => applyVibeDraft(state, groupId, dateStr, qualityRaw?.summary));
  } catch (error) {
    api.log.warn("[group-daily] 本群氛围草稿保存失败：" + (error.code || error.name));
  }

  const payload = {
    mode: 'full',
    groupName,
    date: dateStr,
    stats,
    hourly,
    quality,
    topics,
    titles,
    quotes,
    texts,
    verdict,
  };

  const id = randomUUID().slice(0, 10);
  const jsonFile = join(outputDir, `daily2_${id}.json`);
  const pngFile = join(outputDir, `daily2_${id}.png`);
  const renderScript = join(api.dir || dirname(fileURLToPath(import.meta.url)), 'render_daily_v2.py');
  try {
    writeFileSync(jsonFile, JSON.stringify(payload), 'utf8');
    await execFileAsync(python.bin, [renderScript, jsonFile, pngFile], { timeout: 35_000 });
    const buf = readFileSync(pngFile);
    return {
      ok: true,
      buf,
      bytes: buf.length,
      totalMsgs: rows.length,
      topicsCount: topics.length,
      titlesCount: titles.length,
      quotesCount: quotes.length,
    };
  } finally {
    try { unlinkSync(jsonFile); } catch {}
    try { unlinkSync(pngFile); } catch {}
  }
}

export default {
  id: 'group-daily',
  name: '桐乃版群聊深度日报与词云',
  version,
  api: 1,
  setup(api) {
    const dataRoot = resolve(api.dataDir(), '..', '..');
    const runtime = {
      chatlogDir: join(dataRoot, 'chatlog'),
      configFile: join(dataRoot, 'local', 'siliconflow-tts.json'),
      avatarCache: join(tmpdir(), 'kirino-meme-avatars'),
      outputDir: join(tmpdir(), 'kirino-daily-out'),
      chronicleFile: api.dataDir('chronicle.json'),
      python: dailyAutoMode(api.config()) === "full" ? probeRenderer(api) : null,
    };
    const busy = new Set();

    async function runReportForGroup(chatId, gid, mode = 'full', offset = 0, allowYesterdayFallback = true) {
      let targetDate = bjDateStr(offset);
      let usedFallback = false;
      let res = await buildDailyPosterV2(api, runtime, gid, targetDate, mode);
      if (!res.ok && offset === 0 && allowYesterdayFallback) {
        const yDate = bjDateStr(-1);
        const yRes = await buildDailyPosterV2(api, runtime, gid, yDate, mode);
        if (yRes.ok) {
          res = yRes;
          targetDate = yDate;
          usedFallback = true;
        }
      }
      if (!res.ok) return res;
      const segs = [];
      if (usedFallback) {
        segs.push({ type: 'text', data: { text: `今天消息还太少 先给你出昨天（${targetDate}）的深度群聊日报～\n` } });
      }
      segs.push({ type: 'image', data: { file: 'base64://' + res.buf.toString('base64') } });
      await api.sendSegments(chatId, segs, 'group-daily');
      api.log.info(`[group-daily v${version}] 生成 [${mode}] group=${gid} date=${targetDate} (${res.bytes}B, ${res.totalMsgs} msgs)`);
      return { ...res, date: targetDate, usedFallback };
    }

    api.on('message', async (msg) => {
      if (msg.kind !== 'group') return false;
      const rawText = String(msg.text || msg.wakeText || '').trim();
      const text = rawText.replace(/^@\S+\s*/, '').trim();
      const chatId = String(msg.chatId || '');
      const gid = String(msg.groupId || chatId.slice(6));

      let mode = '';
      let offset = 0;
      if (/^[/／]?(今日总结|群聊总结|群总结|总结群聊|群日报|今日日报|水群日报|每日总结|群分析)$/.test(text)) { mode = 'full'; offset = 0; }
      else if (/^[/／]?(昨日总结|昨日日报|昨天总结|昨日群聊总结|昨天群聊总结|昨日分析)$/.test(text)) { mode = 'full'; offset = -1; }
      else if (/^[/／]?(今日词云|群词云|群聊词云|词云)$/.test(text)) { mode = 'wordcloud'; offset = 0; }
      else if (/^[/／]?(昨日词云|昨天词云)$/.test(text)) { mode = 'wordcloud'; offset = -1; }
      else return false;

      if (busy.has(chatId)) {
        await api.reply(msg, '别催 正在用排版引擎画深度日报呢！');
        return true;
      }
      busy.add(chatId);
      try {
        const res = await runReportForGroup(chatId, gid, mode, offset, true);
        if (!res.ok) {
          await api.reply(msg, res.error);
          return true;
        }
      } catch (err) {
        api.log.warn(`[group-daily v${version}] 生成失败: ${err.message}`);
        await api.reply(msg, '切 深度日报生成翻车了 等下再试');
      } finally {
        busy.delete(chatId);
      }
      return true;
    });

    api.tool(({ chat }) => {
      if (!chat || chat.kind !== 'group') return [];
      const chatId = String(chat.chatId || '');
      const gid = String(chat.groupId || chatId.slice(6));
      return [
        api.defineTool({
          name: 'generate_group_daily',
          description: '生成并发送本群的「SXP-Simon 风格深度群聊日报与词云」杂志排版长图（含 6 维指标、24h 活跃曲线、群聊质量多维占比、热门话题剖析、群友称号与 MBTI 评定、圣经金句、词云与桐乃总评）。当群友要求总结群聊、出群日报或词云时调用。',
          properties: {
            mode: { type: 'string', description: 'full(完整深度日报) | wordcloud(纯词云)，默认 full' },
            day: { type: 'string', description: 'today(今天，若记录少自动回退昨天) | yesterday(昨天)，默认 today' },
          },
          execute: async ({ mode = 'full', day = 'today' }) => {
            if (busy.has(chatId)) return { ok: false, message: '正在生成中，请稍候' };
            busy.add(chatId);
            try {
              const offset = String(day).toLowerCase() === 'yesterday' ? -1 : 0;
              const m = String(mode).toLowerCase() === 'wordcloud' ? 'wordcloud' : 'full';
              const r = await runReportForGroup(chatId, gid, m, offset, true);
              if (!r.ok) return { ok: false, message: r.error };
              return { ok: true, message: `已将 ${r.date} 的本群深度${m === 'wordcloud' ? '词云图' : '分析报告'}（共 ${r.totalMsgs} 条记录）发到群里了` };
            } finally {
              busy.delete(chatId);
            }
          },
        }),
      ];
    });

    api.rule(() => [
      '【群聊深度日报】群友让你总结群聊、出群日报、群分析或词云时，直接调 generate_group_daily 发长图，发完用极短傲娇口吻补一句即可。',
    ]);

    
    // Nightly 23:30 Beijing time automatic chronicle archival (>=15 msgs) & magazine report push (>=25 msgs)
    const autoStateFile = api.dataDir("auto-daily-state.json");
    let autoRunning = false;
    function readAutoState() {
      try { return existsSync(autoStateFile) ? JSON.parse(readFileSync(autoStateFile, "utf8")) : {}; } catch { return {}; }
    }
    function saveAutoState(st) {
      try { mkdirSync(dirname(autoStateFile), { recursive: true }); writeFileSync(autoStateFile, JSON.stringify(st, null, 2), "utf8"); } catch {}
    }
    async function checkNightlyAuto() {
      const cfg = api.config();
      const mode = dailyAutoMode(cfg);
      if (autoRunning || !cfg.enabled || cfg.dryRun || mode === "off") return;
      const bj = new Date(Date.now() + 8 * 3600_000);
      const hr = bj.getUTCHours();
      const mi = bj.getUTCMinutes();
      if (hr !== 23 || mi < 30 || mi > 39) return;
      const today = bj.toISOString().slice(0, 10);
      const st = readAutoState();
      if (st.lastRunDate === today) return;
      autoRunning = true;
      st.lastRunDate = today;
      st.results = [];
      saveAutoState(st);
      try {
        const groups = cfg.allow?.groups || [];
        for (const gid of groups) {
          const rows = readGroupDayChatlog(runtime.chatlogDir, gid, today);
          if (rows.length < 15) {
            st.results.push({ gid, msgs: rows.length, action: "skipped" });
            continue;
          }
          if (mode === "light") {
            const topics = compactGroupTopics(rows);
            const quality = { title: topics.length ? "本群近期聊天主题" : "本群日常闲聊" };
            const archived = saveGroupChronicle(runtime.chronicleFile, gid, today, quality, topics, [], [], [], { onlyIfMissing: true });
            st.results.push({ gid, msgs: rows.length, action: archived ? "archived_only" : "unchanged" });
            continue;
          }
          try {
            const full = await buildDailyPosterV2(api, runtime, gid, today, "full");
            if (full.ok && rows.length >= 25) {
              await api.sendSegments(`group:${gid}`, [
                { type: "text", data: { text: `🌙 今天的群聊深度日报整理好啦 大家早点洗洗睡吧笨蛋们！\n` } },
                { type: "image", data: { file: "base64://" + full.buf.toString("base64") } },
              ], "group-daily-auto");
              st.results.push({ gid, msgs: rows.length, action: "archived+sent" });
            } else {
              st.results.push({ gid, msgs: rows.length, action: full.ok ? "archived_only" : "failed" });
            }
          } catch (err) {
            st.results.push({ gid, msgs: rows.length, action: "error:" + err.message });
          }
          await new Promise((r) => setTimeout(r, 8000));
        }
        saveAutoState(st);
        api.log.info(`[group-daily v${version}] 夜间自动日报与老梗沉淀完成: ${JSON.stringify(st.results)}`);
      } finally {
        autoRunning = false;
      }
    }
    api.every(60_000, checkNightlyAuto, "夜间23:30群聊日报自动沉淀");

    const autoStatus = () => ({ ok: dailyAutoMode(api.config()) !== "full" || runtime.python?.ok === true, python: runtime.python || { ok: null, status: "on-demand" }, mode: dailyAutoMode(api.config()), schedule: "23:30 Beijing (light: local topics only; full: legacy archive+send)", state: readAutoState() });
    api.route("/auto-status", autoStatus);

    api.route('/smoke', async () => {
      const groups = api.config().allow?.groups || ['<GROUP_ID_4>', '<GROUP_ID_1>', '<GROUP_ID_5>', '<GROUP_ID_2>', '<GROUP_ID_3>'];
      for (const offset of [0, -1]) {
        const dateStr = bjDateStr(offset);
        for (const gid of groups) {
          const rows = readGroupDayChatlog(runtime.chatlogDir, gid, dateStr);
          if (rows.length >= 5) {
            const full = await buildDailyPosterV2(api, runtime, gid, dateStr, 'full');
            if (full.ok && full.buf) {
              try { writeFileSync(join(runtime.outputDir, 'last_smoke.png'), full.buf); } catch {}
            }
            return {
              ok: full.ok,
              version,
              engine: 'typst-0.15 + qwen3-30b-a3b (4 parallel analyzers)',
              groupId: gid,
              date: dateStr,
              totalMsgs: full.totalMsgs,
              topicsCount: full.topicsCount,
              titlesCount: full.titlesCount,
              quotesCount: full.quotesCount,
              fullPosterBytes: full.bytes,
            };
          }
        }
      }
      return { ok: false, message: 'no group had >=5 messages today or yesterday' };
    });

    api.log.info('[group-daily] loaded v' + version + ': SXP-Simon 4-analyzer + Typst magazine engine');
    return { autoStatus };
  },
};
