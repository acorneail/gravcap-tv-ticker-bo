// Per-account and per-IP failed-attempt limits with backoff. Generic messages so accounts can't be guessed.
import { HttpError } from "./http.js";

const WINDOW_MIN = 15;
const EMAIL_LOCK_AT = 5;
const IP_LOCK_AT = 20;
const VERIFY_LOCK_AT = 8;
const INVITE_LOCK_AT = 5;

export function clientIp(request) {
  return request.headers.get("cf-connecting-ip") || request.headers.get("x-real-ip") || "local";
}

function backoffMinutes(n, startAt) {
  if (n < startAt) return 0;
  if (n < startAt + 3) return 15;
  if (n < startAt + 7) return 30;
  return 60;
}

export const LOCK_MESSAGE = "Too many attempts. Try again in a little while.";

async function countSince(db, { email, ip, kind, minutes = WINDOW_MIN }) {
  if (email) {
    const r = await db.prepare(
      "SELECT COUNT(*) AS n, MAX(at) AS last FROM login_attempts WHERE email = ? AND kind = ? AND at > datetime('now', ?)"
    ).bind(email, kind, `-${minutes} minutes`).first();
    return { n: r?.n || 0, last: r?.last || null };
  }
  const r = await db.prepare(
    "SELECT COUNT(*) AS n, MAX(at) AS last FROM login_attempts WHERE ip = ? AND kind = ? AND at > datetime('now', ?)"
  ).bind(ip || "local", kind, `-${minutes} minutes`).first();
  return { n: r?.n || 0, last: r?.last || null };
}

function stillLocked(count, last, startAt) {
  const mins = backoffMinutes(count, startAt);
  if (!mins || !last) return false;
  const lastMs = Date.parse(String(last).includes("T") || String(last).endsWith("Z") ? last : last.replace(" ", "T") + "Z");
  if (!Number.isFinite(lastMs)) return count >= startAt;
  return Date.now() < lastMs + mins * 60_000;
}

/** Throw 429 if this email or IP is currently locked for `kind`. */
export async function assertNotLocked(db, { email, ip, kind = "login" }) {
  const startAt = kind === "login" ? EMAIL_LOCK_AT : kind === "invite" ? INVITE_LOCK_AT : VERIFY_LOCK_AT;
  if (email) {
    const e = await countSince(db, { email, kind });
    if (stillLocked(e.n, e.last, startAt)) throw new HttpError(429, LOCK_MESSAGE);
  }
  const ipKind = kind === "invite" ? "invite" : kind;
  const ipStart = kind === "login" ? IP_LOCK_AT : startAt;
  const i = await countSince(db, { ip, kind: ipKind });
  // Login also counts all failed logins on this IP; tighter cap than email.
  if (kind === "login") {
    if (stillLocked(i.n, i.last, IP_LOCK_AT)) throw new HttpError(429, LOCK_MESSAGE);
  } else if (stillLocked(i.n, i.last, ipStart)) {
    throw new HttpError(429, LOCK_MESSAGE);
  }
}

export async function recordFailure(db, { email, ip, kind = "login" }) {
  await db.prepare("INSERT INTO login_attempts (email, ip, kind) VALUES (?, ?, ?)").bind(email || "", ip || "local", kind).run();
  // Drop rows older than a day so the table doesn't grow forever.
  await db.prepare("DELETE FROM login_attempts WHERE at < datetime('now', '-1 day')").run();
}

export async function clearFailures(db, { email, kind = "login" }) {
  if (email) await db.prepare("DELETE FROM login_attempts WHERE email = ? AND kind = ?").bind(email, kind).run();
}
