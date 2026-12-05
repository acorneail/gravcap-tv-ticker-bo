// Owner screens for HR documents: the documents area, the unsigned clock-in alert card, and the settings card.
import { api, esc, toast, fmtDate, fmtTime } from "./common.js";

const EX = `<span class="example-badge">Example data</span>`;
const when = (iso) => (iso ? `${fmtDate(iso, { month: "short", day: "numeric" })}, ${fmtTime(iso)}` : "—");
const PILL = { sent: "pill-neutral", viewed: "pill-warn", signed: "pill-ok", countersigned: "pill-forest" };
const REVIEW_PILL = { ok: ["pill-ok", "Matches"], note: ["pill-ok", "Matches · note"], flag: ["pill-alert", "Needs a decision"], unchecked: ["pill-neutral", "Not checked"] };
const card = (title, sub, body, right = "") => `<div class="card" style="margin-bottom:14px;"><div class="card-header"><div><h2 class="card-title">${title}</h2>${sub ? `<p class="card-subtitle">${sub}</p>` : ""}</div>${right}</div>${body}</div>`;
function css() { if (!document.querySelector('link[href="/css/hr.css"]')) { const l = document.createElement("link"); l.rel = "stylesheet"; l.href = "/css/hr.css"; document.head.appendChild(l); } }

export async function refreshHrBadge() {
  try {
    const [m, a] = await Promise.all([api("/api/hr/me"), api("/api/hr/admin/alerts")]);
    const n = (m.to_countersign || 0) + a.alerts.length;
    document.querySelectorAll("[data-hr-badge]").forEach((b) => { b.textContent = n; b.hidden = !n; });
  } catch { /* badge is optional */ }
}

// ---------------- unsigned clock-in alerts ----------------
export async function mountHrAlerts(host, { onChange = () => {}, simulate = false } = {}) {
  css();
  let slot = host.querySelector("[data-hr-alerts]");
  if (!slot) { slot = document.createElement("div"); slot.dataset.hrAlerts = ""; host.prepend(slot); }
  async function draw() {
    let d;
    try { d = await api("/api/hr/admin/alerts"); } catch { slot.innerHTML = ""; return; }
    slot.innerHTML = d.alerts.length ? `<div class="hr-alert" role="alert"><h2>Clocked in without signing</h2>
      <p class="small" style="margin:0 0 4px;">Square can't be blocked, so we're telling you. These people started a shift while required documents were still unsigned.</p>
      ${d.alerts.map((a) => `<div class="hr-alert-row"><div><b>${esc(a.name)}</b> ${a.is_example ? EX : ""}<div class="small">${esc(when(a.start_at || a.alerted_at))} · still unsigned: ${esc(a.missing.join(", "))}${a.push_total ? ` · phone alert sent to ${a.push_sent} of ${a.push_total}` : ""}</div></div>
        <button class="btn btn-outline btn-sm" type="button" data-dismiss="${esc(a.timecard_id)}">Got it</button></div>`).join("")}</div>` : "";
    slot.querySelectorAll("[data-dismiss]").forEach((b) => b.addEventListener("click", async () => {
      try { await api(`/api/hr/admin/alerts/${encodeURIComponent(b.dataset.dismiss)}/dismiss`, { method: "POST" }); await draw(); refreshHrBadge(); onChange(); } catch (e) { toast(e.message); }
    }));
  }
  await draw();
  return draw;
}

// ---------------- settings card ----------------
export async function mountHrSettings(host) {
  css();
  const box = document.createElement("div");
  host.appendChild(box);
  const s = await api("/api/hr/admin/settings");
  box.innerHTML = card("Staff documents &amp; pay", "Clock-in alerts and the Pay &amp; tax forms button.", `<form id="hrSettings">
    <label class="hr-switch"><input type="checkbox" name="clockin_alert" ${s.clockin_alert ? "checked" : ""} /><span><b>Alert me when someone clocks in without signing</b><br><span class="small muted">Sends a phone alert to owners and managers (once per shift) and shows a card here. ${s.push_enabled ? "" : "Phone alerts aren't set up yet, so for now it only shows in the app."}</span></span></label>
    <label class="filter-field" style="margin-top:6px;"><span>Pay &amp; tax forms link (Xero)</span><input class="input-control" name="pay_portal_url" type="url" inputmode="url" value="${esc(s.pay_portal_url)}" placeholder="https://me.xero.com" /></label>
    <p class="small muted" style="margin:6px 0 0;">Placeholder: Xero's employee sign-in page (me.xero.com). Replace it with your Xero Payroll employee link once payroll is set up. Employees fill in W-4 and MI-W4 inside Xero. We never see or store those forms.</p>
    <label class="hr-switch"><input type="checkbox" name="pay_portal_enabled" ${s.pay_portal_enabled ? "checked" : ""} /><span><b>Show the Pay &amp; tax forms button to staff</b><br><span class="small muted">Off until Xero Payroll is ready. You always see it so you can preview.</span></span></label>
    <button class="btn btn-primary" type="submit">Save</button></form>`);
  box.querySelector("form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const f = e.currentTarget;
    try {
      await api("/api/hr/admin/settings", { method: "POST", body: { clockin_alert: f.clockin_alert.checked, pay_portal_url: f.pay_portal_url.value, pay_portal_enabled: f.pay_portal_enabled.checked } });
      toast("Saved.");
    } catch (ex) { toast(ex.message); }
  });
}

// ---------------- HR documents screen ----------------
export async function mountHr(view) {
  css();
  const [ov, who] = await Promise.all([api("/api/hr/admin/overview"), api("/api/me")]);
  const me = who.user;
  const targetKey = (t) => (t.type === "all" ? "all" : `${t.type}:${t.value}`);
  const options = [
    { k: "all", t: "everyone", label: "Everyone" }, { k: "role:employee", t: "role", v: "employee", label: "All employees" }, { k: "role:admin", t: "role", v: "admin", label: "Owners & managers" },
    ...ov.groups.map((g) => ({ k: `group:${g.key}`, t: "group", v: g.key, label: g.label + "s" }))
  ];
  const parseKey = (k) => (k === "all" ? { type: "all" } : { type: k.split(":")[0], value: k.split(":")[1] });
  const assignHtml = (sel, name) => `<div class="hr-assign" data-assign="${name}">${options.map((o) => `<label class="${sel.has(o.k) ? "is-on" : ""}"><input type="checkbox" value="${o.k}" ${sel.has(o.k) ? "checked" : ""} /> ${esc(o.label)}</label>`).join("")}</div>`;
  const readAssign = (root) => [...root.querySelectorAll("[data-assign] input:checked")].map((i) => parseKey(i.value));

  function personRow(d, p) {
    const acts = [];
    if (d.kind === "acknowledgment" && p.signature_id && !p.countersigned_at) acts.push(`<button class="btn btn-primary btn-sm" data-counter="${p.signature_id}" data-who="${esc(p.name)}">Countersign</button>`);
    if (d.kind === "acknowledgment" && p.signed_at) acts.push(`<a class="btn btn-outline btn-sm" href="/api/hr/docs/${d.id}/pdf?user=${p.user_id}" target="_blank" rel="noopener">Signed PDF</a>`);
    return { acts: acts.join(" ") };
  }
  function docCard(d) {
    const sel = new Set(d.targets.map(targetKey));
    const rows = d.people;
    const typeLabel = d.kind === "handbook" ? `Handbook · v${d.version} · effective ${esc(fmtDate(d.effective_date, { month: "long", day: "numeric", year: "numeric" }))}` : d.kind === "acknowledgment" ? `Form · v${d.version} · e-signed in the app` : `Uploaded PDF${d.file ? " · " + esc(d.file.filename) : ""}`;
    return `<div class="card hr-adm-doc" data-doc="${d.id}"${d.active ? "" : ' style="opacity:.65"'}>
      <div class="card-header"><div><h2 class="card-title">${esc(d.title)}</h2><p class="card-subtitle">${typeLabel}</p></div>
        <div class="hr-pills" style="margin:0;"><span class="pill ${d.requirement === "sign" ? "pill-alert" : "pill-neutral"}">${d.requirement === "sign" ? "Signature required" : "Read only"}</span>${d.active ? "" : `<span class="pill pill-neutral">Archived</span>`}</div></div>
      <div style="margin:2px 0 8px;"><span class="small muted">Goes to: </span>${d.target_labels.length ? d.target_labels.map((l) => `<span class="pill pill-forest" style="margin-right:4px;">${esc(l)}</span>`).join("") : `<span class="pill pill-warn">Nobody yet</span> <span class="small muted">Staff can't see this until you choose who gets it.</span>`}</div>
      <div class="hr-counts">${["sent", "viewed", "signed", "countersigned"].map((k) => `<span class="pill ${PILL[k]}">${k === "sent" ? "Sent" : k === "viewed" ? "Viewed" : k === "signed" ? "Signed" : "Countersigned"} ${d.counts[k]}</span>`).join("")}</div>
      <div class="row-actions" style="margin-bottom:6px;">
        <button class="btn btn-forest btn-sm" type="button" data-edit="${d.id}">Change who gets it</button>
        <a class="btn btn-outline btn-sm" href="/documents.html#doc=${d.id}" target="_blank" rel="noopener">Open</a>
        <a class="btn btn-outline btn-sm" href="/api/hr/docs/${d.id}/pdf" target="_blank" rel="noopener">${d.kind === "handbook" ? "Owner PDF" : "PDF"}</a>
        ${d.kind === "handbook" ? `<a class="btn btn-outline btn-sm" href="/api/hr/docs/${d.id}/pdf?staff=1" target="_blank" rel="noopener">Staff PDF</a>` : ""}
        ${d.builtin ? "" : `<button class="btn btn-outline btn-sm" type="button" data-archive="${d.id}" data-on="${d.active ? 0 : 1}">${d.active ? "Archive" : "Restore"}</button>`}</div>
      <div data-editor="${d.id}" hidden style="border-top:1px solid var(--stone-200);padding-top:12px;margin-top:8px;">
        <div class="small" style="font-weight:700;margin-bottom:6px;">Who gets this document</div>${assignHtml(sel, "edit" + d.id)}
        ${d.builtin ? "" : `<label class="filter-field" style="margin-top:12px;max-width:280px;"><span>Staff must</span><select class="input-control" data-req="${d.id}"><option value="read"${d.requirement === "read" ? " selected" : ""}>Read it (read-only)</option><option value="sign"${d.requirement === "sign" ? " selected" : ""}>Sign it (signature required)</option></select></label>`}
        ${d.requirement === "sign" && d.kind !== "acknowledgment" ? `<p class="small muted" style="margin:8px 0 0;">Signature-required uploads lock staff out of the app until signed, but in-app signing is built for the Acknowledgment. Use it for documents you'll collect another way only if you also want the lock.</p>` : ""}
        <p class="small muted" style="margin:10px 0 0;">${d.requirement === "sign" ? "Anyone you choose will be locked out of the app's schedule, tickets and iPad sign-in until they sign. Owners and managers are never locked out." : "Read-only documents never lock anyone out."}</p>
        <div class="row-actions" style="margin-top:10px;"><button class="btn btn-primary btn-sm" type="button" data-save="${d.id}">Save</button><button class="btn btn-outline btn-sm" type="button" data-cancel="${d.id}">Cancel</button></div></div>
      ${rows.length ? `<details style="margin-top:8px;"${d.kind !== "upload" ? " open" : ""}><summary style="cursor:pointer;font-weight:700;font-size:13.5px;min-height:36px;">Who has what (${rows.length})</summary>
        <table class="hr-people"><thead><tr><th>Person</th><th>Status</th><th>Sent</th><th>Viewed</th><th>Signed</th><th>Countersigned</th><th></th></tr></thead><tbody>
          ${rows.map((p) => `<tr><td><b>${esc(p.name)}</b> ${p.is_example ? EX : ""}</td><td><span class="pill ${PILL[p.status]}">${esc(p.status_label)}</span></td><td>${esc(when(p.sent_at))}</td><td>${esc(when(p.viewed_at))}</td><td>${d.requirement === "sign" ? esc(when(p.signed_at)) : "—"}</td><td>${p.countersigned_at ? esc(when(p.countersigned_at)) + `<div class="small muted">${esc(p.countersigned_by)}</div>` : "—"}</td><td>${personRow(d, p).acts}</td></tr>`).join("")}
        </tbody></table>
        <div class="hr-people-cards">${rows.map((p) => `<div class="hr-pc"><div style="display:flex;justify-content:space-between;gap:8px;align-items:center;"><b>${esc(p.name)}</b><span class="pill ${PILL[p.status]}">${esc(p.status_label)}</span></div>${p.is_example ? `<div style="margin-top:4px;">${EX}</div>` : ""}
          <div class="small muted" style="margin-top:6px;">Sent ${esc(when(p.sent_at))} · Viewed ${esc(when(p.viewed_at))}${d.requirement === "sign" ? ` · Signed ${esc(when(p.signed_at))}` : ""}${p.countersigned_at ? ` · Countersigned ${esc(when(p.countersigned_at))}` : ""}</div>
          ${personRow(d, p).acts ? `<div class="row-actions">${personRow(d, p).acts}</div>` : ""}</div>`).join("")}</div></details>` : `<p class="small muted" style="margin:6px 0 0;">${d.targets.length ? "Nobody matches yet." : ""}</p>`}
    </div>`;
  }

  const reviewHtml = ov.review_notes.items.map((r) => {
    const [cls, lbl] = REVIEW_PILL[r.status];
    return `<li><div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;"><b>${esc(r.topic)}</b><span class="pill ${cls}">${lbl}</span></div>
      <div class="small"><span class="muted">Handbook says:</span> ${esc(r.handbook)}</div><div class="small"><span class="muted">Official:</span> ${esc(r.official)}</div>
      ${r.note ? `<div class="small"><b>${esc(r.note)}</b></div>` : ""}${r.source ? `<div class="hr-src"><a href="${esc(r.source.url)}" target="_blank" rel="noopener noreferrer">${esc(r.source.label)}</a></div>` : ""}</li>`;
  }).join("");

  const w4 = ov.onboarding;
  const s = ov.settings;
  view.innerHTML = `
    <div id="hrTop"></div>
    <div class="screen-banner"><p class="screen-lead">Send handbooks, policies and forms to staff by role or group. Required signatures lock staff out of the app's schedule, tickets and iPad sign-in until they sign. Owners and managers are never locked out.</p></div>
    ${ov.awaiting_countersign ? `<div class="info-banner"><strong>${ov.awaiting_countersign} signed document${ov.awaiting_countersign === 1 ? "" : "s"} waiting for a countersignature.</strong> Use Countersign on the rows below.</div>` : ""}
    ${ov.docs.map(docCard).join("")}
    ${card("Upload a PDF", `Policies, forms or notices. PDFs up to ${(ov.max_pdf_bytes / 1e6).toFixed(1)} MB.`, `<form id="hrUpload">
      <div class="form-grid" style="display:grid;gap:10px;">
        <label class="filter-field"><span>Title</span><input class="input-control" name="title" maxlength="120" required placeholder="Kitchen safety policy" /></label>
        <label class="filter-field"><span>Short note for staff (optional)</span><input class="input-control" name="description" maxlength="400" /></label>
        <label class="filter-field"><span>PDF file</span><input class="input-control" type="file" name="file" accept="application/pdf,.pdf" required /></label>
        <label class="filter-field"><span>Staff must</span><select class="input-control" name="requirement"><option value="read">Read it (read-only)</option><option value="sign">Sign it (signature required)</option></select></label>
      </div>
      <div class="small" style="font-weight:700;margin:12px 0 6px;">Who gets it</div>${assignHtml(new Set(), "upload")}
      <p class="error-text" data-error hidden></p><div class="row-actions" style="margin-top:12px;"><button class="btn btn-primary" type="submit">Upload and send</button></div></form>`)}
    ${card("Onboarding: W-4 and MI-W4", "Staff fill these in inside Xero, never here. This list only tracks who has finished. No tax details, SSNs or bank info are stored.", w4.length ? `<div class="table-wrap"><table class="hr-people" style="display:table;"><thead><tr><th>Person</th><th>Done in Xero?</th><th></th></tr></thead><tbody>${w4.map((p) => `<tr><td><b>${esc(p.name)}</b> ${p.is_example ? EX : ""}</td><td>${p.done ? `<span class="pill pill-ok">Done</span> <span class="small muted">${esc(when(p.done_at))}${p.done_by_self === false ? " · by " + esc(p.done_by_name) : ""}</span>` : `<span class="pill pill-warn">Not yet</span>`}</td><td><button class="btn btn-outline btn-sm" data-w4="${p.user_id}" data-on="${p.done ? 0 : 1}">${p.done ? "Undo" : "Mark done"}</button></td></tr>`).join("")}</tbody></table></div>` : `<p class="muted">No employees yet.</p>`)}
    ${card("Clock-in alerts &amp; Pay link", "Both are set in Settings.", `<p class="small" style="margin:0;">Unsigned clock-in alerts: <b>${s.clockin_alert ? "On" : "Off"}</b> · Pay &amp; tax forms button for staff: <b>${s.pay_portal_enabled ? "Showing" : "Hidden until you turn it on"}</b> · <a href="#settings" data-route="settings" style="text-decoration:underline;">Open Settings</a></p>
      <div class="hr-links"><span class="muted">Official reference forms:</span><a href="${esc(s.irs_w4_url)}" target="_blank" rel="noopener noreferrer">IRS Form W-4 (PDF)</a><a href="${esc(s.mi_w4_url)}" target="_blank" rel="noopener noreferrer">Michigan MI-W4 (PDF)</a></div>
      <div style="margin-top:12px;border-top:1px solid var(--stone-200);padding-top:12px;"><b class="small">Try the alert (example data)</b><div class="small muted">While Square is in example mode, this pretends the person clocked in. The alert only fires if they have unsigned required documents.</div>
        <div class="row-actions" style="margin-top:8px;"><select class="input-control" id="simUser" style="max-width:240px;">${w4.map((p) => `<option value="${p.user_id}">${esc(p.name)}${p.is_example ? " (example)" : ""}</option>`).join("")}</select><button class="btn btn-outline btn-sm" id="simBtn" type="button">Simulate a clock-in</button></div></div>`)}
    ${card("Handbook review notes (owners only)", `Wage and sick-time numbers checked against official Michigan sources on ${esc(fmtDate(ov.review_notes.checked_on, { month: "long", day: "numeric", year: "numeric" }))}. Your wording was not changed.`, `<ul class="hr-review" style="list-style:none;padding:0;margin:0;">${reviewHtml}</ul>
      <div class="hr-owner-note" style="margin:10px 0 0;"><b>Attorney review</b>${esc((await api("/api/hr/docs/" + (ov.docs.find((d) => d.kind === "handbook") || {}).id)).content.owner_disclaimer || "").replace(/\n\n/g, "<br><br>")}</div>`)}`;

  const refresh = () => mountHr(view);
  const draw = await mountHrAlerts(view.querySelector("#hrTop"), { onChange: () => {} });

  view.addEventListener("change", (e) => { const l = e.target.closest(".hr-assign label"); if (l) l.classList.toggle("is-on", e.target.checked); });
  view.querySelectorAll("[data-edit]").forEach((b) => b.addEventListener("click", () => { view.querySelector(`[data-editor="${b.dataset.edit}"]`).hidden = false; }));
  view.querySelectorAll("[data-cancel]").forEach((b) => b.addEventListener("click", () => { view.querySelector(`[data-editor="${b.dataset.cancel}"]`).hidden = true; }));
  view.querySelectorAll("[data-save]").forEach((b) => b.addEventListener("click", async () => {
    const id = b.dataset.save, ed = view.querySelector(`[data-editor="${id}"]`);
    const body = { targets: readAssign(ed) };
    const req = ed.querySelector("[data-req]"); if (req) body.requirement = req.value;
    try { await api(`/api/hr/admin/docs/${id}`, { method: "PUT", body }); toast("Saved."); refreshHrBadge(); await refresh(); } catch (e) { toast(e.message); }
  }));
  view.querySelectorAll("[data-archive]").forEach((b) => b.addEventListener("click", async () => {
    if (b.dataset.on === "0" && !confirm("Archive this document? Staff stop seeing it, and it no longer locks anyone out. Signed records are kept.")) return;
    try { await api(`/api/hr/admin/docs/${b.dataset.archive}`, { method: "PUT", body: { active: b.dataset.on === "1" } }); await refresh(); } catch (e) { toast(e.message); }
  }));
  view.querySelectorAll("[data-w4]").forEach((b) => b.addEventListener("click", async () => {
    try { await api(`/api/hr/admin/onboarding/${b.dataset.w4}/w4`, { method: "POST", body: { done: b.dataset.on === "1" } }); await refresh(); } catch (e) { toast(e.message); }
  }));
  view.querySelectorAll("[data-counter]").forEach((b) => b.addEventListener("click", () => countersignSheet(b.dataset.counter, b.dataset.who, me, async () => { refreshHrBadge(); await refresh(); })));
  view.querySelector("#simBtn").addEventListener("click", async () => {
    try {
      const r = await api("/api/hr/admin/example-clockin", { method: "POST", body: { user_id: Number(view.querySelector("#simUser").value) } });
      toast(r.alerted ? "Alert sent (example)." : ({ all_signed: "No alert: they've signed everything.", manager: "No alert: managers are exempt.", off: "Alerts are turned off in Settings.", no_login: "Link that login to a Square name first." })[r.reason] || "No alert.");
      await draw(); refreshHrBadge();
    } catch (e) { toast(e.message); }
  });
  view.querySelector("#hrUpload").addEventListener("submit", async (e) => {
    e.preventDefault();
    const f = e.currentTarget, err = f.querySelector("[data-error]"); err.hidden = true;
    const file = f.file.files[0];
    if (!file) return;
    if (file.size > ov.max_pdf_bytes) { err.textContent = `That PDF is ${(file.size / 1e6).toFixed(1)} MB. The limit is ${(ov.max_pdf_bytes / 1e6).toFixed(1)} MB.`; err.hidden = false; return; }
    const targets = readAssign(f);
    if (!targets.length) { err.textContent = "Choose who gets it."; err.hidden = false; return; }
    const btn = f.querySelector("[type=submit]"); btn.disabled = true;
    try {
      const b64 = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(",")[1]); r.onerror = () => rej(new Error("Couldn't read that file.")); r.readAsDataURL(file); });
      await api("/api/hr/admin/docs", { method: "POST", body: { title: f.title.value, description: f.description.value, requirement: f.requirement.value, filename: file.name, file_b64: b64, targets } });
      toast("Uploaded and sent."); refreshHrBadge(); await refresh();
    } catch (ex) { err.textContent = ex.message; err.hidden = false; btn.disabled = false; }
  });
}

function countersignSheet(sigId, who, me, done) {
  const wrap = document.createElement("div");
  wrap.className = "sheet";
  wrap.innerHTML = `<button class="sheet-backdrop" type="button" aria-label="Close" data-close></button>
    <form class="sheet-panel" role="dialog" aria-modal="true" aria-labelledby="csTitle" novalidate>
      <h2 class="sheet-title" id="csTitle">Countersign ${esc(who)}'s acknowledgment</h2>
      <p class="card-subtitle">You're confirming you received their signed Handbook Acknowledgment.</p>
      <label class="filter-field" style="margin-top:12px;"><span>Your full name (typed)</span><input class="input-control" name="typed_name" value="${esc(me.name)}" maxlength="80" /></label>
      <label class="hr-check" style="margin-top:10px;"><input type="checkbox" name="esign" /><span>I agree to sign this electronically. My typed name has the same effect as my handwritten signature.</span></label>
      <p class="error-text" data-error hidden></p>
      <div class="sheet-actions"><button class="btn btn-outline" type="button" data-close>Cancel</button><span class="spacer"></span><button class="btn btn-primary" type="submit">Countersign</button></div>
    </form>`;
  document.body.appendChild(wrap);
  const close = () => wrap.remove();
  wrap.addEventListener("click", (e) => { if (e.target.closest("[data-close]")) close(); });
  wrap.querySelector("form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const f = e.currentTarget, err = f.querySelector("[data-error]"); err.hidden = true;
    try { await api(`/api/hr/admin/signatures/${sigId}/countersign`, { method: "POST", body: { typed_name: f.typed_name.value, esign: f.esign.checked } }); close(); toast("Countersigned."); await done(); }
    catch (ex) { err.textContent = ex.message; err.hidden = false; }
  });
  wrap.querySelector("input").focus();
}
