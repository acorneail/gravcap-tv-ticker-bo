// Shows the "My open tickets" button on the employee home screen for servers (and managers).
import { api } from "./common.js";

(async () => {
  try {
    const a = await api("/api/my-tickets/access");
    if (a.allowed) document.getElementById("myTicketsLink").hidden = false;
  } catch { /* not allowed or signed out: button stays hidden */ }
})();
