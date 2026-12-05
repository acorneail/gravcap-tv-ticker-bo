// HR documents: handbook, acknowledgment e-signature, owner uploads, per-person status, the required-document gate,
// unsigned clock-in alerts, the pay-portal link and the "W-4 / MI-W4 done in Xero" checklist item.
// PRIVACY: no W-4, MI-W4, SSN or bank data is collected or stored anywhere in this file. Tax forms live in Xero.
import { HttpError, json, readJson } from "./lib/http.js";
import { writeAudit, clientIp } from "./lib/auth.js";
import { groupsOf, GROUPS, GROUP_LABELS } from "./recipes.js";
import { pushToAdmins, pushConfig } from "./push.js";
import {
  handbookContent, ackContent, ackHash, handbookHash, sha256Hex, HANDBOOK_VERSION, ACK_VERSION, FACT_CHECK, FACT_CHECK_DATE
} from "./hr-content.js";
import { renderHandbookPdf, renderAckPdf, pdfSafe } from "./hr-pdf.js";

export const MAX_PDF_BYTES = 1_200_000;
export const IRS_W4_URL = "https://www.irs.gov/pub/irs-pdf/fw4.pdf";
export const MI_W4_URL = "https://www.michigan.gov/taxes/-/media/Project/Websites/taxes/Forms/All-Years/MIW4.pdf";
export const PAY_PORTAL_DEFAULT = "https://me.xero.com";
export const PAY_LABEL = "Pay & tax forms (Xero)";
export const W4_TASK = "w4_mi_w4";
export const STATUS_LABELS = { sent: "Sent", viewed: "Viewed", signed: "Signed", countersigned: "Countersigned" };
const CLOCKIN_FRESH_MS = 6 * 3600000;       // ignore timecards that started long ago (back-dated edits)
const ALERT_SHOW_MS = 3 * 86400000;

const now = () => new Date().toISOString();
const isoSql = (s) => (s ? String(s).replace(" ", "T").replace(/Z?$/, "Z") : s); // datetime('now') values -> ISO

async function getSetting(db, key, dflt = null) {
  const r = await db.prepare("SELECT value FROM settings WHERE key = ?").bind(key).first();
  return r ? r.value : dflt;
}
async function putSetting(db, key, value) {
  await db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(key, String(value)).run();
}

// ---------------- who a document is for ----------------
// SQL predicate: does user alias `u` fall under document id expression `docExpr`?
const MATCH = (docExpr) => `EXISTS (SELECT 1 FROM hr_document_targets t WHERE t.document_id = ${docExpr} AND (
    t.target_type = 'all'
    OR (t.target_type = 'role' AND t.target_value = u.role)
    OR (t.target_type = 'group' AND t.target_value IN (SELECT g.group_name FROM user_groups g WHERE g.user_id = u.id))))`;

export function cleanTargets(raw) {
  const list = Array.isArray(raw) ? raw : [];
  const out = [], seen = new Set();
  for (const t of list) {
    const type = String(t && t.type || "");
    const value = String(t && t.value || "");
    let key = null;
    if (type === "all") key = ["all", ""];
    else if (type === "role" && (value === "employee" || value === "admin")) key = ["role", value];
    else if (type === "group" && GROUPS.includes(value)) key = ["group", value];
    else throw new HttpError(400, "Choose everyone, a role (employees or managers) or a staff group.");
    const k = key.join(":");
    if (!seen.has(k)) { seen.add(k); out.push({ type: key[0], value: key[1] }); }
  }
  return out;
}
export function targetLabel(t) {
  if (t.type === "all") return "Everyone";
  if (t.type === "role") return t.value === "admin" ? "Owners & managers" : "All employees";
  return GROUP_LABELS[t.value] + "s";
}

async function setTargets(db, docId, targets) {
  const stmts = [db.prepare("DELETE FROM hr_document_targets WHERE document_id = ?").bind(docId)];
  for (const t of targets) stmts.push(db.prepare("INSERT INTO hr_document_targets (document_id, target_type, target_value) VALUES (?, ?, ?)").bind(docId, t.type, t.value));
  await db.batch(stmts);
}

/** Make sure everyone a document is for has an assignment row ("sent"); drop untouched ones for people no longer included. */
export async function syncAssignments(db, { docId = null, userId = null } = {}) {
  const docs = docId ? [docId] : (await db.prepare("SELECT id FROM hr_documents WHERE active = 1").all()).results.map((r) => r.id);
  for (const id of docs) {
    await db.prepare(
      `INSERT OR IGNORE INTO hr_assignments (document_id, user_id, sent_at)
       SELECT ?1, u.id, ?2 FROM users u WHERE u.disabled = 0 AND (?3 IS NULL OR u.id = ?3) AND ${MATCH("?1")}`
    ).bind(id, now(), userId).run();
    await db.prepare(
      `DELETE FROM hr_assignments WHERE document_id = ?1 AND viewed_at IS NULL AND (?2 IS NULL OR user_id = ?2)
          AND NOT EXISTS (SELECT 1 FROM hr_signatures s WHERE s.document_id = ?1 AND s.user_id = hr_assignments.user_id)
          AND user_id NOT IN (SELECT u.id FROM users u WHERE u.disabled = 0 AND ${MATCH("?1")})`
    ).bind(id, userId).run();
  }
}

async function userMatchesDoc(db, docId, userId) {
  return !!(await db.prepare(`SELECT 1 x FROM users u WHERE u.id = ?1 AND u.disabled = 0 AND ${MATCH("?2")}`).bind(userId, docId).first());
}

// ---------------- the gate ----------------
/** Required-signature documents this person still has to sign. One query, cheap enough to run on every employee request. */
export async function pendingRequired(db, user) {
  if (!user || user.id == null || user.id < 0) return [];
  return (await db.prepare(
    `SELECT d.id, d.slug, d.title, d.version FROM hr_documents d JOIN users u ON u.id = ?1
      WHERE d.active = 1 AND d.requirement = 'sign' AND ${MATCH("d.id")}
        AND NOT EXISTS (SELECT 1 FROM hr_signatures s WHERE s.document_id = d.id AND s.user_id = u.id AND s.doc_version = d.version)
      ORDER BY d.id`
  ).bind(user.id).all()).results;
}

/** Routes an employee with unsigned required documents may still call. Everything else answers 403 "docs_required". */
export const GATE_ALLOWED = /^\/api\/(me|auth\/.+|hr\/.+)$/;
export async function enforceDocsGate(db, user, path) {
  if (!user || user.role !== "employee" || user.device) return;
  if (GATE_ALLOWED.test(path)) return;
  const pend = await pendingRequired(db, user);
  if (pend.length) throw new HttpError(403, "Sign your required documents before you start your shift.", "docs_required");
}

// ---------------- people helpers ----------------
const EXAMPLE_SQL = "(u.email LIKE '%@example.test' OR COALESCE(tm.is_example, 0) = 1)";

async function positionFor(db, u) {
  const groups = await groupsOf(db, u.id);
  if (groups.length) return groups.map((g) => GROUP_LABELS[g]).join(" / ");
  const tm = u.square_team_member_id ? await db.prepare("SELECT job_title FROM team_members WHERE id = ?").bind(u.square_team_member_id).first() : null;
  return (tm && tm.job_title) || (u.role === "admin" ? "Owner / Manager" : "Staff");
}

function statusOf(a, sig) {
  if (sig && sig.countersigned_at) return "countersigned";
  if (sig) return "signed";
  if (a && a.viewed_at) return "viewed";
  return "sent";
}

// ---------------- staff-facing ----------------
async function payInfo(db, user) {
  const url = ((await getSetting(db, "pay_portal_url", PAY_PORTAL_DEFAULT)) || "").trim();
  const enabled = (await getSetting(db, "pay_portal_enabled", "0")) === "1" && !!url;
  const show = user.role === "admin" ? !!url : enabled;
  return { show, staff_enabled: enabled, url: show ? url : null, label: PAY_LABEL, irs_w4_url: IRS_W4_URL, mi_w4_url: MI_W4_URL };
}

async function onboardingFor(db, userId, docs) {
  const t = await db.prepare("SELECT done_at, done_by_name, done_by_id FROM onboarding_tasks WHERE user_id = ? AND task_key = ?").bind(userId, W4_TASK).first();
  const items = [];
  const hb = docs.find((d) => d.kind === "handbook");
  if (hb) items.push({ key: "handbook_read", title: "Read the Employee Handbook", done: hb.status !== "sent", auto: true });
  const ak = docs.find((d) => d.kind === "acknowledgment");
  if (ak) items.push({ key: "ack_signed", title: "Sign the Handbook Acknowledgment", done: ak.status === "signed" || ak.status === "countersigned", auto: true });
  items.push({
    key: W4_TASK, title: "Complete your W-4 and MI-W4", auto: false, done: !!t,
    detail: "Fill these in inside Xero's secure employee portal, not in this app. We never see or store your Social Security number, tax choices or bank details.",
    done_at: t ? isoSql(t.done_at) : null, done_by_name: t ? t.done_by_name : null, done_by_self: t ? t.done_by_id === userId : null
  });
  return items;
}

export async function myDocuments(env, user) {
  const db = env.DB;
  await syncAssignments(db, { userId: user.id });
  const rows = (await db.prepare(
    `SELECT d.id, d.slug, d.title, d.description, d.kind, d.requirement, d.version, d.effective_date, a.sent_at, a.viewed_at,
            s.id AS sig_id, s.signed_at, s.countersigned_at, s.counter_by_name
       FROM hr_assignments a JOIN hr_documents d ON d.id = a.document_id AND d.active = 1 JOIN users u ON u.id = a.user_id
       LEFT JOIN hr_signatures s ON s.document_id = d.id AND s.user_id = a.user_id AND s.doc_version = d.version
      WHERE a.user_id = ? AND (s.id IS NOT NULL OR ${MATCH("d.id")}) ORDER BY d.kind = 'upload', d.id`
  ).bind(user.id).all()).results;
  const docs = rows.map((r) => ({
    id: r.id, slug: r.slug, title: r.title, description: r.description, kind: r.kind, requirement: r.requirement, version: r.version, effective_date: r.effective_date,
    status: statusOf(r, r.sig_id ? r : null), status_label: STATUS_LABELS[statusOf(r, r.sig_id ? r : null)],
    sent_at: isoSql(r.sent_at), viewed_at: isoSql(r.viewed_at), signed_at: r.signed_at, countersigned_at: r.countersigned_at, countersigned_by: r.counter_by_name,
    needs_signature: r.requirement === "sign" && !r.sig_id
  }));
  const pending = docs.filter((d) => d.needs_signature);
  const out = {
    user: { id: user.id, name: user.name, role: user.role },
    docs, pending_sign: pending.map((d) => ({ id: d.id, title: d.title })), blocked: user.role === "employee" && pending.length > 0,
    pay: await payInfo(db, user), onboarding: await onboardingFor(db, user.id, docs)
  };
  if (user.role === "admin") {
    out.to_countersign = (await db.prepare(
      `SELECT COUNT(*) n FROM hr_signatures s JOIN hr_documents d ON d.id = s.document_id WHERE s.countersigned_at IS NULL AND s.user_id != ? AND d.active = 1`
    ).bind(user.id).first()).n;
  }
  return out;
}

async function loadDoc(db, id) {
  const d = await db.prepare("SELECT * FROM hr_documents WHERE id = ?").bind(Number(id)).first();
  if (!d) throw new HttpError(404, "That document isn't here.");
  return d;
}

async function requireAccess(db, user, doc) {
  if (user.role === "admin") return;
  if (!doc.active || !(await userMatchesDoc(db, doc.id, user.id))) throw new HttpError(403, "That document isn't assigned to you.");
}

async function markViewed(db, docId, userId) {
  await db.prepare("UPDATE hr_assignments SET viewed_at = COALESCE(viewed_at, ?) WHERE document_id = ? AND user_id = ?").bind(now(), docId, userId).run();
}

function sigSummary(s) {
  if (!s) return null;
  return { id: s.id, signed_at: s.signed_at, typed_name: s.typed_name, position: s.position, countersigned_at: s.countersigned_at, countersigned_by: s.counter_by_name };
}

export async function openDocument(env, user, id) {
  const db = env.DB;
  const doc = await loadDoc(db, id);
  await requireAccess(db, user, doc);
  await syncAssignments(db, { docId: doc.id, userId: user.id });
  await markViewed(db, doc.id, user.id);
  const sig = await db.prepare("SELECT * FROM hr_signatures WHERE document_id = ? AND user_id = ? AND doc_version = ?").bind(doc.id, user.id, doc.version).first();
  const out = { doc: { id: doc.id, title: doc.title, kind: doc.kind, requirement: doc.requirement, version: doc.version, effective_date: doc.effective_date, description: doc.description }, signature: sigSummary(sig) };
  if (doc.kind === "handbook") out.content = handbookContent({ forOwner: user.role === "admin" });
  else if (doc.kind === "acknowledgment") {
    out.content = ackContent();
    const me = await db.prepare("SELECT id, name, role, square_team_member_id FROM users WHERE id = ?").bind(user.id).first();
    out.prefill = { name: me.name, position: await positionFor(db, me) };
    if (doc.prereq_slug) {
      const pre = await db.prepare("SELECT d.id, d.title, a.viewed_at FROM hr_documents d LEFT JOIN hr_assignments a ON a.document_id = d.id AND a.user_id = ? WHERE d.slug = ?").bind(user.id, doc.prereq_slug).first();
      out.prereq = pre ? { id: pre.id, title: pre.title, opened: !!pre.viewed_at || !(await userMatchesDoc(db, pre.id, user.id)) } : null;
    }
    out.can_sign = !sig && (!out.prereq || out.prereq.opened);
  } else {
    const f = await db.prepare("SELECT filename, size, sha256 FROM hr_document_files WHERE document_id = ? AND version = ?").bind(doc.id, doc.version).first();
    out.file = f ? { filename: f.filename, size: f.size, sha256: f.sha256 } : null;
  }
  return out;
}

// ---- signing
function cleanStrokes(raw) {
  if (!Array.isArray(raw) || !raw.length) throw new HttpError(400, "Draw your signature in the box.");
  if (raw.length > 40) throw new HttpError(400, "That signature has too many strokes. Clear it and try again.");
  let points = 0, minX = 1e9, maxX = -1e9, minY = 1e9, maxY = -1e9;
  const out = raw.map((st) => {
    if (!Array.isArray(st) || !st.length || st.length > 600) throw new HttpError(400, "Draw your signature in the box.");
    return st.map((p) => {
      const x = Number(p && p[0]), y = Number(p && p[1]);
      if (!Number.isFinite(x) || !Number.isFinite(y) || x < -5 || x > 605 || y < -5 || y > 205) throw new HttpError(400, "That signature didn't come through. Clear it and try again.");
      points++; minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y);
      return [Math.round(x * 10) / 10, Math.round(y * 10) / 10];
    });
  });
  if (points > 3000) throw new HttpError(400, "That signature is too detailed. Clear it and try again.");
  if (points < 6 || (maxX - minX) + (maxY - minY) < 40) throw new HttpError(400, "That signature is too small. Sign across the whole box.");
  return out;
}

export async function signAcknowledgment(env, user, id, body, { ip, userAgent } = {}) {
  const db = env.DB;
  const doc = await loadDoc(db, id);
  if (doc.kind !== "acknowledgment") throw new HttpError(400, "That document isn't signed in the app.");
  await requireAccess(db, user, doc);
  await syncAssignments(db, { docId: doc.id, userId: user.id });
  const ack = ackContent();
  const existing = await db.prepare("SELECT id FROM hr_signatures WHERE document_id = ? AND user_id = ? AND doc_version = ?").bind(doc.id, user.id, doc.version).first();
  if (existing) throw new HttpError(409, "You already signed this one.");
  if (doc.prereq_slug) {
    const pre = await db.prepare("SELECT d.id, d.title FROM hr_documents d WHERE d.slug = ?").bind(doc.prereq_slug).first();
    if (pre && (await userMatchesDoc(db, pre.id, user.id))) {
      const a = await db.prepare("SELECT viewed_at FROM hr_assignments WHERE document_id = ? AND user_id = ?").bind(pre.id, user.id).first();
      if (!a || !a.viewed_at) throw new HttpError(409, `Open and read the ${pre.title} first.`);
    }
  }
  const checks = Array.isArray(body.checks) ? body.checks : [];
  if (checks.length !== ack.bullets.length || !checks.every((c) => c === true)) throw new HttpError(400, "Tick every box to show you agree with each statement.");
  const typed = String(body.typed_name || "").replace(/\s+/g, " ").trim();
  if (typed.length < 2 || typed.length > 80) throw new HttpError(400, "Type your full name.");
  const position = String(body.position || "").replace(/\s+/g, " ").trim();
  if (!position || position.length > 60) throw new HttpError(400, "Enter your position.");
  if (body.position_confirmed !== true) throw new HttpError(400, "Confirm your position.");
  if (body.esign !== true) throw new HttpError(400, "Agree to sign electronically.");
  const strokes = cleanStrokes(body.strokes);

  const signedAt = now();
  const docHash = await ackHash(), hbHash = await handbookHash();
  const record = { doc_version: doc.version, handbook_version: HANDBOOK_VERSION, user_id: user.id, typed_name: typed, position, checks: ack.bullets, strokes, esign: true, doc_hash: docHash, handbook_hash: hbHash, signed_at: signedAt, ip: ip || null, user_agent: userAgent || null };
  const recordHash = await sha256Hex(JSON.stringify(record));
  const ex = await db.prepare("SELECT u.id FROM users u LEFT JOIN team_members tm ON tm.id = u.square_team_member_id WHERE u.id = ? AND " + EXAMPLE_SQL).bind(user.id).first();
  const r = await db.prepare(
    `INSERT INTO hr_signatures (document_id, user_id, doc_version, handbook_version, typed_name, position, checks, strokes, esign_consent, doc_hash, handbook_hash, record_hash, signed_at, ip, user_agent, is_example)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(doc.id, user.id, doc.version, HANDBOOK_VERSION, typed, position, JSON.stringify(ack.bullets), JSON.stringify(strokes), docHash, hbHash, recordHash, signedAt, ip || null, (userAgent || "").slice(0, 300) || null, ex ? 1 : 0).run();
  await writeAudit(db, { actor: user, action: "hr_signed", target: user, detail: `${doc.title} v${doc.version} signed`, ip });
  return { ok: true, signature_id: r.meta.last_row_id, signed_at: signedAt, remaining: (await pendingRequired(db, user)).length };
}

export async function countersign(env, admin, sigId, body, { ip, userAgent } = {}) {
  const db = env.DB;
  const s = await db.prepare("SELECT s.*, u.name AS employee_name FROM hr_signatures s JOIN users u ON u.id = s.user_id WHERE s.id = ?").bind(Number(sigId)).first();
  if (!s) throw new HttpError(404, "That signature isn't here.");
  if (s.countersigned_at) throw new HttpError(409, "Already countersigned.");
  if (s.user_id === admin.id) throw new HttpError(403, "Another owner or manager has to countersign your signature.");
  const typed = String(body.typed_name || "").replace(/\s+/g, " ").trim();
  if (typed.length < 2 || typed.length > 80) throw new HttpError(400, "Type your full name to countersign.");
  if (body.esign !== true) throw new HttpError(400, "Agree to sign electronically.");
  await db.prepare("UPDATE hr_signatures SET counter_by_id = ?, counter_by_name = ?, counter_typed_name = ?, countersigned_at = ?, counter_ip = ?, counter_user_agent = ? WHERE id = ?")
    .bind(admin.id, admin.name, typed, now(), ip || null, (userAgent || "").slice(0, 300) || null, s.id).run();
  await writeAudit(db, { actor: admin, action: "hr_countersigned", target: { id: s.user_id }, detail: `Countersigned ${s.employee_name}'s acknowledgment`, ip });
  return { ok: true };
}

// ---- PDFs
function b64ToBytes(b64) { return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)); }
function bytesToB64(bytes) { let s = ""; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000)); return btoa(s); }

export async function signedRecord(db, docId, userId) {
  const s = await db.prepare("SELECT s.*, u.name AS employee_name FROM hr_signatures s JOIN users u ON u.id = s.user_id WHERE s.document_id = ? AND s.user_id = ? ORDER BY s.doc_version DESC LIMIT 1").bind(docId, userId).first();
  if (!s) return null;
  return {
    id: s.id, employee_name: s.typed_name, position: s.position, checks: JSON.parse(s.checks), strokes: JSON.parse(s.strokes), signed_at: s.signed_at, ip: s.ip, user_agent: s.user_agent,
    doc_hash: s.doc_hash, handbook_hash: s.handbook_hash, record_hash: s.record_hash, doc_version: s.doc_version, handbook_version: s.handbook_version, is_example: !!s.is_example,
    counter: s.countersigned_at ? { name: s.counter_by_name, typed_name: s.counter_typed_name, at: s.countersigned_at, ip: s.counter_ip } : null
  };
}

export async function documentPdf(env, user, id, { forUser = null, staffCopy = false } = {}) {
  const db = env.DB;
  const doc = await loadDoc(db, id);
  await requireAccess(db, user, doc);
  let targetId = user.id;
  if (forUser !== null && forUser !== "" && Number(forUser) !== user.id) {
    if (user.role !== "admin") throw new HttpError(403, "You can only download your own copy.");
    targetId = Number(forUser);
  }
  if (targetId === user.id) { await syncAssignments(env.DB, { docId: doc.id, userId: user.id }); await markViewed(db, doc.id, user.id); }
  const safeName = (s) => String(s).replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80) || "document";
  if (doc.kind === "handbook") {
    const bytes = await renderHandbookPdf(handbookContent({ forOwner: user.role === "admin" && !staffCopy }));
    return { bytes, filename: `Gravcap-Employee-Handbook-v${doc.version}.pdf` };
  }
  if (doc.kind === "acknowledgment") {
    const rec = await signedRecord(db, doc.id, targetId);
    const bytes = await renderAckPdf(ackContent(), rec);
    const who = rec ? "-" + safeName(rec.employee_name) : "";
    return { bytes, filename: `Gravcap-Handbook-Acknowledgment-v${doc.version}${rec ? "-signed" : "-blank"}${who}.pdf` };
  }
  const f = await db.prepare("SELECT filename, data_b64 FROM hr_document_files WHERE document_id = ? AND version = ?").bind(doc.id, doc.version).first();
  if (!f) throw new HttpError(404, "That file is missing.");
  return { bytes: b64ToBytes(f.data_b64), filename: safeName(f.filename) };
}

function pdfResponse({ bytes, filename }) {
  return new Response(bytes, { status: 200, headers: { "content-type": "application/pdf", "content-disposition": `inline; filename="${filename}"`, "cache-control": "private, no-store" } });
}

// ---------------- pay portal + onboarding ----------------
export async function setW4Done(env, actor, userId, done, { ip } = {}) {
  const db = env.DB;
  const u = await db.prepare("SELECT id, name, email FROM users WHERE id = ? AND disabled = 0").bind(Number(userId)).first();
  if (!u) throw new HttpError(404, "That person isn't here.");
  if (actor.id !== u.id && actor.role !== "admin") throw new HttpError(403, "Only you or a manager can tick this.");
  if (done) {
    await db.prepare("INSERT INTO onboarding_tasks (user_id, task_key, done_at, done_by_id, done_by_name) VALUES (?, ?, ?, ?, ?) ON CONFLICT(user_id, task_key) DO UPDATE SET done_at = excluded.done_at, done_by_id = excluded.done_by_id, done_by_name = excluded.done_by_name")
      .bind(u.id, W4_TASK, now(), actor.id, actor.name).run();
  } else await db.prepare("DELETE FROM onboarding_tasks WHERE user_id = ? AND task_key = ?").bind(u.id, W4_TASK).run();
  await writeAudit(db, { actor, action: done ? "w4_marked_done" : "w4_marked_not_done", target: u, detail: actor.id === u.id ? "Marked their W-4 / MI-W4 as done in Xero" : `${actor.name} marked ${u.name}'s W-4 / MI-W4 as done in Xero`, ip });
  return { ok: true, done: !!done };
}

function cleanUrl(v) {
  const s = String(v || "").trim();
  if (!s) return "";
  let u;
  try { u = new URL(s); } catch { throw new HttpError(400, "Enter a full web address that starts with https://"); }
  if (u.protocol !== "https:") throw new HttpError(400, "The pay portal address has to start with https://");
  if (s.length > 300) throw new HttpError(400, "That address is too long.");
  return u.toString();
}

export async function hrSettings(env) {
  const db = env.DB;
  return {
    clockin_alert: (await getSetting(db, "hr_clockin_alert", "1")) !== "0",
    pay_portal_url: (await getSetting(db, "pay_portal_url", PAY_PORTAL_DEFAULT)) || "",
    pay_portal_enabled: (await getSetting(db, "pay_portal_enabled", "0")) === "1",
    push_enabled: pushConfig(env).enabled, default_pay_url: PAY_PORTAL_DEFAULT, irs_w4_url: IRS_W4_URL, mi_w4_url: MI_W4_URL
  };
}
export async function saveHrSettings(env, admin, body) {
  const db = env.DB;
  if (body.clockin_alert !== undefined) await putSetting(db, "hr_clockin_alert", body.clockin_alert ? "1" : "0");
  if (body.pay_portal_url !== undefined) await putSetting(db, "pay_portal_url", cleanUrl(body.pay_portal_url));
  if (body.pay_portal_enabled !== undefined) {
    const url = body.pay_portal_url !== undefined ? cleanUrl(body.pay_portal_url) : await getSetting(db, "pay_portal_url", "");
    if (body.pay_portal_enabled && !url) throw new HttpError(400, "Enter the pay portal address before showing the button to staff.");
    await putSetting(db, "pay_portal_enabled", body.pay_portal_enabled ? "1" : "0");
  }
  await writeAudit(db, { actor: admin, action: "hr_settings", detail: "Staff documents & pay settings changed" });
  return hrSettings(env);
}

// ---------------- owner side ----------------
export async function adminOverview(env) {
  const db = env.DB;
  await syncAssignments(db);
  const docs = (await db.prepare("SELECT * FROM hr_documents ORDER BY active DESC, kind = 'upload', id").all()).results;
  const targets = (await db.prepare("SELECT document_id, target_type AS type, target_value AS value FROM hr_document_targets").all()).results;
  const people = (await db.prepare(
    `SELECT u.id, u.name, u.email, u.role, ${EXAMPLE_SQL} AS is_example, (SELECT group_concat(g.group_name) FROM user_groups g WHERE g.user_id = u.id) AS groups
       FROM users u LEFT JOIN team_members tm ON tm.id = u.square_team_member_id WHERE u.disabled = 0 ORDER BY u.name`
  ).all()).results.map((p) => ({ ...p, is_example: !!p.is_example, groups: p.groups ? p.groups.split(",").sort() : [] }));
  const assigns = (await db.prepare("SELECT document_id, user_id, sent_at, viewed_at FROM hr_assignments").all()).results;
  const sigs = (await db.prepare("SELECT id, document_id, user_id, doc_version, signed_at, countersigned_at, counter_by_name FROM hr_signatures").all()).results;
  const files = (await db.prepare("SELECT document_id, filename, size, sha256 FROM hr_document_files").all()).results;
  const w4 = new Map((await db.prepare("SELECT user_id, done_at, done_by_name, done_by_id FROM onboarding_tasks WHERE task_key = ?").bind(W4_TASK).all()).results.map((r) => [r.user_id, r]));
  const pmap = new Map(people.map((p) => [p.id, p]));
  const outDocs = docs.map((d) => {
    const t = targets.filter((x) => x.document_id === d.id).map((x) => ({ type: x.type, value: x.value }));
    const rows = assigns.filter((a) => a.document_id === d.id && pmap.has(a.user_id)).map((a) => {
      const sig = sigs.find((s) => s.document_id === d.id && s.user_id === a.user_id && s.doc_version === d.version) || null;
      const p = pmap.get(a.user_id);
      const st = statusOf(a, sig);
      return { user_id: a.user_id, name: p.name, role: p.role, groups: p.groups, is_example: p.is_example, status: st, status_label: STATUS_LABELS[st], sent_at: isoSql(a.sent_at), viewed_at: isoSql(a.viewed_at), signed_at: sig && sig.signed_at, countersigned_at: sig && sig.countersigned_at, countersigned_by: sig && sig.counter_by_name, signature_id: sig && sig.id };
    }).sort((a, b) => a.name.localeCompare(b.name));
    const counts = { sent: 0, viewed: 0, signed: 0, countersigned: 0 };
    for (const r of rows) counts[r.status]++;
    const f = files.find((x) => x.document_id === d.id);
    return {
      id: d.id, slug: d.slug, title: d.title, description: d.description, kind: d.kind, requirement: d.requirement, version: d.version, effective_date: d.effective_date, active: !!d.active,
      builtin: d.kind !== "upload", targets: t, target_labels: t.map(targetLabel), file: f ? { filename: f.filename, size: f.size } : null, counts, total: rows.length, people: rows
    };
  });
  const onboarding = people.filter((p) => p.role === "employee").map((p) => { const r = w4.get(p.id); return { user_id: p.id, name: p.name, is_example: p.is_example, groups: p.groups, done: !!r, done_at: r ? isoSql(r.done_at) : null, done_by_name: r ? r.done_by_name : null, done_by_self: r ? r.done_by_id === p.id : null }; });
  return {
    docs: outDocs, onboarding, groups: GROUPS.map((g) => ({ key: g, label: GROUP_LABELS[g] })),
    awaiting_countersign: sigs.filter((s) => !s.countersigned_at).length, max_pdf_bytes: MAX_PDF_BYTES,
    settings: await hrSettings(env), review_notes: { checked_on: FACT_CHECK_DATE, items: FACT_CHECK }
  };
}

export async function uploadDocument(env, admin, body, { ip } = {}) {
  const db = env.DB;
  const title = String(body.title || "").replace(/\s+/g, " ").trim();
  if (!title || title.length > 120) throw new HttpError(400, "Give the document a title (up to 120 characters).");
  const description = String(body.description || "").trim().slice(0, 400);
  const requirement = body.requirement === "sign" ? "sign" : "read";
  const filename = String(body.filename || "document.pdf").replace(/[^\w.\- ()]+/g, "_").slice(0, 100);
  if (typeof body.file_b64 !== "string" || !body.file_b64) throw new HttpError(400, "Choose a PDF to upload.");
  let bytes;
  try { bytes = b64ToBytes(body.file_b64); } catch { throw new HttpError(400, "That file didn't upload correctly. Try again."); }
  if (bytes.length > MAX_PDF_BYTES) throw new HttpError(413, `That PDF is ${(bytes.length / 1e6).toFixed(1)} MB. The limit is ${(MAX_PDF_BYTES / 1e6).toFixed(1)} MB. Try "Save as reduced size PDF".`);
  if (new TextDecoder().decode(bytes.subarray(0, 5)) !== "%PDF-") throw new HttpError(400, "Only PDF files can be uploaded.");
  const targets = cleanTargets(body.targets);
  const hash = await sha256Hex(bytes);
  let slug = "upload-" + hash.slice(0, 10);
  const dupe = await db.prepare("SELECT id FROM hr_documents WHERE slug = ?").bind(slug).first();
  if (dupe) slug += "-" + Date.now().toString(36);
  const r = await db.prepare("INSERT INTO hr_documents (slug, title, description, kind, requirement, version, effective_date, created_by, created_by_name) VALUES (?, ?, ?, 'upload', ?, 1, ?, ?, ?)")
    .bind(slug, title, description, requirement, now().slice(0, 10), admin.id, admin.name).run();
  const id = r.meta.last_row_id;
  await db.prepare("INSERT INTO hr_document_files (document_id, version, filename, size, sha256, data_b64, uploaded_by_name) VALUES (?, 1, ?, ?, ?, ?, ?)").bind(id, filename, bytes.length, hash, body.file_b64, admin.name).run();
  await setTargets(db, id, targets);
  await syncAssignments(db, { docId: id });
  await writeAudit(db, { actor: admin, action: "hr_doc_uploaded", detail: `${title} (${requirement === "sign" ? "signature required" : "read-only"})`, ip });
  return { ok: true, id };
}

export async function updateDocument(env, admin, id, body, { ip } = {}) {
  const db = env.DB;
  const d = await loadDoc(db, id);
  const sets = [], vals = [];
  if (body.active !== undefined) { sets.push("active = ?"); vals.push(body.active ? 1 : 0); }
  if (d.kind === "upload") {
    if (body.title !== undefined) { const t = String(body.title).replace(/\s+/g, " ").trim(); if (!t || t.length > 120) throw new HttpError(400, "Give the document a title."); sets.push("title = ?"); vals.push(t); }
    if (body.description !== undefined) { sets.push("description = ?"); vals.push(String(body.description).trim().slice(0, 400)); }
    if (body.requirement !== undefined) { sets.push("requirement = ?"); vals.push(body.requirement === "sign" ? "sign" : "read"); }
  }
  if (sets.length) await db.prepare(`UPDATE hr_documents SET ${sets.join(", ")} WHERE id = ?`).bind(...vals, d.id).run();
  if (body.targets !== undefined) await setTargets(db, d.id, cleanTargets(body.targets));
  await syncAssignments(db, { docId: d.id });
  await writeAudit(db, { actor: admin, action: "hr_doc_updated", detail: `${d.title}: ${body.active === false ? "archived" : body.targets !== undefined ? "assignment changed" : "edited"}`, ip });
  return { ok: true };
}

// ---------------- unsigned clock-in alerts ----------------
/**
 * A person started a shift in Square (timecard). If they still owe signatures, tell the owners and managers, once per shift.
 *   tc: { id, team_member_id, start_at }
 */
export async function recordClockIn(env, tc, { isExample = false, nowMs = Date.now() } = {}) {
  const db = env.DB;
  if ((await getSetting(db, "hr_clockin_alert", "1")) === "0") return { alerted: false, reason: "off" };
  if (!tc || !tc.id || !tc.team_member_id) return { alerted: false, reason: "no_member" };
  if (tc.start_at && nowMs - Date.parse(tc.start_at) > CLOCKIN_FRESH_MS) return { alerted: false, reason: "old" };
  const u = await db.prepare("SELECT id, name, role, square_team_member_id FROM users WHERE square_team_member_id = ? AND disabled = 0").bind(String(tc.team_member_id)).first();
  if (!u) return { alerted: false, reason: "no_login" };
  if (u.role === "admin") return { alerted: false, reason: "manager" };
  const missing = await pendingRequired(db, u);
  if (!missing.length) return { alerted: false, reason: "all_signed" };
  const ins = await db.prepare("INSERT OR IGNORE INTO hr_clockin_alerts (timecard_id, team_member_id, user_id, user_name, start_at, missing, is_example) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .bind(String(tc.id), String(tc.team_member_id), u.id, u.name, tc.start_at || null, JSON.stringify(missing.map((m) => m.title)), isExample ? 1 : 0).run();
  if (!ins.meta.changes) return { alerted: false, reason: "already" };
  let res = { total: 0, ok: 0 };
  try {
    const list = missing.map((m) => m.title).join(", ");
    res = await pushToAdmins(env, {
      title: "Clocked in with unsigned documents",
      body: pdfSafe(`${u.name}${isExample ? " (example)" : ""} started a shift without signing: ${list}`).slice(0, 190),
      url: "/#hr", tag: "hr-" + String(tc.id).replace(/[^A-Za-z0-9]/g, "").slice(0, 24)
    }, { kind: "hr_unsigned_clockin", ttl: 6 * 3600, urgency: "high" });
  } catch (e) { console.error("unsigned clock-in push failed", e && e.message); }
  await db.prepare("UPDATE hr_clockin_alerts SET push_sent = ?, push_total = ? WHERE timecard_id = ?").bind(res.ok, res.total, String(tc.id)).run();
  return { alerted: true, user_id: u.id, missing: missing.map((m) => m.title), push: res };
}

/** Square webhook body for labor.timecard.* (or the older labor.shift.*, same shape). */
export async function handleTimecardEvent(env, evt) {
  const o = evt.data && evt.data.object || {};
  const tc = o.timecard || o.shift;
  if (!tc || !tc.id) return { ok: true, ignored: "no timecard" };
  if (String(evt.type || "").endsWith(".deleted")) return { ok: true, ignored: "deleted" };
  if (tc.status && tc.status !== "OPEN") return { ok: true, ignored: "not open" };
  const r = await recordClockIn(env, { id: tc.id, team_member_id: tc.team_member_id, start_at: tc.start_at });
  return { ok: true, ...r };
}

/** Polling fallback: look at open timecards. Called from the Square poll, so it costs one extra call at most every few seconds. */
export async function pollOpenTimecards(env, call) {
  if ((await getSetting(env.DB, "hr_clockin_alert", "1")) === "0") return 0;
  const data = await call("POST", "/v2/labor/timecards/search", { query: { filter: { status: "OPEN" } }, limit: 50 });
  let n = 0;
  for (const tc of data.timecards || []) {
    const r = await recordClockIn(env, { id: tc.id, team_member_id: tc.team_member_id, start_at: tc.start_at });
    if (r.alerted) n++;
  }
  return n;
}

export async function listAlerts(env) {
  const db = env.DB;
  const since = new Date(Date.now() - ALERT_SHOW_MS).toISOString();
  const rows = (await db.prepare("SELECT * FROM hr_clockin_alerts WHERE dismissed_at IS NULL AND created_at >= ? ORDER BY created_at DESC LIMIT 20").bind(since.slice(0, 19).replace("T", " ")).all()).results;
  const out = [];
  for (const a of rows) {
    const still = a.user_id ? await pendingRequired(db, { id: a.user_id }) : [];
    if (!still.length) continue;                               // they signed since: nothing left to chase
    out.push({ timecard_id: a.timecard_id, user_id: a.user_id, name: a.user_name, start_at: a.start_at, alerted_at: isoSql(a.created_at), missing: still.map((s) => s.title), is_example: !!a.is_example, push_sent: a.push_sent, push_total: a.push_total });
  }
  return { alerts: out, enabled: (await getSetting(db, "hr_clockin_alert", "1")) !== "0" };
}

export async function dismissAlert(env, admin, timecardId) {
  const r = await env.DB.prepare("UPDATE hr_clockin_alerts SET dismissed_at = ?, dismissed_by_name = ? WHERE timecard_id = ? AND dismissed_at IS NULL").bind(now(), admin.name, String(timecardId)).run();
  if (!r.meta.changes) throw new HttpError(404, "That alert is already cleared.");
  return { ok: true };
}

/** Fixture mode only: pretend a person clocked in in Square, so the alert can be seen working. */
export async function simulateClockIn(env, admin, userId, { live = false } = {}) {
  if (live) throw new HttpError(409, "Square is connected, so real clock-ins trigger this. The example button is off.");
  const u = await env.DB.prepare("SELECT id, name, role, square_team_member_id FROM users WHERE id = ? AND disabled = 0").bind(Number(userId)).first();
  if (!u) throw new HttpError(404, "That person isn't here.");
  if (!u.square_team_member_id) throw new HttpError(400, "Link that login to a Square team member first (Staff & Schedules).");
  const r = await recordClockIn(env, { id: `EX-TC-${u.id}-${Date.now()}`, team_member_id: u.square_team_member_id, start_at: now() }, { isExample: true });
  return r;
}

// ---------------- routes ----------------
export function registerHrRoutes(route, { squareLive = () => false } = {}) {
  const meta = (request) => ({ ip: clientIp(request), userAgent: request.headers.get("user-agent") || "" });
  route("GET", "/api/hr/me", "any", async ({ env, user }) => json(await myDocuments(env, user)));
  route("GET", "/api/hr/docs/:id", "any", async ({ env, user, params }) => json(await openDocument(env, user, params.id)));
  route("GET", "/api/hr/docs/:id/pdf", "any", async ({ env, user, params, url }) => pdfResponse(await documentPdf(env, user, params.id, { forUser: url.searchParams.get("user"), staffCopy: url.searchParams.get("staff") === "1" })));
  route("POST", "/api/hr/docs/:id/sign", "any", async ({ env, user, params, request }) => json(await signAcknowledgment(env, user, params.id, await readJson(request, 400_000), meta(request))));
  route("POST", "/api/hr/onboarding/w4", "any", async ({ env, user, request }) => json(await setW4Done(env, user, user.id, (await readJson(request)).done !== false, meta(request))));

  route("GET", "/api/hr/admin/overview", "admin", async ({ env }) => json(await adminOverview(env)));
  route("POST", "/api/hr/admin/docs", "admin", async ({ env, user, request }) => json(await uploadDocument(env, user, await readJson(request, 1_900_000), meta(request)), 201));
  route("PUT", "/api/hr/admin/docs/:id", "admin", async ({ env, user, params, request }) => json(await updateDocument(env, user, params.id, await readJson(request), meta(request))));
  route("POST", "/api/hr/admin/signatures/:id/countersign", "admin", async ({ env, user, params, request }) => json(await countersign(env, user, params.id, await readJson(request), meta(request))));
  route("POST", "/api/hr/admin/onboarding/:userId/w4", "admin", async ({ env, user, params, request }) => json(await setW4Done(env, user, params.userId, (await readJson(request)).done !== false, meta(request))));
  route("GET", "/api/hr/admin/settings", "admin", async ({ env }) => json(await hrSettings(env)));
  route("POST", "/api/hr/admin/settings", "admin", async ({ env, user, request }) => json(await saveHrSettings(env, user, await readJson(request))));
  route("GET", "/api/hr/admin/alerts", "admin", async ({ env }) => json(await listAlerts(env)));
  route("POST", "/api/hr/admin/alerts/:id/dismiss", "admin", async ({ env, user, params }) => json(await dismissAlert(env, user, params.id)));
  route("POST", "/api/hr/admin/example-clockin", "admin", async ({ env, user, request }) => json(await simulateClockIn(env, user, (await readJson(request)).user_id, { live: await squareLive(env) })));
}
