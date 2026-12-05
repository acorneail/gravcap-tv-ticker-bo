import { api, esc, fmtDate, fmtShift, hours, localHHMM, toast, statusPill, requestSummary, REQUEST_LABELS, signOut, TZ } from "./common.js";
import { securityCardHtml, startTotpOnly } from "./security-setup.js";
import { createPasskey, passkeyAbortMessage } from "./webauthn.js";

const view = document.getElementById("empView");
let data = null;

document.getElementById("signOutBtn").addEventListener("click", signOut);

function dayKey(iso) { return new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(new Date(iso)); }

async function load() {
  const me = await api("/api/me");
  if (!me.user) { location.href = "/login.html"; return; }
  if (me.user.role === "admin") document.getElementById("adminLink").hidden = false;
  data = await api("/api/me/schedule");
  data.user = me.user;
  try { data.security = await api("/api/auth/passkeys"); } catch { data.security = null; }
  render();
}

function render() {
  if (!data.linked) {
    view.innerHTML = `<div class="emp-user-row"><div><div class="emp-user-name">${esc(data.user.name)}</div></div></div>
      <div class="empty-state"><strong>Your login isn't linked to the Square schedule yet.</strong>Ask your manager to link you on the Staff &amp; Schedules screen.</div>`;
    return;
  }
  const today = dayKey(new Date().toISOString());
  const pendingByShift = new Map(data.requests.filter((r) => r.status === "pending").map((r) => [r.shift_id, r]));
  const example = data.member?.is_example || data.shifts.some((s) => s.is_example);
  const cards = data.shifts.map((s) => {
    const isToday = dayKey(s.start_at) === today;
    const pending = pendingByShift.get(s.id);
    const started = new Date(s.start_at) <= new Date();
    return `<article class="shift-card${isToday ? " is-today" : ""}">
      <div class="shift-card-kicker">${isToday ? "Today · " : ""}${esc(fmtDate(s.start_at, { weekday: "long", month: "short", day: "numeric" }))}</div>
      <div class="shift-card-when">${esc(fmtShift(s.start_at, s.end_at))}</div>
      ${s.edited_at ? `<div class="emp-updated" title="Your manager changed this shift">Updated by your manager · ${esc(new Date(String(s.edited_at).replace(" ", "T") + "Z").toLocaleDateString("en-US", { timeZone: TZ, month: "short", day: "numeric" }))}</div>` : ""}
      <div class="shift-card-meta">${esc(s.job_title || data.member?.job_title || "Shift")} · ${hours(s.start_at, s.end_at)} hours · Eastern</div>
      <div class="shift-card-actions">
        ${pending ? `${statusPill("pending")}<span class="small muted">${esc(requestSummary(pending))}</span>`
          : started ? `<span class="small muted">In progress</span>`
          : `<button class="btn btn-outline btn-sm" type="button" data-request="${esc(s.id)}">Request change</button>`}
      </div>
    </article>`;
  }).join("");
  const reqs = data.requests.map((r) => `<div class="req-item">
      <div class="req-item-head"><div><strong>${esc(REQUEST_LABELS[r.request_type])}</strong> · ${esc(fmtDate(r.shift_start_at))} ${esc(fmtShift(r.shift_start_at, r.shift_end_at))}</div>${statusPill(r.status)}</div>
      <div class="muted small">${esc(requestSummary(r))}${r.note ? ` · “${esc(r.note)}”` : ""}</div>
      ${r.admin_note ? `<div class="small" style="margin-top:4px;"><strong>Manager:</strong> ${esc(r.admin_note)}</div>` : ""}
      ${r.status === "pending" ? `<div class="shift-card-actions"><button class="btn btn-danger btn-sm" type="button" data-cancel="${r.id}">Cancel request</button></div>` : ""}
    </div>`).join("");
  view.innerHTML = `
    <div class="emp-user-row">
      <div><div class="emp-user-name">${esc(data.member?.name || data.user.name)}</div><div class="emp-user-role">${esc(data.member?.job_title || "")}</div></div>
      <span class="sync-badge">Synced from Square</span>
    </div>
    <p class="emp-lead">Only your upcoming shifts are shown. Tap <strong>Request change</strong> to ask for a day off, different hours, or a swap. Times are Eastern.</p>
    ${example ? `<span class="example-badge" style="margin-bottom:12px;">Example data</span>` : ""}
    <div class="emp-shift-list">${cards || `<div class="empty-state"><strong>No upcoming shifts</strong>Nothing is scheduled for you in the next 4 weeks.</div>`}</div>
    <div class="section-title">My requests</div>
    <div class="req-list">${reqs || `<p class="small muted">You haven't sent any requests.</p>`}</div>
    <div class="section-title">Sign-in security (optional)</div>
    <div class="card" id="empSecurity">${data.security ? securityCardHtml(data.security) : `<p class="small muted">Sign in again to manage passkeys.</p>`}</div>`;
  bindEmpSecurity();
}

function bindEmpSecurity() {
  const el = document.getElementById("empSecurity");
  if (!el) return;
  el.querySelector("[data-add-pk]")?.addEventListener("click", async (e) => {
    const btn = e.currentTarget; btn.disabled = true; btn.textContent = "Waiting for Touch ID or Face ID…";
    try {
      const started = await api("/api/auth/passkey/register/options", { method: "POST", body: {} });
      const cred = await createPasskey(started.options);
      await api("/api/auth/passkey/register", { method: "POST", body: { ticket: started.ticket, credential: cred } });
      toast("Passkey saved. You can use it the next time you sign in.");
      load();
    } catch (ex) { toast(passkeyAbortMessage(ex)); btn.disabled = false; btn.textContent = "Add Touch ID / Face ID"; }
  });
  el.querySelectorAll("[data-del-pk]").forEach((b) => b.addEventListener("click", async () => {
    if (!confirm("Remove this passkey?")) return;
    try { await api(`/api/auth/passkeys/${b.dataset.delPk}`, { method: "DELETE" }); load(); } catch (ex) { toast(ex.message); }
  }));
  el.querySelectorAll("[data-rename-pk]").forEach((b) => b.addEventListener("click", async () => {
    const name = prompt("Name this passkey", b.dataset.name || "");
    if (!name) return;
    try { await api(`/api/auth/passkeys/${b.dataset.renamePk}`, { method: "POST", body: { name } }); load(); } catch (ex) { toast(ex.message); }
  }));
  el.querySelector("[data-add-totp]")?.addEventListener("click", () => {
    const wrap = document.createElement("div"); wrap.className = "sheet";
    wrap.innerHTML = `<button class="sheet-backdrop" type="button" data-close></button><div class="sheet-panel" id="totpSheet"></div>`;
    document.body.appendChild(wrap);
    wrap.addEventListener("click", (e) => { if (e.target.closest("[data-close]")) wrap.remove(); });
    startTotpOnly(wrap.querySelector("#totpSheet"), { role: "employee", name: data.user?.name, onDone: () => { wrap.remove(); toast("Authenticator app is on."); load(); } });
  });
  el.querySelector("[data-new-codes]")?.addEventListener("click", async () => {
    if (!confirm("Create new backup codes? Your old codes will stop working.")) return;
    try {
      const r = await api("/api/auth/recovery/new", { method: "POST" });
      el.insertAdjacentHTML("beforeend", `<div class="info-banner" style="margin-top:12px;"><strong>Save these backup codes now.</strong><ol class="backup-codes">${r.recovery_codes.map((c) => `<li><code>${esc(c)}</code></li>`).join("")}</ol></div>`);
    } catch (ex) { toast(ex.message); }
  });
}

view.addEventListener("click", async (e) => {
  const req = e.target.closest("[data-request]");
  if (req) return openSheet(data.shifts.find((s) => s.id === req.dataset.request));
  const cancel = e.target.closest("[data-cancel]");
  if (cancel) {
    cancel.disabled = true;
    try { await api(`/api/me/requests/${cancel.dataset.cancel}/cancel`, { method: "POST" }); toast("Request cancelled."); await load(); }
    catch (ex) { toast(ex.message); cancel.disabled = false; }
  }
});

function openSheet(shift) {
  const wrap = document.createElement("div");
  wrap.className = "sheet";
  wrap.innerHTML = `
    <button class="sheet-backdrop" type="button" aria-label="Close" data-close></button>
    <form class="sheet-panel" role="dialog" aria-modal="true" aria-labelledby="sheetTitle" novalidate>
      <h2 class="sheet-title" id="sheetTitle">Request a change</h2>
      <p class="card-subtitle">${esc(fmtDate(shift.start_at, { weekday: "long", month: "long", day: "numeric" }))} · ${esc(fmtShift(shift.start_at, shift.end_at))}</p>
      <div class="choice-list" role="radiogroup" aria-label="Type of change">
        ${[["day_off", "Day off", "Ask to be taken off this shift."], ["different_hours", "Different hours", "Suggest a new start and end time."], ["swap", "Swap with a coworker", "Ask to trade this shift with someone."]]
          .map(([v, t, d], i) => `<label class="choice${i === 0 ? " selected" : ""}"><input type="radio" name="request_type" value="${v}" ${i === 0 ? "checked" : ""} /><span><span class="choice-title">${t}</span><span class="choice-desc">${d}</span></span></label>`).join("")}
      </div>
      <div class="form-grid cols-2" data-for="different_hours" hidden>
        <label class="filter-field"><span>New start</span><input class="input-control" type="time" name="proposed_start" value="${localHHMM(shift.start_at)}" /></label>
        <label class="filter-field"><span>New end</span><input class="input-control" type="time" name="proposed_end" value="${localHHMM(shift.end_at)}" /></label>
      </div>
      <label class="filter-field" data-for="swap" hidden><span>Swap with</span>
        <select class="input-control" name="swap_team_member_id"><option value="">Choose a coworker</option>
          ${data.coworkers.map((c) => `<option value="${esc(c.id)}">${esc(c.name)}${c.job_title ? ` · ${esc(c.job_title)}` : ""}</option>`).join("")}
        </select></label>
      <label class="filter-field" style="margin-top:10px;"><span>Note for your manager (optional)</span>
        <textarea class="input-control" name="note" maxlength="500" placeholder="e.g. Family in town for the holiday"></textarea></label>
      <p class="error-text" data-error hidden></p>
      <div class="row-actions" style="margin-top:14px; justify-content:flex-end;">
        <button class="btn btn-outline" type="button" data-close>Cancel</button>
        <button class="btn btn-primary" type="submit">Send request</button>
      </div>
    </form>`;
  document.body.appendChild(wrap);
  const form = wrap.querySelector("form");
  const sync = () => {
    const type = form.request_type.value;
    wrap.querySelectorAll(".choice").forEach((c) => c.classList.toggle("selected", c.querySelector("input").checked));
    wrap.querySelectorAll("[data-for]").forEach((el) => { el.hidden = el.dataset.for !== type; });
  };
  const close = () => wrap.remove();
  wrap.addEventListener("change", sync);
  wrap.addEventListener("click", (e) => { if (e.target.closest("[data-close]")) close(); });
  document.addEventListener("keydown", function onKey(e) { if (e.key === "Escape") { close(); document.removeEventListener("keydown", onKey); } });
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const err = form.querySelector("[data-error]");
    err.hidden = true;
    const type = form.request_type.value;
    const body = { shift_id: shift.id, request_type: type, note: form.note.value };
    if (type === "different_hours") { body.proposed_start = form.proposed_start.value; body.proposed_end = form.proposed_end.value; }
    if (type === "swap") body.swap_team_member_id = form.swap_team_member_id.value;
    const btn = form.querySelector("[type=submit]");
    btn.disabled = true;
    try { await api("/api/me/requests", { method: "POST", body }); close(); toast("Request sent to your manager."); await load(); }
    catch (ex) { err.textContent = ex.message; err.hidden = false; btn.disabled = false; }
  });
  sync();
  form.querySelector("input").focus();
}

load().catch((e) => { view.innerHTML = `<p class="error-text">${esc(e.message)}</p>`; });
