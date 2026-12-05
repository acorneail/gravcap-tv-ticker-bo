// Enrollment and second-step sign-in screens. Written in plain steps for non-technical users.
import { api, esc } from "./common.js";
import { createPasskey, getPasskey, passkeyAbortMessage } from "./webauthn.js";

const goHome = (role) => { location.href = role === "admin" ? "/" : "/my-schedule.html"; };

function brand(title) {
  return `<div class="auth-brand">
    <img src="/assets/gravcap-logo.png" alt="Gravcap Brewing" width="206" height="240" />
    <div class="brand-name">GRAVCAP BREWING</div>
    <div class="brand-sub">${esc(title)}</div>
  </div>`;
}

function errBox() { return `<p class="error-text" data-err hidden role="alert"></p>`; }
function showErr(root, msg) { const el = root.querySelector("[data-err]"); if (!el) return; el.textContent = msg; el.hidden = !msg; }

function grouped(secret) { return String(secret).replace(/\s/g, "").match(/.{1,4}/g)?.join(" ") || secret; }

function showCodes(root, { codes, then, title = "Save these backup codes" }) {
  root.querySelector(".auth-card")?.classList.add("auth-card-wide");
  root.innerHTML = `<div class="auth-card auth-card-wide">
    ${brand(title)}
    <p>If you lose your phone or this computer, you can sign in with one of these codes. <strong>Each code works only once.</strong> Print them or keep them somewhere safe — you won't see them again.</p>
    <ol class="backup-codes">${codes.map((c) => `<li><code>${esc(c)}</code></li>`).join("")}</ol>
    <button class="btn btn-outline" type="button" data-copy>Copy codes</button>
    ${errBox()}
    <button class="btn btn-primary" type="button" data-saved>I've saved these codes</button>
  </div>`;
  root.querySelector("[data-copy]").addEventListener("click", async () => {
    try { await navigator.clipboard.writeText(codes.join("\n")); root.querySelector("[data-copy]").textContent = "Copied"; } catch { showErr(root, "Select the codes and copy them yourself."); }
  });
  root.querySelector("[data-saved]").addEventListener("click", then);
}

export function startEnrollment(root, { ticket = null, name, role, session = false }) {
  root.hidden = false;
  const ctx = { ticket, name, role, session };
  renderChoice(root, ctx);
}

function renderChoice(root, ctx) {
  root.innerHTML = `<div class="auth-card auth-card-wide">
    ${brand("Add a second step to your login")}
    <p>Hi${ctx.name ? ` ${esc(ctx.name.split(" ")[0])}` : ""}. This keeps your manager account safer. The easiest way is the fingerprint or face unlock you already use on this Mac or phone.</p>
    <ol class="setup-steps">
      <li><strong>Set up Touch ID or Face ID</strong> — recommended. Your computer or phone will ask for your fingerprint or face.</li>
      <li><strong>Then add a backup</strong> — an authenticator app and backup codes, in case you don't have this device.</li>
    </ol>
    ${errBox()}
    <button class="btn btn-primary" type="button" data-passkey id="setupPasskeyBtn">Set up Touch ID / Face ID</button>
    <button class="btn btn-outline" type="button" data-totp id="setupTotpBtn">Set up an authenticator app instead</button>
  </div>`;
  root.querySelector("[data-passkey]").addEventListener("click", () => doRegisterPasskey(root, ctx));
  root.querySelector("[data-totp]").addEventListener("click", () => doTotpSetup(root, ctx, { fromPasskey: false }));
}

async function doRegisterPasskey(root, ctx) {
  showErr(root, "");
  const btn = root.querySelector("[data-passkey]");
  if (btn) { btn.disabled = true; btn.textContent = "Waiting for Touch ID or Face ID…"; }
  try {
    const started = await api("/api/auth/passkey/register/options", { method: "POST", body: ctx.ticket ? { ticket: ctx.ticket } : {} });
    if (started.ticket) ctx.ticket = started.ticket;
    const cred = await createPasskey(started.options);
    const r = await api("/api/auth/passkey/register", { method: "POST", body: { ticket: ctx.ticket, credential: cred } });
    const afterCodes = () => offerBackup(root, ctx);
    if (r.recovery_codes?.length) showCodes(root, { codes: r.recovery_codes, then: afterCodes });
    else afterCodes();
  } catch (e) {
    if (btn) { btn.disabled = false; btn.textContent = "Set up Touch ID / Face ID"; }
    showErr(root, passkeyAbortMessage(e));
  }
}

function offerBackup(root, ctx) {
  root.innerHTML = `<div class="auth-card auth-card-wide">
    ${brand("Touch ID / Face ID is ready")}
    <p>Next, add an authenticator app as a backup so you can still sign in if you don't have this device with you.</p>
    ${errBox()}
    <button class="btn btn-primary" type="button" data-totp id="setupTotpBtn">Set up an authenticator app</button>
    <button class="btn btn-outline" type="button" data-later id="skipTotpBtn">I'll do this later</button>
  </div>`;
  root.querySelector("[data-totp]").addEventListener("click", () => doTotpSetup(root, ctx, { fromPasskey: true }));
  root.querySelector("[data-later]").addEventListener("click", () => completeEnroll(root, ctx));
}

async function doTotpSetup(root, ctx) {
  try {
    const r = await api("/api/auth/2fa/totp/start", { method: "POST", body: ctx.ticket ? { ticket: ctx.ticket } : {} });
    if (r.ticket) ctx.ticket = r.ticket;
    root.innerHTML = `<div class="auth-card auth-card-wide">
      ${brand("Set up an authenticator app")}
      <ol class="setup-steps">
        <li>On your phone, open the App Store or Google Play and install <strong>Google Authenticator</strong> or <strong>Authy</strong> if you don't have one.</li>
        <li>In the app, tap <strong>+</strong> or <strong>Add</strong>, then <strong>Scan a QR code</strong>. Point your camera at this square:</li>
      </ol>
      <div class="qr-wrap" id="totpQr">${r.qr_svg}</div>
      <p class="small muted">Can't scan? In the app choose <strong>Enter a setup key</strong> and type this:</p>
      <div class="manual-key" id="totpSecret">${esc(grouped(r.secret))}</div>
      <button class="btn btn-link" type="button" data-copy>Copy key</button>
      <p>3. The app will show a 6-digit code that changes every 30 seconds. Type it here:</p>
      <form id="totpConfirm" class="totp-form" novalidate>
        <label class="filter-field"><span>6-digit code</span>
          <input class="input-control totp-input" name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]*" maxlength="6" required /></label>
        ${errBox()}
        <button class="btn btn-primary" type="submit">Turn on authenticator app</button>
      </form>
    </div>`;
    root.querySelector("[data-copy]").addEventListener("click", async () => {
      try { await navigator.clipboard.writeText(r.secret); root.querySelector("[data-copy]").textContent = "Copied"; } catch { /* ignore */ }
    });
    root.querySelector("#totpConfirm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const btn = e.currentTarget.querySelector("[type=submit]"); btn.disabled = true;
      showErr(root, "");
      try {
        const done = await api("/api/auth/2fa/totp/confirm", { method: "POST", body: { ticket: ctx.ticket, code: e.currentTarget.code.value } });
        const next = () => completeEnroll(root, ctx);
        if (done.recovery_codes?.length) showCodes(root, { codes: done.recovery_codes, then: next });
        else next();
      } catch (ex) { showErr(root, ex.message); btn.disabled = false; }
    });
    root.querySelector(".totp-input").focus();
  } catch (e) { showErr(root, e.message); }
}

async function completeEnroll(root, ctx) {
  try {
    if (ctx.ticket) await api("/api/auth/enroll/complete", { method: "POST", body: { ticket: ctx.ticket } });
    if (ctx.onDone) { ctx.onDone(); return; }
    goHome(ctx.role || "admin");
  } catch (e) { showErr(root, e.message); }
}

export function startTotpOnly(root, ctx) {
  root.hidden = false;
  doTotpSetup(root, { ticket: null, role: ctx.role, name: ctx.name, onDone: ctx.onDone });
}

export function startSecondStep(root, { ticket, methods = [], name, role }) {
  root.hidden = false;
  const ctx = { ticket, methods, name, role };
  if (methods.includes("passkey")) renderPasskeyPrompt(root, ctx);
  else renderCodeEntry(root, ctx);
}

function renderPasskeyPrompt(root, ctx, waiting = false) {
  root.innerHTML = `<div class="auth-card">
    ${brand("Use Touch ID or Face ID")}
    <p>${waiting ? "Your computer or phone will ask for your fingerprint or face." : "To finish signing in, use the fingerprint or face unlock on this device."}</p>
    ${errBox()}
    <button class="btn btn-primary" type="button" data-passkey id="verifyPasskeyBtn" ${waiting ? "disabled" : ""}>${waiting ? "Waiting for Touch ID or Face ID…" : "Continue with Touch ID / Face ID"}</button>
    <button class="btn btn-outline" type="button" data-code id="useCodeInsteadBtn">Use a code instead</button>
  </div>`;
  root.querySelector("[data-code]").addEventListener("click", () => renderCodeEntry(root, ctx));
  const go = async () => {
    const btn = root.querySelector("[data-passkey]");
    btn.disabled = true; btn.textContent = "Waiting for Touch ID or Face ID…";
    showErr(root, "");
    try {
      const { options } = await api("/api/auth/passkey/auth/options", { method: "POST", body: { ticket: ctx.ticket } });
      const cred = await getPasskey(options);
      const r = await api("/api/auth/passkey/auth/verify", { method: "POST", body: { ticket: ctx.ticket, credential: cred } });
      goHome(r.role || ctx.role);
    } catch (e) {
      btn.disabled = false; btn.textContent = "Continue with Touch ID / Face ID";
      showErr(root, passkeyAbortMessage(e));
    }
  };
  root.querySelector("[data-passkey]").addEventListener("click", go);
  if (waiting) go();
}

function renderCodeEntry(root, ctx, recovery = false) {
  root.innerHTML = `<div class="auth-card">
    ${brand(recovery ? "Enter a backup code" : "Enter your 6-digit code")}
    <p>${recovery ? "Type one of the backup codes you saved when you set up two-step login. Each code works only once." : "Open your authenticator app and type the 6-digit code for Gravcap Brewing."}</p>
    <form id="codeForm" novalidate>
      <label class="filter-field"><span>${recovery ? "Backup code" : "6-digit code"}</span>
        <input class="input-control ${recovery ? "" : "totp-input"}" name="code" ${recovery ? 'autocomplete="one-time-code"' : 'inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]*" maxlength="6"'} required /></label>
      ${errBox()}
      <button class="btn btn-primary" type="submit">Sign in</button>
    </form>
    <div class="row-actions" style="margin-top:12px; justify-content:space-between;">
      ${ctx.methods.includes("passkey") ? `<button class="btn btn-link" type="button" data-passkey>Use Touch ID / Face ID</button>` : `<span></span>`}
      <button class="btn btn-link" type="button" data-toggle>${recovery ? "Use the authenticator app" : "Use a backup code"}</button>
    </div>
  </div>`;
  root.querySelector("[data-toggle]").addEventListener("click", () => renderCodeEntry(root, ctx, !recovery));
  root.querySelector("[data-passkey]")?.addEventListener("click", () => renderPasskeyPrompt(root, ctx));
  root.querySelector("#codeForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = e.currentTarget.querySelector("[type=submit]"); btn.disabled = true;
    showErr(root, "");
    const code = e.currentTarget.code.value;
    try {
      const r = await api("/api/auth/2fa/verify", { method: "POST", body: recovery ? { ticket: ctx.ticket, recovery_code: code } : { ticket: ctx.ticket, code } });
      goHome(r.role || ctx.role);
    } catch (ex) { showErr(root, ex.message); btn.disabled = false; }
  });
  root.querySelector("input[name=code]").focus();
}

export async function signInWithPasskey(errEl) {
  if (errEl) { errEl.hidden = true; }
  try {
    const started = await api("/api/auth/passkey/login/options", { method: "POST", body: {} });
    const cred = await getPasskey(started.options);
    const r = await api("/api/auth/passkey/login/verify", { method: "POST", body: { ticket: started.ticket, credential: cred } });
    goHome(r.role);
  } catch (e) {
    if (errEl) { errEl.textContent = passkeyAbortMessage(e); errEl.hidden = false; }
    else throw e;
  }
}

export function securityCardHtml(data) {
  const keys = data.passkeys || [];
  const totp = data.totp_enrolled;
  return `
    <p class="card-subtitle" style="margin-top:0;">Sign in with Touch ID or Face ID on a Mac or phone, and keep an authenticator app as a backup.</p>
    <h3 class="section-title">Passkeys on your devices</h3>
    ${keys.length ? `<ul class="passkey-list">${keys.map((k) => `<li>
      <div><strong>${esc(k.name)}</strong><div class="small muted">Added ${esc(new Date(String(k.created_at).replace(" ","T")+"Z").toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }))}${k.last_used_at ? ` · last used ${esc(new Date(String(k.last_used_at).replace(" ","T")+"Z").toLocaleDateString("en-US", { month: "short", day: "numeric" }))}` : ""}</div></div>
      <span><button class="btn btn-link btn-sm" type="button" data-rename-pk="${k.id}" data-name="${esc(k.name)}">Rename</button>
      <button class="btn btn-danger btn-sm" type="button" data-del-pk="${k.id}">Remove</button></span>
    </li>`).join("")}</ul>` : `<p class="small muted">None yet.</p>`}
    <button class="btn btn-primary btn-sm" type="button" data-add-pk id="addPasskeyBtn">Add Touch ID / Face ID</button>
    <h3 class="section-title">Authenticator app</h3>
    <p>${totp ? "An authenticator app is turned on for this login." : "Not set up yet. This is a good backup if you don't have your usual device."}</p>
    ${totp ? "" : `<button class="btn btn-outline btn-sm" type="button" data-add-totp>Set up an authenticator app</button>`}
    ${data.has_2fa ? `<p class="small muted" style="margin-top:12px;">Need new backup codes? This replaces any codes you already saved.</p>
      <button class="btn btn-outline btn-sm" type="button" data-new-codes>Create new backup codes</button>` : ""}`;
}
