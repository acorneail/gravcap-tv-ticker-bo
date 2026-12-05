// WebCrypto helpers. Works in Cloudflare Workers and Node 20+ (globalThis.crypto).
const enc = new TextEncoder();
const dec = new TextDecoder();

export const PBKDF2_ITERATIONS = 100000; // Workers caps PBKDF2 at 100k iterations

export function b64url(bytes) {
  let s = "";
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  for (let i = 0; i < arr.length; i++) s += String.fromCharCode(arr[i]);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function fromB64url(str) {
  const s = str.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((str.length + 3) % 4);
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function randomToken(bytes = 32) {
  return b64url(crypto.getRandomValues(new Uint8Array(bytes)));
}

export async function sha256(str) {
  return b64url(await crypto.subtle.digest("SHA-256", enc.encode(str)));
}

/** Constant-time compare of equal-length byte arrays. */
export function timingSafeEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

async function pbkdf2(password, salt, iterations) {
  const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations }, key, 256);
  return new Uint8Array(bits);
}

/** Format: pbkdf2-sha256$<iterations>$<salt b64url>$<hash b64url> */
export async function hashPassword(password, iterations = PBKDF2_ITERATIONS) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const hash = await pbkdf2(password, salt, iterations);
  return `pbkdf2-sha256$${iterations}$${b64url(salt)}$${b64url(hash)}`;
}

export async function verifyPassword(password, stored) {
  const parts = String(stored || "").split("$");
  if (parts.length !== 4 || parts[0] !== "pbkdf2-sha256") return false;
  const iterations = parseInt(parts[1], 10);
  if (!iterations || iterations > PBKDF2_ITERATIONS) return false;
  const hash = await pbkdf2(password, fromB64url(parts[2]), iterations);
  return timingSafeEqual(hash, fromB64url(parts[3]));
}

export function passwordProblems(pw) {
  const p = String(pw || "");
  if (p.length < 10) return "Password must be at least 10 characters.";
  if (p.length > 200) return "Password is too long.";
  return null;
}

// ---- Token encryption at rest (AES-256-GCM). Key = base64url 32 bytes in TOKEN_ENC_KEY secret.
const keyCache = new Map();
async function aesKey(secret) {
  if (!secret) throw new Error("TOKEN_ENC_KEY is not set");
  if (keyCache.has(secret)) return keyCache.get(secret);
  const raw = fromB64url(secret);
  if (raw.length !== 32) throw new Error("TOKEN_ENC_KEY must be 32 bytes (base64url)");
  const key = await crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
  keyCache.set(secret, key);
  return key;
}

export async function encryptString(plain, secret) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await aesKey(secret), enc.encode(plain));
  return `v1.${b64url(iv)}.${b64url(ct)}`;
}

export async function decryptString(blob, secret) {
  const [v, iv, ct] = String(blob).split(".");
  if (v !== "v1" || !iv || !ct) throw new Error("Bad ciphertext");
  const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromB64url(iv) }, await aesKey(secret), fromB64url(ct));
  return dec.decode(pt);
}
