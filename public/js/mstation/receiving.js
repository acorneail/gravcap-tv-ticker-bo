// Manager iPad: expected deliveries. On arrival, check each line off (OK, short, damaged or substituted, with a note
// or photo), then complete it. Lines linked to an inventory item add to that item's home shelf, so the next shelf
// count expects them.
import { SCREENS, mapi, post, fail, modal, confirmBox, view, toast, esc, dtShort, qty, units, todayIso, CHECK_SVG } from "./core.js";

const ST = { ok: "OK", short: "Short", damaged: "Damaged", substituted: "Substituted" };
const UNITS = ["case", "bottle", "keg", "can", "each", "bag", "lb", "box"];
let list = null, cur = null, inv = null;
const dateText = (d) => new Date(d + "T12:00:00Z").toLocaleDateString("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric" });

SCREENS.receiving = async ([id]) => {
  if (id) { cur = await mapi(`/receiving/${id}`); inv = inv || await mapi("/locations"); return drawOne(); }
  cur = null; list = await mapi("/receiving"); drawList();
};

function drawList() {
  const card = (s) => `<button class="st-card ms-ship${s.status === "receiving" ? " is-running" : ""}" type="button" data-open="${s.id}">
    <b>${esc(s.vendor)}</b><span>${s.status === "receiving" ? "Checking in now" : `Expected ${esc(dateText(s.expected_date))}`}${s.reference ? ` · ${esc(s.reference)}` : ""}</span>
    <span class="ms-progress"><i style="width:${s.lines ? Math.round((s.checked / s.lines) * 100) : 0}%"></i></span>
    <span>${s.checked} of ${s.lines} lines checked${s.issues ? ` · <em>${s.issues} issue${s.issues === 1 ? "" : "s"}</em>` : ""}</span></button>`;
  view.innerHTML = `<div class="ms-head"><h1>Receiving</h1><button class="k-btn primary" type="button" data-new>+ Expected delivery</button></div>
    <h2 class="st-h">Expected and arriving (${list.open.length})</h2>
    ${list.open.length ? `<div class="st-grid">${list.open.map(card).join("")}</div>` : `<div class="ms-empty"><b>No deliveries expected</b><span>Add one when an order is placed, or the owner adds them in the back office.</span></div>`}
    <h2 class="st-h">Recently received</h2>
    ${list.history.length ? `<div class="ms-list">${list.history.slice(0, 15).map((s) => `<button class="ms-row ms-row-btn" type="button" data-open="${s.id}"><div class="ms-row-main"><b>${esc(s.vendor)}</b><span>${s.status === "canceled" ? "Canceled" : `Received ${esc(dtShort(s.completed_at))} by ${esc(s.received_by_name || "")}`} · ${s.lines} lines${s.issues ? ` · ${s.issues} issue${s.issues === 1 ? "" : "s"}` : ""}</span></div><span class="ms-chev">›</span></button>`).join("")}</div>` : `<p class="st-dim">Nothing received yet.</p>`}`;
}

function drawOne() {
  const s = cur.shipment, items = cur.items;
  const open = s.status === "expected" || s.status === "receiving";
  const done = items.filter((i) => i.status !== "pending").length;
  const homeOf = (id) => { const it = inv.items.find((x) => x.id === id); const loc = it && inv.locations.find((l) => l.id === it.home_location_id); return loc ? loc.name : null; };
  view.innerHTML = `<div class="ms-head"><a class="k-btn" href="#receiving">← Deliveries</a><h1>${esc(s.vendor)}</h1></div>
    <p class="st-sum">${open ? `Expected ${esc(dateText(s.expected_date))}` : s.status === "canceled" ? "Canceled" : `Received ${esc(dtShort(s.completed_at))} by ${esc(s.received_by_name || "")}`}${s.reference ? ` · Ref ${esc(s.reference)}` : ""}${s.note ? ` · ${esc(s.note)}` : ""}</p>
    ${open ? `<div class="ms-progress ms-progress-lg"><i style="width:${items.length ? Math.round((done / items.length) * 100) : 0}%"></i></div><p class="st-dim ms-p"><b>${done} of ${items.length}</b> lines checked. Tap <b>OK</b> when a line arrived right, or <b>Problem</b> for short, damaged or substituted.</p>` : ""}
    <ul class="ms-lines">${items.map((i) => {
      const home = i.inv_item_id ? homeOf(i.inv_item_id) : null;
      const checked = i.status !== "pending";
      return `<li class="ms-line${checked ? ` is-${i.status}` : ""}">
        ${open && !checked ? `<button class="ms-check" type="button" data-ok="${i.id}" aria-label="${esc(i.name)} arrived OK"><span>${CHECK_SVG}</span>OK</button>` : `<span class="ms-check is-done" aria-hidden="true"><span>${i.status === "ok" ? CHECK_SVG : "!"}</span>${ST[i.status] || ""}</span>`}
        <div class="ms-line-main"><b>${esc(i.name)}</b>
          <span>Expected ${esc(units(i.qty_expected, i.unit))}${home ? ` · goes to ${esc(home)}${i.units_per > 1 ? ` (${qty(i.units_per)} per ${esc(i.unit)})` : ""}` : ""}</span>
          ${checked ? `<span class="ms-line-res">${i.status === "ok" ? `Received ${qty(i.qty_received)}` : i.status === "substituted" ? `Got ${esc(i.substitute_name)} instead · ${qty(i.qty_received)} received` : `${qty(i.qty_received)} of ${qty(i.qty_expected)} good`}${i.note ? ` · “${esc(i.note)}”` : ""} · ${esc(i.checked_by_name || "")} ${esc(dtShort(i.checked_at))}</span>` : ""}
          ${i.photo_id ? `<button class="ms-thumb" type="button" data-photo="${i.photo_id}"><img src="/api/mstation/photos/${i.photo_id}" alt="Photo of ${esc(i.name)}" /></button>` : ""}</div>
        <div class="ms-line-act">${open ? (checked ? `<button class="st-link" type="button" data-undo="${i.id}">Undo</button>` : `<button class="k-btn" type="button" data-prob="${i.id}">Problem…</button>`) : ""}</div></li>`;
    }).join("")}</ul>
    ${open ? `<div class="st-actions"><button class="k-btn good st-big" type="button" data-complete ${done === items.length ? "" : "disabled"}>${done === items.length ? "Complete delivery" : `Check ${items.length - done} more to finish`}</button></div>` : s.completion_note ? `<p class="ms-quote">“${esc(s.completion_note)}”</p>` : ""}`;
}

async function photoData(file) {
  const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = URL.createObjectURL(file); });
  const scale = Math.min(1, 1280 / Math.max(img.width, img.height));
  const c = document.createElement("canvas"); c.width = Math.round(img.width * scale); c.height = Math.round(img.height * scale);
  c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
  for (const q of [0.72, 0.6, 0.45]) { const d = c.toDataURL("image/jpeg", q); if (d.length * 0.75 < 650_000) return d; }
  throw new Error("That photo is too large.");
}

function problem(item) {
  let status = "short", photo = null;
  const m = modal(`<h2>Problem with ${esc(item.name)}</h2><p class="st-dim ms-p">Expected ${esc(units(item.qty_expected, item.unit))}.</p>
    <div class="ms-seg" role="radiogroup">${["short", "damaged", "substituted"].map((k) => `<button type="button" class="ms-segb${k === status ? " is-on" : ""}" data-st="${k}" role="radio" aria-checked="${k === status}">${ST[k]}</button>`).join("")}</div>
    <label class="st-f" data-subrow hidden>What came instead<input class="st-input" data-sub maxlength="120" /></label>
    <label class="st-f"><span data-qlabel>How many came</span><input class="st-input" type="number" inputmode="decimal" min="0" step="any" data-q value="" /></label>
    <label class="st-f">Note<input class="st-input" data-note maxlength="300" placeholder="Broken bottle, wrong size…" /></label>
    <div class="ms-photo"><label class="k-btn"><input type="file" accept="image/*" capture="environment" data-file hidden />Take a photo</label><img data-prev alt="" hidden /></div>
    <p class="st-dim ms-p" data-need hidden>Damaged or substituted needs a note or a photo, so the vendor credit is easy.</p>
    <p class="st-err" data-err hidden></p>
    <div class="st-modal-foot"><button class="k-btn" type="button" data-x>Cancel</button><button class="k-btn primary" type="button" data-save>Save line</button></div>`);
  const paint = () => {
    m.querySelectorAll("[data-st]").forEach((b) => { b.classList.toggle("is-on", b.dataset.st === status); b.setAttribute("aria-checked", b.dataset.st === status); });
    m.querySelector("[data-subrow]").hidden = status !== "substituted";
    m.querySelector("[data-qlabel]").textContent = status === "short" ? "How many came" : status === "damaged" ? "How many are good" : "How many came";
    m.querySelector("[data-need]").hidden = status === "short";
  };
  paint();
  m.querySelector("[data-file]").addEventListener("change", async (e) => {
    try { photo = await photoData(e.target.files[0]); const p = m.querySelector("[data-prev]"); p.src = photo; p.hidden = false; } catch (err) { fail(err); }
  });
  m.addEventListener("click", async (e) => {
    const sb = e.target.closest("[data-st]"); if (sb) { status = sb.dataset.st; paint(); return; }
    if (!e.target.closest("[data-save]")) return;
    try {
      cur = await post(`/receiving/${cur.shipment.id}/items/${item.id}`, { status, qty_received: m.querySelector("[data-q]").value, substitute_name: m.querySelector("[data-sub]").value, note: m.querySelector("[data-note]").value, photo });
      m.remove(); drawOne();
    } catch (err) { if (!err.quiet) { const x = m.querySelector("[data-err]"); x.hidden = false; x.textContent = err.message; } }
  });
}

async function newDelivery() {
  const [v, locs] = await Promise.all([mapi("/vendors"), inv ? Promise.resolve(inv) : mapi("/locations")]);
  inv = locs;
  const itemOpts = inv.items.filter((i) => i.active).map((i) => `<option value="${esc(i.name)}"></option>`).join("");
  const lineRow = () => `<div class="ms-nl"><input class="st-input" data-ln placeholder="Item" list="msInvItems" /><input class="st-input" type="number" inputmode="decimal" min="0" step="any" data-lq placeholder="Qty" /><select class="st-input" data-lu>${UNITS.map((u) => `<option>${u}</option>`).join("")}</select><input class="st-input" type="number" inputmode="numeric" min="1" step="1" data-lp placeholder="Per" title="How many shelf units per (for example 12 bottles per case)" /><button class="st-link" type="button" data-rm aria-label="Remove line">✕</button></div>`;
  const m = modal(`<h2>Expected delivery</h2>
    <div class="ms-grid2"><label class="st-f">From<select class="st-input" data-v>${v.vendors.map((x) => `<option>${esc(x.name)}</option>`).join("")}<option value="">Another vendor…</option></select></label>
      <label class="st-f">Expected<input class="st-input" type="date" data-d value="${todayIso()}" /></label></div>
    <label class="st-f" data-vo-row hidden>Vendor name<input class="st-input" data-vo maxlength="80" /></label>
    <label class="st-f">Order or invoice number (optional)<input class="st-input" data-r maxlength="60" /></label>
    <h3 class="ms-h3">Lines</h3><p class="st-dim ms-p">Pick an item from the list to add it to that item's shelf when received. “Per” is how many shelf units come in one (for example 12 bottles per case).</p>
    <datalist id="msInvItems">${itemOpts}</datalist>
    <div data-lines>${lineRow()}${lineRow()}${lineRow()}</div><button class="k-btn" type="button" data-more>+ Line</button>
    <p class="st-err" data-err hidden></p>
    <div class="st-modal-foot"><button class="k-btn" type="button" data-x>Cancel</button><button class="k-btn primary" type="button" data-save>Save delivery</button></div>`, { wide: true });
  m.querySelector("[data-v]").addEventListener("change", (e) => { m.querySelector("[data-vo-row]").hidden = e.target.value !== ""; });
  m.addEventListener("click", async (e) => {
    if (e.target.closest("[data-more]")) { m.querySelector("[data-lines]").insertAdjacentHTML("beforeend", lineRow()); return; }
    if (e.target.closest("[data-rm]")) { e.target.closest(".ms-nl").remove(); return; }
    if (!e.target.closest("[data-save]")) return;
    const items = [...m.querySelectorAll(".ms-nl")].map((r) => {
      const name = r.querySelector("[data-ln]").value.trim(); const it = inv.items.find((i) => i.name === name);
      return { name, qty: r.querySelector("[data-lq]").value || 0, unit: r.querySelector("[data-lu]").value, inv_item_id: it ? it.id : null, units_per: r.querySelector("[data-lp]").value || 1 };
    }).filter((x) => x.name);
    try {
      const s = await post("/receiving", { vendor: m.querySelector("[data-v]").value || m.querySelector("[data-vo]").value, expected_date: m.querySelector("[data-d]").value, reference: m.querySelector("[data-r]").value, items });
      m.remove(); location.hash = `#receiving/${s.shipment.id}`;
    } catch (err) { if (!err.quiet) { const x = m.querySelector("[data-err]"); x.hidden = false; x.textContent = err.message; } }
  });
}

view.addEventListener("click", async (e) => {
  if (location.hash.split("/")[0] !== "#receiving") return;
  const b = e.target.closest("[data-open], [data-new], [data-ok], [data-prob], [data-undo], [data-complete], [data-photo]");
  if (!b) return;
  try {
    if (b.dataset.open) location.hash = `#receiving/${b.dataset.open}`;
    else if (b.hasAttribute("data-new")) await newDelivery();
    else if (b.dataset.ok) { b.disabled = true; cur = await post(`/receiving/${cur.shipment.id}/items/${b.dataset.ok}`, { status: "ok" }); drawOne(); }
    else if (b.dataset.prob) problem(cur.items.find((i) => i.id === +b.dataset.prob));
    else if (b.dataset.undo) { cur = await post(`/receiving/${cur.shipment.id}/items/${b.dataset.undo}`, { undo: true }); drawOne(); }
    else if (b.dataset.photo) modal(`<img class="ms-bigphoto" src="/api/mstation/photos/${+b.dataset.photo}" alt="" /><div class="st-modal-foot"><button class="k-btn" type="button" data-x>Close</button></div>`, { wide: true });
    else if (b.hasAttribute("data-complete")) {
      const issues = cur.items.filter((i) => i.status !== "ok").length;
      if (!(await confirmBox("Complete this delivery?", `${cur.items.length} lines${issues ? `, ${issues} with a problem` : ", all OK"}. Linked items are added to their shelves.`, "Complete"))) return;
      const r = await post(`/receiving/${cur.shipment.id}/complete`, {});
      toast(`Received. ${r.inventory_lines} line${r.inventory_lines === 1 ? "" : "s"} added to shelf counts.`);
      cur = r; drawOne();
    }
  } catch (err) { b.disabled = false; fail(err); }
});
