// Guests on a tab: find a Square customer (loyalty lookup by phone or name), add a new loyalty member, attach the guest to a tab
// (the Square order gets customer_id, so points can accrue), and the owner's drink safety limits.
//
// The guest's usual drink pace is NOT computed here. Attaching a loyalty member opts them in to the drink check-in timer's
// customer level (drinks.js setRewardsOptIn), so this tab's rounds feed their history and their past visits set tonight's timer.
import { HttpError, json, readJson } from "./lib/http.js";
import { writeAudit, clientIp } from "./lib/auth.js";
import { posAccess, posCall, getMenu, getSetting, putSetting, cleanText, routeFor, routingContext } from "./pos.js";
import { setRewardsOptIn, isOptedIn, guestPace, tabCadence, typeForCategory, drinkTypes } from "./drinks.js";
import { SAMPLE_CUSTOMERS } from "./data/posSample.js";

const MIN = 60000;
const iso = (ms = Date.now()) => new Date(ms).toISOString();

// ---------------- phone numbers ----------------
export function phoneParts(s) {
  let d = String(s || "").replace(/\D/g, "");
  if (d.length === 11 && d[0] === "1") d = d.slice(1);
  return { digits: d, e164: d.length === 10 ? `+1${d}` : null };
}
export const fmtPhone = (s) => { const d = phoneParts(s).digits; return d.length === 10 ? `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}` : s || ""; };

async function access(env, user) {
  const a = await posAccess(env, user);
  if (!a.server && !a.can_bar) throw new HttpError(403, "Customer lookup is for servers, bartenders and managers.");
  return a;
}
export function squareErr(e, what) {
  const msg = String((e && e.message) || e);
  if (/scope|permission|forbidden|unauthori[sz]ed|CUSTOMERS_|LOYALTY_/i.test(msg)) return new HttpError(409, "Square hasn't given this app permission to look up customers yet. Ask Aaron to reconnect Square (Settings, Square, Connect).");
  return new HttpError(502, `Square didn't answer the ${what}. Try again in a moment.`);
}

// ---------------- sample guests (sample mode only) ----------------
const DAY = 86400000;
/** Sample guests, plus made-up past visits in the drink timer's own tables, so the usual pace shows before Square is connected. */
export async function ensureSampleGuests(env, { now = Date.now() } = {}) {
  const db = env.DB;
  for (const c of SAMPLE_CUSTOMERS) {
    const d = phoneParts(c.phone).digits;
    await db.prepare("INSERT OR IGNORE INTO pos_customers (id, name, given_name, family_name, phone, phone_digits, member, loyalty_account_id, points, is_example) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1)")
      .bind(c.id, `${c.given} ${c.family}`, c.given, c.family, c.phone, d, c.member, c.account, c.points).run();
    if (!c.history || !c.member) continue;
    if (await db.prepare("SELECT 1 x FROM drink_rounds WHERE customer_key = ? LIMIT 1").bind(c.id).first()) continue;
    await setRewardsOptIn(env, c.id, true, { source: "example", isExample: true });
    const { visits, drinks, minPerDrink } = c.history;
    for (let k = 1; k <= visits; k++) {
      const start = now - k * 7 * DAY - 3 * 3600000;
      const date = new Date(start - 5 * 3600000).toISOString().slice(0, 10);
      const count = drinks + (k % 3 === 0 ? 1 : k % 4 === 0 ? -1 : 0);
      let t = start, prev = null;
      for (let i = 0; i < count; i++) {
        const r = await db.prepare(`INSERT INTO drink_rounds (order_id, tab_key, tab_label, business_date, hour_band, placed_at, drink_type, item_count, server_name, customer_key, is_example)
          VALUES (?, ?, 'Sample guest', ?, 'evening', ?, 'Pint', 1, 'Example', ?, 1)`).bind(`EX-GUEST-${c.id}-${k}-${i}`, `g:${c.id}-${k}`, date, iso(t), c.id).run();
        if (prev !== null) {
          const gap = minPerDrink - 4 + ((k + i) % 5) - 2; // pour time (4) is not part of the learned gap
          await db.prepare("INSERT INTO drink_gaps (round_id, tab_key, business_date, drink_type, hour_band, interval_min, customer_key, is_example) VALUES (?, ?, ?, 'Pint', 'evening', ?, ?, 1)")
            .bind(r.meta.last_row_id, `g:${c.id}-${k}`, date, gap, c.id).run();
        }
        prev = t;
        t += (minPerDrink + ((k + i) % 5) - 2) * MIN;
      }
    }
  }
}

// ---------------- search ----------------
const view = (r) => r && ({ id: r.id, name: r.name, phone: fmtPhone(r.phone), member: !!r.member, points: r.points ?? null, loyalty_account_id: r.loyalty_account_id || null, example: !!r.is_example });

export async function upsert(db, c, { example }) {
  const name = [c.given_name, c.family_name].filter(Boolean).join(" ") || c.company_name || c.email_address || "Guest";
  await db.prepare(`INSERT INTO pos_customers (id, name, given_name, family_name, phone, phone_digits, is_example) VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET name = excluded.name, given_name = excluded.given_name, family_name = excluded.family_name, phone = excluded.phone, phone_digits = excluded.phone_digits, updated_at = datetime('now')`)
    .bind(c.id, name, c.given_name || null, c.family_name || null, c.phone_number || null, phoneParts(c.phone_number).digits || null, example ? 1 : 0).run();
}

/** Loyalty balances for these customers (one Square call). A Square without a loyalty program just shows no balance. */
export async function refreshLoyalty(env, call, ids) {
  if (!ids.length) return;
  let accounts = [];
  try { accounts = (await call("POST", "/v2/loyalty/accounts/search", { query: { customer_ids: ids.slice(0, 30) }, limit: 30 })).loyalty_accounts || []; }
  catch (e) { console.error("loyalty search failed", e && e.message); return; }
  for (const id of ids) {
    const a = accounts.find((x) => x.customer_id === id);
    await env.DB.prepare("UPDATE pos_customers SET member = ?, loyalty_account_id = ?, points = ? WHERE id = ?").bind(a ? 1 : 0, a?.id || null, a ? a.balance ?? 0 : null, id).run();
  }
}

/** Square's customer search can't search by name, so names come from a local list refreshed from Square twice a day. */
async function syncCustomerList(env, call) {
  const last = await getSetting(env.DB, "pos_customers_synced_at");
  if (last && Date.now() - Date.parse(last) < 12 * 3600000) return;
  let cursor = null, pages = 0;
  do {
    const r = await call("GET", `/v2/customers?limit=100&sort_field=DEFAULT${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`);
    for (const c of r.customers || []) await upsert(env.DB, c, { example: false });
    cursor = r.cursor; pages++;
  } while (cursor && pages < 20);
  await putSetting(env.DB, "pos_customers_synced_at", iso());
}

export async function searchCustomers(env, user, q) {
  await access(env, user);
  const db = env.DB;
  const { call, live } = await posCall(env);
  if (!live) await ensureSampleGuests(env);
  const text = cleanText(q, 60);
  const { digits } = phoneParts(text);
  let ids = [];
  if (digits.length >= 4 && digits.length >= text.replace(/\s/g, "").length - 4) { // looks like a phone number
    if (live) {
      try {
        const f = digits.length === 10 ? { exact: `+1${digits}` } : { fuzzy: digits };
        const r = await call("POST", "/v2/customers/search", { limit: 10, query: { filter: { phone_number: f } } });
        for (const c of r.customers || []) await upsert(db, c, { example: false });
        ids = (r.customers || []).map((c) => c.id);
      } catch (e) { throw squareErr(e, "customer search"); }
    } else {
      ids = (await db.prepare("SELECT id FROM pos_customers WHERE is_example = 1 AND phone_digits LIKE ? LIMIT 10").bind(`%${digits}%`).all()).results.map((r) => r.id);
    }
  } else if (text.length >= 2) {
    if (live) { try { await syncCustomerList(env, call); } catch (e) { console.error("customer list sync failed", e && e.message); } }
    const like = `%${text.replace(/[%_]/g, "")}%`;
    ids = (await db.prepare(`SELECT id FROM pos_customers WHERE is_example = ? AND name LIKE ? ORDER BY name LIMIT 10`).bind(live ? 0 : 1, like).all()).results.map((r) => r.id);
  } else throw new HttpError(400, "Type a phone number (or at least 2 letters of a name).");
  if (live) await refreshLoyalty(env, call, ids);
  const rows = ids.length ? (await db.prepare(`SELECT * FROM pos_customers WHERE id IN (${ids.map(() => "?").join(",")})`).bind(...ids).all()).results : [];
  rows.sort((a, b) => b.member - a.member || a.name.localeCompare(b.name));
  return { results: rows.map(view), example: !live };
}

export async function loyaltyProgram(env, call) {
  const cached = await getSetting(env.DB, "pos_loyalty_program");
  if (cached) { try { const p = JSON.parse(cached); if (Date.now() - p.at < DAY) return p; } catch { /* refetch */ } }
  let program = null;
  try { program = (await call("GET", "/v2/loyalty/programs/main")).program; } catch (e) { if (!/not.?found|404/i.test(String(e && e.message))) throw e; }
  const p = { at: Date.now(), id: program?.id || null, points: program?.terminology?.other || "Points", tiers: (program?.reward_tiers || []).map((t) => ({ points: t.points, name: t.name })) };
  await putSetting(env.DB, "pos_loyalty_program", JSON.stringify(p));
  return p;
}

/** Add a new loyalty member: a Square customer (or the one already on that phone) plus a loyalty account on that phone. */
export async function addMember(env, user, body, { ip } = {}) {
  await access(env, user);
  const db = env.DB;
  const given = cleanText(body.given_name, 40), family = cleanText(body.family_name, 40);
  const { e164, digits } = phoneParts(body.phone);
  if (!given) throw new HttpError(400, "Enter the guest's first name.");
  if (!e164) throw new HttpError(400, "Enter a 10-digit phone number.");
  const { call, live } = await posCall(env);
  if (!live) await ensureSampleGuests(env);
  let cust;
  try {
    const found = (await call("POST", "/v2/customers/search", { limit: 1, query: { filter: { phone_number: { exact: e164 } } } })).customers || [];
    cust = found[0] || (await call("POST", "/v2/customers", { idempotency_key: `cust-${digits}-${given}`.slice(0, 45), given_name: given, family_name: family || undefined, phone_number: e164 })).customer;
    await upsert(db, cust, { example: !live });
    const prog = await loyaltyProgram(env, call);
    if (prog.id) {
      const have = (await call("POST", "/v2/loyalty/accounts/search", { query: { customer_ids: [cust.id] }, limit: 1 })).loyalty_accounts || [];
      if (!have.length) await call("POST", "/v2/loyalty/accounts", { idempotency_key: `loy-${cust.id}`.slice(0, 45), loyalty_account: { program_id: prog.id, mapping: { phone_number: e164 }, customer_id: cust.id } });
    }
    await refreshLoyalty(env, call, [cust.id]);
  } catch (e) { if (e instanceof HttpError) throw e; console.error("add member failed", e && e.message); throw squareErr(e, "new member request"); }
  const row = await db.prepare("SELECT * FROM pos_customers WHERE id = ?").bind(cust.id).first();
  await writeAudit(db, { actor: user, action: "pos_loyalty_member_added", detail: `Added ${row.name} (…${digits.slice(-4)}) to loyalty${live ? "" : " (example)"}`, ip }).catch(() => {});
  return { customer: view(row), example: !live };
}

/** Look a customer up (cache, or Square) so we only ever attach a real customer id. */
export async function resolveCustomer(env, call, id, { live }) {
  const db = env.DB;
  if (!live) await ensureSampleGuests(env);
  let row = await db.prepare("SELECT * FROM pos_customers WHERE id = ?").bind(String(id)).first();
  if (!row && live) {
    try { const c = (await call("GET", `/v2/customers/${encodeURIComponent(id)}`)).customer; await upsert(db, c, { example: false }); await refreshLoyalty(env, call, [c.id]); }
    catch (e) { throw squareErr(e, "customer lookup"); }
    row = await db.prepare("SELECT * FROM pos_customers WHERE id = ?").bind(String(id)).first();
  }
  if (!row || (!live && !row.is_example)) throw new HttpError(404, "That customer wasn't found. Search again.");
  return row;
}

/**
 * The guest is on this tab now: our tab row, open kitchen/bar tickets, and the drink timer. A loyalty member is opted in to the
 * timer's customer level, and any rounds already on this tab are credited to them, so their pace learns from tonight too.
 */
export async function noteGuestOnTab(env, tab, row, { example }) {
  const db = env.DB;
  await db.prepare("UPDATE pos_tabs SET customer_id = ?, customer_name = ?, customer_phone = ?, loyalty_account_id = ?, updated_at = datetime('now') WHERE id = ?")
    .bind(row?.id || null, row?.name || null, row ? fmtPhone(row.phone) : null, row?.loyalty_account_id || null, tab.id).run();
  await db.prepare("UPDATE bar_tickets SET customer_name = ? WHERE tab_id = ? AND status = 'open'").bind(row?.name || null, tab.id).run();
  if (tab.order_id) await db.prepare("UPDATE kitchen_tickets SET customer_name = ? WHERE order_id = ?").bind(row?.name || null, tab.order_id).run().catch(() => {});
  if (row && row.member) {
    if (!(await isOptedIn(db, row.id))) await setRewardsOptIn(env, row.id, true, { source: "loyalty", isExample: example });
    if (tab.order_id) {
      await db.prepare("UPDATE drink_rounds SET customer_key = ? WHERE order_id = ?").bind(row.id, tab.order_id).run();
      await db.prepare("UPDATE drink_gaps SET customer_key = ? WHERE round_id IN (SELECT id FROM drink_rounds WHERE order_id = ?)").bind(row.id, tab.order_id).run();
    }
  } else if (tab.order_id && tab.customer_id) { // guest removed or swapped for a non-member: tonight isn't theirs
    await db.prepare("UPDATE drink_rounds SET customer_key = NULL WHERE order_id = ?").bind(tab.order_id).run();
    await db.prepare("UPDATE drink_gaps SET customer_key = NULL WHERE round_id IN (SELECT id FROM drink_rounds WHERE order_id = ?)").bind(tab.order_id).run();
  }
}

/** Attach (or remove, customer_id null) the guest on an open tab. Square's order gets customer_id so loyalty can accrue. */
export async function attachCustomer(env, user, tabId, body, { ip } = {}) {
  const a = await access(env, user);
  const db = env.DB;
  const tab = await db.prepare("SELECT * FROM pos_tabs WHERE id = ?").bind(Number(tabId)).first();
  if (!tab) throw new HttpError(404, "That tab isn't here anymore.");
  if (tab.user_id !== user.id && !a.can_bar) throw new HttpError(403, "That's another server's tab.");
  if (tab.state !== "open" || tab.paid_at) throw new HttpError(409, "That tab is closed.");
  const { call, live } = await posCall(env);
  const row = body.customer_id ? await resolveCustomer(env, call, body.customer_id, { live }) : null;
  if ((row?.id || null) === (tab.customer_id || null)) return { ok: true, customer: view(row) };
  const menu = await getMenu(env);
  const put = async (version) => (await call("PUT", `/v2/orders/${encodeURIComponent(tab.order_id)}`, {
    idempotency_key: `cust-${tab.id}-${version}-${row?.id || "none"}`.slice(0, 64),
    order: { location_id: menu.location_id, version, ...(row ? { customer_id: row.id } : {}) }, ...(row ? {} : { fields_to_clear: ["customer_id"] })
  })).order;
  let order;
  try {
    try { order = await put(tab.square_version); }
    catch (e) { if (!/version|conflict/i.test(String(e && e.message))) throw e; order = await put((await call("GET", `/v2/orders/${encodeURIComponent(tab.order_id)}`)).order.version); }
  } catch (e) { console.error("attach customer failed", e && e.message); throw new HttpError(502, "Square didn't take the change. The guest wasn't added. Try again."); }
  await db.prepare("UPDATE pos_tabs SET square_version = ?, order_json = ? WHERE id = ?").bind(order.version ?? null, JSON.stringify(order), tab.id).run();
  await noteGuestOnTab(env, tab, row, { example: !live });
  await writeAudit(db, { actor: user, action: "pos_tab_customer", detail: row ? `Added ${row.name} to “${tab.ticket_name}”` : `Removed ${tab.customer_name || "the guest"} from “${tab.ticket_name}”`, ip }).catch(() => {});
  return { ok: true, customer: view(row) };
}

/** The guest card: loyalty balance and their usual pace from past visits. */
export async function guestCard(env, user, customerId) {
  await access(env, user);
  const db = env.DB;
  const { call, live } = await posCall(env);
  if (!live) await ensureSampleGuests(env);
  const row = await resolveCustomer(env, call, customerId, { live });
  const opted = await isOptedIn(db, row.id);
  const prog = await loyaltyProgram(env, call).catch(() => ({ points: "Points", tiers: [] }));
  const next = row.member && prog.tiers.length ? prog.tiers.filter((t) => t.points > (row.points || 0)).sort((x, y) => x.points - y.points)[0] || null : null;
  return { customer: view(row), points_label: prog.points, next_reward: next, pace: opted ? await guestPace(env, row.id) : null, pace_note: opted ? null : "Not a loyalty member, so no pace history is kept.", example: !live };
}

// ---------------- owner safety limits (a secondary warning; never a hard block) ----------------
export const LIMIT_DEFAULTS = { enabled: 1, max_drinks: 4, window_hours: 3, min_minutes: 20 };
const NON_ALCOHOLIC = /non[- ]?alc|^n\/?a$|soda|soft drink|coffee|tea|mocktail|juice|beverages?$/i;
export async function alcoholLimits(db) {
  let v = {}; try { v = JSON.parse((await getSetting(db, "pos_alcohol_limits")) || "{}"); } catch { /* defaults */ }
  return { ...LIMIT_DEFAULTS, ...v };
}
export async function saveAlcoholLimits(env, user, body, { ip } = {}) {
  if (user.role !== "admin") throw new HttpError(403, "Owner and managers only.");
  const cur = await alcoholLimits(env.DB);
  const n = (k, lo, hi) => { if (body[k] === undefined) return cur[k]; const x = Math.round(Number(body[k])); if (!(x >= lo && x <= hi)) throw new HttpError(400, `${k.replace(/_/g, " ")} must be ${lo} to ${hi}.`); return x; };
  const next = { enabled: body.enabled === undefined ? cur.enabled : body.enabled ? 1 : 0, max_drinks: n("max_drinks", 1, 20), window_hours: n("window_hours", 1, 12), min_minutes: n("min_minutes", 0, 90) };
  await putSetting(env.DB, "pos_alcohol_limits", JSON.stringify(next));
  await writeAudit(env.DB, { actor: user, action: "pos_alcohol_limits", detail: `Drink limits: ${next.enabled ? `${next.max_drinks} in ${next.window_hours} h, ${next.min_minutes} min apart` : "off"}`, ip }).catch(() => {});
  return next;
}

/** Alcoholic drinks among these order lines (drink-routed, and not a non-alcoholic category). */
export async function alcoholicCount(env, lines, catalog) {
  const ctx = await routingContext(env.DB);
  let n = 0;
  for (const l of lines) {
    const cat = catalog.get(l.catalog_object_id)?.category;
    if (routeFor(cat, ctx) === "drink" && !NON_ALCOHOLIC.test(String(cat || ""))) n += Math.max(1, Math.ceil(parseFloat(l.quantity || "1")) || 1);
  }
  return n;
}

/**
 * Warnings if adding `adding` drinks now would pass the owner's limits, counting this guest's tabs tonight. Limits are per
 * guest, so they apply only once a customer is on the tab (a table's group tab without a guest would trip them every round).
 */
export async function limitWarnings(env, { tab = null, customerId = null, adding = 0, now = Date.now() }) {
  const lim = await alcoholLimits(env.DB);
  if (!lim.enabled || !adding || !customerId) return [];
  const orderIds = new Set(tab?.order_id ? [tab.order_id] : []);
  if (customerId) for (const r of (await env.DB.prepare("SELECT order_id FROM pos_tabs WHERE customer_id = ? AND created_at >= datetime('now', '-14 hours')").bind(customerId).all()).results) orderIds.add(r.order_id);
  let inWindow = 0, last = null;
  if (orderIds.size) {
    const ids = [...orderIds];
    const rows = (await env.DB.prepare(`SELECT placed_at, item_count, drink_type FROM drink_rounds WHERE order_id IN (${ids.map(() => "?").join(",")}) AND placed_at >= ?`)
      .bind(...ids, iso(now - lim.window_hours * 3600000)).all()).results.filter((r) => !NON_ALCOHOLIC.test(r.drink_type) && !/^other/i.test(r.drink_type));
    inWindow = rows.reduce((s, r) => s + r.item_count, 0);
    last = rows.map((r) => Date.parse(r.placed_at)).sort((a, b) => b - a)[0] || null;
  }
  const out = [];
  if (inWindow + adding > lim.max_drinks) out.push(`${inWindow + adding} drinks in ${lim.window_hours} hours is over the limit of ${lim.max_drinks}.`);
  if (last && lim.min_minutes && now - last < lim.min_minutes * MIN) out.push(`The last drink was ${Math.round((now - last) / MIN)} min ago (limit: ${lim.min_minutes} min apart).`);
  return out;
}

export async function logAlcohol(env, { tab, customerId, customerName, user, role, warnings, overridden, example }) {
  await env.DB.prepare("INSERT INTO pos_alcohol_log (tab_id, customer_id, customer_name, user_id, user_name, role, warnings, overridden, is_example) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
    .bind(tab?.id || null, customerId || null, customerName || null, user?.id || null, user?.name || null, role, warnings.join(" "), overridden ? 1 : 0, example ? 1 : 0).run();
}

export async function alcoholLog(env, user) {
  if (user.role !== "admin") throw new HttpError(403, "Owner and managers only.");
  const rows = (await env.DB.prepare("SELECT l.*, t.ticket_name FROM pos_alcohol_log l LEFT JOIN pos_tabs t ON t.id = l.tab_id ORDER BY l.id DESC LIMIT 50").all()).results;
  return { limits: await alcoholLimits(env.DB), log: rows.map((r) => ({ id: r.id, at: r.created_at, tab: r.ticket_name, guest: r.customer_name, who: r.user_name, role: r.role, warnings: r.warnings, overridden: !!r.overridden, example: !!r.is_example })) };
}

// ---------------- loyalty points after payment ----------------
/** Square only adds points to an API-made order when we ask (AccumulateLoyaltyPoints), after the order is COMPLETED. */
export async function accruePoints(env, tabId) {
  const db = env.DB;
  const tab = await db.prepare("SELECT * FROM pos_tabs WHERE id = ?").bind(tabId).first();
  if (!tab || !tab.customer_id || tab.loyalty_points_earned != null || tab.paid_via !== "terminal") return null;
  const { call } = await posCall(env);
  try {
    let acct = tab.loyalty_account_id;
    if (!acct) acct = ((await call("POST", "/v2/loyalty/accounts/search", { query: { customer_ids: [tab.customer_id] }, limit: 1 })).loyalty_accounts || [])[0]?.id;
    if (!acct) { await db.prepare("UPDATE pos_tabs SET loyalty_note = 'Not a loyalty member' WHERE id = ?").bind(tab.id).run(); return null; }
    const menu = await getMenu(env);
    const r = await call("POST", `/v2/loyalty/accounts/${encodeURIComponent(acct)}/accumulate`, { idempotency_key: `loy-acc-${tab.id}`, location_id: menu.location_id, accumulate_points: { order_id: tab.order_id } });
    const pts = (r.events || []).reduce((s, e) => s + (e.accumulate_points?.points || 0), 0);
    await db.prepare("UPDATE pos_tabs SET loyalty_points_earned = ?, loyalty_note = NULL WHERE id = ?").bind(pts, tab.id).run();
    await db.prepare("UPDATE pos_customers SET points = COALESCE(points, 0) + ? WHERE id = ? AND is_example = 0").bind(pts, tab.customer_id).run();
    return pts;
  } catch (e) {
    console.error("loyalty accrue failed", e && e.message);
    await db.prepare("UPDATE pos_tabs SET loyalty_note = ? WHERE id = ?").bind(/already|accumulated/i.test(String(e && e.message)) ? "Points were already added" : "Points not added yet (will retry)", tab.id).run();
    return null;
  }
}

// ---------------- routes ----------------
export function registerPosGuestRoutes(route) {
  route("GET", "/api/pos/customers", "any", async ({ env, user, url }) => json(await searchCustomers(env, user, url.searchParams.get("q"))));
  route("POST", "/api/pos/customers", "any", async ({ env, user, request }) => json(await addMember(env, user, await readJson(request), { ip: clientIp(request) })));
  route("GET", "/api/pos/customers/:id", "any", async ({ env, user, params }) => json(await guestCard(env, user, params.id)));
  route("POST", "/api/pos/tabs/:id/customer", "any", async ({ env, user, params, request }) => json(await attachCustomer(env, user, params.id, await readJson(request), { ip: clientIp(request) })));
  route("GET", "/api/pos/alcohol", "admin", async ({ env, user }) => json(await alcoholLog(env, user)));
  route("PUT", "/api/pos/alcohol", "admin", async ({ env, user, request }) => json(await saveAlcoholLimits(env, user, await readJson(request), { ip: clientIp(request) })));
}

export { tabCadence, guestPace, typeForCategory, drinkTypes };
