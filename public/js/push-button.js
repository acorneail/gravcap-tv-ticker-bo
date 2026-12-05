// "Turn on phone alerts" for staff phones and the manager screen. Hidden entirely until the owner has set the VAPID secrets (SETUP.md).
// iPhone and iPad only deliver web alerts to an app that was added to the Home Screen, so there we explain that instead of offering a dead button.
import { api, esc, toast } from "./common.js";

const IOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
const STANDALONE = navigator.standalone === true || window.matchMedia("(display-mode: standalone)").matches;
const SUPPORTED = "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;

function keyBytes(b64u) {
  const s = b64u.replace(/-/g, "+").replace(/_/g, "/"), pad = "=".repeat((4 - (s.length % 4)) % 4);
  return Uint8Array.from(atob(s + pad), (c) => c.charCodeAt(0));
}

const SHARE = `<svg class="push-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v12"/><path d="M8 7l4-4 4 4"/><path d="M5 12v7a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-7"/></svg>`;
const BELL = `<svg class="push-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.9 1.9 0 0 0 3.4 0"/></svg>`;

export async function mountPush(root, { manager = false } = {}) {
  if (!root) return;
  let cfg;
  try { cfg = await api("/api/push/config"); } catch { root.hidden = true; return; }
  if (!cfg.enabled) {
    root.hidden = !manager;
    if (manager) root.innerHTML = `<div class="push-card"><div class="push-text"><strong>${BELL} Phone alerts aren't set up yet</strong><span>One-time setup: add the three VAPID secrets (see SETUP.md, "Phone alerts"). Until then staff won't see an alerts button.</span></div></div>`;
    return;
  }
  root.hidden = false;
  let reg = null, sub = null, busy = false, note = "";

  async function refresh() {
    sub = null;
    if (SUPPORTED && (!IOS || STANDALONE)) {
      try {
        reg = await navigator.serviceWorker.register("/sw.js");
        await navigator.serviceWorker.ready;
        sub = await reg.pushManager.getSubscription();
        if (sub) {
          const r = await api("/api/push/check", { method: "POST", body: { endpoint: sub.endpoint } });
          if (!r.subscribed) { await sub.unsubscribe(); sub = null; } // the server forgot it, or the keys changed: start clean
        }
      } catch (e) { note = "Couldn't start phone alerts on this device."; }
    }
    draw();
  }

  function draw() {
    if (IOS && !STANDALONE) {
      root.innerHTML = `<div class="push-card push-ios"><div class="push-text"><strong>${BELL} Get alerts on this ${/iPad/.test(navigator.userAgent) ? "iPad" : "iPhone"}</strong>
        <span>Apple only sends alerts to apps on the Home Screen. Tap ${SHARE} <b>Share</b> in Safari, choose <b>Add to Home Screen</b>, then open Gravcap from your Home Screen and tap <b>Turn on alerts</b>.</span></div></div>`;
      return;
    }
    if (!SUPPORTED) {
      root.innerHTML = `<div class="push-card"><div class="push-text"><strong>${BELL} Alerts aren't available in this browser</strong><span>Try Chrome or Safari on your phone.</span></div></div>`;
      return;
    }
    const denied = Notification.permission === "denied";
    if (sub) {
      root.innerHTML = `<div class="push-card push-on"><div class="push-text"><strong>${BELL} Alerts are on for this phone</strong><span>${esc(note) || "You'll get a buzz when something needs you."}</span></div>
        <div class="push-actions"><button class="btn btn-outline btn-sm" type="button" data-act="test"${busy ? " disabled" : ""}>Send a test</button><button class="btn btn-outline btn-sm" type="button" data-act="off"${busy ? " disabled" : ""}>Turn off</button></div></div>`;
    } else {
      root.innerHTML = `<div class="push-card"><div class="push-text"><strong>${BELL} Phone alerts</strong>
        <span>${denied ? "Alerts are blocked for this site. Allow notifications for Gravcap in your phone's settings, then come back." : esc(note) || "Get a buzz for drink check-ins and other things that need you."}</span></div>
        <div class="push-actions"><button class="btn btn-primary btn-sm" type="button" data-act="on"${busy || denied ? " disabled" : ""}>Turn on alerts</button></div></div>`;
    }
    root.querySelectorAll("[data-act]").forEach((b) => b.addEventListener("click", () => act(b.dataset.act)));
  }

  async function act(what) {
    if (busy) return;
    busy = true; note = ""; draw();
    try {
      if (what === "on") {
        const perm = await Notification.requestPermission(); // must run straight from the tap
        if (perm !== "granted") { note = perm === "denied" ? "" : "Alerts stay off until you allow notifications."; return; }
        reg = reg || (await navigator.serviceWorker.register("/sw.js"));
        await navigator.serviceWorker.ready;
        const s = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(cfg.public_key) });
        await api("/api/push/subscribe", { method: "POST", body: { subscription: s.toJSON() } });
        sub = s; toast("Alerts are on.");
      } else if (what === "off") {
        const endpoint = sub.endpoint;
        await sub.unsubscribe(); sub = null;
        await api("/api/push/unsubscribe", { method: "POST", body: { endpoint } });
        toast("Alerts are off for this phone.");
      } else if (what === "test") {
        const r = await api("/api/push/test", { method: "POST" });
        note = r.ok ? "Test sent. It should arrive in a moment." : "The test didn't go through. Try turning alerts off and on again.";
      }
    } catch (e) {
      note = /push service|permission|denied|abort/i.test(e.message) ? "This phone wouldn't sign up for alerts. Check its notification settings." : e.message;
    } finally { busy = false; draw(); }
  }

  await refresh();
}

const slot = document.getElementById("pushSlot");
if (slot && !slot.dataset.manual) mountPush(slot);
