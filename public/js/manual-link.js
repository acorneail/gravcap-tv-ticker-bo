// Adds a "Manual" button (opens the role's PDF manual in a new tab) to an employee screen's button row.
// <body data-manual="server"> prefers that role's manual; otherwise staff see one button per role they have,
// and managers see the Owners manual.
import { api } from "./common.js";

(async () => {
  try {
    const { manuals } = await api("/api/manuals/access");
    if (!manuals.length) return;
    const want = document.body.dataset.manual;
    let list = manuals.filter((m) => m.key === want);
    if (!list.length) list = manuals.some((m) => m.key === "owner") ? manuals.filter((m) => m.key === "owner") : manuals;
    const row = document.querySelector(".emp-topbar .row-actions");
    if (!row) return;
    const anchor = document.getElementById("signOutBtn");
    for (const m of list) {
      const a = document.createElement("a");
      a.className = "btn btn-outline btn-sm";
      a.href = m.url; a.target = "_blank"; a.rel = "noopener";
      a.dataset.manualLink = m.key;
      a.textContent = list.length === 1 ? "Manual" : m.label;
      row.insertBefore(a, anchor || null);
    }
  } catch { /* signed out or no manual: no button */ }
})();
