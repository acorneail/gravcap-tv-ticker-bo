// Time-zone helpers (business runs on America/Detroit, Eastern time).
export const DEFAULT_TZ = "America/Detroit";

export function dateInTz(date, tz = DEFAULT_TZ) {
  // en-CA formats as YYYY-MM-DD
  return new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(date);
}

/** Offset in minutes of tz from UTC at a given instant (e.g. -300 for EST). */
export function tzOffsetMinutes(date, tz = DEFAULT_TZ) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit"
  }).formatToParts(date);
  const get = (t) => +parts.find((p) => p.type === t).value;
  const asUtc = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second"));
  return Math.round((asUtc - date.getTime()) / 60000);
}

/** Local wall time (YYYY-MM-DD, "HH:MM") in tz -> UTC ISO string. */
export function zonedToUtcIso(dateStr, hhmm, tz = DEFAULT_TZ) {
  const [y, m, d] = dateStr.split("-").map(Number);
  const [hh, mm] = hhmm.split(":").map(Number);
  const guess = new Date(Date.UTC(y, m - 1, d, hh, mm));
  const off = tzOffsetMinutes(guess, tz);
  return new Date(guess.getTime() - off * 60000).toISOString();
}

export function addDays(dateStr, n) {
  const [y, m, d] = dateStr.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + n));
  return dt.toISOString().slice(0, 10);
}

export function weekday(dateStr) {
  const [y, m, d] = dateStr.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay(); // 0 = Sunday
}

/** Monday of the week containing dateStr. */
export function mondayOf(dateStr) {
  const wd = weekday(dateStr);
  return addDays(dateStr, wd === 0 ? -6 : 1 - wd);
}

/** UTC instant -> local wall time 'YYYY-MM-DDTHH:MM' in tz. */
export function utcToLocal(iso, tz = DEFAULT_TZ) {
  const date = new Date(iso);
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit"
  }).formatToParts(date);
  const get = (t) => parts.find((p) => p.type === t).value;
  return `${get("year")}-${get("month")}-${get("day")}T${get("hour")}:${get("minute")}`;
}

/** Add minutes to a local wall time, following the clock in tz (handles DST). */
export function addMinutesLocal(local, minutes, tz = DEFAULT_TZ) {
  const iso = zonedToUtcIso(local.slice(0, 10), local.slice(11, 16), tz);
  return utcToLocal(new Date(Date.parse(iso) + minutes * 60000).toISOString(), tz);
}
