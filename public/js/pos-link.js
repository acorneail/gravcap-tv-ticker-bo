// Shows "Take an order" (servers) and "Bar" (bartenders) on the employee home screen once a manager has turned ordering on.
import { api } from "./common.js";

(async () => {
  try {
    const a = await api("/api/pos/access");
    if (!a.enabled) return;
    if (a.server) document.getElementById("posLink").hidden = false;
    if (a.can_bar) document.getElementById("barLink").hidden = false;
  } catch { /* not allowed or signed out: buttons stay hidden */ }
})();
