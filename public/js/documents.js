// Staff screen: documents to read and sign, the e-signature form, onboarding checklist and the Xero pay link.
// Employees with unsigned required documents are sent here by every other screen (the server enforces it too).
import { api, esc, toast, signOut, fmtDate, fmtTime } from "./common.js";
import { createSignaturePad } from "./signature-pad.js";

const view = document.getElementById("docView");
document.getElementById("signOutBtn").addEventListener("click", signOut);
let me = null;
const when = (iso) => (iso ? `${fmtDate(iso, { month: "short", day: "numeric" })}, ${fmtTime(iso)}` : "");
const CHECK = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>`;
const PILL = { sent: "pill-neutral", viewed: "pill-warn", signed: "pill-ok", countersigned: "pill-forest" };

function pills(d) {
  return `<div class="hr-pills"><span class="pill ${d.requirement === "sign" ? "pill-alert" : "pill-neutral"}">${d.requirement === "sign" ? "Signature required" : "Read only"}</span>
    <span class="pill ${PILL[d.status]}">${esc(d.status_label)}</span>
    ${d.status === "signed" ? `<span class="pill pill-neutral">Waiting for countersignature</span>` : ""}</div>`;
}

async function load() {
  const r = await api("/api/me");
  if (!r.user) { location.href = "/login.html"; return; }
  me = r.user;
  if (me.role === "admin") document.getElementById("adminLink").hidden = false;
  const m = /^#doc=(\d+)$/.exec(location.hash);
  if (m) return openDoc(Number(m[1]));
  return list();
}
window.addEventListener("hashchange", () => load().catch(showErr));
function showErr(e) { view.innerHTML = `<p class="error-text">${esc(e.message)}</p>`; }

// ---------------- list ----------------
async function list() {
  const d = await api("/api/hr/me");
  const blocked = d.blocked;
  document.getElementById("scheduleLink").hidden = blocked;
  const left = d.pending_sign.length;
  const banner = left
    ? `<div class="hr-banner ${blocked ? "is-blocking" : ""}" role="alert"><div><strong>Documents to sign</strong><span>${left} still need${left === 1 ? "s" : ""} your signature: ${esc(d.pending_sign.map((p) => p.title).join(", "))}.${blocked ? " You can't start your shift until you've signed." : ""}</span></div></div>`
    : `<div class="hr-done"><strong>All your required documents are signed.</strong><div class="small muted" style="margin-top:3px;">${blocked === false && me.role !== "admin" ? "You're ready to start your shift." : ""}</div>${me.role !== "admin" ? `<a class="btn btn-forest btn-sm" style="margin-top:10px" href="/my-schedule.html">Go to My schedule</a>` : ""}</div>`;
  const docs = d.docs.length ? d.docs.map((x) => `<article class="hr-doc"><div class="hr-doc-top"><h3>${esc(x.title)}</h3></div>${pills(x)}
      ${x.description ? `<p>${esc(x.description)}</p>` : ""}
      ${x.signed_at ? `<p>Signed ${esc(when(x.signed_at))}${x.countersigned_at ? ` · Countersigned by ${esc(x.countersigned_by)} ${esc(when(x.countersigned_at))}` : ""}</p>` : ""}
      <div class="row-actions"><a class="btn ${x.needs_signature ? "btn-primary" : "btn-outline"}" href="#doc=${x.id}">${x.needs_signature ? (x.kind === "acknowledgment" ? "Read &amp; sign" : "Open") : x.kind === "upload" ? "Open" : "Read"}</a>
      <a class="btn btn-outline" href="/api/hr/docs/${x.id}/pdf" target="_blank" rel="noopener">${x.signed_at ? "Download signed PDF" : "Download PDF"}</a></div></article>`).join("")
    : `<div class="empty-state"><strong>No documents yet</strong>Your manager hasn't sent you anything.</div>`;
  view.innerHTML = `${banner}<h2 class="hr-page-title">Documents</h2>${docs}${onboardingHtml(d)}${payHtml(d)}`;
  bindOnboarding(d);
}

function payHtml(d) {
  const p = d.pay;
  return `${p.show ? `<h2 class="hr-page-title" style="margin-top:20px;">Pay &amp; taxes</h2><a class="hr-btn is-pay" href="${esc(p.url)}" target="_blank" rel="noopener noreferrer"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2.5" y="5" width="19" height="14" rx="2.5"/><path d="M2.5 10h19M6.5 15h4"/></svg><span><b>${esc(p.label)}</b><small>Pay stubs, your W-2 at year end, and your W-4 / MI-W4 tax forms. Opens Xero's secure employee site.</small></span></a>
      ${!p.staff_enabled ? `<p class="small muted" style="margin:6px 2px 0;">Owners only: staff can't see this button yet. Turn it on in Settings once Xero Payroll is ready.</p>` : ""}` : ""}
    <div class="hr-links"><span class="muted">Official forms to read (fill yours in inside Xero):</span><a href="${esc(p.irs_w4_url)}" target="_blank" rel="noopener noreferrer">IRS Form W-4 (PDF)</a><a href="${esc(p.mi_w4_url)}" target="_blank" rel="noopener noreferrer">Michigan MI-W4 (PDF)</a></div>`;
}

function onboardingHtml(d) {
  const items = d.onboarding.map((o) => `<div class="hr-todo"><span class="hr-tick${o.done ? " is-done" : ""}" aria-hidden="true">${o.done ? CHECK : ""}</span>
    <div style="flex:1;"><b>${esc(o.title)}</b>${o.detail ? `<small>${esc(o.detail)}</small>` : ""}
      ${o.done && !o.auto ? `<small>Marked done${o.done_by_self === false ? ` by ${esc(o.done_by_name)}` : ""} ${esc(when(o.done_at))}</small>` : ""}
      ${!o.auto ? `<div class="row-actions" style="margin-top:8px;"><button class="btn ${o.done ? "btn-outline" : "btn-primary"}" type="button" data-w4="${o.done ? "0" : "1"}" style="min-height:44px;">${o.done ? "Undo" : "I finished this in Xero"}</button></div>` : ""}</div></div>`).join("");
  return `<h2 class="hr-page-title" style="margin-top:20px;">Getting started</h2><div class="hr-doc" style="padding-top:6px;padding-bottom:6px;">${items}</div>`;
}
function bindOnboarding() {
  view.querySelector("[data-w4]")?.addEventListener("click", async (e) => {
    e.currentTarget.disabled = true;
    try { await api("/api/hr/onboarding/w4", { method: "POST", body: { done: e.currentTarget.dataset.w4 === "1" } }); await list(); } catch (ex) { toast(ex.message); e.currentTarget.disabled = false; }
  });
}

// ---------------- one document ----------------
function handbookHtml(c) {
  const secs = c.sections.map((s) => {
    let html = "", ul = false;
    for (const b of s.blocks) {
      if (b.bullet) { if (!ul) { html += "<ul>"; ul = true; } html += `<li>${esc(b.bullet)}</li>`; }
      else { if (ul) { html += "</ul>"; ul = false; } html += `<p>${esc(b.p)}</p>`; }
    }
    if (ul) html += "</ul>";
    return `<h2>${s.n}. ${esc(s.title)}</h2>${html}`;
  }).join("");
  return `${c.owner_disclaimer ? `<div class="hr-owner-note"><b>Owners only · attorney review note</b>${esc(c.owner_disclaimer).replace(/\n\n/g, "<br><br>")}<div class="small muted" style="margin-top:6px;">Staff never see this note. See the review notes on the HR Documents screen.</div></div>` : ""}
    <article class="hr-read"><div class="hr-head"><b style="color:var(--forest-900);font-size:16px;">${esc(c.head[0])}</b><br>${c.head.slice(1).map(esc).join("<br>")}<br><b>Version ${c.version} · Effective ${esc(c.effective_long)}</b></div>${secs}</article>`;
}
function ackReadHtml(c) {
  return `<article class="hr-read"><div class="hr-head"><b style="color:var(--forest-900);font-size:16px;">${esc(c.head[0])}</b><br>${c.head.slice(1, 4).map(esc).join("<br>")}</div>
    <p><b>${esc(c.head[4] || "")}</b></p><h2>ACKNOWLEDGMENT OF RECEIPT AND AGREEMENT</h2><p>${esc(c.intro)}</p></article>`;
}

async function openDoc(id) {
  const d = await api(`/api/hr/docs/${id}`);
  const doc = d.doc;
  const back = `<p style="margin:0 0 10px;"><a class="btn btn-outline btn-sm" href="#">‹ All documents</a></p>`;
  const pdf = `<a class="btn btn-outline" style="min-height:44px;" href="/api/hr/docs/${id}/pdf" target="_blank" rel="noopener">Download PDF</a>`;
  if (doc.kind === "handbook") {
    view.innerHTML = `${back}<h2 class="hr-page-title">${esc(doc.title)}</h2><div class="row-actions" style="margin-bottom:12px;">${pdf}</div>${handbookHtml(d.content)}
      <p><a class="btn btn-forest" style="min-height:46px;" href="#">I've read this</a></p>`;
    return;
  }
  if (doc.kind === "upload") {
    view.innerHTML = `${back}<h2 class="hr-page-title">${esc(doc.title)}</h2><div class="hr-doc"><p style="margin:0;">${esc(doc.description || "")}</p>
      <p>${d.file ? esc(d.file.filename) + " · " + Math.round(d.file.size / 1024) + " KB" : ""}</p>
      <div class="row-actions"><a class="btn btn-primary" href="/api/hr/docs/${id}/pdf" target="_blank" rel="noopener">Open PDF</a></div></div>
      <p class="muted small">Opening the PDF counts as viewed. ${doc.requirement === "sign" ? "This one needs your signature, so your manager will collect it. In-app signing is for the Handbook Acknowledgment." : ""}</p>`;
    return;
  }
  // acknowledgment
  const c = d.content;
  if (d.signature) {
    const s = d.signature;
    view.innerHTML = `${back}<h2 class="hr-page-title">${esc(doc.title)}</h2>
      <div class="hr-done"><strong>You signed this on ${esc(when(s.signed_at))}.</strong>
        <div class="small" style="margin-top:4px;">${s.countersigned_at ? `Countersigned by ${esc(s.countersigned_by)} on ${esc(when(s.countersigned_at))}.` : "Waiting for Aaron or Michelle to countersign."}</div>
        <div class="row-actions" style="margin-top:10px;"><a class="btn btn-primary" style="min-height:46px;" href="/api/hr/docs/${id}/pdf" target="_blank" rel="noopener">Download my signed PDF</a></div></div>
      ${ackReadHtml(c)}<article class="hr-read"><ul>${c.bullets.map((b) => `<li>${esc(b)}</li>`).join("")}</ul></article>`;
    return;
  }
  view.innerHTML = `${back}<h2 class="hr-page-title">${esc(doc.title)}</h2>
    ${d.prereq && !d.prereq.opened ? `<div class="hr-banner is-blocking"><div><strong>Read the handbook first</strong><span>Open the ${esc(d.prereq.title)} before you sign.</span></div><a class="btn btn-primary" href="#doc=${d.prereq.id}">Open handbook</a></div>` : ""}
    ${ackReadHtml(c)}
    <form class="hr-sign" id="signForm" novalidate>
      <h2>Sign</h2>
      <p class="small muted" style="margin:0 0 10px;">${esc(c.lead)} Tick each one.</p>
      ${c.bullets.map((b, i) => `<label class="hr-check"><input type="checkbox" data-check="${i}" /><span>${esc(b)}</span></label>`).join("")}
      <label class="hr-field"><span>Your full name (typed)</span><input class="input-control" name="typed_name" autocomplete="name" value="${esc(d.prefill.name)}" maxlength="80" /></label>
      <label class="hr-field"><span>Your position</span><input class="input-control" name="position" value="${esc(d.prefill.position)}" maxlength="60" /></label>
      <label class="hr-check" id="posRow"><input type="checkbox" name="position_confirmed" /><span>Yes, this is my position.</span></label>
      <div class="hr-field"><span>Draw your signature</span>
        <div class="sig-box"><canvas id="sigCanvas" aria-label="Signature box. Draw with your finger."></canvas><div class="sig-line"></div><div class="sig-hint" id="sigHint">Sign here</div></div>
        <div><button class="btn btn-outline btn-sm" type="button" id="sigClear">Clear</button></div></div>
      <label class="hr-check" id="esignRow"><input type="checkbox" name="esign" /><span>${esc(c.esign)}</span></label>
      <p class="error-text" data-error hidden></p>
      <button class="btn btn-primary" type="submit">Sign the acknowledgment</button>
      <p class="small muted" style="margin:10px 0 0;">${esc(c.app_note)} We record the date and time, your device and its network address, and a fingerprint of this document.</p>
    </form>`;
  const form = document.getElementById("signForm");
  const pad = createSignaturePad(document.getElementById("sigCanvas"), { onChange: () => { document.getElementById("sigHint").hidden = !pad.isEmpty() ? true : false; } });
  document.getElementById("sigClear").addEventListener("click", () => pad.clear());
  form.addEventListener("change", (e) => { const l = e.target.closest(".hr-check"); if (l) l.classList.toggle("is-on", e.target.checked); });
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const err = form.querySelector("[data-error]"); err.hidden = true;
    const body = {
      checks: [...form.querySelectorAll("[data-check]")].map((c) => c.checked), typed_name: form.typed_name.value, position: form.position.value,
      position_confirmed: form.position_confirmed.checked, esign: form.esign.checked, strokes: pad.strokes()
    };
    if (!body.checks.every(Boolean)) return fail("Tick every box to show you agree with each statement.");
    if (body.typed_name.trim().length < 2) return fail("Type your full name.");
    if (!body.position.trim()) return fail("Enter your position.");
    if (!body.position_confirmed) return fail("Confirm your position.");
    if (pad.isEmpty()) return fail("Draw your signature in the box.");
    if (!body.esign) return fail("Agree to sign electronically.");
    const btn = form.querySelector("[type=submit]"); btn.disabled = true;
    try {
      await api(`/api/hr/docs/${id}/sign`, { method: "POST", body });
      toast("Signed. Thank you.");
      await openDoc(id);
      window.scrollTo(0, 0);
    } catch (ex) { fail(ex.message); btn.disabled = false; }
    function fail(msg) { err.textContent = msg; err.hidden = false; err.scrollIntoView({ block: "center", behavior: "smooth" }); }
  });
}

load().catch(showErr);
