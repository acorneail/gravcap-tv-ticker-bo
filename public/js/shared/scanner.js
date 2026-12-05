// Camera barcode scanner for the station iPads. Uses the browser's BarcodeDetector where there is one and our own
// Code 128 decoder (barcode-decode.js) everywhere else (iPad Safari). Typing the code always works, and a
// Bluetooth scanner that types like a keyboard is picked up by listenForWedge().
import { decodeImage } from "./barcode-decode.js";

const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const CAM_ICON = `<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7V5a2 2 0 0 1 2-2h2M17 3h2a2 2 0 0 1 2 2v2M21 17v2a2 2 0 0 1-2 2h-2M7 21H5a2 2 0 0 1-2-2v-2"/><path d="M7 8v8M10 8v8M13 8v8M17 8v8"/></svg>`;
export { CAM_ICON as SCAN_ICON };

let beepCtx = null;
function beep() {
  try {
    beepCtx = beepCtx || new (window.AudioContext || window.webkitAudioContext)();
    const o = beepCtx.createOscillator(), g = beepCtx.createGain();
    o.frequency.value = 1760; g.gain.value = 0.08; o.connect(g); g.connect(beepCtx.destination);
    o.start(); o.stop(beepCtx.currentTime + 0.09);
  } catch { /* no sound is fine */ }
}

/**
 * Open the scan sheet. onCode(code) runs for a scanned or typed code; return true (or a promise of true) to close the
 * sheet, or throw an Error to show its message and keep scanning.
 */
export function openScanner({ title = "Scan a barcode", hint = "Hold the barcode inside the box. Shelf tags and food labels both work.", onCode }) {
  const el = document.createElement("div");
  el.className = "sc-sheet";
  el.setAttribute("role", "dialog");
  el.setAttribute("aria-modal", "true");
  el.setAttribute("aria-label", title);
  el.innerHTML = `<div class="sc-box">
    <div class="sc-head"><strong>${esc(title)}</strong><button type="button" class="k-btn sc-close" data-close>Close</button></div>
    <div class="sc-cam"><video playsinline muted autoplay></video><div class="sc-aim" aria-hidden="true"><i></i></div><p class="sc-camnote" hidden></p></div>
    <p class="sc-status" role="status" aria-live="polite">${esc(hint)}</p>
    <form class="sc-type" autocomplete="off"><label for="scCode">Or type the code</label>
      <div class="sc-type-row"><input id="scCode" class="st-input" inputmode="text" autocapitalize="characters" spellcheck="false" placeholder="L0003 or P26112601" maxlength="24" />
      <button class="k-btn primary" type="submit">Look up</button></div></form>
  </div>`;
  document.body.appendChild(el);
  const video = el.querySelector("video"), status = el.querySelector(".sc-status"), note = el.querySelector(".sc-camnote");
  let stream = null, timer = null, closed = false, busy = false, lastMiss = "";
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  let detector = null;
  try { if ("BarcodeDetector" in window) detector = new window.BarcodeDetector({ formats: ["code_128"] }); } catch { detector = null; }

  const setStatus = (msg, bad = false) => { status.textContent = msg; status.classList.toggle("is-bad", bad); };
  function close() {
    if (closed) return; closed = true;
    clearTimeout(timer);
    if (stream) stream.getTracks().forEach((t) => t.stop());
    el.remove();
    document.removeEventListener("keydown", onKey, true);
  }
  async function handle(code, how) {
    if (busy || closed) return;
    const c = String(code || "").trim();
    if (!c) return;
    busy = true;
    if (how === "camera") beep();
    setStatus(`Looking up ${c}…`);
    try {
      const done = await onCode(c, how);
      if (done !== false) close();
    } catch (e) {
      lastMiss = c;
      setStatus(e.message || "That code didn't match anything.", true);
    } finally { busy = false; }
  }

  async function tick() {
    if (closed) return;
    if (!busy && video.readyState >= 2 && video.videoWidth) {
      try {
        let code = null;
        if (detector) {
          const found = await detector.detect(video);
          if (found && found[0]) code = found[0].rawValue;
        } else {
          // the middle band of the frame, at up to 1280 px wide
          const vw = video.videoWidth, vh = video.videoHeight;
          const sw = vw, sh = Math.round(vh * 0.6), sy = Math.round((vh - sh) / 2);
          const scale = Math.min(1, 1280 / sw);
          canvas.width = Math.round(sw * scale); canvas.height = Math.round(sh * scale);
          ctx.drawImage(video, 0, sy, sw, sh, 0, 0, canvas.width, canvas.height);
          code = decodeImage(ctx.getImageData(0, 0, canvas.width, canvas.height));
        }
        if (code && code !== lastMiss) await handle(code, "camera");
      } catch { /* keep trying */ }
    }
    if (!closed) timer = setTimeout(tick, detector ? 150 : 90);
  }

  async function startCamera() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) { camOff("This browser can't use the camera here. Type the code below."); return; }
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: "environment" }, width: { ideal: 1920 }, height: { ideal: 1080 } } });
      if (closed) { stream.getTracks().forEach((t) => t.stop()); return; }
      video.srcObject = stream;
      await video.play().catch(() => {});
      tick();
    } catch (e) {
      camOff(e && e.name === "NotAllowedError" ? "The camera is blocked for this page. On the iPad: Settings, Safari, Camera, Allow. Or type the code below."
        : e && e.name === "NotFoundError" ? "No camera found. Type the code below." : "The camera didn't start. Type the code below.");
    }
  }
  function camOff(msg) { el.classList.add("is-nocam"); note.hidden = false; note.textContent = msg; setStatus("Type the code printed under the barcode."); }

  // a Bluetooth scanner types the code fast and presses Enter
  let buf = "", lastKey = 0;
  function onKey(e) {
    if (e.key === "Escape") { close(); return; }
    if (e.target && e.target.id === "scCode") return;
    const now = Date.now();
    if (now - lastKey > 80) buf = "";
    lastKey = now;
    if (e.key === "Enter" && buf.length >= 4) { e.preventDefault(); const c = buf; buf = ""; handle(c, "scanner"); }
    else if (e.key.length === 1) buf += e.key;
  }
  document.addEventListener("keydown", onKey, true);
  el.querySelector("[data-close]").addEventListener("click", close);
  el.querySelector(".sc-type").addEventListener("submit", (e) => { e.preventDefault(); const v = el.querySelector("#scCode").value; lastMiss = ""; handle(v, "typed"); });
  startCamera();
  return { close, el };
}

/** Outside the scan sheet: a Bluetooth/USB scanner's fast keystrokes + Enter call onCode. Ignored while typing in a field. */
export function listenForWedge(onCode) {
  let buf = "", last = 0;
  const h = (e) => {
    if (document.querySelector(".sc-sheet")) return;
    const t = e.target;
    if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable)) return;
    const now = Date.now();
    if (now - last > 60) buf = "";
    last = now;
    if (e.key === "Enter" && buf.length >= 4) { const c = buf; buf = ""; onCode(c); }
    else if (e.key.length === 1) buf += e.key;
  };
  document.addEventListener("keydown", h);
  return () => document.removeEventListener("keydown", h);
}
