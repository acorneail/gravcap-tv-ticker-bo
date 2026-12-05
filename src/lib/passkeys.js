// WebAuthn / passkeys via @simplewebauthn/server. Origins and rpId are checked on every register and sign-in.
import {
  generateRegistrationOptions,
  verifyRegistrationResponse,
  generateAuthenticationOptions,
  verifyAuthenticationResponse
} from "@simplewebauthn/server";
import { HttpError } from "./http.js";
import { b64url, fromB64url } from "./crypto.js";

export const LIVE_HOST = "gravcap-backoffice.gravcapbrewing.workers.dev";
const RP_NAME = "Gravcap Brewing";

export function allowedOrigins(env) {
  const out = new Set([
    "http://127.0.0.1:8787",
    "http://localhost:8787",
    `https://${LIVE_HOST}`
  ]);
  if (env?.APP_BASE_URL) out.add(String(env.APP_BASE_URL).replace(/\/$/, ""));
  return [...out];
}

/** rpId and origin for this request. Rejects a cross-site Origin. */
export function relyingParty(request, env) {
  const url = new URL(request.url);
  const origin = request.headers.get("origin") || url.origin;
  const allowed = allowedOrigins(env);
  if (!allowed.includes(origin)) throw new HttpError(400, "This sign-in page isn't recognized. Open the app from its usual address.");
  const host = new URL(origin).hostname;
  // IP addresses are not valid WebAuthn rpIds. Local dev must use http://localhost:8787, not 127.0.0.1.
  if (host === "127.0.0.1") throw new HttpError(400, "Touch ID and Face ID need http://localhost:8787 (not 127.0.0.1).");
  const allowedHosts = new Set(["localhost", LIVE_HOST]);
  if (env?.APP_BASE_URL) {
    try { allowedHosts.add(new URL(env.APP_BASE_URL).hostname); } catch { /* ignore */ }
  }
  if (!allowedHosts.has(host)) throw new HttpError(400, "This sign-in page isn't recognized. Open the app from its usual address.");
  return { rpID: host, origin, rpName: RP_NAME, origins: allowed };
}

export function defaultPasskeyName(userAgent = "") {
  const ua = String(userAgent);
  if (/iPhone/i.test(ua)) return "iPhone";
  if (/iPad/i.test(ua)) return "iPad";
  if (/Android/i.test(ua)) return "This phone";
  if (/Mac/i.test(ua)) return "This Mac";
  if (/Windows/i.test(ua)) return "This PC";
  return "This device";
}

function userHandle(userId) {
  return new TextEncoder().encode(`user:${userId}`);
}

export async function registrationOptions(request, env, user, existing = []) {
  const rp = relyingParty(request, env);
  const options = await generateRegistrationOptions({
    rpName: rp.rpName,
    rpID: rp.rpID,
    userName: user.email,
    userDisplayName: user.name || user.email,
    userID: userHandle(user.id),
    attestationType: "none",
    preferredAuthenticatorType: "localDevice",
    authenticatorSelection: {
      residentKey: "required",
      userVerification: "preferred",
      authenticatorAttachment: "platform"
    },
    excludeCredentials: existing.map((p) => ({
      id: p.credential_id,
      transports: safeTransports(p.transports)
    }))
  });
  return { rp, options };
}

export async function verifyRegistration(request, env, expectedChallenge, response) {
  const rp = relyingParty(request, env);
  let verification;
  try {
    verification = await verifyRegistrationResponse({
      response,
      expectedChallenge,
      expectedOrigin: rp.origins,
      expectedRPID: rp.rpID,
      requireUserVerification: false
    });
  } catch (e) {
    throw new HttpError(400, "That passkey couldn't be saved. Try again, or set up an authenticator app instead.");
  }
  if (!verification.verified || !verification.registrationInfo) {
    throw new HttpError(400, "That passkey couldn't be saved. Try again, or set up an authenticator app instead.");
  }
  const info = verification.registrationInfo;
  const cred = info.credential;
  return {
    rp,
    credentialId: cred.id,
    publicKey: b64url(cred.publicKey),
    signCount: cred.counter || 0,
    deviceType: info.credentialDeviceType || null,
    backedUp: info.credentialBackedUp ? 1 : 0,
    aaguid: info.aaguid || null,
    transports: response.response?.transports || response.transports || []
  };
}

export async function authenticationOptions(request, env, allow = null) {
  const rp = relyingParty(request, env);
  const options = await generateAuthenticationOptions({
    rpID: rp.rpID,
    userVerification: "preferred",
    allowCredentials: allow ? allow.map((p) => ({ id: p.credential_id, transports: safeTransports(p.transports) })) : undefined
  });
  return { rp, options };
}

function safeTransports(raw) {
  if (!raw) return undefined;
  try {
    const a = typeof raw === "string" ? JSON.parse(raw) : raw;
    return Array.isArray(a) && a.length ? a : undefined;
  } catch { return undefined; }
}

/** Reject a cloned assertion when the authenticator reports a sign counter that didn't move forward. */
export function assertSignCount(previous, incoming) {
  const prev = Number(previous) || 0;
  const next = Number(incoming) || 0;
  if (prev > 0 && next <= prev) throw new HttpError(401, "That passkey couldn't be verified. Try again.");
  return next;
}

export async function verifyAuthentication(request, env, expectedChallenge, response, stored) {
  const rp = relyingParty(request, env);
  let verification;
  try {
    verification = await verifyAuthenticationResponse({
      response,
      expectedChallenge,
      expectedOrigin: rp.origins,
      expectedRPID: rp.rpID,
      credential: {
        id: stored.credential_id,
        publicKey: fromB64url(stored.public_key),
        counter: Number(stored.sign_count) || 0,
        transports: safeTransports(stored.transports)
      },
      requireUserVerification: false
    });
  } catch (e) {
    throw new HttpError(401, "That passkey couldn't be verified. Try again.");
  }
  if (!verification.verified) throw new HttpError(401, "That passkey couldn't be verified. Try again.");
  const next = assertSignCount(stored.sign_count, verification.authenticationInfo.newCounter);
  return { rp, newCounter: next, credentialId: verification.authenticationInfo.credentialID };
}
