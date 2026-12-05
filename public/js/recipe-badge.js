// Shows how many recipe suggestions are waiting for a manager, next to "Recipe Books" in the back-office menu.
import { api } from "./common.js";

(async () => {
  try {
    const r = await api("/api/recipes/books");
    if (r.pending) document.querySelectorAll("[data-recipe-badge]").forEach((b) => { b.textContent = r.pending; b.hidden = false; });
  } catch { /* the badge is optional */ }
})();
