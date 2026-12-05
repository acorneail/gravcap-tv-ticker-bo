import { encryptString, decryptString, randomToken } from "../lib/crypto.js";
import { HttpError } from "../lib/http.js";

export async function saveTokens(env, provider, { access_token, refresh_token, expires_at }, meta) {
  const key = env.TOKEN_ENC_KEY;
  const accessEnc = await encryptString(access_token, key);
  const refreshEnc = refresh_token ? await encryptString(refresh_token, key) : null;
  const existing = await env.DB.prepare("SELECT meta FROM oauth_tokens WHERE provider = ?").bind(provider).first();
  const mergedMeta = { ...(existing ? JSON.parse(existing.meta) : {}), ...(meta || {}) };
  await env.DB.prepare(
    `INSERT INTO oauth_tokens (provider, access_enc, refresh_enc, expires_at, meta, updated_at)
     VALUES (?, ?, ?, ?, ?, datetime('now'))
     ON CONFLICT(provider) DO UPDATE SET access_enc = excluded.access_enc,
       refresh_enc = COALESCE(excluded.refresh_enc, oauth_tokens.refresh_enc),
       expires_at = excluded.expires_at, meta = excluded.meta, updated_at = excluded.updated_at`
  ).bind(provider, accessEnc, refreshEnc, expires_at || null, JSON.stringify(mergedMeta)).run();
}

export async function loadTokens(env, provider) {
  const row = await env.DB.prepare("SELECT * FROM oauth_tokens WHERE provider = ?").bind(provider).first();
  if (!row) return null;
  return {
    access_token: await decryptString(row.access_enc, env.TOKEN_ENC_KEY),
    refresh_token: row.refresh_enc ? await decryptString(row.refresh_enc, env.TOKEN_ENC_KEY) : null,
    expires_at: row.expires_at,
    meta: JSON.parse(row.meta || "{}")
  };
}

export async function updateMeta(env, provider, patch) {
  const row = await env.DB.prepare("SELECT meta FROM oauth_tokens WHERE provider = ?").bind(provider).first();
  if (!row) throw new HttpError(400, `${provider} is not connected.`);
  const meta = { ...JSON.parse(row.meta || "{}"), ...patch };
  await env.DB.prepare("UPDATE oauth_tokens SET meta = ? WHERE provider = ?").bind(JSON.stringify(meta), provider).run();
  return meta;
}

export async function disconnect(env, provider) {
  await env.DB.prepare("DELETE FROM oauth_tokens WHERE provider = ?").bind(provider).run();
}

export async function newState(env, provider, userId) {
  const state = randomToken(24);
  await env.DB.prepare("DELETE FROM oauth_states WHERE created_at < datetime('now', '-30 minutes')").run();
  await env.DB.prepare("INSERT INTO oauth_states (state, provider, user_id) VALUES (?, ?, ?)").bind(state, provider, userId).run();
  return state;
}

export async function consumeState(env, provider, state, userId) {
  const row = await env.DB.prepare(
    "SELECT * FROM oauth_states WHERE state = ? AND provider = ? AND created_at > datetime('now', '-30 minutes')"
  ).bind(String(state || ""), provider).first();
  if (!row || row.user_id !== userId) throw new HttpError(400, "That sign-in link expired. Start the connection again from Settings.");
  await env.DB.prepare("DELETE FROM oauth_states WHERE state = ?").bind(row.state).run();
}

export function needsRefresh(expiresAt, skewSec = 120) {
  if (!expiresAt) return false;
  return new Date(expiresAt).getTime() - Date.now() < skewSec * 1000;
}
