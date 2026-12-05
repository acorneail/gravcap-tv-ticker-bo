// Door check-in: staff login or the event's door PIN. Phone camera QR scan (jsQR) plus manual code and name lookup.
const $v = document.getElementById("ciView");
const ESC = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ESC[c]);
async function api(path, { method = "GET", body } = {}) {
  const res = await fetch(path, { method, credentials: "same-origin", headers: body ? { "content-type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined });
  let d = {}; try { d = await res.json(); } catch { /* none */ }
  if (!res.ok) { const e = new Error(d.error || `Request failed (${res.status})`); e.status = res.status; throw e; }
  return d;
}
const when = (local) => {
  if (!local) return "";
  const [d, t] = local.split("T"); const [y, m, dd] = d.split("-").map(Number); const [h, mi] = t.split(":").map(Number);
  const day = new Date(Date.UTC(y, m - 1, dd, 12)).toLocaleDateString("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric" });
  return `${day} · ${h % 12 || 12}${mi ? `:${String(mi).padStart(2, "0")}` : ""} ${h >= 12 ? "PM" : "AM"}`;
};
const ago = (iso) => new Date(iso).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });

let state = { event: null, counts: null, mode: "scan", stream: null, scanning: false, lastCode: "", lastAt: 0, busy: false };

async function start() {
  const d = await api("/api/events/checkin/events");
  if (!d.signed_in) return signInScreen();
  document.getElementById("ciWho").textContent = `${d.who}${d.door_pass ? "" : " · staff"}`;
  const pick = new URLSearchParams(location.search).get("event");
  const chosen = d.events.find((e) => String(e.id) === pick) || (d.events.length === 1 ? d.events[0] : null);
  if (chosen) return openEvent(chosen.id);
  $v.innerHTML = `
    <div class="ci-card"><h2>Which event?</h2><p class="tix-muted">Events from today and the next week.</p></div>
    ${d.events.map((e) => `<button class="ci-ev" data-id="${e.id}"><span><b>${esc(e.title)}</b><small>${esc(when(e.starts_local))}${e.status === "canceled" ? " · CANCELED" : ""}</small></span><span class="ci-count">${e.checked_in} / ${e.total}</span></button>`).join("") || '<div class="ci-card">No events today or this week.</div>'}
    ${d.door_pass ? '<button class="ci-link" id="endDoor">Sign this phone out</button>' : ""}`;
  $v.querySelectorAll(".ci-ev").forEach((b) => b.addEventListener("click", () => openEvent(+b.dataset.id)));
  document.getElementById("endDoor")?.addEventListener("click", endDoor);
}

async function signInScreen() {
  const d = await api("/api/events/checkin/door-events").catch(() => ({ events: [] }));
  $v.innerHTML = `
    <div class="ci-card"><h2>Staff</h2><p>Sign in with your GravCap staff login, then open this page again.</p><a class="tix-btn tix-btn-forest" href="/login.html">Staff sign-in</a></div>
    <form class="ci-card" id="pinForm">
      <h2>Door PIN</h2>
      ${d.events.length ? `
        <div class="ci-field"><label for="pinEvent">Event</label><select id="pinEvent">${d.events.map((e) => `<option value="${e.id}">${esc(e.title)} · ${esc(when(e.starts_local))}</option>`).join("")}</select></div>
        <div class="ci-field"><label for="pinCode">PIN from the owner</label><input id="pinCode" inputmode="numeric" autocomplete="one-time-code" maxlength="8" pattern="[0-9]*" /></div>
        <div class="ci-field"><label for="pinLabel">Your name <span class="tix-muted">(shows on each check-in)</span></label><input id="pinLabel" maxlength="30" autocomplete="given-name" /></div>
        <div id="pinErr"></div>
        <button class="tix-btn tix-btn-gold" type="submit">Start checking in</button>` : '<p class="tix-muted">No event today has a door PIN. Ask the owner, or sign in with a staff login.</p>'}
    </form>`;
  document.getElementById("pinForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      const r = await api("/api/events/checkin/door", { method: "POST", body: { event_id: +document.getElementById("pinEvent").value, pin: document.getElementById("pinCode").value.trim(), label: document.getElementById("pinLabel").value } });
      openEvent(r.event_id);
    } catch (ex) { document.getElementById("pinErr").innerHTML = `<div class="tix-error">${esc(ex.message)}</div>`; }
  });
}
async function endDoor() { await api("/api/events/checkin/door/end", { method: "POST", body: {} }).catch(() => {}); stopCam(); start(); }

function header() {
  const c = state.counts;
  const pct = c.total ? Math.round((c.checked_in / c.total) * 100) : 0;
  return `<div class="ci-head"><div><h1>${esc(state.event.title)}</h1><small>${esc(when(state.event.starts_local))}${state.event.sample ? " · SAMPLE" : ""}${state.event.status === "canceled" ? " · CANCELED" : ""}</small></div>
    <div class="ci-big" id="ciCount">${c.checked_in}<small style="font-size:16px;opacity:.7"> / ${c.total}</small><span>checked in</span></div></div>
    <div class="ci-bar"><i style="width:${pct}%"></i></div>`;
}
async function openEvent(id) {
  const s = await api(`/api/events/checkin/${id}/summary`);
  state.event = s.event; state.counts = s.counts;
  history.replaceState(null, "", `?event=${id}`);
  render(s.recent);
}
function render(recent = []) {
  $v.innerHTML = `
    ${header()}
    <div class="ci-tabs" role="tablist"><button data-m="scan" class="${state.mode === "scan" ? "on" : ""}">Scan QR</button><button data-m="code" class="${state.mode === "code" ? "on" : ""}">Type code</button><button data-m="name" class="${state.mode === "name" ? "on" : ""}">Find name</button></div>
    <div id="ciPane" style="margin-top:12px"></div>
    <div class="ci-recent" id="ciRecent"></div>
    <p style="margin-top:16px"><button class="ci-link" id="otherEvent">Other event</button></p>`;
  $v.querySelectorAll(".ci-tabs button").forEach((b) => b.addEventListener("click", () => { state.mode = b.dataset.m; if (state.mode !== "scan") stopCam(); render(recent); }));
  document.getElementById("otherEvent").addEventListener("click", () => { stopCam(); history.replaceState(null, "", location.pathname); start(); });
  recentList(recent);
  const pane = document.getElementById("ciPane");
  if (state.mode === "scan") {
    pane.innerHTML = `<div class="ci-cam"><video id="ciVideo" playsinline muted></video><div class="ci-frame" id="ciFrame" hidden></div>
      <div class="ci-camoff" id="ciCamOff"><div>Point the camera at the ticket's QR code.</div><button class="tix-btn tix-btn-gold" id="camBtn" style="width:auto">Start camera</button></div></div>`;
    document.getElementById("camBtn").addEventListener("click", startCam);
    if (state.stream) attachStream();
  } else if (state.mode === "code") {
    pane.innerHTML = `<form class="ci-row" id="codeForm"><input id="codeIn" placeholder="ABCDE-12345" autocomplete="off" autocapitalize="characters" spellcheck="false" maxlength="14" /><button>Check in</button></form>`;
    document.getElementById("codeForm").addEventListener("submit", (e) => { e.preventDefault(); scan(document.getElementById("codeIn").value); });
    document.getElementById("codeIn").focus();
  } else {
    pane.innerHTML = `<form class="ci-row" id="nameForm"><input class="name" id="nameIn" placeholder="Buyer's name or email" autocomplete="off" /><button>Search</button></form><div class="ci-list" id="ciList"></div>`;
    document.getElementById("nameForm").addEventListener("submit", (e) => { e.preventDefault(); search(document.getElementById("nameIn").value); });
    document.getElementById("nameIn").focus();
  }
}
function recentList(recent) {
  const el = document.getElementById("ciRecent");
  if (!el || !recent.length) return;
  const cls = (r) => (r === "ok" ? "ok" : r === "already" || r === "undone" ? "already" : "bad");
  const label = { ok: "In", already: "Already in", wrong_event: "Wrong event", refunded: "Refunded", not_found: "Not found", undone: "Undone" };
  el.innerHTML = `<div style="border:0;font-weight:700;color:#fff">Recent scans</div>` + recent.map((r) => `<div><span><span class="ci-pill ${cls(r.result)}">${label[r.result] || r.result}</span> ${esc(r.buyer_name || r.code || "")}${r.type ? ` · ${esc(r.type)}` : ""}</span><span>${esc(ago(r.at.includes("T") ? r.at : r.at.replace(" ", "T") + "Z"))}</span></div>`).join("");
}

// ---------------- camera ----------------
async function startCam() {
  try {
    state.stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: "environment" } }, audio: false });
    attachStream();
  } catch (e) {
    document.getElementById("ciCamOff").innerHTML = `<div>The camera didn't start (${esc(e.name || "blocked")}). Allow camera access for this site, or use Type code.</div>`;
  }
}
function attachStream() {
  const video = document.getElementById("ciVideo");
  if (!video) return;
  video.srcObject = state.stream;
  video.play().catch(() => {});
  document.getElementById("ciCamOff").hidden = true;
  document.getElementById("ciFrame").hidden = false;
  if (!state.scanning) { state.scanning = true; requestAnimationFrame(tick); }
}
function stopCam() {
  state.scanning = false;
  if (state.stream) state.stream.getTracks().forEach((t) => t.stop());
  state.stream = null;
}
const canvas = document.createElement("canvas");
const ctx = canvas.getContext("2d", { willReadFrequently: true });
let lastFrame = 0;
function tick(ts) {
  if (!state.scanning) return;
  const video = document.getElementById("ciVideo");
  if (video && video.readyState >= 2 && ts - lastFrame > 180 && !state.busy) {
    lastFrame = ts;
    const w = 480, h = Math.round((video.videoHeight / video.videoWidth) * w) || 480;
    canvas.width = w; canvas.height = h;
    ctx.drawImage(video, 0, 0, w, h);
    const img = ctx.getImageData(0, 0, w, h);
    const hit = window.jsQR && window.jsQR(img.data, w, h, { inversionAttempts: "dontInvert" });
    if (hit && hit.data && !(hit.data === state.lastCode && Date.now() - state.lastAt < 4000)) {
      state.lastCode = hit.data; state.lastAt = Date.now();
      scan(hit.data);
    }
  }
  requestAnimationFrame(tick);
}

// ---------------- results ----------------
async function scan(code) {
  if (!code || state.busy) return;
  state.busy = true;
  try { showResult(await api(`/api/events/checkin/${state.event.id}/scan`, { method: "POST", body: { code } })); }
  catch (e) { showResult({ result: "error", message: e.message }); }
}
function showResult(r) {
  if (r.counts) state.counts = r.counts;
  const kind = r.result === "ok" ? "ok" : r.result === "already" ? "already" : "bad";
  const title = { ok: "Welcome in", already: "Already checked in", wrong_event: "Wrong event", refunded: "Refunded: not valid", not_found: "Not found", error: "Couldn't check" }[r.result] || r.result;
  if (navigator.vibrate) navigator.vibrate(kind === "ok" ? 80 : [120, 80, 120]);
  const t = r.ticket;
  const div = document.createElement("div");
  div.className = `ci-result ${kind}`;
  div.setAttribute("role", "alertdialog");
  div.innerHTML = `
    <div class="ico">${kind === "ok" ? "✓" : kind === "already" ? "!" : "✕"}</div>
    <h2>${esc(title)}</h2>
    ${t ? `<div class="who">${esc(t.buyer_name)}</div><p>${esc(t.type)} · ticket ${t.seq} of ${t.of}</p><p class="code">${esc(t.code)}</p>` : ""}
    ${r.result === "already" && t?.checked_in_at ? `<p>at ${esc(ago(t.checked_in_at))}${t.checked_in_by ? ` by ${esc(t.checked_in_by)}` : ""}</p>` : ""}
    ${r.result !== "ok" && r.result !== "already" ? `<p>${esc(r.message || "")}</p>` : ""}
    <div class="ci-actions">${r.result === "ok" && t ? '<button class="ghost" id="undoBtn">Undo</button>' : ""}<button id="nextBtn">Next guest</button></div>`;
  document.body.appendChild(div);
  const close = () => { div.remove(); state.busy = false; const c = document.getElementById("ciCount"); if (c) { openEvent(state.event.id).catch(() => {}); } };
  div.querySelector("#nextBtn").addEventListener("click", close);
  div.querySelector("#undoBtn")?.addEventListener("click", async () => { await api(`/api/events/checkin/${state.event.id}/undo`, { method: "POST", body: { ticket_id: t.id } }).catch(() => {}); close(); });
  if (kind === "ok") setTimeout(() => { if (div.isConnected) close(); }, 2500);
}
async function search(q) {
  const list = document.getElementById("ciList");
  try {
    const d = await api(`/api/events/checkin/${state.event.id}/search?q=${encodeURIComponent(q)}`);
    list.innerHTML = d.orders.map((o) => `<div class="ci-order"><b>${esc(o.buyer_name)}</b> <span class="tix-muted" style="font-size:13px">${esc(o.buyer_email)}</span>
      ${o.tickets.map((t) => `<div class="ci-t"><span>${esc(t.type)} ${t.seq}/${o.qty} · <code>${esc(t.code)}</code></span>${t.status === "void" ? '<span class="ci-pill bad">Refunded</span>' : t.checked_in_at ? `<span class="ci-pill ok">In ${esc(ago(t.checked_in_at))}</span>` : `<button data-code="${esc(t.code)}">Check in</button>`}</div>`).join("")}</div>`).join("")
      || '<div class="ci-order">No matches. Try part of the last name or email.</div>';
    list.querySelectorAll("button[data-code]").forEach((b) => b.addEventListener("click", () => scan(b.dataset.code)));
  } catch (e) { list.innerHTML = `<div class="tix-error">${esc(e.message)}</div>`; }
}

start().catch((e) => { $v.innerHTML = `<div class="ci-card">${esc(e.message)}</div>`; });
