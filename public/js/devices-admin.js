// Back office cards on Staff & Schedules: iPad (device) logins, and kitchen board settings for Square orders.
import { api, esc, toast, fmtDate, fmtTime } from "./common.js";

const card = (title, subtitle, body, right = "") =>
  `<div class="card" style="margin-bottom:14px;"><div class="card-header"><div><h2 class="card-title">${title}</h2>${subtitle ? `<p class="card-subtitle">${subtitle}</p>` : ""}</div>${right}</div>${body}</div>`;

const STATUS = { waiting: ["pill-warn", "Waiting to be set up"], code_expired: ["pill-alert", "Code expired"], paired: ["pill-ok", "Set up"], revoked: ["pill-neutral", "Turned off"] };
const when = (iso) => (iso ? `${fmtDate(iso, { month: "short", day: "numeric" })}, ${fmtTime(iso)}` : "never");

export async function mountDevices(root) {
  if (!document.querySelector('link[href="/css/devices-admin.css"]')) { const l = document.createElement("link"); l.rel = "stylesheet"; l.href = "/css/devices-admin.css"; document.head.appendChild(l); }
  const box = document.createElement("div");
  root.appendChild(box);
  const kbox = document.createElement("div");
  root.appendChild(kbox);
  const pairings = new Map();   // device id -> { code, url, expires_at } shown once, kept only until the page reloads
  await drawDevices(box, pairings);
  await drawKitchen(kbox);
}

async function drawDevices(box, pairings) {
  let data;
  try { data = await api("/api/devices"); } catch (e) { box.innerHTML = card("iPad logins", "", `<p class="error-text">${esc(e.message)}</p>`); return; }
  const rows = data.devices.map((d) => {
    const [cls, label] = STATUS[d.status];
    const p = pairings.get(d.id);
    return `<div class="dev-row${d.status === "revoked" ? " is-revoked" : ""}" data-dev="${d.id}">
      <div><div class="dev-name">${esc(d.name)} <span class="pill ${cls}">${label}</span></div>
        <div class="dev-meta">${esc(d.kind_label)} · ${d.status === "paired" ? `set up ${esc(when(d.paired_at))} · last used ${esc(when(d.last_seen_at))}` : d.status === "revoked" ? `turned off ${esc(when(d.revoked_at))}` : d.status === "waiting" ? `code good until ${esc(when(d.code_expires_at))}` : "make a new code to set it up"}</div></div>
      <div class="dev-actions">
        ${d.status !== "revoked" ? `<button class="btn btn-outline btn-sm" data-code="${d.id}">${d.status === "paired" ? "Pair a new iPad" : "New set-up code"}</button><button class="btn btn-danger btn-sm" data-revoke="${d.id}" data-name="${esc(d.name)}">Turn off</button>` : ""}
        ${d.status === "revoked" ? `<button class="btn btn-outline btn-sm" data-remove="${d.id}">Remove</button>` : ""}
        <a class="btn btn-outline btn-sm" href="${esc(d.screen)}" target="_blank" rel="noopener">Open screen</a></div>
      ${p ? `<div class="dev-pair"><strong>Set-up code for ${esc(d.name)}</strong> <span class="muted small">(shown once; good for 24 hours; works one time)</span>
        <div class="dev-code" aria-label="Set-up code">${esc(p.code)}</div>
        <ol class="kc-steps"><li>On the iPad, open Safari and go to <strong>${esc(location.origin)}/pair.html</strong>, then type the code. Or open this link on the iPad:</li></ol>
        <code>${esc(p.url)}</code>
        <button class="btn btn-forest btn-sm" data-copy="${esc(p.url)}">Copy link</button> <button class="btn btn-outline btn-sm" data-copy="${esc(p.code)}">Copy code</button></div>` : ""}</div>`;
  }).join("");
  box.innerHTML = card("iPad logins",
    "Kitchen, Server and Brew iPads sign in with a one-time set-up code. There's no password to type or lose, and each iPad can open only its own screen.",
    `<form class="dev-form" id="devForm"><label class="filter-field"><span>Name</span><input class="input-control" name="name" maxlength="60" placeholder="e.g. Kitchen iPad by the pass" /></label>
      <label class="filter-field"><span>Type</span><select class="input-control" name="kind">${data.kinds.map((k) => `<option value="${k.key}">${esc(k.label)}</option>`).join("")}</select></label>
      <button class="btn btn-primary" type="submit">Create and get set-up code</button></form>
     <div class="dev-list">${rows || `<div class="empty-state"><strong>No iPads set up yet</strong>Create a Kitchen iPad and a Server iPad to get started.</div>`}</div>
     <p class="small muted" style="margin-top:12px">Turning a device off signs that iPad out right away. Managers still use their own login with two-step sign-in. Device logins don't have one.</p>`,
    `<span class="pill pill-forest">${data.devices.filter((d) => d.status === "paired").length} in use</span>`);

  box.querySelector("#devForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const f = e.currentTarget, btn = f.querySelector("button"); btn.disabled = true;
    try {
      const r = await api("/api/devices", { method: "POST", body: { name: f.name.value, kind: f.kind.value } });
      pairings.set(r.device.id, r.pairing);
      await drawDevices(box, pairings);
    } catch (ex) { toast(ex.message); btn.disabled = false; }
  });
  box.addEventListener("click", async (e) => {
    const t = e.target.closest("button"); if (!t) return;
    try {
      if (t.dataset.code) { const r = await api(`/api/devices/${t.dataset.code}/pair-code`, { method: "POST" }); pairings.set(+t.dataset.code, r.pairing); await drawDevices(box, pairings); }
      else if (t.dataset.revoke) { if (!confirm(`Turn off “${t.dataset.name}”? That iPad is signed out right away.`)) return; await api(`/api/devices/${t.dataset.revoke}/revoke`, { method: "POST" }); pairings.delete(+t.dataset.revoke); toast("Turned off and signed out."); await drawDevices(box, pairings); }
      else if (t.dataset.remove) { await api(`/api/devices/${t.dataset.remove}`, { method: "DELETE" }); await drawDevices(box, pairings); }
      else if (t.dataset.copy) { try { await navigator.clipboard.writeText(t.dataset.copy); toast("Copied."); } catch { toast("Couldn't copy. Select the text and copy it."); } }
    } catch (ex) { toast(ex.message); }
  });
}

async function drawKitchen(box) {
  let c;
  try { c = await api("/api/kitchen/config"); } catch (e) { box.innerHTML = ""; return; }
  const on = new Set(c.food_categories.map((x) => x.toLowerCase()));
  const live = c.mode === "live";
  box.innerHTML = card("Kitchen board and Square orders",
    "The Kitchen iPad shows only items in the food categories you pick here. Everything else on an order, such as beer and cocktails, is left off.",
    `<div class="info-banner is-readonly" style="margin-bottom:12px">${live ? `Connected to Square (${esc(c.square_mode)}). Orders arrive by webhook, with a check every few seconds as a backup.` : `Square isn't connected yet, so the Kitchen and Server iPads show <strong>clearly labeled example orders</strong>. Once Square is connected they switch to real orders.`}</div>
     <strong>Food categories</strong><div class="kc-cats" id="kcCats">${c.known_categories.map((x) => `<button type="button" class="kc-cat${on.has(x.toLowerCase()) ? " is-on" : ""}" data-cat="${esc(x)}" aria-pressed="${on.has(x.toLowerCase())}">${esc(x)}</button>`).join("")}</div>
     <form id="kcAdd" class="dev-form" style="grid-template-columns:1fr auto"><label class="filter-field"><span>Square category not listed? Add its exact name</span><input class="input-control" name="cat" maxlength="60" /></label><button class="btn btn-outline" type="submit">Add</button></form>
     <div class="kc-grid"><label class="filter-field"><span>Ticket turns yellow after (minutes)</span><input class="input-control" id="kcWarn" type="number" min="1" max="120" value="${c.warn_min}" /></label>
       <label class="filter-field"><span>Ticket turns red after (minutes)</span><input class="input-control" id="kcLate" type="number" min="1" max="120" value="${c.late_min}" /></label></div>
     <div class="rb-form-actions" style="justify-content:flex-start"><button class="btn btn-forest" id="kcSave" type="button">Save kitchen settings</button>
       <a class="btn btn-outline" href="/kitchen.html" target="_blank" rel="noopener">Preview Kitchen board</a><a class="btn btn-outline" href="/server.html" target="_blank" rel="noopener">Preview Server board</a>
       ${live ? "" : `<button class="btn btn-outline" id="kcAddEx" type="button">Send an example order</button><button class="btn btn-outline" id="kcResetEx" type="button">Reset example orders</button>`}</div>
     ${live ? `<p class="small muted">Webhook address for Square: <strong>${esc(c.webhook_url)}</strong> · signature key ${c.webhook_key_set ? "is set" : "is NOT set yet"} · last webhook ${esc(c.last_webhook ? when(c.last_webhook) : "none yet")}.</p>` : `<p class="small muted">Square webhook address (for later): <strong>${esc(c.webhook_url)}</strong>. Step-by-step in SETUP.md, Part 3.5.</p>`}`);
  const picked = () => [...box.querySelectorAll("#kcCats .is-on")].map((b) => b.dataset.cat);
  box.querySelector("#kcCats").addEventListener("click", (e) => { const b = e.target.closest("[data-cat]"); if (!b) return; b.classList.toggle("is-on"); b.setAttribute("aria-pressed", b.classList.contains("is-on")); });
  box.querySelector("#kcAdd").addEventListener("submit", (e) => {
    e.preventDefault(); const v = e.currentTarget.cat.value.trim(); if (!v) return;
    if (![...box.querySelectorAll("#kcCats [data-cat]")].some((b) => b.dataset.cat.toLowerCase() === v.toLowerCase())) {
      const b = document.createElement("button"); b.type = "button"; b.className = "kc-cat is-on"; b.dataset.cat = v; b.setAttribute("aria-pressed", "true"); b.textContent = v; box.querySelector("#kcCats").appendChild(b);
    }
    e.currentTarget.cat.value = "";
  });
  box.querySelector("#kcSave").addEventListener("click", async () => {
    try { await api("/api/kitchen/config", { method: "PUT", body: { food_categories: picked(), warn_min: +box.querySelector("#kcWarn").value, late_min: +box.querySelector("#kcLate").value } }); toast("Kitchen settings saved."); } catch (ex) { toast(ex.message); }
  });
  drawPickedUp(box);
  const ex = async (action, msg) => { try { await api("/api/kitchen/examples", { method: "POST", body: { action } }); toast(msg); } catch (e) { toast(e.message); } };
  box.querySelector("#kcAddEx")?.addEventListener("click", () => ex("add", "Sent. It shows up on the Kitchen iPad within a few seconds."));
  box.querySelector("#kcResetEx")?.addEventListener("click", () => ex("reset", "Example orders reset."));
}

// Managers only: put an order back on the Server iPad when Picked up was tapped by mistake.
async function drawPickedUp(box) {
  let r; try { r = await api("/api/kitchen/picked-up"); } catch { return; }
  const wrap = document.createElement("div"); wrap.id = "pickedUpBox"; wrap.style.marginTop = "14px";
  const label = (o) => `${o.customer_no ? `Cust ${esc(o.customer_no)}` : o.customer_name ? esc(o.customer_name) : o.table ? `Table ${esc(o.table)}` : `Order ${esc(o.order_no || o.id)}`}${o.example ? " (example)" : ""}`;
  wrap.innerHTML = `<strong>Recently picked up</strong><p class="small muted" style="margin:2px 0 8px">If someone tapped Picked up by mistake, put the order back here. It returns to the Server iPad's Ready list.</p>` +
    (r.orders.length ? r.orders.map((o) => `<div class="dev-row" style="display:flex;gap:10px;align-items:center;justify-content:space-between;padding:6px 0;border-top:1px solid var(--stone-200,#e3e0d5)"><span>${label(o)} · picked up ${esc(when(o.picked_up_at))}${o.picked_up_by ? ` by ${esc(o.picked_up_by)}` : ""}</span><button class="btn btn-outline btn-sm" data-undo-pick="${esc(o.id)}">Undo picked up</button></div>`).join("") : `<p class="small muted">Nothing picked up in the last 12 hours.</p>`);
  (box.querySelector(".card") || box).appendChild(wrap);
  wrap.addEventListener("click", async (e) => {
    const b = e.target.closest("[data-undo-pick]"); if (!b) return;
    try { await api(`/api/kitchen/tickets/${encodeURIComponent(b.dataset.undoPick)}/undo-picked-up`, { method: "POST" }); toast("Put back on the Server iPad."); wrap.remove(); drawPickedUp(box); } catch (ex) { toast(ex.message); }
  });
}
