// Back office: Stations. Owner/admin only, except "Your iPad PIN", which every manager uses to set their own PIN.
//  - Station iPads: enroll the Manager iPad and the Prep iPad with a one-time code or QR code, new code, turn off, remove.
//  - Manager access: who can sign in on the Manager iPad (owners always can) and whether they've set a PIN.
//  - Shelves & items, shelf tags (Code 128) to print, vendors, expected deliveries, and count differences with cost.
import { api, esc, toast, signOut, fmtDate, fmtTime, money } from "./common.js";
import { code128Svg } from "./shared/code128.js";

const view = document.getElementById("view"), tabsEl = document.getElementById("tabs");
document.getElementById("signOutBtn").addEventListener("click", signOut);
const TABS = [["tasks", "Tasks & side work"], ["ipads", "Station iPads"], ["access", "Manager access"], ["shelves", "Shelves & items"], ["tags", "Shelf tags"], ["vendors", "Vendors & deliveries"], ["counts", "Counts"], ["pin", "Your iPad PIN"]];
const when = (iso) => (iso ? `${fmtDate(iso, { month: "short", day: "numeric" })}, ${fmtTime(iso)}` : "never");
const STATUS = { waiting: ["pill-warn", "Waiting to be set up"], code_expired: ["pill-alert", "Code expired"], paired: ["pill-ok", "Enrolled"], revoked: ["pill-neutral", "Turned off"] };
const KIND = { manager: "Manager iPad", prep: "Prep iPad" };
const sampleTag = (name) => (/\(sample\)/i.test(name || "") ? ` <span class="pill pill-warn sa-sample">Sample</span>` : "");
let me = null, isAdmin = false, isManager = false, tab = "tasks";
const myTabs = () => (isAdmin ? TABS : isManager ? TABS.filter(([k]) => k === "tasks" || k === "pin") : []);
const pairings = new Map();   // device id -> pairing (shown once, until reload)

function card(title, sub, body, right = "") {
  return `<section class="card sa-card"><div class="card-header"><div><h2 class="card-title">${title}</h2>${sub ? `<p class="card-subtitle">${sub}</p>` : ""}</div>${right ? `<div class="row-actions">${right}</div>` : ""}</div>${body}</section>`;
}
function dialog(html, { wide = false } = {}) {
  const d = document.createElement("div");
  d.className = "sa-modal";
  d.innerHTML = `<div class="sa-modal-box${wide ? " is-wide" : ""}" role="dialog" aria-modal="true">${html}</div>`;
  document.body.appendChild(d);
  d.addEventListener("click", (e) => { if (e.target === d || e.target.closest("[data-x]")) d.remove(); });
  return d;
}
const errIn = (d, e) => { const x = d.querySelector("[data-err]"); if (x) { x.hidden = false; x.textContent = e.message; } else toast(e.message); };

async function boot() {
  me = await api("/api/me");
  if (!me.user) { location.href = "/login.html"; return; }
  isAdmin = me.user.role === "admin";
  document.getElementById("previewLink").hidden = !isAdmin;   // owners only (the /preview pages check again on the server)
  document.getElementById("eyebrow").textContent = isAdmin ? "GRAVCAP BREWING · OWNER" : "GRAVCAP BREWING";
  if (!isAdmin) {
    document.getElementById("homeLink").href = "/my-schedule.html"; document.getElementById("homeLink").textContent = "My schedule";
    try { isManager = !!(await api("/api/stations/me")).manager; } catch { isManager = false; }
    if (!isManager) { tab = "pin"; return draw(); }
  }
  tabsEl.hidden = false;
  const want = location.hash.replace("#", "");
  if (myTabs().some(([k]) => k === want)) tab = want;
  draw();
}
window.addEventListener("hashchange", () => { const t = location.hash.replace("#", ""); if (myTabs().some(([k]) => k === t)) { tab = t; draw(); } });

async function draw() {
  if (myTabs().length) tabsEl.innerHTML = myTabs().map(([k, l]) => `<a href="#${k}" class="${k === tab ? "is-on" : ""}">${l}</a>`).join("");
  view.innerHTML = `<p class="muted">Loading…</p>`;
  try { await ({ tasks: drawTasks, ipads: drawIpads, access: drawAccess, shelves: drawShelves, tags: drawTags, vendors: drawVendors, counts: drawCounts, pin: drawPin })[tab](); }
  catch (e) { view.innerHTML = card("Couldn't load this", "", `<p class="error-text">${esc(e.message)}</p>`); }
}

// ---------------- Station iPads ----------------
async function drawIpads() {
  const { devices } = await api("/api/devices");
  const mine = devices.filter((d) => d.kind === "manager" || d.kind === "prep");
  const row = (d) => {
    const [cls, label] = STATUS[d.status] || ["pill-neutral", d.status];
    const p = pairings.get(d.id);
    return `<div class="dev-row${d.status === "revoked" ? " is-revoked" : ""}">
      <div><div class="dev-name">${esc(d.name)} <span class="pill ${cls}">${label}</span></div>
        <div class="dev-meta">${esc(KIND[d.kind])} · opens ${esc(d.screen)} · ${d.status === "paired" ? `enrolled ${esc(when(d.paired_at))} · last used ${esc(when(d.last_seen_at))}` : d.status === "revoked" ? `turned off ${esc(when(d.revoked_at))}` : d.status === "waiting" ? `code good until ${esc(when(d.code_expires_at))}` : "make a new code to enroll it"}</div></div>
      <div class="dev-actions">${d.status !== "revoked" ? `<button class="btn btn-outline btn-sm" data-code="${d.id}">${d.status === "paired" ? "Enroll a replacement iPad" : "New set-up code"}</button><button class="btn btn-danger btn-sm" data-revoke="${d.id}" data-name="${esc(d.name)}">Turn off</button>` : `<button class="btn btn-outline btn-sm" data-remove="${d.id}">Remove</button>`}</div>
      ${p ? `<div class="dev-pair sa-pair"><div class="sa-qr">${p.qr_svg}</div><div><strong>Set up ${esc(d.name)}</strong> <span class="muted small">(works once · good until ${esc(when(p.expires_at))})</span>
        <ol class="kc-steps"><li>On that iPad, open the Camera and point it at this QR code, then tap the link. <b>Or</b> open Safari, go to <b>${esc(location.origin)}/pair.html</b> and type the code:</li></ol>
        <div class="dev-code" aria-label="Set-up code">${esc(p.code)}</div>
        <ol class="kc-steps" start="2"><li>The iPad opens ${esc(KIND[d.kind])} straight away, and that screen works only on that iPad from then on.</li><li>Tip: in Safari tap Share, then <b>Add to Home Screen</b>, and turn on Guided Access (Settings, Accessibility) to keep it on this screen.</li></ol>
        <button class="btn btn-forest btn-sm" data-copy="${esc(p.url)}">Copy link</button> <button class="btn btn-outline btn-sm" data-copy="${esc(p.code)}">Copy code</button></div></div>` : ""}</div>`;
  };
  view.innerHTML = card("Station iPads", "Each station is a dedicated iPad. Its screen opens only on the iPad you enroll here: phones, computers and other iPads get a “registered iPad only” page, even when signed in.",
    `<div class="sa-enroll"><button class="btn btn-forest" data-enroll="manager">+ Enroll a Manager iPad</button><button class="btn btn-forest" data-enroll="prep">+ Enroll a Prep iPad</button></div>
     <div class="dev-list">${mine.map(row).join("") || `<div class="empty-state"><strong>No station iPads yet</strong>Enroll the Manager iPad and the Prep iPad. You'll get a one-time code and a QR code to open on that iPad.</div>`}</div>
     <p class="muted small sa-gap">Kitchen, server and brew iPads are on Staff &amp; Schedules.</p>`);
}

// ---------------- Manager access ----------------
async function drawAccess() {
  const { people } = await api("/api/stations/access");
  view.innerHTML = card("Who can sign in on the Manager iPad", "Owners always can. Give the manager role to anyone else who runs shifts. Each person signs in with their name and their own PIN, which they set themselves (Stations, Your iPad PIN). The Manager iPad has schedules, approvals, receiving, counts and HR, and no sales, costs, payroll or bank details.",
    `<table class="data-table sa-table"><thead><tr><th>Person</th><th>Manager iPad</th><th>PIN</th><th></th></tr></thead><tbody>${people.map((p) => `<tr>
      <td><b>${esc(p.name)}</b><div class="muted small">${p.role === "admin" ? "Owner / admin" : "Staff"}</div></td>
      <td>${p.always ? `<span class="pill pill-forest">Always (owner)</span>` : `<label class="sa-switch"><input type="checkbox" data-mgr="${p.id}" ${p.manager ? "checked" : ""} /><span>${p.manager ? "Manager role" : "No access"}</span></label>`}</td>
      <td>${p.has_pin ? `<span class="pill pill-ok">PIN set</span>` : p.manager ? `<span class="pill pill-warn">Needs to set a PIN</span>` : `<span class="muted small">—</span>`}</td>
      <td>${p.has_pin && p.id !== me.user.id ? `<button class="btn btn-outline btn-sm" data-clearpin="${p.id}" data-name="${esc(p.name)}">Reset PIN</button>` : ""}</td></tr>`).join("")}</tbody></table>
    <p class="muted small sa-gap">The PIN is the same one the Brew iPad uses. Nobody can see a PIN; resetting it makes the person set a new one. Five wrong tries lock that person out for 5 minutes. The Manager iPad locks after 10 minutes without a tap and signs out after 12 hours.</p>`);
}

// ---------------- Your iPad PIN ----------------
async function drawPin() {
  const st = await api("/api/me/brew-pin");
  if (!st.eligible) { view.innerHTML = card("Your iPad PIN", "", `<p>You don't need an iPad PIN. The owner gives the manager role (or the Brewer group) to people who sign in on the Manager or Brew iPad.</p>`); return; }
  view.innerHTML = card("Your iPad PIN", `${st.has_pin ? `Your PIN is set (changed ${esc(when(st.set_at))}).` : "You haven't set a PIN yet."} You use it with your name on the Manager iPad${me.user.role === "admin" ? "" : " (and the Brew iPad, if you brew)"}. Only you can set it; nobody can see it.`,
    `<form class="sa-pinform" data-pinform autocomplete="off"><label class="pa-f"><span>${st.has_pin ? "New PIN" : "PIN"} (4 to 6 digits)</span><input class="input-control" type="password" inputmode="numeric" pattern="[0-9]*" maxlength="6" data-p1 autocomplete="new-password" /></label>
      <label class="pa-f"><span>Type it again</span><input class="input-control" type="password" inputmode="numeric" pattern="[0-9]*" maxlength="6" data-p2 autocomplete="new-password" /></label>
      <button class="btn btn-forest" type="submit">${st.has_pin ? "Change PIN" : "Set PIN"}</button></form><p class="error-text" data-err hidden></p>`);
}

// ---------------- Shelves & items ----------------
let locData = null;
async function drawShelves() {
  locData = await api("/api/inventory/locations");
  const { locations, items } = locData;
  const locName = (id) => (locations.find((l) => l.id === id) || {}).name || "—";
  const anySample = locations.some((l) => /\(sample\)/i.test(l.name)) || items.some((i) => /\(sample\)/i.test(i.name));
  view.innerHTML = `${card("Sample data", "Until your real shelves, liquor and beer are set up, the Manager iPad runs on clearly marked samples. Everything sample says “(sample)”: rename it to your real shelf or item, or turn it off.",
      `<button class="btn btn-forest" data-samples>${anySample ? "Reload any missing samples" : "Load sample shelves, items, vendors and deliveries"}</button>`)}
    ${card("Shelves", "Each shelf gets a barcode tag. Bar shelves list the liquor and beer expected on them; food storage counts the prep batches kept there.",
      `<table class="data-table sa-table"><thead><tr><th>Shelf</th><th>Tag</th><th>Kind</th><th>Expected items</th><th>Last counted</th><th></th></tr></thead><tbody>${locations.map((l) => `<tr class="${l.active ? "" : "is-off"}">
        <td><b>${esc(l.name)}</b>${sampleTag(l.name)}${l.active ? "" : ` <span class="pill pill-neutral">Off</span>`}${l.note ? `<div class="muted small">${esc(l.note)}</div>` : ""}</td><td><code>${esc(l.code)}</code></td><td>${l.kind === "bar" ? "Bar" : "Food"}</td>
        <td>${l.kind === "bar" ? (l.items.length ? esc(l.items.map((i) => `${i.name}${i.par ? ` (par ${i.par})` : ""}`).join(", ")) : `<span class="muted">none yet</span>`) : `<span class="muted">prep batches stored here</span>`}</td>
        <td>${l.last_count_at ? esc(when(l.last_count_at)) : `<span class="muted">never</span>`}</td><td><button class="btn btn-outline btn-sm" data-editloc="${l.id}">Edit</button></td></tr>`).join("")}</tbody></table>`,
      `<button class="btn btn-forest btn-sm" data-editloc="new">+ Shelf</button>`)}
    ${card("Bar items", "Liquor, wine and beer that's counted on the shelves. Open bottles and kegs count in tenths. Receiving a delivery line linked to an item adds it to the item's home shelf.",
      `<table class="data-table sa-table"><thead><tr><th>Item</th><th>Category</th><th>Counted as</th><th>Home shelf</th><th></th></tr></thead><tbody>${items.map((i) => `<tr class="${i.active ? "" : "is-off"}">
        <td><b>${esc(i.name)}</b>${sampleTag(i.name)}${i.active ? "" : ` <span class="pill pill-neutral">Off</span>`}</td><td>${esc(i.category)}</td><td>${esc(i.unit)}${i.partial ? " · tenths" : " · whole"}</td><td>${esc(locName(i.home_location_id))}</td>
        <td><button class="btn btn-outline btn-sm" data-edititem="${i.id}">Edit</button></td></tr>`).join("") || `<tr><td colspan="5" class="muted">No items yet.</td></tr>`}</tbody></table>`,
      `<button class="btn btn-forest btn-sm" data-edititem="new">+ Item</button>`)}`;
}
function editLocation(id) {
  const l = id === "new" ? { name: "", kind: "bar", note: "", active: true, items: [] } : locData.locations.find((x) => x.id === +id);
  const rows = (l.items || []).map((i) => ({ item_id: i.item_id, par: i.par }));
  const d = dialog(`<h2>${id === "new" ? "New shelf" : `Edit ${esc(l.name)}`}</h2>
    <div class="pa-grid2"><label class="pa-f"><span>Name</span><input class="input-control" data-n value="${esc(l.name)}" maxlength="60" placeholder="Liquor shelf A" /></label>
      <label class="pa-f"><span>Kind</span><select class="input-control" data-k ${id === "new" ? "" : "disabled"}><option value="bar" ${l.kind === "bar" ? "selected" : ""}>Bar (liquor, beer, wine)</option><option value="food" ${l.kind === "food" ? "selected" : ""}>Food storage</option></select></label></div>
    <label class="pa-f"><span>Note (optional)</span><input class="input-control" data-note value="${esc(l.note || "")}" maxlength="200" /></label>
    <label class="pa-check"><input type="checkbox" data-active ${l.active ? "checked" : ""} /> Active (shows on the Manager iPad)</label>
    <div data-itemsbox ${l.kind === "bar" ? "" : "hidden"}><h3 class="sa-h3">Expected on this shelf</h3><div data-rows></div>
      <div class="sa-addrow"><select class="input-control" data-additem><option value="">+ Add an item…</option>${locData.items.filter((i) => i.active).map((i) => `<option value="${i.id}">${esc(i.name)}</option>`).join("")}</select></div></div>
    <p class="error-text" data-err hidden></p>
    <div class="sa-foot"><button class="btn btn-outline" data-x>Cancel</button><button class="btn btn-forest" data-save>Save</button></div>`, { wide: true });
  const paintRows = () => { d.querySelector("[data-rows]").innerHTML = rows.map((r, n) => { const it = locData.items.find((i) => i.id === r.item_id) || { name: "?" }; return `<div class="sa-irow"><span>${esc(it.name)}</span><label>Par <input class="input-control" type="number" min="0" step="0.1" data-par="${n}" value="${r.par ?? 0}" /></label><button class="btn btn-outline btn-sm" data-rmrow="${n}">Remove</button></div>`; }).join("") || `<p class="muted small">No items yet.</p>`; };
  paintRows();
  d.querySelector("[data-k]").addEventListener("change", (e) => { d.querySelector("[data-itemsbox]").hidden = e.target.value !== "bar"; });
  d.querySelector("[data-additem]").addEventListener("change", (e) => { const v = +e.target.value; if (v && !rows.some((r) => r.item_id === v)) rows.push({ item_id: v, par: 0 }); e.target.value = ""; paintRows(); });
  d.addEventListener("input", (e) => { if (e.target.dataset.par !== undefined) rows[+e.target.dataset.par].par = e.target.value; });
  d.addEventListener("click", async (e) => {
    const rm = e.target.closest("[data-rmrow]"); if (rm) { rows.splice(+rm.dataset.rmrow, 1); paintRows(); return; }
    if (!e.target.closest("[data-save]")) return;
    const body = { name: d.querySelector("[data-n]").value, kind: d.querySelector("[data-k]").value, note: d.querySelector("[data-note]").value, active: d.querySelector("[data-active]").checked, items: rows.map((r) => ({ item_id: r.item_id, par: Number(r.par) || 0 })) };
    try { await api(id === "new" ? "/api/inventory/locations" : `/api/inventory/locations/${id}`, { method: id === "new" ? "POST" : "PUT", body }); d.remove(); toast("Saved."); drawShelves(); } catch (err) { errIn(d, err); }
  });
}
function editItem(id) {
  const i = id === "new" ? { name: "", category: "Liquor", unit: "bottle", partial: true, home_location_id: null, active: true } : locData.items.find((x) => x.id === +id);
  const bars = locData.locations.filter((l) => l.kind === "bar");
  const d = dialog(`<h2>${id === "new" ? "New item" : `Edit ${esc(i.name)}`}</h2>
    <label class="pa-f"><span>Name</span><input class="input-control" data-n value="${esc(i.name)}" maxlength="80" placeholder="Tito's vodka (1 L)" /></label>
    <div class="pa-grid2"><label class="pa-f"><span>Category</span><input class="input-control" data-c value="${esc(i.category || "")}" maxlength="30" list="saCats" /></label><datalist id="saCats"><option>Liquor</option><option>Wine</option><option>Beer</option><option>Keg</option><option>Mixers</option></datalist>
      <label class="pa-f"><span>Counted as</span><select class="input-control" data-u>${locData.units.map((u) => `<option ${u === i.unit ? "selected" : ""}>${u}</option>`).join("")}</select></label>
      <label class="pa-f"><span>Home shelf</span><select class="input-control" data-h><option value="">None</option>${bars.map((l) => `<option value="${l.id}" ${l.id === i.home_location_id ? "selected" : ""}>${esc(l.name)}</option>`).join("")}</select></label>
      ${id === "new" ? `<label class="pa-f"><span>Par on that shelf</span><input class="input-control" type="number" min="0" step="0.1" data-par value="0" /></label>` : ""}</div>
    <label class="pa-check"><input type="checkbox" data-p ${i.partial ? "checked" : ""} /> Count open ones in tenths (bottles, kegs)</label>
    <label class="pa-check"><input type="checkbox" data-a ${i.active ? "checked" : ""} /> Active</label>
    <p class="error-text" data-err hidden></p><div class="sa-foot"><button class="btn btn-outline" data-x>Cancel</button><button class="btn btn-forest" data-save>Save</button></div>`);
  d.addEventListener("click", async (e) => {
    if (!e.target.closest("[data-save]")) return;
    const body = { name: d.querySelector("[data-n]").value, category: d.querySelector("[data-c]").value, unit: d.querySelector("[data-u]").value, partial: d.querySelector("[data-p]").checked, home_location_id: +d.querySelector("[data-h]").value || null, active: d.querySelector("[data-a]").checked, par: d.querySelector("[data-par]") ? d.querySelector("[data-par]").value : undefined, product_id: i.product_id || null };
    try { await api(id === "new" ? "/api/inventory/items" : `/api/inventory/items/${id}`, { method: id === "new" ? "POST" : "PUT", body }); d.remove(); toast("Saved."); drawShelves(); } catch (err) { errIn(d, err); }
  });
}

// ---------------- Shelf tags ----------------
let tagSize = "label";
async function drawTags() {
  locData = await api("/api/inventory/locations");
  const locs = locData.locations.filter((l) => l.active);
  view.innerHTML = card("Print shelf tags", "Stick a tag on each shelf. Scanning it on the Manager iPad opens that shelf's count sheet with what's expected there. Bar tags list the expected items; you can reprint any time after changing a shelf.",
    `<div class="sa-tagbar"><label class="pa-check"><input type="checkbox" data-all checked /> All shelves</label>
      <label class="pa-f sa-inline"><span>Print on</span><select class="input-control" data-size><option value="label" ${tagSize === "label" ? "selected" : ""}>Label printer, 62 mm (Brother DK-4205)</option><option value="sheet" ${tagSize === "sheet" ? "selected" : ""}>Letter paper, 6 per sheet</option></select></label>
      <button class="btn btn-forest" data-print>Print selected tags</button></div>
    <div class="sa-tags">${locs.map((l) => `<label class="sa-tagpick"><input type="checkbox" data-tag="${l.id}" checked /><div class="sa-tag">${tagHtml(l)}</div></label>`).join("") || `<p class="muted">No shelves yet. Add them under Shelves &amp; items.</p>`}</div>`);
}
function tagHtml(l) {
  const list = l.kind === "bar" ? l.items.slice(0, 8) : [];
  return `<div class="sa-tag-top"><b>${esc(l.name)}</b><small>GRAVCAP · ${l.kind === "bar" ? "BAR SHELF" : "FOOD STORAGE"}</small></div>
    <div class="sa-tag-code">${code128Svg(l.code, { height: 54, module: 2 })}<span>${esc(l.code)}</span></div>
    ${list.length ? `<ul class="sa-tag-items">${list.map((i) => `<li>${esc(i.name.replace(/\s*\(sample\)/i, ""))}${i.par ? ` · par ${i.par}` : ""}</li>`).join("")}${l.items.length > 8 ? `<li>+${l.items.length - 8} more</li>` : ""}</ul>` : `<p class="sa-tag-note">${l.kind === "bar" ? "Scan to count" : "Scan to count the prep batches stored here"}</p>`}
    <p class="sa-tag-foot">Scan with the Manager iPad to count${/\(sample\)/i.test(l.name) ? " · SAMPLE" : ""}</p>`;
}
function printTags() {
  const ids = [...view.querySelectorAll("[data-tag]:checked")].map((x) => +x.dataset.tag);
  const locs = locData.locations.filter((l) => ids.includes(l.id));
  if (!locs.length) return toast("Pick at least one shelf.");
  const area = document.getElementById("tagPrint");
  area.className = `sa-print is-${tagSize}`;
  area.innerHTML = locs.map((l) => `<div class="sa-tag sa-ptag">${tagHtml(l)}</div>`).join("");
  let st = document.getElementById("saPage");
  if (!st) { st = document.createElement("style"); st.id = "saPage"; document.head.appendChild(st); }
  st.textContent = tagSize === "label" ? "@page { size: 62mm 100mm; margin: 0; }" : "@page { size: letter; margin: 0.4in; }";
  setTimeout(() => window.print(), 50);
}

// ---------------- Vendors & deliveries ----------------
async function drawVendors() {
  const [{ vendors, kinds }, ship] = await Promise.all([api("/api/stations/vendors"), api("/api/receiving")]);
  view._vendors = vendors; view._kinds = kinds;
  view.innerHTML = `${card("Vendors", "The Manager iPad picks from this list when it adds an expected delivery. Samples say “(sample)”: rename them to your real distributors or delete them.",
      `<table class="data-table sa-table"><thead><tr><th>Vendor</th><th>For</th><th>Contact</th><th></th></tr></thead><tbody>${vendors.map((v) => `<tr class="${v.active ? "" : "is-off"}"><td><b>${esc(v.name)}</b>${sampleTag(v.name)}${v.active ? "" : ` <span class="pill pill-neutral">Off</span>`}${v.note ? `<div class="muted small">${esc(v.note)}</div>` : ""}</td><td>${esc(v.kind)}</td><td>${esc([v.contact, v.phone].filter(Boolean).join(" · ") || "—")}</td>
        <td class="sa-nowrap"><button class="btn btn-outline btn-sm" data-editv="${v.id}">Edit</button> <button class="btn btn-danger btn-sm" data-delv="${v.id}" data-name="${esc(v.name)}">Delete</button></td></tr>`).join("") || `<tr><td colspan="4" class="muted">No vendors yet. Add yours, or load the samples under Shelves &amp; items.</td></tr>`}</tbody></table>`,
      `<button class="btn btn-forest btn-sm" data-editv="new">+ Vendor</button>`)}
    ${card("Expected deliveries", "Managers check each line off on the Manager iPad when it arrives.",
      `${ship.open.length ? `<table class="data-table sa-table"><thead><tr><th>From</th><th>Expected</th><th>Lines</th><th>Status</th><th></th></tr></thead><tbody>${ship.open.map((s) => `<tr><td><b>${esc(s.vendor)}</b>${s.reference ? `<div class="muted small">${esc(s.reference)}</div>` : ""}</td><td>${esc(s.expected_date)}</td><td>${s.checked} of ${s.lines} checked${s.issues ? ` · ${s.issues} issue${s.issues === 1 ? "" : "s"}` : ""}</td><td>${s.status === "receiving" ? `<span class="pill pill-warn">Checking in</span>` : `<span class="pill pill-neutral">Expected</span>`}</td><td><button class="btn btn-danger btn-sm" data-cancelship="${s.id}">Cancel</button></td></tr>`).join("")}</tbody></table>` : `<p class="muted">None expected.</p>`}
       ${ship.history.length ? `<h3 class="sa-h3">Recently received</h3><ul class="sa-hist">${ship.history.slice(0, 10).map((s) => `<li><b>${esc(s.vendor)}</b> · ${s.status === "canceled" ? "canceled" : `received ${esc(when(s.completed_at))} by ${esc(s.received_by_name || "")}`} · ${s.lines} lines${s.issues ? ` · ${s.issues} issue${s.issues === 1 ? "" : "s"}` : ""}</li>`).join("")}</ul>` : ""}`)}`;
}
function editVendor(id) {
  const v = id === "new" ? { name: "", kind: "bar", contact: "", phone: "", note: "", active: true } : view._vendors.find((x) => x.id === +id);
  const d = dialog(`<h2>${id === "new" ? "New vendor" : `Edit ${esc(v.name)}`}</h2>
    <div class="pa-grid2"><label class="pa-f"><span>Name</span><input class="input-control" data-n value="${esc(v.name)}" maxlength="80" /></label>
      <label class="pa-f"><span>For</span><select class="input-control" data-k>${view._kinds.map((k) => `<option ${k === v.kind ? "selected" : ""}>${k}</option>`).join("")}</select></label>
      <label class="pa-f"><span>Contact</span><input class="input-control" data-c value="${esc(v.contact || "")}" maxlength="80" /></label>
      <label class="pa-f"><span>Phone</span><input class="input-control" data-p value="${esc(v.phone || "")}" maxlength="40" /></label></div>
    <label class="pa-f"><span>Note</span><input class="input-control" data-note value="${esc(v.note || "")}" maxlength="200" /></label>
    <label class="pa-check"><input type="checkbox" data-a ${v.active ? "checked" : ""} /> Active</label>
    <p class="error-text" data-err hidden></p><div class="sa-foot"><button class="btn btn-outline" data-x>Cancel</button><button class="btn btn-forest" data-save>Save</button></div>`);
  d.addEventListener("click", async (e) => {
    if (!e.target.closest("[data-save]")) return;
    const body = { name: d.querySelector("[data-n]").value, kind: d.querySelector("[data-k]").value, contact: d.querySelector("[data-c]").value, phone: d.querySelector("[data-p]").value, note: d.querySelector("[data-note]").value, active: d.querySelector("[data-a]").checked };
    try { await api(id === "new" ? "/api/stations/vendors" : `/api/stations/vendors/${id}`, { method: id === "new" ? "POST" : "PUT", body }); d.remove(); toast("Saved."); drawVendors(); } catch (err) { errIn(d, err); }
  });
}

// ---------------- Counts (owner view: with cost) ----------------
async function drawCounts() {
  const [v, h] = await Promise.all([api("/api/inventory/variance?days=30"), api("/api/inventory/counts")]);
  view.innerHTML = `${card("Count differences, last 30 days", "Owner view: quantities plus bottle cost where an item is linked to a product with a cost. The Manager iPad shows quantities only.",
      v.by_item.length ? `<table class="data-table sa-table"><thead><tr><th>Item</th><th>Short</th><th>Over</th><th>Net</th><th>Net cost</th></tr></thead><tbody>${v.by_item.map((e) => `<tr><td><b>${esc(e.name)}</b> <span class="muted small">${esc(e.unit || "")}</span></td><td>${e.short}</td><td>${e.over}</td><td><b>${e.net > 0 ? "+" : ""}${e.net}</b></td><td>${e.net_cost_cents === null || e.net_cost_cents === undefined ? `<span class="muted">no cost linked</span>` : esc(money(e.net_cost_cents))}</td></tr>`).join("")}</tbody></table>` : `<p class="muted">No differences yet.</p>`)}
    ${card("Recent counts", "", h.counts.length ? `<ul class="sa-hist">${h.counts.slice(0, 20).map((c) => `<li><b>${esc(c.location_name)}</b> · ${esc(when(c.submitted_at))} by ${esc(c.counted_by_name)}${c.station ? ` (${esc(c.station)} iPad)` : ""}${c.short_lines ? ` · ${c.short_lines} short` : ""}${c.over_lines ? ` · ${c.over_lines} over` : ""}</li>`).join("")}</ul>` : `<p class="muted">No counts yet.</p>`)}`;
}

// ---------------- events ----------------
view.addEventListener("click", async (e) => {
  const b = e.target.closest("button, [data-all]");
  if (!b) return;
  try {
    if (b.dataset.enroll) {
      const d = dialog(`<h2>Enroll a ${KIND[b.dataset.enroll]}</h2><label class="pa-f"><span>Name it</span><input class="input-control" data-n value="${b.dataset.enroll === "manager" ? "Manager iPad" : "Prep iPad"}" maxlength="60" /></label><p class="muted small">You'll get a one-time code and QR code, good for 24 hours. Open it on the iPad that will stay at the station.</p><p class="error-text" data-err hidden></p><div class="sa-foot"><button class="btn btn-outline" data-x>Cancel</button><button class="btn btn-forest" data-go>Create code</button></div>`);
      d.addEventListener("click", async (ev) => { if (!ev.target.closest("[data-go]")) return; try { const r = await api("/api/devices", { method: "POST", body: { kind: b.dataset.enroll, name: d.querySelector("[data-n]").value } }); pairings.set(r.device.id, r.pairing); d.remove(); drawIpads(); } catch (err) { errIn(d, err); } });
    }
    else if (b.dataset.code) { const r = await api(`/api/devices/${b.dataset.code}/pair-code`, { method: "POST" }); pairings.set(+b.dataset.code, r.pairing || r); drawIpads(); toast("New set-up code made. The old one no longer works."); }
    else if (b.dataset.revoke) { if (!confirm(`Turn off ${b.dataset.name}? Its screen stops working right away. You can enroll a replacement later.`)) return; await api(`/api/devices/${b.dataset.revoke}/revoke`, { method: "POST" }); pairings.delete(+b.dataset.revoke); drawIpads(); }
    else if (b.dataset.remove) { await api(`/api/devices/${b.dataset.remove}`, { method: "DELETE" }); drawIpads(); }
    else if (b.dataset.copy) { await navigator.clipboard.writeText(b.dataset.copy); toast("Copied."); }
    else if (b.dataset.clearpin) { if (!confirm(`Reset ${b.dataset.name}'s PIN? They'll set a new one before they can sign in.`)) return; await api(`/api/users/${b.dataset.clearpin}/brew-pin`, { method: "DELETE" }); drawAccess(); toast("PIN reset."); }
    else if (b.hasAttribute("data-samples")) { b.disabled = true; b.textContent = "Loading…"; const r = await api("/api/stations/samples", { method: "POST" }); toast(`Samples ready${r.shipments_added ? `, with ${r.shipments_added} sample deliveries` : ""}.`); drawShelves(); }
    else if (b.dataset.editloc) editLocation(b.dataset.editloc);
    else if (b.dataset.edititem) editItem(b.dataset.edititem);
    else if (b.hasAttribute("data-print")) printTags();
    else if (b.dataset.editv) editVendor(b.dataset.editv);
    else if (b.dataset.delv) { if (!confirm(`Delete ${b.dataset.name}? Past deliveries keep the name.`)) return; await api(`/api/stations/vendors/${b.dataset.delv}`, { method: "DELETE" }); drawVendors(); }
    else if (b.dataset.cancelship) { if (!confirm("Cancel this expected delivery?")) return; await api(`/api/receiving/${b.dataset.cancelship}/cancel`, { method: "POST" }); drawVendors(); }
  } catch (err) { toast(err.message); }
});
view.addEventListener("change", async (e) => {
  const t = e.target;
  if (t.dataset.mgr) { try { await api(`/api/stations/access/${t.dataset.mgr}`, { method: "PUT", body: { manager: t.checked } }); toast(t.checked ? "Manager role on. They can set a PIN and sign in." : "Manager role off. Signed out of the Manager iPad."); drawAccess(); } catch (err) { t.checked = !t.checked; toast(err.message); } }
  if (t.hasAttribute("data-all")) view.querySelectorAll("[data-tag]").forEach((x) => { x.checked = t.checked; });
  if (t.hasAttribute("data-size")) tagSize = t.value;
});
view.addEventListener("submit", async (e) => {
  if (!e.target.matches("[data-pinform]")) return;
  e.preventDefault();
  const p1 = e.target.querySelector("[data-p1]").value, p2 = e.target.querySelector("[data-p2]").value;
  const err = view.querySelector("[data-err]");
  if (p1 !== p2) { err.hidden = false; err.textContent = "Those two don't match."; return; }
  try { await api("/api/me/brew-pin", { method: "PUT", body: { pin: p1 } }); toast("PIN saved."); drawPin(); } catch (ex) { err.hidden = false; err.textContent = ex.message; }
});

boot().catch((e) => { view.innerHTML = `<p class="error-text">${esc(e.message)}</p>`; });


// ---------------- Tasks & side work (owner + managers) ----------------
// Prep for cooks (from prep recipes), side work for servers (from the list below), inventory counts for managers (owner only).
const TKIND = { prep: "Prep", side: "Side work", count: "Count" };
const DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
let tday = null, topts = null;
const shortDay = (d) => new Date(d + "T12:00:00Z").toLocaleDateString("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric" });
async function drawTasks() {
  const [board, list, opts, sw] = await Promise.all([api(`/api/tasks/board${tday ? `?date=${tday}` : ""}`), api("/api/tasks/assignments"), api("/api/tasks/options"), isAdmin ? api("/api/side-work") : null]);
  topts = opts; tday = board.date;
  const st = (t) => t.done ? `<span class="pill pill-ok">Done</span><div class="small">${esc(t.done_by)} · ${esc(when(t.done_at))}</div><div class="muted small">${esc(t.how || "")}</div>`
    : t.status === "overdue" ? `<span class="pill pill-alert">Overdue</span><div class="muted small">was due ${esc(shortDay(t.due_date))}</div>`
    : t.kind === "count" ? `<span class="pill pill-warn">${t.progress.done} of ${t.progress.total} counted</span><div class="muted small">due ${esc(shortDay(t.due_date))}</div>` : `<span class="pill pill-neutral">Not done</span>`;
  const rows = board.tasks.map((t) => `<tr class="st-row-${t.status}"><td><b>${esc(t.assignee_name)}</b></td><td><span class="sa-kind k-${t.kind}">${TKIND[t.kind]}</span></td>
    <td><b>${esc(t.title)}</b>${sampleTag(t.title) ? "" : ""}<div class="muted small">${esc(t.shift_label)} · ${esc(t.repeat_label)}${t.detail ? ` · “${esc(t.detail)}”` : ""} · from ${esc(t.assigned_by)}</div>
      ${t.kind === "count" ? `<div class="sa-shelves">${t.shelves.map((s) => `<span class="${s.counted ? "is-done" : ""}">${s.counted ? "✓" : "○"} ${esc(s.name)}${s.counted ? ` · ${esc(s.counted_by)}, ${esc(fmtTime(s.counted_at))}` : ""}</span>`).join("")}</div>` : ""}</td>
    <td>${st(t)}</td>
    <td class="sa-tact"><div>${t.kind !== "count" ? (t.done ? `<button class="btn btn-outline btn-sm" data-tundo="${t.id}" data-date="${t.for_date}">Undo</button>` : `<button class="btn btn-outline btn-sm" data-tdone="${t.id}" data-date="${t.for_date}">Mark done</button>`) : ""}<button class="btn btn-ghost btn-sm" data-trm="${t.id}">Remove</button></div></td></tr>`).join("");
  const todayLbl = board.date === board.today ? "Today" : shortDay(board.date);
  view.innerHTML = card(`Tasks · ${esc(todayLbl)}`, `${board.summary.total ? `${board.summary.done} of ${board.summary.total} done${board.summary.overdue ? ` · <b class="error-text">${board.summary.overdue} overdue</b>` : ""}. ` : ""}Cooks see their list on the Prep iPad after tapping their name; servers on their phone (My Schedule); managers on the Manager iPad. Each check-off records who and when.`,
      board.tasks.length ? `<table class="data-table sa-table sa-tasks"><thead><tr><th>Who</th><th>Type</th><th>Task</th><th>Status</th><th></th></tr></thead><tbody>${rows}</tbody></table>`
        : `<div class="empty-state"><strong>Nothing assigned for ${esc(todayLbl.toLowerCase())}</strong>Assign prep to a cook, side work to a server${opts.can_assign_counts ? ", or an inventory count to a manager (or yourself)" : ""}.</div>`,
      `<button class="btn btn-outline btn-sm" data-tday="-1">‹ Day</button><input type="date" class="input-control sa-date" data-tdate value="${esc(board.date)}" /><button class="btn btn-outline btn-sm" data-tday="1">Day ›</button>${board.date !== board.today ? `<button class="btn btn-outline btn-sm" data-tday="0">Today</button>` : ""}<button class="btn btn-forest" data-tassign>+ Assign a task</button>`)
    + card("Assigned and repeating", "Everything currently handed out. Removing one stops it from now on; past check-offs stay on record.",
      list.assignments.length ? `<table class="data-table sa-table"><thead><tr><th>Who</th><th>Type</th><th>Task</th><th>When</th><th>Assigned by</th><th></th></tr></thead><tbody>${list.assignments.map((a) => `<tr><td>${esc(a.assignee_name)}</td><td><span class="sa-kind k-${a.kind}">${TKIND[a.kind]}</span></td><td>${esc(a.title)}${a.detail ? `<div class="muted small">“${esc(a.detail)}”</div>` : ""}</td><td>${esc(a.repeat === "none" ? `${a.kind === "count" ? "Due " : ""}${shortDay(a.start_date)}` : `${a.repeat_label}, from ${shortDay(a.start_date)}`)}<div class="muted small">${esc(a.shift_label)}</div></td><td class="small">${esc(a.assigned_by_name)}<div class="muted">${esc(when(a.assigned_at))}</div></td><td><button class="btn btn-ghost btn-sm" data-trm="${a.id}">Remove</button></td></tr>`).join("")}</tbody></table>` : `<p class="muted">Nothing yet.</p>`)
    + (sw ? card("Side work list", "What servers (and cooks) can be assigned. Samples say “(sample)”: rename them to your real side work or turn them off.",
      `<table class="data-table sa-table"><thead><tr><th>Side work</th><th>Usually for</th><th>Notes</th><th></th></tr></thead><tbody>${sw.items.map((i) => `<tr class="${i.active ? "" : "is-off"}"><td><b>${esc(i.name)}</b>${sampleTag(i.name)}${i.active ? "" : ` <span class="pill pill-neutral">Off</span>`}</td><td>${esc({ server: "Servers", cook: "Cooks", any: "Anyone" }[i.for_role])}</td><td class="muted small">${esc(i.detail || "")}</td><td><button class="btn btn-outline btn-sm" data-swedit="${i.id}">Edit</button></td></tr>`).join("")}</tbody></table>`,
      `<button class="btn btn-forest btn-sm" data-swedit="new">+ Side work</button>`) : "");
  view._sw = sw ? sw.items : [];
}

function assignDialog() {
  const o = topts;
  let kind = "prep", repeat = "none", part = "any";
  const days = new Set([new Date(tday + "T12:00:00Z").getUTCDay()]);
  const d = dialog(`<h2>Assign a task</h2><div class="sa-seg" data-kinds>${["prep", "side", ...(o.can_assign_counts ? ["count"] : [])].map((k) => `<button type="button" class="btn btn-outline${k === kind ? " is-on" : ""}" data-kind="${k}">${{ prep: "Prep for a cook", side: "Side work for a server", count: "Inventory count" }[k]}</button>`).join("")}</div>
    <div data-body></div><p class="error-text" data-err hidden></p>
    <div class="sa-foot"><button class="btn btn-outline" data-x>Cancel</button><button class="btn btn-forest" data-save>Assign</button></div>`, { wide: true });
  const body = d.querySelector("[data-body]");
  const sel = (f, opts, label) => `<label class="pa-f"><span>${label}</span><select class="input-control" data-f="${f}">${opts}</select></label>`;
  const render = (keep = {}) => {
    const who = kind === "prep" ? o.cooks : kind === "side" ? o.servers : o.managers;
    body.innerHTML = `${sel("assignee_id", who.map((p) => `<option value="${p.id}">${esc(p.name)}${p.id === me.user.id ? " (you)" : ""}</option>`).join(""), kind === "count" ? "Who counts: a manager, or you" : kind === "prep" ? "Cook" : "Server")}
      ${kind === "prep" ? sel("prep_item_id", o.prep_items.map((i) => `<option value="${i.id}">${esc(i.category ? i.category + ": " : "")}${esc(i.name)}</option>`).join(""), "Prep recipe") : ""}
      ${kind === "side" ? sel("side_work_id", o.side_work.map((i) => `<option value="${i.id}">${esc(i.name)}</option>`).join("") + `<option value="">Something else (type it)…</option>`, "Side work") + `<label class="pa-f" data-other hidden><span>Side work</span><input class="input-control" data-f="title" maxlength="80" /></label>` : ""}
      ${kind === "count" ? sel("area", o.areas.map((a, i) => `<option value="${i}">${esc(a.label)}</option>`).join(""), "What to count (an area or one shelf)") : ""}
      <div class="pa-grid2"><label class="pa-f"><span>${kind === "count" ? "Due date" : repeat === "none" ? "Day" : "Starting"}</span><input class="input-control" type="date" data-f="start_date" value="${esc(tday)}" /></label>
        ${repeat !== "none" ? `<label class="pa-f"><span>Until (optional)</span><input class="input-control" type="date" data-f="end_date" /></label>` : ""}</div>
      ${kind !== "count" ? `<div class="pa-f"><span>Part of the shift</span><div class="sa-seg">${Object.entries(o.parts).map(([k, l]) => `<button type="button" class="btn btn-outline btn-sm${k === part ? " is-on" : ""}" data-part="${k}">${esc(l)}</button>`).join("")}</div></div>` : ""}
      <div class="pa-f"><span>Repeat</span><div class="sa-seg">${[["none", "One time"], ...(kind === "count" ? [] : [["daily", "Every day"]]), ["weekly", "Weekly"]].map(([k, l]) => `<button type="button" class="btn btn-outline btn-sm${k === repeat ? " is-on" : ""}" data-rep="${k}">${l}</button>`).join("")}</div>
        ${repeat === "weekly" ? `<div class="sa-seg sa-dow">${DOW.map((x, i) => `<button type="button" class="btn btn-outline btn-sm${days.has(i) ? " is-on" : ""}" data-dow="${i}">${x}</button>`).join("")}</div>` : ""}</div>
      <label class="pa-f"><span>Note (optional)</span><input class="input-control" data-f="detail" maxlength="240" /></label>`;
    for (const [k, v] of Object.entries(keep)) { const el = body.querySelector(`[data-f="${k}"]`); if (el && v) el.value = v; }
  };
  const vals = () => Object.fromEntries([...d.querySelectorAll("[data-f]")].map((x) => [x.dataset.f, x.value]));
  render();
  d.addEventListener("change", (e) => { if (e.target.dataset.f === "side_work_id") d.querySelector("[data-other]").hidden = !!e.target.value; });
  d.addEventListener("click", async (e) => {
    const b = e.target.closest("button"); if (!b) return;
    if (b.dataset.kind) { kind = b.dataset.kind; if (kind === "count" && repeat === "daily") repeat = "none"; d.querySelectorAll("[data-kind]").forEach((x) => x.classList.toggle("is-on", x === b)); render(); }
    else if (b.dataset.part) { part = b.dataset.part; d.querySelectorAll("[data-part]").forEach((x) => x.classList.toggle("is-on", x === b)); }
    else if (b.dataset.rep) { const k = vals(); repeat = b.dataset.rep; render(k); }
    else if (b.dataset.dow !== undefined) { const i = +b.dataset.dow; if (days.has(i) && days.size > 1) days.delete(i); else days.add(i); b.classList.toggle("is-on", days.has(i)); }
    else if (b.hasAttribute("data-save")) {
      const v = vals();
      const p = { kind, assignee_id: +v.assignee_id, start_date: v.start_date, end_date: v.end_date || null, shift_part: part, repeat, repeat_days: [...days], detail: v.detail };
      if (kind === "prep") p.prep_item_id = +v.prep_item_id;
      if (kind === "side") { p.side_work_id = v.side_work_id ? +v.side_work_id : null; p.title = v.title; }
      if (kind === "count") p.location_ids = o.areas[+v.area].ids;
      try { await api("/api/tasks/assign", { method: "POST", body: p }); d.remove(); toast("Assigned."); tday = v.start_date || tday; drawTasks(); } catch (err) { errIn(d, err); }
    }
  });
}

function sideWorkDialog(item) {
  const d = dialog(`<h2>${item ? "Edit side work" : "New side work"}</h2>
    <label class="pa-f"><span>Name</span><input class="input-control" data-f="name" maxlength="80" value="${esc(item ? item.name : "")}" placeholder="Wipe high chairs" /></label>
    <label class="pa-f"><span>Notes for staff (optional)</span><input class="input-control" data-f="detail" maxlength="240" value="${esc(item ? item.detail || "" : "")}" /></label>
    <label class="pa-f"><span>Usually for</span><select class="input-control" data-f="for_role">${[["server", "Servers"], ["cook", "Cooks"], ["any", "Anyone"]].map(([k, l]) => `<option value="${k}" ${item && item.for_role === k ? "selected" : ""}>${l}</option>`).join("")}</select></label>
    ${item ? `<label class="sa-check"><input type="checkbox" data-active ${item.active ? "checked" : ""} /> In use (off hides it from the assign list)</label>` : ""}
    <p class="error-text" data-err hidden></p>
    <div class="sa-foot">${item ? `<button class="btn btn-danger" data-del>Delete</button>` : ""}<span class="sa-sp"></span><button class="btn btn-outline" data-x>Cancel</button><button class="btn btn-forest" data-save>Save</button></div>`);
  d.addEventListener("click", async (e) => {
    const b = e.target.closest("button"); if (!b) return;
    try {
      if (b.hasAttribute("data-save")) {
        const v = Object.fromEntries([...d.querySelectorAll("[data-f]")].map((x) => [x.dataset.f, x.value]));
        if (item) v.active = d.querySelector("[data-active]").checked;
        await api(item ? `/api/side-work/${item.id}` : "/api/side-work", { method: item ? "PUT" : "POST", body: v }); d.remove(); toast("Saved."); drawTasks();
      }
      if (b.hasAttribute("data-del")) { const r = await api(`/api/side-work/${item.id}`, { method: "DELETE" }); d.remove(); toast(r.kept ? "Turned off (it's on past task records)." : "Deleted."); drawTasks(); }
    } catch (err) { errIn(d, err); }
  });
}

view.addEventListener("click", async (e) => {
  if (tab !== "tasks") return;
  const b = e.target.closest("button"); if (!b) return;
  try {
    if (b.dataset.tday !== undefined) { const n = +b.dataset.tday; if (!n) tday = null; else { const x = new Date(tday + "T12:00:00Z"); x.setUTCDate(x.getUTCDate() + n); tday = x.toISOString().slice(0, 10); } return drawTasks(); }
    if (b.hasAttribute("data-tassign")) return assignDialog();
    if (b.dataset.tdone || b.dataset.tundo) { await api(`/api/tasks/assign/${b.dataset.tdone || b.dataset.tundo}/done`, { method: "POST", body: { for_date: b.dataset.date, undo: !!b.dataset.tundo } }); return drawTasks(); }
    if (b.dataset.trm) { if (!confirm("Remove this task? It comes off their list from now on.")) return; await api(`/api/tasks/assign/${b.dataset.trm}`, { method: "DELETE" }); toast("Removed."); return drawTasks(); }
    if (b.dataset.swedit) return sideWorkDialog(b.dataset.swedit === "new" ? null : view._sw.find((i) => i.id === +b.dataset.swedit));
  } catch (err) { toast(err.message); }
});
view.addEventListener("change", (e) => { if (tab === "tasks" && e.target.matches("[data-tdate]") && e.target.value) { tday = e.target.value; drawTasks(); } });
