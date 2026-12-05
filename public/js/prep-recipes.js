// Owner area: the prep recipes the Prep Station iPad follows, and each step's how-to video.
// Replacing or removing a video happens only here (owner/admin back office). The Prep Station can only play them.
import { api, esc, toast, signOut } from "./common.js";
import { openVideo, ytThumb, videoCaption, fmtDur, PLAY_ICON } from "./shared/step-video.js";

const view = document.getElementById("view");
document.getElementById("signOutBtn").addEventListener("click", signOut);
const STEP_TYPES = { check: "Step", cooling: "Cooling log", portion: "Scale check", label: "Print labels" };
const KINDS = { standard: "Standard", cooling: "Cooked and cooled (cooling log)", portion: "Portioned (scale check)" };
let data = null, sel = null, draft = null, dirty = false;

window.addEventListener("beforeunload", (e) => { if (dirty) { e.preventDefault(); e.returnValue = ""; } });

async function boot() {
  const me = await api("/api/me");
  if (!me.user) { location.href = "/login.html"; return; }
  if (me.user.role !== "admin") { view.innerHTML = `<div class="card pa-card"><h2>Owners only</h2><p>Prep recipes and their videos are set up by the owner. The Prep Station plays them.</p></div>`; return; }
  await load();
  const want = +new URLSearchParams(location.search).get("item") || (data.items[0] && data.items[0].id);
  select(want);
}
async function load() { data = await api("/api/prep/items"); }

const vidCount = (it) => it.steps.filter((s) => s.video).length;
const ownCount = (it) => it.steps.filter((s) => s.video && s.video.kind === "upload").length;

function render() {
  const cats = {};
  for (const it of data.items) (cats[it.category] ||= []).push(it);
  const total = data.items.reduce((a, it) => a + it.steps.length, 0);
  const withV = data.items.reduce((a, it) => a + vidCount(it), 0);
  const own = data.items.reduce((a, it) => a + ownCount(it), 0);
  view.innerHTML = `
    <section class="pa-intro">
      <div><h2>What the Prep Station follows</h2>
      <p>Each step on the prep iPad has a play button for its how-to video. They all start as YouTube videos. Replace any of them with your own kitchen clip here: only owners can replace or remove a video, and the Prep Station can only play them.</p></div>
      <div class="pa-stats"><div><b>${withV}/${total}</b><span>steps with a video</span></div><div><b>${own}</b><span>your own clips</span></div></div>
    </section>
    <div class="pa-layout">
      <nav class="pa-list" aria-label="Prep items">
        <button class="btn btn-outline btn-sm pa-new" type="button" data-new>+ New prep item</button>
        ${Object.entries(cats).map(([c, items]) => `<div class="pa-cat">${esc(c)}</div>${items.map((it) => `
          <button type="button" class="pa-item${sel === it.id ? " active" : ""}${it.active ? "" : " is-off"}" data-item="${it.id}">
            <span class="pa-item-name">${esc(it.name)}</span>
            <span class="pa-item-meta">${it.steps.length} steps · ${vidCount(it)} videos${ownCount(it) ? ` · ${ownCount(it)} yours` : ""}${it.is_sample ? ` · <i>sample</i>` : ""}${it.active ? "" : " · off"}</span>
          </button>`).join("")}`).join("")}
      </nav>
      <section class="pa-editor" id="editor">${editorHtml()}</section>
    </div>`;
}

function select(id) {
  if (dirty && !confirm("You have unsaved changes. Discard them?")) return;
  const it = data.items.find((x) => x.id === id);
  sel = it ? it.id : null;
  draft = it ? structuredClone(it) : null;
  dirty = false;
  render();
}

function newItem() {
  if (dirty && !confirm("You have unsaved changes. Discard them?")) return;
  sel = null; dirty = true;
  draft = { id: null, name: "", category: "Prep", kind: "standard", yield_qty: null, yield_unit: "qt", par: 0, shelf_life_hours: 72, storage: "", location_id: data.locations[0] ? data.locations[0].id : null,
    allergens: [], label_copies: 1, active: true, default_videos: [], steps: [{ text: "", type: "check", timer_min: null, video: null }, { text: "Print labels and put one on every container.", type: "label", timer_min: null, video: null }] };
  render();
}

function editorHtml() {
  if (!draft) return `<p class="muted">Pick a prep item.</p>`;
  const d = draft;
  return `
    <div class="pa-savebar${dirty ? " is-dirty" : ""}">
      <span>${dirty ? "Unsaved changes" : d.is_sample ? "Sample recipe: edit it to make it yours" : `Saved${d.updated_by_name ? " by " + esc(d.updated_by_name) : ""}`}</span>
      <div class="row-actions">${dirty && d.id ? `<button class="btn btn-outline btn-sm" type="button" data-revert>Discard</button>` : ""}<button class="btn btn-primary btn-sm" type="button" data-save ${dirty ? "" : "disabled"}>Save</button></div>
    </div>
    <div class="card pa-card">
      <div class="pa-grid">
        <label class="pa-f pa-wide"><span>Name</span><input class="input-control" data-f="name" value="${esc(d.name)}" maxlength="80" /></label>
        <label class="pa-f"><span>Category</span><input class="input-control" data-f="category" value="${esc(d.category)}" maxlength="40" /></label>
        <label class="pa-f"><span>Type</span><select class="input-control" data-f="kind">${Object.entries(KINDS).map(([k, l]) => `<option value="${k}"${d.kind === k ? " selected" : ""}>${esc(l)}</option>`).join("")}</select></label>
        <label class="pa-f"><span>Yield unit</span><input class="input-control" data-f="yield_unit" value="${esc(d.yield_unit || "")}" maxlength="30" /></label>
        <label class="pa-f"><span>Par (on hand at open)</span><input class="input-control" type="number" min="0" step="0.5" data-f="par" value="${esc(d.par)}" /></label>
        <label class="pa-f"><span>Shelf life (hours)</span><input class="input-control" type="number" min="1" max="720" data-f="shelf_life_hours" value="${esc(d.shelf_life_hours)}" /></label>
        <label class="pa-f"><span>Labels per batch</span><input class="input-control" type="number" min="1" max="20" data-f="label_copies" value="${esc(d.label_copies)}" /></label>
        ${d.kind === "portion" ? `<label class="pa-f"><span>Target weight (oz)</span><input class="input-control" type="number" step="0.1" data-f="portion_target_oz" value="${esc(d.portion_target_oz ?? "")}" /></label>
        <label class="pa-f"><span>Tolerance ± (oz)</span><input class="input-control" type="number" step="0.1" data-f="portion_tolerance_oz" value="${esc(d.portion_tolerance_oz ?? 0.2)}" /></label>` : ""}
        <label class="pa-f"><span>Stored in</span><select class="input-control" data-f="location_id"><option value="">—</option>${data.locations.map((l) => `<option value="${l.id}"${d.location_id === l.id ? " selected" : ""}>${esc(l.name)}</option>`).join("")}</select></label>
        <label class="pa-f pa-wide"><span>Storage note (on the label)</span><input class="input-control" data-f="storage" value="${esc(d.storage || "")}" maxlength="120" /></label>
        <label class="pa-f pa-wide"><span>Allergens (comma separated, on the label)</span><input class="input-control" data-f="allergens" value="${esc((d.allergens || []).join(", "))}" /></label>
        <label class="pa-f pa-check"><input type="checkbox" data-f="active" ${d.active !== false ? "checked" : ""} /> <span>On the Prep Station list</span></label>
      </div>
    </div>
    <h3 class="section-title">Steps and how-to videos</h3>
    <ol class="pa-steps">${d.steps.map(stepHtml).join("")}</ol>
    <button class="btn btn-outline btn-sm" type="button" data-addstep>+ Add a step</button>`;
}

function stepHtml(s, i) {
  const def = (draft.default_videos || [])[i] || null;
  const v = s.video;
  const isDefault = v && v.kind === "youtube" && def && v.youtube_id === def.youtube_id;
  const badge = !v ? `<span class="pill pill-neutral">No video</span>` : v.kind === "upload" ? `<span class="pill pill-ok">Your clip</span>` : isDefault ? `<span class="pill pill-warn">Default (YouTube)</span>` : `<span class="pill pill-forest">YouTube, your pick</span>`;
  const thumb = !v ? `<div class="pa-thumb is-empty">No video</div>`
    : v.kind === "youtube" ? `<button type="button" class="pa-thumb" data-play="${i}" aria-label="Play ${esc(v.title)}"><img src="${esc(ytThumb(v.youtube_id))}" alt="" loading="lazy" /><span class="pa-thumb-play">${PLAY_ICON}</span></button>`
    : `<button type="button" class="pa-thumb is-clip" data-play="${i}" aria-label="Play ${esc(v.title)}"><span>Clip${v.duration_s ? " " + fmtDur(v.duration_s) : ""}</span><span class="pa-thumb-play">${PLAY_ICON}</span></button>`;
  return `
    <li class="pa-step" data-i="${i}">
      <div class="pa-step-main">
        <div class="pa-step-head">
          <span class="pa-step-no">${i + 1}</span>
          <select class="input-control pa-type" data-s="type" aria-label="Step type">${Object.entries(STEP_TYPES).map(([k, l]) => `<option value="${k}"${s.type === k ? " selected" : ""}>${esc(l)}</option>`).join("")}</select>
          <label class="pa-timer"><span>Timer</span><input class="input-control" type="number" min="1" max="600" placeholder="min" data-s="timer_min" value="${esc(s.timer_min ?? "")}" /></label>
          <div class="pa-step-move">
            <button type="button" class="btn-link" data-up ${i === 0 ? "disabled" : ""} aria-label="Move up">↑</button>
            <button type="button" class="btn-link" data-down ${i === draft.steps.length - 1 ? "disabled" : ""} aria-label="Move down">↓</button>
            <button type="button" class="btn-link" data-delstep aria-label="Delete step">Delete</button>
          </div>
        </div>
        <textarea class="input-control pa-text" data-s="text" rows="2" maxlength="500">${esc(s.text)}</textarea>
      </div>
      <div class="pa-video">
        ${thumb}
        <div class="pa-video-info">
          ${badge}
          ${v ? `<div class="pa-video-title">${esc(v.title)}</div><div class="pa-video-cap">${esc(videoCaption(v))}${v.start ? ` · starts at ${fmtDur(v.start)}` : ""}${v.end ? ` · stops at ${fmtDur(v.end)}` : ""}</div>` : `<div class="pa-video-cap">The play button won't show on this step.</div>`}
          <div class="pa-video-actions">
            ${v ? `<button class="btn btn-outline btn-sm" type="button" data-play="${i}">Play</button>` : ""}
            <button class="btn btn-forest btn-sm" type="button" data-replace="${i}">${v ? "Replace" : "Add video"}</button>
            ${v ? `<button class="btn btn-danger btn-sm" type="button" data-remove="${i}">Remove</button>` : ""}
            ${def && !isDefault ? `<button class="btn-link pa-restore" type="button" data-default="${i}">Use the default video</button>` : ""}
          </div>
        </div>
      </div>
    </li>`;
}

function markDirty() { dirty = true; const bar = view.querySelector(".pa-savebar"); if (bar) { bar.classList.add("is-dirty"); bar.querySelector("span").textContent = "Unsaved changes"; bar.querySelector("[data-save]").disabled = false; } }
function rerenderEditor() { document.getElementById("editor").innerHTML = editorHtml(); }

view.addEventListener("input", (e) => {
  const f = e.target.dataset.f, sKey = e.target.dataset.s;
  if (f) {
    let val = e.target.type === "checkbox" ? e.target.checked : e.target.value;
    if (f === "allergens") val = val.split(",").map((x) => x.trim()).filter(Boolean);
    if (f === "location_id") val = val ? +val : null;
    draft[f] = val; markDirty();
    if (f === "kind") rerenderEditor();
  }
  if (sKey) { const i = +e.target.closest("[data-i]").dataset.i; draft.steps[i][sKey] = e.target.value === "" && sKey === "timer_min" ? null : e.target.value; markDirty(); }
});

view.addEventListener("click", async (e) => {
  const t = e.target.closest("button");
  if (!t) return;
  if (t.dataset.item) return select(+t.dataset.item);
  if (t.hasAttribute("data-new")) return newItem();
  if (t.hasAttribute("data-save")) return save();
  if (t.hasAttribute("data-revert")) { dirty = false; return select(sel); }
  const li = t.closest("[data-i]");
  const i = li ? +li.dataset.i : null;
  if (t.dataset.play !== undefined) {
    const s = draft.steps[+t.dataset.play];
    return openVideo(s.video, { srcFor: (v) => `/api/prep/videos/${v.video_id}`, stepLabel: `${draft.name} · step ${+t.dataset.play + 1}`, theme: "light" });
  }
  if (t.dataset.replace !== undefined) return replaceDialog(+t.dataset.replace);
  if (t.dataset.remove !== undefined) {
    if (!confirm("Remove the video from this step? The play button won't show on the Prep Station.")) return;
    draft.steps[+t.dataset.remove].video = null; markDirty(); return rerenderEditor();
  }
  if (t.dataset.default !== undefined) { const k = +t.dataset.default; draft.steps[k].video = draft.default_videos[k]; markDirty(); return rerenderEditor(); }
  if (t.hasAttribute("data-addstep")) { draft.steps.push({ text: "", type: "check", timer_min: null, video: null }); markDirty(); return rerenderEditor(); }
  if (i === null) return;
  if (t.hasAttribute("data-delstep")) { if (draft.steps.length > 1 && confirm(`Delete step ${i + 1}?`)) { draft.steps.splice(i, 1); (draft.default_videos || []).splice(i, 1); markDirty(); rerenderEditor(); } return; }
  const swap = (a, b) => { [draft.steps[a], draft.steps[b]] = [draft.steps[b], draft.steps[a]]; const dv = draft.default_videos || []; [dv[a], dv[b]] = [dv[b], dv[a]]; markDirty(); rerenderEditor(); };
  if (t.hasAttribute("data-up") && i > 0) return swap(i, i - 1);
  if (t.hasAttribute("data-down") && i < draft.steps.length - 1) return swap(i, i + 1);
});

async function save() {
  const btn = view.querySelector("[data-save]");
  btn.disabled = true; btn.textContent = "Saving…";
  try {
    const body = { ...draft, steps: draft.steps.map((s) => ({ text: s.text, type: s.type, timer_min: s.timer_min === "" ? null : s.timer_min, photo_id: s.photo_id || null, video: s.video })) };
    const saved = draft.id ? await api(`/api/prep/items/${draft.id}`, { method: "PUT", body }) : await api("/api/prep/items", { method: "POST", body });
    dirty = false;
    await load();
    toast("Saved. The Prep Station shows it the next time a step is opened.");
    select(saved.id);
  } catch (err) { toast(err.message); btn.disabled = false; btn.textContent = "Save"; }
}

// ---------------- Replace: YouTube link or an uploaded clip ----------------
function replaceDialog(i) {
  const step = draft.steps[i];
  const dlg = document.createElement("div");
  dlg.className = "pa-modal";
  dlg.innerHTML = `
    <div class="pa-modal-box" role="dialog" aria-modal="true" aria-labelledby="paRepTitle">
      <div class="pa-modal-head"><h3 id="paRepTitle">${step.video ? "Replace" : "Add"} the video for step ${i + 1}</h3><button type="button" class="btn-link" data-x>Close</button></div>
      <p class="pa-modal-step">${esc(step.text || "(no step text yet)")}</p>
      <div class="pa-tabs" role="tablist">
        <button type="button" role="tab" class="pa-tab active" data-tab="upload" aria-selected="true">Upload your clip</button>
        <button type="button" role="tab" class="pa-tab" data-tab="youtube" aria-selected="false">YouTube link</button>
      </div>
      <div class="pa-pane" data-pane="upload">
        <p class="muted">A 20 to 60 second phone video of your cook doing this step works best. MP4 or MOV (what iPhones and Android phones record).</p>
        <label class="pa-file"><input type="file" accept="video/mp4,video/quicktime,.mp4,.mov" data-file /><span>Choose a video</span></label>
        <label class="pa-f"><span>Title</span><input class="input-control" data-vtitle maxlength="160" placeholder="e.g. Pressing a 6 oz patty" /></label>
        <div class="pa-progress" hidden><div class="pa-bar"><i></i></div><span data-ptext></span></div>
        <div class="pa-modal-actions"><button class="btn btn-primary" type="button" data-upload disabled>Upload and use it</button></div>
      </div>
      <div class="pa-pane" data-pane="youtube" hidden>
        <label class="pa-f"><span>YouTube link</span><input class="input-control" data-yurl placeholder="https://www.youtube.com/watch?v=… or youtu.be/…" /></label>
        <div class="pa-grid2">
          <label class="pa-f"><span>Start at (seconds, optional)</span><input class="input-control" type="number" min="0" data-ystart /></label>
          <label class="pa-f"><span>Stop at (seconds, optional)</span><input class="input-control" type="number" min="0" data-yend /></label>
        </div>
        <div class="pa-ycheck" data-yresult></div>
        <div class="pa-modal-actions"><button class="btn btn-outline" type="button" data-ycheck>Check link</button><button class="btn btn-primary" type="button" data-yuse disabled>Use this video</button></div>
      </div>
    </div>`;
  document.body.appendChild(dlg);
  let picked = null, ytChecked = null, busy = false;
  const close = () => { if (!busy) dlg.remove(); };
  const q = (s) => dlg.querySelector(s);
  dlg.addEventListener("click", async (e) => {
    if (e.target === dlg || e.target.closest("[data-x]")) return close();
    const tab = e.target.closest("[data-tab]");
    if (tab) {
      dlg.querySelectorAll("[data-tab]").forEach((b) => { b.classList.toggle("active", b === tab); b.setAttribute("aria-selected", b === tab); });
      dlg.querySelectorAll("[data-pane]").forEach((p) => (p.hidden = p.dataset.pane !== tab.dataset.tab));
    }
    if (e.target.closest("[data-ycheck]")) {
      const res = q("[data-yresult]");
      res.innerHTML = `<span class="muted">Checking with YouTube…</span>`;
      try {
        ytChecked = await api("/api/prep/videos/youtube", { method: "POST", body: { url: q("[data-yurl]").value, start: q("[data-ystart]").value || null, end: q("[data-yend]").value || null } });
        res.innerHTML = `<img src="${esc(ytThumb(ytChecked.youtube_id))}" alt="" /><div><b>${esc(ytChecked.title)}</b><span>${esc(ytChecked.channel || "")}</span></div>`;
        q("[data-yuse]").disabled = false;
      } catch (err) { ytChecked = null; q("[data-yuse]").disabled = true; res.innerHTML = `<span class="pa-err">${esc(err.message)}</span>`; }
    }
    if (e.target.closest("[data-yuse]") && ytChecked) { step.video = ytChecked; markDirty(); rerenderEditor(); dlg.remove(); toast("Video swapped. Save to put it on the Prep Station."); }
    if (e.target.closest("[data-upload]") && picked) {
      busy = true;
      try { step.video = await uploadClip(picked, q("[data-vtitle]").value.trim(), (p, msg) => { q(".pa-progress").hidden = false; q(".pa-bar i").style.width = `${Math.round(p * 100)}%`; q("[data-ptext]").textContent = msg; }); markDirty(); rerenderEditor(); busy = false; dlg.remove(); toast("Clip uploaded. Save to put it on the Prep Station."); }
      catch (err) { busy = false; q("[data-ptext]").textContent = err.message; q(".pa-progress").classList.add("is-error"); }
    }
  });
  q("[data-yurl]").addEventListener("input", () => { ytChecked = null; q("[data-yuse]").disabled = true; });
  q("[data-file]").addEventListener("change", async (e) => {
    const f = e.target.files[0];
    picked = null; q("[data-upload]").disabled = true;
    if (!f) return;
    const type = f.type || (/\.mov$/i.test(f.name) ? "video/quicktime" : /\.mp4$/i.test(f.name) ? "video/mp4" : "");
    if (!["video/mp4", "video/quicktime"].includes(type)) { toast("Pick an MP4 or MOV video."); return; }
    const duration = await probeDuration(f);
    picked = { file: f, type, duration };
    q(".pa-file span").textContent = `${f.name} · ${(f.size / 1048576).toFixed(1)} MB${duration ? " · " + fmtDur(duration) : ""}`;
    if (!q("[data-vtitle]").value) q("[data-vtitle]").value = (step.text || "").split(/[.!?]/)[0].slice(0, 80);
    q("[data-upload]").disabled = false;
  });
}

function probeDuration(file) {
  return new Promise((resolve) => {
    const v = document.createElement("video");
    const url = URL.createObjectURL(file);
    const done = (d) => { URL.revokeObjectURL(url); resolve(Number.isFinite(d) ? Math.round(d * 10) / 10 : null); };
    v.preload = "metadata"; v.muted = true;
    v.onloadedmetadata = () => done(v.duration);
    v.onerror = () => done(null);
    setTimeout(() => done(null), 8000);
    v.src = url;
  });
}

async function uploadClip({ file, type, duration }, title, progress) {
  const start = await api("/api/prep/videos", { method: "POST", body: { mime: type, size: file.size, title: title || file.name.replace(/\.[^.]+$/, ""), duration_s: duration } });
  for (let n = 0; n < start.chunks; n++) {
    const part = file.slice(n * start.chunk_size, Math.min(file.size, (n + 1) * start.chunk_size));
    let ok = false, last = null;
    for (let attempt = 0; attempt < 3 && !ok; attempt++) {
      const r = await fetch(`/api/prep/videos/${start.id}/chunks/${n}`, { method: "PUT", credentials: "same-origin", headers: { "content-type": "application/octet-stream" }, body: part });
      if (r.ok) ok = true; else { last = (await r.json().catch(() => ({}))).error || `Upload failed (${r.status})`; if (r.status < 500) break; }
    }
    if (!ok) throw new Error(last || "Upload failed. Try again.");
    progress((n + 1) / start.chunks, `Uploading… ${Math.round(((n + 1) / start.chunks) * 100)}%`);
  }
  progress(1, "Finishing…");
  return api(`/api/prep/videos/${start.id}/finish`, { method: "POST", body: {} });
}

boot().catch((e) => { view.innerHTML = `<p class="pa-err">${esc(e.message)}</p>`; });
