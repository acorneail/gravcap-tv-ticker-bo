// Back-office menu: how many cook-recipe suggestions are waiting for a manager.
import { api } from "./common.js";

(async () => {
  try {
    const r = await api("/api/cook-recipes");
    if (r.pending) document.querySelectorAll("[data-cook-badge]").forEach((b) => { b.textContent = r.pending; b.hidden = false; });
  } catch { /* optional */ }
})();
