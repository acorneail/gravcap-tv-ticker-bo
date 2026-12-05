// Owners: what the trivia TVs show around the game. The bottom ticker (today's food and drink specials, upcoming events),
// GravCap Quickfire breaks (video commercials alternating with the Rewards Club ad) and the Rewards ad's benefits.
import { api, esc, toast } from "./common.js";

const $v = document.getElementById("tvView");
let D = null;          // GET /api/tv/settings
let specials = [];     // editing copy
let breaks = null;
let rewards = null;
let show = { events: [], series: [] };
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const KIND = { drink: "🍺 Drink", food: "🍔 Food", special: "⭐ Special" };
const ICON = { drink: "🍺", food: "🍔", special: "⭐", event: "📅" };

function setTab(t) { document.querySelectorAll("#tvTabs a[data-tab]").forEach((a) => a.classList.toggle("on", a.dataset.tab === t)); }
const tab = () => (["ticker", "breaks", "rewards"].includes(location.hash.slice(1)) ? location.hash.slice(1) : "ticker");

async function load() {
  D = await api("/api/tv/settings");
  specials = structuredClone(D.specials); breaks = structuredClone(D.breaks); rewards = structuredClone(D.rewards); show = structuredClone(D.show_on_tv);
  if (!rewards.benefits?.length) rewards.benefits = [...D.default_benefits];
}
function render() {
  const t = tab(); setTab(t);
  $v.innerHTML = t === "breaks" ? breaksView() : t === "rewards" ? rewardsViewHtml() : tickerView();
}

// ---------------- ticker ----------------
function stripPreview(items) {
  if (!items.length) return `<div class="tvt-strip empty">Nothing to show right now, so the TVs hide the ticker. Add a special or publish a free event.</div>`;
  return `<div class="tvt-strip"><span class="tvt-badge">GravCap</span><div class="tvt-items">${items.map((i) => `<span class="tvt-it"><b>${ICON[i.kind] || "⭐"} ${esc(i.title)}</b>${i.price ? ` <em>${esc(i.price)}</em>` : ""}${i.when ? ` <small>${esc(i.when)}</small>` : ""}${i.tag ? ` <i>${esc(i.tag)}</i>` : ""}</span>`).join('<span class="tvt-dot"></span>')}</div></div>`;
}
function specialRow(s, i) {
  return `<div class="tvt-sp${s.active ? "" : " off"}" data-i="${i}">
    <div class="tvt-sp-top">
      <label class="ev-f tvt-title"><span>Name</span><input data-f="title" maxlength="60" value="${esc(s.title)}" placeholder="Taco Tuesday"></label>
      <label class="ev-f tvt-price"><span>Price (optional)</span><input data-f="price" maxlength="24" value="${esc(s.price)}" placeholder="$3 tacos"></label>
      <label class="ev-f tvt-kind"><span>Type</span><select data-f="kind">${Object.entries(KIND).map(([k, l]) => `<option value="${k}" ${s.kind === k ? "selected" : ""}>${l}</option>`).join("")}</select></label>
    </div>
    <div class="tvt-sp-when">
      <div class="tvt-days" role="group" aria-label="Days">${DAYS.map((d, k) => `<button type="button" data-day="${k}" class="${!s.days.length || s.days.includes(k) ? "on" : ""}">${d}</button>`).join("")}</div>
      <label class="ev-f tvt-time"><span>From</span><input type="time" data-f="start" value="${esc(s.start)}"></label>
      <label class="ev-f tvt-time"><span>Until</span><input type="time" data-f="end" value="${esc(s.end)}"></label>
      <label class="ev-check tvt-on"><input type="checkbox" data-f="active" ${s.active ? "checked" : ""}> On</label>
      <button type="button" class="btn btn-danger btn-sm" data-del="${i}">Remove</button>
    </div>
  </div>`;
}
function tickerView() {
  const hidden = D.hidden_events || [];
  const seriesMap = new Map();
  for (const e of hidden) if (e.series_id) { const s = seriesMap.get(e.series_id) || { id: e.series_id, title: e.series_title || e.title, nights: [] }; s.nights.push(e); seriesMap.set(e.series_id, s); }
  const singles = hidden.filter((e) => !e.series_id);
  const evNote = D.events_mode === "off"
    ? "Free events from Events &amp; Tickets show on the ticker by themselves. Ticket sales are off, so paid events stay hidden like on the public tickets page. Tick one here to show it on the TVs anyway (name, day and time only, no prices)."
    : "Events listed on the public tickets page show on the ticker by themselves.";
  const local = (l) => { const [d, t] = l.split("T"); const [y, m, dd] = d.split("-").map(Number); const [h, mi] = t.split(":").map(Number); return `${new Date(Date.UTC(y, m - 1, dd, 12)).toLocaleDateString("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric" })}, ${h % 12 || 12}${mi ? ":" + String(mi).padStart(2, "0") : ""} ${h >= 12 ? "PM" : "AM"}`; };
  return `<section class="card tvt-card">
      <h2 class="ev-sect">What the TVs show right now</h2>
      <p class="ev-note">A slim strip along the bottom of every trivia TV (bar and party rooms), during any game and during breaks. It refreshes every few minutes.</p>
      ${stripPreview(D.preview.ticker.items)}
    </section>
    <section class="card tvt-card">
      <div class="ev-toolbar"><h2 class="ev-sect">Food &amp; drink specials</h2><button type="button" class="btn btn-outline btn-sm" id="addSp">+ Add a special</button></div>
      <p class="ev-note">A special shows on the days you pick. With a time window it shows until the window ends (for example “4 PM to 6 PM”, then “Now until 6 PM”). Leave the times empty for all day.</p>
      <div class="tvt-sps">${specials.map(specialRow).join("") || `<p class="muted">No specials yet.</p>`}</div>
      <div class="tvt-foot"><button type="button" class="btn btn-primary" id="saveSp">Save specials</button></div>
    </section>
    <section class="card tvt-card">
      <h2 class="ev-sect">Upcoming events on the ticker</h2>
      <p class="ev-note">${evNote}</p>
      ${D.events_mode === "off" ? (hidden.length ? `<div class="tvt-evs">
        ${[...seriesMap.values()].map((s) => `<label class="ev-check tvt-ev"><input type="checkbox" data-series="${s.id}" ${show.series.includes(s.id) ? "checked" : ""}><span><b>${esc(s.title)}</b> <span class="pill pill-neutral">Series</span><small>Every night in this series · next ${esc(local(s.nights[0].starts_local))}</small></span></label>`).join("")}
        ${singles.map((e) => `<label class="ev-check tvt-ev"><input type="checkbox" data-event="${e.id}" ${show.events.includes(e.id) ? "checked" : ""}><span><b>${esc(e.title)}</b><small>${esc(local(e.starts_local))}</small></span></label>`).join("")}
      </div><div class="tvt-foot"><button type="button" class="btn btn-primary" id="saveShow">Save events on TV</button></div>` : `<p class="muted">No upcoming paid events are hidden right now.</p>`) : ""}
    </section>`;
}

// ---------------- breaks ----------------
function videoRow(v, i) {
  return `<div class="tvt-vid${v.active ? "" : " off"}" data-v="${i}">
    <div class="tvt-vid-n">${i + 1}</div>
    <div class="tvt-vid-b">
      <label class="ev-f"><span>Name</span><input data-vf="title" maxlength="60" value="${esc(v.title)}"></label>
      <label class="ev-f"><span>Video link</span><input data-vf="url" value="${esc(v.url)}" placeholder="https://…/commercial.mp4" ${v.key ? "readonly" : ""}>${v.key ? "<small>Uploaded to the back office.</small>" : ""}</label>
      <div class="tvt-vid-opts">
        <label class="ev-f tvt-secs"><span>Length (seconds)</span><input type="number" min="0" max="180" data-vf="secs" value="${v.secs || ""}" placeholder="${breaks.secs}"></label>
        <label class="ev-check"><input type="checkbox" data-vf="sound" ${v.sound ? "checked" : ""}> Play with sound</label>
        <label class="ev-check"><input type="checkbox" data-vf="active" ${v.active ? "checked" : ""}> In rotation</label>
        <button type="button" class="btn btn-danger btn-sm" data-vdel="${i}">Remove</button>
      </div>
    </div>
  </div>`;
}
function breaksView() {
  const b = breaks; const unit = b.every_mode === "minutes" ? "minutes" : "questions";
  const vids = b.videos.filter((v) => v.active).length;
  const plan = !b.enabled ? "Breaks are off. GravCap Quickfire runs without stopping."
    : vids ? `Every ${b.every} ${unit}: break 1 plays a video, break 2 shows the Rewards Club ad, break 3 the next video, and so on. ${vids > 1 ? `The ${vids} videos take turns.` : ""}`
    : `Every ${b.every} ${unit} the TVs show the Rewards Club ad for ${b.secs} seconds. Add a video to alternate.`;
  return `<section class="card tvt-card">
      <h2 class="ev-sect">GravCap Quickfire breaks</h2>
      <p class="ev-note">Quickfire pauses between questions (after an answer is shown, never mid-question), shows the break, then picks up with the next question. Phones show “Quick break, back in 20s”. Scores and the leaderboards carry on. Party-room games and trivia nights don't take breaks.</p>
      <label class="ev-free-toggle"><input type="checkbox" id="brOn" ${b.enabled ? "checked" : ""}><span><b>Take breaks on the bar TVs</b><small>${esc(plan)}</small></span></label>
      <div class="tvt-brgrid">
        <div class="ev-f"><span>Break every</span><div class="tvt-every"><input type="number" id="brEvery" min="3" max="${b.every_mode === "minutes" ? 60 : 50}" value="${b.every}"><div class="ev-seg"><button type="button" data-mode="questions" class="${b.every_mode === "questions" ? "on" : ""}">questions</button><button type="button" data-mode="minutes" class="${b.every_mode === "minutes" ? "on" : ""}">minutes</button></div></div><small>${b.every_mode === "minutes" ? "3 to 60 minutes. The break starts after the question that's up when the time comes." : "3 to 50 questions."}</small></div>
        <label class="ev-f"><span>Break length (seconds)</span><input type="number" id="brSecs" min="10" max="120" value="${b.secs}"><small>10 to 120. Used for the Rewards ad, and for any video without its own length.</small></label>
      </div>
    </section>
    <section class="card tvt-card">
      <div class="ev-toolbar"><h2 class="ev-sect">Video commercials</h2><div class="row-actions"><button type="button" class="btn btn-outline btn-sm" id="addVid">+ Add a video link</button>${D.uploads ? `<label class="btn btn-outline btn-sm tvt-up">Upload a video<input type="file" id="upVid" accept="video/mp4,video/webm,video/quicktime" hidden></label>` : ""}</div></div>
      <p class="ev-note">${D.uploads ? "Upload an .mp4 (1080p, under 95 MB) or paste a link to a video file." : "Paste a direct link to a video file (an .mp4 that opens and plays by itself in a browser tab). YouTube and Facebook pages can't play on the TVs. Uploading straight from here needs Cloudflare R2 turned on for the GravCap account."} Videos play muted unless you tick “Play with sound”. A TV that blocks sound plays it muted. Leave the length empty to use the break length; a video shorter than its length loops.</p>
      <div class="tvt-vids">${b.videos.map(videoRow).join("") || `<p class="muted">No videos yet, so every break is the Rewards Club ad.</p>`}</div>
    </section>
    <div class="tvt-foot page"><button type="button" class="btn btn-primary" id="saveBr">Save breaks</button></div>`;
}

// ---------------- rewards ----------------
function rewardsViewHtml() {
  const r = rewards; const tiers = (D.preview.rewards.benefits || []).filter((x) => !r.benefits.includes(x) && !D.default_benefits.includes(x));
  return `<section class="card tvt-card">
      <h2 class="ev-sect">Rewards Club ad</h2>
      <p class="ev-note">Shown on every other Quickfire break (every break when there's no video). Guests scan the code and join on their phone: first name, phone number and an optional birthday. They're added to GravCap's Square Loyalty, the same rewards the servers look up on a tab.</p>
      <div class="tvt-adprev">
        <div><div class="tvt-ad-k">Join the club</div><div class="tvt-ad-h">${esc(r.headline || "Join the GravCap Rewards Club")}</div><ul>${[...tiers, ...r.benefits].map((x) => `<li>${esc(x)}</li>`).join("")}</ul></div>
        <div class="tvt-ad-qr"><span>QR code to</span><b>${esc(r.join_url || D.join_default)}</b></div>
      </div>
      ${tiers.length ? `<p class="ev-note">From your Square Loyalty program (added by itself): ${tiers.map(esc).join(" · ")}</p>` : `<p class="ev-note">When Square Loyalty is connected, its reward tiers (for example “$5 off at 100 points”) are added to this list by themselves. No amounts are shown until then, so type real ones only.</p>`}
    </section>
    <section class="card tvt-card ev-form">
      <label class="ev-f"><span>Headline</span><input id="rwHead" maxlength="60" value="${esc(r.headline)}" placeholder="Join the GravCap Rewards Club"></label>
      <div class="ev-f"><span>Benefits (one per line, up to 6)</span><textarea id="rwBen" rows="5">${esc(r.benefits.join("\n"))}</textarea><small>Use the real amounts you give (for example “$10 off on your birthday”). The birthday coupon itself is sent by Square (Square Loyalty or Marketing), so set it up there too.</small></div>
      <label class="ev-f"><span>Join link (optional)</span><input id="rwUrl" value="${esc(r.join_url)}" placeholder="${esc(D.join_default)}"><small>Empty uses the GravCap Rewards sign-up page.</small></label>
      <div class="tvt-foot"><button type="button" class="btn btn-primary" id="saveRw">Save Rewards ad</button></div>
    </section>`;
}

// ---------------- events ----------------
function readSpecials() {
  document.querySelectorAll(".tvt-sp").forEach((row) => {
    const s = specials[+row.dataset.i]; if (!s) return;
    row.querySelectorAll("[data-f]").forEach((el) => { s[el.dataset.f] = el.type === "checkbox" ? el.checked : el.value; });
  });
}
function readBreaks() {
  const e = document.getElementById("brEvery"); if (e) breaks.every = +e.value;
  const s = document.getElementById("brSecs"); if (s) breaks.secs = +s.value;
  const on = document.getElementById("brOn"); if (on) breaks.enabled = on.checked;
  document.querySelectorAll(".tvt-vid").forEach((row) => {
    const v = breaks.videos[+row.dataset.v]; if (!v) return;
    row.querySelectorAll("[data-vf]").forEach((el) => { v[el.dataset.vf] = el.type === "checkbox" ? el.checked : el.type === "number" ? +el.value || 0 : el.value; });
  });
}
const rid = () => Math.random().toString(36).slice(2, 10);
async function refreshPreview() { try { D.preview = (await api("/api/tv/settings")).preview; } catch { /* keep the old one */ } }

$v.addEventListener("click", async (ev) => {
  const t = ev.target.closest("button"); if (!t) return;
  try {
    if (t.id === "addSp") { readSpecials(); specials.push({ id: rid(), title: "", price: "", kind: "drink", days: [], start: "", end: "", active: true }); render(); document.querySelector(".tvt-sp:last-child [data-f=title]")?.focus(); }
    else if (t.dataset.del != null) { readSpecials(); specials.splice(+t.dataset.del, 1); render(); }
    else if (t.dataset.day != null) {
      readSpecials(); const s = specials[+t.closest(".tvt-sp").dataset.i]; const d = +t.dataset.day;
      let days = s.days.length ? [...s.days] : [0, 1, 2, 3, 4, 5, 6];
      days = days.includes(d) ? days.filter((x) => x !== d) : [...days, d].sort();
      if (!days.length) return toast("Pick at least one day.");
      s.days = days.length === 7 ? [] : days; render();
    } else if (t.id === "saveSp") {
      readSpecials(); t.disabled = true;
      specials = (await api("/api/tv/specials", { method: "PUT", body: { specials } })).specials;
      await refreshPreview(); render(); toast("Specials saved. The TVs pick them up within a few minutes.");
    } else if (t.id === "saveShow") {
      const events = [...document.querySelectorAll("[data-event]:checked")].map((x) => +x.dataset.event);
      const series = [...document.querySelectorAll("[data-series]:checked")].map((x) => +x.dataset.series);
      show = (await api("/api/tv/show-on-tv", { method: "PUT", body: { events, series } })).show_on_tv;
      await refreshPreview(); render(); toast("Saved.");
    } else if (t.dataset.mode) { readBreaks(); breaks.every_mode = t.dataset.mode; breaks.every = t.dataset.mode === "minutes" ? 15 : 10; render(); }
    else if (t.id === "addVid") { readBreaks(); breaks.videos.push({ id: rid(), title: `Video ${breaks.videos.length + 1}`, url: "", key: null, secs: 0, sound: false, active: true }); render(); }
    else if (t.dataset.vdel != null) { readBreaks(); breaks.videos.splice(+t.dataset.vdel, 1); render(); }
    else if (t.id === "saveBr") {
      readBreaks(); t.disabled = true;
      breaks = (await api("/api/tv/breaks", { method: "PUT", body: { breaks } })).breaks;
      render(); toast("Breaks saved. The bar TVs use them from the next break.");
    } else if (t.id === "saveRw") {
      const body = { rewards: { headline: document.getElementById("rwHead").value, join_url: document.getElementById("rwUrl").value, benefits: document.getElementById("rwBen").value.split("\n") } };
      t.disabled = true;
      const r = await api("/api/tv/rewards", { method: "PUT", body });
      rewards = r.rewards; D.preview.rewards = r.view; render(); toast("Rewards ad saved.");
    }
  } catch (e) { toast(e.message); t.disabled = false; }
});
$v.addEventListener("change", async (ev) => {
  if (ev.target.id === "brOn") { readBreaks(); render(); }
  if (ev.target.id !== "upVid" || !ev.target.files[0]) return;
  const f = ev.target.files[0];
  if (f.size > 95 * 1024 * 1024) return toast("That video is over 95 MB. Export a smaller version.");
  readBreaks(); toast("Uploading…");
  let secs = 0;
  try { secs = await new Promise((ok) => { const v = document.createElement("video"); v.preload = "metadata"; v.onloadedmetadata = () => { ok(Math.round(v.duration) || 0); URL.revokeObjectURL(v.src); }; v.onerror = () => ok(0); v.src = URL.createObjectURL(f); }); } catch { secs = 0; }
  try {
    const res = await fetch("/api/tv/videos/upload", { method: "POST", credentials: "same-origin", headers: { "content-type": f.type || "video/mp4" }, body: f });
    const d = await res.json().catch(() => ({})); if (!res.ok) throw new Error(d.error || "Upload failed.");
    breaks.videos.push({ id: rid(), title: f.name.replace(/\.[^.]+$/, "").slice(0, 60), url: d.url, key: d.key, secs: Math.min(180, secs), sound: false, active: true });
    render(); toast("Uploaded. Press Save breaks to put it in rotation.");
  } catch (e) { toast(e.message); }
});
addEventListener("hashchange", () => { readSpecials(); if (breaks) readBreaks(); render(); });

load().then(render).catch((e) => { $v.innerHTML = `<div class="ev-err">${esc(e.message)}</div>`; });
