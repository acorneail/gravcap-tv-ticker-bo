// Public: guests join the GravCap Rewards Club from the QR code on the trivia TV's Rewards ad.
const $ = (s) => document.querySelector(s);
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
$("#bm").insertAdjacentHTML("beforeend", MONTHS.map((m, i) => `<option value="${i + 1}">${m}</option>`).join(""));
$("#bd").insertAdjacentHTML("beforeend", Array.from({ length: 31 }, (_, i) => `<option value="${i + 1}">${i + 1}</option>`).join(""));

fetch("/api/public/rewards").then((r) => r.json()).then((d) => {
  if (d.headline) $("#rwHead").textContent = d.headline;
  $("#rwBen").innerHTML = (d.benefits || []).map((b) => `<li>${esc(b)}</li>`).join("");
  if (d.sample) $("#rwSample").innerHTML = `<div class="rw-sample">Sample mode: Square isn't connected yet, so sign-ups are saved as samples only.</div>`;
}).catch(() => {});

$("#rwForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = new FormData(e.target); const body = Object.fromEntries(f.entries()); body.agree = f.get("agree") === "on";
  const btn = $("#rwGo"); btn.disabled = true; $("#rwErr").innerHTML = "";
  try {
    const res = await fetch("/api/public/rewards/join", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(d.error || "That didn't go through. Please try again or ask your server.");
    e.target.outerHTML = `<div class="rw-card rw-done"><div class="big">🎉</div><h2>${d.already ? "You're already in the club!" : `Welcome to the club, ${esc(body.first_name)}!`}</h2><p>Give your phone number when you pay and your points add up.${body.birthday_month ? " We'll remember your birthday." : ""}</p></div>`;
  } catch (err) { $("#rwErr").innerHTML = `<div class="rw-err">${esc(err.message)}</div>`; btn.disabled = false; }
});
