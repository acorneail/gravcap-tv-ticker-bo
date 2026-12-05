// Step timers for the brew-day checklist. Pure helpers (no DOM) so they can be tested.

/** "60 min" -> 60, "10-20 min" -> 10 (the minimum), "1-2 hr" -> 60, "15 min left" / "48 hr" / "days 1-5" -> null. Minutes. */
export function parseDuration(text) {
  const t = String(text || "").trim().toLowerCase();
  if (!t || /\b(left|remaining|before)\b/.test(t)) return null;
  const m = /^(\d+(?:\.\d+)?)(?:\s*-\s*(\d+(?:\.\d+)?))?\+?\s*(min|mins|minutes?|hr|hrs|hours?)\b/.exec(t);
  if (!m) return null;
  const mins = parseFloat(m[1]) * (/^h/.test(m[3]) ? 60 : 1);
  return mins > 0 && mins <= 360 ? Math.round(mins * 10) / 10 : null;
}

/** Seconds left (negative once past zero). */
export function secondsLeft(st, now = Date.now()) {
  if (!st) return null;
  if (st.endAt) return Math.round((st.endAt - now) / 1000);
  if (st.left != null) return st.left;
  return st.dur;
}

export const timerStart = (dur, now = Date.now()) => ({ dur, endAt: now + dur * 1000, left: null, fired: false });
export const timerPause = (st, now = Date.now()) => ({ ...st, endAt: null, left: Math.round((st.endAt - now) / 1000) });
export const timerResume = (st, now = Date.now()) => ({ ...st, endAt: now + st.left * 1000, left: null });

/** 61 -> "1:01", 3725 -> "1:02:05", -75 -> "+1:15" (running over). */
export function clock(sec) {
  const over = sec < 0;
  let s = Math.abs(Math.round(sec));
  const h = Math.floor(s / 3600); s -= h * 3600;
  const m = Math.floor(s / 60); s -= m * 60;
  const body = h ? `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}` : `${m}:${String(s).padStart(2, "0")}`;
  return over ? `+${body}` : body;
}

export function timerState(st, now = Date.now()) {
  if (!st) return "idle";
  if (st.endAt) return st.endAt - now <= 0 ? "due" : "running";
  return st.left != null ? "paused" : "idle";
}
