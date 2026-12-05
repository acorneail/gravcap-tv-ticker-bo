import { api } from "./common.js";
import { startEnrollment, startSecondStep, signInWithPasskey } from "./security-setup.js";

const form = document.getElementById("loginForm");
const err = document.getElementById("loginError");
const loginPanel = document.getElementById("loginPanel");
const securityPanel = document.getElementById("securityPanel");

function showSecurity() { loginPanel.hidden = true; securityPanel.hidden = false; }

api("/api/me").then((d) => {
  if (d.user?.needs_enroll) { showSecurity(); startEnrollment(securityPanel, { session: true, name: d.user.name, role: d.user.role }); return; }
  if (d.user) location.href = d.user.role === "admin" ? "/" : "/my-schedule.html";
}).catch(() => {});

form.addEventListener("submit", async (e) => {
  e.preventDefault();
  err.hidden = true;
  const btn = form.querySelector("button[type=submit]");
  btn.disabled = true;
  try {
    const r = await api("/api/auth/login", { method: "POST", body: { email: form.email.value, password: form.password.value } });
    if (r.status === "enroll") { showSecurity(); startEnrollment(securityPanel, { ticket: r.ticket, name: r.name, role: r.role }); return; }
    if (r.status === "need_2fa") { showSecurity(); startSecondStep(securityPanel, r); return; }
    location.href = r.role === "admin" ? "/" : "/my-schedule.html";
  } catch (ex) {
    err.textContent = ex.message; err.hidden = false; form.password.value = "";
  } finally { btn.disabled = false; }
});

document.getElementById("passkeyBtn").addEventListener("click", async (e) => {
  e.currentTarget.disabled = true;
  try { await signInWithPasskey(err); } finally { e.currentTarget.disabled = false; }
});
