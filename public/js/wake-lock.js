// Keeps the screen on while the batch checklist is open (Screen Wake Lock API). Re-asks when the tab returns.
let sentinel = null, wanted = false, onChange = () => {};

async function acquire() {
  if (!("wakeLock" in navigator)) { onChange("unsupported"); return; }
  try {
    sentinel = await navigator.wakeLock.request("screen");
    sentinel.addEventListener("release", () => { sentinel = null; if (wanted) onChange("off"); });
    onChange("on");
  } catch { onChange("off"); }   // the browser may refuse until the next tap
}

const onVisible = () => { if (wanted && document.visibilityState === "visible" && !sentinel) acquire(); };

export function keepAwake(cb) {
  onChange = cb || onChange; wanted = true;
  document.addEventListener("visibilitychange", onVisible);
  if (sentinel) { onChange("on"); return Promise.resolve(); }   // already holding it (the brew iPad shell keeps it all day)
  return acquire();
}
export function retryAwake() { if (wanted && !sentinel) return acquire(); }
export async function allowSleep() {
  wanted = false;
  document.removeEventListener("visibilitychange", onVisible);
  if (sentinel) { try { await sentinel.release(); } catch { /* already released */ } sentinel = null; }
}
