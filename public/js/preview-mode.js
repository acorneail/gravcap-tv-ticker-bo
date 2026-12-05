// Owner station preview (loaded first, as a classic script, by /preview/<kind> pages; see src/preview.js).
// Tags every same-origin API call with X-GC-Preview so the server answers as that station, read-only.
// The server refuses every write from a preview; this file only explains it on screen when that happens.
(() => {
  const kind = (document.currentScript && document.currentScript.dataset.kind) || "";
  window.GC_PREVIEW = kind;
  const realFetch = window.fetch.bind(window);
  const sameOrigin = (u) => { try { return new URL(u, location.href).origin === location.origin; } catch { return false; } };
  let flashTimer = null;
  function flash() {
    let el = document.getElementById("gcPreviewFlash");
    if (!el) {
      el = document.createElement("div");
      el.id = "gcPreviewFlash";
      el.className = "gc-preview-flash";
      el.setAttribute("role", "status");
      document.body.appendChild(el);
    }
    el.textContent = "Owner preview: nothing is saved. That tap would save something on the real iPad.";
    el.hidden = false;
    clearTimeout(flashTimer);
    flashTimer = setTimeout(() => { el.hidden = true; }, 3500);
  }
  window.fetch = async (input, init = {}) => {
    const url = typeof input === "string" || input instanceof URL ? String(input) : input.url;
    if (!sameOrigin(url)) return realFetch(input, init);
    const headers = new Headers(init.headers || (input instanceof Request ? input.headers : undefined));
    headers.set("X-GC-Preview", kind);
    const res = await realFetch(input, { ...init, headers });
    if (res.status === 403) {
      try { const d = await res.clone().json(); if (d && d.code === "preview_readonly") flash(); } catch { /* not JSON */ }
    }
    return res;
  };
  // No beacons, no background workers, no push sign-up from a preview.
  if (navigator.sendBeacon) navigator.sendBeacon = () => false;
  if (navigator.serviceWorker) {
    try { Object.defineProperty(navigator.serviceWorker, "register", { value: () => Promise.reject(new Error("Owner preview")) }); } catch { /* read-only in some browsers */ }
  }
  const XO = window.XMLHttpRequest && window.XMLHttpRequest.prototype.open;
  if (XO) {
    window.XMLHttpRequest.prototype.open = function (m, u, ...rest) { XO.call(this, m, u, ...rest); try { if (sameOrigin(u)) this.setRequestHeader("X-GC-Preview", kind); } catch { /* ignore */ } };
  }
})();
