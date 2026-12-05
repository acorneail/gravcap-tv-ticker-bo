import { api, esc, money, num1, pct, fmtDate, fmtShift, hours, localHHMM, toast, statusPill, requestSummary, REQUEST_LABELS, signOut, TZ } from "./common.js";
import { securityCardHtml, startTotpOnly } from "./security-setup.js";
import { createPasskey, passkeyAbortMessage } from "./webauthn.js";
import { loadGroups, groupsHeader, groupsCell, bindGroups } from "./staff-groups.js";
import { mountDevices } from "./devices-admin.js";
import { mountServerLinks } from "./server-links-admin.js";
import { mountDrinks } from "./drinks-admin.js";
import { mountHr, mountHrAlerts, mountHrSettings, refreshHrBadge } from "./hr-admin.js";
import { MAPPABLE_FIELDS, VENDORS, guessMapping, mappingFromSaved, mappingToSaved, mappingErrors, applyMapping, parseDate } from "./shared/parsers.js";

const view = document.getElementById("view");
const TITLES = {
  dashboard: "Dashboard", uploads: "Purchases / Uploads", costs: "Costs & Prices", pours: "Pour Analysis",
  variance: "Liquor Variance", staff: "Staff & Schedules", requests: "Schedule Requests", drinks: "Drink Check-ins", hr: "HR Documents", xero: "Xero", settings: "Settings"
};
const EX = `<span class="example-badge">Example data</span>`;
let status = null;
let me = null;

// ---------- shell ----------
async function boot() {
  const r = await api("/api/me");
  if (!r.user) { location.href = "/login.html"; return; }
  if (r.user.role !== "admin") { location.href = "/my-schedule.html"; return; }
  if (r.user.needs_enroll) { location.href = "/login.html"; return; }
  me = r.user;
  document.getElementById("whoami").textContent = me.name;
  document.getElementById("adminShell").hidden = false;
  await refreshStatus();
  refreshHrBadge();
  window.addEventListener("hashchange", render);
  render();
}

async function refreshStatus() {
  status = await api("/api/status");
  document.getElementById("exampleBadge").hidden = !status.example.any;
  document.getElementById("sqStatusText").textContent = status.square.connected ? "Connected" : status.square.configured ? "Not connected" : "Example mode";
  document.getElementById("xeroStatusText").textContent = status.xero.connected ? "Connected" : status.xero.configured ? "Not connected" : "Example mode";
  document.querySelectorAll("[data-pending-badge]").forEach((b) => { b.textContent = status.pending_requests; b.hidden = !status.pending_requests; });
}

function currentRoute() {
  const [name, query] = location.hash.replace(/^#/, "").split("?");
  return { name: TITLES[name] ? name : "dashboard", params: new URLSearchParams(query || "") };
}

async function render() {
  const { name, params } = currentRoute();
  document.getElementById("topbarTitle").textContent = TITLES[name];
  document.title = `${TITLES[name]} · GRAVCAP BREWING`;
  document.querySelectorAll("[data-route]").forEach((b) => b.classList.toggle("active", b.dataset.route === name));
  document.getElementById("moreNavBtn").classList.toggle("active", ["uploads", "costs", "variance", "drinks", "hr", "xero", "settings"].includes(name));
  closeMore();
  view.innerHTML = `<p class="muted">Loading…</p>`;
  try { await SCREENS[name](params); if (name === "dashboard" || name === "staff") await mountHrAlerts(view); } catch (e) { view.innerHTML = `<div class="card"><p class="error-text">${esc(e.message)}</p></div>`; }
  window.scrollTo(0, 0);
}

function go(name, query = "") { const h = `#${name}${query ? "?" + query : ""}`; if (location.hash === h) render(); else location.hash = h; }

document.addEventListener("click", (e) => {
  const nav = e.target.closest("[data-route]");
  if (nav) { e.preventDefault(); go(nav.dataset.route); }
});
const moreSheet = document.getElementById("moreSheet");
function closeMore() { moreSheet.hidden = true; document.getElementById("moreNavBtn").setAttribute("aria-expanded", "false"); }
document.getElementById("moreNavBtn").addEventListener("click", () => {
  moreSheet.hidden = !moreSheet.hidden;
  document.getElementById("moreNavBtn").setAttribute("aria-expanded", String(!moreSheet.hidden));
});
document.getElementById("moreSheetBackdrop").addEventListener("click", closeMore);
document.getElementById("signOutBtn").addEventListener("click", signOut);
document.getElementById("moreSignOut").addEventListener("click", signOut);

function kpi(label, value, meta = "", tag = "") {
  return `<div class="card kpi-card"><div class="kpi-label"><span>${label}</span>${tag}</div><div class="kpi-value">${value}</div><div class="kpi-meta">${meta}</div></div>`;
}
function card(title, subtitle, body, right = "") {
  return `<div class="card" style="margin-bottom:14px;"><div class="card-header"><div><h2 class="card-title">${title}</h2>${subtitle ? `<p class="card-subtitle">${subtitle}</p>` : ""}</div>${right}</div>${body}</div>`;
}
function empty(title, text) { return `<div class="empty-state"><strong>${title}</strong>${text}</div>`; }
const BUCKET_LABEL = { liquor: "Liquor", beer: "Beer", wine: "Wine", food: "Food", other: "Other" };

// ---------- screens ----------
const SCREENS = {};

SCREENS.dashboard = async (params) => {
  const period = params.get("period") || "week";
  const d = await api(`/api/dashboard?period=${period}`);
  const total = d.sales.reduce((s, r) => s + r.net, 0);
  const by = Object.fromEntries(d.sales.map((r) => [r.bucket, r.net]));
  const cogs = d.cogs.reduce((s, r) => s + r.total, 0);
  const seg = ["today", "week", "month"].map((p) => `<button class="seg-btn${p === period ? " active" : ""}" data-period="${p}">${{ today: "Today", week: "Last 7 days", month: "This month" }[p]}</button>`).join("");
  const x = d.xero || {};
  const cash = (x.bank || []).reduce((s, b) => s + b.closing, 0);
  const unpaid = (x.bills || []).reduce((s, b) => s + b.amount_due, 0);
  view.innerHTML = `
    <div class="screen-banner"><p class="screen-lead">Square sales, uploaded supplier costs, liquor variance and Xero cash, ${esc(fmtDate(d.from))} – ${esc(fmtDate(d.to))}.</p>
      <div class="screen-actions"><div class="segmented" role="group" aria-label="Period">${seg}</div>${d.example ? EX : ""}</div></div>
    <div class="grid kpi-grid">
      ${kpi("Square sales", money(total, { whole: true }), `Liquor ${money(by.liquor || 0, { whole: true })} · Beer ${money(by.beer || 0, { whole: true })}`)}
      ${kpi("Food &amp; wine", money((by.food || 0) + (by.wine || 0), { whole: true }), `Food ${money(by.food || 0, { whole: true })} · Wine ${money(by.wine || 0, { whole: true })}`)}
      ${kpi("Supplier purchases", money(cogs, { whole: true }), d.cogs.map((c) => `${esc(VENDORS[c.vendor]?.name || c.vendor)} ${money(c.total, { whole: true })}`).join(" · ") || "No uploads in this period")}
      ${kpi("Schedule requests", String(d.pending_requests), d.pending_requests ? `<a class="link" href="#requests">Review pending</a>` : "None waiting")}
    </div>
    <div class="grid two-col">
      ${card("Price alerts", "Unit cost changes on uploaded supplier sheets", d.alerts.length ? `<div class="alert-list">${d.alerts.map((a) => `
        <div class="alert-item ${a.change_pct > 0 ? "is-alert" : "is-ok"}"><div><div class="alert-title">${esc(VENDORS[a.vendor]?.name || a.vendor)} · ${esc(a.description)}</div>
        <div class="alert-desc">${money(a.prev_cents)} → ${money(a.latest_cents)} (${a.change_pct > 0 ? "+" : ""}${pct(a.change_pct)})</div></div>
        <a class="btn btn-outline btn-sm" href="#costs">Review</a></div>`).join("")}</div>` : empty("No price changes", "Alerts appear when a supplier price moves past your threshold."), d.example ? EX : "")}
      ${card("Liquor variance flags", d.variance_period?.from ? `Counts ${esc(fmtDate(d.variance_period.from))} → ${esc(fmtDate(d.variance_period.to))}` : "Needs two bottle counts", d.variance_flags.length ? `<div class="alert-list">${d.variance_flags.map((v) => `
        <div class="alert-item is-alert"><div><div class="alert-title">${esc(v.name)}</div><div class="alert-desc">${num1(v.var_oz)} oz more used than rung in Square (${pct(v.var_pct)})</div></div>
        <a class="btn btn-outline btn-sm" href="#variance">Review</a></div>`).join("")}</div>` : empty("Nothing flagged", "Products over your variance threshold show here."))}
    </div>
    <div class="grid two-col">
      ${card("Top sellers", "By net sales", d.top.length ? `<div class="table-wrap"><table><thead><tr><th>Item</th><th>Type</th><th class="num">Qty</th><th class="num">Net</th></tr></thead><tbody>
        ${d.top.map((t) => `<tr><td>${esc(t.item_name)}</td><td>${esc(BUCKET_LABEL[t.bucket] || t.bucket)}</td><td class="num">${t.qty}</td><td class="num">${money(t.net)}</td></tr>`).join("")}</tbody></table></div>` : empty("No sales yet", "Sync Square in Settings."))}
      ${card("Xero cash snapshot", x.error ? esc(x.error) : "Bank balances and unpaid supplier bills", x.error ? "" : `<div class="cash-grid">
        <div class="cash-box"><div class="cash-label">Bank balances</div><div class="cash-val">${money(cash)}</div></div>
        <div class="cash-box"><div class="cash-label">Unpaid bills</div><div class="cash-val">${money(unpaid)}</div></div>
        <div class="cash-box"><div class="cash-label">Net profit (MTD)</div><div class="cash-val">${money((x.pnl || []).find((p) => /net profit/i.test(p.label))?.value || 0)}</div></div></div>`,
        `<div class="row-actions">${x.example ? EX : ""}<a class="btn btn-forest btn-sm" href="#xero">Open Xero</a></div>`)}
    </div>`;
  view.querySelectorAll("[data-period]").forEach((b) => b.addEventListener("click", () => go("dashboard", `period=${b.dataset.period}`)));
};

SCREENS.pours = async (params) => {
  const q = new URLSearchParams();
  for (const k of ["from", "to", "bucket", "member"]) if (params.get(k)) q.set(k, params.get(k));
  const d = await api(`/api/pours?${q}`);
  const bucket = params.get("bucket") || "all", member = params.get("member") || "all";
  const names = Object.fromEntries(d.team.map((t) => [t.id, t]));
  const people = [...new Set(d.cells.map((c) => c.team_member_id))];
  const cellMap = new Map(d.cells.map((c) => [`${c.team_member_id}|${c.date}`, c]));
  const nm = (id) => esc(names[id]?.name || (id === "unassigned" ? "Not attributed" : id));
  const heat = (c) => c ? `<div class="heat-cell is-${c.flag}" title="${{ ok: "On target", watch: "Watch", flag: "Flagged" }[c.flag]}"><span class="drinks">${c.drinks}</span><span class="sales">${money(c.sales_cents, { whole: true })}</span></div>` : `<div class="heat-cell is-off">Off</div>`;
  const dow = (dt) => fmtDate(dt, { weekday: "short" });
  view.innerHTML = `
    <div class="screen-banner"><p class="screen-lead">Drinks rung by each bartender in Square, by day. Heavy comps or a low average ticket get flagged. Ounce-level pours are on <a class="link" href="#variance">Liquor Variance</a>.</p>
      <div class="screen-actions">${d.example ? EX : ""}</div></div>
    <form class="filter-bar pour-filters" id="pourFilters">
      <label class="filter-field"><span>From</span><input class="input-control" type="date" name="from" value="${d.from}" /></label>
      <label class="filter-field"><span>To</span><input class="input-control" type="date" name="to" value="${d.to}" /></label>
      <label class="filter-field"><span>Category</span><select class="input-control" name="bucket">
        ${["all", "liquor", "beer", "wine"].map((b) => `<option value="${b}" ${b === bucket ? "selected" : ""}>${b === "all" ? "All drinks" : BUCKET_LABEL[b]}</option>`).join("")}</select></label>
      <label class="filter-field"><span>Employee</span><select class="input-control" name="member"><option value="all">All bartenders</option>
        ${d.team.map((t) => `<option value="${esc(t.id)}" ${t.id === member ? "selected" : ""}>${esc(t.name)}</option>`).join("")}</select></label>
    </form>
    <div class="grid kpi-grid pour-kpi-grid">
      ${kpi("Drinks rung", d.totals.drinks.toLocaleString("en-US"))}
      ${kpi("Net sales", money(d.totals.sales_cents))}
      ${kpi("Avg $ / drink", money(d.totals.house_avg_cents), "House average")}
      ${kpi("Comps + voids", money(d.totals.comps_cents + d.totals.voids_cents), `${money(d.totals.comps_cents)} comps · ${money(d.totals.voids_cents)} voids`)}
      ${kpi("Flagged shifts", String(d.totals.flagged), `Of ${d.totals.bartender_days} bartender-days`)}
    </div>
    ${card("Drinks by day and bartender", "Each cell: drinks rung and net sales", people.length ? `
      <div class="heat-mobile">${people.map((p) => `<div class="heat-mobile-row"><div class="staff-name">${nm(p)}</div><div class="staff-role">${esc(names[p]?.job_title || "")}</div>
        <div class="heat-mobile-dows">${d.days.slice(-7).map((dt) => `<span class="heat-mobile-dow">${dow(dt)}</span>`).join("")}</div>
        <div class="heat-mobile-days">${d.days.slice(-7).map((dt) => heat(cellMap.get(`${p}|${dt}`))).join("")}</div></div>`).join("")}</div>
      <div class="table-wrap heat-desktop-wrap"><table class="heat-table"><thead><tr><th>Bartender</th>${d.days.map((dt) => `<th>${esc(fmtDate(dt, { weekday: "short", day: "numeric" }))}</th>`).join("")}</tr></thead>
        <tbody>${people.map((p) => `<tr><td><div class="staff-name">${nm(p)}</div><div class="staff-role">${esc(names[p]?.job_title || "")}</div></td>${d.days.map((dt) => `<td>${heat(cellMap.get(`${p}|${dt}`))}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`
      : empty("No drink sales in this range", "Pick a different range, or sync Square in Settings."),
      `<div class="heat-legend"><span><i class="heat-swatch is-ok"></i> On target</span><span><i class="heat-swatch is-watch"></i> Watch</span><span><i class="heat-swatch is-flag"></i> Flagged</span></div>`)}
    ${card("Shift detail", "Flag rules: comps ≥ 8% of sales or avg ticket under 85% of house = Flagged; comps ≥ 3% or under 92% = Watch", d.cells.length ? `<div class="table-wrap"><table><thead><tr>
      <th>Date</th><th>Bartender</th><th class="col-hide-sm">Mix</th><th class="num">Drinks</th><th class="num">Net</th><th class="num">Avg</th><th class="num">Comps</th><th class="num col-hide-sm">Voids</th><th>Flag</th></tr></thead><tbody>
      ${d.cells.map((c) => `<tr class="${c.flag === "flag" ? "row-flag" : ""}"><td>${esc(fmtDate(c.date))}</td><td>${nm(c.team_member_id)}</td>
        <td class="col-hide-sm">${Object.entries(c.mix).map(([k, v]) => `${BUCKET_LABEL[k]} ${v}`).join(" · ")}</td><td class="num">${c.drinks}</td><td class="num">${money(c.sales_cents)}</td>
        <td class="num">${money(c.avg_cents)}</td><td class="num">${money(c.comps_cents)}</td><td class="num col-hide-sm">${money(c.voids_cents)}</td>
        <td>${c.flag === "flag" ? `<span class="pill pill-alert">Flagged</span>` : c.flag === "watch" ? `<span class="pill pill-warn">Watch</span>` : `<span class="pill pill-ok">On target</span>`}</td></tr>`).join("")}
      </tbody></table></div>` : "")}`;
  view.querySelector("#pourFilters").addEventListener("change", (e) => {
    const f = new FormData(e.currentTarget);
    go("pours", new URLSearchParams([...f.entries()]).toString());
  });
};

SCREENS.variance = async (params) => {
  const tab = params.get("tab") || "report";
  const tabs = `<div class="segmented" role="tablist">${[["report", "Variance report"], ["count", "Bottle count"], ["specs", "Products &amp; pour specs"]].map(([k, l]) =>
    `<button class="seg-btn${k === tab ? " active" : ""}" data-tab="${k}" role="tab">${l}</button>`).join("")}</div>`;
  const head = (ex) => `<div class="screen-banner"><p class="screen-lead">Liquor sold in Square (ounces, from your pour specs) vs liquor used: begin count + bottles bought on liquor uploads − end count.</p>
    <div class="screen-actions">${tabs}${ex ? EX : ""}</div></div>`;
  const bindTabs = () => view.querySelectorAll("[data-tab]").forEach((b) => b.addEventListener("click", () => go("variance", `tab=${b.dataset.tab}`)));

  if (tab === "report") {
    const q = new URLSearchParams();
    if (params.get("begin")) q.set("begin", params.get("begin"));
    if (params.get("end")) q.set("end", params.get("end"));
    const d = await api(`/api/variance?${q}`);
    const opt = (sel) => d.counts.map((c) => `<option value="${c.id}" ${sel && sel.id === c.id ? "selected" : ""}>${esc(fmtDate(c.count_date, { month: "short", day: "numeric", year: "numeric" }))} · ${esc(c.count_type)}</option>`).join("");
    if (d.needs_counts) {
      view.innerHTML = head(false) + card("Two bottle counts needed", "", empty("Add a bottle count", "Variance compares a starting count with an ending count. Save at least two counts a week or month apart.") + `<div class="row-actions"><button class="btn btn-primary" data-tab="count">Enter bottle count</button></div>`);
      return bindTabs();
    }
    const t = d.totals;
    view.innerHTML = head(d.example) + `
      <form class="filter-bar pour-filters variance-filters" id="varForm">
        <label class="filter-field"><span>Starting count</span><select class="input-control" name="begin">${opt(d.begin)}</select></label>
        <label class="filter-field"><span>Ending count</span><select class="input-control" name="end">${opt(d.end)}</select></label>
        <div class="filter-field filter-static"><span>Flag threshold</span><div class="input-control static-value">${pct(d.threshold_pct)} of ounces sold · <a class="link" href="#settings">change</a></div></div>
      </form>
      <div class="grid kpi-grid pour-kpi-grid">
        ${kpi("Used oz", num1(t.used_oz), "Begin + purchases − end")}${kpi("Sold oz", num1(t.sold_oz), "Square sales × pour specs")}
        ${kpi("Variance oz", num1(t.var_oz), `${pct(t.var_pct)} of ounces sold`)}${kpi("Variance $", money(t.var_cents), "At bottle cost")}
        ${kpi("Flagged products", String(t.flagged), `Threshold ${pct(d.threshold_pct)}`)}
      </div>
      ${card("Variance by product", "Positive variance = more poured than rung in Square", `
        <div class="variance-mobile">${d.rows.map((r) => `<article class="product-card${r.flagged ? " is-flag" : ""}">
          <div class="product-card-head"><div><div class="staff-name">${esc(r.name)}</div><div class="staff-role">${esc(r.size_label)}</div></div>${r.flagged ? `<span class="pill pill-alert">Over ${pct(d.threshold_pct)}</span>` : `<span class="pill pill-ok">On target</span>`}</div>
          <div class="product-metrics"><div><span>Used</span><strong>${num1(r.used_oz)} oz</strong></div><div><span>Sold</span><strong>${num1(r.sold_oz)} oz</strong></div>
          <div><span>Var</span><strong>${num1(r.var_oz)} oz</strong></div><div><span>Var $ / %</span><strong>${money(r.var_cents)} · ${pct(r.var_pct)}</strong></div></div>
          <div class="product-meta">Begin ${num1(r.begin)} · Bought ${num1(r.purchased)} · End ${num1(r.end)}</div>
          <div class="product-meta">Rung by: ${esc(r.bartenders.join(", ") || "—")}</div></article>`).join("")}</div>
        <div class="table-wrap variance-desktop-wrap"><table><thead><tr><th>Product</th><th class="num">Begin</th><th class="num">Bought</th><th class="num">End</th><th class="num">Used oz</th><th class="num">Sold oz</th><th class="num">Var oz</th><th class="num">Var $</th><th class="num">Var %</th><th>Flag</th><th>Bartenders who rang it</th></tr></thead><tbody>
        ${d.rows.map((r) => `<tr class="${r.flagged ? "row-flag" : ""}"><td><div class="staff-name">${esc(r.name)}</div><div class="staff-role">${esc(r.size_label)}</div></td>
          <td class="num">${num1(r.begin)}</td><td class="num">${num1(r.purchased)}</td><td class="num">${num1(r.end)}</td><td class="num">${num1(r.used_oz)}</td><td class="num">${num1(r.sold_oz)}</td>
          <td class="num"><strong>${num1(r.var_oz)}</strong></td><td class="num">${money(r.var_cents)}</td><td class="num">${pct(r.var_pct)}</td>
          <td>${r.flagged ? `<span class="pill pill-alert">Over ${pct(d.threshold_pct)}</span>` : `<span class="pill pill-ok">On target</span>`}</td><td>${esc(r.bartenders.join(", ") || "—")}</td></tr>`).join("")}
        </tbody></table></div>`)}`;
    view.querySelector("#varForm").addEventListener("change", (e) => {
      const f = new FormData(e.currentTarget);
      go("variance", `tab=report&begin=${f.get("begin")}&end=${f.get("end")}`);
    });
    return bindTabs();
  }

  if (tab === "count") {
    const [{ products }, counts] = await Promise.all([api("/api/products"), api("/api/counts")]);
    const last = Object.fromEntries(counts.last_lines.map((l) => [l.product_id, l.bottles]));
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(new Date());
    view.innerHTML = head(counts.counts.some((c) => c.is_example)) + `
      <div class="info-banner"><strong>Count partial bottles in tenths.</strong> Four full bottles and one about a third full = 4.3. Count weekly if you can; month-end works too.</div>
      ${products.length ? `<form id="countForm">
        <div class="filter-bar pour-filters">
          <label class="filter-field"><span>Count date</span><input class="input-control" type="date" name="count_date" value="${today}" required /></label>
          <label class="filter-field"><span>Count type</span><select class="input-control" name="count_type"><option value="weekly">Weekly</option><option value="monthly">Monthly / month-end</option></select></label>
          <label class="filter-field"><span>Counted by</span><input class="input-control" type="text" name="counted_by" value="${esc(me.name)}" required /></label>
        </div>
        ${card("Bottle count entry", counts.counts[0] ? `Last count ${esc(fmtDate(counts.counts[0].count_date))} is shown for reference` : "First count", `<div class="table-wrap"><table><thead><tr><th>Product</th><th>Size</th><th class="num">Last count</th><th class="num">New count</th><th class="col-hide-sm">Note</th></tr></thead><tbody>
          ${products.map((p) => `<tr><td><div class="staff-name">${esc(p.name)}</div></td><td>${esc(p.size_label)}</td><td class="num">${last[p.id] === undefined ? "—" : num1(last[p.id])}</td>
            <td class="num"><input class="input-control count-input" type="number" min="0" step="0.1" inputmode="decimal" name="p_${p.id}" aria-label="New count for ${esc(p.name)}" required /></td>
            <td class="col-hide-sm"><input class="input-control" type="text" name="n_${p.id}" maxlength="200" placeholder="Optional" aria-label="Note for ${esc(p.name)}" /></td></tr>`).join("")}
          </tbody></table></div>
          <div class="preview-footer"><span class="card-subtitle">Saved counts become the start or end of a variance period.</span><button class="btn btn-primary" type="submit">Save bottle count</button></div>`)}
      </form>` : card("Add your liquor products first", "", empty("No products yet", "Add each bottle you track on the Products &amp; pour specs tab."))}
      ${card("Recent counts", "", counts.counts.length ? `<div class="table-wrap"><table><thead><tr><th>Date</th><th>Type</th><th>Counted by</th><th class="num">Products</th></tr></thead><tbody>
        ${counts.counts.map((c) => `<tr><td>${esc(fmtDate(c.count_date, { month: "short", day: "numeric", year: "numeric" }))}</td><td>${esc(c.count_type)}</td><td>${esc(c.counted_by)}</td><td class="num">${c.products}</td></tr>`).join("")}</tbody></table></div>` : empty("No counts yet", ""))}`;
    const form = view.querySelector("#countForm");
    if (form) form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const f = new FormData(form);
      const lines = products.map((p) => ({ product_id: p.id, bottles: f.get(`p_${p.id}`), note: f.get(`n_${p.id}`) })).filter((l) => l.bottles !== "");
      try {
        await api("/api/counts", { method: "POST", body: { count_date: f.get("count_date"), count_type: f.get("count_type"), counted_by: f.get("counted_by"), lines: lines.map((l) => ({ ...l, bottles: Number(l.bottles) })) } });
        toast("Bottle count saved.");
        go("variance", "tab=report");
      } catch (ex) { toast(ex.message); }
    });
    return bindTabs();
  }

  // specs
  const d = await api("/api/products");
  view.innerHTML = head(d.products.some((p) => p.is_example)) + `
    <div class="grid two-col">
      ${card("Add a liquor product", "Each bottle you count", `<form id="prodForm" class="form-grid cols-2">
        <label class="filter-field"><span>Name</span><input class="input-control" name="name" required placeholder="Tito's Handmade Vodka" /></label>
        <label class="filter-field"><span>Bottle size</span><input class="input-control" name="size_label" required placeholder="1.75L" /></label>
        <label class="filter-field"><span>Ounces per bottle</span><input class="input-control" name="bottle_oz" type="number" step="0.1" min="1" required placeholder="59.2" /></label>
        <label class="filter-field"><span>Cost per bottle ($)</span><input class="input-control" name="bottle_cost" type="number" step="0.01" min="0" placeholder="32.00" /></label>
        <div><button class="btn btn-primary" type="submit">Add product</button></div></form>
        <p class="small muted">750ml = 25.4 oz · 1L = 33.8 oz · 1.75L = 59.2 oz</p>`)}
      ${card("Add a pour spec", "How many ounces of a bottle one Square item uses", `<form id="specForm" class="form-grid">
        <label class="filter-field"><span>Product</span><select class="input-control" name="product_id" required>${d.products.map((p) => `<option value="${p.id}">${esc(p.name)} ${esc(p.size_label)}</option>`).join("")}</select></label>
        <label class="filter-field"><span>Square item name</span><input class="input-control" name="square_item_name" list="sqItems" required placeholder="Oak & Gravel Old Fashioned" />
          <datalist id="sqItems">${d.square_items.map((i) => `<option value="${esc(i)}"></option>`).join("")}</datalist></label>
        <label class="filter-field"><span>Ounces per drink</span><input class="input-control" name="oz_per_sale" type="number" step="0.25" min="0.25" value="1.5" required /></label>
        <div><button class="btn btn-primary" type="submit" ${d.products.length ? "" : "disabled"}>Save pour spec</button></div></form>`)}
    </div>
    ${card("Products and pour specs", "", d.products.length ? `<div class="table-wrap"><table><thead><tr><th>Product</th><th class="num">Oz / bottle</th><th class="num">Cost / bottle</th><th>Square items → oz per drink</th></tr></thead><tbody>
      ${d.products.map((p) => `<tr><td><div class="staff-name">${esc(p.name)}</div><div class="staff-role">${esc(p.size_label)}</div></td><td class="num">${num1(p.bottle_oz)}</td><td class="num">${money(p.bottle_cost_cents)}</td>
        <td>${p.specs.map((s) => `<span class="pill pill-neutral" style="margin:2px;">${esc(s.square_item_name)} · ${s.oz_per_sale} oz <button class="btn-link" type="button" data-del-spec="${s.id}" aria-label="Remove">✕</button></span>`).join("") || `<span class="muted small">No pour spec yet</span>`}</td></tr>`).join("")}
    </tbody></table></div>` : empty("No products yet", "Add the bottles you stock above."))}`;
  view.querySelector("#prodForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    try { await api("/api/products", { method: "POST", body: Object.fromEntries(new FormData(e.currentTarget)) }); toast("Product added."); render(); } catch (ex) { toast(ex.message); }
  });
  view.querySelector("#specForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    try { await api("/api/pour-specs", { method: "POST", body: Object.fromEntries(new FormData(e.currentTarget)) }); toast("Pour spec saved."); render(); } catch (ex) { toast(ex.message); }
  });
  view.querySelectorAll("[data-del-spec]").forEach((b) => b.addEventListener("click", async () => {
    try { await api(`/api/pour-specs/${b.dataset.delSpec}`, { method: "DELETE" }); render(); } catch (ex) { toast(ex.message); }
  }));
  bindTabs();
};

// ---------- schedule editing ----------
const utcDate = (v) => new Date(String(v).replace(" ", "T") + (String(v).endsWith("Z") ? "" : "Z"));
const stamp = (v) => utcDate(v).toLocaleString("en-US", { timeZone: TZ, month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const editedLine = (s) => (s.edited_by_name ? `Edited by ${s.edited_by_name} · ${stamp(s.edited_at)}` : "");
function shiftTags(s) {
  if (s.pending_square) return `<span class="tag-sq">Update in Square</span>`;
  if (s.edited_by_name) return `<span class="tag-edited">Edited in app</span>`;
  return "";
}
function editNote(ex) {
  if (ex) return `<strong>Example schedule.</strong> Changes you make to these example shifts stay in this app only. Real shifts will go to Square once it's connected.`;
  if (status?.square?.schedule_write) return `<strong>Changes go to Square.</strong> Adding, changing or removing a shift here also updates it in Square Team and notifies the employee.`;
  return `<strong>Saved here, then update Square.</strong> Square changes are turned off, so edited shifts are marked <span class="tag-sq">Update in Square</span> until you make the same change in Square Team.`;
}

function shiftSheet({ sched, shift, memberId, date }) {
  const editing = !!shift;
  const wrap = document.createElement("div");
  wrap.className = "sheet";
  const mid = shift ? shift.team_member_id : memberId || "";
  const day = shift ? shift.date : date || sched.today;
  const member = (id) => sched.team.find((t) => t.id === id);
  const sqNote = (id) => {
    if (shift ? shift.is_example : member(id)?.is_example) return "Example schedule: this change stays in this app only.";
    return status?.square?.schedule_write ? "This change will also be made in Square and the employee is notified." : "Square changes are off, so this is saved here and marked Update in Square.";
  };
  wrap.innerHTML = `
    <button class="sheet-backdrop" type="button" aria-label="Close" data-close></button>
    <form class="sheet-panel" role="dialog" aria-modal="true" aria-labelledby="shiftSheetTitle" novalidate>
      <h2 class="sheet-title" id="shiftSheetTitle">${editing ? "Edit shift" : "Add shift"}</h2>
      <p class="card-subtitle">${editing ? "Change anything below, then save." : "Pick who is working and when. Times are Eastern."}</p>
      <div class="form-grid" style="margin-top:12px;">
        <label class="filter-field"><span>Employee</span>
          <select class="input-control" name="team_member_id" required><option value="">Choose an employee</option>
            ${sched.team.map((t) => `<option value="${esc(t.id)}"${t.id === mid ? " selected" : ""}>${esc(t.name)}${t.job_title ? ` · ${esc(t.job_title)}` : ""}</option>`).join("")}</select></label>
        <label class="filter-field"><span>Day</span><input class="input-control" type="date" name="date" value="${esc(day)}" required /></label>
        <div class="form-grid cols-2">
          <label class="filter-field"><span>Start</span><input class="input-control" type="time" name="start" value="${shift ? localHHMM(shift.start_at) : "16:00"}" required /></label>
          <label class="filter-field"><span>End</span><input class="input-control" type="time" name="end" value="${shift ? localHHMM(shift.end_at) : "22:00"}" required /></label>
        </div>
        <label class="filter-field"><span>Role (optional)</span><input class="input-control" name="job_title" maxlength="60" value="${esc(shift?.job_title || "")}" placeholder="Leave blank to use their usual role" /></label>
        <label class="filter-field"><span>Note (optional)</span><input class="input-control" name="note" maxlength="300" value="${esc(shift?.note || "")}" placeholder="e.g. Trivia night, bring change" /></label>
      </div>
      <p class="small muted" style="margin:8px 0 0;">If the end is earlier than the start, the shift ends the next day.</p>
      <p class="sq-note" data-sqnote>${esc(sqNote(mid))}</p>
      ${editing ? `<div class="shift-history" data-history><div class="small muted">Loading history…</div></div>` : ""}
      <p class="error-text" data-error hidden></p>
      <div class="sheet-actions">
        ${editing ? `<button class="btn btn-danger" type="button" data-remove>Remove shift</button>` : ""}
        <span class="spacer"></span>
        <button class="btn btn-outline" type="button" data-close>Cancel</button>
        <button class="btn btn-primary" type="submit">${editing ? "Save changes" : "Add shift"}</button>
      </div>
    </form>`;
  document.body.appendChild(wrap);
  const form = wrap.querySelector("form");
  const close = () => { wrap.remove(); document.removeEventListener("keydown", onKey); };
  function onKey(e) { if (e.key === "Escape") close(); }
  document.addEventListener("keydown", onKey);
  wrap.addEventListener("click", (e) => { if (e.target.closest("[data-close]")) close(); });
  form.team_member_id.addEventListener("change", () => { wrap.querySelector("[data-sqnote]").textContent = sqNote(form.team_member_id.value); });
  if (editing) {
    api(`/api/shifts/${encodeURIComponent(shift.id)}/history`).then((r) => {
      const box = wrap.querySelector("[data-history]");
      if (!box) return;
      box.innerHTML = r.history.length
        ? `<div class="section-title" style="margin-top:14px;">History</div>${r.history.map((h) => `<div class="hist-row"><strong>${esc(h.user_name)}</strong> · ${esc(stamp(h.at))}<div class="small muted">${esc(h.summary)}${h.square_result ? ` · ${esc(h.square_result)}` : ""}</div></div>`).join("")}`
        : `<p class="small muted" style="margin-top:12px;">Not edited in this app. It came from ${shift.is_example ? "the example schedule" : "Square"}.</p>`;
    }).catch(() => {});
  }
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const err = form.querySelector("[data-error]"); err.hidden = true;
    const btn = form.querySelector("[type=submit]"); btn.disabled = true;
    const body = Object.fromEntries(new FormData(form));
    try {
      const r = await api(editing ? `/api/shifts/${encodeURIComponent(shift.id)}` : "/api/shifts", { method: editing ? "PUT" : "POST", body });
      close();
      toast(`${editing ? "Shift updated" : "Shift added"}. ${r.square_result || ""}${r.warning ? ` Heads up: ${r.warning}` : ""}`.trim());
      render();
    } catch (ex) { err.textContent = ex.message; err.hidden = false; btn.disabled = false; }
  });
  wrap.querySelector("[data-remove]")?.addEventListener("click", () => {
    const t = member(shift.team_member_id);
    const panel = wrap.querySelector(".sheet-panel");
    const live = !shift.is_example;
    panel.outerHTML = `<div class="sheet-panel" role="alertdialog" aria-modal="true" aria-labelledby="rmTitle">
      <h2 class="sheet-title" id="rmTitle">Remove this shift?</h2>
      <div class="confirm-shift"><strong>${esc(t?.name || "Open shift")}</strong><br />${esc(fmtDate(shift.start_at, { weekday: "long", month: "short", day: "numeric" }))} · ${esc(fmtShift(shift.start_at, shift.end_at))}</div>
      <p class="small" style="margin:10px 0 0;">They will no longer see it on My Schedule, and any change request they sent for it is closed.</p>
      <p class="sq-note">${esc(shift.is_example ? "Example schedule: this stays in this app only." : status?.square?.schedule_write ? "It will also be removed in Square." : "Square changes are off, so you'll get a reminder to remove it in Square Team.")}</p>
      <p class="error-text" data-error hidden></p>
      <div class="sheet-actions"><button class="btn btn-outline" type="button" data-close>Keep shift</button><span class="spacer"></span><button class="btn btn-danger-solid" type="button" data-confirm-remove>Yes, remove shift</button></div></div>`;
    void live;
    const c = wrap.querySelector("[data-confirm-remove]");
    c.focus();
    c.addEventListener("click", async () => {
      c.disabled = true;
      try { const r = await api(`/api/shifts/${encodeURIComponent(shift.id)}`, { method: "DELETE" }); close(); toast(`Shift removed. ${r.square_result || ""}`.trim()); render(); }
      catch (ex) { const er = wrap.querySelector("[data-error]"); er.textContent = ex.message; er.hidden = false; c.disabled = false; }
    });
  });
  form.team_member_id.focus();
}

SCREENS.staff = async (params) => {
  const [staff, sched, users, groupData] = await Promise.all([api("/api/staff"), api(`/api/schedule${params.get("week") ? `?week=${params.get("week")}` : ""}`), api("/api/users"), loadGroups()]);
  const ex = staff.team.some((t) => t.is_example);
  const byCell = new Map();
  for (const s of sched.shifts) { const k = `${s.team_member_id}|${s.date}`; if (!byCell.has(k)) byCell.set(k, []); byCell.get(k).push(s); }
  const prev = new Date(Date.parse(sched.week + "T12:00:00Z") - 7 * 86400000).toISOString().slice(0, 10);
  const next = new Date(Date.parse(sched.week + "T12:00:00Z") + 7 * 86400000).toISOString().slice(0, 10);
  view.innerHTML = `
    <div class="screen-banner"><p class="screen-lead">Add, change or remove shifts right here. People and roles still come from Square Team.</p>
      <div class="screen-actions"><span class="sync-badge">Synced from Square</span>${ex ? EX : ""}<button class="btn btn-forest btn-sm" id="syncBtn">Sync from Square</button></div></div>
    <div class="info-banner is-readonly" id="editNote">${editNote(ex)}</div>
    ${card("Weekly schedule", `Week of ${esc(fmtDate(sched.week, { month: "short", day: "numeric", year: "numeric" }))} · Eastern time`, sched.team.length ? `
      <div class="schedule-mobile">${sched.days.map((d) => {
        const list = sched.shifts.filter((s) => s.date === d);
        return `<div class="day-group${d === sched.today ? " is-today" : ""}"><div class="day-group-head"><div class="day-group-title">${d === sched.today ? "Today · " : ""}${esc(fmtDate(d, { weekday: "long", month: "short", day: "numeric" }))}</div><button class="btn-add-day" type="button" data-add="|${d}">+ Add shift</button></div>
          ${list.map((s) => { const t = sched.team.find((m) => m.id === s.team_member_id);
            return `<button type="button" class="day-shift-row day-shift-btn${s.pending_square ? " is-pending" : s.edited_by_name ? " is-edited" : ""}" data-edit="${esc(s.id)}" title="${esc(editedLine(s))}" aria-label="Edit shift: ${esc(t?.name || "Open shift")} ${esc(fmtShift(s.start_at, s.end_at))}"><div><div class="staff-name">${esc(t?.name || "Open shift")}</div><div class="staff-role">${esc(s.job_title || t?.job_title || "")}</div>${shiftTags(s)}${s.edited_by_name ? `<div class="edited-line">${esc(editedLine(s))}</div>` : ""}</div><div class="day-shift-time">${esc(fmtShift(s.start_at, s.end_at))}<span>${hours(s.start_at, s.end_at)} hours · Edit ›</span></div></button>`; }).join("") || `<div class="shift-off">No one scheduled</div>`}</div>`;
      }).join("")}</div>
      <div class="table-wrap schedule-desktop-wrap"><table class="schedule-table"><thead><tr><th>Team member</th>${sched.days.map((d) => `<th class="${d === sched.today ? "is-today-col" : ""}">${esc(fmtDate(d, { weekday: "short", day: "numeric" }))}</th>`).join("")}</tr></thead><tbody>
      ${sched.team.map((t) => `<tr><td><div class="staff-name">${esc(t.name)}</div><div class="staff-role">${esc(t.job_title || "")}</div></td>
        ${sched.days.map((d) => { const l = byCell.get(`${t.id}|${d}`); const tc = d === sched.today ? "is-today-col" : "";
          return `<td class="${tc}">${l ? l.map((s) => `<button type="button" class="shift-chip shift-chip-btn${d === sched.today ? " is-today" : ""}${s.pending_square ? " is-pending" : s.edited_by_name ? " is-edited" : ""}" data-edit="${esc(s.id)}" title="${esc(editedLine(s) || "Click to edit")}" aria-label="Edit shift: ${esc(t.name)} ${esc(fmtShift(s.start_at, s.end_at))}">${esc(fmtShift(s.start_at, s.end_at))}${s.job_title && s.job_title !== t.job_title ? `<span class="shift-role">${esc(s.job_title)}</span>` : ""}${shiftTags(s)}</button>`).join("") : `<div class="shift-off">Off</div>`}<button type="button" class="cell-add" data-add="${esc(t.id)}|${d}" aria-label="Add a shift for ${esc(t.name)} on ${esc(fmtDate(d))}">+</button></td>`; }).join("")}</tr>`).join("")}
      </tbody></table></div>` : empty("No staff yet", "Sync from Square to pull your team and schedule."),
      `<div class="row-actions"><button class="btn btn-primary btn-sm" type="button" data-add="|${sched.days.includes(sched.today) ? sched.today : sched.days[0]}">+ Add shift</button><button class="btn btn-outline btn-sm" data-week="${prev}">← Prev</button><button class="btn btn-outline btn-sm" data-week="${next}">Next →</button></div>`)}
    ${sched.pending_square.length ? card("Changes to make in Square", "Saved in this app. Make the same change in Square Team, then tap Done.", sched.pending_square.map((p) => `<div class="sq-todo"><div><span class="tag-sq">${{ add: "Add", edit: "Change", remove: "Remove" }[p.pending_square]} in Square</span> <strong>${esc(p.employee_name || "Open shift")}</strong> · ${esc(fmtDate(p.start_at))} ${esc(fmtShift(p.start_at, p.end_at))}<div class="edited-line">${esc(editedLine(p))}</div></div><button class="btn btn-outline btn-sm" type="button" data-sqdone="${esc(p.id)}">Done in Square</button></div>`).join(""), `<span class="pill pill-warn">${sched.pending_square.length} to do</span>`) : ""}
    ${card("Staff from Square", staff.last_sync ? `Last sync ${esc(new Date(staff.last_sync).toLocaleString("en-US", { timeZone: TZ }))}` : "Example roster until Square is connected", `<div class="table-wrap"><table><thead><tr><th>Name</th><th>Role</th><th>App login</th><th></th></tr></thead><tbody>
      ${staff.team.map((t) => `<tr><td><div class="staff-name">${esc(t.name)}</div><div class="staff-role">${esc(t.email || "")}</div></td><td>${esc(t.job_title || "—")}</td>
        <td>${t.login_email ? (t.login_disabled ? `<span class="pill pill-neutral">Turned off</span>` : `<span class="pill pill-ok">${esc(t.login_email)}</span>`) : `<span class="pill pill-neutral">No login</span>`}</td>
        <td>${t.login_email ? "" : `<button class="btn btn-outline btn-sm" data-invite="${esc(t.id)}">Invite</button>`}</td></tr>`).join("")}
    </tbody></table></div>`, `<span class="pill pill-forest">${staff.team.length} active</span>`)}
    <div id="inviteBox"></div>
    ${card("App logins", "Managers see everything. Employees see My Schedule plus the recipe books for their groups.", `<div class="table-wrap"><table class="login-table"><thead><tr><th>Name</th><th>Email</th><th>Role</th>${groupsHeader()}<th>Linked to</th><th></th></tr></thead><tbody>
      ${users.users.map((u) => `<tr><td>${esc(u.name)}</td><td>${esc(u.email)}</td><td>${u.role === "admin" ? "Manager" : "Employee"}</td>${groupsCell(u, groupData)}<td>${esc(u.team_member_name || "—")}</td>
        <td class="login-actions">${u.disabled ? `<span class="pill pill-neutral">Off</span> <button class="btn btn-outline btn-sm" data-enable="${u.id}" data-name="${esc(u.name)}">Turn login back on</button>` : `${u.has_2fa ? `<span class="pill pill-ok">2-step on</span>` : u.role === "admin" ? `<span class="pill pill-warn">2-step needed</span>` : `<span class="pill pill-neutral">Password only</span>`}
          ${u.id !== me.id && u.has_2fa ? `<button class="btn btn-outline btn-sm" data-reset2fa="${u.id}" data-name="${esc(u.name)}">Reset 2-step login</button>` : ""}
          ${u.id === me.id ? "" : `<button class="btn btn-danger btn-sm" data-disable="${u.id}">Turn off</button>`}`}</td></tr>`).join("")}
    </tbody></table></div>${users.invites.length ? `<p class="small muted">Invites waiting: ${users.invites.map((i) => esc(i.email)).join(", ")}</p>` : ""}`)}
    <div id="serverLinksMount"></div>
    <div id="devicesMount"></div>`;
  bindGroups(view, groupData);
  mountServerLinks(view.querySelector("#serverLinksMount"));
  mountDevices(view.querySelector("#devicesMount"));
  view.querySelector("#syncBtn").addEventListener("click", async (e) => {
    e.currentTarget.disabled = true;
    try { const r = await api("/api/square/sync", { method: "POST" }); toast(r.message || `Synced ${r.team} staff, ${r.shifts} shifts, ${r.sales} sale lines.`); await refreshStatus(); render(); }
    catch (ex) { toast(ex.message); e.currentTarget.disabled = false; }
  });
  view.querySelectorAll("[data-week]").forEach((b) => b.addEventListener("click", () => go("staff", `week=${b.dataset.week}`)));
  view.querySelectorAll("[data-add]").forEach((b) => b.addEventListener("click", () => { const [m, d] = b.dataset.add.split("|"); shiftSheet({ sched, memberId: m, date: d }); }));
  view.querySelectorAll("[data-edit]").forEach((b) => b.addEventListener("click", () => shiftSheet({ sched, shift: sched.shifts.find((x) => x.id === b.dataset.edit) })));
  view.querySelectorAll("[data-sqdone]").forEach((b) => b.addEventListener("click", async () => {
    b.disabled = true;
    try { await api(`/api/shifts/${encodeURIComponent(b.dataset.sqdone)}/square-done`, { method: "POST" }); toast("Marked as done in Square."); render(); } catch (ex) { toast(ex.message); b.disabled = false; }
  }));
  view.querySelectorAll("[data-disable]").forEach((b) => b.addEventListener("click", async () => {
    if (!confirm("Turn off this login? They'll be signed out.")) return;
    try { await api(`/api/users/${b.dataset.disable}/disable`, { method: "POST" }); render(); } catch (ex) { toast(ex.message); }
  }));
  view.querySelectorAll("[data-enable]").forEach((b) => b.addEventListener("click", async () => {
    if (!confirm(`Turn ${b.dataset.name}'s login back on? They can sign in again with their own password and 2-step login.`)) return;
    try { await api(`/api/users/${b.dataset.enable}/enable`, { method: "POST" }); toast("Login turned back on."); render(); } catch (ex) { toast(ex.message); }
  }));
  view.querySelectorAll("[data-reset2fa]").forEach((b) => b.addEventListener("click", async () => {
    if (!confirm(`Reset two-step login for ${b.dataset.name}? Their passkeys and authenticator app will be turned off, and they'll be signed out. They'll set it up again the next time they sign in.`)) return;
    try { await api(`/api/users/${b.dataset.reset2fa}/reset-2fa`, { method: "POST" }); toast("Two-step login was reset. Ask them to sign in and set it up again."); render(); } catch (ex) { toast(ex.message); }
  }));
  view.querySelectorAll("[data-invite]").forEach((b) => b.addEventListener("click", () => {
    const t = staff.team.find((m) => m.id === b.dataset.invite);
    const box = view.querySelector("#inviteBox");
    box.innerHTML = card(`Invite ${esc(t.name)}`, "Creates a one-time link (valid 7 days) for them to set a password. Send it by text or email yourself.", `
      <form id="inviteForm" class="form-grid cols-3">
        <label class="filter-field"><span>Name</span><input class="input-control" name="name" value="${esc(t.name)}" required /></label>
        <label class="filter-field"><span>Email they'll sign in with</span><input class="input-control" name="email" type="email" value="${esc(t.email || "")}" required /></label>
        <div style="align-self:end;"><button class="btn btn-primary" type="submit">Create invite link</button></div>
      </form><div id="inviteResult"></div>`);
    box.scrollIntoView({ behavior: "smooth" });
    box.querySelector("#inviteForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const f = Object.fromEntries(new FormData(e.currentTarget));
      try {
        const r = await api("/api/invites", { method: "POST", body: { ...f, square_team_member_id: t.id } });
        box.querySelector("#inviteResult").innerHTML = `<div class="info-banner" style="margin-top:12px;"><strong>Invite link:</strong> <input class="input-control" readonly value="${esc(r.invite_url)}" id="inviteUrl" /><p class="small muted">Copy this and send it to ${esc(f.name)}. It works once and expires ${esc(new Date(r.expires_at).toLocaleDateString("en-US"))}.</p></div>`;
        box.querySelector("#inviteUrl").select();
      } catch (ex) { toast(ex.message); }
    });
  }));
};

SCREENS.requests = async (params) => {
  const which = params.get("status") || "pending";
  const d = await api(`/api/requests?status=${which}`);
  const seg = `<div class="segmented" role="tablist">${[["pending", `Pending (${d.pending})`], ["history", "History"]].map(([k, l]) => `<button class="seg-btn${k === which ? " active" : ""}" data-status="${k}">${l}</button>`).join("")}</div>`;
  const writeNote = status.square.configured ? (status.square.connected ? "" : " Connect Square in Settings to send approvals there.") : " Square isn't connected, so approvals update the example schedule in this app only.";
  view.innerHTML = `
    <div class="screen-banner"><p class="screen-lead">Requests employees sent from My Schedule. Approving sends the change to Square when schedule writes are on; otherwise it's marked <strong>Approved: update in Square</strong>.${esc(writeNote)}</p>
      <div class="screen-actions">${seg}</div></div>
    ${d.requests.length ? d.requests.map((r) => `<article class="request-card" data-id="${r.id}">
      <div class="request-card-head"><div><div class="staff-name">${esc(r.employee_name)}</div><div class="staff-role">Sent ${esc(new Date(r.created_at + "Z").toLocaleString("en-US", { timeZone: TZ, month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }))}</div></div>${statusPill(r.status)}</div>
      <div class="request-meta">
        <div><span>Shift</span>${esc(fmtDate(r.shift_start_at, { weekday: "short", month: "short", day: "numeric" }))} · ${esc(fmtShift(r.shift_start_at, r.shift_end_at))}</div>
        <div><span>Request</span>${esc(REQUEST_LABELS[r.request_type])}</div>
        <div><span>Details</span>${esc(requestSummary(r))}</div>
      </div>
      ${r.note ? `<div class="request-note"><strong>Employee note:</strong> ${esc(r.note)}</div>` : ""}
      ${r.status === "pending" ? `<label class="filter-field"><span>Reply note (optional)</span><textarea class="input-control" data-note maxlength="500" placeholder="e.g. Approved, Sam will cover."></textarea></label>
        <div class="row-actions" style="margin-top:10px;"><button class="btn btn-primary" data-decide="approve">Approve</button><button class="btn btn-danger" data-decide="deny">Deny</button></div>`
        : `${r.admin_note ? `<div class="request-note"><strong>Your reply:</strong> ${esc(r.admin_note)}</div>` : ""}${r.square_result ? `<p class="small muted">${esc(r.square_result)}</p>` : ""}`}
    </article>`).join("") : card(which === "pending" ? "No pending requests" : "No past requests", "", empty("All caught up", "Requests from employees will show up here."))}`;
  view.querySelectorAll("[data-status]").forEach((b) => b.addEventListener("click", () => go("requests", `status=${b.dataset.status}`)));
  view.querySelectorAll("[data-decide]").forEach((b) => b.addEventListener("click", async () => {
    const el = b.closest(".request-card");
    el.querySelectorAll("button").forEach((x) => { x.disabled = true; });
    try {
      const r = await api(`/api/requests/${el.dataset.id}/decide`, { method: "POST", body: { decision: b.dataset.decide, note: el.querySelector("[data-note]").value } });
      toast(r.status === "denied" ? "Request denied." : r.status === "approved" ? "Approved." : "Approved. Update this shift in Square.");
      await refreshStatus(); render();
    } catch (ex) { toast(ex.message); el.querySelectorAll("button").forEach((x) => { x.disabled = false; }); }
  }));
};

// ---- uploads
let uploadState = null;
SCREENS.uploads = async (params) => {
  const vendor = VENDORS[params.get("vendor")] ? params.get("vendor") : "sysco";
  const [list, saved] = await Promise.all([api("/api/uploads"), api(`/api/mappings/${vendor}`)]);
  view.innerHTML = `
    <div class="screen-banner"><p class="screen-lead">Upload a supplier spreadsheet (CSV or Excel). Match the columns once and the app remembers that layout for this supplier.</p></div>
    <div class="source-tabs">${Object.values(VENDORS).map((v) => `<button class="source-card${v.key === vendor ? " active" : ""}" data-vendor="${v.key}"><span class="source-tag">${v.key === "sysco" ? "Kitchen" : v.key === "liquor" ? "Bar" : "Brewhouse"}</span><div class="source-name">${esc(v.name)}</div><div class="source-meta">${v.key === vendor && saved.mapping ? "Saved column layout" : "No saved layout yet"}</div></button>`).join("")}</div>
    ${card(`Upload a ${esc(VENDORS[vendor].name)} sheet`, saved.mapping ? `Using your saved ${esc(VENDORS[vendor].name)} columns from ${esc(fmtDate(saved.updated_at.slice(0, 10)))}` : "First upload: you'll match the columns below",
      `<div class="dropzone" id="dropzone"><div class="dropzone-title">Drop a .csv, .xlsx or .xls file here</div><div class="dropzone-sub">Nothing is saved until you press Save.</div>
        <div class="dropzone-actions"><label class="btn btn-primary file-pick">Choose file<input type="file" id="fileInput" accept=".csv,.xlsx,.xls,text/csv" /></label></div></div>
       <div id="mapArea"></div>`)}
    ${card("Upload history", "", list.uploads.length ? `<div class="table-wrap"><table><thead><tr><th>Invoice date</th><th>Supplier</th><th>File</th><th class="num">Lines</th><th class="num">Total</th><th>Xero</th><th></th></tr></thead><tbody>
      ${list.uploads.map((u) => `<tr><td>${esc(fmtDate(u.invoice_date))}</td><td>${esc(VENDORS[u.vendor]?.name || u.vendor)}${u.is_example ? ` <span class="pill pill-warn">Example</span>` : ""}</td><td class="mono">${esc(u.file_name)}</td>
        <td class="num">${u.line_count}</td><td class="num">${money(u.total_cents)}</td>
        <td>${u.xero_status === "not_sent" ? `<button class="btn btn-outline btn-sm" data-xero="${u.id}">Send to Xero as bill</button>` : u.xero_status === "example_draft" ? `<span class="pill pill-warn">Example draft</span>` : `<span class="pill pill-ok">Draft bill in Xero</span>`}</td>
        <td>${u.vendor === "liquor" ? `<button class="btn btn-outline btn-sm" data-link="${u.id}">Match bottles</button>` : ""}</td></tr>`).join("")}</tbody></table></div><div id="linkArea"></div>` : empty("No uploads yet", "Your first supplier sheet will appear here."))}`;
  view.querySelectorAll("[data-vendor]").forEach((b) => b.addEventListener("click", () => go("uploads", `vendor=${b.dataset.vendor}`)));
  const input = view.querySelector("#fileInput");
  const dz = view.querySelector("#dropzone");
  const handle = (file) => file && readSheet(file, vendor, saved.mapping);
  input.addEventListener("change", () => handle(input.files[0]));
  dz.addEventListener("dragover", (e) => { e.preventDefault(); dz.classList.add("dragover"); });
  dz.addEventListener("dragleave", () => dz.classList.remove("dragover"));
  dz.addEventListener("drop", (e) => { e.preventDefault(); dz.classList.remove("dragover"); handle(e.dataTransfer.files[0]); });
  view.querySelectorAll("[data-xero]").forEach((b) => b.addEventListener("click", async () => {
    b.disabled = true;
    try { const r = await api(`/api/uploads/${b.dataset.xero}/xero`, { method: "POST" }); toast(r.status === "example_draft" ? "Xero isn't connected, so this was marked as an example draft only." : "Draft bill created in Xero. Approve it there."); render(); }
    catch (ex) { toast(ex.message); b.disabled = false; }
  }));
  view.querySelectorAll("[data-link]").forEach((b) => b.addEventListener("click", () => showLinker(+b.dataset.link)));
};

async function readSheet(file, vendor, savedMapping) {
  if (file.size > 10 * 1024 * 1024) return toast("That file is over 10 MB.");
  if (typeof XLSX === "undefined") return toast("The spreadsheet reader didn't load. Refresh the page.");
  const buf = await file.arrayBuffer();
  let rows;
  try {
    const wb = XLSX.read(buf, { type: "array", cellDates: true });
    const ws = wb.Sheets[wb.SheetNames[0]];
    rows = XLSX.utils.sheet_to_json(ws, { header: 1, raw: true, defval: null, blankrows: false });
  } catch { return toast("Couldn't read that file. Save it as .csv or .xlsx and try again."); }
  // header row = first row with 3+ non-empty cells
  const hi = rows.findIndex((r) => r.filter((c) => c !== null && String(c).trim() !== "").length >= 3);
  if (hi === -1) return toast("Couldn't find a header row in that sheet.");
  const headers = rows[hi].map((h) => (h == null ? "" : String(h).trim()));
  const body = rows.slice(hi + 1);
  let mapping = savedMapping ? mappingFromSaved(savedMapping, headers) : {};
  const guess = guessMapping(headers);
  for (const f of MAPPABLE_FIELDS) if (mapping[f.key] === undefined && guess[f.key] !== undefined && !savedMapping) mapping[f.key] = guess[f.key];
  uploadState = { file, vendor, headers, body, mapping };
  renderMapping();
}

function renderMapping() {
  const s = uploadState;
  const area = view.querySelector("#mapArea");
  const opts = (sel) => `<option value="">— not in this file —</option>` + s.headers.map((h, i) => `<option value="${i}" ${String(sel) === String(i) ? "selected" : ""}>${esc(h || `Column ${i + 1}`)}</option>`).join("");
  const errs = mappingErrors(s.mapping);
  const res = errs.length ? null : applyMapping(s.body, s.mapping);
  area.innerHTML = `
    <h3 class="card-title" style="margin:16px 0 8px;">Match columns · ${esc(s.file.name)}</h3>
    <div class="mapping-grid">${MAPPABLE_FIELDS.map((f) => `<div class="map-field"><div class="map-label"><span>${f.label}</span>${f.required ? `<span>Required</span>` : ""}</div>
      <select class="map-select" data-field="${f.key}">${opts(s.mapping[f.key])}</select></div>`).join("")}</div>
    ${errs.length ? `<p class="error-text">${errs.map(esc).join(" ")}</p>` : `
      <div class="form-grid cols-3">
        <label class="filter-field"><span>Invoice #</span><input class="input-control" id="invNo" value="${esc(res.invoiceNumber || "")}" /></label>
        <label class="filter-field"><span>Invoice date</span><input class="input-control" type="date" id="invDate" value="${esc(res.invoiceDate || new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(new Date()))}" /></label>
      </div>
      <div class="table-wrap" style="margin-top:10px;"><table class="preview-table"><thead><tr><th>Item #</th><th>Description</th><th class="num">Qty</th><th class="num">Unit cost</th><th class="num">Line total</th></tr></thead><tbody>
        ${res.lines.slice(0, 12).map((l) => `<tr><td class="mono">${esc(l.sku || "")}</td><td>${esc(l.description)}</td><td class="num">${l.quantity}</td><td class="num">${money(l.unit_cost_cents)}</td><td class="num">${money(l.ext_cents)}</td></tr>`).join("")}
      </tbody></table></div>
      <div class="preview-footer"><span class="card-subtitle">${res.lines.length} lines · ${money(res.totalCents)}${res.skipped.length ? ` · skipped ${res.skipped.length} rows (totals or blanks)` : ""}${res.lines.length > 12 ? " · showing first 12" : ""}</span>
        <button class="btn btn-primary" id="saveUpload" ${res.lines.length ? "" : "disabled"}>Save upload &amp; remember columns</button></div>`}`;
  area.querySelectorAll("[data-field]").forEach((sel) => sel.addEventListener("change", () => {
    if (sel.value === "") delete s.mapping[sel.dataset.field]; else s.mapping[sel.dataset.field] = +sel.value;
    renderMapping();
  }));
  const btn = area.querySelector("#saveUpload");
  if (btn) btn.addEventListener("click", async () => {
    btn.disabled = true;
    try {
      const r = await api("/api/uploads", { method: "POST", body: {
        vendor: s.vendor, file_name: s.file.name, headers: s.headers, mapping: mappingToSaved(s.mapping, s.headers),
        invoice_number: area.querySelector("#invNo").value, invoice_date: parseDate(area.querySelector("#invDate").value), lines: res.lines
      } });
      toast(`Saved ${r.lines} lines (${money(r.total_cents)}).`);
      uploadState = null; render();
    } catch (ex) { toast(ex.message); btn.disabled = false; }
  });
}

async function showLinker(uploadId) {
  const [{ upload, lines }, { products }] = await Promise.all([api(`/api/uploads/${uploadId}`), api("/api/products")]);
  const area = view.querySelector("#linkArea");
  area.innerHTML = `<h3 class="card-title" style="margin:16px 0 8px;">Match bottles on ${esc(upload.file_name)}</h3>
    <p class="small muted">Linked lines count as purchased bottles in Liquor Variance (quantity × bottles per case).</p>
    <div class="table-wrap"><table><thead><tr><th>Description</th><th class="num">Qty</th><th class="num">Per case</th><th>Product</th></tr></thead><tbody>
    ${lines.map((l) => `<tr><td>${esc(l.description)}</td><td class="num">${l.quantity}</td><td class="num">${l.units_per_case}</td>
      <td><select class="input-control" data-line="${l.id}"><option value="">Not a tracked bottle</option>${products.map((p) => `<option value="${p.id}" ${p.id === l.product_id ? "selected" : ""}>${esc(p.name)} ${esc(p.size_label)}</option>`).join("")}</select></td></tr>`).join("")}
    </tbody></table></div>`;
  area.querySelectorAll("[data-line]").forEach((sel) => sel.addEventListener("change", async () => {
    try { await api(`/api/upload-lines/${sel.dataset.line}`, { method: "POST", body: { product_id: sel.value || null } }); toast("Saved."); } catch (ex) { toast(ex.message); }
  }));
  area.scrollIntoView({ behavior: "smooth" });
}

SCREENS.costs = async (params) => {
  const d = await api("/api/costs");
  const vendor = params.get("vendor") || "all";
  const rows = d.rows.filter((r) => vendor === "all" || r.vendor === vendor);
  const spark = (h) => {
    if (h.length < 2) return "";
    const max = Math.max(...h), min = Math.min(...h), span = max - min || 1;
    const pts = h.map((v, i) => `${(i / (h.length - 1)) * 60},${18 - ((v - min) / span) * 16}`).join(" ");
    return `<svg class="spark" width="62" height="20" viewBox="0 0 62 20" aria-hidden="true"><polyline fill="none" stroke="${h[h.length - 1] > h[0] ? "#9a2924" : "#1c5d36"}" stroke-width="2" points="${pts}"/></svg>`;
  };
  view.innerHTML = `
    <div class="screen-banner"><p class="screen-lead">Latest unit cost for every item on your supplier uploads, compared with the previous upload. Alert threshold: ${pct(d.threshold_pct)} (<a class="link" href="#settings">change</a>).</p>
      <div class="screen-actions"><div class="segmented">${[["all", "All"], ...Object.values(VENDORS).map((v) => [v.key, v.name])].map(([k, l]) => `<button class="seg-btn${k === vendor ? " active" : ""}" data-v="${k}">${esc(l)}</button>`).join("")}</div>${rows.some((r) => r.is_example) ? EX : ""}</div></div>
    ${card("Unit costs", `${rows.filter((r) => r.alert).length} price alerts`, rows.length ? `<div class="table-wrap"><table><thead><tr><th>Item</th><th>Supplier</th><th class="num">Previous</th><th class="num">Latest</th><th class="num">Change</th><th>Trend</th><th></th></tr></thead><tbody>
      ${rows.map((r) => `<tr><td><div class="staff-name">${esc(r.description)}</div><div class="staff-role">${esc([r.sku, r.unit].filter(Boolean).join(" · "))}</div></td><td>${esc(VENDORS[r.vendor]?.name || r.vendor)}</td>
        <td class="num">${r.prev_cents === null ? "—" : money(r.prev_cents)}</td><td class="num">${money(r.latest_cents)}</td><td class="num">${r.change_pct === null ? "—" : `${r.change_pct > 0 ? "+" : ""}${pct(r.change_pct)}`}</td>
        <td>${spark(r.history)}</td><td>${r.alert ? `<span class="pill ${r.change_pct > 0 ? "pill-alert" : "pill-ok"}">${r.change_pct > 0 ? "Price up" : "Price down"}</span>` : ""}</td></tr>`).join("")}
    </tbody></table></div>` : empty("No supplier prices yet", "Upload a supplier sheet to start tracking costs."))}`;
  view.querySelectorAll("[data-v]").forEach((b) => b.addEventListener("click", () => go("costs", `vendor=${b.dataset.v}`)));
};

SCREENS.xero = async (params) => {
  const period = params.get("period") === "ytd" ? "ytd" : "mtd";
  const d = await api(`/api/xero/summary?period=${period}`);
  view.innerHTML = `
    <div class="screen-banner"><p class="screen-lead">Read from Xero: profit &amp; loss, bank balances and unpaid supplier bills. Reconciling, payroll and sales tax stay in Xero.</p>
      <div class="screen-actions"><div class="segmented">${[["mtd", "Month to date"], ["ytd", "Year to date"]].map(([k, l]) => `<button class="seg-btn${k === period ? " active" : ""}" data-p="${k}">${l}</button>`).join("")}</div>${d.example ? EX : ""}</div></div>
    <div class="grid two-col">
      ${card("Profit &amp; loss", `${esc(fmtDate(d.from))} – ${esc(fmtDate(d.to))}`, d.pnl.length ? `<div class="table-wrap"><table><tbody>${d.pnl.map((r) => `<tr><td>${esc(r.label)}</td><td class="num"><strong>${money(r.value)}</strong></td></tr>`).join("")}</tbody></table></div>` : empty("No report rows", ""))}
      ${card("Bank balances", "", d.bank.length ? `<div class="split-list">${d.bank.map((b) => `<div class="split-row"><div class="swatch" style="background:var(--forest-900);"></div><div><div class="split-name">${esc(b.account)}</div></div><div class="split-nums"><div class="split-amt">${money(b.closing)}</div></div></div>`).join("")}</div>` : empty("No bank accounts", ""))}
    </div>
    ${card("Unpaid supplier bills", "Includes draft bills sent from uploads", d.bills.length ? `<div class="table-wrap"><table><thead><tr><th>Supplier</th><th>Bill #</th><th>Due</th><th>Status</th><th class="num">Amount due</th></tr></thead><tbody>
      ${d.bills.map((b) => `<tr><td>${esc(b.contact)}</td><td class="mono">${esc(b.number || "")}</td><td>${b.due ? esc(fmtDate(b.due)) : "—"}</td><td><span class="pill ${b.status === "DRAFT" ? "pill-warn" : "pill-neutral"}">${esc(b.status)}</span></td><td class="num">${money(b.amount_due)}</td></tr>`).join("")}
    </tbody></table></div>` : empty("No unpaid bills", ""), `<a class="btn btn-outline btn-sm" href="#uploads">New bill from upload</a>`)}`;
  view.querySelectorAll("[data-p]").forEach((b) => b.addEventListener("click", () => go("xero", `period=${b.dataset.p}`)));
};

SCREENS.drinks = async () => { await mountDrinks(view); };
SCREENS.hr = async () => { await mountHr(view); };

SCREENS.settings = async (params) => {
  await refreshStatus();
  const s = await api("/api/settings");
  const sq = status.square, xe = status.xero;
  const flash = params.get("square") || params.get("xero");
  view.innerHTML = `
    ${flash ? `<div class="info-banner">${params.get("square") ? "Square" : "Xero"}: ${esc(flash === "connected" ? "connected." : "connection was cancelled.")}</div>` : ""}
    <div class="grid two-col">
      <div class="card connect-card"><div>
        <div class="connect-head"><div style="display:flex; gap:12px; align-items:center;"><div class="service-badge service-square">SQ</div><div><h2 class="card-title">Square</h2><p class="card-subtitle">Sales, staff and schedules · ${esc(sq.mode)} mode</p></div></div>
          <span class="pill ${sq.connected ? "pill-ok" : "pill-warn"}">${sq.connected ? "Connected" : sq.configured ? "Not connected" : "Needs app keys"}</span></div>
        <p class="small muted" style="margin:12px 0 0;">${sq.configured ? `Redirect URL: <span class="mono">${esc(sq.redirect_uri)}</span>` : "Square app keys aren't set yet, so example data is used. See SETUP.md."}${sq.last_sync ? `<br>Last sync ${esc(new Date(sq.last_sync).toLocaleString("en-US", { timeZone: TZ }))}` : ""}</p></div>
        <div class="row-actions">${sq.configured ? (sq.connected ? `<button class="btn btn-outline" data-disc="square">Disconnect</button>` : `<a class="btn btn-forest" href="/api/square/connect">Connect Square</a>`) : ""}<button class="btn btn-outline" id="sqSync">${sq.connected ? "Sync now" : "Refresh example data"}</button></div></div>
      <div class="card connect-card"><div>
        <div class="connect-head"><div style="display:flex; gap:12px; align-items:center;"><div class="service-badge service-xero">X</div><div><h2 class="card-title">Xero</h2><p class="card-subtitle">P&amp;L, bank balances, bills · ${esc(xe.mode)} mode</p></div></div>
          <span class="pill ${xe.connected ? "pill-ok" : "pill-warn"}">${xe.connected ? "Connected" : xe.configured ? "Not connected" : "Needs app keys"}</span></div>
        <p class="small muted" style="margin:12px 0 0;">${xe.configured ? `Redirect URL: <span class="mono">${esc(xe.redirect_uri)}</span>` : "Xero app keys aren't set yet, so example figures are shown. See SETUP.md."}</p>
        ${xe.connected && xe.tenants.length ? `<label class="filter-field" style="margin-top:10px;"><span>Organisation</span><select class="input-control" id="tenantSel">${xe.tenants.map((t) => `<option value="${esc(t.id)}" ${t.id === xe.tenant_id ? "selected" : ""}>${esc(t.name)}</option>`).join("")}</select></label>` : ""}</div>
        <div class="row-actions">${xe.configured ? (xe.connected ? `<button class="btn btn-outline" data-disc="xero">Disconnect</button>` : `<a class="btn btn-primary" href="/api/xero/connect">Connect Xero</a>`) : ""}</div></div>
    </div>
    ${card("Thresholds &amp; Xero bill defaults", "", `<form id="settingsForm"><div class="mapping-grid">
      <div class="map-field"><div class="map-label"><span>Liquor variance flag (%)</span></div><input class="input-control" name="variance_threshold_pct" type="number" step="0.5" min="0" max="100" value="${esc(s.variance_threshold_pct)}" /></div>
      <div class="map-field"><div class="map-label"><span>Price alert (%)</span></div><input class="input-control" name="price_alert_pct" type="number" step="0.5" min="0" max="100" value="${esc(s.price_alert_pct)}" /></div>
      ${Object.values(VENDORS).map((v) => `<div class="map-field"><div class="map-label"><span>${esc(v.name)} · Xero contact</span></div><input class="input-control" name="xero_contact_${v.key}" value="${esc(s[`xero_contact_${v.key}`])}" placeholder="${esc(v.xeroContact)}" /></div>
        <div class="map-field"><div class="map-label"><span>${esc(v.name)} · Xero account code</span></div><input class="input-control" name="xero_account_${v.key}" value="${esc(s[`xero_account_${v.key}`])}" placeholder="e.g. 500" /></div>`).join("")}
    </div><button class="btn btn-primary" type="submit">Save settings</button></form>`)}
    <div id="securityCard"></div>
    ${card("Example data", "Shown until Square and Xero are connected. Every screen with example numbers has a yellow “Example data” badge.", `<div class="row-actions">
      <button class="btn btn-outline" id="exLoad">Load example data</button><button class="btn btn-danger" id="exClear" ${status.example.any ? "" : "disabled"}>Remove all example data</button></div>`)}`;
  view.querySelector("#settingsForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    try { await api("/api/settings", { method: "POST", body: Object.fromEntries(new FormData(e.currentTarget)) }); toast("Settings saved."); } catch (ex) { toast(ex.message); }
  });
  view.querySelector("#sqSync").addEventListener("click", async (e) => {
    e.currentTarget.disabled = true;
    try { const r = await api("/api/square/sync", { method: "POST" }); toast(r.message || `Synced ${r.team} staff, ${r.shifts} shifts, ${r.sales} sale lines.`); render(); } catch (ex) { toast(ex.message); }
  });
  view.querySelectorAll("[data-disc]").forEach((b) => b.addEventListener("click", async () => {
    if (!confirm(`Disconnect ${b.dataset.disc}?`)) return;
    await api(`/api/${b.dataset.disc}/disconnect`, { method: "POST" }); render();
  }));
  const ts = view.querySelector("#tenantSel");
  if (ts) ts.addEventListener("change", async () => { try { await api("/api/xero/tenant", { method: "POST", body: { tenant_id: ts.value } }); toast("Organisation saved."); } catch (ex) { toast(ex.message); } });
  view.querySelector("#exLoad").addEventListener("click", async (e) => {
    e.currentTarget.disabled = true;
    try { await api("/api/example-data/load", { method: "POST" }); toast("Example data loaded."); await refreshStatus(); render(); } catch (ex) { toast(ex.message); }
  });
  view.querySelector("#exClear").addEventListener("click", async () => {
    if (!confirm("Remove all example staff, sales, counts and uploads?")) return;
    try { await api("/api/example-data/clear", { method: "POST" }); toast("Example data removed."); await refreshStatus(); render(); } catch (ex) { toast(ex.message); }
  });
  await mountHrSettings(view);
  bindSecurityCard(view.querySelector("#securityCard"), { isAdmin: true });
};

async function bindSecurityCard(el, { isAdmin } = {}) {
  if (!el) return;
  const data = await api("/api/auth/passkeys");
  el.innerHTML = card("Sign-in security", "Fingerprint, face unlock, or an authenticator app", securityCardHtml(data));
  const codesBox = document.createElement("div");
  el.appendChild(codesBox);
  el.querySelector("[data-add-pk]")?.addEventListener("click", async (e) => {
    const btn = e.currentTarget; btn.disabled = true; btn.textContent = "Waiting for Touch ID or Face ID…";
    try {
      const started = await api("/api/auth/passkey/register/options", { method: "POST", body: {} });
      const cred = await createPasskey(started.options);
      const r = await api("/api/auth/passkey/register", { method: "POST", body: { ticket: started.ticket, credential: cred } });
      toast(`Saved “${r.name}”.`);
      if (r.recovery_codes?.length) showNewCodes(codesBox, r.recovery_codes);
      else render();
    } catch (ex) { toast(passkeyAbortMessage(ex)); btn.disabled = false; btn.textContent = "Add Touch ID / Face ID"; }
  });
  el.querySelectorAll("[data-del-pk]").forEach((b) => b.addEventListener("click", async () => {
    if (!confirm("Remove this passkey? You won't be able to use it to sign in.")) return;
    try { await api(`/api/auth/passkeys/${b.dataset.delPk}`, { method: "DELETE" }); render(); } catch (ex) { toast(ex.message); }
  }));
  el.querySelectorAll("[data-rename-pk]").forEach((b) => b.addEventListener("click", async () => {
    const name = prompt("Name this passkey", b.dataset.name || "");
    if (!name) return;
    try { await api(`/api/auth/passkeys/${b.dataset.renamePk}`, { method: "POST", body: { name } }); render(); } catch (ex) { toast(ex.message); }
  }));
  el.querySelector("[data-add-totp]")?.addEventListener("click", () => {
    const wrap = document.createElement("div"); wrap.className = "sheet";
    wrap.innerHTML = `<button class="sheet-backdrop" type="button" data-close></button><div class="sheet-panel" id="totpSheet"></div>`;
    document.body.appendChild(wrap);
    wrap.addEventListener("click", (e) => { if (e.target.closest("[data-close]")) wrap.remove(); });
    startTotpOnly(wrap.querySelector("#totpSheet"), { role: "admin", name: me.name, onDone: () => { wrap.remove(); toast("Authenticator app is on."); render(); } });
  });
  el.querySelector("[data-new-codes]")?.addEventListener("click", async () => {
    if (!confirm("Create new backup codes? Your old codes will stop working.")) return;
    try { const r = await api("/api/auth/recovery/new", { method: "POST" }); showNewCodes(codesBox, r.recovery_codes); } catch (ex) { toast(ex.message); }
  });
  void isAdmin;
}

function showNewCodes(box, codes) {
  box.innerHTML = `<div class="info-banner" style="margin-top:12px;"><strong>Save these backup codes now.</strong> You won't see them again. Each works only once.<ol class="backup-codes">${codes.map((c) => `<li><code>${esc(c)}</code></li>`).join("")}</ol></div>`;
}

boot().catch((e) => { view.innerHTML = `<p class="error-text">${esc(e.message)}</p>`; document.getElementById("adminShell").hidden = false; });
