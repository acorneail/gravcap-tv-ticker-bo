// Owners: schedule events (create, edit, duplicate, cancel), ticket settings, reports, refunds, attendee CSV.
import { api, esc, money, toast } from "./common.js";

const $v = document.getElementById("evView");
const $mode = document.getElementById("evMode");
let MODE = null;

const parts = (local) => { const [d, t] = local.split("T"); const [y, m, dd] = d.split("-").map(Number); const [h, mi] = t.split(":").map(Number); return { date: new Date(Date.UTC(y, m - 1, dd, 12)), h, mi }; };
const tm = (local) => { if (!local) return ""; const p = parts(local); return `${p.h % 12 || 12}${p.mi ? `:${String(p.mi).padStart(2, "0")}` : ""} ${p.h >= 12 ? "PM" : "AM"}`; };
const dlong = (local) => parts(local).date.toLocaleDateString("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric", year: "numeric" });
const STATE = { on_sale: ["pill-ok", "On sale"], sold_out: ["pill-alert", "Sold out"], canceled: ["pill-alert", "Canceled"], not_yet: ["pill-neutral", "Not on sale yet"], ended: ["pill-neutral", "Sales ended"], past: ["pill-neutral", "Past"], draft: ["pill-warn", "Draft"] };
STATE.free = ["pill-ok", "Published"];
const pill = (s) => { const [c, l] = STATE[s] || ["pill-neutral", s]; return `<span class="pill ${c}">${esc(l)}</span>`; };
const dollars = (c) => (c == null ? "" : (c / 100).toFixed(2).replace(/\.00$/, ""));

function setTab(t) { document.querySelectorAll("#evTabs a[data-tab]").forEach((a) => a.classList.toggle("on", a.dataset.tab === t)); }
function modeBar(mode) {
  MODE = mode;
  const msg = { off: "Online ticket sales are OFF (EVENT_TICKETS = \"0\"). You can set events up. The public page lists free events (with calendar buttons) and keeps paid events hidden until sales are turned on.", sample: "Sample mode: sample events and a pretend checkout. Nothing is charged and no Square calls are made.", live: "" }[mode];
  $mode.hidden = !msg; $mode.textContent = msg || ""; $mode.classList.toggle("off", mode === "off");
}

// ---------------- list ----------------
async function listView() {
  setTab("list");
  const d = await api("/api/events/admin/events");
  modeBar(d.mode);
  const now = new Date().toISOString();
  const upcoming = d.events.filter((e) => (e.ends_at || e.starts_at) >= now).reverse();
  const past = d.events.filter((e) => (e.ends_at || e.starts_at) < now);

  const weekdays = ["Sunday","Monday","Tuesday","Wednesday","Thursday","Friday","Saturday"];
  const nightFlag = (e) => e.series_edit === "skipped" ? '<span class="pill pill-neutral">Skipped</span>' : e.series_edit === "this_only" ? '<span class="pill pill-warn">This night only</span>' : "";
  const row = (e, { inSeries = false } = {}) => {
    const p = parts(e.starts_local);
    const cap = e.capacity || e.ticket_types.reduce((s, t) => s + (t.active ? t.qty : 0), 0);
    const pct = cap ? Math.min(100, Math.round((e.tickets_sold / cap) * 100)) : 0;
    return `<div class="ev-row${e.series_edit === "skipped" ? " skipped" : ""}">
      <div class="ev-row-date"><span class="m">${esc(p.date.toLocaleDateString("en-US", { timeZone: "UTC", month: "short" }))}</span><span class="d">${p.date.getUTCDate()}</span></div>
      <div><div class="ev-row-title">${esc(e.title)}</div>
        <div class="ev-row-meta">${pill(e.state)}${nightFlag(e)}${e.sample ? '<span class="pill pill-warn">Sample</span>' : ""}<span>${esc(dlong(e.starts_local))} · ${esc(tm(e.starts_local))}</span>
          ${e.is_free ? '<span class="pill pill-free">Free · no tickets</span>' : `<span><span class="ev-meter"><i style="width:${pct}%"></i></span> ${e.tickets_sold} / ${cap || "∞"} sold</span><span>${money(e.collected_cents)}</span>${e.checked_in ? `<span>${e.checked_in} checked in</span>` : ""}${e.sell_one_gated && e.tickets_open_after_label ? `<span>Tickets open after ${esc(e.tickets_open_after_label)}</span>` : ""}`}</div></div>
      <div class="ev-row-actions">
        <a class="btn btn-sm btn-outline" href="#report/${e.id}">Report</a>
        ${e.status !== "canceled" && e.series_edit !== "skipped" ? `<a class="btn btn-sm btn-outline" href="#edit/${e.id}">Edit</a>` : ""}
        ${e.series_id && e.status !== "canceled" && e.series_edit !== "skipped" ? `<button class="btn btn-sm btn-outline" data-skip="${e.id}">Skip</button>` : ""}
        ${e.series_edit === "skipped" ? `<button class="btn btn-sm btn-outline" data-unskip="${e.id}">Bring back</button>` : ""}
        ${inSeries ? "" : `<button class="btn btn-sm btn-outline" data-dup="${e.id}">Duplicate</button>`}
        ${e.status !== "draft" && e.series_edit !== "skipped" ? `<a class="btn btn-sm btn-outline" href="/tickets/event?e=${encodeURIComponent(e.slug)}" target="_blank" rel="noopener">View ↗</a>` : ""}
      </div></div>`;
  };
  const blocks = [];
  const seen = new Set();
  for (const e of upcoming) {
    if (e.series_id) {
      if (seen.has(e.series_id)) continue;
      seen.add(e.series_id);
      const nights = upcoming.filter((x) => x.series_id === e.series_id);
      blocks.push({ kind: "series", series: e.series || {}, nights, first: nights.find((n) => n.series_edit !== "skipped" && n.status !== "canceled") || nights[0] });
    } else blocks.push({ kind: "event", event: e });
  }
  const seriesBlock = (b) => {
    const s = b.series, n = b.nights, first = b.first;
    const next = n.find((x) => x.series_edit !== "skipped" && x.status !== "canceled");
    const count = n.filter((x) => x.series_edit !== "skipped" && x.status !== "canceled").length;
    return `<div class="ev-series">
      <div class="ev-series-head">
        <div><div class="ev-row-title">${esc(s.title || first.title)}</div>
          <div class="ev-row-meta"><span class="pill pill-repeat">Repeats</span><span>${esc(s.label || "Series")}</span>
            ${first.is_free ? '<span class="pill pill-free">Free · no tickets</span>' : "<span>Paid tickets</span>"}
            ${s.sell_one_at_a_time ? '<span class="pill pill-repeat">One show at a time</span>' : ""}
            ${next ? `<span>Next ${esc(dlong(next.starts_local))} · ${esc(tm(next.starts_local))}</span>` : ""}
            <span>${count} upcoming night${count === 1 ? "" : "s"}</span></div></div>
        <div class="ev-row-actions">
          ${first && first.status !== "canceled" ? `<a class="btn btn-sm btn-outline" href="#edit/${first.id}/series">Edit series</a>` : ""}
          ${first ? `<button class="btn btn-sm btn-outline" data-cx-series="${first.id}" style="color:var(--alert-text)">Cancel series…</button>` : ""}
        </div>
      </div>
      <div class="ev-series-nights">${n.map((e) => row(e, { inSeries: true })).join("")}</div>
    </div>`;
  };
  $v.innerHTML = `
    <div class="ev-toolbar"><h2>Upcoming</h2><a class="btn btn-primary" href="#new">+ New event</a></div>
    <div class="ev-list">${blocks.map((b) => b.kind === "series" ? seriesBlock(b) : row(b.event)).join("") || '<div class="card">No upcoming events yet. Tap New event to set one up.</div>'}</div>
    ${past.length ? `<div class="ev-toolbar" style="margin-top:22px"><h2>Past</h2></div><div class="ev-list">${past.map((e) => row(e)).join("")}</div>` : ""}`;
  $v.querySelectorAll("[data-dup]").forEach((b) => b.addEventListener("click", async () => {
    const r = await api(`/api/events/admin/events/${b.dataset.dup}/duplicate`, { method: "POST", body: {} });
    toast("Copied as a draft, one week later. Check the date.");
    location.hash = `#edit/${r.id}`;
  }));
  $v.querySelectorAll("[data-skip]").forEach((b) => b.addEventListener("click", async () => {
    try { await api(`/api/events/admin/events/${b.dataset.skip}/skip`, { method: "POST", body: {} }); toast("That night is skipped. It won't show on the public page."); listView(); }
    catch (e) { toast(e.message); }
  }));
  $v.querySelectorAll("[data-unskip]").forEach((b) => b.addEventListener("click", async () => {
    try { await api(`/api/events/admin/events/${b.dataset.unskip}/unskip`, { method: "POST", body: {} }); toast("That night is back on the series."); listView(); }
    catch (e) { toast(e.message); }
  }));
  $v.querySelectorAll("[data-cx-series]").forEach((b) => b.addEventListener("click", async () => {
    const ev = d.events.find((e) => e.id === +b.dataset.cxSeries);
    if (ev) cancelDialog(ev, { scope: "series" });
  }));
}

// ---------------- editor ----------------
async function resizeImage(file) {
  // Read as a data: URL (the page's CSP allows data: pictures, not blob: ones).
  const url = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = () => rej(new Error("That file couldn't be read.")); r.readAsDataURL(file); });
  const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error("That file isn't a picture we can read.")); i.src = url; });
  const max = 1600, s = Math.min(1, max / Math.max(img.width, img.height));
  const c = document.createElement("canvas");
  c.width = Math.round(img.width * s); c.height = Math.round(img.height * s);
  c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
  return c.toDataURL("image/jpeg", 0.84);
}
function typeRow(t = {}) {
  return `<div class="ev-type" data-id="${t.id || ""}" data-active="${t.active === false ? 0 : 1}">
    <label class="ev-f name"><span>Ticket name</span><input name="t_name" value="${esc(t.name || "")}" maxlength="60" placeholder="General admission" /></label>
    <label class="ev-f"><span>Price ($)</span><input name="t_price" inputmode="decimal" value="${t.price_cents != null ? dollars(t.price_cents) : ""}" placeholder="15" /></label>
    <label class="ev-f"><span>Quantity</span><input name="t_qty" inputmode="numeric" value="${t.qty ?? ""}" placeholder="100" /></label>
    <label class="ev-f"><span>Max per order</span><input name="t_max" inputmode="numeric" value="${t.max_per_order ?? 10}" /></label>
    <button type="button" class="btn btn-sm btn-outline" data-rm>Remove</button>
    <div class="ev-type-foot"><label class="ev-f" style="flex:1;margin-right:10px"><input name="t_desc" value="${esc(t.description || "")}" maxlength="200" placeholder="Short note (optional), e.g. Includes one pint" /></label>
      <span>${t.id ? `${t.sold || 0} sold${t.held_or_sold > (t.sold || 0) ? ` · ${t.held_or_sold - t.sold} in checkout` : ""}${t.active === false ? " · hidden" : ""}` : "New"}</span></div>
  </div>`;
}
async function editView(id, { scopeDefault = "this" } = {}) {
  setTab("list");
  const ev = id ? await api(`/api/events/admin/events/${id}`) : { status: "draft", ticket_types: [{ name: "General admission", max_per_order: 10 }] };
  if (!MODE) modeBar((await api("/api/events/admin/settings")).mode);
  let imageId = ev.image_id || null, status = ev.status === "published" ? "published" : "draft";
  const sold = ev.tickets_sold || 0;
  $v.innerHTML = `
    <div class="ev-toolbar"><h2>${id ? "Edit event" : "New event"}</h2><a class="btn btn-outline btn-sm" href="#list">← Events</a></div>
    <form class="ev-form" id="evForm" novalidate>
      <div class="card ev-form">
        <label class="ev-f"><span>Title</span><input name="title" value="${esc(ev.title || "")}" maxlength="120" placeholder="Trivia Night" required /></label>
        <label class="ev-free-toggle"><input type="checkbox" id="isFree" ${ev.is_free ? "checked" : ""} ${sold ? "disabled" : ""} />
          <span><b>Free event, no tickets needed</b><small>For nights like trivia and euchre. Guests see "Free, no tickets needed" with Add to Google Calendar and Add to Outlook / Apple Calendar buttons. No checkout, email or door check-in.${sold ? " (Tickets are already sold, so this event stays ticketed.)" : ""}</small></span></label>
        ${ev.series ? `<div class="ev-series-banner">
          <p style="margin:0"><b>This night is part of a series.</b> ${esc(ev.series.label || "It repeats.")}${ev.series_edit === "this_only" ? " This night was edited on its own, so series changes won't overwrite it unless you choose “The whole series.”" : ev.series_edit === "skipped" ? " This night is currently skipped." : ""}</p>
          <div class="ev-scope">
            <label><input type="radio" name="scope" value="this" ${scopeDefault !== "series" ? "checked" : ""} /> This night only</label>
            <label><input type="radio" name="scope" value="series" ${scopeDefault === "series" ? "checked" : ""} /> The whole series (this and future nights that still follow the series)</label>
          </div>
          <div>${ev.series_edit === "skipped" ? '<button type="button" class="btn btn-outline btn-sm" id="unskipBtn">Bring this night back</button>' : '<button type="button" class="btn btn-outline btn-sm" id="skipBtn">Skip this date</button>'}</div>
        </div>` : ""}
        <div class="ev-repeat">
          <label class="ev-f"><span>Repeat</span>
            <select name="freq" id="repFreq">
              <option value="" ${!ev.series ? "selected" : ""}>Does not repeat</option>
              <option value="weekly" ${ev.series?.freq === "weekly" ? "selected" : ""}>Every week (same day and time)</option>
              <option value="monthly-nth" ${ev.series?.freq === "monthly" && ev.series?.monthly_kind !== "dom" ? "selected" : ""}>Monthly, on the same weekday (e.g. first Friday)</option>
              <option value="monthly-dom" ${ev.series?.freq === "monthly" && ev.series?.monthly_kind === "dom" ? "selected" : ""}>Monthly, on a day of the month</option>
            </select>
          </label>
          <div class="ev-repeat-row" data-repeat="monthly-nth" hidden>The
            <select name="nth">${[[1,"first"],[2,"second"],[3,"third"],[4,"fourth"],[-1,"last"]].map(([v,l]) => `<option value="${v}" ${ev.series?.nth === v ? "selected" : ""}>${l}</option>`).join("")}</select>
            <select name="weekday">${["Sunday","Monday","Tuesday","Wednesday","Thursday","Friday","Saturday"].map((n,i) => `<option value="${i}" ${ev.series && ev.series.weekday === i ? "selected" : ""}>${n}</option>`).join("")}</select>
            of each month
          </div>
          <div class="ev-repeat-row" data-repeat="monthly-dom" hidden>Day
            <select name="month_day">${Array.from({length:31},(_,i)=>i+1).map((d)=>`<option value="${d}" ${ev.series?.month_day === d ? "selected" : ""}>${d}</option>`).join("")}</select>
            of each month <span class="ev-note">In shorter months, the last day is used if you pick the 29th, 30th or 31st.</span>
          </div>
          <div data-repeat="end" hidden>
            <div class="ev-repeat-row">Ends
              <label><input type="radio" name="no_end" value="1" ${!ev.series || !ev.series.until_local ? "checked" : ""} /> No end date</label>
              <label><input type="radio" name="no_end" value="0" ${ev.series?.until_local ? "checked" : ""} /> On <input type="date" name="until_local" value="${esc(ev.series?.until_local || "")}" /></label>
            </div>
          </div>
          <div class="ev-repeat-preview" id="repPreview" hidden></div>
          <label class="ev-check ev-sell-one" id="sellOneWrap" hidden>
            <input type="checkbox" id="sellOne" ${ev.series?.sell_one_at_a_time ? "checked" : ""} />
            <span><b>Sell one show at a time</b><small>Customers can only buy tickets for the next show. The following night goes on sale after that show ends.</small></span>
          </label>
        </div>
        <div class="ev-grid2">
          <label class="ev-f"><span>Event starts</span><input type="datetime-local" name="starts_local" value="${esc(ev.starts_local || "")}" required /></label>
          <label class="ev-f"><span>Doors open <small>(optional)</small></span><input type="datetime-local" name="doors_local" value="${esc(ev.doors_local || "")}" /></label>
          <label class="ev-f"><span>Event ends <small>(optional)</small></span><input type="datetime-local" name="ends_local" value="${esc(ev.ends_local || "")}" /></label>
          <label class="ev-f" data-paid><span>Overall capacity <small>(optional cap across all ticket types)</small></span><input name="capacity" inputmode="numeric" value="${ev.capacity ?? ""}" placeholder="e.g. 120" /></label>
        </div>
        <label class="ev-f"><span>Description</span><textarea name="description" maxlength="5000" placeholder="What's happening, who's playing, age limits, what's included…">${esc(ev.description || "")}</textarea></label>
        <div class="ev-f"><span>Event picture</span>
          <div class="ev-img"><div class="ev-img-prev" id="imgPrev">${ev.image_url ? `<img src="${esc(ev.image_url)}" alt="" />` : "No picture"}</div>
            <div><input type="file" id="imgFile" accept="image/jpeg,image/png,image/webp" hidden />
              <button type="button" class="btn btn-outline btn-sm" id="imgBtn">${ev.image_url ? "Change picture" : "Upload picture"}</button>
              <button type="button" class="btn btn-outline btn-sm" id="imgRm" ${ev.image_url ? "" : "hidden"}>Remove</button>
              <p class="ev-note">Wide pictures look best (16:9). Resized on this device before upload.</p></div></div></div>
      </div>
      <div class="card ev-form" data-paid>
        <div class="ev-sect">Tickets</div>
        <div class="ev-types" id="types">${(ev.ticket_types || []).filter((t) => t.active !== false || t.sold).map(typeRow).join("")}</div>
        <div><button type="button" class="btn btn-outline btn-sm" id="addType">+ Add ticket type</button></div>
        <div class="ev-grid2">
          <label class="ev-f"><span>Sales start <small>(blank = as soon as it's published)</small></span><input type="datetime-local" name="sales_start_local" value="${esc(ev.sales_start_local || "")}" /></label>
          <label class="ev-f"><span>Sales end <small>(blank = when the event starts)</small></span><input type="datetime-local" name="sales_end_local" value="${esc(ev.sales_end_local || "")}" /></label>
        </div>
      </div>
      <div class="card ev-form" data-paid>
        <div class="ev-sect">Ticket email</div>
        <p class="ev-note" style="margin-top:-4px">Buyers get their tickets by email right after they pay. Pick the header picture at the top of that email for this event.</p>
        <div class="ev-f"><span>Email header picture</span>
          <div class="ev-img"><div class="ev-img-prev ev-img-wide" id="hdrPrev">${ev.email_header_url ? `<img src="${esc(ev.email_header_url)}" alt="" />` : ev.image_url ? `<img src="${esc(ev.image_url)}" alt="" /><em>Using the event picture</em>` : "Default header"}</div>
            <div><input type="file" id="hdrFile" accept="image/jpeg,image/png,image/webp" hidden />
              <button type="button" class="btn btn-outline btn-sm" id="hdrBtn">${ev.email_header_url ? "Change header" : "Upload header"}</button>
              <button type="button" class="btn btn-outline btn-sm" id="hdrRm" ${ev.email_header_url ? "" : "hidden"}>Remove</button>
              <p class="ev-note">Wide banner, about 1200 × 500. If you skip it, the email uses the event picture, then the default header from Ticket settings.</p></div></div></div>
        <label class="ev-f"><span>Email headline <small>(optional, shown under the header, e.g. "Your Tickets" or "See you Friday!")</small></span><input name="email_headline" maxlength="80" value="${esc(ev.email_headline || "")}" placeholder="Your Tickets" /></label>
        <div><button type="button" class="btn btn-outline btn-sm" id="previewEmail" ${id ? "" : "disabled"}>Preview ticket email</button> ${id ? '<span class="ev-note">Save first to see header changes.</span>' : '<span class="ev-note">Create the event first, then preview its email.</span>'}</div>
      </div>
      <div class="card ev-form" data-paid>
        <div class="ev-sect">Door</div>
        <label class="ev-f"><span>Door PIN <small>${ev.has_door_pin ? "(a PIN is set; type a new one to change it)" : "(optional, 4–8 digits) lets door staff without a login check people in for this event only"}</small></span>
          <input name="door_pin" inputmode="numeric" maxlength="8" autocomplete="off" placeholder="${ev.has_door_pin ? "••••" : "e.g. 4821"}" /></label>
        ${ev.has_door_pin ? '<label class="ev-check"><input type="checkbox" id="pinClear" /> Remove the door PIN</label>' : ""}
      </div>
      <div class="card ev-form">
        <div class="ev-sect">Visibility</div>
        <div class="ev-seg" id="statusSeg"><button type="button" data-s="draft">Draft (hidden)</button><button type="button" data-s="published">Published (on the public page)</button></div>
        ${sold ? `<p class="ev-note">${sold} tickets sold. The public link stays the same when you edit.</p>` : ""}
        ${id ? `<div><button type="button" class="btn btn-outline btn-sm" id="cancelEv" style="color:var(--alert-text)">Cancel this event…</button></div>` : ""}
      </div>
      <div id="formErr"></div>
      <div class="ev-sticky"><a class="btn btn-outline" href="#list">Discard</a><button class="btn btn-forest" type="submit">${id ? "Save changes" : "Create event"}</button></div>
    </form>`;
  const form = document.getElementById("evForm");
  let hdrId = ev.email_header_image_id || null;
  const freeBox = document.getElementById("isFree");
  const syncFree = () => {
    form.querySelectorAll("[data-paid]").forEach((el) => { el.hidden = freeBox.checked; });
    const sellWrap = document.getElementById("sellOneWrap");
    if (sellWrap) sellWrap.hidden = !form.freq.value || freeBox.checked;
  };
  freeBox.addEventListener("change", syncFree);
  syncFree();
  const freqSel = form.freq;
  const showRepeat = () => {
    const v = freqSel.value;
    form.querySelectorAll("[data-repeat]").forEach((el) => {
      const key = el.getAttribute("data-repeat");
      el.hidden = !v || (key !== "end" && key !== v);
    });
    const sellWrap = document.getElementById("sellOneWrap");
    if (sellWrap) sellWrap.hidden = !v || freeBox.checked;
  };
  const weekdayFromStart = () => {
    const s = form.starts_local.value;
    if (!s) return;
    const [y, m, d] = s.slice(0, 10).split("-").map(Number);
    const wd = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
    if (!ev.series) form.weekday.value = String(wd);
    if (!ev.series) form.month_day.value = String(d);
  };
  let previewTimer = 0;
  const refreshPreview = () => {
    const box = document.getElementById("repPreview");
    const v = freqSel.value;
    if (!v || !form.starts_local.value) { box.hidden = true; box.innerHTML = ""; return; }
    const rec = {
      freq: v.startsWith("monthly") ? "monthly" : "weekly",
      monthly_kind: v === "monthly-dom" ? "dom" : v === "monthly-nth" ? "nth" : null,
      weekday: +form.weekday.value, nth: +form.nth.value, month_day: +form.month_day.value,
      no_end: form.querySelector("[name=no_end]:checked")?.value === "1",
      until_local: form.querySelector("[name=no_end]:checked")?.value === "1" ? "" : form.until_local.value
    };
    clearTimeout(previewTimer);
    previewTimer = setTimeout(async () => {
      try {
        const r = await api("/api/events/admin/recurrence/preview", { method: "POST", body: { starts_local: form.starts_local.value, recurrence: rec } });
        const dates = (r.dates || []).map((d) => {
          const [y, m, dd] = d.split("-").map(Number);
          return new Date(Date.UTC(y, m - 1, dd, 12)).toLocaleDateString("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric", year: "numeric" });
        });
        box.hidden = false;
        box.innerHTML = `<b>${esc(r.label || "Repeats")}</b> · First nights: ${esc(dates.join(" · "))}${r.count > dates.length ? " · …" : ""}`;
      } catch (ex) { box.hidden = false; box.innerHTML = esc(ex.message); }
    }, 200);
  };
  freqSel.addEventListener("change", () => { weekdayFromStart(); showRepeat(); refreshPreview(); });
  form.starts_local.addEventListener("change", () => { weekdayFromStart(); refreshPreview(); });
  ["nth","weekday","month_day","until_local"].forEach((n) => form[n].addEventListener("change", refreshPreview));
  form.querySelectorAll("[name=no_end]").forEach((r) => r.addEventListener("change", refreshPreview));
  showRepeat();
  refreshPreview();
  document.getElementById("skipBtn")?.addEventListener("click", async () => {
    try { await api(`/api/events/admin/events/${id}/skip`, { method: "POST", body: {} }); toast("That night is skipped. It won't show on the public page."); location.hash = "#list"; }
    catch (ex) { toast(ex.message); }
  });
  document.getElementById("unskipBtn")?.addEventListener("click", async () => {
    try { await api(`/api/events/admin/events/${id}/unskip`, { method: "POST", body: {} }); toast("That night is back on the series."); location.hash = "#list"; }
    catch (ex) { toast(ex.message); }
  });
  document.getElementById("hdrBtn").addEventListener("click", () => document.getElementById("hdrFile").click());
  document.getElementById("hdrRm").addEventListener("click", () => { hdrId = null; document.getElementById("hdrPrev").innerHTML = "Default header"; document.getElementById("hdrRm").hidden = true; });
  document.getElementById("hdrFile").addEventListener("change", async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    try {
      const r = await api("/api/events/admin/images", { method: "POST", body: { data_url: await resizeImage(f), event_id: id || null } });
      hdrId = r.image_id;
      document.getElementById("hdrPrev").innerHTML = `<img src="${esc(r.image_url)}" alt="" />`;
      document.getElementById("hdrRm").hidden = false;
    } catch (ex) { toast(ex.message); }
  });
  document.getElementById("previewEmail").addEventListener("click", () => emailTest({ eventId: id }));
  const seg = () => form.querySelectorAll("#statusSeg button").forEach((b) => b.classList.toggle("on", b.dataset.s === status));
  seg();
  form.querySelector("#statusSeg").addEventListener("click", (e) => { const b = e.target.closest("button"); if (b) { status = b.dataset.s; seg(); } });
  document.getElementById("addType").addEventListener("click", () => document.getElementById("types").insertAdjacentHTML("beforeend", typeRow({ max_per_order: 10 })));
  document.getElementById("types").addEventListener("click", (e) => { if (e.target.matches("[data-rm]")) e.target.closest(".ev-type").remove(); });
  document.getElementById("imgBtn").addEventListener("click", () => document.getElementById("imgFile").click());
  document.getElementById("imgRm").addEventListener("click", () => { imageId = null; document.getElementById("imgPrev").innerHTML = "No picture"; document.getElementById("imgRm").hidden = true; });
  document.getElementById("imgFile").addEventListener("change", async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    try {
      const data_url = await resizeImage(f);
      const r = await api("/api/events/admin/images", { method: "POST", body: { data_url, event_id: id || null } });
      imageId = r.image_id;
      document.getElementById("imgPrev").innerHTML = `<img src="${esc(r.image_url)}" alt="" />`;
      document.getElementById("imgRm").hidden = false;
    } catch (ex) { toast(ex.message); }
  });
  document.getElementById("cancelEv")?.addEventListener("click", () => cancelDialog(ev));
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const err = document.getElementById("formErr");
    err.innerHTML = "";
    const types = [...form.querySelectorAll(".ev-type")].map((r) => ({
      id: r.dataset.id ? +r.dataset.id : undefined, name: r.querySelector("[name=t_name]").value, price: r.querySelector("[name=t_price]").value || "0",
      qty: r.querySelector("[name=t_qty]").value, max_per_order: r.querySelector("[name=t_max]").value, description: r.querySelector("[name=t_desc]").value, active: r.dataset.active !== "0"
    }));
    const body = Object.fromEntries(["title", "starts_local", "doors_local", "ends_local", "capacity", "description", "sales_start_local", "sales_end_local"].map((k) => [k, form[k].value]));
    Object.assign(body, { status, ticket_types: types, image_id: imageId, is_free: freeBox.checked, email_header_image_id: hdrId, email_headline: form.email_headline.value });
    if (freeBox.checked) { delete body.ticket_types; body.capacity = ""; body.sales_start_local = ""; body.sales_end_local = ""; }
    const pin = freeBox.checked ? "" : form.door_pin.value.trim();
    if (pin) body.door_pin = pin; else if (document.getElementById("pinClear")?.checked) body.door_pin = "";
    const fv = form.freq.value;
    if (fv) {
      body.recurrence = {
        freq: fv.startsWith("monthly") ? "monthly" : "weekly",
        monthly_kind: fv === "monthly-dom" ? "dom" : fv === "monthly-nth" ? "nth" : null,
        weekday: +form.weekday.value, nth: +form.nth.value, month_day: +form.month_day.value,
        no_end: form.querySelector("[name=no_end]:checked")?.value === "1",
        until_local: form.querySelector("[name=no_end]:checked")?.value === "1" ? "" : form.until_local.value
      };
    } else if (ev.series) body.recurrence = { freq: "none" };
    body.sell_one_at_a_time = !freeBox.checked && !!document.getElementById("sellOne")?.checked;
    if (id && ev.series) body.scope = form.querySelector("[name=scope]:checked")?.value || "this";
    try {
      const r = await api(id ? `/api/events/admin/events/${id}` : "/api/events/admin/events", { method: id ? "PUT" : "POST", body });
      toast(id ? (body.scope === "series" ? "Series saved." : "Saved.") : (body.recurrence ? "Series created." : "Event created."));
      location.hash = `#report/${r.id}`;
    } catch (ex) { err.innerHTML = `<div class="ev-err">${esc(ex.message)}</div>`; err.scrollIntoView({ behavior: "smooth", block: "center" }); }
  });
}
function cancelDialog(ev, { scope = "this" } = {}) {
  const m = document.createElement("div");
  m.className = "ev-modal";
  const seriesQ = ev.series_id ? `<div class="ev-scope" style="margin:10px 0">
      <label><input type="radio" name="cxScope" value="this" ${scope === "this" ? "checked" : ""} /> This night only</label>
      <label><input type="radio" name="cxScope" value="series" ${scope === "series" ? "checked" : ""} /> This and future nights in the series</label>
    </div>` : "";
  m.innerHTML = `<div class="ev-modal-card" role="dialog" aria-label="Cancel event"><h3>Cancel ${esc(ev.title)}?</h3>
    <p>Ticket sales stop right away and the public page shows the event as canceled. This can't be undone.</p>
    ${seriesQ}
    <label class="ev-f"><span>Reason shown to buyers (optional)</span><input id="cxReason" maxlength="300" placeholder="e.g. Weather. Watch for a new date." /></label>
    <label class="ev-check" style="margin-top:10px"><input type="checkbox" id="cxRefund" checked /> Refund paid orders in full through Square</label>
    <div class="ev-sticky" style="background:none;border:0"><button class="btn btn-outline" id="cxNo">Keep event</button><button class="btn btn-forest" id="cxYes" style="background:var(--alert-text)">Cancel event</button></div></div>`;
  document.body.appendChild(m);
  m.querySelector("#cxNo").addEventListener("click", () => m.remove());
  m.querySelector("#cxYes").addEventListener("click", async () => {
    try {
      const cxScope = m.querySelector("[name=cxScope]:checked")?.value || "this";
      const r = await api(`/api/events/admin/events/${ev.id}/cancel`, { method: "POST", body: { reason: m.querySelector("#cxReason").value, refund_all: m.querySelector("#cxRefund").checked, scope: ev.series_id ? cxScope : "this" } });
      m.remove();
      toast(`Event canceled.${r.refunded ? ` ${r.refunded} orders refunded.` : ""}${r.failed?.length ? ` ${r.failed.length} refunds failed; see the report.` : ""}`);
      location.hash = `#report/${ev.id}`;
    } catch (e) { toast(e.message); }
  });
}

// ---------------- report ----------------
async function reportView(id) {
  setTab("list");
  const r = await api(`/api/events/admin/events/${id}/report`);
  if (!MODE) modeBar((await api("/api/events/admin/settings")).mode);
  const t = r.totals, c = r.checkins;
  const pct = c.total ? Math.round((c.checked_in / c.total) * 100) : 0;
  $v.innerHTML = `
    <div class="ev-toolbar"><div><a class="btn btn-outline btn-sm" href="#list">← Events</a></div>
      <div class="row-actions" style="display:flex;gap:6px;flex-wrap:wrap">
        ${r.event.status !== "canceled" ? `<a class="btn btn-outline btn-sm" href="#edit/${id}">Edit</a>` : ""}
        <a class="btn btn-outline btn-sm" href="/api/events/admin/events/${id}/attendees.csv">Export attendees (CSV)</a>
        <a class="btn btn-outline btn-sm" href="/checkin.html?event=${id}" target="_blank" rel="noopener">Door check-in ↗</a>
      </div></div>
    <h2 style="margin:4px 0 2px">${esc(r.event.title)} ${pill(r.event.status === "canceled" ? "canceled" : r.event.status === "draft" ? "draft" : "on_sale").replace("On sale", "Published")} ${r.event.sample ? '<span class="pill pill-warn">Sample</span>' : ""}</h2>
    <p class="muted" style="margin:0 0 14px">${esc(dlong(r.event.starts_local))} · ${esc(tm(r.event.starts_local))}${r.event.capacity ? ` · capacity ${r.event.capacity}` : ""}</p>
    ${r.event.is_free ? `<div class="card" style="margin-bottom:14px"><b>Free event, no tickets.</b> <span class="muted">Guests just come by; there are no sales, orders or check-ins to report. The public page shows Add to Google Calendar and Add to Outlook / Apple Calendar.</span>
      <div style="margin-top:10px"><a class="btn btn-outline btn-sm" href="/tickets/event?e=${encodeURIComponent(r.event.slug || "")}" target="_blank" rel="noopener">View public page ↗</a> <a class="btn btn-outline btn-sm" href="/api/public/events/${encodeURIComponent(r.event.slug || "")}/calendar.ics">Download the calendar file</a></div></div>` : ""}
    <div class="ev-kpis" ${r.event.is_free ? "hidden" : ""}>
      <div class="card kpi-card"><div class="kpi-label">Tickets sold</div><div class="kpi-value">${t.tickets}</div><div class="kpi-meta">${t.orders} orders${t.pending_tickets ? ` · ${t.pending_tickets} in checkout` : ""}</div></div>
      <div class="card kpi-card"><div class="kpi-label">Collected</div><div class="kpi-value">${money(t.collected_cents)}</div><div class="kpi-meta">after refunds</div></div>
      <div class="card kpi-card"><div class="kpi-label">Ticket sales</div><div class="kpi-value">${money(t.ticket_sales_cents)}</div><div class="kpi-meta">before fees and tax</div></div>
      <div class="card kpi-card"><div class="kpi-label">Fees · tax</div><div class="kpi-value">${money(t.fees_cents)}</div><div class="kpi-meta">tax ${money(t.tax_cents)}</div></div>
      <div class="card kpi-card"><div class="kpi-label">Refunded</div><div class="kpi-value">${money(t.refunded_cents)}</div><div class="kpi-meta">${t.refunded_orders} orders</div></div>
      <div class="card kpi-card"><div class="kpi-label">Checked in</div><div class="kpi-value">${c.checked_in} / ${c.total}</div><div class="kpi-meta">${pct}%${c.scans.already ? ` · ${c.scans.already} repeat scans` : ""}${c.scans.wrong_event ? ` · ${c.scans.wrong_event} wrong event` : ""}</div></div>
    </div>
    <div class="card" style="margin-bottom:14px"><div class="card-header"><h3 class="card-title">By ticket type</h3></div><div class="ev-scroll">
      <table class="ev-table"><thead><tr><th>Type</th><th class="num">Price</th><th class="num">Sold</th><th class="num">Of</th><th class="num">Refunded</th><th class="num">Checked in</th><th class="num">Ticket sales</th></tr></thead>
      <tbody>${r.by_type.map((x) => `<tr><td>${esc(x.name)}${x.active ? "" : ' <span class="pill pill-neutral">hidden</span>'}</td><td class="num">${money(x.price_cents)}</td><td class="num">${x.sold}</td><td class="num">${x.qty}</td><td class="num">${x.refunded}</td><td class="num">${x.checked_in}</td><td class="num">${money(x.gross_cents)}</td></tr>`).join("")}</tbody>
      <tfoot><tr><td>Total</td><td></td><td class="num">${r.by_type.reduce((s, x) => s + x.sold, 0)}</td><td class="num">${r.by_type.reduce((s, x) => s + x.qty, 0)}</td><td class="num">${r.by_type.reduce((s, x) => s + x.refunded, 0)}</td><td class="num">${r.by_type.reduce((s, x) => s + x.checked_in, 0)}</td><td class="num">${money(r.by_type.reduce((s, x) => s + x.gross_cents, 0))}</td></tr></tfoot></table></div></div>
    <div class="card"><div class="card-header"><div><h3 class="card-title">Orders</h3><p class="card-subtitle">Refunding an order refunds the full amount on Square and makes its tickets invalid at the door.</p></div></div><div class="ev-scroll">
      <table class="ev-table"><thead><tr><th>Order</th><th>Buyer</th><th class="num">Tickets</th><th class="num">Paid</th><th>Status</th><th>Email</th><th>Rewards</th><th></th></tr></thead>
      <tbody>${r.orders.map((o) => `<tr><td>${esc(o.ref)}<br><span class="muted" style="font-size:12px">${o.paid_at ? new Date(o.paid_at).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : ""}</span></td>
        <td><b>${esc(o.buyer_name)}</b><br><span class="muted" style="font-size:12px">${esc(o.buyer_email)}${o.buyer_phone ? ` · ${esc(String(o.buyer_phone).replace(/^\+?1?(\d{3})(\d{3})(\d{4})$/, "($1) $2-$3"))}` : ""}</span></td>
        <td class="num">${o.qty}</td><td class="num">${money(o.total_cents)}</td>
        <td>${o.status === "refunded" ? `<span class="pill pill-alert">Refunded</span><br><span class="muted" style="font-size:12px">${esc(o.refunded_by_name || "")}${o.refund_reason ? `: ${esc(o.refund_reason)}` : ""}</span>` : '<span class="pill pill-ok">Paid</span>'}${o.oversold ? ' <span class="pill pill-warn" title="Paid after the hold ran out while the event was full">Over capacity</span>' : ""}</td>
        <td>${emailPill(o.email_status)}${o.email_sent_at ? `<br><span class="muted" style="font-size:12px">${new Date(o.email_sent_at).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}</span>` : ""}</td>
        <td class="muted" style="font-size:12px;max-width:220px">${esc(o.loyalty_note || "")}</td>
        <td><div class="ev-acts">${o.status === "paid" ? `<button class="btn btn-sm btn-outline" data-resend="${o.id}" data-name="${esc(o.buyer_name)}" data-email="${esc(o.buyer_email)}">Resend tickets</button>` : ""}
          ${o.email_status ? `<button class="btn btn-sm btn-outline" data-viewmail="${o.id}">View email</button>` : ""}
          ${o.status === "paid" ? `<button class="btn btn-sm btn-outline" data-refund="${o.id}" data-name="${esc(o.buyer_name)}" data-amt="${o.total_cents}">Refund</button>` : ""}</div></td></tr>`).join("") || '<tr><td colspan="8" class="muted">No orders yet.</td></tr>'}</tbody></table></div></div>`;
  $v.querySelectorAll("[data-resend]").forEach((b) => b.addEventListener("click", async () => {
    if (!confirm(`Email the tickets again to ${b.dataset.name} (${b.dataset.email})?`)) return;
    try {
      const x = await api(`/api/events/admin/orders/${b.dataset.resend}/resend`, { method: "POST", body: {} });
      toast(x.status === "sent" ? `Tickets emailed to ${x.to}.` : x.status === "failed" ? `Email failed: ${x.error}` : "Saved as a preview (email sending isn't on yet).");
      if (x.status === "preview" || x.status === "not_configured") window.open(x.preview_url, "_blank", "noopener");
      reportView(id);
    } catch (e) { toast(e.message); }
  }));
  $v.querySelectorAll("[data-viewmail]").forEach((b) => b.addEventListener("click", async () => {
    try {
      const x = await api(`/api/events/admin/orders/${b.dataset.viewmail}/emails`);
      const last = x.emails[0];
      if (last) window.open(last.preview_url || `/api/events/admin/emails/${last.id}`, "_blank", "noopener"); else toast("No email yet.");
    } catch (e) { toast(e.message); }
  }));
  $v.querySelectorAll("[data-refund]").forEach((b) => b.addEventListener("click", async () => {
    const reason = prompt(`Refund ${money(+b.dataset.amt)} to ${b.dataset.name}? Their tickets stop working.\n\nReason (optional):`, "");
    if (reason === null) return;
    try { await api(`/api/events/admin/orders/${b.dataset.refund}/refund`, { method: "POST", body: { reason } }); toast("Refunded. Tickets are no longer valid."); reportView(id); }
    catch (e) { toast(e.message); }
  }));
}

const emailPill = (s) => ({ sent: '<span class="pill pill-ok">Sent</span>', preview: '<span class="pill pill-neutral">Preview</span>', failed: '<span class="pill pill-alert">Failed</span>', not_configured: '<span class="pill pill-warn">Not set up</span>' }[s] || '<span class="muted">—</span>');
/** Make a test ticket email (sent for real only when email is fully set up and live) and open its preview. */
async function emailTest({ eventId = null, to = "" } = {}) {
  const w = window.open("", "_blank");
  try {
    const x = await api("/api/events/admin/email-test", { method: "POST", body: { to, event_id: eventId } });
    toast(x.status === "sent" ? `Test email sent to ${x.to}.` : x.status === "failed" ? `Test email failed: ${x.error}` : "Preview ready (nothing was sent).");
    if (w) w.location.href = x.preview_url; else location.href = x.preview_url;
    return x;
  } catch (e) { w?.close(); toast(e.message); return null; }
}

// ---------------- settings ----------------
async function settingsView() {
  setTab("settings");
  const d = await api("/api/events/admin/settings");
  modeBar(d.mode);
  const c = d.config;
  const chosen = new Set((c.taxes || []).map((t) => t.id));
  $v.innerHTML = `
    <form class="ev-form" id="setForm">
      <div class="card ev-form">
        <div class="ev-sect">Fees</div>
        <p class="ev-note" style="margin-top:-4px">Added to each order as a Square service charge. Leave both at 0 to absorb card fees yourself.</p>
        <div class="ev-grid2">
          <label class="ev-f"><span>Fee per paid ticket ($)</span><input name="fee_flat" inputmode="decimal" value="${dollars(c.fee_per_ticket_cents) || "0"}" /></label>
          <label class="ev-f"><span>Fee percent of ticket price (%)</span><input name="fee_pct" inputmode="decimal" value="${c.fee_pct}" /></label>
          <label class="ev-f"><span>Fee name buyers see</span><input name="fee_name" maxlength="40" value="${esc(c.fee_name)}" /></label>
          <label class="ev-check" style="align-self:end"><input type="checkbox" name="fee_taxable" ${c.fee_taxable ? "checked" : ""} /> Charge sales tax on the fee too</label>
        </div>
      </div>
      <div class="card ev-form">
        <div class="ev-sect">Sales tax</div>
        <p class="ev-note" style="margin-top:-4px">These come from your Square Dashboard (Items, Taxes). Tick the ones that apply to event tickets; Square calculates the amount. Leave all unticked if tickets aren't taxed.</p>
        ${d.square_taxes.length ? d.square_taxes.map((t) => `<label class="ev-check"><input type="checkbox" name="tax" value="${esc(t.id)}" data-name="${esc(t.name)}" data-pct="${esc(t.percentage)}" ${chosen.has(t.id) ? "checked" : ""} /> ${esc(t.name)} (${esc(t.percentage)}%)${t.enabled ? "" : " · off in Square"}</label>`).join("")
          : `<p class="muted">${d.mode === "live" ? (d.square_connected ? (d.taxes_error || "No taxes are set up in Square.") : "Connect Square to pick taxes.") : "No taxes."}</p>`}
      </div>
      <div class="card ev-form">
        <div class="ev-sect">Checkout</div>
        <div class="ev-grid2">
          <label class="ev-f"><span>Hold tickets during checkout (minutes)</span><input name="hold" inputmode="numeric" value="${c.hold_minutes}" /></label>
          <label class="ev-f"><span>Support email on Square's checkout page <small>(optional)</small></span><input name="support_email" type="email" value="${esc(c.support_email || "")}" /></label>
          <label class="ev-f"><span>Square location ID <small>(blank = the POS location or the first active one)</small></span><input name="location_id" value="${esc(c.location_id || "")}" /></label>
          <label class="ev-check" style="align-self:end"><input type="checkbox" name="rewards" ${c.rewards_checkbox ? "checked" : ""} /> Offer "Add me to GravCap rewards" at checkout</label>
        </div>
      </div>
      <div class="card ev-form">
        <div class="ev-sect">Venue</div>
        <p class="ev-note" style="margin-top:-4px">Shown on event pages, calendar files and the ticket email.</p>
        <div class="ev-grid2">
          <label class="ev-f"><span>Venue name</span><input name="venue_name" maxlength="80" value="${esc(c.venue_name || "")}" /></label>
          <label class="ev-f"><span>Phone <small>(optional)</small></span><input name="venue_phone" type="tel" maxlength="30" value="${esc(c.venue_phone || "")}" /></label>
        </div>
        <label class="ev-f"><span>Address</span><input name="venue_address" maxlength="160" value="${esc(c.venue_address || "")}" /></label>
        <label class="ev-f"><span>Where inside <small>(floor or room, e.g. "Upstairs in the music hall"; blank to leave it off)</small></span><input name="venue_floor" maxlength="120" value="${esc(c.venue_floor || "")}" /></label>
      </div>
      <div class="card ev-form" id="emailCard">
        <div class="ev-sect">Ticket email</div>
        <div class="ev-email-status ${d.email.live ? "ok" : "off"}"><b>${d.email.live ? "Sending is on." : "Not sending yet."}</b> ${esc(d.email.reason)}</div>
        <div class="ev-grid2">
          <label class="ev-f"><span>Email provider</span><select name="email_provider">
            <option value="preview" ${c.email_provider !== "brevo" ? "selected" : ""}>Preview only (save emails, don't send)</option>
            <option value="brevo" ${c.email_provider === "brevo" ? "selected" : ""}>Brevo (send for real)</option></select></label>
          <div class="ev-f"><span>Brevo API key</span><div class="ev-keyline">${d.email.brevo_key_set ? '<span class="pill pill-ok">Set</span> stored as the BREVO_API_KEY secret' : '<span class="pill pill-warn">Not set</span> add it as the BREVO_API_KEY secret (see SETUP.md)'}</div></div>
          <label class="ev-f"><span>From name</span><input name="email_from_name" maxlength="60" value="${esc(c.email_from_name || "")}" /></label>
          <label class="ev-f"><span>From address <small>(a sender verified in Brevo)</small></span><input name="email_from" type="email" maxlength="120" value="${esc(c.email_from || "")}" placeholder="tickets@gravcapbrewing.com" /></label>
          <label class="ev-f"><span>Reply-to <small>(optional, where guest replies go)</small></span><input name="email_reply_to" type="email" maxlength="120" value="${esc(c.email_reply_to || "")}" placeholder="hello@gravcapbrewing.com" /></label>
          <label class="ev-f"><span>Default headline</span><input name="email_default_headline" maxlength="80" value="${esc(c.email_default_headline || "")}" /></label>
        </div>
        <div class="ev-f"><span>Default header picture <small>(used when an event has no header or picture of its own)</small></span>
          <div class="ev-img"><div class="ev-img-prev ev-img-wide" id="defHdrPrev">${d.default_header_url ? `<img src="${esc(d.default_header_url)}" alt="" />` : "GravCap logo header"}</div>
            <div><input type="file" id="defHdrFile" accept="image/jpeg,image/png,image/webp" hidden />
              <button type="button" class="btn btn-outline btn-sm" id="defHdrBtn">${d.default_header_url ? "Change" : "Upload"}</button>
              <button type="button" class="btn btn-outline btn-sm" id="defHdrRm" ${d.default_header_url ? "" : "hidden"}>Remove</button></div></div></div>
        <label class="ev-f"><span>"Good to know" lines <small>(one per line; the doors time is added automatically)</small></span><textarea name="email_good_to_know" maxlength="1500" rows="4">${esc(c.email_good_to_know || "")}</textarea></label>
        <div class="ev-testmail"><label class="ev-f"><span>Send a test email to</span><input id="testTo" type="email" placeholder="you@example.com" /></label>
          <button type="button" class="btn btn-outline" id="testBtn">Send test email</button></div>
        <p class="ev-note">${d.email.live ? "The test goes out for real through Brevo, marked [TEST], with fake tickets that don't scan." : "Until sending is on, the test opens as a preview and nothing is sent."} Save settings first.</p>
      </div>
      <div class="card ev-form">
        <div class="ev-sect">Links</div>
        <label class="ev-f"><span>Public tickets page</span><span class="ev-copy"><input readonly value="${esc(d.public_url)}" /></span></label>
        <label class="ev-f"><span>Door check-in (staff phones)</span><span class="ev-copy"><input readonly value="${esc(d.checkin_url)}" /></span></label>
        ${d.mode === "sample" ? `<div style="display:flex;gap:8px;flex-wrap:wrap"><button type="button" class="btn btn-outline btn-sm" data-sample="load">Reload sample events</button><button type="button" class="btn btn-outline btn-sm" data-sample="remove">Remove sample events</button></div>` : ""}
      </div>
      <div id="setErr"></div>
      <div class="ev-sticky"><button class="btn btn-forest" type="submit">Save settings</button></div>
    </form>`;
  const f = document.getElementById("setForm");
  let defHdr = c.email_default_header_image_id || null;
  document.getElementById("defHdrBtn").addEventListener("click", () => document.getElementById("defHdrFile").click());
  document.getElementById("defHdrRm").addEventListener("click", () => { defHdr = null; document.getElementById("defHdrPrev").textContent = "GravCap logo header"; document.getElementById("defHdrRm").hidden = true; });
  document.getElementById("defHdrFile").addEventListener("change", async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    try {
      const r = await api("/api/events/admin/images", { method: "POST", body: { data_url: await resizeImage(file), event_id: null } });
      defHdr = r.image_id;
      document.getElementById("defHdrPrev").innerHTML = `<img src="${esc(r.image_url)}" alt="" />`;
      document.getElementById("defHdrRm").hidden = false;
    } catch (ex) { toast(ex.message); }
  });
  document.getElementById("testBtn").addEventListener("click", () => {
    const to = document.getElementById("testTo").value.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(to)) { toast("Enter the email address for the test."); return; }
    emailTest({ to });
  });
  f.addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      await api("/api/events/admin/settings", { method: "PUT", body: {
        fee_per_ticket_cents: Math.round(parseFloat(f.fee_flat.value || "0") * 100), fee_pct: parseFloat(f.fee_pct.value || "0"), fee_name: f.fee_name.value, fee_taxable: f.fee_taxable.checked,
        taxes: [...f.querySelectorAll("[name=tax]:checked")].map((x) => ({ id: x.value, name: x.dataset.name, percentage: x.dataset.pct })),
        hold_minutes: +f.hold.value, support_email: f.support_email.value, location_id: f.location_id.value, rewards_checkbox: f.rewards.checked,
        venue_name: f.venue_name.value, venue_address: f.venue_address.value, venue_floor: f.venue_floor.value, venue_phone: f.venue_phone.value,
        email_provider: f.email_provider.value, email_from_name: f.email_from_name.value, email_from: f.email_from.value, email_reply_to: f.email_reply_to.value,
        email_default_headline: f.email_default_headline.value, email_default_header_image_id: defHdr, email_good_to_know: f.email_good_to_know.value
      } });
      settingsView();
      toast("Settings saved.");
      document.getElementById("setErr").innerHTML = "";
    } catch (ex) { document.getElementById("setErr").innerHTML = `<div class="ev-err">${esc(ex.message)}</div>`; }
  });
  f.querySelectorAll("[data-sample]").forEach((b) => b.addEventListener("click", async () => {
    await api("/api/events/admin/sample", { method: "POST", body: { action: b.dataset.sample } });
    toast(b.dataset.sample === "remove" ? "Sample events removed." : "Sample events loaded.");
  }));
}

async function route() {
  const [name, id, extra] = (location.hash.slice(1) || "list").split("/");
  try {
    if (name === "new") await editView(null);
    else if (name === "edit") await editView(+id, { scopeDefault: extra === "series" ? "series" : "this" });
    else if (name === "report") await reportView(+id);
    else if (name === "settings") await settingsView();
    else await listView();
    window.scrollTo(0, 0);
  } catch (e) {
    $v.innerHTML = `<div class="card">${esc(e.message)}</div>`;
  }
}
window.addEventListener("hashchange", route);
route();
