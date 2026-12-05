// Recurring events: weekly (same weekday and time) or monthly (nth weekday, or day of the month).
// Dates are civil YYYY-MM-DD and stay on that calendar, not a UTC clock. Times shift by keeping
// the same clock time on each night and applying the stored minute offsets for doors, end, and sales.
import { addDays, weekday } from "./lib/time.js";

export const WEEKDAY_ICS = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];
export const WEEKDAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
export const NTH_LABELS = { 1: "first", 2: "second", 3: "third", 4: "fourth", [-1]: "last" };

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const LOCAL_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;

export function pad2(n) { return String(n).padStart(2, "0"); }

export function lastDateOfMonth(y, m) {
  const next = m === 12 ? `${y + 1}-01-01` : `${y}-${pad2(m + 1)}-01`;
  return addDays(next, -1);
}

export function nthWeekdayOfMonth(y, m, dow, nth) {
  if (!Number.isInteger(dow) || dow < 0 || dow > 6) return null;
  if (nth === -1) {
    const last = lastDateOfMonth(y, m);
    return addDays(last, -((weekday(last) - dow + 7) % 7));
  }
  if (![1, 2, 3, 4].includes(nth)) return null;
  const first = `${y}-${pad2(m)}-01`;
  const hit = addDays(first, (dow - weekday(first) + 7) % 7);
  const date = addDays(hit, (nth - 1) * 7);
  return date.startsWith(`${y}-${pad2(m)}`) ? date : null;
}

// Day of month 1–31; short months use the last day (so the 31st still happens in February).
export function monthDayOf(y, m, day) {
  const last = Number(lastDateOfMonth(y, m).slice(8));
  const d = Math.min(Math.max(1, day), last);
  return `${y}-${pad2(m)}-${pad2(d)}`;
}

export function ymdParts(date) {
  const [y, m, d] = date.split("-").map(Number);
  return { y, m, d };
}

export function addMonths(date, n) {
  const { y, m } = ymdParts(date);
  const t = y * 12 + (m - 1) + n;
  return { y: Math.floor(t / 12), m: (t % 12) + 1 };
}

function parseUntil(until) {
  if (!until) return null;
  const d = String(until).slice(0, 10);
  if (!DATE_RE.test(d)) return null;
  return d;
}

export function describeRule(rule) {
  if (!rule || !rule.freq) return "";
  const until = parseUntil(rule.until_local);
  const end = until
    ? `, until ${new Date(until + "T12:00:00Z").toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "numeric", year: "numeric" })}`
    : ", no end date";
  if (rule.freq === "weekly") {
    const day = WEEKDAY_NAMES[rule.weekday] || "week";
    return (rule.interval > 1 ? `Every ${rule.interval} weeks on ${day}` : `Every ${day}`) + end;
  }
  if (rule.freq === "monthly" && rule.monthly_kind === "nth") {
    const nth = NTH_LABELS[rule.nth] || "";
    const day = WEEKDAY_NAMES[rule.weekday] || "";
    return `The ${nth} ${day} of each month` + end;
  }
  if (rule.freq === "monthly" && rule.monthly_kind === "dom") {
    const n = rule.month_day;
    const suf = n === 1 || n === 21 || n === 31 ? "st" : n === 2 || n === 22 ? "nd" : n === 3 || n === 23 ? "rd" : "th";
    const short = n >= 29 ? " (or the last day in shorter months)" : "";
    return `Day ${n}${suf} of each month${short}` + end;
  }
  return "Repeats" + end;
}

// Returns a clean RFC 5545 RRULE, or null when the calendar rule wouldn't match our dates
// (day 29–31 of the month, because we use the last day of shorter months).
export function rruleString(rule) {
  if (!rule || !rule.freq) return null;
  const until = parseUntil(rule.until_local);
  // UNTIL is the end of that local day in UTC, written as a compact UTC stamp. The concrete
  // TZ conversion happens in the caller when they have the business timezone start time.
  const untilPart = until && rule.until_ics ? `;UNTIL=${rule.until_ics}` : until ? `;UNTIL=${until.replace(/-/g, "")}T235959Z` : "";
  const interval = rule.interval > 1 ? `;INTERVAL=${rule.interval}` : "";
  if (rule.freq === "weekly") {
    if (rule.weekday == null) return null;
    return `FREQ=WEEKLY${interval};BYDAY=${WEEKDAY_ICS[rule.weekday]}${untilPart}`;
  }
  if (rule.freq === "monthly" && rule.monthly_kind === "nth") {
    if (rule.weekday == null || rule.nth == null) return null;
    return `FREQ=MONTHLY${interval};BYDAY=${rule.nth}${WEEKDAY_ICS[rule.weekday]}${untilPart}`;
  }
  if (rule.freq === "monthly" && rule.monthly_kind === "dom") {
    if (!rule.month_day || rule.month_day > 28) return null;
    return `FREQ=MONTHLY${interval};BYMONTHDAY=${rule.month_day}${untilPart}`;
  }
  return null;
}

export function firstMatchingDate(rule, onOrAfter) {
  const start = onOrAfter || rule.dtstart_date;
  if (rule.freq === "weekly") {
    const delta = (rule.weekday - weekday(start) + 7) % 7;
    let d = addDays(start, delta);
    if (rule.interval > 1 && d !== rule.dtstart_date) {
      const days = Math.round((Date.parse(d + "T12:00:00Z") - Date.parse(rule.dtstart_date + "T12:00:00Z")) / 86400000);
      const rem = ((days / 7) % rule.interval + rule.interval) % rule.interval;
      if (rem) d = addDays(d, (rule.interval - rem) * 7);
    }
    return d;
  }
  if (rule.freq === "monthly" && rule.monthly_kind === "nth") {
    let { y, m } = ymdParts(start);
    for (let i = 0; i < 24; i++) {
      const d = nthWeekdayOfMonth(y, m, rule.weekday, rule.nth);
      if (d && d >= start) return d;
      ({ y, m } = addMonths(`${y}-${pad2(m)}-01`, 1));
    }
    return null;
  }
  if (rule.freq === "monthly" && rule.monthly_kind === "dom") {
    let { y, m } = ymdParts(start);
    for (let i = 0; i < 24; i++) {
      const d = monthDayOf(y, m, rule.month_day);
      if (d >= start) return d;
      ({ y, m } = addMonths(`${y}-${pad2(m)}-01`, 1));
    }
    return null;
  }
  return start;
}

export function generateDates(rule, { from, through, limit = 52 } = {}) {
  const until = parseUntil(rule.until_local);
  const start = firstMatchingDate(rule, rule.dtstart_date);
  if (!start) return [];
  let cap = until && through ? (until < through ? until : through) : (until || through || null);
  const out = [];
  if (rule.freq === "weekly") {
    let d = start;
    const floor = from && from > start ? from : start;
    if (d < floor) {
      const days = Math.round((Date.parse(floor + "T12:00:00Z") - Date.parse(start + "T12:00:00Z")) / 86400000);
      const weeks = Math.ceil(days / (7 * (rule.interval || 1)));
      d = addDays(start, weeks * 7 * (rule.interval || 1));
      if (d < floor) d = addDays(d, 7 * (rule.interval || 1));
    }
    while (out.length < limit && (!cap || d <= cap)) {
      if (d >= start && (!from || d >= from)) out.push(d);
      d = addDays(d, 7 * (rule.interval || 1));
    }
    return out;
  }
  if (rule.freq === "monthly") {
    let { y, m } = ymdParts(start);
    for (let i = 0; i < 240 && out.length < limit; i++) {
      const d = rule.monthly_kind === "nth"
        ? nthWeekdayOfMonth(y, m, rule.weekday, rule.nth)
        : monthDayOf(y, m, rule.month_day);
      if (d && d >= start && (!from || d >= from) && (!cap || d <= cap)) out.push(d);
      if (cap && d && d > cap) break;
      ({ y, m } = addMonths(`${y}-${pad2(m)}-01`, rule.interval || 1));
    }
    return out;
  }
  return out;
}

export function timeOf(local) {
  return LOCAL_RE.test(local || "") ? local.slice(11, 16) : "";
}

export function onDate(date, localOrTime) {
  if (!date) return "";
  if (LOCAL_RE.test(localOrTime || "")) return `${date}T${localOrTime.slice(11, 16)}`;
  if (/^\d{2}:\d{2}$/.test(localOrTime || "")) return `${date}T${localOrTime}`;
  return "";
}

// Minute offsets from the first night, so later nights keep the same doors/end/sales timing.
export function offsetsFromFirst(v, toUtc) {
  const start = toUtc(v.starts_local);
  const mins = (local) => {
    if (!local) return null;
    return Math.round((Date.parse(toUtc(local)) - Date.parse(start)) / 60000);
  };
  return {
    duration_min: v.ends_local ? mins(v.ends_local) : null,
    doors_offset_min: v.doors_local ? mins(v.doors_local) : null,
    sales_start_offset_min: v.sales_start_local ? mins(v.sales_start_local) : null,
    sales_end_offset_min: v.sales_end_local ? mins(v.sales_end_local) : null
  };
}

export function applyOffsets(date, time, offsets, addMinutes) {
  const starts_local = `${date}T${time}`;
  const shift = (min) => (min == null ? "" : addMinutes(starts_local, min));
  return {
    starts_local,
    ends_local: shift(offsets.duration_min),
    doors_local: shift(offsets.doors_offset_min),
    sales_start_local: shift(offsets.sales_start_offset_min),
    sales_end_local: shift(offsets.sales_end_offset_min)
  };
}

const emptyRecurrence = () => ({ freq: "", monthly_kind: "", weekday: null, nth: null, month_day: null, until_local: null, interval: 1 });

export function readRecurrence(b, firstLocal) {
  const r = b && typeof b === "object" ? (b.recurrence || b) : {};
  const freq = String(r.freq || "").trim().toLowerCase();
  if (!freq || freq === "none" || freq === "off") return { ...emptyRecurrence(), freq: "" };
  const untilRaw = r.until_local == null || r.until_local === "" || r.no_end ? null : String(r.until_local).slice(0, 10);
  const interval = Number(r.interval || 1);
  const out = { freq, interval: Number.isInteger(interval) && interval >= 1 && interval <= 12 ? interval : 1, monthly_kind: null, weekday: null, nth: null, month_day: null, until_local: untilRaw, dtstart_date: (firstLocal || "").slice(0, 10) };
  if (freq === "weekly") {
    const wd = r.weekday == null || r.weekday === "" ? (out.dtstart_date ? weekday(out.dtstart_date) : null) : Number(r.weekday);
    out.weekday = wd;
    return out;
  }
  if (freq === "monthly") {
    const kind = String(r.monthly_kind || r.kind || "").toLowerCase();
    out.monthly_kind = kind === "dom" || kind === "day" ? "dom" : "nth";
    if (out.monthly_kind === "nth") {
      out.weekday = r.weekday == null || r.weekday === "" ? (out.dtstart_date ? weekday(out.dtstart_date) : null) : Number(r.weekday);
      const nth = r.nth == null || r.nth === "" ? inferNth(out.dtstart_date) : Number(r.nth);
      out.nth = nth;
    } else {
      out.month_day = r.month_day == null || r.month_day === "" ? (out.dtstart_date ? Number(out.dtstart_date.slice(8)) : null) : Number(r.month_day);
    }
    return out;
  }
  return { ...out, error: "Repeat is weekly or monthly." };
}

function inferNth(date) {
  if (!DATE_RE.test(date || "")) return 1;
  const n = Math.floor((Number(date.slice(8)) - 1) / 7) + 1;
  const { y, m } = ymdParts(date);
  const last = nthWeekdayOfMonth(y, m, weekday(date), -1);
  if (date === last) return -1;
  return n <= 4 ? n : -1;
}

export function inferNthFromDate(date) { return inferNth(date); }

export function validateSeriesRule(raw, firstLocal) {
  const rule = raw && raw.freq !== undefined && raw.dtstart_date !== undefined ? raw : readRecurrence(raw, firstLocal);
  if (!rule.freq) return { rule: { freq: "" }, dates: [] };
  if (rule.error) throw Object.assign(new Error(rule.error), { status: 400 });
  if (!DATE_RE.test(rule.dtstart_date || "")) throw Object.assign(new Error("Set the first night before turning on Repeat."), { status: 400 });
  if (rule.until_local && !DATE_RE.test(rule.until_local)) throw Object.assign(new Error("The end date should look like YYYY-MM-DD."), { status: 400 });
  if (rule.until_local && rule.until_local < rule.dtstart_date) throw Object.assign(new Error("The series can't end before the first night."), { status: 400 });
  if (rule.freq === "weekly") {
    if (![0, 1, 2, 3, 4, 5, 6].includes(rule.weekday)) throw Object.assign(new Error("Pick a weekday for the weekly series."), { status: 400 });
  } else if (rule.freq === "monthly" && rule.monthly_kind === "nth") {
    if (![0, 1, 2, 3, 4, 5, 6].includes(rule.weekday)) throw Object.assign(new Error("Pick a weekday for the monthly series."), { status: 400 });
    if (![1, 2, 3, 4, -1].includes(rule.nth)) throw Object.assign(new Error("Monthly series use the first, second, third, fourth or last weekday of the month."), { status: 400 });
  } else if (rule.freq === "monthly" && rule.monthly_kind === "dom") {
    if (!Number.isInteger(rule.month_day) || rule.month_day < 1 || rule.month_day > 31) throw Object.assign(new Error("Pick a day of the month from 1 to 31."), { status: 400 });
  } else {
    throw Object.assign(new Error("Repeat is weekly, monthly by weekday, or monthly by day of the month."), { status: 400 });
  }
  const first = firstMatchingDate(rule, rule.dtstart_date);
  if (!first) throw Object.assign(new Error("That repeat rule doesn't land on a date."), { status: 400 });
  const dates = generateDates({ ...rule, dtstart_date: first, until_local: rule.until_local }, { limit: 8 });
  return { rule: { ...rule, dtstart_date: first }, first, dates, label: describeRule({ ...rule, dtstart_date: first }) };
}

export const HORIZON = { weekly: 26 * 7, monthly: 18 * 31, max: 52 };

export function horizonThrough(rule, today) {
  const days = rule.freq === "weekly" ? HORIZON.weekly : HORIZON.monthly;
  const through = addDays(today, days);
  const until = parseUntil(rule.until_local);
  return until && until < through ? until : through;
}

export { inferNth };
