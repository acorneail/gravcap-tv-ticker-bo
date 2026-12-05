// Manager iPad: shelf counts and food labels. Scanning a shelf tag opens that shelf's count sheet with what's expected
// there (last count + deliveries since). Scanning a food label shows the batch: what it is, who prepped it and when,
// use-by, how much is left, and its history. Quantities only: no costs anywhere on this iPad.
import { SCREENS, mapi, post, fail, modal, confirmBox, numberPad, view, toast, esc, dtShort, fmt, toDate, qty, signed, openScanner, SCAN_ICON } from "./core.js";

const WASTE = { expired: "Past use-by", spoiled: "Spoiled / off", dropped: "Dropped or contaminated", temp: "Temperature abuse", quality: "Quality", overprep: "Over-prepped", other: "Other" };
const EXP = { expired: ["bad", "Past use-by"], soon: ["warn", "Use first"], ok: ["ok", "Good"], none: ["", ""] };
let sheet = null, vals = new Map(), added = [], lastResult = null, locs = null;
const keyOf = (l) => (l.batch_id ? `b${l.batch_id}` : `i${l.item_id}`);
const useBy = (iso) => (iso ? fmt(iso, { weekday: "short", month: "numeric", day: "numeric", hour: "numeric", minute: "2-digit" }) : "—");

/** Look up a scanned or typed code and open the shelf's count sheet or the batch. */
export async function openCode(code) {
  const r = await mapi(`/scan/${encodeURIComponent(code)}`);
  if (r.type === "location") { setSheet(r); location.hash = `#counts/shelf/${r.location.code}`; }
  else location.hash = `#counts/batch/${r.batch.id}`;
  return true;
}
/** Scan from anywhere on the Manager iPad. */
export function scanAnything() { openScanner({ title: "Scan a shelf tag or food label", onCode: openCode }); }
function setSheet(s) { if (!sheet || sheet.location.code !== s.location.code) { vals = new Map(); added = []; } sheet = s; }

SCREENS.counts = async ([kind, arg]) => {
  if (kind === "shelf") { const s = await mapi(`/scan/${encodeURIComponent(arg)}`); if (s.type !== "location") throw new Error("That isn't a shelf tag."); setSheet(s); return drawSheet(); }
  if (kind === "batch") return drawBatch(await mapi(`/scan/${encodeURIComponent(arg)}`).then((r) => r.batch).catch(async (e) => { throw e; }));
  if (kind === "result" && lastResult) return drawResult(lastResult);
  if (kind === "count") return drawResult(await mapi(`/counts/${+arg}`), { past: true });
  if (kind === "variance") return drawVariance(await mapi("/variance?days=30"));
  return drawHome();
};

async function drawHome() {
  const [l, food, hist] = await Promise.all([mapi("/locations"), mapi("/inventory"), mapi("/counts")]);
  locs = l;
  const shelf = (x) => `<button class="st-card ms-shelf" type="button" data-shelf="${esc(x.code)}"><b>${esc(x.name)}</b><span>${esc(x.code)} · ${x.kind === "bar" ? `${x.items.length} item${x.items.length === 1 ? "" : "s"}` : "food storage"}</span><span>${x.last_count_at ? `Counted ${esc(dtShort(x.last_count_at))}` : "<em>Not counted yet</em>"}</span></button>`;
  const active = l.locations.filter((x) => x.active);
  view.innerHTML = `<div class="ms-head"><h1>Counts</h1><a class="k-btn" href="#counts/variance">Differences (30 days)</a></div>
    <button class="ms-bigscan" type="button" data-scan>${SCAN_ICON}<span><b>Scan a shelf tag or food label</b><small>Shelf tags open the count sheet. Food labels show who prepped it and when.</small></span></button>
    <h2 class="st-h">Bar shelves</h2>
    ${active.some((x) => x.kind === "bar") ? `<div class="st-grid">${active.filter((x) => x.kind === "bar").map(shelf).join("")}</div>` : `<p class="st-dim">No bar shelves yet. The owner sets them up (and prints their tags) in the back office under Stations.</p>`}
    <h2 class="st-h">Food storage</h2><div class="st-grid">${active.filter((x) => x.kind === "food").map(shelf).join("")}</div>
    <h2 class="st-h">Food on hand (${food.batches.length})</h2>
    ${food.batches.length ? `<div class="ms-list">${food.batches.slice(0, 40).map((b) => { const [c, t] = EXP[b.expiry.state] || EXP.none; return `<button class="ms-row ms-row-btn" type="button" data-batch="${b.id}"><div class="ms-row-main"><b>${esc(b.item_name)} <small class="ms-mono">${esc(b.batch_no)}</small></b><span>${qty(b.qty_remaining)} ${esc(b.yield_unit || "")} · ${esc(b.location_name || "no location")} · prepped ${esc(dtShort(b.started_at))} by ${esc(b.started_by_name || b.started_by)}</span></div>${t ? `<span class="ms-flag ${c}">${t}</span>` : ""}<span class="ms-chev">›</span></button>`; }).join("")}</div>` : `<p class="st-dim">No food batches on hand.</p>`}
    <h2 class="st-h">Recent counts</h2>
    ${hist.counts.length ? `<div class="ms-list">${hist.counts.slice(0, 12).map((c) => `<button class="ms-row ms-row-btn" type="button" data-count="${c.id}"><div class="ms-row-main"><b>${esc(c.location_name)}</b><span>${esc(dtShort(c.submitted_at))} by ${esc(c.counted_by_name)}${c.short_lines ? ` · ${c.short_lines} short` : ""}${c.over_lines ? ` · ${c.over_lines} over` : ""}</span></div><span class="ms-chev">›</span></button>`).join("")}</div>` : `<p class="st-dim">No counts yet.</p>`}`;
}

function sheetLines() { return [...sheet.lines, ...added]; }
function drawSheet() {
  const L = sheet.location, food = L.kind === "food";
  const lines = sheetLines();
  const counted = lines.filter((l) => vals.has(keyOf(l))).length;
  view.innerHTML = `<div class="ms-head"><a class="k-btn" href="#counts">← Counts</a><h1>${esc(L.name)}</h1><span class="ms-code">${esc(L.code)}</span></div>
    <p class="st-sum">${food ? "Food batches stored here. Count what's left in each (tenths are fine: 1.5 pans)." : "Whole bottles, cases and kegs as whole numbers; open bottles and kegs in tenths (4.3)."} Expected = last count plus deliveries since.</p>
    ${lines.length ? `<ul class="ms-count">${lines.map((l) => {
      const k = keyOf(l), v = vals.get(k);
      const [fc, ft] = food ? (EXP[l.expiry && l.expiry.state] || EXP.none) : ["", ""];
      return `<li class="ms-cline${vals.has(k) ? " is-counted" : ""}${l._added ? " is-added" : ""}">
        <div class="ms-cl-main"><b>${esc(l.name)}${food ? ` <small class="ms-mono">${esc(l.batch_no)}</small>` : ""}</b>
          <span>${food ? `Prepped ${esc(dtShort(l.prep_at))} by ${esc(l.prepped_by)} · use by ${esc(useBy(l.use_by))}` : `${esc(l.unit)}${l.partial ? " · tenths OK" : ""}${l.par ? ` · par ${qty(l.par)}` : ""}`}${l._added ? " · <em>added: not usually on this shelf</em>" : ""}</span>
          ${ft ? `<span class="ms-flag ${fc}">${food && l.flag ? esc(l.flag) : ft}</span>` : ""}</div>
        <div class="ms-expect"><small>Expected</small><b>${l.expected === null || l.expected === undefined ? "—" : qty(l.expected)}</b><small>${esc(l.basis === "none" ? "first count" : l.basis || "")}</small></div>
        <div class="ms-stepper"><button type="button" class="ms-sb" data-minus="${k}" aria-label="One less">−</button><button type="button" class="ms-val" data-pad="${k}" aria-label="Count for ${esc(l.name)}">${v === undefined ? "—" : qty(v)}</button><button type="button" class="ms-sb" data-plus="${k}" aria-label="One more">+</button></div></li>`;
    }).join("")}</ul>` : `<div class="ms-empty"><b>Nothing expected on this shelf</b><span>${food ? "No batches are stored here." : "Add what you find with “Add an item”."}</span></div>`}
    <div class="st-actions ms-sheet-act">${food ? "" : `<button class="k-btn" type="button" data-additem>+ Add an item not on this shelf</button>`}<span class="ms-grow"></span><span class="st-dim">${counted} of ${lines.length} counted</span><button class="k-btn good st-big" type="button" data-submit ${counted ? "" : "disabled"}>Submit count</button></div>`;
}

function lineByKey(k) { return sheetLines().find((l) => keyOf(l) === k); }
async function padFor(k) {
  const l = lineByKey(k), food = sheet.location.kind === "food";
  const r = await numberPad({ title: l.name, sub: `Expected ${l.expected === null || l.expected === undefined ? "—" : qty(l.expected)}`, value: vals.get(k), tenths: food || l.partial, unit: l.unit });
  if (!r) return;
  if (r.clear) vals.delete(k); else vals.set(k, r.value);
  drawSheet();
}
function addItem() {
  const onShelf = new Set(sheetLines().map((l) => l.item_id));
  const options = (sheet.all_items || []).filter((i) => !onShelf.has(i.id));
  const m = modal(`<h2>Add an item to this count</h2><p class="st-dim ms-p">For something you found here that isn't usually on ${esc(sheet.location.name)}.</p>
    <input class="st-input ms-search" data-q placeholder="Search items" />
    <div class="ms-pick" data-list>${options.map((i) => `<button type="button" class="ms-row ms-row-btn" data-it="${i.id}" data-name="${esc(i.name.toLowerCase())}"><div class="ms-row-main"><b>${esc(i.name)}</b><span>${esc(i.category || "")} · ${esc(i.unit)}</span></div></button>`).join("") || `<p class="st-dim">Every item is already on this sheet.</p>`}</div>
    <div class="st-modal-foot"><button class="k-btn" type="button" data-x>Close</button></div>`, { wide: true });
  m.querySelector("[data-q]").addEventListener("input", (e) => { const q = e.target.value.toLowerCase(); m.querySelectorAll("[data-it]").forEach((b) => { b.hidden = !b.dataset.name.includes(q); }); });
  m.addEventListener("click", (e) => {
    const b = e.target.closest("[data-it]"); if (!b) return;
    const it = options.find((i) => i.id === +b.dataset.it);
    added.push({ item_id: it.id, name: it.name, unit: it.unit, partial: it.partial, par: null, expected: null, basis: "none", _added: true });
    m.remove(); drawSheet(); padFor(`i${it.id}`);
  });
}
async function submit() {
  const lines = sheetLines(), food = sheet.location.kind === "food";
  const missing = lines.filter((l) => !vals.has(keyOf(l)));
  if (missing.length && !(await confirmBox(`${missing.length} not counted`, `${missing.slice(0, 4).map((l) => l.name).join(", ")}${missing.length > 4 ? "…" : ""} will be listed as skipped, not as zero.`, "Submit anyway"))) return;
  const body = { lines: lines.filter((l) => vals.has(keyOf(l))).map((l) => (food ? { batch_id: l.batch_id, counted: vals.get(keyOf(l)) } : { item_id: l.item_id, counted: vals.get(keyOf(l)) })) };
  const r = await post(`/counts/${encodeURIComponent(sheet.location.code)}`, body);
  lastResult = r; vals = new Map(); added = []; sheet = null;
  toast("Count saved.");
  location.hash = "#counts/result";
}

function drawResult(r, { past = false } = {}) {
  const s = r.summary, c = r.count;
  view.innerHTML = `<div class="ms-head"><a class="k-btn" href="#counts">← Counts</a><h1>${esc(c.location_name)}</h1></div>
    <p class="st-sum">${past ? "Counted" : "Saved"} ${esc(dtShort(c.submitted_at))} by ${esc(c.counted_by_name)}. Differences are in quantities only.</p>
    <div class="ms-chips"><span class="ms-chip bad"><b>${s.short}</b> short</span><span class="ms-chip warn"><b>${s.over}</b> over</span><span class="ms-chip ok"><b>${s.even}</b> as expected</span>${s.new ? `<span class="ms-chip"><b>${s.new}</b> first count</span>` : ""}${s.expired ? `<span class="ms-chip bad"><b>${s.expired}</b> past use-by</span>` : ""}</div>
    <table class="ms-table"><thead><tr><th>Item</th><th>Expected</th><th>Counted</th><th>Difference</th></tr></thead><tbody>${r.lines.map((l) => `<tr class="${l.variance < 0 ? "is-short" : l.variance > 0 ? "is-over" : ""}"><td><b>${esc(l.item_name)}</b>${l.added ? " <em>(added)</em>" : ""}<small>${esc(l.unit || "")}${l.expected_basis ? ` · ${esc(l.expected_basis === "none" ? "first count" : l.expected_basis)}` : ""}</small></td><td>${qty(l.expected)}</td><td>${qty(l.counted)}</td><td><b>${l.variance === null ? "—" : signed(l.variance)}</b></td></tr>`).join("")}</tbody></table>
    ${r.skipped && r.skipped.length ? `<p class="k-banner">Not counted (skipped, not zero): ${esc(r.skipped.join(", "))}</p>` : ""}
    <div class="st-actions"><button class="k-btn primary st-big" type="button" data-scan>${SCAN_ICON} Scan the next shelf</button><a class="k-btn st-big" href="#counts">Back to counts</a></div>`;
}

function drawVariance(v) {
  view.innerHTML = `<div class="ms-head"><a class="k-btn" href="#counts">← Counts</a><h1>Count differences</h1></div>
    <p class="st-sum">Last ${v.days} days. Short means fewer were counted than expected. Quantities only.</p>
    ${v.by_item.length ? `<table class="ms-table"><thead><tr><th>Item</th><th>Short</th><th>Over</th><th>Net</th><th>Counts</th></tr></thead><tbody>${v.by_item.map((e) => `<tr class="${e.net < 0 ? "is-short" : e.net > 0 ? "is-over" : ""}"><td><b>${esc(e.name)}</b><small>${esc(e.unit || "")}</small></td><td>${qty(e.short)}</td><td>${e.over ? `+${qty(e.over)}` : "0"}</td><td><b>${signed(e.net)}</b></td><td>${e.counts}</td></tr>`).join("")}</tbody></table>` : `<div class="ms-empty"><b>No differences</b><span>Every count matched what was expected.</span></div>`}`;
}

// ---------------- a food batch (from its label) ----------------
function drawBatch(b) {
  const [c, t] = EXP[b.expiry.state] || EXP.none;
  const printed = (b.labels || []).reduce((a, l) => a + (l.copies || 0), 0);
  // one plain line per history event: "Made 2 qt, stored in Line cooler", "Counted 2 → 1.5 qt", "Moved Walk-in → Line cooler"
  const evText = (e, unit) => {
    const u = unit ? ` ${unit}` : "";
    const has = (v) => v !== null && v !== undefined;
    if (e.kind === "made") return `Made${has(e.qty_after) ? ` ${qty(e.qty_after)}${u}` : ""}${e.location_after ? `, stored in ${e.location_after}` : ""}`;
    const parts = [EV[e.kind] || e.kind];
    if (has(e.qty_after) && has(e.qty_before)) parts.push(`${qty(e.qty_before)} → ${qty(e.qty_after)}${u}`);
    else if (has(e.qty_after)) parts.push(`${qty(e.qty_after)}${u}`);
    if (e.location_after) parts.push(e.location_before ? `${e.location_before} → ${e.location_after}` : `to ${e.location_after}`);
    return parts.join(" ") + (e.reason ? ` (${e.reason})` : "");
  };
  const EV = { made: "Made", relabel: "Relabeled", count: "Counted", shelf_count: "Shelf count", move: "Moved", used: "Used up", discard: "Thrown out" };
  view.innerHTML = `<div class="ms-head"><a class="k-btn" href="#counts">← Counts</a><h1>${esc(b.item_name)}</h1><span class="ms-code">${esc(b.batch_no)}</span></div>
    <div class="ms-batch">
      <div class="ms-bfact"><small>Prepped by</small><b>${esc(b.started_by_name || b.started_by)}</b><span>${esc(dtShort(b.started_at))}</span></div>
      <div class="ms-bfact ${c}"><small>Use by</small><b>${esc(useBy(b.use_by))}</b>${t ? `<span class="ms-flag ${c}">${t}</span>` : ""}</div>
      <div class="ms-bfact"><small>On hand</small><b>${qty(b.qty_remaining)} ${esc(b.yield_unit || "")}</b><span>made ${qty(b.yield_qty)} ${esc(b.yield_unit || "")}</span></div>
      <div class="ms-bfact"><small>Stored</small><b>${esc(b.location_name || "—")}</b><span>${b.status === "active" ? "In use" : esc(b.close_reason || b.status)}</span></div>
    </div>
    <p class="st-sum">${b.completed_at ? `Finished ${esc(dtShort(b.completed_at))} by ${esc(b.completed_by_name || b.completed_by || "")} · ` : ""}${printed} label${printed === 1 ? "" : "s"} printed${b.recipe.allergens && b.recipe.allergens.length ? ` · Allergens: ${esc(b.recipe.allergens.join(", "))}` : ""}${b.recipe.storage ? ` · ${esc(b.recipe.storage)}` : ""}</p>
    ${b.status === "active" ? `<div class="st-actions ms-bact"><button class="k-btn primary" type="button" data-bcount="${b.id}">Count what's left</button><button class="k-btn" type="button" data-bmove="${b.id}">Move</button><button class="k-btn" type="button" data-bused="${b.id}">Used up</button><button class="k-btn ms-danger" type="button" data-bwaste="${b.id}">Throw out</button></div>` : ""}
    <h2 class="st-h">History</h2>
    <ul class="ms-hist">${[{ at: b.started_at, text: `Started by ${b.started_by_name || b.started_by}` }, ...(b.labels || []).map((l) => ({ at: l.printed_at, text: `${l.copies} label${l.copies === 1 ? "" : "s"} printed by ${l.printed_by_name || l.printed_by}${l.kind === "adhoc" ? " (replacement)" : l.kind === "reprint" ? " (reprint)" : ""}` })), ...(b.completed_at ? [{ at: b.completed_at, text: `Finished by ${b.completed_by_name || b.completed_by}` }] : []), ...(b.events || []).map((e) => ({ at: e.at, text: `${evText(e, b.yield_unit)} · ${e.by_name || ""}${e.station ? ` at the ${e.station} iPad` : ""}` }))].sort((x, y) => toDate(x.at) - toDate(y.at)).map((h) => `<li><time>${esc(dtShort(h.at))}</time>${esc(h.text)}</li>`).join("")}</ul>`;
  view._batch = b;
}
async function batchAct(kind) {
  const b = view._batch;
  if (kind === "count") { const r = await numberPad({ title: `${b.item_name} left`, value: b.qty_remaining, tenths: true, unit: b.yield_unit || "" }); if (!r || r.clear) return; drawBatch(await post(`/batches/${b.id}/count`, { qty: r.value })); toast("Saved."); }
  if (kind === "used") { if (!(await confirmBox("Mark it used up?", `${b.item_name} ${b.batch_no} comes off food on hand.`, "Used up"))) return; drawBatch(await post(`/batches/${b.id}/used`, {})); }
  if (kind === "move") {
    locs = locs || await mapi("/locations");
    const food = locs.locations.filter((l) => l.kind === "food" && l.active && l.id !== b.location_id);
    const m = modal(`<h2>Move ${esc(b.item_name)}</h2><div class="ms-pick">${food.map((l) => `<button class="ms-row ms-row-btn" type="button" data-to="${l.id}"><div class="ms-row-main"><b>${esc(l.name)}</b></div></button>`).join("")}</div><div class="st-modal-foot"><button class="k-btn" type="button" data-x>Cancel</button></div>`);
    m.addEventListener("click", async (e) => { const t = e.target.closest("[data-to]"); if (!t) return; try { const r = await post(`/batches/${b.id}/move`, { location_id: +t.dataset.to }); m.remove(); drawBatch(r); toast(`Moved to ${r.location_name}.`); } catch (err) { fail(err); } });
  }
  if (kind === "waste") {
    const m = modal(`<h2>Throw out ${esc(b.item_name)}</h2><p class="st-dim ms-p">${qty(b.qty_remaining)} ${esc(b.yield_unit || "")} on hand. Pick why.</p>
      <div class="ms-seg ms-seg-wrap">${Object.entries(WASTE).map(([k, l]) => `<button type="button" class="ms-segb${b.expiry.state === "expired" && k === "expired" ? " is-on" : ""}" data-why="${k}">${esc(l)}</button>`).join("")}</div>
      <label class="st-f">Note (optional)<input class="st-input" data-note maxlength="200" /></label><p class="st-err" data-err hidden></p>
      <div class="st-modal-foot"><button class="k-btn" type="button" data-x>Cancel</button><button class="k-btn ms-danger" type="button" data-go>Throw out</button></div>`);
    m.addEventListener("click", async (e) => {
      const w = e.target.closest("[data-why]"); if (w) { m.querySelectorAll("[data-why]").forEach((x) => x.classList.toggle("is-on", x === w)); return; }
      if (!e.target.closest("[data-go]")) return;
      const on = m.querySelector("[data-why].is-on");
      try { const r = await post(`/batches/${b.id}/discard`, { reason: on ? on.dataset.why : "", note: m.querySelector("[data-note]").value }); m.remove(); drawBatch(r); toast("Logged as thrown out."); }
      catch (err) { if (!err.quiet) { const x = m.querySelector("[data-err]"); x.hidden = false; x.textContent = err.message; } }
    });
  }
}

view.addEventListener("click", async (e) => {
  if (location.hash.split("/")[0] !== "#counts") return;
  const b = e.target.closest("button[data-scan], [data-shelf], [data-batch], [data-count], [data-minus], [data-plus], [data-pad], [data-additem], [data-submit], [data-bcount], [data-bmove], [data-bused], [data-bwaste]");
  if (!b) return;
  try {
    if (b.hasAttribute("data-scan")) scanAnything();
    else if (b.dataset.shelf) location.hash = `#counts/shelf/${b.dataset.shelf}`;
    else if (b.dataset.batch) location.hash = `#counts/batch/${b.dataset.batch}`;
    else if (b.dataset.count) location.hash = `#counts/count/${b.dataset.count}`;
    else if (b.dataset.minus || b.dataset.plus) {
      const k = b.dataset.minus || b.dataset.plus;
      const cur = vals.has(k) ? vals.get(k) : 0;   // counting starts from zero, never from the expected number
      vals.set(k, Math.max(0, Math.round((cur + (b.dataset.plus ? 1 : -1)) * 10) / 10));
      drawSheet();
    }
    else if (b.dataset.pad) await padFor(b.dataset.pad);
    else if (b.hasAttribute("data-additem")) addItem();
    else if (b.hasAttribute("data-submit")) await submit();
    else if (b.dataset.bcount) await batchAct("count");
    else if (b.dataset.bmove) await batchAct("move");
    else if (b.dataset.bused) await batchAct("used");
    else if (b.dataset.bwaste) await batchAct("waste");
  } catch (err) { fail(err); }
});
