// 桐乃千叶市实时天气联动 (Open-Meteo 免 Key) + 雷雨怕打雷彩蛋 + 随口查城市天气 (0 额外 LLM 工具)

const CHIBA_LAT = 35.6074;
const CHIBA_LON = 140.1065;
const CACHE_TTL_MS = 45 * 60_000;

const WMO_DESC = {
  0: "晴朗", 1: "晴间多云", 2: "多云", 3: "阴天",
  45: "起雾", 48: "雾凇",
  51: "毛毛雨", 53: "小雨", 55: "细雨",
  61: "小雨", 63: "中雨", 65: "大雨",
  66: "冻雨", 67: "强冻雨",
  71: "小雪", 73: "中雪", 75: "大雪", 77: "米雪",
  80: "阵雨", 81: "中阵雨", 82: "暴雨",
  85: "阵雪", 86: "大阵雪",
  95: "雷阵雨", 96: "雷暴伴冰雹", 99: "强雷暴",
};

const THUNDER_CODES = new Set([95, 96, 99]);
const RAIN_CODES = new Set([51, 53, 55, 61, 63, 65, 66, 67, 80, 81, 82, 95, 96, 99]);

const CITY_PRESETS = {
  千叶: { name: "千叶", lat: 35.6074, lon: 140.1065, tz: "Asia/Tokyo" },
  东京: { name: "东京", lat: 35.6762, lon: 139.6503, tz: "Asia/Tokyo" },
  秋叶原: { name: "东京秋叶原", lat: 35.7023, lon: 139.7745, tz: "Asia/Tokyo" },
  北京: { name: "北京", lat: 39.9042, lon: 116.4074, tz: "Asia/Shanghai" },
  上海: { name: "上海", lat: 31.2304, lon: 121.4737, tz: "Asia/Shanghai" },
  广州: { name: "广州", lat: 23.1291, lon: 113.2644, tz: "Asia/Shanghai" },
  深圳: { name: "深圳", lat: 22.5431, lon: 114.0579, tz: "Asia/Shanghai" },
  杭州: { name: "杭州", lat: 30.2741, lon: 120.1551, tz: "Asia/Shanghai" },
  成都: { name: "成都", lat: 30.5728, lon: 104.0668, tz: "Asia/Shanghai" },
  重庆: { name: "重庆", lat: 29.5630, lon: 106.5516, tz: "Asia/Shanghai" },
  武汉: { name: "武汉", lat: 30.5928, lon: 114.3055, tz: "Asia/Shanghai" },
  南京: { name: "南京", lat: 32.0603, lon: 118.7969, tz: "Asia/Shanghai" },
  西安: { name: "西安", lat: 34.3416, lon: 108.9398, tz: "Asia/Shanghai" },
  天津: { name: "天津", lat: 39.3434, lon: 117.3616, tz: "Asia/Shanghai" },
  苏州: { name: "苏州", lat: 31.2989, lon: 120.5853, tz: "Asia/Shanghai" },
  长沙: { name: "长沙", lat: 28.2282, lon: 112.9388, tz: "Asia/Shanghai" },
  郑州: { name: "郑州", lat: 34.7466, lon: 113.6253, tz: "Asia/Shanghai" },
  青岛: { name: "青岛", lat: 36.0671, lon: 120.3826, tz: "Asia/Shanghai" },
  厦门: { name: "厦门", lat: 24.4798, lon: 118.0894, tz: "Asia/Shanghai" },
  香港: { name: "香港", lat: 22.3193, lon: 114.1694, tz: "Asia/Hong_Kong" },
  台北: { name: "台北", lat: 25.0330, lon: 121.5654, tz: "Asia/Taipei" },
};

let chibaCache = null;
let chibaFetchedAt = 0;

function clothingHint(temp, isRain, isThunder) {
  if (isThunder) return "外面正在打雷下雨，绝对不想出门（桐乃其实很怕打雷！）";
  if (isRain) return "外面在下雨，头发容易塌、不想淋湿去外拍";
  if (temp <= 8) return "气温偏冷，适合厚大衣配围巾";
  if (temp <= 17) return "微凉清爽，适合针织外套配格纹裙";
  if (temp <= 25) return "温度刚好，超适合出门逛街拍外景";
  return "太阳毒死了热得要命，只想吹空调吃冰";
}

async function fetchOpenMeteo(lat, lon, tz = "auto") {
  const url = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&current=temperature_2m,weather_code,relative_humidity_2m&daily=temperature_2m_max,temperature_2m_min&timezone=${encodeURIComponent(tz)}&forecast_days=1`;
  const r = await fetch(url, { signal: AbortSignal.timeout(6000) });
  if (!r.ok) return null;
  const j = await r.json();
  const cur = j?.current;
  if (!cur || typeof cur.temperature_2m !== "number") return null;
  const code = Number(cur.weather_code ?? 0);
  const temp = Number(cur.temperature_2m.toFixed(1));
  const minT = typeof j?.daily?.temperature_2m_min?.[0] === "number" ? Number(j.daily.temperature_2m_min[0].toFixed(0)) : null;
  const maxT = typeof j?.daily?.temperature_2m_max?.[0] === "number" ? Number(j.daily.temperature_2m_max[0].toFixed(0)) : null;
  const desc = WMO_DESC[code] || "多云";
  const isThunder = THUNDER_CODES.has(code);
  const isRain = RAIN_CODES.has(code);
  return {
    temp,
    minT,
    maxT,
    humidity: Number(cur.relative_humidity_2m ?? 0),
    code,
    desc,
    isThunder,
    isRain,
    vibe: clothingHint(temp, isRain, isThunder),
    at: Date.now(),
  };
}

export async function getChibaWeather(force = false) {
  if (!force && chibaCache && Date.now() - chibaFetchedAt < CACHE_TTL_MS) {
    return chibaCache;
  }
  try {
    const w = await fetchOpenMeteo(CHIBA_LAT, CHIBA_LON, "Asia/Tokyo");
    if (w) {
      chibaCache = w;
      chibaFetchedAt = Date.now();
    }
  } catch {}
  return chibaCache;
}

async function lookupCity(rawName) {
  const clean = String(rawName || "").replace(/(?:市|省|今天|今日|现在|实时|的)+$/g, "").trim();
  if (!clean || clean.length > 16) return null;
  if (CITY_PRESETS[clean]) return CITY_PRESETS[clean];
  try {
    const u = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(clean)}&count=1&language=zh&format=json`;
    const r = await fetch(u, { signal: AbortSignal.timeout(5000) });
    if (!r.ok) return null;
    const first = (await r.json())?.results?.[0];
    if (!first) return null;
    return { name: first.name || clean, lat: first.latitude, lon: first.longitude, tz: first.timezone || "auto" };
  } catch {
    return null;
  }
}

export function registerChibaWeather(api) {
  // Warm up Chiba weather shortly after boot & refresh every 45 min
  api.later(2500, () => getChibaWeather(true));
  api.every(CACHE_TTL_MS, () => getChibaWeather(true), "千叶实时天气刷新");

  // 1. Thunderstorm stays always-on (Kirino fear easter egg); normal Chiba weather injects on-demand only!
  const WEATHER_TOPIC_RE = /天气|下雨|打雷|停电|冷|热|穿|外套|围巾|出门|带伞|雨伞|刮风|阴天|太阳|下雪|气温|温度|千叶|东京|外面/;
  api.context(({ chat }) => {
    if (!chat || chat.kind === "system" || !chibaCache || !chibaCache.isThunder) return "";
    const w = chibaCache;
    return `【打雷彩蛋】千叶此刻${w.desc}(${w.temp}°C)，桐乃很怕打雷，嘴硬但发虚结巴想找人陪。`;
  });
  api.on("prompt", (content, info) => {
    if (!Array.isArray(content) || !info?.chat || info.chat.kind === "system" || !chibaCache || chibaCache.isThunder) return content;
    const uText = content
      .filter((c) => c?.type === "text" && typeof c.text === "string")
      .flatMap((c) => c.text.split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("【")))
      .slice(-3)
      .join(" ");
    if (!WEATHER_TOPIC_RE.test(uText)) return content;
    const w = chibaCache;
    return [{ type: "text", text: `【千叶实时天气】${w.temp}°C ${w.desc}（${w.vibe}）` }, ...content];
  });

  // 2. Direct quick weather lookup command (0 LLM tools!)
  api.on("message", async (msg) => {
    if (!msg || !msg.chatId) return false;
    const text = String(msg.text || msg.wakeText || "").replace(/^@\S+\s*/, "").trim();
    const m =
      text.match(/^[/／]?(?:查天气|天气)\s+([\u4e00-\u9fa5A-Za-z]{2,14})$/) ||
      text.match(/^([\u4e00-\u9fa5]{2,8})(?:今天|今日|现在)?(?:的)?天气(?:怎么样|如何)?[?？]?$/);
    if (!m) return false;

    const cityQuery = m[1].trim();
    // Skip vague words like "今天天气" -> show Chiba weather!
    const city = /^(?:今天|今日|现在|外面|这边)$/.test(cityQuery)
      ? CITY_PRESETS["千叶"]
      : await lookupCity(cityQuery);
    if (!city) return false;

    const w = city.name === "千叶" ? await getChibaWeather(false) : await fetchOpenMeteo(city.lat, city.lon, city.tz);
    if (!w) return false;

    const range = w.minT !== null && w.maxT !== null ? `（今日 ${w.minT}°C ~ ${w.maxT}°C）` : "";
    let comment = "温度还行 别宅发霉了 (￣∀￣)";
    if (w.isThunder) comment = "呜 居然在打雷……你别乱跑乖乖待在室内啦 (>_<)";
    else if (w.isRain) comment = "下雨烦死了 出门记得带伞笨蛋 (¬_¬ )";
    else if (w.temp <= 8) comment = "这么冷出门多穿点 冻感冒了我可不管你 (￣へ￣)";
    else if (w.temp >= 28) comment = "热死了 这种天待空调房推游戏才是正道 (；一_一)";

    await api.reply(msg, `${city.name}现在 ${w.temp}°C ${w.desc}${range} 湿度 ${w.humidity}% ${comment}`);
    api.log.info(`[weather] 查询 ${city.name}: ${w.temp}°C ${w.desc}`);
    return true;
  });

  api.route("/weather/status", async () => {
    const w = await getChibaWeather(false);
    return { ok: Boolean(w), chiba: w };
  });
}
