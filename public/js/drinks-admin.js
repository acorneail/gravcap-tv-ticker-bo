// Manager screen: Drink Check-ins. Drink types and estimates, learned paces, recent nudges, phone alerts.
import { api, esc, toast, fmtTime, fmtDate } from "./common.js";
import { mountPush } from "./push-button.js";

const STATUS = {
  pending: ["pill-warn", "Waiting"], sending: ["pill-warn", "Sending"], sent: ["pill-ok", "Sent"],
  skipped_new_round: ["pill-neutral", "Skipped: they reordered"], skipped_canceled: ["pill-neutral", "Skipped: order canceled"],
  skipped_cap: ["pill-neutral", "Skipped: tab already nudged"], no_login: ["pill-alert", "Not sent: no linked server login"], expired: ["pill-alert", "Missed: too late"]
};
const LEVEL = { tab: "this tab", customer: "this guest", house: "the house" };
const when = (iso) => (iso ? `${fmtDate(iso, { month: "short", day: "numeric" })}, ${fmtTime(iso)}` : "");
const card = (title, subtitle, body, right = "") =>
  `<div class="card" style="margin-bottom:14px;"><div class="card-header"><div><h2 class="card-title">${title}</h2>${subtitle ? `<p class="card-subtitle">${subtitle}</p>` : ""}</div>${right}</div>${body}</div>`;

function basisText(n) {
  if (n.source === "default") return "Estimate" + (n.basis.length ? ` (${n.basis.map((b) => `${LEVEL[b.level]}: ${b.n} of ${b.needs} needed`).join(", ")})` : "");
  return "Learned from " + n.basis.filter((b) => b.used).map((b) => `${LEVEL[b.level]} (${b.n})`).join(" + ");
}

export async function mountDrinks(view) {
  if (!document.querySelector('link[href="/css/drinks-admin.css"]')) { const l = document.createElement("link"); l.rel = "stylesheet"; l.href = "/css/drinks-admin.css"; document.head.appendChild(l); }
  if (!document.querySelector('link[href="/css/push.css"]')) { const l = document.createElement("link"); l.rel = "stylesheet"; l.href = "/css/push.css"; document.head.appendChild(l); }
  const [cfg, paces, push] = await Promise.all([api("/api/drinks/config"), api("/api/drinks/paces"), api("/api/push/overview")]);
  let types = cfg.types.map((t) => ({ name: t.name, default_min: t.default_min, categories: [...t.categories] }));
  const known = new Set(cfg.known_categories);
  const s = cfg.settings;

  const ownerOf = (cat) => types.findIndex((t) => t.categories.some((c) => c.toLowerCase() === cat.toLowerCase()));
  const chips = (i) => [...known].sort((a, b) => a.localeCompare(b)).map((c) => {
    const o = ownerOf(c);
    return `<button type="button" class="kc-cat dr-cat${o === i ? " is-on" : ""}${o >= 0 && o !== i ? " is-other" : ""}" data-chip="${i}" data-cat="${esc(c)}" aria-pressed="${o === i}" title="${o >= 0 && o !== i ? `Currently in ${esc(types[o].name)}. Tap to move it here.` : ""}">${esc(c)}</button>`;
  }).join("");

  function typesHtml() {
    return types.map((t, i) => `<div class="dr-type" data-type="${i}">
      <div class="dr-type-top">
        <label class="filter-field"><span>Drink type</span><input class="input-control" data-name="${i}" value="${esc(t.name)}" maxlength="40" /></label>
        <label class="filter-field"><span>Check in after (estimate, minutes)</span><input class="input-control" type="number" inputmode="numeric" min="5" max="120" data-min="${i}" value="${t.default_min}" /></label>
        <button class="btn btn-outline btn-sm" type="button" data-remove="${i}"${types.length < 2 ? " disabled" : ""}>Remove</button>
      </div>
      <div class="dr-cats-label">Square categories that count as ${esc(t.name || "this type")}</div>
      <div class="kc-cats">${chips(i) || `<span class="muted">No categories yet.</span>`}</div>
    </div>`).join("");
  }

  const paceRows = paces.types.map((t) => `<div class="dr-prow" role="row"><div class="dr-pname" role="rowheader">${esc(t.name)}</div>
    <div class="dr-pcell" role="cell"><span class="dr-plabel">Your estimate</span><b>${t.default_min}</b><span class="dr-tag">estimate</span></div>
    ${paces.bands.map((b) => { const c = t.bands[b.key]; return `<div class="dr-pcell${c.source === "learned" ? " dr-learned" : ""}" role="cell"><span class="dr-plabel">${esc(b.label)}</span><b>${c.minutes}</b><span class="dr-tag">${c.source === "learned" ? (c.via === "all-day" ? "learned, all-day" : "learned") : "estimate"}</span><small>${c.n} sample${c.n === 1 ? "" : "s"} at this time</small></div>`; }).join("")}</div>`).join("");
  const counts = paces.nudges;
  const nudgeLine = [["sent", "sent"], ["skipped_new_round", "skipped (they reordered)"], ["skipped_cap", "skipped (tab already nudged)"], ["no_login", "not sent (no linked login)"], ["expired", "missed"], ["pending", "waiting"]]
    .filter(([k]) => counts[k]).map(([k, l]) => `<b>${counts[k]}</b> ${l}`).join(" · ") || "none yet";

  const recent = paces.recent.length ? `<div class="dr-rgrid" role="table" aria-label="Recent check-ins">
    <div class="dr-rrow dr-rhead" role="row"><div role="columnheader">Due</div><div role="columnheader">Tab</div><div role="columnheader">Server</div><div role="columnheader">Drink</div><div role="columnheader">Minutes</div><div role="columnheader">Result</div></div>
    ${paces.recent.map((n) => { const [c, l] = STATUS[n.status] || ["pill-neutral", n.status]; return `<div class="dr-rrow" role="row">
      <div role="cell" class="dr-rdue">${esc(when(n.due_at))}</div>
      <div role="cell"><b>${esc(n.tab)}</b>${n.example ? ` <span class="example-badge">Example</span>` : ""}</div>
      <div role="cell"><span class="dr-rl">Server</span>${esc(n.server || "none on the order")}</div>
      <div role="cell"><span class="dr-rl">Drink</span>${esc(n.drink_type)}</div>
      <div role="cell"><span class="dr-rl">Check in after</span><b>${n.minutes} min</b><div class="muted dr-why">${esc(basisText(n))}</div></div>
      <div role="cell"><span class="pill ${c}">${l}</span>${n.status === "sent" ? `<div class="muted dr-why">${n.push_total ? `${n.push_ok} of ${n.push_total} phone${n.push_total === 1 ? "" : "s"}` : "on their screen (no phone alerts)"}${n.acked ? " · checked in" : ""}</div>` : ""}</div></div>`; }).join("")}
    </div>` : `<div class="empty-state"><strong>No check-ins yet</strong>When a drink is rung in at the register, it shows up here.</div>`;

  const people = push.people.length ? push.people.map((p) => `<li><b>${esc(p.name)}</b> · ${p.devices} phone${p.devices === 1 ? "" : "s"}</li>`).join("") : `<li class="muted">Nobody has turned alerts on yet.</li>`;

  view.innerHTML = `
    <div class="screen-banner"><p class="screen-lead">When a server's drink order is rung in, the app waits for the pour and then a check-in time, and sends that server <b>one</b> quiet nudge: "Check on Cust 41." If the guest reorders first, the nudge is skipped and the timer learns from it.</p></div>
    ${cfg.mode === "fixture" ? `<div class="card dr-example" style="margin-bottom:14px;"><div class="card-header"><div><h2 class="card-title">Example drink tabs <span class="example-badge">Example data</span></h2>
      <p class="card-subtitle">Square isn't connected yet, so nothing real is rung in. Load a made-up night to see due, waiting, skipped and learned check-ins. They disappear when Square connects.</p></div></div>
      <div class="row-actions"><button class="btn btn-primary btn-sm" type="button" id="exLoad">Load example drink tabs</button><button class="btn btn-outline btn-sm" type="button" id="exAdd">Ring in one more drink</button>${paces.example_present ? `<button class="btn btn-outline btn-sm" type="button" id="exClear">Clear examples</button>` : ""}</div></div>` : ""}
    ${card("Drink types and check-in times", "These are estimates until the bar's own data takes over. Tap a category to put it in a drink type. Anything not in a type is ignored by the timer.",
      `<div id="drTypes">${typesHtml()}</div>
       <div class="dr-add"><label class="filter-field"><span>Add a category that isn't listed</span><input class="input-control" id="drNewCat" placeholder="Category name exactly as in Square" maxlength="60" /></label><button class="btn btn-outline btn-sm" type="button" id="drAddCat">Add category</button></div>
       <div class="row-actions" style="margin-top:12px;"><button class="btn btn-outline btn-sm" type="button" id="drAddType">Add a drink type</button><button class="btn btn-primary" type="button" id="drSave">Save drink types</button></div>`)}
    ${card("Timing and learning", "How the check-in time is worked out.",
      `<form id="drSettings"><div class="dr-grid">
        <label class="filter-field"><span>Pour and delivery time (minutes)</span><input class="input-control" type="number" name="pour_min" min="0" max="20" value="${s.pour_min}" /></label>
        <label class="filter-field"><span>Check in at this % of a learned gap</span><input class="input-control" type="number" name="lead_pct" min="50" max="100" value="${s.lead_pct}" /></label>
        <label class="filter-field"><span>Most nudges per tab</span><input class="input-control" type="number" name="max_nudges" min="1" max="3" value="${s.max_nudges}" /></label>
        <label class="filter-field"><span>Samples before a tab's own pace counts</span><input class="input-control" type="number" name="min_tab" min="1" max="10" value="${s.min_tab}" /></label>
        <label class="filter-field"><span>Samples before a rewards guest's pace counts</span><input class="input-control" type="number" name="min_customer" min="1" max="20" value="${s.min_customer}" /></label>
        <label class="filter-field"><span>Samples before the house pace counts</span><input class="input-control" type="number" name="min_house" min="3" max="100" value="${s.min_house}" /></label>
      </div>
      <p class="muted dr-how">The timer starts when the drink is rung in, plus the pour time. Learned pace = a weighted average of this tab's reorders (weight ${cfg.weights.tab}), the same rewards guest's past visits (weight ${cfg.weights.customer}, only guests who opted in) and the house pace for that drink at that time of day (weight ${cfg.weights.house}). A level counts only once it has enough samples; until then the estimate stands.</p>
      <div class="row-actions"><label class="dr-switch"><input type="checkbox" name="enabled" ${s.enabled ? "checked" : ""} /> Drink check-ins are on</label><button class="btn btn-primary" type="submit">Save timing</button></div></form>`)}
    ${card("Learned paces", `How long, in minutes after a drink arrives, a new tab will be checked on. ${paces.gaps_total} reorder${paces.gaps_total === 1 ? "" : "s"} seen so far across ${paces.tabs_seen} tab${paces.tabs_seen === 1 ? "" : "s"} this week.`,
      `<div class="dr-pgrid" role="table" aria-label="Learned check-in minutes by drink and time of day"><div class="dr-prow dr-phead" role="row"><div role="columnheader">Drink</div><div role="columnheader">Your estimate</div>${paces.bands.map((b) => `<div role="columnheader">${esc(b.label)}</div>`).join("")}</div>${paceRows}</div>
       <p class="dr-how">Each time-of-day cell uses the house pace once it has ${paces.settings.min_house} samples (or the all-day pace for that drink if it has them). A new tab can start faster or slower if the tab or the guest has their own history.</p>
       <p class="dr-how"><b>Rewards guests:</b> ${paces.guests.opted_in} opted in, ${paces.guests.with_learned_pace} with a learned pace (needs ${paces.guests.min_samples} reorders). Guests are only ever counted here, never named. Someone who leaves the rewards program has their learned pace erased.</p>
       <p class="dr-how"><b>Check-ins, last 7 days:</b> ${nudgeLine}</p>`)}
    ${card("Recent check-ins", "The latest 25, newest first.", recent)}
    ${card("Phone alerts", "Servers get the check-in on their phone. Managers can turn alerts on here too (they also use them for other alerts later).",
      `<div id="drPush" data-manual="1"></div><ul class="dr-people">${people}</ul>`)}
  `;

  const reload = () => mountDrinks(view);
  const typesBox = view.querySelector("#drTypes");
  const syncInputs = () => {
    typesBox.querySelectorAll("[data-name]").forEach((el) => { types[+el.dataset.name].name = el.value; });
    typesBox.querySelectorAll("[data-min]").forEach((el) => { types[+el.dataset.min].default_min = el.value; });
  };
  typesBox.addEventListener("click", (e) => {
    const chip = e.target.closest("[data-chip]"), rm = e.target.closest("[data-remove]");
    if (chip) {
      syncInputs();
      const i = +chip.dataset.chip, cat = chip.dataset.cat, o = ownerOf(cat);
      if (o === i) types[i].categories = types[i].categories.filter((c) => c.toLowerCase() !== cat.toLowerCase());
      else { if (o >= 0) types[o].categories = types[o].categories.filter((c) => c.toLowerCase() !== cat.toLowerCase()); types[i].categories.push(cat); }
      typesBox.innerHTML = typesHtml();
    } else if (rm && types.length > 1) { syncInputs(); types.splice(+rm.dataset.remove, 1); typesBox.innerHTML = typesHtml(); }
  });
  view.querySelector("#drAddType").addEventListener("click", () => { syncInputs(); types.push({ name: "", default_min: 25, categories: [] }); typesBox.innerHTML = typesHtml(); typesBox.querySelector(`[data-name="${types.length - 1}"]`).focus(); });
  view.querySelector("#drAddCat").addEventListener("click", () => {
    const el = view.querySelector("#drNewCat"), v = el.value.trim();
    if (!v) return;
    syncInputs(); known.add(v); el.value = ""; typesBox.innerHTML = typesHtml(); toast(`"${v}" added. Tap it in a drink type to use it.`);
  });
  view.querySelector("#drSave").addEventListener("click", async (e) => {
    syncInputs(); e.target.disabled = true;
    try { await api("/api/drinks/config", { method: "PUT", body: { types } }); toast("Drink types saved."); await reload(); } catch (ex) { toast(ex.message); e.target.disabled = false; }
  });
  view.querySelector("#drSettings").addEventListener("submit", async (e) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget), body = { enabled: f.has("enabled") };
    for (const k of ["pour_min", "lead_pct", "max_nudges", "min_tab", "min_customer", "min_house"]) body[k] = f.get(k);
    try { await api("/api/drinks/config", { method: "PUT", body: { settings: body } }); toast("Timing saved."); await reload(); } catch (ex) { toast(ex.message); }
  });
  const ex = (id, body, msg) => { const b = view.querySelector(id); if (b) b.addEventListener("click", async () => { b.disabled = true; try { await api("/api/drinks/examples", { method: "POST", body }); toast(msg); await reload(); } catch (e) { toast(e.message); b.disabled = false; } }); };
  ex("#exLoad", {}, "Example drink tabs loaded."); ex("#exAdd", { action: "add" }, "One more example drink rung in."); ex("#exClear", { action: "clear" }, "Examples cleared.");
  mountPush(view.querySelector("#drPush"), { manager: true });
}
