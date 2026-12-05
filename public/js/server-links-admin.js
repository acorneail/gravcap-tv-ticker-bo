// Staff & Schedules card: which app login is which Square team member. This is what puts a server's tickets on their phone.
import { api, esc, toast } from "./common.js";

export async function mountServerLinks(root) {
  const box = document.createElement("div");
  root.appendChild(box);
  async function draw() {
    let d;
    try { d = await api("/api/server-links"); } catch (e) { box.innerHTML = `<div class="card"><p class="error-text">${esc(e.message)}</p></div>`; return; }
    const opts = (u) => `<option value="">Not linked</option>${d.team_members.map((t) => `<option value="${esc(t.id)}"${t.id === u.team_member_id ? " selected" : ""}>${esc(t.name)}${t.job_title ? ` · ${esc(t.job_title)}` : ""}${t.is_example ? " (example)" : ""}</option>`).join("")}`;
    const people = d.users.filter((u) => u.role !== "admin" || u.groups.includes("server"));
    box.innerHTML = `<div class="card" style="margin-bottom:14px;"><div class="card-header"><div><h2 class="card-title">Server phone view: link logins to Square names</h2>
      <p class="card-subtitle">A server's "My open tickets" button shows orders rung in under their Square name. Link each person's app login to their Square team member. It's view only on the phone. Picked up stays on the iPad.</p></div></div>
      <div class="table-wrap"><table class="login-table"><thead><tr><th>Login</th><th>Groups</th><th>Square team member</th><th></th></tr></thead><tbody>
      ${people.map((u) => `<tr><td>${esc(u.name)}</td><td>${u.groups.length ? esc(u.groups.join(", ")) : "<span class='muted'>none</span>"}</td>
        <td><select class="input-control" data-link="${u.id}" aria-label="Square team member for ${esc(u.name)}">${opts(u)}</select></td>
        <td>${u.groups.includes("server") && u.team_member_id ? `<a class="btn btn-outline btn-sm" href="/my-tickets.html?user=${u.id}">View tickets</a>` : ""}</td></tr>`).join("") || `<tr><td colspan="4" class="muted">No employee logins yet.</td></tr>`}
      </tbody></table></div></div>`;
    box.querySelectorAll("[data-link]").forEach((sel) => sel.addEventListener("change", async () => {
      sel.disabled = true;
      try { const r = await api(`/api/server-links/${sel.dataset.link}`, { method: "POST", body: { team_member_id: sel.value || null } }); toast(r.team_member_name ? `Linked to ${r.team_member_name}.` : "Link removed."); }
      catch (e) { toast(e.message); }
      await draw();
    }));
  }
  await draw();
}
