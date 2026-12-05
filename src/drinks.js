// Drink check-in timer. A Square order with drinks becomes a "round" on a tab. Some minutes after the drink should have arrived
// (pour time + the interval below), the order's server gets ONE quiet nudge to ask if the table is ready for another.
//
// The interval starts as an admin-set estimate per drink type, and is replaced by what the bar actually sees:
//   tab      the gaps between this tab's own rounds (weight 3)
//   customer the same guest's gaps across visits, ONLY for guests who opted in to rewards (weight 2)
//   house    everyone's gaps for that drink type at that time of day (weight 1)
// A level counts only once it has its minimum number of samples; the answer is the weighted average of the levels that count.
// With no level counting, the admin's estimate is used as is.
import { HttpError, json, readJson } from "./lib/http.js";
import { dateInTz, DEFAULT_TZ } from "./lib/time.js";
import { writeAudit, clientIp } from "./lib/auth.js";
import { customerNumber, tableLabel, squareCallFor, loadCatalog } from "./integrations/square-orders.js";
import { pushToUsers } from "./push.js";
import { groupsOf } from "./recipes.js";
import { EX_TEAM } from "./fixtures.js";

const tz = (env) => env.BUSINESS_TZ || DEFAULT_TZ;
const MIN = 60000;
const STALE_NUDGE_MIN = 20;       // a nudge that is this late is no use any more
const CHECKIN_SHOW_MIN = 60;      // how long a sent nudge stays on the server's phone screen
export const GAP_MIN = 3, GAP_MAX = 120; // a reorder gap outside this range is an add-on or a new visit, not a pace
export const LEVEL_WEIGHTS = { tab: 3, customer: 2, house: 1 };
export const BANDS = [
  { key: "day", label: "Before 5 pm" }, { key: "early", label: "5 to 8 pm" }, { key: "evening", label: "8 to 11 pm" }, { key: "late", label: "11 pm and later" }
];

const iso = (ms) => new Date(ms).toISOString();
const round1 = (n) => Math.round(n * 10) / 10;

// ---------------- settings ----------------
const SETTING_DEFAULTS = { enabled: 1, pour_min: 4, lead_pct: 85, min_tab: 1, min_customer: 3, min_house: 8, max_nudges: 1 };
const SETTING_LIMITS = { pour_min: [0, 20], lead_pct: [50, 100], min_tab: [1, 10], min_customer: [1, 20], min_house: [3, 100], max_nudges: [1, 3] };

async function getSetting(db, key) {
  const r = await db.prepare("SELECT value FROM settings WHERE key = ?").bind(key).first();
  return r ? r.value : null;
}
async function putSetting(db, key, value) {
  await db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(key, String(value)).run();
}

export async function drinkSettings(db) {
  const rows = (await db.prepare("SELECT key, value FROM settings WHERE key LIKE 'drink_%'").all()).results;
  const m = Object.fromEntries(rows.map((r) => [r.key, r.value]));
  const out = {};
  for (const [k, d] of Object.entries(SETTING_DEFAULTS)) {
    const n = Number(m[`drink_${k}`]);
    out[k] = m[`drink_${k}`] !== undefined && Number.isFinite(n) ? n : d;
  }
  return out;
}

export async function drinkTypes(db) {
  return (await db.prepare("SELECT id, name, categories, default_min FROM drink_types ORDER BY sort, id").all()).results.map((t) => {
    let categories = [];
    try { categories = JSON.parse(t.categories); } catch { /* none */ }
    return { id: t.id, name: t.name, categories, default_min: t.default_min };
  });
}

const same = (a, b) => String(a || "").trim().toLowerCase() === String(b || "").trim().toLowerCase();
export function typeForCategory(types, category) {
  if (!category) return null;
  return types.find((t) => t.categories.some((c) => same(c, category))) || null;
}

// ---------------- time of day ----------------
export function hourBand(date, zone = DEFAULT_TZ) {
  const h = Number(new Intl.DateTimeFormat("en-US", { timeZone: zone, hour: "numeric", hourCycle: "h23" }).format(date));
  if (h < 5) return "late";
  if (h < 17) return "day";
  if (h < 20) return "early";
  if (h < 23) return "evening";
  return "late";
}
function businessDate(env, placedMs) {
  // a bar that closes after midnight still counts those orders toward the evening they belong to
  return dateInTz(new Date(placedMs - 5 * 3600000), tz(env));
}

// ---------------- the learning rule (pure) ----------------
/**
 * levels: { tab, customer, house } each `{ n, mean }` or null. cfg: { min_tab, min_customer, min_house, lead_pct }.
 * Returns { minutes, source: "default" | "learned", basis: [{ level, n, mean, needs, used }] }.
 */
export function computeInterval({ defaultMin, tab = null, customer = null, house = null }, cfg) {
  const needs = { tab: cfg.min_tab, customer: cfg.min_customer, house: cfg.min_house };
  const basis = [];
  let num = 0, den = 0;
  for (const [level, s] of [["tab", tab], ["customer", customer], ["house", house]]) {
    if (!s || !(s.n > 0)) continue;
    const used = s.n >= needs[level];
    basis.push({ level, n: s.n, mean: round1(s.mean), needs: needs[level], used });
    if (used) { num += LEVEL_WEIGHTS[level] * s.mean; den += LEVEL_WEIGHTS[level]; }
  }
  if (!den) return { minutes: defaultMin, source: "default", basis };
  // The gap measures when people reorder. Check in a little before that.
  const minutes = Math.min(120, Math.max(5, round1((num / den) * (cfg.lead_pct / 100))));
  return { minutes, source: "learned", basis };
}

async function stats(db, sql, binds) {
  const r = await db.prepare(`SELECT COUNT(*) AS n, AVG(interval_min) AS mean FROM (${sql})`).bind(...binds).first();
  return r && r.n > 0 ? { n: r.n, mean: r.mean } : null;
}
const tabStats = (db, tabKey, date) => stats(db, "SELECT interval_min FROM drink_gaps WHERE tab_key = ? AND business_date = ? ORDER BY id DESC LIMIT 20", [tabKey, date]);
const customerStats = (db, key) => (key ? stats(db, "SELECT interval_min FROM drink_gaps WHERE customer_key = ? ORDER BY id DESC LIMIT 40", [key]) : null);
/** House pace for this drink and time of day; if that slice is still thin, the whole-day pace for the drink. */
export async function houseStats(db, type, band, minN) {
  const slice = await stats(db, "SELECT interval_min FROM drink_gaps WHERE drink_type = ? AND hour_band = ? ORDER BY id DESC LIMIT 60", [type, band]);
  if (slice && slice.n >= minN) return slice;
  const all = await stats(db, "SELECT interval_min FROM drink_gaps WHERE drink_type = ? ORDER BY id DESC LIMIT 120", [type]);
  return all && all.n >= minN ? all : slice || all;
}

// ---------------- rewards opt-in ----------------
export async function isOptedIn(db, customerKey) {
  if (!customerKey) return false;
  return !!(await db.prepare("SELECT 1 x FROM rewards_optins WHERE customer_key = ? AND opted_out_at IS NULL").bind(String(customerKey)).first());
}

/** The rewards program calls this when a guest joins or leaves. Leaving erases what the timer learned about them. */
export async function setRewardsOptIn(env, customerKey, optedIn, { source = "rewards", isExample = false } = {}) {
  const db = env.DB, key = String(customerKey);
  if (optedIn) {
    await db.prepare(
      `INSERT INTO rewards_optins (customer_key, source, is_example) VALUES (?, ?, ?)
       ON CONFLICT(customer_key) DO UPDATE SET opted_out_at = NULL, opted_in_at = datetime('now'), source = excluded.source`
    ).bind(key, source, isExample ? 1 : 0).run();
  } else {
    await db.prepare("UPDATE rewards_optins SET opted_out_at = datetime('now') WHERE customer_key = ?").bind(key).run();
    await db.prepare("DELETE FROM drink_gaps WHERE customer_key = ?").bind(key).run();
    await db.prepare("UPDATE drink_rounds SET customer_key = NULL WHERE customer_key = ?").bind(key).run();
  }
}

// ---------------- recording rounds ----------------
function dominantType(items) {
  const tally = new Map();
  for (const i of items) tally.set(i.type.name, (tally.get(i.type.name) || 0) + i.qty);
  let best = null;
  for (const [name, q] of tally) if (!best || q > best[1]) best = [name, q];
  return items.find((i) => i.type.name === best[0]).type;
}

/**
 * Called for every Square order that comes in (webhook, polling, examples), next to the kitchen's own ingest.
 * Finds the drink items that are new on this order, makes a round, learns from the gap since the tab's last round, and schedules one nudge.
 */
export async function recordDrinkOrder(env, order, { catalog = new Map(), server = null, isExample = false, now = Date.now() } = {}) {
  const db = env.DB;
  const cfg = await drinkSettings(db);
  if (!cfg.enabled) return null;
  if (order.state === "CANCELED") {
    await db.prepare("UPDATE drink_nudges SET status = 'skipped_canceled', status_at = ? WHERE order_id = ? AND status = 'pending'").bind(iso(now), order.id).run();
    return { canceled: true };
  }
  const types = await drinkTypes(db);
  const items = [];
  (order.line_items || []).forEach((li, i) => {
    const c = catalog.get(li.catalog_object_id) || {};
    const type = typeForCategory(types, c.category || li.item_type_category);
    if (type) items.push({ uid: li.uid || `li-${i}`, type, qty: Math.max(1, Math.ceil(parseFloat(li.quantity || "1")) || 1) });
  });
  if (!items.length) return null;
  const seen = new Set((await db.prepare("SELECT uid FROM drink_round_items WHERE order_id = ?").bind(order.id).all()).results.map((r) => r.uid));
  const fresh = items.filter((i) => !seen.has(i.uid));
  if (!fresh.length) return null;

  const hadRound = !!(await db.prepare("SELECT 1 x FROM drink_rounds WHERE order_id = ? LIMIT 1").bind(order.id).first());
  const placedMs = Math.min(now, Date.parse((hadRound ? order.updated_at : order.created_at) || order.created_at) || now);
  const date = businessDate(env, placedMs);
  const band = hourBand(new Date(placedMs), tz(env));
  const optedKey = order.customer_id && (await isOptedIn(db, order.customer_id)) ? String(order.customer_id) : null;
  const cno = customerNumber(order.ticket_name), table = tableLabel(order.ticket_name, order);
  const tabKey = cno ? `c:${cno}` : table ? `t:${table.toUpperCase()}` : optedKey ? `g:${optedKey}` : `o:${order.id}`;
  const tabLabel = [cno ? `Cust ${cno}` : "", table || ""].filter(Boolean).join(" · ") || `Order ${String(order.id).slice(-4)}`;
  const type = dominantType(fresh);

  const ins = await db.prepare(
    `INSERT INTO drink_rounds (order_id, tab_key, tab_label, business_date, hour_band, placed_at, drink_type, item_count, server_team_member_id, server_name, customer_key, is_example)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(order.id, tabKey, tabLabel, date, band, iso(placedMs), type.name, fresh.reduce((n, i) => n + i.qty, 0), server?.id || null, server?.name || null, optedKey, isExample ? 1 : 0).run();
  const roundId = ins.meta.last_row_id;
  let claimed = 0;
  for (const i of fresh) {
    const r = await db.prepare("INSERT OR IGNORE INTO drink_round_items (order_id, uid, round_id) VALUES (?, ?, ?)").bind(order.id, i.uid, roundId).run();
    claimed += r.meta.changes;
  }
  if (!claimed) { await db.prepare("DELETE FROM drink_rounds WHERE id = ?").bind(roundId).run(); return null; } // a parallel webhook got there first

  // learn from the gap since this tab's previous round
  const prev = await db.prepare(
    "SELECT * FROM drink_rounds WHERE tab_key = ? AND business_date = ? AND id != ? AND placed_at <= ? ORDER BY placed_at DESC, id DESC LIMIT 1"
  ).bind(tabKey, date, roundId, iso(placedMs)).first();
  let gap = null;
  if (prev) {
    const interval = (placedMs - Date.parse(prev.placed_at)) / MIN - cfg.pour_min;
    if (interval >= GAP_MIN && interval <= GAP_MAX) {
      gap = round1(interval);
      await db.prepare("INSERT INTO drink_gaps (round_id, tab_key, business_date, drink_type, hour_band, interval_min, customer_key, is_example) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
        .bind(roundId, tabKey, date, prev.drink_type, prev.hour_band, gap, optedKey, isExample ? 1 : 0).run();
    }
  }

  // one nudge pending per tab: only the tab's newest round gets one, and it replaces any earlier pending nudge
  const later = await db.prepare("SELECT 1 x FROM drink_rounds WHERE tab_key = ? AND business_date = ? AND placed_at > ? LIMIT 1").bind(tabKey, date, iso(placedMs)).first();
  if (later) return { round_id: roundId, nudge_id: null, gap };
  await db.prepare("UPDATE drink_nudges SET status = 'skipped_new_round', status_at = ? WHERE tab_key = ? AND business_date = ? AND status = 'pending' AND round_id != ?")
    .bind(iso(now), tabKey, date, roundId).run();

  const sentCount = (await db.prepare("SELECT COUNT(*) n FROM drink_nudges WHERE tab_key = ? AND business_date = ? AND status IN ('sent','sending')").bind(tabKey, date).first()).n;
  const levels = {
    tab: await tabStats(db, tabKey, date), customer: await customerStats(db, optedKey), house: await houseStats(db, type.name, band, cfg.min_house)
  };
  const pace = computeInterval({ defaultMin: type.default_min, ...levels }, cfg);
  const dueMs = placedMs + (cfg.pour_min + pace.minutes) * MIN;
  const capped = sentCount >= cfg.max_nudges;
  const n = await db.prepare(
    `INSERT INTO drink_nudges (round_id, tab_key, business_date, order_id, tab_label, drink_type, server_team_member_id, server_name, due_at, interval_min, interval_source, basis, status, status_at, is_example)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(roundId, tabKey, date, order.id, tabLabel, type.name, server?.id || null, server?.name || null, iso(dueMs), pace.minutes, pace.source, JSON.stringify(pace.basis),
    capped ? "skipped_cap" : "pending", iso(now), isExample ? 1 : 0).run();
  return { round_id: roundId, nudge_id: n.meta.last_row_id, gap, pace, due_at: iso(dueMs) };
}

export async function dropDrinkExamples(db) {
  await db.prepare("DELETE FROM drink_rounds WHERE is_example = 1").run(); // gaps, items and nudges follow
  await db.prepare("DELETE FROM rewards_optins WHERE is_example = 1").run();
}

// ---------------- sending nudges ----------------
export async function sweepDueNudges(env, { now = Date.now() } = {}) {
  const db = env.DB;
  const out = { sent: 0, skipped: 0 };
  // Cheap check first: when nothing is due this is one read, so iPads polling every few seconds cost no writes.
  const work = await db.prepare("SELECT 1 x FROM drink_nudges WHERE (status = 'pending' AND due_at <= ?) OR (status = 'sending' AND status_at < ?) LIMIT 1").bind(iso(now), iso(now - 5 * MIN)).first();
  if (!work) return out;
  await db.prepare("UPDATE drink_nudges SET status = 'pending' WHERE status = 'sending' AND status_at < ?").bind(iso(now - 5 * MIN)).run();
  const cfg = await drinkSettings(db);
  const due = (await db.prepare(
    `SELECT n.*, r.placed_at AS round_placed_at FROM drink_nudges n JOIN drink_rounds r ON r.id = n.round_id
      WHERE n.status = 'pending' AND n.due_at <= ? ORDER BY n.due_at LIMIT 25`
  ).bind(iso(now)).all()).results;
  const finish = (id, status) => db.prepare("UPDATE drink_nudges SET status = ?, status_at = ? WHERE id = ?").bind(status, iso(now), id).run();
  for (const n of due) {
    const claim = await db.prepare("UPDATE drink_nudges SET status = 'sending', status_at = ? WHERE id = ? AND status = 'pending'").bind(iso(now), n.id).run();
    if (!claim.meta.changes) continue;
    if (!cfg.enabled) { await finish(n.id, "skipped_canceled"); out.skipped++; continue; }
    if (now - Date.parse(n.due_at) > STALE_NUDGE_MIN * MIN) { await finish(n.id, "expired"); out.skipped++; continue; }
    const newer = await db.prepare("SELECT 1 x FROM drink_rounds WHERE tab_key = ? AND business_date = ? AND placed_at > ? LIMIT 1").bind(n.tab_key, n.business_date, n.round_placed_at).first();
    if (newer) { await finish(n.id, "skipped_new_round"); out.skipped++; continue; }
    const already = (await db.prepare("SELECT COUNT(*) n FROM drink_nudges WHERE tab_key = ? AND business_date = ? AND status = 'sent'").bind(n.tab_key, n.business_date).first()).n;
    if (already >= cfg.max_nudges) { await finish(n.id, "skipped_cap"); out.skipped++; continue; }
    const user = n.server_team_member_id
      ? await db.prepare("SELECT id FROM users WHERE square_team_member_id = ? AND disabled = 0").bind(n.server_team_member_id).first() : null;
    if (!user) { await finish(n.id, "no_login"); out.skipped++; continue; }
    const ago = Math.max(1, Math.round((now - Date.parse(n.round_placed_at)) / MIN));
    const r = await pushToUsers(env, [user.id], {
      title: `Check on ${n.tab_label}`, body: `${n.drink_type} rung in ${ago} min ago. Ask if they're ready for another.`, url: "/my-tickets.html#checkins", tag: `drink-${n.id}`
    }, { kind: "drink_checkin", ttl: 20 * 60 });
    await db.prepare("UPDATE drink_nudges SET status = 'sent', status_at = ?, sent_at = ?, push_ok = ?, push_total = ? WHERE id = ?").bind(iso(now), iso(now), r.ok, r.total, n.id).run();
    out.sent++;
  }
  return out;
}

// ---------------- the server's phone: check-ins ----------------
async function viewer(env, user, forUserId) {
  const admin = user.role === "admin";
  if (forUserId !== undefined && forUserId !== null && forUserId !== "") {
    if (!admin && Number(forUserId) !== user.id) throw new HttpError(403, "You can only see your own check-ins.");
    const t = await env.DB.prepare("SELECT id, name, square_team_member_id FROM users WHERE id = ? AND disabled = 0").bind(Number(forUserId)).first();
    if (!t) throw new HttpError(404, "That person isn't here.");
    return t;
  }
  if (!admin && !(await groupsOf(env.DB, user.id)).includes("server")) throw new HttpError(403, "This is for servers. Ask a manager to add you to the Server group.");
  return user;
}

export async function myCheckins(env, user, { forUserId, now = Date.now() } = {}) {
  await sweepDueNudges(env, { now }).catch((e) => console.error("drink sweep failed", e && e.message));
  const target = await viewer(env, user, forUserId);
  const tm = target.square_team_member_id;
  if (!tm) return { checkins: [] };
  const rows = (await env.DB.prepare(
    `SELECT n.id, n.tab_label, n.drink_type, n.sent_at, r.placed_at FROM drink_nudges n JOIN drink_rounds r ON r.id = n.round_id
      WHERE n.server_team_member_id = ? AND n.status = 'sent' AND n.ack_at IS NULL AND n.sent_at >= ? ORDER BY n.sent_at DESC LIMIT 20`
  ).bind(tm, iso(now - CHECKIN_SHOW_MIN * MIN)).all()).results;
  return { checkins: rows.map((r) => ({ id: r.id, tab: r.tab_label, drink_type: r.drink_type, rung_at: r.placed_at, sent_at: r.sent_at })) };
}

export async function ackCheckin(env, user, id) {
  const n = await env.DB.prepare("SELECT id, server_team_member_id FROM drink_nudges WHERE id = ?").bind(Number(id)).first();
  if (!n) throw new HttpError(404, "That check-in isn't here.");
  if (user.role !== "admin" && (!user.square_team_member_id || user.square_team_member_id !== n.server_team_member_id)) throw new HttpError(403, "That check-in isn't yours.");
  await env.DB.prepare("UPDATE drink_nudges SET ack_at = datetime('now') WHERE id = ? AND ack_at IS NULL").bind(n.id).run();
  return { ok: true };
}

// ---------------- manager: settings ----------------
const EX_CATEGORIES = ["Draft Beer", "Cocktails", "Wine", "Flights", "Non-Alcoholic", "Kitchen"];

export async function drinkConfig(env) {
  const db = env.DB;
  const call = await squareCallFor(env);
  let known = EX_CATEGORIES;
  if (call) { try { known = (await loadCatalog(env, call)).categories; } catch { known = []; } }
  const types = await drinkTypes(db);
  const cats = [...new Set([...known, ...types.flatMap((t) => t.categories)])].sort((a, b) => a.localeCompare(b));
  return { settings: await drinkSettings(db), types, known_categories: cats, mode: call ? "live" : "fixture", defaults: SETTING_DEFAULTS, weights: LEVEL_WEIGHTS };
}

export async function saveDrinkConfig(env, admin, body, { ip } = {}) {
  const db = env.DB;
  if (body.settings && typeof body.settings === "object") {
    const next = {};
    for (const [k, v] of Object.entries(body.settings)) {
      if (!(k in SETTING_DEFAULTS)) continue;
      if (k === "enabled") { next.enabled = v ? 1 : 0; continue; }
      const n = Math.round(Number(v)), [lo, hi] = SETTING_LIMITS[k];
      if (!(n >= lo && n <= hi)) throw new HttpError(400, `${k.replace(/_/g, " ")} must be between ${lo} and ${hi}.`);
      next[k] = n;
    }
    for (const [k, v] of Object.entries(next)) await putSetting(db, `drink_${k}`, v);
  }
  if (body.types !== undefined) {
    if (!Array.isArray(body.types) || !body.types.length) throw new HttpError(400, "Keep at least one drink type.");
    if (body.types.length > 12) throw new HttpError(400, "That's a lot of drink types. Keep it to 12 or fewer.");
    const clean = [], names = new Set(), cats = new Map();
    for (const t of body.types) {
      const name = String(t.name || "").trim().slice(0, 40);
      if (!name) throw new HttpError(400, "Every drink type needs a name.");
      if (names.has(name.toLowerCase())) throw new HttpError(400, `There are two drink types named "${name}".`);
      names.add(name.toLowerCase());
      const mins = Math.round(Number(t.default_min));
      if (!(mins >= 5 && mins <= 120)) throw new HttpError(400, `${name}: the check-in estimate must be between 5 and 120 minutes.`);
      const categories = [...new Set((Array.isArray(t.categories) ? t.categories : []).map((c) => String(c).trim().slice(0, 60)).filter(Boolean))].slice(0, 40);
      for (const c of categories) {
        const k = c.toLowerCase();
        if (cats.has(k)) throw new HttpError(400, `"${c}" is in both ${cats.get(k)} and ${name}. A category can be in one drink type.`);
        cats.set(k, name);
      }
      clean.push({ name, categories, default_min: mins });
    }
    // rewrite in order; rounds keep the type name they were saved with
    await db.batch([db.prepare("DELETE FROM drink_types"), ...clean.map((t, i) => db.prepare("INSERT INTO drink_types (name, categories, default_min, sort) VALUES (?, ?, ?, ?)").bind(t.name, JSON.stringify(t.categories), t.default_min, i + 1))]);
    await writeAudit(db, { actor: admin, action: "drink_types", detail: clean.map((t) => `${t.name} ${t.default_min} min [${t.categories.join(", ")}]`).join("; ").slice(0, 900), ip });
  }
  return drinkConfig(env);
}

// ---------------- manager: learned paces ----------------
export async function drinkPaces(env, { now = Date.now() } = {}) {
  await sweepDueNudges(env, { now }).catch((e) => console.error("drink sweep failed", e && e.message));
  const db = env.DB;
  const cfg = await drinkSettings(db), types = await drinkTypes(db);
  const out = { settings: cfg, bands: BANDS, weights: LEVEL_WEIGHTS, types: [], guests: {}, nudges: {}, recent: [] };
  for (const t of types) {
    const row = { name: t.name, default_min: t.default_min, bands: {}, all: null };
    const all = await stats(db, "SELECT interval_min FROM drink_gaps WHERE drink_type = ? ORDER BY id DESC LIMIT 120", [t.name]);
    row.all = all ? { n: all.n, mean: round1(all.mean) } : { n: 0, mean: null };
    for (const b of BANDS) {
      const slice = await stats(db, "SELECT interval_min FROM drink_gaps WHERE drink_type = ? AND hour_band = ? ORDER BY id DESC LIMIT 60", [t.name, b.key]);
      const hs = await houseStats(db, t.name, b.key, cfg.min_house);
      const pace = computeInterval({ defaultMin: t.default_min, house: hs }, cfg);
      row.bands[b.key] = { n: slice ? slice.n : 0, mean: slice ? round1(slice.mean) : null, minutes: pace.minutes, source: pace.source, via: pace.source === "learned" ? (slice && slice.n >= cfg.min_house ? "band" : "all-day") : null };
    }
    out.types.push(row);
  }
  // guests: counts only. No names, no ids, no individual histories.
  const g = await db.prepare(
    `SELECT (SELECT COUNT(*) FROM rewards_optins WHERE opted_out_at IS NULL) AS opted_in,
            (SELECT COUNT(*) FROM (SELECT customer_key FROM drink_gaps WHERE customer_key IS NOT NULL GROUP BY customer_key HAVING COUNT(*) >= ?)) AS learned`
  ).bind(cfg.min_customer).first();
  out.guests = { opted_in: g.opted_in, with_learned_pace: g.learned, min_samples: cfg.min_customer };
  const since = iso(now - 7 * 24 * 3600000);
  const counts = (await db.prepare("SELECT status, COUNT(*) n FROM drink_nudges WHERE due_at >= ? GROUP BY status").bind(since).all()).results;
  out.nudges = Object.fromEntries(counts.map((c) => [c.status, c.n]));
  out.tabs_seen = (await db.prepare("SELECT COUNT(DISTINCT tab_key || business_date) n FROM drink_rounds WHERE placed_at >= ?").bind(since).first()).n;
  out.gaps_total = (await db.prepare("SELECT COUNT(*) n FROM drink_gaps").first()).n;
  out.recent = (await db.prepare("SELECT * FROM drink_nudges ORDER BY due_at DESC, id DESC LIMIT 25").all()).results.map((n) => {
    let basis = []; try { basis = JSON.parse(n.basis); } catch { /* none */ }
    return {
      id: n.id, tab: n.tab_label, server: n.server_name, drink_type: n.drink_type, due_at: n.due_at, sent_at: n.sent_at, status: n.status, minutes: n.interval_min,
      source: n.interval_source, basis, push_ok: n.push_ok, push_total: n.push_total, acked: !!n.ack_at, example: !!n.is_example
    };
  });
  out.example_present = !!(await db.prepare("SELECT 1 x FROM drink_rounds WHERE is_example = 1 LIMIT 1").first());
  return out;
}

// ---------------- example tabs (fixture mode only) ----------------
const EX_DRINKS = {
  "EX-D-ipa": { item: "House IPA (16 oz Pint)", category: "Draft Beer" }, "EX-D-pils": { item: "Gravel Pils (16 oz Pint)", category: "Draft Beer" },
  "EX-D-oldf": { item: "Oak & Gravel Old Fashioned", category: "Cocktails" }, "EX-D-marg": { item: "Smoked Margarita", category: "Cocktails" },
  "EX-D-cab": { item: "House Cabernet (Glass)", category: "Wine" }, "EX-D-flight": { item: "Brewer's Flight (4 pours)", category: "Flights" }
};
const exCatalog = () => new Map(Object.entries(EX_DRINKS));
const exLine = (n, id, qty = 1) => ({ uid: `li-${n}`, catalog_object_id: id, name: EX_DRINKS[id].item, quantity: String(qty) });
const exServer = (id) => { const t = EX_TEAM.find((m) => m.id === id); return { id, name: t ? t.name : id }; };

async function exampleHistory(env, now) {
  // About a week of made-up tabs so the learned paces have something to show. Deterministic, so screenshots repeat.
  const db = env.DB;
  let seed = 7;
  const rnd = () => { seed = (seed * 48271) % 2147483647; return seed / 2147483647; };
  const plan = [ // [type, band, hour (local), typical interval, spread, tabs]
    ["Pint", "day", 14, 28, 6, 8], ["Pint", "early", 18, 24, 5, 12], ["Pint", "evening", 21, 21, 4, 14], ["Pint", "late", 23, 17, 3, 9],
    ["Cocktail", "early", 18, 33, 6, 9], ["Cocktail", "evening", 21, 29, 5, 10], ["Wine", "early", 18, 41, 7, 8], ["Wine", "evening", 20, 38, 6, 3]
  ];
  let tab = 900;
  for (const [type, band, hour, mean, spread, tabs] of plan) {
    for (let i = 0; i < tabs; i++) {
      const dayAgo = 1 + Math.floor(rnd() * 6);
      const d = new Date(now - dayAgo * 86400000);
      d.setUTCHours(hour + 5, Math.floor(rnd() * 50), 0, 0);
      const t1 = d.getTime(), interval = Math.max(6, mean + (rnd() - 0.5) * 2 * spread);
      const t2 = t1 + (interval + 4) * MIN;
      tab++;
      const date = businessDate(env, t1);
      for (const [k, ms] of [[1, t1], [2, t2]]) {
        const r = await db.prepare(
          `INSERT INTO drink_rounds (order_id, tab_key, tab_label, business_date, hour_band, placed_at, drink_type, item_count, server_name, is_example) VALUES (?, ?, ?, ?, ?, ?, ?, 1, 'Example', 1)`
        ).bind(`EX-HIST-${tab}-${k}`, `c:${tab}`, `Cust ${tab}`, date, band, iso(ms), type).run();
        if (k === 2) await db.prepare("INSERT INTO drink_gaps (round_id, tab_key, business_date, drink_type, hour_band, interval_min, is_example) VALUES (?, ?, ?, ?, ?, ?, 1)")
          .bind(r.meta.last_row_id, `c:${tab}`, date, type, band, round1(interval)).run();
      }
    }
  }
  // an opted-in example guest with a quick pace over four visits, and one with only two data points (below the minimum)
  await setRewardsOptIn(env, "EX-CUST-fast", true, { source: "example", isExample: true });
  await setRewardsOptIn(env, "EX-CUST-new", true, { source: "example", isExample: true });
  for (const [key, n, mean] of [["EX-CUST-fast", 4, 14], ["EX-CUST-new", 2, 30]]) {
    for (let i = 0; i < n; i++) {
      const t = now - (i + 1) * 5 * 86400000;
      const date = businessDate(env, t);
      const r = await db.prepare(`INSERT INTO drink_rounds (order_id, tab_key, tab_label, business_date, hour_band, placed_at, drink_type, item_count, server_name, customer_key, is_example) VALUES (?, ?, ?, ?, 'evening', ?, 'Wine', 1, 'Example', ?, 1)`)
        .bind(`EX-GUEST-${key}-${i}`, `g:${key}-${i}`, "Rewards guest", date, iso(t), key).run();
      await db.prepare("INSERT INTO drink_gaps (round_id, tab_key, business_date, drink_type, hour_band, interval_min, customer_key, is_example) VALUES (?, ?, ?, 'Wine', 'evening', ?, ?, 1)")
        .bind(r.meta.last_row_id, `g:${key}-${i}`, date, mean + (i % 2 ? 1.5 : -1.5), key).run();
    }
  }
}

/** Replace the example drink tabs with a fixed set that shows each behaviour: due now, waiting, replaced by a reorder, and a guest's own pace. */
export async function loadExampleDrinks(env, { now = Date.now() } = {}) {
  const db = env.DB;
  await dropDrinkExamples(db);
  await exampleHistory(env, now);
  const stamp = String(now).slice(-6), cat = exCatalog();
  const mk = (id, ticket, ageMin, lines, extra = {}) => ({
    id: `EX-DRK-${stamp}-${id}`, state: "OPEN", ticket_name: ticket, location_id: "EX-LOC", created_at: iso(now - ageMin * MIN), updated_at: iso(now - ageMin * MIN), line_items: lines, ...extra
  });
  const ring = (order, server) => recordDrinkOrder(env, order, { catalog: cat, server: exServer(server), isExample: true, now });
  // A: a pint on Cust 41 rung in long enough ago that the nudge is due now
  await ring(mk("A", "Cust 41 · Table 6", 29, [exLine(0, "EX-D-ipa", 2)]), "EX-TM-sam");
  // B: a cocktail just rung in on Cust 42: nudge waiting
  await ring(mk("B", "Cust 42", 9, [exLine(0, "EX-D-oldf")]), "EX-TM-avery");
  // C: Cust 43 ordered a pint 44 minutes ago and added another at 21 minutes: the first nudge is replaced, the second uses this tab's own pace
  const c = mk("C", "Cust 43 · Table 2", 44, [exLine(0, "EX-D-pils")]);
  await ring(c, "EX-TM-sam");
  c.line_items = [...c.line_items, exLine(1, "EX-D-pils")]; c.updated_at = iso(now - 21 * MIN);
  await ring(c, "EX-TM-sam");
  // D: a rewards guest who opted in; her own pace from past visits sets the timer
  await ring(mk("D", "Cust 44", 6, [exLine(0, "EX-D-cab")], { customer_id: "EX-CUST-fast" }), "EX-TM-avery");
  await sweepDueNudges(env, { now });
  return { ok: true };
}

export async function addExampleDrink(env, { now = Date.now(), minutesAgo = 0 } = {}) {
  const n = (await env.DB.prepare("SELECT COUNT(*) n FROM drink_rounds WHERE is_example = 1 AND order_id LIKE 'EX-NEW-%'").first()).n;
  const pick = ["EX-D-ipa", "EX-D-marg", "EX-D-cab", "EX-D-pils", "EX-D-flight"][n % 5];
  const order = { id: `EX-NEW-${now}`, state: "OPEN", ticket_name: `Cust ${70 + n}`, location_id: "EX-LOC", created_at: iso(now - minutesAgo * MIN), updated_at: iso(now - minutesAgo * MIN), line_items: [exLine(0, pick)] };
  const r = await recordDrinkOrder(env, order, { catalog: exCatalog(), server: exServer("EX-TM-sam"), isExample: true, now });
  return { ok: true, due_at: r?.due_at || null };
}

// ---------------- routes ----------------
export function registerDrinkRoutes(route) {
  route("GET", "/api/drinks/config", "admin", async ({ env }) => json(await drinkConfig(env)));
  route("PUT", "/api/drinks/config", "admin", async ({ env, user, request }) => json(await saveDrinkConfig(env, user, await readJson(request), { ip: clientIp(request) })));
  route("GET", "/api/drinks/paces", "admin", async ({ env }) => json(await drinkPaces(env)));
  route("POST", "/api/drinks/examples", "admin", async ({ env, request }) => {
    const b = await readJson(request);
    if (await squareCallFor(env)) throw new HttpError(409, "Square is connected, so example drink tabs are turned off.");
    if (b.action === "clear") { await dropDrinkExamples(env.DB); return json({ ok: true }); }
    if (b.action === "add") return json(await addExampleDrink(env, { minutesAgo: Math.min(60, Math.max(0, Number(b.minutes_ago) || 0)) }));
    return json(await loadExampleDrinks(env));
  });
  route("GET", "/api/my-checkins", "any", async ({ env, user, url }) => json(await myCheckins(env, user, { forUserId: url.searchParams.get("user") })));
  route("POST", "/api/my-checkins/:id/ack", "any", async ({ env, user, params }) => json(await ackCheckin(env, user, params.id)));
}

// ---------------- the guest's usual pace, shown on a tab (same history the timer learns from) ----------------
/**
 * A rewards guest's usual pace across past visits: the customer level of this timer (drink_gaps.customer_key) plus how many
 * drinks they usually have per visit (drink_rounds.customer_key, one business date = one visit). Tonight is left out.
 */
export async function guestPace(env, customerKey, { now = Date.now() } = {}) {
  if (!customerKey) return null;
  const db = env.DB, cfg = await drinkSettings(db);
  const today = businessDate(env, now);
  const g = await stats(db, "SELECT interval_min FROM drink_gaps WHERE customer_key = ? AND business_date != ? ORDER BY id DESC LIMIT 40", [String(customerKey), today]);
  const visits = (await db.prepare(
    "SELECT business_date, SUM(item_count) n FROM drink_rounds WHERE customer_key = ? AND business_date != ? GROUP BY business_date ORDER BY business_date DESC LIMIT 20"
  ).bind(String(customerKey), today).all()).results;
  const counts = visits.map((v) => v.n).sort((a, b) => a - b);
  const usual = counts.length ? counts[Math.floor((counts.length - 1) / 2)] : null; // median: one big night doesn't move it
  const minutes = g ? Math.round(g.mean + cfg.pour_min) : null; // rung-in to rung-in, the way a server thinks of it
  const learned = !!(g && g.n >= cfg.min_customer);
  let text;
  if (!visits.length) text = "First visit we know of. Using the house pace.";
  else if (!learned) text = `${visits.length} past visit${visits.length === 1 ? "" : "s"}: still learning their pace${usual ? `, usually ${usual} drink${usual === 1 ? "" : "s"}` : ""}`;
  else text = `1 drink / ~${minutes} min, usually ${usual} per visit`;
  return { visits: visits.length, usual_drinks: usual, minutes, gap_mean: g ? round1(g.mean) : null, samples: g ? g.n : 0, needs: cfg.min_customer, learned, last_visit: visits[0]?.business_date || null, text };
}

/**
 * Where a tab stands tonight for the "Check on guest" timer: drinks so far, the pending/sent nudge from this timer, and flags
 * when tonight runs faster than the guest's usual pace or past their usual count. orderId is the tab's Square order.
 */
export async function tabCadence(env, { orderId, customerKey = null, pace = undefined, now = Date.now() } = {}) {
  const db = env.DB;
  const rounds = (await db.prepare("SELECT id, placed_at, item_count, drink_type FROM drink_rounds WHERE order_id = ? ORDER BY placed_at").bind(orderId).all()).results;
  const g = pace === undefined ? await guestPace(env, customerKey, { now }) : pace;
  const out = { drinks: 0, rounds: rounds.length, last_at: null, since_min: null, due_at: null, due_in_min: null, status: "none", interval_min: null, source: null, guest: g, flags: [] };
  if (!rounds.length) return out;
  const cfg = await drinkSettings(db);
  out.drinks = rounds.reduce((n, r) => n + r.item_count, 0);
  out.last_at = rounds[rounds.length - 1].placed_at;
  out.since_min = Math.max(0, Math.round((now - Date.parse(out.last_at)) / MIN));
  const n = await db.prepare(
    "SELECT * FROM drink_nudges WHERE order_id = ? AND status IN ('pending','sending','sent') ORDER BY id DESC LIMIT 1"
  ).bind(orderId).first();
  if (n) {
    out.due_at = n.due_at; out.interval_min = n.interval_min; out.source = n.interval_source;
    let basis = []; try { basis = JSON.parse(n.basis); } catch { /* none */ }
    out.uses_guest = basis.some((b) => b.level === "customer" && b.used);
    out.due_in_min = Math.round((Date.parse(n.due_at) - now) / MIN);
    out.status = n.status === "sent" && n.ack_at ? "checked" : out.due_in_min <= 0 ? "due" : out.due_in_min <= 5 ? "soon" : "waiting";
    out.nudge_id = n.id;
  }
  // tonight vs their norm
  const tonight = (await db.prepare(`SELECT interval_min FROM drink_gaps WHERE round_id IN (SELECT id FROM drink_rounds WHERE order_id = ?)`).bind(orderId).all()).results.map((r) => r.interval_min);
  if (tonight.length) out.tonight_min = Math.round(tonight.reduce((s, x) => s + x, 0) / tonight.length + cfg.pour_min);
  if (g && g.learned && tonight.length && out.tonight_min < g.minutes * 0.75) out.flags.push({ kind: "faster", text: `Faster than usual: ~${out.tonight_min} min between drinks tonight (usually ~${g.minutes})` });
  if (g && g.usual_drinks && out.drinks > g.usual_drinks) out.flags.push({ kind: "count", text: `Past their usual ${g.usual_drinks} drinks (${out.drinks} tonight)` });
  else if (g && g.usual_drinks && out.drinks === g.usual_drinks) out.flags.push({ kind: "count_at", text: `At their usual ${g.usual_drinks} drinks` });
  return out;
}
