// Shows the "Cook recipes" link on the employee page only for people in the Cook group.
import { api } from "./common.js";

(async () => {
  try {
    const a = await api("/api/cook-recipes/access");
    if (a.allowed) document.getElementById("cookRecipesLink").hidden = false;
  } catch { /* not a cook: link stays hidden */ }
})();

// "Manager iPad PIN" for people with the manager role (they set their own PIN for the Manager iPad).
(async () => {
  try {
    const a = await api("/api/stations/me");
    if (a.manager) { const l = document.getElementById("ipadPinLink"); if (l) l.hidden = false; }
  } catch { /* no link */ }
})();
