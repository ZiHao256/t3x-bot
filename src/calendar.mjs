// 从 iCal 里算出一段时间内的日程，重复的也展开。
// shortcut: 重复规则只认 Google 日历会写出来的那些；别的只列第一次，并说明是哪个日程没认全，遇到了再加
const DAY = 86_400_000;
const WEEK = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];

/** 某个时区里的钟面时间是哪一刻。`t` 是把钟面当成 UTC 的毫秒数；不认识的时区按这台电脑的。 */
function instant(t, zone) {
  if (zone === "UTC") return new Date(t);
  const wall = (at) => {
    const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" }).formatToParts(at).map((x) => [x.type, Number(x.value)]));
    return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  };
  try {
    const guess = t - (wall(t) - t);
    return new Date(guess - (wall(guess) - t)); // 再对一次：夏令时切换前后差一小时
  } catch {
    const d = new Date(t);
    return new Date(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds());
  }
}

function time(prop) {
  const m = prop?.value.match(/^(\d{4})(\d\d)(\d\d)(?:T(\d\d)(\d\d)(\d\d)(Z)?)?/);
  if (!m) return null;
  const [y, mo, d, h = 0, mi = 0, s = 0] = m.slice(1, 7).map((x) => (x === undefined ? undefined : Number(x)));
  return { wall: Date.UTC(y, mo - 1, d, h, mi, s), allDay: m[4] === undefined, zone: m[7] ? "UTC" : prop.zone };
}

const words = (s) => s.replace(/\\n/gi, " ").replace(/\\([\\;,])/g, "$1").trim();
/** “PT1H30M”是多少毫秒。 */
function lasting(s = "") {
  const [, w = 0, d = 0, h = 0, m = 0, sec = 0] = s.match(/^P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/)?.map((x) => x ?? 0) ?? [];
  return (Number(w) * 7 + Number(d)) * DAY + ((Number(h) * 60 + Number(m)) * 60 + Number(sec)) * 1000;
}
const months = (d) => d.getUTCFullYear() * 12 + d.getUTCMonth();
const KNOWN = new Set(["FREQ", "INTERVAL", "COUNT", "UNTIL", "WKST", "BYDAY", "BYMONTHDAY", "BYMONTH", "BYSETPOS"]);
/** 这条重复规则能不能算准。每年的规则里，不写月份的星期几和几号另有含义。 */
const understood = (rule) => ["DAILY", "WEEKLY", "MONTHLY", "YEARLY"].includes(rule.FREQ) && Object.keys(rule).every((k) => KNOWN.has(k)) && !(rule.FREQ === "YEARLY" && !rule.BYMONTH && (rule.BYDAY || rule.BYMONTHDAY)) && !(rule.BYSETPOS && rule.FREQ === "DAILY");

/** 从 `start` 那天起，这一天（都是钟面时间的零点）合不合重复规则。 */
function matches(rule, start, day) {
  const list = (key) => rule[key]?.split(",").filter(Boolean);
  const { FREQ } = rule;
  const firstOfWeek = WEEK.indexOf(rule.WKST ?? "MO");
  const week = (d) => d.getTime() - ((d.getUTCDay() - firstOfWeek + 7) % 7) * DAY;
  const apart = FREQ === "DAILY" ? (day - start) / DAY : FREQ === "WEEKLY" ? (week(day) - week(start)) / (7 * DAY) : FREQ === "MONTHLY" ? months(day) - months(start) : day.getUTCFullYear() - start.getUTCFullYear();
  if (apart % Number(rule.INTERVAL ?? 1)) return false;
  const fits = (d) => {
    const date = d.getUTCDate();
    const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
    if (rule.BYMONTH ? !list("BYMONTH").map(Number).includes(d.getUTCMonth() + 1) : FREQ === "YEARLY" && d.getUTCMonth() !== start.getUTCMonth()) return false;
    if (rule.BYMONTHDAY && !list("BYMONTHDAY").some((n) => (Number(n) > 0 ? date === Number(n) : date === last + 1 + Number(n)))) return false;
    // “2MO”是第二个周一，“-1FR”是最后一个周五，不带数的是每个
    if (rule.BYDAY) return list("BYDAY").some((x) => WEEK[d.getUTCDay()] === x.slice(-2) && [0, Math.ceil(date / 7), -Math.ceil((last + 1 - date) / 7)].includes(parseInt(x, 10) || 0));
    if (rule.BYMONTHDAY || FREQ === "DAILY") return true;
    return FREQ === "WEEKLY" ? d.getUTCDay() === start.getUTCDay() : date === start.getUTCDate();
  };
  if (!fits(day)) return false;
  if (!rule.BYSETPOS) return true;
  // 只要这一周、这个月、这一年里合适的第几个
  const same = FREQ === "WEEKLY" ? week : FREQ === "MONTHLY" ? months : (d) => d.getUTCFullYear();
  const around = Array.from({ length: 733 }, (_, i) => new Date(day.getTime() + (i - 366) * DAY)).filter((d) => same(d) === same(day) && fits(d));
  const at = around.findIndex((d) => d.getTime() === day.getTime());
  return list("BYSETPOS").some((n) => Number(n) === at + 1 || Number(n) === at - around.length);
}

/** `from` 到 `to` 之间的日程，按时间排好：{ title, place, start, end, allDay, declined 谁拒绝了 }；`unsure` 是重复规则没认全的那些的名字。 */
export function eventsIn(ics, from, to) {
  const events = [];
  for (const block of ics.replace(/\r?\n[ \t]/g, "").split(/^BEGIN:VEVENT\r?$/m).slice(1)) {
    const e = { EXDATE: [], declined: [] };
    for (const row of block.split(/^END:VEVENT\r?$/m)[0].replace(/^BEGIN:VALARM\r?$[\s\S]*?^END:VALARM\r?$/gm, "").split(/\r?\n/)) {
      const m = row.match(/^([A-Z-]+)((?:;[^:"]*(?:"[^"]*")?[^:"]*)*):(.*)$/);
      if (!m) continue;
      const prop = { value: m[3], zone: m[2].match(/TZID="?([^;":]+)/)?.[1] };
      if (m[1] === "EXDATE") e.EXDATE.push(...m[3].split(",").map((value) => time({ ...prop, value })).filter(Boolean).map((t) => instantOf(t).getTime()));
      else if (m[1] === "ATTENDEE") m[2].includes("PARTSTAT=DECLINED") && e.declined.push(m[3].replace(/^mailto:/i, "").toLowerCase());
      else e[m[1]] = prop;
    }
    if (e.DTSTART && e.STATUS?.value !== "CANCELLED") events.push(e);
    else if (e["RECURRENCE-ID"]) events.push({ ...e, gone: true }); // 重复日程里单独取消的那次
  }
  const moved = new Set(events.filter((e) => time(e["RECURRENCE-ID"])).map((e) => `${e.UID?.value} ${instantOf(time(e["RECURRENCE-ID"])).getTime()}`));
  const out = [];
  const unsure = [];
  for (const e of events) {
    if (e.gone) continue;
    const start = time(e.DTSTART);
    const last = time(e.DTEND);
    if (!start) continue;
    const zone = start.zone;
    const first = instantOf(start);
    const length = last ? instantOf(last) - first : lasting(e.DURATION?.value);
    const title = words(e.SUMMARY?.value ?? "") || "（没有标题）";
    const add = (at, wall) => {
      // 全天的按日历上的天数算：换夏令时那天不是 24 小时
      const end = start.allDay ? instantOf({ ...start, wall: wall + (last ? last.wall - start.wall : length || DAY) }) : new Date(at.getTime() + length);
      if (at < to && (end > from || (!length && at >= from))) out.push({ title, place: words(e.LOCATION?.value ?? ""), start: at, end: length ? end : null, allDay: start.allDay, declined: e.declined });
    };
    if (!e.RRULE || e["RECURRENCE-ID"]) {
      if (e.RDATE && first < to) unsure.push(title); // 另外单独列了几天
      add(first, start.wall);
      continue;
    }
    const rule = Object.fromEntries(e.RRULE.value.split(";").map((x) => x.split("=")));
    const until = rule.UNTIL ? time({ value: rule.UNTIL, zone }) : null;
    const stop = Math.min(to.getTime(), until ? instantOf({ ...until, wall: until.wall + (until.allDay ? DAY : 0) }).getTime() - (until.allDay ? 1 : 0) : Infinity);
    if (e.RDATE || !understood(rule)) {
      if (first < to && stop >= from.getTime()) unsure.push(title);
      add(first, start.wall);
      continue;
    }
    const clock = ((start.wall % DAY) + DAY) % DAY; // 1970 年以前的是负数
    const dayOne = new Date(start.wall - clock);
    let left = Number(rule.COUNT ?? Infinity);
    for (let day = dayOne; left > 0; day = new Date(day.getTime() + DAY)) {
      if (day.getTime() - DAY > stop) break;
      if (day.getTime() > dayOne.getTime() && !matches(rule, dayOne, day)) continue;
      if (day.getTime() + clock + length < from.getTime() - 2 * DAY) {
        left--; // 离要看的日子还远，只数次数，不细算时区
        continue;
      }
      const at = instantOf({ ...start, wall: day.getTime() + clock });
      if (at.getTime() > stop) break;
      left--;
      if (!e.EXDATE.includes(at.getTime()) && !moved.has(`${e.UID?.value} ${at.getTime()}`)) add(at, day.getTime() + clock);
    }
  }
  return { events: out.sort((a, b) => a.start - b.start), unsure };
}

/** 全天的日程没有时区：就是这台电脑上的那一天。 */
function instantOf({ wall, allDay, zone }) {
  return instant(wall, allDay || !zone ? Intl.DateTimeFormat().resolvedOptions().timeZone : zone);
}
