// Xero integration: OAuth 2.0 auth-code flow, tenant selection, reports, unpaid bills, and
// pushing uploaded supplier invoices as draft bills (Type ACCPAY).
import { saveTokens, loadTokens, needsRefresh, updateMeta } from "./tokens.js";
import { HttpError } from "../lib/http.js";

// Xero apps created on/after 2 Mar 2026 only accept granular scopes; accounting.transactions and
// accounting.reports.read are deprecated (removed for all apps 13 Sep 2027).
export const XERO_SCOPES_DEFAULT = [
  "openid", "profile", "email", "offline_access",
  "accounting.invoices", "accounting.contacts", "accounting.settings.read",
  "accounting.reports.profitandloss.read", "accounting.reports.banksummary.read"
].join(" ");

const AUTH_URL = "https://login.xero.com/identity/connect/authorize";
const TOKEN_URL = "https://identity.xero.com/connect/token";
const API = "https://api.xero.com";

export function xeroConfig(env) {
  const mode = (env.XERO_MODE || "fixture").toLowerCase(); // fixture | live
  const configured = !!(env.XERO_CLIENT_ID && env.XERO_CLIENT_SECRET) && mode === "live";
  return { mode, configured, redirectUri: `${env.APP_BASE_URL}/api/xero/callback`, scopes: env.XERO_SCOPES || XERO_SCOPES_DEFAULT };
}

export function xeroAuthorizeUrl(env, state) {
  const c = xeroConfig(env);
  if (!c.configured) throw new HttpError(400, "Xero app credentials are not set yet. See SETUP.md.");
  const u = new URL(AUTH_URL);
  u.searchParams.set("response_type", "code");
  u.searchParams.set("client_id", env.XERO_CLIENT_ID);
  u.searchParams.set("redirect_uri", c.redirectUri);
  u.searchParams.set("scope", c.scopes);
  u.searchParams.set("state", state);
  return u.toString();
}

async function tokenRequest(env, params, fetchImpl = fetch) {
  const res = await fetchImpl(TOKEN_URL, {
    method: "POST",
    headers: {
      authorization: "Basic " + btoa(`${env.XERO_CLIENT_ID}:${env.XERO_CLIENT_SECRET}`),
      "content-type": "application/x-www-form-urlencoded"
    },
    body: new URLSearchParams(params).toString()
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new HttpError(502, `Xero sign-in failed: ${data.error || res.status}`);
  return {
    access_token: data.access_token,
    refresh_token: data.refresh_token,
    expires_at: new Date(Date.now() + (data.expires_in || 1800) * 1000).toISOString()
  };
}

export async function xeroExchangeCode(env, code, fetchImpl = fetch) {
  const c = xeroConfig(env);
  const tokens = await tokenRequest(env, { grant_type: "authorization_code", code, redirect_uri: c.redirectUri }, fetchImpl);
  const res = await fetchImpl(`${API}/connections`, { headers: { authorization: `Bearer ${tokens.access_token}`, "content-type": "application/json" } });
  const conns = res.ok ? await res.json() : [];
  const tenants = conns.filter((t) => t.tenantType === "ORGANISATION").map((t) => ({ id: t.tenantId, name: t.tenantName }));
  await saveTokens(env, "xero", tokens, { tenants, tenant_id: tenants.length === 1 ? tenants[0].id : null });
  return tenants;
}

async function accessToken(env, fetchImpl) {
  const t = await loadTokens(env, "xero");
  if (!t) throw new HttpError(400, "Xero is not connected.");
  if (needsRefresh(t.expires_at) && t.refresh_token) {
    // Xero rotates refresh tokens: always save the new one.
    const fresh = await tokenRequest(env, { grant_type: "refresh_token", refresh_token: t.refresh_token }, fetchImpl);
    await saveTokens(env, "xero", fresh);
    return { token: fresh.access_token, meta: t.meta };
  }
  return { token: t.access_token, meta: t.meta };
}

export function xeroClient(env, fetchImpl = fetch) {
  return async function call(method, path, body, extraHeaders = {}) {
    const { token, meta } = await accessToken(env, fetchImpl);
    if (!meta.tenant_id) throw new HttpError(400, "Pick which Xero organisation to use in Settings.");
    const res = await fetchImpl(`${API}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`, "xero-tenant-id": meta.tenant_id,
        accept: "application/json", "content-type": "application/json", ...extraHeaders
      },
      body: body ? JSON.stringify(body) : undefined
    });
    const data = await res.json().catch(() => ({}));
    if (res.status === 401 && /insufficient_scope/i.test(res.headers.get("www-authenticate") || "")) {
      throw new HttpError(502, "Xero needs updated permissions. Reconnect Xero in Settings.");
    }
    if (!res.ok) throw new HttpError(502, `Xero API ${path}: ${data.Message || data.Detail || res.status}`);
    return data;
  };
}

export async function selectTenant(env, tenantId) {
  const t = await loadTokens(env, "xero");
  if (!t || !(t.meta.tenants || []).some((x) => x.id === tenantId)) throw new HttpError(400, "Unknown Xero organisation.");
  return updateMeta(env, "xero", { tenant_id: tenantId });
}

/** "/Date(1700000000000+0000)/" or ISO -> YYYY-MM-DD */
export function xeroDate(v) {
  if (!v) return null;
  const m = String(v).match(/\/Date\((\d+)/);
  if (m) return new Date(+m[1]).toISOString().slice(0, 10);
  return String(v).slice(0, 10);
}

function amountToCents(s) {
  const n = parseFloat(String(s ?? "").replace(/,/g, ""));
  return Number.isFinite(n) ? Math.round(n * 100) : 0;
}

/** Pull the summary rows (Total Income, Gross Profit, Net Profit, ...) out of a Xero P&L report. */
export function parseProfitAndLoss(report) {
  const out = [];
  const walk = (rows) => {
    for (const r of rows || []) {
      if (r.RowType === "SummaryRow" || (r.RowType === "Row" && /^(gross profit|net profit|net income)$/i.test(r.Cells?.[0]?.Value || ""))) {
        const label = r.Cells?.[0]?.Value;
        if (label) out.push({ label, value: amountToCents(r.Cells?.[1]?.Value) });
      }
      if (r.Rows) walk(r.Rows);
    }
  };
  walk(report?.Reports?.[0]?.Rows);
  return out;
}

export function parseBankSummary(report) {
  const rows = [];
  const walk = (list) => {
    for (const r of list || []) {
      if (r.RowType === "Row" && r.Cells?.length >= 5) rows.push({ account: r.Cells[0].Value, closing: amountToCents(r.Cells[4].Value) });
      if (r.Rows) walk(r.Rows);
    }
  };
  walk(report?.Reports?.[0]?.Rows);
  return rows;
}

export async function xeroSummary(env, { from, to, fetchImpl = fetch }) {
  const call = xeroClient(env, fetchImpl);
  const [pnl, bank, bills] = await Promise.all([
    call("GET", `/api.xro/2.0/Reports/ProfitAndLoss?fromDate=${from}&toDate=${to}`),
    call("GET", `/api.xro/2.0/Reports/BankSummary?fromDate=${from}&toDate=${to}`),
    call("GET", `/api.xro/2.0/Invoices?where=${encodeURIComponent('Type=="ACCPAY"')}&Statuses=DRAFT,SUBMITTED,AUTHORISED&order=DueDate&page=1`)
  ]);
  return {
    pnl: parseProfitAndLoss(pnl),
    bank: parseBankSummary(bank),
    bills: (bills.Invoices || []).map((i) => ({
      contact: i.Contact?.Name, number: i.InvoiceNumber, due: xeroDate(i.DueDateString || i.DueDate), status: i.Status,
      amount_due: Math.round((i.AmountDue ?? i.Total ?? 0) * 100)
    }))
  };
}

/** Build the Xero bill payload for an upload. Bills are created as DRAFT so the owner approves them in Xero. */
export function buildBillPayload(upload, lines, { contactName, accountCode, dueDays = 14 }) {
  const due = new Date(Date.parse(upload.invoice_date + "T00:00:00Z") + dueDays * 86400000).toISOString().slice(0, 10);
  return {
    Invoices: [{
      Type: "ACCPAY",
      Contact: { Name: contactName },
      Date: upload.invoice_date,
      DueDate: due,
      InvoiceNumber: upload.invoice_number || `GC-UPLOAD-${upload.id}`,
      Reference: `Gravcap upload #${upload.id} (${upload.file_name})`.slice(0, 255),
      Status: "DRAFT",
      LineAmountTypes: "Exclusive",
      LineItems: lines.map((l) => ({
        Description: [l.sku, l.description].filter(Boolean).join(" · ").slice(0, 4000),
        Quantity: l.quantity,
        UnitAmount: Math.round(l.unit_cost_cents) / 100,
        ...(accountCode ? { AccountCode: accountCode } : {})
      }))
    }]
  };
}

export async function pushBill(env, upload, lines, opts, fetchImpl = fetch) {
  const call = xeroClient(env, fetchImpl);
  const payload = buildBillPayload(upload, lines, opts);
  const data = await call("PUT", "/api.xro/2.0/Invoices", payload, { "Idempotency-Key": `gravcap-upload-${upload.id}` });
  const inv = data.Invoices?.[0];
  if (!inv?.InvoiceID) throw new HttpError(502, "Xero did not return a bill ID.");
  return inv.InvoiceID;
}
