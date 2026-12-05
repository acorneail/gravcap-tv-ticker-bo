// Public tickets pages: event list, event page + ticket picker, order/tickets page, sample checkout.
const $view = document.getElementById("tixView");
const page = document.body.dataset.page;
const qs = new URLSearchParams(location.search);

const ESC = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ESC[c]);
const money = (c) => ((Number(c) || 0) / 100).toLocaleString("en-US", { style: "currency", currency: "USD" });
const moneyShort = (c) => (c % 100 ? money(c) : `$${(c / 100).toLocaleString("en-US")}`);

async function api(path, { method = "GET", body } = {}) {
  const res = await fetch(path, { method, credentials: "same-origin", headers: body ? { "content-type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined });
  let data = {};
  try { data = await res.json(); } catch { /* none */ }
  if (!res.ok) { const e = new Error(data.error || "Something went wrong. Please try again."); e.status = res.status; throw e; }
  return data;
}

// "2026-12-04T19:00" (venue time) -> parts. The server sends venue wall time, so no time-zone math in the browser.
function parts(local) {
  if (!local) return null;
  const [d, t] = local.split("T");
  const [y, m, dd] = d.split("-").map(Number);
  const [h, mi] = t.split(":").map(Number);
  const date = new Date(Date.UTC(y, m - 1, dd, 12));
  return { date, h, mi };
}
const fmt = (date, o) => date.toLocaleDateString("en-US", { timeZone: "UTC", ...o });
function timeOf(local) {
  const p = parts(local);
  if (!p) return "";
  const ap = p.h >= 12 ? "PM" : "AM";
  const h = p.h % 12 || 12;
  return p.mi ? `${h}:${String(p.mi).padStart(2, "0")} ${ap}` : `${h} ${ap}`;
}
const longDate = (local) => fmt(parts(local).date, { weekday: "long", month: "long", day: "numeric", year: "numeric" });
const shortDate = (local) => fmt(parts(local).date, { weekday: "short", month: "short", day: "numeric" });
function dateChip(local) {
  const p = parts(local);
  return `<div class="tix-date"><span class="m">${esc(fmt(p.date, { month: "short" }))}</span><span class="d">${p.date.getUTCDate()}</span></div>`;
}
function media(ev, cls) {
  const img = ev.image_url ? `<img class="tix-photo" src="${esc(ev.image_url)}" alt="" loading="lazy" />` : `<div class="tix-ph"><img src="/assets/gravcap-logo.png" alt="" /></div>`;
  return `<div class="${cls}">${img}${dateChip(ev.starts_local)}</div>`;
}
const STATE = { free: "Free", on_sale: "On sale", sold_out: "Sold out", canceled: "Canceled", not_yet: "Not on sale yet", ended: "Sales ended", past: "Past" };
const ICON = {
  cal: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="4" width="18" height="17" rx="2"/><path d="M8 2v4M16 2v4M3 10h18"/></svg>',
  clock: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>',
  plus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="4" width="18" height="17" rx="2"/><path d="M8 2v4M16 2v4M3 10h18M12 13v5M9.5 15.5h5"/></svg>',
  dl: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 4v11M7 10l5 5 5-5M5 20h14"/></svg>',
  pin: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 21s-7-6.2-7-11a7 7 0 0 1 14 0c0 4.8-7 11-7 11z"/><circle cx="12" cy="10" r="2.5"/></svg>'
};
function showSample(on) { document.getElementById("tixSample").hidden = !on; }
function whenLine(ev) {
  let s = `${timeOf(ev.starts_local)}`;
  if (ev.ends_local) s += ` – ${timeOf(ev.ends_local)}`;
  if (ev.doors_local) s += ` · Doors ${timeOf(ev.doors_local)}`;
  return s;
}

// ---------------- list ----------------
async function listPage() {
  const d = await api("/api/public/events");
  showSample(d.sample);
  const sales = d.sales !== false;
  document.title = sales ? "Events & tickets · GravCap Brewing" : "Events · GravCap Brewing";
  const card = (e) => {
    const head = `${media(e, "tix-card-media")}
      <div class="tix-card-body">
        <h2 class="tix-card-title">${esc(e.title)}</h2>
        <div class="tix-card-when">${esc(shortDate(e.starts_local))} · ${esc(whenLine(e))}</div>
        ${e.repeats ? `<div class="tix-card-repeats">${esc(e.repeats)}</div>` : ""}
        ${e.state === "not_yet" && e.tickets_open_after_label ? `<div class="tix-card-opens">Tickets open after ${esc(e.tickets_open_after_label)}</div>` : ""}
        <div class="tix-card-foot">
          <span class="tix-from">${e.is_free ? (e.state === "free" ? "Free, no tickets needed" : "") : e.state === "on_sale" && e.from_cents != null ? (e.from_cents ? `From ${moneyShort(e.from_cents)}` : "Free") : ""}</span>
          <span>${e.sample ? '<span class="tix-badge sample">Sample</span> ' : ""}<span class="tix-badge ${esc(e.state)}">${esc(STATE[e.state] || e.state)}</span></span>
        </div>
      </div>`;
    const href = `/tickets/event?e=${encodeURIComponent(e.slug)}`;
    if (!e.is_free || !e.calendar || e.state !== "free") return `<a class="tix-card" href="${href}">${head}</a>`;
    const c = e.calendar;
    // Free night: the card opens the event page, and the calendar buttons sit right under it (no tickets).
    return `<div class="tix-card tix-card-free"><a class="tix-card-link" href="${href}">${head}</a>
      <div class="tix-card-cal">
        <a class="tix-btn tix-btn-gold tix-btn-sm" href="${esc(c.google)}" target="_blank" rel="noopener">${ICON.plus}<span>Add to Google Calendar</span></a>
        <a class="tix-btn tix-btn-forest tix-btn-sm" href="${esc(c.ics)}" download>${ICON.dl}<span>Outlook / Apple Calendar</span></a>
        ${c.outlook_web ? `<a class="tix-btn tix-btn-ghost tix-btn-sm" href="${esc(c.outlook_web)}" target="_blank" rel="noopener">Outlook.com</a>` : ""}
      </div></div>`;
  };
  const lead = sales
    ? "Get tickets for shows online: they show up right after checkout, ready to scan at the door. Free nights need no ticket, just add them to your calendar and come by."
    : "Free nights need no ticket. Add them to your calendar and come by.";
  $view.innerHTML = `
    <section class="tix-hero"><h1>Upcoming events</h1>${d.events.length ? `<p>${esc(lead)}</p>` : ""}</section>
    ${d.events.length ? `<div class="tix-grid">${d.events.map(card).join("")}</div>` : `<div class="tix-empty">No upcoming events right now.</div>`}`;
}

// Free event: no tickets, just calendar buttons.
function freePanel(ev) {
  const c = ev.calendar || {};
  if (ev.state === "past") return `<section class="tix-panel"><h2>Free event</h2><div class="tix-closed">This event already happened.</div></section>`;
  if (ev.state === "canceled") return `<section class="tix-panel"><h2>Free event</h2><div class="tix-closed">${esc(`This event was canceled.${ev.cancel_reason ? ` ${ev.cancel_reason}` : ""}`)}</div></section>`;
  return `<section class="tix-panel tix-free">
      <h2>Free, no tickets needed</h2>
      <p class="tix-free-lead">Just come by. Add it to your calendar so you don't miss it.</p>
      <div class="tix-stack">
        <a class="tix-btn tix-btn-gold" href="${esc(c.google)}" target="_blank" rel="noopener">${ICON.plus}<span>Add to Google Calendar</span></a>
        <a class="tix-btn tix-btn-forest" href="${esc(c.ics)}" download>${ICON.dl}<span>Add to Outlook / Apple Calendar</span></a>
        ${c.outlook_web ? `<a class="tix-btn tix-btn-ghost" href="${esc(c.outlook_web)}" target="_blank" rel="noopener">Add to Outlook.com</a>` : ""}
      </div>
      <p class="tix-note">The Outlook / Apple button downloads a calendar file (.ics). Open it and it lands in your calendar with the time and address.</p>
    </section>`;
}

// ---------------- event ----------------
function estimate(types, qty, cfg) {
  const lines = types.filter((t) => qty[t.id]).map((t) => ({ price: t.price_cents, qty: qty[t.id] }));
  const subtotal = lines.reduce((s, l) => s + l.price * l.qty, 0);
  const paidQty = lines.reduce((s, l) => s + (l.price > 0 ? l.qty : 0), 0);
  const fee = subtotal > 0 ? paidQty * (cfg.fee_per_ticket_cents || 0) + Math.round(subtotal * (cfg.fee_pct || 0) / 100) : 0;
  const base = subtotal + (cfg.fee_taxable ? fee : 0);
  const tax = subtotal > 0 ? (cfg.taxes || []).reduce((s, t) => s + Math.round(base * (parseFloat(t.percentage) || 0) / 100), 0) : 0;
  return { subtotal, fee, tax, total: subtotal + fee + tax, count: lines.reduce((s, l) => s + l.qty, 0) };
}
async function eventPage() {
  const slug = qs.get("e");
  let d;
  try { d = await api(`/api/public/events/${encodeURIComponent(slug || "")}`); }
  catch (e) { $view.innerHTML = `<a class="tix-back" href="/tickets/">← All events</a><div class="tix-empty">${esc(e.message)}</div>`; return; }
  const ev = d.event, cfg = d.config;
  showSample(d.sample);
  document.title = `${ev.title} · GravCap Brewing`;
  const qty = {};
  const open = ev.state === "on_sale";
  const notYet = ev.tickets_open_after_label
    ? `Tickets open after the ${ev.tickets_open_after_label} show ends.`
    : ev.sales_start_local ? `Tickets go on sale ${shortDate(ev.sales_start_local)} at ${timeOf(ev.sales_start_local)}.` : "Tickets aren't on sale yet.";
  const closedMsg = { sold_out: "Sold out", canceled: `This event was canceled.${ev.cancel_reason ? ` ${ev.cancel_reason}` : ""}`, not_yet: notYet, ended: "Online sales have ended. Tickets may be available at the door.", past: "This event already happened." }[ev.state];
  $view.innerHTML = `
    <a class="tix-back" href="/tickets/">← All events</a>
    <div class="tix-event">
      <div>
        ${media(ev, "tix-event-media")}
        <h1>${esc(ev.title)}</h1>
        <ul class="tix-facts">
          <li>${ICON.cal}<span>${esc(longDate(ev.starts_local))}</span></li>
          <li>${ICON.clock}<span>${esc(whenLine(ev))}</span></li>
          <li>${ICON.pin}<span>${esc(ev.venue.name)}<br><span class="tix-muted">${esc(ev.venue.address)}</span></span></li>
        </ul>
        ${ev.description ? `<p class="tix-desc">${esc(ev.description)}</p>` : ""}
      </div>
      ${ev.is_free ? freePanel(ev) : `<form class="tix-panel" id="buyForm" novalidate autocomplete="on">
        <h2>Tickets</h2>
        ${open ? `
          <div id="types">${ev.ticket_types.map((t) => `
            <div class="tix-type">
              <div><div class="tix-type-name">${esc(t.name)}</div>
                ${t.description ? `<div class="tix-type-sub">${esc(t.description)}</div>` : ""}
                <div class="tix-type-price">${t.price_cents ? money(t.price_cents) : "Free"}${t.sold_out ? ' <span class="tix-left">Sold out</span>' : t.left != null ? ` <span class="tix-left">Only ${t.left} left</span>` : ""}</div></div>
              <div class="tix-step" data-type="${t.id}">
                <button type="button" data-d="-1" aria-label="One fewer ${esc(t.name)}" disabled>−</button><output aria-live="polite">0</output><button type="button" data-d="1" aria-label="One more ${esc(t.name)}" ${t.sold_out ? "disabled" : ""}>+</button>
              </div>
            </div>`).join("")}</div>
          <div id="buyer" hidden>
            <div class="tix-field"><label for="bName">Name</label><input id="bName" name="name" autocomplete="name" required maxlength="80" /></div>
            <div class="tix-field"><label for="bEmail">Email</label><input id="bEmail" name="email" type="email" autocomplete="email" inputmode="email" required maxlength="120" /></div>
            <div class="tix-field"><label for="bPhone">Mobile phone <span class="tix-muted">(optional)</span></label><input id="bPhone" name="phone" type="tel" autocomplete="tel" inputmode="tel" maxlength="20" /></div>
            ${cfg.rewards_checkbox ? `<label class="tix-check"><input type="checkbox" id="bRewards" /><span>Add me to GravCap rewards with this phone number so this order earns points.</span></label>` : ""}
            <div class="tix-hp" aria-hidden="true"><label>Website <input name="website" id="bWebsite" tabindex="-1" autocomplete="off" /></label></div>
          </div>
          <div class="tix-sum" id="sum" hidden></div>
          <div id="err" role="alert"></div>
          <div class="tix-stack"><button class="tix-btn tix-btn-gold" id="buyBtn" type="submit" disabled>Choose tickets</button></div>
          <p class="tix-note">Your tickets are held for ${cfg.hold_minutes} minutes while you pay. ${d.sample ? "This is a sample checkout: nothing is charged." : "You'll pay on Square's secure checkout page, then come straight back to your tickets."}</p>`
        : `<div class="tix-closed">${esc(closedMsg || "Tickets aren't available.")}</div>`}
      </form>`}
    </div>`;
  if (!open || ev.is_free) return;
  const form = document.getElementById("buyForm");
  const render = () => {
    const est = estimate(ev.ticket_types, qty, cfg);
    for (const st of form.querySelectorAll(".tix-step")) {
      const t = ev.ticket_types.find((x) => x.id === +st.dataset.type);
      const n = qty[t.id] || 0;
      st.querySelector("output").textContent = n;
      st.querySelector('[data-d="-1"]').disabled = n <= 0;
      st.querySelector('[data-d="1"]').disabled = t.sold_out || n >= t.max_per_order || est.count >= 20;
    }
    document.getElementById("buyer").hidden = !est.count;
    const sum = document.getElementById("sum");
    sum.hidden = !est.count;
    sum.innerHTML = `
      <div><span>${est.count} ticket${est.count === 1 ? "" : "s"}</span><span>${money(est.subtotal)}</span></div>
      ${est.fee ? `<div><span>${esc(cfg.fee_name)}</span><span>${money(est.fee)}</span></div>` : ""}
      ${est.tax ? `<div><span>${esc(cfg.taxes.map((t) => t.name).join(" + "))}</span><span>${money(est.tax)}</span></div>` : ""}
      <div class="tot"><span>Total</span><span>${money(est.total)}</span></div>`;
    const btn = document.getElementById("buyBtn");
    btn.disabled = !est.count;
    btn.textContent = !est.count ? "Choose tickets" : est.total ? (d.sample ? `Continue to sample checkout · ${money(est.total)}` : `Continue to secure checkout · ${money(est.total)}`) : "Get free tickets";
  };
  form.addEventListener("click", (e) => {
    const b = e.target.closest(".tix-step button");
    if (!b) return;
    const id = +b.parentElement.dataset.type;
    qty[id] = Math.max(0, (qty[id] || 0) + Number(b.dataset.d));
    render();
  });
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const err = document.getElementById("err");
    err.innerHTML = "";
    const name = form.name.value.trim(), email = form.email.value.trim();
    if (!name || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) { err.innerHTML = `<div class="tix-error">Please enter your name and a valid email, so we can find your order.</div>`; return; }
    const btn = document.getElementById("buyBtn");
    btn.disabled = true; btn.textContent = "Holding your tickets…";
    try {
      const r = await api(`/api/public/events/${encodeURIComponent(ev.slug)}/checkout`, { method: "POST", body: {
        name, email, phone: form.phone.value, website: document.getElementById("bWebsite").value,
        rewards_opt_in: !!document.getElementById("bRewards")?.checked,
        items: Object.entries(qty).filter(([, n]) => n > 0).map(([id, n]) => ({ ticket_type_id: +id, qty: n }))
      } });
      try { localStorage.setItem("gc_last_order", r.order); } catch { /* private mode */ }
      location.href = r.next;
    } catch (ex) {
      err.innerHTML = `<div class="tix-error">${esc(ex.message)}</div>`;
      render();
    }
  });
  render();
}

// ---------------- order / my tickets ----------------
let pollTimer = null, pollUntil = 0;
async function orderPage() {
  const pid = qs.get("o");
  if (!pid) { $view.innerHTML = `<div class="tix-empty">Open the link from your confirmation to see your tickets.</div>`; return; }
  let d;
  try { d = await api(`/api/public/orders/${encodeURIComponent(pid)}`); }
  catch (e) { $view.innerHTML = `<div class="tix-empty">${esc(e.message)}</div>`; return; }
  showSample(d.sample);
  const ev = d.event;
  const myLink = `${location.origin}/tickets/order?o=${encodeURIComponent(d.order)}`;
  let head;
  if (d.status === "paid") head = `<div class="tix-status ok"><h1>You're going!</h1><p>${d.tickets.length} ticket${d.tickets.length === 1 ? "" : "s"} for ${esc(d.buyer_name)}. Show the QR code${d.tickets.length === 1 ? "" : "s"} at the door.</p></div>`;
  else if (d.status === "pending") head = `<div class="tix-status wait"><h1>Waiting for your payment</h1><p>${qs.get("back") ? "Checking with Square… this page updates by itself." : "Your tickets are held until you finish paying."}</p></div>`;
  else if (d.status === "refunded") head = `<div class="tix-status bad"><h1>This order was refunded</h1><p>The tickets below are no longer valid.</p></div>`;
  else head = `<div class="tix-status bad"><h1>${d.status === "abandoned" ? "Checkout canceled" : "Checkout timed out"}</h1><p>No payment was taken and the tickets were released. You can start again from the event page.</p></div>`;
  if (d.status === "paid") {
    const em = { sent: `We emailed your tickets to ${esc(d.buyer_email)}.`, preview: d.sample ? "Sample order: the ticket email was made as a preview, not sent." : "Your tickets are right here. Save this page's link.", failed: "We couldn't email your tickets just now. They're all here; save this page's link.", not_configured: "Your tickets are right here. Save this page's link." }[d.email_status];
    if (em) head = head.replace("</p></div>", `</p><p class="tix-email-note">${em}</p></div>`);
  }
  if (ev.canceled && d.status === "paid") head += `<div class="tix-status bad"><h1>Event canceled</h1><p>${esc(ev.cancel_reason || "This event was canceled.")} We'll be in touch about your refund.</p></div>`;
  const tickets = d.tickets.map((t) => `
    <article class="tix-ticket">
      <div class="tix-ticket-head"><b>${esc(t.type)}</b><span>Ticket ${t.seq} of ${t.of}</span></div>
      <div class="tix-ticket-body">
        ${t.qr ? `<img class="tix-qr" src="${t.qr}" alt="QR code for ticket ${esc(t.code)}" width="230" height="230" />` : `<div class="tix-void">Not valid (refunded)</div>`}
        <div class="tix-code">${esc(t.code)}</div>
        <div class="tix-ticket-who">${esc(d.buyer_name)} · ${esc(ev.title)}</div>
        ${t.checked_in ? '<span class="tix-in">Checked in</span>' : ""}
      </div>
    </article>`).join("");
  $view.innerHTML = `
    ${head}
    <div class="tix-order">
      <div>
        ${d.status === "pending" ? `<div class="tix-panel tix-noprint"><div class="tix-stack" style="margin-top:0">
            ${d.checkout_url ? `<a class="tix-btn tix-btn-gold" href="${esc(d.checkout_url)}">Finish paying</a>` : ""}
            <button class="tix-btn tix-btn-ghost" id="cancelOrder" type="button">Cancel and release my tickets</button></div>
            <p class="tix-note">Held until ${new Date(d.hold_expires_at).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })}.</p></div>` : ""}
        ${tickets ? `<div class="tix-tickets">${tickets}</div>` : ""}
      </div>
      <aside class="tix-panel">
        <div class="tix-mini-event">${dateChip(ev.starts_local)}<div><b>${esc(ev.title)}</b><div class="tix-muted" style="font-size:14px">${esc(shortDate(ev.starts_local))} · ${esc(whenLine(ev))}</div></div></div>
        <p class="tix-muted" style="font-size:14px;margin:10px 0">${esc(ev.venue.name)} · ${esc(ev.venue.address)}</p>
        <div class="tix-receipt">
          ${d.items.map((i) => `<div><span>${i.qty} × ${esc(i.name)}</span><span>${money(i.qty * i.unit_cents)}</span></div>`).join("")}
          ${d.fee_cents ? `<div><span>Fees</span><span>${money(d.fee_cents)}</span></div>` : ""}
          ${d.tax_cents ? `<div><span>Tax</span><span>${money(d.tax_cents)}</span></div>` : ""}
          <div style="font-weight:800"><span>${d.status === "paid" || d.status === "refunded" ? "Paid" : "Total"}</span><span>${money(d.total_cents)}</span></div>
        </div>
        <p class="tix-muted" style="font-size:13px;margin:10px 0 0">Order ${esc(d.ref)} · ${esc(d.buyer_email)}</p>
        ${d.status === "paid" ? `
          <div class="tix-noprint">
            <p style="font-size:14px;margin:12px 0 0"><b>View my tickets any time</b> with this private link. Save or bookmark it.</p>
            <div class="tix-link"><input readonly value="${esc(myLink)}" aria-label="Link to your tickets" id="myLink" /><button type="button" id="copyLink">Copy</button></div>
            <div class="tix-stack"><button class="tix-btn tix-btn-forest" type="button" id="printBtn">Print or save as PDF</button></div>
          </div>` : ""}
      </aside>
    </div>`;
  document.getElementById("copyLink")?.addEventListener("click", async () => {
    const inp = document.getElementById("myLink");
    try { await navigator.clipboard.writeText(inp.value); } catch { inp.select(); document.execCommand?.("copy"); }
    document.getElementById("copyLink").textContent = "Copied";
  });
  document.getElementById("printBtn")?.addEventListener("click", () => window.print());
  document.getElementById("cancelOrder")?.addEventListener("click", async () => {
    if (!confirm("Release these tickets? Nothing has been charged.")) return;
    try { await api(`/api/public/orders/${encodeURIComponent(d.order)}/cancel`, { method: "POST", body: {} }); } catch { /* reload shows the state */ }
    orderPage();
  });
  clearTimeout(pollTimer);
  if (d.status === "pending" && !d.sample) {
    if (!pollUntil) pollUntil = Date.now() + 3 * 60000;
    if (Date.now() < pollUntil) pollTimer = setTimeout(orderPage, 3000);
  }
}

// ---------------- sample checkout (stand-in for Square's hosted page) ----------------
async function samplePayPage() {
  const pid = qs.get("o");
  let d;
  try { d = await api(`/api/public/orders/${encodeURIComponent(pid || "")}`); }
  catch (e) { $view.innerHTML = `<div class="tix-empty">${esc(e.message)}</div>`; return; }
  showSample(true);
  if (d.status !== "pending") { location.replace(`/tickets/order?o=${encodeURIComponent(d.order)}`); return; }
  $view.innerHTML = `
    <div class="tix-fakepay">
      <div class="tix-panel">
        <h2>Sample checkout</h2>
        <p class="tix-muted" style="margin:0 0 10px;font-size:14px">When Square is connected, this step is Square's own secure payment page. In sample mode nothing is charged.</p>
        <div class="tix-receipt">
          <div><b>${esc(d.event.title)}</b></div>
          ${d.items.map((i) => `<div><span>${i.qty} × ${esc(i.name)}</span><span>${money(i.qty * i.unit_cents)}</span></div>`).join("")}
          ${d.fee_cents ? `<div><span>Fees</span><span>${money(d.fee_cents)}</span></div>` : ""}
          ${d.tax_cents ? `<div><span>Tax</span><span>${money(d.tax_cents)}</span></div>` : ""}
          <div style="font-weight:800;font-size:18px"><span>Total</span><span>${money(d.total_cents)}</span></div>
        </div>
        <div class="tix-card-fake">Pretend card (no real card needed)<div>•••• •••• •••• 1111</div></div>
        <div id="err" role="alert"></div>
        <div class="tix-stack">
          <button class="tix-btn tix-btn-gold" id="payBtn" type="button">Pay ${money(d.total_cents)} (sample)</button>
          <button class="tix-btn tix-btn-ghost" id="cancelBtn" type="button">Cancel</button>
        </div>
      </div>
    </div>`;
  const go = async (action) => {
    try {
      await api(`/api/public/orders/${encodeURIComponent(d.order)}/sample-pay`, { method: "POST", body: { action } });
      location.href = `/tickets/order?o=${encodeURIComponent(d.order)}${action === "pay" ? "&back=1" : ""}`;
    } catch (e) { document.getElementById("err").innerHTML = `<div class="tix-error">${esc(e.message)}</div>`; }
  };
  document.getElementById("payBtn").addEventListener("click", () => go("pay"));
  document.getElementById("cancelBtn").addEventListener("click", () => go("cancel"));
}

const run = { index: listPage, event: eventPage, order: orderPage, "sample-pay": samplePayPage }[page];
run().catch((e) => { $view.innerHTML = `<div class="tix-empty">${esc(e.message || "Something went wrong.")}</div>`; });
