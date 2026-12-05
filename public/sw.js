// Gravcap service worker: phone alerts only. It caches nothing, so the app always loads fresh from the network.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));

// A push arrives (the app doesn't need to be open). Every push must show a notification.
self.addEventListener("push", (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch { d = { body: e.data ? e.data.text() : "" }; }
  e.waitUntil(self.registration.showNotification(d.title || "Gravcap Brewing", {
    body: d.body || "",
    icon: "/assets/icon-192.png",
    badge: "/assets/icon-192.png",
    tag: d.tag || d.kind || "gravcap",
    renotify: true,
    data: { url: d.url || "/my-schedule.html", kind: d.kind || "" }
  }));
});

// Tapping it opens the screen it points at, reusing an open Gravcap window when there is one.
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const url = new URL((e.notification.data && e.notification.data.url) || "/my-schedule.html", self.location.origin);
  if (url.origin !== self.location.origin) return;
  e.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const w of wins) {
      if (new URL(w.url).origin === url.origin && "focus" in w) {
        await w.focus();
        if ("navigate" in w && w.url !== url.href) { try { await w.navigate(url.href); } catch { /* keep the focused window */ } }
        return;
      }
    }
    await self.clients.openWindow(url.href);
  })());
});

// If the phone's push service rotates the subscription, sign the new one up quietly.
self.addEventListener("pushsubscriptionchange", (e) => {
  e.waitUntil((async () => {
    try {
      const cfg = await (await fetch("/api/push/config", { credentials: "same-origin" })).json();
      if (!cfg.enabled || !cfg.public_key) return;
      const pad = "=".repeat((4 - (cfg.public_key.length % 4)) % 4);
      const key = Uint8Array.from(atob((cfg.public_key + pad).replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
      const sub = await self.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
      await fetch("/api/push/subscribe", { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify({ subscription: sub.toJSON() }) });
    } catch { /* they can turn alerts on again from the button */ }
  })());
});
