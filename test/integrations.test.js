import { test } from "node:test";
import assert from "node:assert/strict";
import { makeDb } from "./d1-shim.js";
import { catalogIndex, mapOrdersToLines, mapScheduledShift, squareAuthorizeUrl, squareSyncAll } from "../src/integrations/square.js";
import { parseProfitAndLoss, parseBankSummary, buildBillPayload, xeroDate, xeroAuthorizeUrl, XERO_SCOPES_DEFAULT } from "../src/integrations/xero.js";
import { loadTokens } from "../src/integrations/tokens.js";
import { saveTokens } from "../src/integrations/tokens.js";
import { loadExampleData, exampleStatus } from "../src/exampleData.js";

const KEY = Buffer.from(new Uint8Array(32).fill(7)).toString("base64url");

test("Square orders + payments -> sales lines with employee attribution and buckets", () => {
  const catalog = catalogIndex([
    { type: "CATEGORY", id: "C1", category_data: { name: "Draft Beer" } },
    { type: "ITEM", id: "I1", item_data: { name: "House IPA", categories: [{ id: "C1" }], variations: [{ id: "V1" }] } }
  ]);
  const lines = mapOrdersToLines(
    [{ id: "O1", state: "COMPLETED", closed_at: "2026-11-21T03:30:00Z", line_items: [{ uid: "L1", catalog_object_id: "V1", quantity: "2", gross_sales_money: { amount: 1400 }, total_discount_money: { amount: 700 } }] },
     { id: "O2", state: "OPEN", line_items: [{ uid: "x" }] }],
    [{ order_id: "O1", team_member_id: "TM9" }], catalog
  );
  assert.equal(lines.length, 1);
  assert.deepEqual({ ...lines[0], closed_at: undefined }, {
    id: "O1:L1", order_id: "O1", business_date: "2026-11-20", closed_at: undefined, team_member_id: "TM9", item_name: "House IPA", variation_id: "V1",
    category_name: "Draft Beer", bucket: "beer", quantity: 2, gross_cents: 1400, discount_cents: 700, is_void: 0
  });
});

test("scheduled shift mapping skips deleted/unpublished", () => {
  assert.equal(mapScheduledShift({ id: "a", draft_shift_details: {} }), null);
  assert.equal(mapScheduledShift({ id: "a", published_shift_details: { is_deleted: true } }), null);
  assert.equal(mapScheduledShift({ id: "a", published_shift_details: { team_member_id: "T", start_at: "s", end_at: "e" } }).team_member_id, "T");
});

test("Square authorize URL uses sandbox host and read scopes (+write when enabled)", () => {
  const env = { SQUARE_MODE: "sandbox", SQUARE_CLIENT_ID: "sandbox-sq0idb-x", SQUARE_CLIENT_SECRET: "s", APP_BASE_URL: "https://app.test" };
  const u = new URL(squareAuthorizeUrl(env, "st"));
  assert.equal(u.host, "connect.squareupsandbox.com");
  assert.ok(u.searchParams.get("scope").includes("TIMECARDS_READ"));
  assert.ok(!u.searchParams.get("scope").includes("TIMECARDS_WRITE"));
  assert.ok(new URL(squareAuthorizeUrl({ ...env, SQUARE_SCHEDULE_WRITE: "1" }, "st")).searchParams.get("scope").includes("TIMECARDS_WRITE"));
  assert.throws(() => squareAuthorizeUrl({ SQUARE_MODE: "fixture" }, "s"), { status: 400 });
});

test("Square sync against a mocked sandbox stores encrypted tokens and real rows", async () => {
  const db = makeDb();
  const env = { DB: db, TOKEN_ENC_KEY: KEY, SQUARE_MODE: "sandbox", SQUARE_CLIENT_ID: "id", SQUARE_CLIENT_SECRET: "sec", APP_BASE_URL: "https://app.test" };
  await loadExampleData(db);
  await saveTokens(env, "square", { access_token: "EAAA-old", refresh_token: "r1", expires_at: new Date(Date.now() + 86400000).toISOString() }, {});
  const raw = await db.prepare("SELECT access_enc FROM oauth_tokens").first();
  assert.ok(!raw.access_enc.includes("EAAA"));
  const calls = [];
  const fake = async (url, init) => {
    const u = new URL(url); calls.push(`${init.method} ${u.pathname}`);
    const body = (o) => new Response(JSON.stringify(o), { status: 200 });
    if (u.pathname === "/oauth2/token") return body({ access_token: "EAAA-new", refresh_token: "r2", expires_at: new Date(Date.now() + 30 * 86400000).toISOString() });
    if (u.pathname === "/v2/team-members/search") return body({ team_members: [{ id: "TMX", given_name: "Real", family_name: "Person", status: "ACTIVE" }] });
    if (u.pathname.endsWith("/wage-setting")) return body({ wage_setting: { job_assignments: [{ job_title: "Bartender" }] } });
    if (u.pathname === "/v2/labor/scheduled-shifts/search") return body({ scheduled_shifts: [{ id: "SH1", published_shift_details: { team_member_id: "TMX", start_at: new Date(Date.now() + 86400000).toISOString(), end_at: new Date(Date.now() + 90000000).toISOString() } }] });
    if (u.pathname === "/v2/locations") return body({ locations: [{ id: "L1", status: "ACTIVE" }] });
    if (u.pathname === "/v2/catalog/list") return body({ objects: [] });
    if (u.pathname === "/v2/orders/search") return body({ orders: [{ id: "O1", state: "COMPLETED", closed_at: new Date().toISOString(), line_items: [{ uid: "1", name: "Shot", quantity: "1", gross_sales_money: { amount: 700 } }] }] });
    if (u.pathname === "/v2/payments") return body({ payments: [{ order_id: "O1", team_member_id: "TMX" }] });
    return new Response("{}", { status: 404 });
  };
  const r = await squareSyncAll(env, {}, fake);
  assert.deepEqual(r, { team: 1, shifts: 1, sales: 1 });
  assert.ok(calls.includes("POST /oauth2/token"), "token refreshed when expiring within 3 days");
  assert.equal((await loadTokens(env, "square")).access_token, "EAAA-new");
  const ex = await exampleStatus(db);
  assert.equal(ex.team_members + ex.shifts + ex.sales_lines, 0, "example Square rows replaced by real data");
});

test("Xero report parsing, dates, and bill payload", () => {
  const pnl = { Reports: [{ Rows: [
    { RowType: "Section", Title: "Income", Rows: [{ RowType: "Row", Cells: [{ Value: "Sales" }, { Value: "1000.00" }] }, { RowType: "SummaryRow", Cells: [{ Value: "Total Income" }, { Value: "1,000.00" }] }] },
    { RowType: "Section", Rows: [{ RowType: "Row", Cells: [{ Value: "Net Profit" }, { Value: "250.50" }] }] }
  ] }] };
  assert.deepEqual(parseProfitAndLoss(pnl), [{ label: "Total Income", value: 100000 }, { label: "Net Profit", value: 25050 }]);
  const bank = { Reports: [{ Rows: [{ RowType: "Section", Rows: [{ RowType: "Row", Cells: [{ Value: "Checking" }, { Value: "1" }, { Value: "2" }, { Value: "3" }, { Value: "4,218.00" }] }] }] }] };
  assert.deepEqual(parseBankSummary(bank), [{ account: "Checking", closing: 421800 }]);
  assert.equal(xeroDate("/Date(1764028800000+0000)/"), "2025-11-25");
  const p = buildBillPayload({ id: 7, invoice_date: "2026-11-18", invoice_number: "INV-1", file_name: "s.csv" },
    [{ sku: "1", description: "Wings", quantity: 2, unit_cost_cents: 9580 }], { contactName: "Sysco", accountCode: "500" });
  const inv = p.Invoices[0];
  assert.equal(inv.Type, "ACCPAY");
  assert.equal(inv.Status, "DRAFT");
  assert.equal(inv.DueDate, "2026-12-02");
  assert.deepEqual(inv.LineItems[0], { Description: "1 · Wings", Quantity: 2, UnitAmount: 95.8, AccountCode: "500" });
});

test("Xero authorize URL uses granular scopes", () => {
  const u = new URL(xeroAuthorizeUrl({ XERO_MODE: "live", XERO_CLIENT_ID: "x", XERO_CLIENT_SECRET: "y", APP_BASE_URL: "https://app.test" }, "st"));
  assert.equal(u.searchParams.get("redirect_uri"), "https://app.test/api/xero/callback");
  assert.equal(u.searchParams.get("scope"), XERO_SCOPES_DEFAULT);
  assert.ok(!XERO_SCOPES_DEFAULT.includes("accounting.transactions"));
});

test("example data loads with every row flagged is_example", async () => {
  const db = makeDb();
  const r = await loadExampleData(db, { now: new Date("2026-11-25T15:00:00Z") });
  assert.equal(r.team, 9);
  const nonExample = await db.prepare("SELECT (SELECT COUNT(*) FROM sales_lines WHERE is_example=0) + (SELECT COUNT(*) FROM uploads WHERE is_example=0) AS n").first();
  assert.equal(nonExample.n, 0);
});
