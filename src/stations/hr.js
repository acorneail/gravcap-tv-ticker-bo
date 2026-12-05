// HR records for the Manager Station and owner: profile, write-ups/notes, certifications, plus the existing
// handbook/document acknowledgments (hr-docs.js). Deliberately no pay rates, payroll or bank details here.
import { HttpError } from "../lib/http.js";
import { cleanStr } from "./core.js";
import { adminOverview } from "../hr-docs.js";
import { writeAudit } from "../lib/auth.js";

const NOTE_KINDS = { note: "Note", writeup: "Write-up", commendation: "Commendation" };
const date = (v, name) => { if (v == null || v === "") return null; if (!/^\d{4}-\d{2}-\d{2}$/.test(String(v))) throw new HttpError(400, `${name} must be a date.`); return v; };

async function docsByPerson(env) {
  const o = await adminOverview(env);
  const map = new Map();
  for (const d of o.docs.filter((x) => x.active)) for (const p of d.people) {
    (map.get(p.user_id) || map.set(p.user_id, []).get(p.user_id)).push({ doc_id: d.id, title: d.title, requirement: d.requirement, status: p.status, status_label: p.status_label, signed_at: p.signed_at, countersigned_at: p.countersigned_at, signature_id: p.signature_id });
  }
  return { map, onboarding: new Map(o.onboarding.map((x) => [x.user_id, x])), awaiting: o.awaiting_countersign };
}

export async function hrPeople(env) {
  const db = env.DB;
  const people = (await db.prepare(
    `SELECT u.id, u.name, u.email, u.role, p.position, p.phone, p.hire_date, (SELECT group_concat(g.group_name) FROM user_groups g WHERE g.user_id = u.id) AS groups
       FROM users u LEFT JOIN employee_profiles p ON p.user_id = u.id WHERE u.disabled = 0 ORDER BY u.name`
  ).all()).results;
  const soon = new Date(Date.now() + 30 * 86400e3).toISOString().slice(0, 10);
  const certs = (await db.prepare("SELECT user_id, name, expires_on FROM employee_certifications").all()).results;
  const { map, onboarding, awaiting } = await docsByPerson(env);
  return {
    awaiting_countersign: awaiting,
    people: people.map((p) => {
      const docs = map.get(p.id) || [];
      const mine = certs.filter((c) => c.user_id === p.id);
      return { ...p, groups: p.groups ? p.groups.split(",").sort() : [], docs_unsigned: docs.filter((d) => d.status === "sent" || d.status === "viewed").length, docs_total: docs.length,
        w4_done: onboarding.get(p.id)?.done ?? null, certs: mine.length, certs_expiring: mine.filter((c) => c.expires_on && c.expires_on <= soon).length };
    })
  };
}

export async function hrPerson(env, id) {
  const db = env.DB;
  const u = await db.prepare("SELECT id, name, email, role, disabled, created_at FROM users WHERE id = ?").bind(+id).first();
  if (!u) throw new HttpError(404, "That person isn't here.");
  const profile = await db.prepare("SELECT phone, position, hire_date, birthday, emergency_name, emergency_phone, notes, updated_by_name, updated_at FROM employee_profiles WHERE user_id = ?").bind(u.id).first();
  const notes = (await db.prepare("SELECT id, kind, title, body, created_by_name, created_at FROM employee_notes WHERE user_id = ? ORDER BY created_at DESC, id DESC").bind(u.id).all()).results;
  const certs = (await db.prepare("SELECT id, name, number, issued_on, expires_on, created_by_name FROM employee_certifications WHERE user_id = ? ORDER BY expires_on IS NULL, expires_on").bind(u.id).all()).results;
  const { map, onboarding } = await docsByPerson(env);
  return { person: u, profile: profile || {}, notes, certs, docs: map.get(u.id) || [], onboarding: onboarding.get(u.id) || null, note_kinds: NOTE_KINDS };
}

export async function saveProfile(env, actor, id, b) {
  const db = env.DB;
  const u = await db.prepare("SELECT id, name FROM users WHERE id = ?").bind(+id).first();
  if (!u) throw new HttpError(404, "That person isn't here.");
  await db.prepare(
    `INSERT INTO employee_profiles (user_id, phone, position, hire_date, birthday, emergency_name, emergency_phone, notes, updated_by_name, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
     ON CONFLICT(user_id) DO UPDATE SET phone = excluded.phone, position = excluded.position, hire_date = excluded.hire_date, birthday = excluded.birthday, emergency_name = excluded.emergency_name,
       emergency_phone = excluded.emergency_phone, notes = excluded.notes, updated_by_name = excluded.updated_by_name, updated_at = excluded.updated_at`
  ).bind(u.id, cleanStr(b.phone, 30), cleanStr(b.position, 60), date(b.hire_date, "Hire date"), date(b.birthday, "Birthday"), cleanStr(b.emergency_name, 80), cleanStr(b.emergency_phone, 30), cleanStr(b.notes, 1000), actor.name).run();
  await writeAudit(db, { actor, action: "hr_profile_updated", target: { id: u.id }, detail: `${u.name}'s employee record updated${actor.station ? " at the Manager Station" : ""}` });
  return hrPerson(env, u.id);
}

export async function addNote(env, actor, id, b) {
  const db = env.DB;
  const u = await db.prepare("SELECT id, name FROM users WHERE id = ?").bind(+id).first();
  if (!u) throw new HttpError(404, "That person isn't here.");
  if (!NOTE_KINDS[b.kind]) throw new HttpError(400, "Choose note, write-up or commendation.");
  const title = cleanStr(b.title, 120);
  if (!title) throw new HttpError(400, "Give it a short title.");
  const body = String(b.body || "").trim().slice(0, 4000);
  await db.prepare("INSERT INTO employee_notes (user_id, kind, title, body, created_by_id, created_by_name) VALUES (?, ?, ?, ?, ?, ?)").bind(u.id, b.kind, title, body, actor.id > 0 ? actor.id : null, actor.name).run();
  await writeAudit(db, { actor, action: "hr_note_added", target: { id: u.id }, detail: `${NOTE_KINDS[b.kind]} added for ${u.name}` });
  return hrPerson(env, u.id);
}

export async function addCert(env, actor, id, b) {
  const db = env.DB;
  const u = await db.prepare("SELECT id FROM users WHERE id = ?").bind(+id).first();
  if (!u) throw new HttpError(404, "That person isn't here.");
  const name = cleanStr(b.name, 80);
  if (!name) throw new HttpError(400, "Which certification? For example ServSafe Food Handler.");
  await db.prepare("INSERT INTO employee_certifications (user_id, name, number, issued_on, expires_on, created_by_name) VALUES (?, ?, ?, ?, ?, ?)").bind(u.id, name, cleanStr(b.number, 40), date(b.issued_on, "Issued"), date(b.expires_on, "Expires"), actor.name).run();
  return hrPerson(env, u.id);
}

export async function removeCert(env, actor, certId) {
  const c = await env.DB.prepare("SELECT user_id FROM employee_certifications WHERE id = ?").bind(+certId).first();
  if (!c) throw new HttpError(404, "That certification isn't here.");
  await env.DB.prepare("DELETE FROM employee_certifications WHERE id = ?").bind(+certId).run();
  return hrPerson(env, c.user_id);
}
