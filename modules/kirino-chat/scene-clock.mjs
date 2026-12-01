const dayNames = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
const clocks = Object.fromEntries(["Asia/Tokyo", "Asia/Shanghai"].map((timeZone) => [
  timeZone, new Intl.DateTimeFormat("sv-SE", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }),
]));

export function localSceneTime(at, timeZone) {
  const parts = Object.fromEntries(clocks[timeZone].formatToParts(at).map(({ type, value }) => [type, value]));
  const dateKey = [parts.year, parts.month, parts.day].join("-");
  const dow = new Date(dateKey + "T00:00:00Z").getUTCDay();
  return {
    dateKey, dow, dayLabel: dayNames[dow], isWeekend: dow === 0 || dow === 6,
    hour: Number(parts.hour), minute: Number(parts.minute), hhmm: parts.hour + ":" + parts.minute,
  };
}

// Cabinet Office national holidays, including substitute and citizens' holidays.
// https://www8.cao.go.jp/chosei/shukujitsu/syukujitsu.csv (2026-12-01 snapshot)
const holidays = {
  2026: new Set("01-01 01-12 02-11 02-23 03-20 04-29 05-03 05-04 05-05 05-06 07-20 08-11 09-21 09-22 09-23 10-12 11-03 11-23".split(" ")),
  2027: new Set("01-01 01-11 02-11 02-23 03-21 03-22 04-29 05-03 05-04 05-05 07-19 08-11 09-20 09-23 10-11 11-03 11-23".split(" ")),
};

export function schoolDay({ dateKey, isWeekend }) {
  const year = dateKey.slice(0, 4);
  const day = dateKey.slice(5);
  if (holidays[year]?.has(day)) return "holiday";
  if (isWeekend) return "weekend";
  if (!holidays[year]) return "unknown";
  // The fictional school has no published term dates. Use a neutral scene near likely breaks.
  const aroundBreak = day <= "01-08" || day >= "12-25" ||
    (day >= "03-20" && day <= "04-08") || (day >= "07-20" && day <= "08-31");
  return aroundBreak ? "unknown" : "school";
}

export function transitionHint({ hour, minute }, slots, teachingDay, window = 20) {
  const at = hour * 60 + minute;
  if (teachingDay && /教室|听课|正在上课/.test(`${slots.morning_class?.place ?? ""} ${slots.morning_class?.activity ?? ""}`)) {
    if (at >= 12 * 60 - window && at < 12 * 60) return "【时段过渡】快下课了，可顺口说待会儿回";
    if (at >= 12 * 60 && at < 12 * 60 + window) return "【时段过渡】刚下课，按午休语气回应";
  }
  const afternoon = slots.afternoon?.activity || "";
  if (/训练|冲刺/.test(afternoon) && !/或|明天|练完|结束/.test(afternoon)) {
    if (at >= 14 * 60 - window && at < 14 * 60) return "【时段过渡】快去训练了，短回一句";
    if (at >= 14 * 60 && at < 14 * 60 + window) return "【时段过渡】刚开始训练，短回一句";
  }
  if (/回家|到家/.test(slots.evening_home?.activity)) {
    if (at >= 18 * 60 - window && at < 18 * 60) return "【时段过渡】快到家了，可自然提一句";
    if (at >= 18 * 60 && at < 18 * 60 + window) return "【时段过渡】刚到家，可自然提一句";
  }
  return "";
}
