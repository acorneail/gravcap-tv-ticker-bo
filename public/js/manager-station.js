// Manager iPad entry point. See mstation/core.js for sign-in and the 10-minute lock.
import { S, raw0, signedIn, showPicker, listenForWedge, SCAN_ICON, toast } from "./mstation/core.js";
import "./mstation/schedule.js";
import "./mstation/approvals.js";
import "./mstation/receiving.js";
import { scanAnything, openCode } from "./mstation/counts.js";
import "./mstation/hr.js";
import "./mstation/tasks.js";

const scanBtn = document.getElementById("scanBtn");
scanBtn.innerHTML = `${SCAN_ICON}<span>Scan</span>`;
scanBtn.addEventListener("click", () => scanAnything());
// A Bluetooth barcode scanner (it types the code and presses Enter) works on any screen once someone is signed in.
listenForWedge((code) => { if (S.manager) openCode(code).catch((e) => { if (!e.quiet) toast(e.message); }); });

(async function boot() {
  const r = await raw0("/api/mstation/me");
  if (r.data && r.data.manager) signedIn(r.data.manager); else showPicker();
})();
