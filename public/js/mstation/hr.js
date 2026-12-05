// Manager iPad: HR records. Contact and emergency info, position and hire date, notes / write-ups / commendations,
// certifications (food handler, TIPS…) with expiry, and where each person is on their HR documents.
// Pay rates, tax forms' contents and bank details are never shown here.
import { SCREENS, mapi, post, put, del, fail, modal, confirmBox, view, toast, esc, dtShort, initial } from "./core.js";

const KIND = { note: "Note", writeup: "Write-up", commendation: "Commendation" };
const DOC = { sent: "Not opened", viewed: "Opened, not signed", signed: "Signed", countersigned: "Signed + countersigned", read: "Read" };
let people = null, person = null, q = "";
const dateText = (d) => (d ? new Date(d + "T12:00:00Z").toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "numeric", year: "numeric" }) : "—");
const soon = (d) => d && Date.parse(d + "T23:59:59Z") - Date.now() < 30 * 86400e3;

SCREENS.hr = async ([id]) => {
  if (id) { person = await mapi(`/hr/people/${+id}`); return drawPerson(); }
  people = (await mapi("/hr/people")).people; drawList();
};

function drawList() {
  const shown = people.filter((p) => !q || p.name.toLowerCase().includes(q));
  view.innerHTML = `<div class="ms-head"><h1>HR</h1><input class="st-input ms-search" type="search" placeholder="Find a person" value="${esc(q)}" data-hrq aria-label="Find a person" /></div>
    <p class="st-sum">${people.length} people. Records, notes and certifications. Pay and bank details stay in the owner's back office.</p>
    <div class="st-grid ms-people">${shown.map((p) => `<button class="st-card ms-person" type="button" data-person="${p.id}">
      <span class="ms-avatar">${initial(p.name)}</span><b>${esc(p.name)}</b>
      <span>${esc(p.position || (p.role === "admin" ? "Owner / manager" : "Staff"))}${p.groups && p.groups.length ? ` · ${esc(p.groups.join(", "))}` : ""}</span>
      <span class="ms-tags">${p.docs_unsigned ? `<i class="warn">${p.docs_unsigned} doc${p.docs_unsigned === 1 ? "" : "s"} to sign</i>` : ""}${p.certs_expiring ? `<i class="bad">${p.certs_expiring} cert${p.certs_expiring === 1 ? "" : "s"} expiring</i>` : ""}${!p.docs_unsigned && !p.certs_expiring ? `<i class="ok">Up to date</i>` : ""}</span></button>`).join("") || `<p class="st-dim">Nobody matches.</p>`}</div>`;
}

function drawPerson() {
  const { person: u, profile: pr, notes, certs, docs, onboarding } = person;
  view.innerHTML = `<div class="ms-head"><a class="k-btn" href="#hr">← People</a><h1>${esc(u.name)}</h1>${u.disabled ? `<span class="ms-pill">Inactive</span>` : ""}</div>
    <p class="st-sum">${esc(pr.position || (u.role === "admin" ? "Owner / manager" : "Staff"))}${pr.hire_date ? ` · hired ${esc(dateText(pr.hire_date))}` : ""} · ${esc(u.email || "")}</p>
    <div class="ms-hrgrid">
      <section class="ms-panel"><div class="ms-panel-h"><h2>Profile</h2><button class="k-btn" type="button" data-edit>Edit</button></div>
        <dl class="ms-dl"><dt>Phone</dt><dd>${esc(pr.phone || "—")}</dd><dt>Position</dt><dd>${esc(pr.position || "—")}</dd><dt>Hire date</dt><dd>${esc(dateText(pr.hire_date))}</dd><dt>Birthday</dt><dd>${esc(dateText(pr.birthday))}</dd>
          <dt>Emergency contact</dt><dd>${esc(pr.emergency_name || "—")}${pr.emergency_phone ? ` · ${esc(pr.emergency_phone)}` : ""}</dd>${pr.notes ? `<dt>Notes</dt><dd>${esc(pr.notes)}</dd>` : ""}</dl>
        ${pr.updated_at ? `<p class="st-dim ms-small">Updated ${esc(dtShort(pr.updated_at))} by ${esc(pr.updated_by_name || "")}</p>` : ""}</section>
      <section class="ms-panel"><div class="ms-panel-h"><h2>Certifications</h2><button class="k-btn" type="button" data-addcert>+ Add</button></div>
        ${certs.length ? `<ul class="ms-certs">${certs.map((c) => `<li class="${c.expires_on && Date.parse(c.expires_on + "T23:59:59Z") < Date.now() ? "bad" : soon(c.expires_on) ? "warn" : ""}"><div><b>${esc(c.name)}</b><span>${c.number ? `#${esc(c.number)} · ` : ""}${c.expires_on ? `expires ${esc(dateText(c.expires_on))}` : "no expiry"}</span></div><button class="st-link" type="button" data-rmcert="${c.id}">Remove</button></li>`).join("")}</ul>` : `<p class="st-dim">None on file.</p>`}</section>
      <section class="ms-panel"><div class="ms-panel-h"><h2>HR documents</h2></div>
        ${docs.length ? `<ul class="ms-docs">${docs.map((d) => `<li class="is-${esc(d.status)}"><b>${esc(d.title)}</b><span>${esc(DOC[d.status] || d.status_label || d.status)}</span></li>`).join("")}</ul>` : `<p class="st-dim">No documents assigned.</p>`}
        ${onboarding ? `<p class="ms-small ${onboarding.done ? "" : "st-err"}">${onboarding.done ? "W-4 and MI-W4 marked done" : "W-4 and MI-W4 not done yet"} (the forms themselves stay with the owner)</p>` : ""}</section>
      <section class="ms-panel ms-span2"><div class="ms-panel-h"><h2>Notes, write-ups and commendations</h2><button class="k-btn" type="button" data-addnote>+ Add</button></div>
        ${notes.length ? `<ul class="ms-notes">${notes.map((n) => `<li class="is-${esc(n.kind)}"><span class="ms-pill">${esc(KIND[n.kind] || n.kind)}</span><div><b>${esc(n.title)}</b>${n.body ? `<p>${esc(n.body)}</p>` : ""}<small>${esc(n.created_by_name)} · ${esc(dtShort(n.created_at))}</small></div></li>`).join("")}</ul>` : `<p class="st-dim">Nothing yet.</p>`}</section>
    </div>`;
}

function formModal(title, fields, onSave) {
  const m = modal(`<h2>${esc(title)}</h2><div class="ms-grid2">${fields.map((f) => `<label class="st-f${f.wide ? " ms-span2" : ""}">${esc(f.label)}${f.type === "select" ? `<select class="st-input" data-f="${f.k}">${f.options.map(([v, l]) => `<option value="${esc(v)}" ${v === f.v ? "selected" : ""}>${esc(l)}</option>`).join("")}</select>` : f.type === "area" ? `<textarea class="st-input ms-area" data-f="${f.k}" maxlength="${f.max || 2000}">${esc(f.v || "")}</textarea>` : `<input class="st-input" data-f="${f.k}" type="${f.type || "text"}" value="${esc(f.v || "")}" maxlength="${f.max || 120}" />`}</label>`).join("")}</div>
    <p class="st-err" data-err hidden></p><div class="st-modal-foot"><button class="k-btn" type="button" data-x>Cancel</button><button class="k-btn primary" type="button" data-save>Save</button></div>`, { wide: true });
  m.addEventListener("click", async (e) => {
    if (!e.target.closest("[data-save]")) return;
    const body = {}; m.querySelectorAll("[data-f]").forEach((x) => { body[x.dataset.f] = x.value; });
    try { person = await onSave(body); m.remove(); drawPerson(); toast("Saved."); }
    catch (err) { if (!err.quiet) { const x = m.querySelector("[data-err]"); x.hidden = false; x.textContent = err.message; } }
  });
}

view.addEventListener("input", (e) => { if (e.target.matches("[data-hrq]")) { q = e.target.value.toLowerCase().trim(); const pos = e.target.selectionStart; drawList(); const i = view.querySelector("[data-hrq]"); i.focus(); i.setSelectionRange(pos, pos); } });
view.addEventListener("click", async (e) => {
  if (location.hash.split("/")[0] !== "#hr") return;
  const b = e.target.closest("[data-person], [data-edit], [data-addcert], [data-rmcert], [data-addnote]");
  if (!b) return;
  const id = person && person.person.id;
  try {
    if (b.dataset.person) location.hash = `#hr/${b.dataset.person}`;
    else if (b.hasAttribute("data-edit")) { const p = person.profile; formModal(`Profile: ${person.person.name}`, [
      { k: "phone", label: "Phone", v: p.phone, type: "tel", max: 40 }, { k: "position", label: "Position", v: p.position, max: 60 },
      { k: "hire_date", label: "Hire date", v: p.hire_date, type: "date" }, { k: "birthday", label: "Birthday", v: p.birthday, type: "date" },
      { k: "emergency_name", label: "Emergency contact", v: p.emergency_name, max: 80 }, { k: "emergency_phone", label: "Emergency phone", v: p.emergency_phone, type: "tel", max: 40 },
      { k: "notes", label: "Notes", v: p.notes, type: "area", wide: true, max: 1000 }], (body) => put(`/hr/people/${id}/profile`, body)); }
    else if (b.hasAttribute("data-addcert")) formModal("Add a certification", [
      { k: "name", label: "Certification", v: "", max: 80 }, { k: "number", label: "Number (optional)", v: "", max: 40 },
      { k: "issued_on", label: "Issued", type: "date" }, { k: "expires_on", label: "Expires", type: "date" }], (body) => post(`/hr/people/${id}/certs`, body));
    else if (b.dataset.rmcert) { if (!(await confirmBox("Remove this certification?", "", "Remove", { danger: true }))) return; person = await del(`/hr/certs/${b.dataset.rmcert}`); drawPerson(); }
    else if (b.hasAttribute("data-addnote")) formModal(`Add to ${person.person.name}'s file`, [
      { k: "kind", label: "Type", type: "select", v: "note", options: Object.entries(KIND) }, { k: "title", label: "Title", v: "", max: 120 },
      { k: "body", label: "Details", type: "area", wide: true, max: 4000 }], (body) => post(`/hr/people/${id}/notes`, body));
  } catch (err) { fail(err); }
});
