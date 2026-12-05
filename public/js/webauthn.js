// Convert between the server's JSON and the WebAuthn API (ArrayBuffers).
function b64urlToBuf(s) {
  const pad = "=".repeat((4 - (s.length % 4)) % 4);
  const bin = atob(String(s).replace(/-/g, "+").replace(/_/g, "/") + pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out.buffer;
}
function bufToB64url(buf) {
  const a = new Uint8Array(buf);
  let s = "";
  for (const b of a) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function creationOptions(options) {
  if (typeof PublicKeyCredential !== "undefined" && PublicKeyCredential.parseCreationOptionsFromJSON) {
    return PublicKeyCredential.parseCreationOptionsFromJSON(options);
  }
  return {
    ...options,
    challenge: b64urlToBuf(options.challenge),
    user: { ...options.user, id: b64urlToBuf(options.user.id) },
    excludeCredentials: (options.excludeCredentials || []).map((c) => ({ ...c, id: b64urlToBuf(c.id) }))
  };
}

export function requestOptions(options) {
  if (typeof PublicKeyCredential !== "undefined" && PublicKeyCredential.parseRequestOptionsFromJSON) {
    return PublicKeyCredential.parseRequestOptionsFromJSON(options);
  }
  return {
    ...options,
    challenge: b64urlToBuf(options.challenge),
    allowCredentials: options.allowCredentials
      ? options.allowCredentials.map((c) => ({ ...c, id: b64urlToBuf(c.id) }))
      : undefined
  };
}

function serialize(cred) {
  if (typeof cred.toJSON === "function") return cred.toJSON();
  const r = cred.response;
  const out = {
    id: cred.id,
    rawId: bufToB64url(cred.rawId),
    type: cred.type,
    clientExtensionResults: cred.getClientExtensionResults?.() || {},
    authenticatorAttachment: cred.authenticatorAttachment || undefined,
    response: { clientDataJSON: bufToB64url(r.clientDataJSON) }
  };
  if (r.attestationObject) {
    out.response.attestationObject = bufToB64url(r.attestationObject);
    out.response.transports = r.getTransports?.() || [];
  }
  if (r.authenticatorData) {
    out.response.authenticatorData = bufToB64url(r.authenticatorData);
    out.response.signature = bufToB64url(r.signature);
    out.response.userHandle = r.userHandle ? bufToB64url(r.userHandle) : null;
  }
  return out;
}

export function passkeyAbortMessage(e) {
  if (e && /invalid domain/i.test(e.message || "")) {
    return "Open the app at http://localhost:8787 (not 127.0.0.1) to set up Touch ID or Face ID, or use the live site.";
  }
  if (e && (e.name === "NotAllowedError" || e.name === "AbortError")) {
    return "The passkey step was cancelled. You can try again, or use an authenticator app.";
  }
  if (e && e.name === "InvalidStateError") return "That passkey is already saved on this login.";
  return e?.message || "That passkey couldn't be used. Try again, or use an authenticator app.";
}

export async function createPasskey(options) {
  const cred = await navigator.credentials.create({ publicKey: creationOptions(options) });
  if (!cred) throw new Error("The passkey step was cancelled. You can try again, or use an authenticator app.");
  return serialize(cred);
}

export async function getPasskey(options) {
  const cred = await navigator.credentials.get({ publicKey: requestOptions(options) });
  if (!cred) throw new Error("The passkey step was cancelled. You can try again, or use a backup code.");
  return serialize(cred);
}
