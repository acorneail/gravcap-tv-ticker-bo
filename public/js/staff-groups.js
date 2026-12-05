// Role (group) chips for the Staff & Schedules screen. Managers assign bartender, cook, server and brewer.
import { api, esc, toast } from "./common.js";

export async function loadGroups() {
  try { return await api("/api/groups"); } catch { return { groups: {}, available: [] }; }
}

// Brew iPad PIN status for a brewer. Managers can clear a PIN (the brewer then sets a new one) but never see or set one.
function pinLine(userId, data) {
  const on = (data.groups[userId] || []).includes("brewer");
  if (!on) return "";
  return (data.pins || {})[userId]
    ? `Brew iPad PIN: set <button type="button" class="btn-link" data-pin-clear="${userId}">Clear it</button>`
    : `Brew iPad PIN: not set yet. They set it themselves under Recipe Books, Batches.`;
}

export function groupsHeader() { return `<th>Recipe groups</th>`; }

export function groupsCell(user, data) {
  if (user.role === "admin") return `<td><span class="group-all">Manager · sees every book</span></td>`;
  if (user.disabled) return `<td><span class="muted small">—</span></td>`;
  const mine = new Set(data.groups[user.id] || []);
  return `<td><div class="group-chips" role="group" aria-label="Groups for ${esc(user.name)}" data-groups-for="${user.id}">${data.available.map((g) =>
    `<button type="button" class="group-chip${mine.has(g.key) ? " is-on" : ""}" data-group="${esc(g.key)}" aria-pressed="${mine.has(g.key)}">${esc(g.label)}</button>`).join("")}</div><div class="muted small pin-line" data-pin-for="${user.id}">${pinLine(user.id, data)}</div></td>`;
}

export function bindGroups(root, data) {
  bindPins(root, data);
  root.querySelectorAll("[data-groups-for]").forEach((box) => {
    box.addEventListener("click", async (e) => {
      const chip = e.target.closest("[data-group]");
      if (!chip) return;
      const userId = box.dataset.groupsFor;
      const now = new Set([...box.querySelectorAll(".group-chip.is-on")].map((c) => c.dataset.group));
      if (now.has(chip.dataset.group)) now.delete(chip.dataset.group); else now.add(chip.dataset.group);
      box.querySelectorAll(".group-chip").forEach((c) => { c.disabled = true; });
      try {
        const r = await api(`/api/users/${userId}/groups`, { method: "PUT", body: { groups: [...now] } });
        data.groups[userId] = r.groups;
        box.querySelectorAll(".group-chip").forEach((c) => { const on = r.groups.includes(c.dataset.group); c.classList.toggle("is-on", on); c.setAttribute("aria-pressed", String(on)); });
        const pl = root.querySelector(`[data-pin-for="${userId}"]`); if (pl) pl.innerHTML = pinLine(userId, data);
        toast(r.groups.length ? `Saved: ${r.groups.join(", ")}.` : "Groups cleared.");
      } catch (ex) { toast(ex.message); }
      finally { box.querySelectorAll(".group-chip").forEach((c) => { c.disabled = false; }); }
    });
  });
}

function bindPins(root, data) {
  root.querySelectorAll("[data-pin-for]").forEach((box) => box.addEventListener("click", async (e) => {
    const b = e.target.closest("[data-pin-clear]");
    if (!b) return;
    const id = b.dataset.pinClear;
    if (!confirm("Clear this brewer's brew iPad PIN? They'll be signed out of the iPad and must set a new one themselves.")) return;
    try {
      await api(`/api/users/${id}/brew-pin`, { method: "DELETE" });
      data.pins = { ...(data.pins || {}) }; delete data.pins[id];
      const pl = root.querySelector(`[data-pin-for="${id}"]`); if (pl) pl.innerHTML = pinLine(id, data);
      toast("PIN cleared.");
    } catch (ex) { toast(ex.message); }
  }));
}
