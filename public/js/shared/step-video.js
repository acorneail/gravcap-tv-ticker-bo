// Plays a prep step's how-to video in a full-screen sheet. Used by the Prep Station (play only) and by the owner's
// Prep Recipes editor (preview). YouTube plays through youtube-nocookie.com, muted (kitchens are loud and iPads only
// autoplay muted), inline, from the step's start time. Uploaded clips stream from the app with Range requests.
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

export function ytThumb(id) { return `https://i.ytimg.com/vi/${encodeURIComponent(id)}/mqdefault.jpg`; }

export function ytEmbedUrl(v) {
  const p = new URLSearchParams({ autoplay: "1", mute: "1", playsinline: "1", rel: "0", modestbranding: "1", iv_load_policy: "3" });
  if (v.start) p.set("start", String(v.start));
  if (v.end) p.set("end", String(v.end));
  return `https://www.youtube-nocookie.com/embed/${encodeURIComponent(v.youtube_id)}?${p}`;
}

export const PLAY_ICON = `<svg viewBox="0 0 24 24" aria-hidden="true" width="22" height="22"><circle cx="12" cy="12" r="11" fill="currentColor" opacity=".18"/><path d="M10 8l6 4-6 4z" fill="currentColor"/></svg>`;

export function fmtDur(s) { if (!s && s !== 0) return ""; const m = Math.floor(s / 60), r = Math.round(s % 60); return `${m}:${String(r).padStart(2, "0")}`; }

/** Small caption for a video: "YouTube · Gordon Ramsay" or "Gravcap clip · 0:24". */
export function videoCaption(v) {
  if (!v) return "";
  if (v.kind === "youtube") return `YouTube${v.channel ? " · " + v.channel : ""}`;
  return `Gravcap clip${v.duration_s ? " · " + fmtDur(v.duration_s) : ""}`;
}

/**
 * openVideo(video, { srcFor, stepLabel, theme }) — srcFor(video) gives the URL of an uploaded clip
 * (each screen has its own play-only route). Returns a close() function.
 */
export function openVideo(v, { srcFor = (x) => `/api/pstation/videos/${x.video_id}`, stepLabel = "", theme = "dark" } = {}) {
  if (!v) return () => {};
  const wrap = document.createElement("div");
  wrap.className = `sv-sheet sv-${theme}`;
  wrap.setAttribute("role", "dialog");
  wrap.setAttribute("aria-modal", "true");
  wrap.setAttribute("aria-label", "How-to video");
  const media = v.kind === "youtube"
    ? `<iframe class="sv-frame" src="${esc(ytEmbedUrl(v))}" title="${esc(v.title)}" allow="autoplay; encrypted-media; picture-in-picture; fullscreen" allowfullscreen referrerpolicy="strict-origin-when-cross-origin"></iframe>`
    : `<video class="sv-frame" src="${esc(srcFor(v))}" controls autoplay muted playsinline preload="metadata"></video>`;
  wrap.innerHTML = `
    <div class="sv-box">
      <div class="sv-head">
        <div class="sv-titles">${stepLabel ? `<small>${esc(stepLabel)}</small>` : ""}<strong>${esc(v.title || "How-to video")}</strong><span>${esc(videoCaption(v))}${v.kind === "youtube" ? " · starts muted, tap the speaker for sound" : ""}</span></div>
        <button type="button" class="sv-close" aria-label="Close video">Close</button>
      </div>
      <div class="sv-media">${media}</div>
    </div>`;
  const close = () => { wrap.remove(); document.removeEventListener("keydown", onKey); };
  const onKey = (e) => { if (e.key === "Escape") close(); };
  wrap.addEventListener("click", (e) => { if (e.target === wrap || e.target.closest(".sv-close")) close(); });
  document.addEventListener("keydown", onKey);
  document.body.appendChild(wrap);
  wrap.querySelector(".sv-close").focus();
  return close;
}
