// RFC 6238 TOTP (SHA-1, 6 digits, 30-second steps) plus one-time recovery codes.
import { randomToken, sha256, timingSafeEqual, b64url, fromB64url, encryptString, decryptString } from "./crypto.js";

const ALPH = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const RECOVERY_ALPH = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // no 0/O/1/I
const enc = new TextEncoder();

export function base32Encode(bytes) {
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let bits = 0, val = 0, out = "";
  for (const b of arr) {
    val = (val << 8) | b; bits += 8;
    while (bits >= 5) { out += ALPH[(val >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits) out += ALPH[(val << (5 - bits)) & 31];
  return out;
}

export function base32Decode(str) {
  const s = String(str || "").toUpperCase().replace(/=+$/, "").replace(/\s+/g, "");
  const out = [];
  let bits = 0, val = 0;
  for (const ch of s) {
    const i = ALPH.indexOf(ch);
    if (i < 0) throw new Error("Invalid key");
    val = (val << 5) | i; bits += 5;
    if (bits >= 8) { out.push((val >>> (bits - 8)) & 255); bits -= 8; }
  }
  return new Uint8Array(out);
}

export function newTotpSecret() { return crypto.getRandomValues(new Uint8Array(20)); }

export function otpauthUrl({ email, secretB32, issuer = "Gravcap Brewing" }) {
  const label = encodeURIComponent(`${issuer}:${email}`);
  const q = new URLSearchParams({ secret: secretB32, issuer, algorithm: "SHA1", digits: "6", period: "30" });
  return `otpauth://totp/${label}?${q}`;
}

export async function totpAt(secretBytes, step) {
  const buf = new ArrayBuffer(8);
  new DataView(buf).setUint32(4, step >>> 0);
  const key = await crypto.subtle.importKey("raw", secretBytes, { name: "HMAC", hash: "SHA-1" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, buf));
  const off = mac[19] & 0xf;
  const bin = ((mac[off] & 0x7f) << 24) | (mac[off + 1] << 16) | (mac[off + 2] << 8) | mac[off + 3];
  return String(bin % 1_000_000).padStart(6, "0");
}

function sameCode(a, b) {
  const A = enc.encode(String(a)), B = enc.encode(String(b));
  return A.length === B.length && timingSafeEqual(A, B);
}

/** Verify a 6-digit code. Allows ±1 step (30s drift). Rejects a code already used (replay). */
export async function verifyTotp(secretBytes, code, { lastStep = null, now = Date.now() } = {}) {
  const c = String(code || "").replace(/\s/g, "");
  if (!/^\d{6}$/.test(c)) return { ok: false };
  const current = Math.floor(now / 30_000);
  for (const step of [current, current - 1, current + 1]) {
    if (lastStep != null && step <= lastStep) continue;
    if (sameCode(await totpAt(secretBytes, step), c)) return { ok: true, step };
  }
  return { ok: false };
}

export function generateRecoveryCodes(n = 8) {
  return Array.from({ length: n }, () => {
    const b = crypto.getRandomValues(new Uint8Array(10));
    let s = "";
    for (const x of b) s += RECOVERY_ALPH[x % RECOVERY_ALPH.length];
    return `${s.slice(0, 5)}-${s.slice(5, 10)}`;
  });
}

export function normalizeRecovery(code) {
  return String(code || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
}

export async function hashRecoveryCode(code) {
  return sha256(normalizeRecovery(code));
}

export async function encryptTotpSecret(secretBytes, encKey) {
  return encryptString(b64url(secretBytes), encKey);
}
export async function decryptTotpSecret(blob, encKey) {
  return fromB64url(await decryptString(blob, encKey));
}

export { randomToken };
