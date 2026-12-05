import { test } from "node:test";
import assert from "node:assert/strict";
import { makeDb } from "./d1-shim.js";
import worker from "../src/index.js";
import { createSession } from "../src/lib/auth.js";
import { generateVapidKeys, b64uEncode } from "../src/push.js";
import { squareSignature } from "../src/integrations/square-orders.js";
import {
  computeInterval, hourBand, recordDrinkOrder, sweepDueNudges, setRewardsOptIn, drinkPaces, loadExampleDrinks, LEVEL_WEIGHTS, GAP_MAX
} from "../src/drinks.js";

const ORIGIN = "https://app.test";
const MIN = 60000;
const T0 = Date.parse("2026-11-26T23:00:00Z");              // 6:00 pm Eastern: the "5 to 8 pm" band
const at = (min) => new Date(T0 + min * MIN).toISOString();
const CAT = new Map([
  ["V-ipa", { item: "IPA", category: "Draft Beer" }], ["V-pils", { item: "Pils", category: "Draft Beer" }], ["V-oldf", { item: "Old Fashioned", category: "Cocktails" }],
  ["V-cab", { item: "Cabernet", category: "Wine" }], ["V-burger", { item: "Burger", category: "Kitchen" }], ["V-soda", { item: "Soda", category: "Non-Alcoholic" }]
]);
const li = (uid, v, qty = 1) => ({ uid, catalog_object_id: v, name: v, quantity: String(qty) });
const order = (id, ticket, lines, min = 0, extra = {}) => ({ id, state: "OPEN", ticket_name: ticket, location_id: "L1", created_at: at(min), updated_at: at(min), line_items: lines, ...extra });
const SAM = { id: "TM-sam", name: "Sam Patel" };

async function setup(extra = {}) {
  const db = makeDb();
  const keys = await generateVapidKeys();
  const pushes = [];
  const env = {
    DB: db, ASSETS: { fetch: async () => new Response("asset") }, APP_BASE_URL: ORIGIN, VAPID_PUBLIC_KEY: keys.publicKey, VAPID_PRIVATE_KEY: keys.privateKey,
    PUSH_FETCH: async (url, init) => { pushes.push({ url, init }); return new Response(null, { status: 201 }); }, ...extra
  };
  const mk = async (email, name, role) => (await db.prepare("INSERT INTO users (email, name, role, password_hash, totp_enrolled_at) VALUES (?, ?, ?, 'x', datetime('now'))").bind(email, name, role).run()).meta.last_row_id;
  const ids = { admin: await mk("a@x.com", "Aaron", "admin"), sam: await mk("sam@x.com", "Sam Patel", "employee"), avery: await mk("av@x.com", "Avery Kim", "employee"), bar: await mk("bar@x.com", "Bea Bartender", "employee") };
  const grant = (id, g) => db.prepare("INSERT INTO user_groups (user_id, group_name) VALUES (?, ?)").bind(id, g).run();
  await grant(ids.sam, "server"); await grant(ids.avery, "server"); await grant(ids.bar, "bartender");
  await db.prepare("INSERT INTO team_members (id, name, job_title, status) VALUES ('TM-sam', 'Sam Patel', 'Server', 'ACTIVE')").run();
  await db.prepare("UPDATE users SET square_team_member_id = 'TM-sam' WHERE id = ?").bind(ids.sam).run();
  const tok = {};
  for (const [k, id] of Object.entries(ids)) tok[k] = await createSession(db, id);
  const call = async (who, method, path, payload, headers = {}) => {
    const res = await worker.fetch(new Request(ORIGIN + path, { method, headers: { origin: ORIGIN, "content-type": "application/json", ...(who ? { cookie: `gc_session=${tok[who]}` } : {}), ...headers }, body: payload === undefined ? undefined : typeof payload === "string" ? payload : JSON.stringify(payload) }), env);
    let body = null; try { body = await res.json(); } catch { /* none */ }
    return { status: res.status, body };
  };
  const ring = (o, opts = {}) => recordDrinkOrder(env, o, { catalog: CAT, server: SAM, now: T0 + 120 * MIN, ...opts });
  const nudges = async () => (await db.prepare("SELECT n.*, r.placed_at FROM drink_nudges n JOIN drink_rounds r ON r.id = n.round_id ORDER BY n.id").all()).results;
  const subscribeSam = async () => {
    const kp = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
    const pub = new Uint8Array(await crypto.subtle.exportKey("raw", kp.publicKey));
    const r = await call("sam", "POST", "/api/push/subscribe", { subscription: { endpoint: "https://fcm.googleapis.com/fcm/send/sam", keys: { p256dh: b64uEncode(pub), auth: b64uEncode(crypto.getRandomValues(new Uint8Array(16))) } } });
    assert.equal(r.status, 200);
  };
  return { db, env, ids, call, ring, nudges, pushes, subscribeSam };
}
const DEFAULT_CFG = { min_tab: 1, min_customer: 3, min_house: 8, lead_pct: 85 };

// ---------------------------------------------------------------- the learning rule
test("learning rule: the admin's estimate until a level has enough samples, then a weighted average, led by 85%", () => {
  assert.deepEqual(computeInterval({ defaultMin: 25 }, DEFAULT_CFG), { minutes: 25, source: "default", basis: [] });
  // house has 7 samples, needs 8: shown in the basis but not used
  const thin = computeInterval({ defaultMin: 25, house: { n: 7, mean: 10 } }, DEFAULT_CFG);
  assert.equal(thin.minutes, 25); assert.equal(thin.source, "default"); assert.deepEqual(thin.basis, [{ level: "house", n: 7, mean: 10, needs: 8, used: false }]);
  assert.equal(computeInterval({ defaultMin: 25, house: { n: 8, mean: 20 } }, DEFAULT_CFG).minutes, 17);                    // 20 * 0.85
  assert.equal(computeInterval({ defaultMin: 25, tab: { n: 1, mean: 18 } }, DEFAULT_CFG).minutes, 15.3);                     // one reorder on this tab is enough
  assert.deepEqual(LEVEL_WEIGHTS, { tab: 3, customer: 2, house: 1 });
  // tab 18 (w3), customer 12 (w2, n=3 ok), house 30 (w1): (54 + 24 + 30) / 6 = 18 -> 15.3
  assert.equal(computeInterval({ defaultMin: 25, tab: { n: 1, mean: 18 }, customer: { n: 3, mean: 12 }, house: { n: 20, mean: 30 } }, DEFAULT_CFG).minutes, 15.3);
  // customer with 2 samples (needs 3) is ignored: (54 + 32) / 4 = 21.5 -> 18.3
  const c2 = computeInterval({ defaultMin: 25, tab: { n: 1, mean: 18 }, customer: { n: 2, mean: 12 }, house: { n: 20, mean: 32 } }, DEFAULT_CFG);
  assert.equal(c2.minutes, 18.3); assert.deepEqual(c2.basis.map((b) => [b.level, b.used]), [["tab", true], ["customer", false], ["house", true]]);
  assert.equal(computeInterval({ defaultMin: 25, tab: { n: 5, mean: 2 } }, DEFAULT_CFG).minutes, 5);                         // never pings sooner than 5 minutes
  assert.equal(computeInterval({ defaultMin: 25, tab: { n: 5, mean: 500 } }, DEFAULT_CFG).minutes, 120);
});

test("time-of-day bands follow the bar's clock (Eastern), with after-midnight counted as late", () => {
  const z = "America/Detroit", d = (iso) => new Date(iso);
  assert.equal(hourBand(d("2026-11-26T19:00:00Z"), z), "day");      // 2 pm
  assert.equal(hourBand(d("2026-11-26T23:00:00Z"), z), "early");    // 6 pm
  assert.equal(hourBand(d("2026-11-27T02:00:00Z"), z), "evening");  // 9 pm
  assert.equal(hourBand(d("2026-11-27T04:30:00Z"), z), "late");     // 11:30 pm
  assert.equal(hourBand(d("2026-11-27T06:00:00Z"), z), "late");     // 1 am
});

// ---------------------------------------------------------------- rounds and nudges
test("a drink order makes one round and one pending nudge: ring-in + pour time + the type's estimate; food and unknown items are ignored", async () => {
  const { ring, nudges, db } = await setup();
  assert.equal(await ring(order("O0", "Cust 5", [li("a", "V-burger")])), null);                      // food only
  assert.equal(await ring(order("O0b", "Cust 5", [{ uid: "z", catalog_object_id: "V-unknown", name: "?" }])), null);
  const r = await ring(order("O1", "Cust 12 · Table 4", [li("a", "V-ipa", 2), li("b", "V-burger")]));
  assert.equal(r.pace.source, "default"); assert.equal(r.pace.minutes, 25);
  const [n] = await nudges();
  assert.equal(n.status, "pending"); assert.equal(n.tab_label, "Cust 12 · Table 4"); assert.equal(n.drink_type, "Pint"); assert.equal(n.server_team_member_id, "TM-sam");
  assert.equal(n.due_at, at(4 + 25));                                                                  // 4 min pour + 25 min Pint estimate
  assert.equal((await db.prepare("SELECT item_count FROM drink_rounds").first()).item_count, 2);
  // Square sends the same order again and again: still one round
  assert.equal(await ring(order("O1", "Cust 12 · Table 4", [li("a", "V-ipa", 2), li("b", "V-burger")])), null);
  assert.equal((await db.prepare("SELECT COUNT(*) n FROM drink_rounds").first()).n, 1);
  // the cocktail type has its own estimate (30)
  await ring(order("O2", "Cust 13", [li("a", "V-oldf")]));
  assert.equal((await nudges())[1].due_at, at(4 + 30));
});

test("a new round on the tab replaces the pending nudge, teaches the tab's pace, and the next nudge uses it", async () => {
  const { ring, nudges, db } = await setup();
  await ring(order("O1", "Cust 12", [li("a", "V-ipa")], 0));
  // 23 minutes later the guest orders again on the same open order (a new line item)
  const r2 = await ring({ ...order("O1", "Cust 12", [li("a", "V-ipa"), li("b", "V-ipa")], 0), updated_at: at(23) });
  assert.equal(r2.gap, 19);                                                                             // 23 min between ring-ins, minus 4 min pour
  const ns = await nudges();
  assert.deepEqual(ns.map((n) => n.status), ["skipped_new_round", "pending"]);                          // never two pending on one tab
  assert.equal(ns[1].interval_source, "learned"); assert.equal(ns[1].interval_min, 16.2);              // 19 * 0.85
  assert.equal(ns[1].due_at, at(23 + 4 + 16.2));
  assert.deepEqual(JSON.parse(ns[1].basis).map((b) => [b.level, b.n, b.used]), [["tab", 1, true], ["house", 1, false]]);   // the house has 1 sample so far: shown, not used
  // a different tab doesn't inherit it
  await ring(order("O9", "Cust 99", [li("a", "V-ipa")], 30));
  assert.equal((await nudges()).at(-1).interval_source, "default");
  assert.equal((await db.prepare("SELECT COUNT(*) n FROM drink_gaps").first()).n, 1);
});

test("gaps that are an add-on (under 3 min) or a new visit (over 2 hours) teach nothing", async () => {
  const { ring, db } = await setup();
  await ring(order("O1", "Cust 1", [li("a", "V-ipa")], 0));
  await ring({ ...order("O1", "Cust 1", [li("a", "V-ipa"), li("b", "V-ipa")], 0), updated_at: at(5) }, { now: T0 + 300 * MIN });   // 5 - 4 pour = 1 min
  await ring({ ...order("O1", "Cust 1", [li("a", "V-ipa"), li("b", "V-ipa"), li("c", "V-ipa")], 0), updated_at: at(5 + GAP_MAX + 10) }, { now: T0 + 300 * MIN });
  assert.equal((await db.prepare("SELECT COUNT(*) n FROM drink_gaps").first()).n, 0);
});

test("one nudge per tab: due nudges go to the server once, then the cap holds", async () => {
  const { ring, nudges, env, db, subscribeSam, pushes } = await setup();
  await subscribeSam();
  await ring(order("O1", "Cust 12 · Table 4", [li("a", "V-ipa")], 0));
  assert.deepEqual(await sweepDueNudges(env, { now: T0 + 20 * MIN }), { sent: 0, skipped: 0 });          // not due yet
  assert.deepEqual(await sweepDueNudges(env, { now: T0 + 30 * MIN }), { sent: 1, skipped: 0 });
  const [n] = await nudges();
  assert.equal(n.status, "sent"); assert.deepEqual([n.push_ok, n.push_total], [1, 1]);
  assert.equal(pushes.length, 1);
  assert.deepEqual(await sweepDueNudges(env, { now: T0 + 31 * MIN }), { sent: 0, skipped: 0 });          // never sent twice
  // the guest reorders after the nudge; the tab already had its one nudge, so this round gets none
  await ring({ ...order("O1", "Cust 12 · Table 4", [li("a", "V-ipa"), li("b", "V-ipa")], 0), updated_at: at(35) }, { now: T0 + 35 * MIN });
  assert.deepEqual((await nudges()).map((x) => x.status), ["sent", "skipped_cap"]);
  await sweepDueNudges(env, { now: T0 + 120 * MIN });
  assert.equal(pushes.length, 1);
  // a manager can raise the cap for the bar
  await db.prepare("INSERT INTO settings (key, value) VALUES ('drink_max_nudges', '2')").run();
  await ring({ ...order("O1", "Cust 12 · Table 4", [li("a", "V-ipa"), li("b", "V-ipa"), li("c", "V-ipa")], 0), updated_at: at(60) }, { now: T0 + 60 * MIN });
  assert.equal((await nudges()).at(-1).status, "pending");
});

test("a nudge is skipped if a newer round exists when it comes due, canceled orders stop it, stale ones expire, unlinked servers are noted", async () => {
  const { ring, nudges, env, db } = await setup();
  await ring(order("O1", "Cust 1", [li("a", "V-ipa")], 0));
  // a newer round for the tab shows up some other way than through ring-in (for instance an import): the guard at send time catches it
  await db.prepare("INSERT INTO drink_rounds (order_id, tab_key, tab_label, business_date, hour_band, placed_at, drink_type) SELECT 'X', tab_key, 'Cust 1', business_date, hour_band, ?, 'Pint' FROM drink_rounds LIMIT 1").bind(at(10)).run();
  await sweepDueNudges(env, { now: T0 + 31 * MIN });
  assert.equal((await nudges())[0].status, "skipped_new_round");
  // canceled order
  await ring(order("O2", "Cust 2", [li("a", "V-ipa")], 0));
  await ring({ ...order("O2", "Cust 2", [li("a", "V-ipa")], 0), state: "CANCELED" });
  assert.equal((await nudges()).find((n) => n.order_id === "O2").status, "skipped_canceled");
  // too late to be useful (swept 25 minutes after it was due)
  await ring(order("O3", "Cust 3", [li("a", "V-ipa")], 0));
  await sweepDueNudges(env, { now: T0 + 29 * MIN + 25 * MIN });
  assert.equal((await nudges()).find((n) => n.order_id === "O3").status, "expired");
  // server whose login isn't linked to a Square name, and an order with no server at all
  await ring(order("O4", "Cust 4", [li("a", "V-ipa")], 0), { server: { id: "TM-nobody", name: "Nobody" } });
  await ring(order("O5", "Cust 5", [li("a", "V-ipa")], 0), { server: null });
  await sweepDueNudges(env, { now: T0 + 31 * MIN });
  assert.deepEqual((await nudges()).filter((n) => ["O4", "O5"].includes(n.order_id)).map((n) => n.status), ["no_login", "no_login"]);
});

// ---------------------------------------------------------------- learning across visits and the house
test("rewards guests: their pace carries across visits only while opted in; leaving erases it", async () => {
  const { ring, nudges, env, db } = await setup();
  const guest = (id, ticket, lines, min, extra = {}) => order(id, ticket, lines, min, { customer_id: "CUST-A", ...extra });
  // NOT opted in: the customer id is never stored and nothing is learned about them
  await ring(guest("P1", "Cust 1", [li("a", "V-ipa")], 0));
  await ring({ ...guest("P1", "Cust 1", [li("a", "V-ipa"), li("b", "V-ipa")], 0), updated_at: at(20) });
  assert.equal((await db.prepare("SELECT COUNT(*) n FROM drink_rounds WHERE customer_key IS NOT NULL").first()).n, 0);
  assert.equal((await db.prepare("SELECT COUNT(*) n FROM drink_gaps WHERE customer_key IS NOT NULL").first()).n, 0);
  assert.equal(JSON.stringify((await db.prepare("SELECT * FROM drink_rounds").all()).results).includes("CUST-A"), false);
  // opted in: three gaps within one visit (the same tab, three reorders)
  await setRewardsOptIn(env, "CUST-A", true);
  await ring(guest("P2", "Cust 2", [li("a", "V-ipa")], 100), { now: T0 + 400 * MIN });
  for (let k = 1; k <= 3; k++) await ring({ ...guest("P2", "Cust 2", Array.from({ length: k + 1 }, (_, i) => li(`u${i}`, "V-ipa")), 100), updated_at: at(100 + k * 14) }, { now: T0 + 400 * MIN });
  assert.equal((await db.prepare("SELECT COUNT(*) n FROM drink_gaps WHERE customer_key = 'CUST-A'").first()).n, 3);
  // another night: a brand-new tab; the guest's own pace (3 samples of 10 min) now counts alongside the tab's (none)
  const next = guest("P3", "Cust 7", [li("a", "V-ipa")], 24 * 60 + 100);
  const r = await ring(next, { now: T0 + 2000 * MIN });
  assert.deepEqual(r.pace.basis.map((b) => [b.level, b.n, b.used]), [["customer", 3, true], ["house", 3, false]]);
  assert.equal(r.pace.minutes, 8.5);                                                                    // 10 * 0.85
  // opting out erases the learning and the link
  await setRewardsOptIn(env, "CUST-A", false);
  assert.equal((await db.prepare("SELECT COUNT(*) n FROM drink_gaps WHERE customer_key IS NOT NULL").first()).n, 0);
  assert.equal((await db.prepare("SELECT COUNT(*) n FROM drink_rounds WHERE customer_key IS NOT NULL").first()).n, 0);
  const after = await ring(guest("P4", "Cust 8", [li("a", "V-ipa")], 24 * 60 + 200), { now: T0 + 2000 * MIN });
  assert.equal(after.pace.source, "default");
});

test("house pace: the drink type at that time of day needs 8 samples before it replaces the estimate; thin slices fall back to the whole day", async () => {
  const { ring, db } = await setup();
  let seq = 5000;
  const gap = (type, band, v, n) => {
    for (let i = 0; i < n; i++) {
      const key = `h${++seq}`;
      const r = db.raw.prepare("INSERT INTO drink_rounds (order_id, tab_key, tab_label, business_date, hour_band, placed_at, drink_type) VALUES (?, ?, ?, '2026-11-20', ?, '2026-11-20T23:00:00Z', ?)").run(key, key, key, band, type);
      db.raw.prepare("INSERT INTO drink_gaps (round_id, tab_key, business_date, drink_type, hour_band, interval_min) VALUES (?, ?, '2026-11-20', ?, ?, ?)").run(r.lastInsertRowid, key, type, band, v);
    }
  };
  gap("Pint", "early", 20, 7);
  const seven = await ring(order("N1", "Cust 1", [li("a", "V-ipa")], 0));
  assert.equal(seven.pace.source, "default");
  gap("Pint", "early", 20, 1);
  const eight = await ring(order("N2", "Cust 2", [li("a", "V-ipa")], 0));
  assert.deepEqual([eight.pace.source, eight.pace.minutes], ["learned", 17]);
  // evening has only 3 samples; the whole-day pace for pints (11 samples averaging ~ 17.6) is used instead
  gap("Pint", "evening", 10, 3);
  const r = await ring(order("N3", "Cust 3", [li("a", "V-ipa")], 0), { now: T0 + 200 * MIN });
  assert.equal(r.pace.source, "learned");
  // cocktails have no data: still the estimate
  assert.equal((await ring(order("N4", "Cust 4", [li("a", "V-oldf")], 0))).pace.source, "default");
});

// ---------------------------------------------------------------- admin: drink types, categories, paces
test("managers set drink categories and estimates; bad input is explained; employees can't change anything", async () => {
  const { call, ring, nudges, db } = await setup();
  const cfg = (await call("admin", "GET", "/api/drinks/config")).body;
  assert.deepEqual(cfg.types.map((t) => [t.name, t.default_min]), [["Pint", 25], ["Cocktail", 30], ["Wine", 35], ["Flight", 40], ["Other drink", 20]]);
  assert.ok(cfg.known_categories.includes("Draft Beer"));
  assert.equal((await call("sam", "GET", "/api/drinks/config")).status, 403);
  assert.equal((await call("sam", "PUT", "/api/drinks/config", { types: [] })).status, 403);
  const put = (b) => call("admin", "PUT", "/api/drinks/config", b);
  assert.equal((await put({ types: [] })).status, 400);
  assert.match((await put({ types: [{ name: "A", categories: ["X"], default_min: 2 }] })).body.error, /between 5 and 120/);
  assert.match((await put({ types: [{ name: "A", categories: ["X"], default_min: 20 }, { name: "a", categories: [], default_min: 20 }] })).body.error, /two drink types/);
  assert.match((await put({ types: [{ name: "A", categories: ["X"], default_min: 20 }, { name: "B", categories: ["x"], default_min: 20 }] })).body.error, /in both A and B/);
  assert.match((await put({ settings: { lead_pct: 10 } })).body.error, /between 50 and 100/);
  const ok = await put({ settings: { pour_min: 6, lead_pct: 90, min_house: 12 }, types: [{ name: "Beer", categories: ["Draft Beer", "Cans"], default_min: 22 }, { name: "Cocktail", categories: ["Cocktails"], default_min: 28 }] });
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.body.settings, { enabled: 1, pour_min: 6, lead_pct: 90, min_tab: 1, min_customer: 3, min_house: 12, max_nudges: 1 });
  // wine is no longer a drink category, so it makes no round; beer uses the new estimate and pour time
  assert.equal(await ring(order("W", "Cust 1", [li("a", "V-cab")])), null);
  await ring(order("B", "Cust 2", [li("a", "V-ipa")]));
  assert.equal((await nudges())[0].due_at, at(6 + 22));
  assert.equal((await db.prepare("SELECT COUNT(*) n FROM security_audit WHERE action = 'drink_types'").first()).n, 1);
  // turning the timer off stops new rounds
  await put({ settings: { enabled: false } });
  assert.equal(await ring(order("B2", "Cust 3", [li("a", "V-ipa")])), null);
});

test("manager view of learned paces: per drink type and time of day, guests as counts only, no names or ids anywhere", async () => {
  const { call, ring, env, db } = await setup();
  await setRewardsOptIn(env, "CUST-SECRET-123", true);
  await ring(order("O1", "Cust 12 · Table 4", [li("a", "V-ipa")], 0, { customer_id: "CUST-SECRET-123", fulfillments: [{ pickup_details: { recipient: { display_name: "Pat Marlowe" } } }] }));
  await ring({ ...order("O1", "Cust 12 · Table 4", [li("a", "V-ipa"), li("b", "V-ipa")], 0, { customer_id: "CUST-SECRET-123" }), updated_at: at(24) });
  assert.equal((await call("sam", "GET", "/api/drinks/paces")).status, 403);
  const res = await call("admin", "GET", "/api/drinks/paces");
  assert.equal(res.status, 200);
  const p = res.body;
  assert.deepEqual(p.bands.map((b) => b.key), ["day", "early", "evening", "late"]);
  const pint = p.types.find((t) => t.name === "Pint");
  assert.equal(pint.default_min, 25); assert.equal(pint.bands.early.n, 1); assert.equal(pint.bands.early.source, "default");   // 1 sample < 8: still the estimate
  assert.deepEqual(p.guests, { opted_in: 1, with_learned_pace: 0, min_samples: 3 });
  assert.equal(p.recent.length, 2); assert.equal(p.recent[0].tab, "Cust 12 · Table 4");
  const text = JSON.stringify(p);
  for (const secret of ["CUST-SECRET-123", "Pat Marlowe"]) assert.equal(text.includes(secret), false, secret);
  assert.equal(JSON.stringify((await db.prepare("SELECT * FROM drink_rounds").all()).results).includes("Pat Marlowe"), false);
});

test("the scheduled (cron) job fires due nudges with nobody using the app", async () => {
  const realNow = Date.now; const pinned = Date.UTC(2026, 10, 26, 20, 30); const t0 = realNow();   // pinned to 3:30 pm ET: the pace depends on the hour band, so the real clock made this flaky
  Date.now = () => pinned + (realNow() - t0);
  try { await cronBody(); } finally { Date.now = realNow; }
});
async function cronBody() {
  const { env, ring, nudges, subscribeSam, pushes } = await setup();
  await subscribeSam();
  await ring(order("O1", "Cust 12", [li("a", "V-ipa")], 0), { now: Date.now() - 40 * MIN });   // rung in 40 minutes ago
  const waits = [];
  await worker.scheduled({ cron: "* * * * *" }, env, { waitUntil: (p) => waits.push(p) });
  await Promise.all(waits);
  assert.deepEqual((await nudges()).map((n) => n.status), ["sent"]);
  assert.equal(pushes.length, 1);
}

// ---------------------------------------------------------------- the server's phone
test("the server's check-in card: shows only their own sent nudges, Done removes it, managers can view any server, others are refused", async () => {
  // pinned to just after the sweep: the card only shows recent nudges, so the real clock made this fail after ~8 pm ET
  const realNow = Date.now; const t0 = realNow(); Date.now = () => T0 + 34 * MIN + (realNow() - t0);
  try { await checkinCardBody(); } finally { Date.now = realNow; }
});
async function checkinCardBody() {
  const { call, ring, env, ids, db } = await setup();
  await ring(order("O1", "Cust 12 · Table 4", [li("a", "V-ipa")], 0));
  await ring(order("O2", "Cust 20", [li("a", "V-oldf")], 0), { server: { id: "TM-other", name: "Other" } });
  await sweepDueNudges(env, { now: T0 + 33 * MIN });
  assert.deepEqual((await call("sam", "GET", "/api/my-checkins")).body.checkins.map((c) => [c.tab, c.drink_type]), [["Cust 12 · Table 4", "Pint"]]);
  assert.deepEqual((await call("avery", "GET", "/api/my-checkins")).body.checkins, []);                  // Avery isn't linked: nothing from Sam's tabs
  assert.equal((await call("bar", "GET", "/api/my-checkins")).status, 403);                               // not a server
  assert.equal((await call("avery", "GET", `/api/my-checkins?user=${ids.sam}`)).status, 403);
  assert.equal((await call("admin", "GET", `/api/my-checkins?user=${ids.sam}`)).body.checkins.length, 1);
  const id = (await db.prepare("SELECT id FROM drink_nudges WHERE status = 'sent'").first()).id;
  assert.equal((await call("avery", "POST", `/api/my-checkins/${id}/ack`, {})).status, 403);
  assert.equal((await call("sam", "POST", `/api/my-checkins/${id}/ack`, {})).status, 200);
  assert.deepEqual((await call("sam", "GET", "/api/my-checkins")).body.checkins, []);
  assert.equal((await call(null, "GET", "/api/my-checkins")).status, 401);
}

// ---------------------------------------------------------------- Square webhook and fixture mode
test("through Square's webhook: a signed order with drinks makes a round, an added drink on the same order makes the next, and due nudges fire", async () => {
  const KEY = "hook-key";
  const orders = {};
  const fake = async (method, path) => {
    if (path.startsWith("/v2/catalog/list")) return { objects: [
      { type: "CATEGORY", id: "C-b", category_data: { name: "Draft Beer" } }, { type: "CATEGORY", id: "C-k", category_data: { name: "Kitchen" } },
      { type: "ITEM", id: "I1", item_data: { name: "IPA", reporting_category: { id: "C-b" }, variations: [{ id: "V-ipa" }] } },
      { type: "ITEM", id: "I2", item_data: { name: "Burger", reporting_category: { id: "C-k" }, variations: [{ id: "V-burger" }] } }] };
    if (path.startsWith("/v2/orders/")) return { order: orders[decodeURIComponent(path.split("/").pop())] };
    if (path.startsWith("/v2/payments/")) return { payment: { team_member_id: "TM-sam" } };
    throw new Error("unexpected " + path);
  };
  const { env, call, db, subscribeSam } = await setup({ SQUARE_CALL: fake, SQUARE_WEBHOOK_SIGNATURE_KEY: KEY });
  await subscribeSam();
  const old = new Date(Date.now() - 40 * MIN).toISOString();
  orders.W1 = { id: "W1", state: "OPEN", version: 1, location_id: "L1", ticket_name: "Cust 31", created_at: old, updated_at: old, line_items: [li("a", "V-ipa"), li("b", "V-burger")], tenders: [{ payment_id: "P1" }] };
  const url = `${ORIGIN}/api/square/webhook`;
  const hook = async (type) => { const b = JSON.stringify({ type, data: { type: "order", id: "W1", object: {} } }); return call(null, "POST", "/api/square/webhook", b, { "x-square-hmacsha256-signature": await squareSignature(url, b, KEY) }); };
  assert.equal((await hook("order.created")).status, 200);
  assert.equal((await db.prepare("SELECT COUNT(*) n FROM kitchen_tickets").first()).n, 1);                 // the kitchen still gets its ticket
  const rounds = () => db.prepare("SELECT server_team_member_id s, drink_type t, item_count c FROM drink_rounds").all().then((r) => r.results.map((x) => ({ ...x })));
  assert.deepEqual(await rounds(), [{ s: "TM-sam", t: "Pint", c: 1 }]);
  // rung in 40 minutes ago, so the nudge (due at 29) came due and was sent by the webhook's own sweep
  assert.deepEqual(await db.prepare("SELECT status, push_ok FROM drink_nudges").first().then((r) => ({ ...r })), { status: "sent", push_ok: 1 });
  assert.equal((await hook("order.updated")).status, 200);                                                  // repeat: nothing new
  assert.equal((await rounds()).length, 1);
  orders.W1 = { ...orders.W1, version: 2, updated_at: new Date().toISOString(), line_items: [...orders.W1.line_items, li("c", "V-ipa")] };
  assert.equal((await hook("order.updated")).status, 200);
  assert.equal((await rounds()).length, 2);
  assert.deepEqual((await db.prepare("SELECT status FROM drink_nudges ORDER BY id").all()).results.map((r) => r.status), ["sent", "skipped_cap"]);   // that tab already had its one nudge
});

test("fixture mode: example tabs show every behavior, are labeled as examples, and disappear when Square is connected", async () => {
  // The example data depends on the time of day (pace learned per hour band), so pin the clock to 3:30 pm Eastern. It used to fail after about 5 pm.
  const realNow = Date.now; const pinned = Date.UTC(2026, 10, 26, 20, 30); const t0 = realNow();
  Date.now = () => pinned + (realNow() - t0);
  try { await fixtureModeBody(); } finally { Date.now = realNow; }
});
async function fixtureModeBody() {
  const { call, env, db, subscribeSam } = await setup();
  await subscribeSam();
  for (const [id, name] of [["EX-TM-sam", "Sam Patel"], ["EX-TM-avery", "Avery Kim"]]) await db.prepare("INSERT INTO team_members (id, name, job_title, status, is_example) VALUES (?, ?, 'Server', 'ACTIVE', 1)").bind(id, name).run();
  await db.prepare("UPDATE users SET square_team_member_id = 'EX-TM-sam' WHERE email = 'sam@x.com'").run();
  assert.equal((await call("admin", "POST", "/api/drinks/examples", {})).status, 200);
  const p = (await call("admin", "GET", "/api/drinks/paces")).body;
  assert.equal(p.example_present, true);
  const byTab = Object.fromEntries(p.recent.map((n) => [`${n.tab}|${n.status}`, n]));
  assert.ok(byTab["Cust 41 · Table 6|sent"], JSON.stringify(p.recent.map((n) => [n.tab, n.status])));     // due now, Sam is linked: sent
  assert.ok(byTab["Cust 42|pending"]);
  assert.ok(byTab["Cust 43 · Table 2|skipped_new_round"] && byTab["Cust 43 · Table 2|pending"]);
  assert.deepEqual(byTab["Cust 44|pending"].basis.map((b) => [b.level, b.used]), [["customer", true], ["house", true]]);   // the guest's own pace blends with the house
  assert.ok(p.recent.every((n) => n.example));
  assert.equal(p.guests.opted_in, 2); assert.equal(p.guests.with_learned_pace, 1);                        // one guest has enough samples, one doesn't
  assert.equal(p.types.find((t) => t.name === "Pint").bands.evening.source, "learned");
  assert.equal((await call("sam", "GET", "/api/my-checkins")).body.checkins.length, 1);                   // Sam sees the due one on his phone
  // connecting Square turns the examples off
  env.SQUARE_CALL = async () => ({});
  assert.equal((await call("admin", "POST", "/api/drinks/examples", {})).status, 409);
  delete env.SQUARE_CALL;
  assert.equal((await call("admin", "POST", "/api/drinks/examples", { action: "clear" })).status, 200);
  assert.equal((await db.prepare("SELECT COUNT(*) n FROM drink_rounds").first()).n, 0);
}
