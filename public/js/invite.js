import { api, esc } from "./common.js";
import { startEnrollment } from "./security-setup.js";
const token = location.hash.slice(1);
const form = document.getElementById("inviteForm");
const err = document.getElementById("inviteError");
function fail(msg) { err.textContent = msg; err.hidden = false; }
if (!token) fail("This invite link is incomplete. Ask your manager to send it again.");
else api(`/api/invites/${encodeURIComponent(token)}`).then((inv) => {
  const brandSub = document.querySelector(".brand-sub");
  if (brandSub) brandSub.textContent = inv.role === "admin" ? "Set up your manager login" : "Set up your employee login";
  document.getElementById("inviteWho").innerHTML = `Welcome, <strong>${esc(inv.name)}</strong>. You'll sign in with <strong>${esc(inv.email)}</strong>.`;
  form.hidden = false;
}).catch((e) => fail(e.message));
form.addEventListener("submit", async (e) => {
  e.preventDefault();
  err.hidden = true;
  const p1 = form.newPassword.value, p2 = form.newPassword2.value;
  if (p1.length < 10) return fail("Use at least 10 characters.");
  if (p1 !== p2) return fail("The two passwords don't match.");
  try {
    const r = await api("/api/invites/accept", { method: "POST", body: { token, password: p1 } });
    history.replaceState(null, "", "/invite.html");
    if (r.status === "enroll") {
      document.querySelector(".auth-card").hidden = true;
      let panel = document.getElementById("securityPanel");
      if (!panel) { panel = document.createElement("div"); panel.id = "securityPanel"; document.body.appendChild(panel); }
      startEnrollment(panel, { ticket: r.ticket, name: r.name, role: r.role });
      return;
    }
    location.href = r.role === "admin" ? "/" : "/my-schedule.html";
  } catch (ex) { fail(ex.message); }
});
