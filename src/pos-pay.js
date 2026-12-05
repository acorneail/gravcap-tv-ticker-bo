// Paying a tab that a server opened from the app. Two ways, both end with the tab closed in our app:
//
//  1. PAY ON TERMINAL: a Square Terminal checkout (Terminal API CreateTerminalCheckout) tied to the tab's existing Square order
//     (order_id), so Square itself marks the order paid and COMPLETED. The checkout amount must equal the order total (taxes
//     included); the guest adds a tip on the Terminal, using the Terminal's own tip settings.
//  2. REGISTER: the bartender rings the tab in on the Square register and taps "Mark paid on register". Square has no way to
//     attach a register sale to an order the API created, so the sale rung on the register is the real one. We cancel the
//     API order (UpdateOrder state CANCELED) so it isn't left open or counted a second time. See SETUP.md, "Paying a tab".
import { HttpError, json, readJson } from "./lib/http.js";
import { writeAudit, clientIp } from "./lib/auth.js";
import { pushToGroup } from "./push.js";
import { posAccess, posCall, getMenu, getSetting, putSetting, friendlySquareError, iso, cleanText, myTabs } from "./pos.js";
import { accruePoints } from "./pos-guests.js";

const ACTIVE = ["PENDING", "IN_PROGRESS", "CANCEL_REQUESTED"];
const ACTIVE_SQL = "('PENDING','IN_PROGRESS','CANCEL_REQUESTED')";
const money = (c) => ({ amount: c, currency: "USD" });
const dollars = (c) => `$${(c / 100).toFixed(2)}`;

function payError(e) {
  const msg = String((e && e.message) || e);
  if (e instanceof HttpError && e.status !== 502) return e;
  if (/scope|permission|forbidden|unauthori[sz]ed|PAYMENTS_WRITE|DEVICE_CREDENTIAL/i.test(msg)) return new HttpError(409, "Square hasn't given this app permission to take payments yet. Ask Aaron to reconnect Square (Settings, Square, Connect).");
  if (/total amount.*does not match/i.test(msg)) return new HttpError(409, "The tab total changed. Close this and tap Pay again.");
  if (/OPEN state|must be.*open/i.test(msg)) return new HttpError(409, "Square says this tab isn't open anymore, so there's nothing to pay.");
  if (/device|terminal|offline|not found|unreachable/i.test(msg)) return new HttpError(502, "Square couldn't reach that Terminal. Check it's on, on Wi-Fi and signed in, then tap Pay again. Nothing was charged.");
  return new HttpError(502, "Square didn't start the payment. Nothing was charged. Tap Pay again.");
}

// ---------------- who may do what ----------------
async function accessFor(env, user) {
  const a = await posAccess(env, user);
  if (!a.server && !a.can_bar) throw new HttpError(403, "Paying is for servers, bartenders and managers.");
  if (!a.enabled) throw new HttpError(409, "Ordering from the app isn't turned on yet.");
  return a;
}
async function loadTab(env, user, id, { needBar = false } = {}) {
  const a = await accessFor(env, user);
  const tab = await env.DB.prepare("SELECT * FROM pos_tabs WHERE id = ?").bind(Number(id)).first();
  if (!tab) throw new HttpError(404, "That tab isn't here anymore.");
  if (needBar && !a.can_bar) throw new HttpError(403, "The register screen is for bartenders and managers.");
  if (tab.user_id !== user.id && !a.can_bar) throw new HttpError(403, "That's another server's tab. Ask the bartender or a manager.");
  return { tab, access: a };
}
function assertOpen(tab) {
  if (tab.state !== "open") throw new HttpError(409, "That tab was canceled.");
  if (tab.paid_at) throw new HttpError(409, "That tab is already paid.");
}

// ---------------- Terminals (Devices API pairing) ----------------
const usable = (t) => t.enabled && t.status === "PAIRED" && t.device_id;
const terminalView = (t, admin) => ({ id: t.id, name: t.name, status: t.status, enabled: !!t.enabled, ready: !!usable(t), example: !!t.is_example, ...(admin ? { code: t.status === "UNPAIRED" ? t.code : null, pair_by: t.pair_by, device_id: t.device_id } : {}) });

/** Sample mode ships with two made-up Terminals so the pay flow can be tried. Names and count are edited under Tools, Terminals. */
export const SAMPLE_TERMINALS = ["Bar Terminal", "Patio Terminal"];
export async function ensureSampleTerminals(env) {
  if ((await isLive(env)) || (await getSetting(env.DB, "pos_sample_terminals_seeded"))) return;
  for (const [i, name] of SAMPLE_TERMINALS.entries()) {
    await env.DB.prepare("INSERT INTO pos_terminals (name, status, device_id, is_example) VALUES (?, 'PAIRED', ?, 1)").bind(name, `EX-TERM-SAMPLE-${i + 1}`).run();
  }
  await putSetting(env.DB, "pos_sample_terminals_seeded", "1"); // once: a manager may rename or remove them after this
}

export async function listTerminals(env, user) {
  const a = await posAccess(env, user);
  await ensureSampleTerminals(env);
  if (!a.server && !a.can_bar) throw new HttpError(403, "Not allowed.");
  const rows = (await env.DB.prepare("SELECT * FROM pos_terminals ORDER BY id").all()).results;
  return { terminals: (a.admin ? rows : rows.filter(usable)).map((t) => terminalView(t, a.admin)), example: !(await isLive(env)) };
}
async function isLive(env) { return (await posCall(env)).live; }

export async function createTerminal(env, user, body, { ip } = {}) {
  if (user.role !== "admin") throw new HttpError(403, "Managers only.");
  const name = cleanText(body.name, 60) || "Square Terminal";
  const { call, live } = await posCall(env);
  const menu = await getMenu(env);
  let dc;
  try { dc = (await call("POST", "/v2/devices/codes", { idempotency_key: crypto.randomUUID(), device_code: { name, product_type: "TERMINAL_API", location_id: menu.location_id } })).device_code; }
  catch (e) { throw payError(e); }
  const r = await env.DB.prepare("INSERT INTO pos_terminals (name, device_code_id, code, status, pair_by, is_example) VALUES (?, ?, ?, 'UNPAIRED', ?, ?)")
    .bind(name, dc.id, dc.code, dc.pair_by || null, live ? 0 : 1).run();
  await writeAudit(env.DB, { actor: user, action: "pos_terminal_added", detail: `Started pairing “${name}”${live ? "" : " (example)"}`, ip }).catch(() => {});
  return terminalView(await env.DB.prepare("SELECT * FROM pos_terminals WHERE id = ?").bind(r.meta.last_row_id).first(), true);
}

export async function refreshTerminal(env, user, id) {
  if (user.role !== "admin") throw new HttpError(403, "Managers only.");
  const t = await env.DB.prepare("SELECT * FROM pos_terminals WHERE id = ?").bind(Number(id)).first();
  if (!t) throw new HttpError(404, "That Terminal isn't in the list.");
  if (t.status === "PAIRED" || !t.device_code_id) return terminalView(t, true);
  const { call } = await posCall(env);
  let dc;
  try { dc = (await call("GET", `/v2/devices/codes/${encodeURIComponent(t.device_code_id)}`)).device_code; } catch (e) { throw payError(e); }
  let status = ["PAIRED", "UNPAIRED", "EXPIRED"].includes(dc.status) ? dc.status : t.status;
  if (status === "UNPAIRED" && t.pair_by && Date.parse(t.pair_by) < Date.now()) status = "EXPIRED";
  await env.DB.prepare("UPDATE pos_terminals SET status = ?, device_id = COALESCE(?, device_id), updated_at = datetime('now') WHERE id = ?").bind(status, dc.device_id || null, t.id).run();
  return terminalView(await env.DB.prepare("SELECT * FROM pos_terminals WHERE id = ?").bind(t.id).first(), true);
}

export async function updateTerminal(env, user, id, body) {
  if (user.role !== "admin") throw new HttpError(403, "Managers only.");
  const t = await env.DB.prepare("SELECT * FROM pos_terminals WHERE id = ?").bind(Number(id)).first();
  if (!t) throw new HttpError(404, "That Terminal isn't in the list.");
  const name = body.name !== undefined ? cleanText(body.name, 60) || t.name : t.name;
  const enabled = body.enabled !== undefined ? (body.enabled ? 1 : 0) : t.enabled;
  await env.DB.prepare("UPDATE pos_terminals SET name = ?, enabled = ?, updated_at = datetime('now') WHERE id = ?").bind(name, enabled, t.id).run();
  return terminalView(await env.DB.prepare("SELECT * FROM pos_terminals WHERE id = ?").bind(t.id).first(), true);
}

export async function removeTerminal(env, user, id, { ip } = {}) {
  if (user.role !== "admin") throw new HttpError(403, "Managers only.");
  const t = await env.DB.prepare("SELECT * FROM pos_terminals WHERE id = ?").bind(Number(id)).first();
  if (!t) throw new HttpError(404, "That Terminal isn't in the list.");
  if (await env.DB.prepare(`SELECT id FROM pos_checkouts WHERE terminal_id = ? AND status IN ${ACTIVE_SQL}`).bind(t.id).first()) throw new HttpError(409, "A payment is in progress on that Terminal.");
  await env.DB.prepare("DELETE FROM pos_terminals WHERE id = ?").bind(t.id).run();
  await writeAudit(env.DB, { actor: user, action: "pos_terminal_removed", detail: `Removed Terminal “${t.name}” from the app (it stays signed in on the device until you sign it out there)`, ip }).catch(() => {});
  return { ok: true };
}

/** Example mode only: stands in for typing the code into the Terminal. */
export async function simulatePairing(env, user, id) {
  if (user.role !== "admin") throw new HttpError(403, "Managers only.");
  const t = await env.DB.prepare("SELECT * FROM pos_terminals WHERE id = ?").bind(Number(id)).first();
  if (!t) throw new HttpError(404, "That Terminal isn't in the list.");
  if (!t.is_example) throw new HttpError(409, "This is a real Terminal. Type its code into the Terminal itself.");
  await env.DB.prepare("UPDATE pos_terminals SET status = 'PAIRED', device_id = ?, updated_at = datetime('now') WHERE id = ?").bind(`EX-TERM-${String(t.id).padStart(4, "0")}`, t.id).run();
  return terminalView(await env.DB.prepare("SELECT * FROM pos_terminals WHERE id = ?").bind(t.id).first(), true);
}

// ---------------- Pay on Terminal ----------------
const LABELS = { PENDING: "Waiting for the Terminal", IN_PROGRESS: "Guest is paying", CANCEL_REQUESTED: "Canceling…", CANCELED: "Canceled", COMPLETED: "Paid" };
const checkoutView = (c, extra = {}) => c && ({
  id: c.id, status: c.status, label: LABELS[c.status] || c.status, active: ACTIVE.includes(c.status), amount_cents: c.amount_cents, tip_cents: c.tip_cents, paid_cents: c.paid_cents,
  cancel_reason: c.cancel_reason, terminal: c.terminal_name || null, example: !!c.is_example, ...extra
});
async function latestCheckout(db, tabId) {
  return db.prepare("SELECT c.*, t.name AS terminal_name FROM pos_checkouts c LEFT JOIN pos_terminals t ON t.id = c.terminal_id WHERE c.tab_id = ? ORDER BY (c.status IN ('PENDING','IN_PROGRESS','CANCEL_REQUESTED')) DESC, c.id DESC LIMIT 1").bind(tabId).first();
}

export async function startTerminalPay(env, user, tabId, body, { ip } = {}) {
  const db = env.DB;
  const { tab } = await loadTab(env, user, tabId);
  assertOpen(tab);
  const live0 = await latestCheckout(db, tab.id);
  if (live0 && ACTIVE.includes(live0.status)) return { ok: true, existing: true, checkout: checkoutView(live0), tab: { id: tab.id, name: tab.ticket_name } }; // a double tap, or a second phone: show the same payment
  await ensureSampleTerminals(env);
  const terminals = (await db.prepare("SELECT * FROM pos_terminals ORDER BY id").all()).results.filter(usable);
  if (!terminals.length) throw new HttpError(409, "No Terminal is paired yet. A manager can add one under Server Ordering, Terminals.");
  let term = body.terminal_id ? terminals.find((t) => t.id === Number(body.terminal_id)) : terminals.length === 1 ? terminals[0] : null;
  if (!term) throw new HttpError(400, body.terminal_id ? "That Terminal isn't available." : "Choose which Terminal to use.");
  const key = String(body.client_request_id || "");
  const idem = /^[A-Za-z0-9_-]{16,64}$/.test(key) ? `tc-${tab.id}-${key}`.slice(0, 64) : `tc-${tab.id}-${crypto.randomUUID()}`.slice(0, 64);
  const prior = await db.prepare("SELECT c.*, t.name AS terminal_name FROM pos_checkouts c LEFT JOIN pos_terminals t ON t.id = c.terminal_id WHERE c.idempotency_key = ?").bind(idem).first();
  if (prior) return { ok: true, existing: true, checkout: checkoutView(prior), tab: { id: tab.id, name: tab.ticket_name } };

  const { call, live } = await posCall(env);
  let order;
  try { order = (await call("GET", `/v2/orders/${encodeURIComponent(tab.order_id)}`)).order; } catch (e) { throw payError(e); }
  if (order.state !== "OPEN") throw new HttpError(409, order.state === "COMPLETED" ? "Square says this tab is already paid." : "Square says this tab was canceled.");
  const total = order.total_money?.amount;
  if (!(total > 0)) throw new HttpError(409, "This tab has nothing to pay yet.");
  await db.prepare("UPDATE pos_tabs SET square_version = ?, order_json = ?, total_cents = ?, updated_at = datetime('now') WHERE id = ?").bind(order.version ?? null, JSON.stringify(order), total, tab.id).run();

  const ins = await db.prepare("INSERT INTO pos_checkouts (tab_id, terminal_id, idempotency_key, order_id, device_id, amount_cents, requested_by, is_example) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
    .bind(tab.id, term.id, idem, tab.order_id, term.device_id, total, user.name, live ? 0 : 1).run();
  const rowId = ins.meta.last_row_id;
  let sq;
  try {
    sq = (await call("POST", "/v2/terminals/checkouts", { idempotency_key: idem, checkout: {
      order_id: tab.order_id,
      amount_money: money(total),                 // must equal the order total, tax included
      reference_id: `tab-${tab.id}`,
      note: cleanText(tab.ticket_name, 100),
      device_options: { device_id: term.device_id, show_itemized_cart: true, skip_receipt_screen: false,
        tip_settings: { allow_tipping: true }     // the Terminal asks for a tip with its own saved tip choices (Square's defaults)
      }
    } })).checkout;
  } catch (e) {
    await db.prepare("DELETE FROM pos_checkouts WHERE id = ?").bind(rowId).run();
    console.error("terminal checkout failed", e && e.message);
    throw payError(e);
  }
  await db.prepare("UPDATE pos_checkouts SET checkout_id = ?, status = ?, updated_at = datetime('now') WHERE id = ?").bind(sq.id, ACTIVE.includes(sq.status) || sq.status === "COMPLETED" ? sq.status : "PENDING", rowId).run();
  await writeAudit(db, { actor: user, action: "pos_pay_terminal_started", detail: `Pay on Terminal “${term.name}” for “${tab.ticket_name}” ${dollars(total)}${live ? "" : " (example)"}`, ip }).catch(() => {});
  return { ok: true, existing: false, checkout: checkoutView(await db.prepare("SELECT c.*, t.name AS terminal_name FROM pos_checkouts c LEFT JOIN pos_terminals t ON t.id = c.terminal_id WHERE c.id = ?").bind(rowId).first()), tab: { id: tab.id, name: tab.ticket_name } };
}

/** Ask Square where a checkout stands (polling, the webhook and the cron all end up here) and close the tab when it's paid. */
export async function refreshCheckout(env, row, { cancel = false } = {}) {
  const db = env.DB;
  if (row.status === "COMPLETED" && !cancel) { // finished in Square: make sure the tab got closed (also repairs a send that stopped halfway)
    const tab = await db.prepare("SELECT state, paid_at FROM pos_tabs WHERE id = ?").bind(row.tab_id).first();
    if (tab && tab.state === "open" && !tab.paid_at) return finalizePaid(env, row, { payment_ids: JSON.parse(row.payment_ids || "[]") });
    return row;
  }
  if (!row.checkout_id || (!ACTIVE.includes(row.status) && !cancel)) return row;
  const { call } = await posCall(env);
  let sq;
  try { sq = (await call(cancel ? "POST" : "GET", `/v2/terminals/checkouts/${encodeURIComponent(row.checkout_id)}${cancel ? "/cancel" : ""}`, cancel ? {} : undefined)).checkout; }
  catch (e) { if (cancel) throw payError(e); return row; } // a Square hiccup while polling: keep the last known status
  const status = sq.status;
  if (status === "COMPLETED") return finalizePaid(env, row, sq);
  if (status !== row.status || sq.cancel_reason) {
    await db.prepare("UPDATE pos_checkouts SET status = ?, cancel_reason = ?, updated_at = datetime('now') WHERE id = ?").bind(status, sq.cancel_reason || row.cancel_reason || null, row.id).run();
  }
  return db.prepare("SELECT * FROM pos_checkouts WHERE id = ?").bind(row.id).first();
}

async function finalizePaid(env, row, sq) {
  const db = env.DB;
  const { call } = await posCall(env);
  // How much was really collected (tip included)? A Payment says so; the checkout only says it finished.
  let paid = null, tip = null;
  const ids = sq.payment_ids || [];
  try {
    let p = 0, t = 0;
    for (const id of ids) { const pay = (await call("GET", `/v2/payments/${encodeURIComponent(id)}`)).payment; if (pay.status && pay.status !== "COMPLETED" && pay.status !== "APPROVED") continue; p += pay.total_money?.amount ?? ((pay.amount_money?.amount || 0) + (pay.tip_money?.amount || 0)); t += pay.tip_money?.amount || 0; }
    if (ids.length) { paid = p; tip = t; }
  } catch (e) { console.error("payment lookup failed", e && e.message); }
  await db.prepare("UPDATE pos_checkouts SET status = 'COMPLETED', payment_ids = ?, paid_cents = ?, tip_cents = ?, updated_at = datetime('now') WHERE id = ?").bind(JSON.stringify(ids), paid, tip, row.id).run();
  const tab = await db.prepare("SELECT * FROM pos_tabs WHERE id = ?").bind(row.tab_id).first();
  if (tab && tab.state === "open" && !tab.paid_at) {
    await db.prepare("UPDATE pos_tabs SET paid_at = datetime('now'), paid_via = 'terminal', paid_cents = ?, tip_cents = ?, paid_by = ?, pay_requested_at = NULL, updated_at = datetime('now') WHERE id = ? AND paid_at IS NULL")
      .bind(paid ?? row.amount_cents, tip, row.requested_by, tab.id).run();
    if (tab.customer_id) await accruePoints(env, tab.id).catch((e) => console.error("accrue failed", e && e.message)); // loyalty points for the guest on the tab
    await writeAudit(db, { actor: null, action: "pos_tab_paid", detail: `“${tab.ticket_name}” paid on the Terminal: ${dollars(paid ?? row.amount_cents)}${tip ? ` (tip ${dollars(tip)})` : ""}${row.is_example ? " (example)" : ""}`, ip: null }).catch(() => {});
  } else if (tab && tab.state === "canceled") {
    await writeAudit(db, { actor: null, action: "pos_pay_on_canceled_tab", detail: `A Terminal payment went through on “${tab.ticket_name}” after the tab was canceled. Check Square.`, ip: null }).catch(() => {});
  }
  return db.prepare("SELECT * FROM pos_checkouts WHERE id = ?").bind(row.id).first();
}

export async function payStatus(env, user, tabId) {
  const { tab } = await loadTab(env, user, tabId);
  let row = await latestCheckout(env.DB, tab.id);
  if (row && (ACTIVE.includes(row.status) || row.status === "COMPLETED")) { await refreshCheckout(env, row); row = await latestCheckout(env.DB, tab.id); }
  const fresh = await env.DB.prepare("SELECT paid_at, paid_via, paid_cents, tip_cents FROM pos_tabs WHERE id = ?").bind(tab.id).first();
  return { tab: { id: tab.id, name: tab.ticket_name, total_cents: tab.total_cents, paid: !!fresh.paid_at, paid_via: fresh.paid_via, paid_cents: fresh.paid_cents, tip_cents: fresh.tip_cents }, checkout: checkoutView(row) };
}

export async function cancelPay(env, user, tabId, { ip } = {}) {
  const { tab } = await loadTab(env, user, tabId);
  const row = await latestCheckout(env.DB, tab.id);
  if (!row || !ACTIVE.includes(row.status)) return payStatus(env, user, tabId);
  await refreshCheckout(env, row, { cancel: true });
  await writeAudit(env.DB, { actor: user, action: "pos_pay_terminal_canceled", detail: `Canceled the Terminal payment for “${tab.ticket_name}”`, ip }).catch(() => {});
  return payStatus(env, user, tabId);
}

/** Example mode only: plays the guest at the Terminal. outcome: in_progress | paid | declined */
export async function simulateTerminal(env, user, tabId, { outcome = "paid", tip_percent = 20 } = {}) {
  const { tab } = await loadTab(env, user, tabId);
  const row = await latestCheckout(env.DB, tab.id);
  if (!row || !ACTIVE.includes(row.status)) throw new HttpError(409, "There's no payment waiting on a Terminal.");
  if (!row.is_example) throw new HttpError(409, "This is a real Terminal. The guest pays on the Terminal itself.");
  if (outcome === "in_progress") await env.DB.prepare("UPDATE pos_checkouts SET status = 'IN_PROGRESS' WHERE id = ?").bind(row.id).run();
  else if (outcome === "declined") await env.DB.prepare("UPDATE pos_checkouts SET status = 'CANCELED', cancel_reason = 'BUYER_CANCELED' WHERE id = ?").bind(row.id).run();
  else {
    const tip = Math.round(row.amount_cents * (Math.max(0, Math.min(40, Number(tip_percent) || 0)) / 100));
    await env.DB.prepare("UPDATE pos_checkouts SET status = 'COMPLETED', payment_ids = ? WHERE id = ?").bind(JSON.stringify([`EX-PAY-${row.amount_cents}-${tip}`]), row.id).run();
    const o = JSON.parse(tab.order_json || "{}");
    await env.DB.prepare("UPDATE pos_tabs SET order_json = ? WHERE id = ?").bind(JSON.stringify({ ...o, state: "COMPLETED", version: (o.version || 1) + 1 }), tab.id).run(); // Square completes the order when the checkout completes
  }
  return payStatus(env, user, tabId);
}

/** Webhook: terminal.checkout.updated. The body is only a nudge: we re-read the checkout from Square. */
export async function handleTerminalEvent(env, evt) {
  const checkoutId = evt.data?.object?.checkout?.id || evt.data?.id;
  if (!checkoutId) return { ok: true, ignored: "no checkout id" };
  const row = await env.DB.prepare("SELECT * FROM pos_checkouts WHERE checkout_id = ?").bind(checkoutId).first();
  if (!row) return { ok: true, ignored: "not one of ours" };
  await refreshCheckout(env, row);
  return { ok: true };
}

/** Cron: finish payments nobody is watching anymore (phone locked, app closed). */
export async function sweepCheckouts(env) {
  const rows = (await env.DB.prepare(`SELECT * FROM pos_checkouts WHERE (status IN ${ACTIVE_SQL} OR (status = 'COMPLETED' AND tab_id IN (SELECT id FROM pos_tabs WHERE paid_at IS NULL AND state = 'open'))) AND checkout_id IS NOT NULL AND created_at >= datetime('now', '-2 hours') LIMIT 20`).all()).results;
  for (const r of rows) await refreshCheckout(env, r).catch((e) => console.error("checkout sweep failed", e && e.message));
  // loyalty points that didn't go through right after payment (Square can take a moment to complete the order)
  const owed = (await env.DB.prepare("SELECT id FROM pos_tabs WHERE paid_via = 'terminal' AND customer_id IS NOT NULL AND loyalty_points_earned IS NULL AND (loyalty_note IS NULL OR loyalty_note LIKE '%retry%') AND paid_at >= datetime('now', '-2 hours') LIMIT 10").all()).results;
  for (const t of owed) await accruePoints(env, t.id).catch(() => {});
  return rows.length;
}

// ---------------- Register close-out ----------------
export async function requestRegisterPay(env, user, tabId) {
  const { tab } = await loadTab(env, user, tabId);
  assertOpen(tab);
  const recently = tab.pay_requested_at && Date.now() - Date.parse(tab.pay_requested_at.replace(" ", "T") + "Z") < 2 * 60000;
  await env.DB.prepare("UPDATE pos_tabs SET pay_requested_at = datetime('now'), pay_requested_by = ? WHERE id = ?").bind(user.name, tab.id).run();
  if (!recently) {
    const where = [tab.table_label ? `Table ${tab.table_label}` : "", tab.tab_name || ""].filter(Boolean).join(" · ") || tab.ticket_name;
    pushToGroup(env, "bartender", { title: `Ready to pay: ${where}`, body: `${user.name} says ${dollars(tab.total_cents)} is ready to ring in at the register.`, url: `/pos.html#register/${tab.id}`, tag: `pay-${tab.id}` }, { kind: "pay_request", ttl: 900, urgency: "high" })
      .catch((e) => console.error("pay request push failed", e && e.message));
  }
  return { ok: true };
}

/**
 * The bartender rang the tab in on the register and took payment there. Square can't link that sale to the order the API made,
 * so the API order would stay OPEN forever (and, if anything ever paid it, count twice). We cancel it: Square's UpdateOrder
 * allows state CANCELED on an OPEN order with no payments, and a canceled order isn't a sale. The register sale is the money.
 */
export async function markPaidOnRegister(env, user, tabId, body = {}, { ip } = {}) {
  const db = env.DB;
  const { tab } = await loadTab(env, user, tabId, { needBar: true });
  assertOpen(tab);
  if (await db.prepare(`SELECT id FROM pos_checkouts WHERE tab_id = ? AND status IN ${ACTIVE_SQL}`).bind(tab.id).first()) throw new HttpError(409, "A Terminal payment is in progress on this tab. Cancel it first, or wait for it to finish.");
  const { call, live } = await posCall(env);
  let order = JSON.parse(tab.order_json || "{}"), squareNote = null, cleanup = null;
  try {
    const cur = (await call("GET", `/v2/orders/${encodeURIComponent(tab.order_id)}`)).order;
    order = cur;
    if (cur.state === "OPEN") {
      const put = async (version) => (await call("PUT", `/v2/orders/${encodeURIComponent(tab.order_id)}`, { idempotency_key: `regpaid-${tab.id}-${version}`, order: { location_id: cur.location_id, version, state: "CANCELED" } })).order;
      try { order = await put(cur.version); }
      catch (e) {
        if (/version|conflict/i.test(String(e && e.message))) order = await put((await call("GET", `/v2/orders/${encodeURIComponent(tab.order_id)}`)).order.version);
        else if (/after payments|payments have been processed/i.test(String(e && e.message))) { squareNote = "Square already had a payment on this order, so it was left as is."; }
        else throw e;
      }
    } else squareNote = `Square already had this order as ${cur.state}, so nothing needed canceling.`;
  } catch (e) {
    console.error("register close-out: Square cancel failed", e && e.message);
    if (!(body.force && user.role === "admin")) throw new HttpError(502, "Square didn't answer, so the tab was NOT closed here (otherwise Square would keep an open order for it). Tap Mark paid again in a moment.");
    cleanup = "Closed here but the open order in Square couldn't be canceled. Cancel it in the Square Dashboard (Orders) so it isn't left open.";
  }
  await db.prepare("UPDATE pos_tabs SET paid_at = datetime('now'), paid_via = 'register', paid_cents = ?, tip_cents = NULL, paid_by = ?, pay_requested_at = NULL, square_cleanup = ?, square_version = ?, order_json = ?, updated_at = datetime('now') WHERE id = ? AND paid_at IS NULL")
    .bind(tab.total_cents, user.name, cleanup, order.version ?? null, JSON.stringify(order), tab.id).run();
  await writeAudit(db, { actor: user, action: "pos_tab_paid", detail: `“${tab.ticket_name}” paid on the register: ${dollars(tab.total_cents)}${cleanup ? " (Square order needs cleanup)" : ""}${live ? "" : " (example)"}`, ip }).catch(() => {});
  return { ok: true, square_note: squareNote, needs_cleanup: !!cleanup };
}

// ---------------- routes ----------------
export function registerPosPayRoutes(route) {
  route("GET", "/api/pos/terminals", "any", async ({ env, user }) => json(await listTerminals(env, user)));
  route("POST", "/api/pos/terminals", "admin", async ({ env, user, request }) => json(await createTerminal(env, user, await readJson(request), { ip: clientIp(request) })));
  route("POST", "/api/pos/terminals/:id/refresh", "admin", async ({ env, user, params }) => json(await refreshTerminal(env, user, params.id)));
  route("POST", "/api/pos/terminals/:id/simulate-pair", "admin", async ({ env, user, params }) => json(await simulatePairing(env, user, params.id)));
  route("POST", "/api/pos/terminals/:id/update", "admin", async ({ env, user, params, request }) => json(await updateTerminal(env, user, params.id, await readJson(request))));
  route("POST", "/api/pos/terminals/:id/remove", "admin", async ({ env, user, params, request }) => json(await removeTerminal(env, user, params.id, { ip: clientIp(request) })));
  route("GET", "/api/pos/tabs/:id", "any", async ({ env, user, params }) => { const r = await myTabs(env, user, { all: true, onlyId: params.id }); return json({ ...r, tab: r.tabs[0] || null, tabs: undefined }); });
  route("POST", "/api/pos/tabs/:id/pay/terminal", "any", async ({ env, user, params, request }) => json(await startTerminalPay(env, user, params.id, await readJson(request), { ip: clientIp(request) })));
  route("GET", "/api/pos/tabs/:id/pay", "any", async ({ env, user, params }) => json(await payStatus(env, user, params.id)));
  route("POST", "/api/pos/tabs/:id/pay/cancel", "any", async ({ env, user, params, request }) => json(await cancelPay(env, user, params.id, { ip: clientIp(request) })));
  route("POST", "/api/pos/tabs/:id/pay/simulate", "any", async ({ env, user, params, request }) => json(await simulateTerminal(env, user, params.id, await readJson(request))));
  route("POST", "/api/pos/tabs/:id/ready-to-pay", "any", async ({ env, user, params }) => json(await requestRegisterPay(env, user, params.id)));
  route("POST", "/api/pos/tabs/:id/paid-register", "any", async ({ env, user, params, request }) => json(await markPaidOnRegister(env, user, params.id, await readJson(request), { ip: clientIp(request) })));
}
