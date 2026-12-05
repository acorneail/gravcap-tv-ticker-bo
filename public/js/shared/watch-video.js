// "Watch video" for menu items and brewing steps. The button only exists where the owner set a link; nothing plays
// until someone taps it. YouTube opens in the same full-screen sheet as the Prep Station's step videos; any other
// link opens in a new tab.
import { openVideo, PLAY_ICON } from "./step-video.js";

const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

/** The small button, or "" when there's no video (no placeholder, ever). */
export function watchBtn(video, label = "", cls = "") {
  if (!video || !video.url) return "";
  return `<button type="button" class="wv-btn ${cls}" data-watch="${esc(JSON.stringify(video))}" data-watch-label="${esc(label)}" aria-label="Watch video${label ? `: ${esc(label)}` : ""}">${PLAY_ICON}<span>Watch video</span></button>`;
}

export function openWatch(video, label = "") {
  if (!video) return;
  if (video.kind === "youtube") return openVideo({ kind: "youtube", youtube_id: video.youtube_id, start: video.start || null, title: label || "Video" }, { stepLabel: label ? "Watch video" : "" });
  window.open(video.url, "_blank", "noopener");
}

// One listener for the whole page, in the capture phase, so a tap on the button never also ticks the item or step under it.
document.addEventListener("click", (e) => {
  const b = e.target.closest && e.target.closest("[data-watch]");
  if (!b) return;
  e.preventDefault();
  e.stopPropagation();
  try { openWatch(JSON.parse(b.dataset.watch), b.dataset.watchLabel || ""); } catch { /* bad data: ignore */ }
}, true);
