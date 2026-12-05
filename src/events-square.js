// Event tickets <-> Square: hosted checkout (payment link tied to an order), payment confirmation, customers,
// loyalty points, refunds and the catalog taxes the owner can pick. Every call goes through call(method, path, body)
// from squareCallFor(), so tests inject a fake Square the same way the POS tests do (env.SQUARE_CALL).
import { HttpError } from "./lib/http.js";
import { squareCallFor } from "./integrations/square-orders.js";

const usd = (amount) => ({ amount, currency: "USD" });

export async function eventsSquareCall(env) {
  return squareCallFor(env); // null when Square isn't connected
}

export function friendlyEventSquareError(e, what = "checkout") {
  const msg = String((e && e.message) || e);
  if (/scope|permission|forbidden|unauthori[sz]ed|insufficient/i.test(msg)) {
    return new HttpError(503, `Online ticket sales aren't fully connected to Square yet (missing permission). Please try again later.`);
  }
  return new HttpError(502, `Square didn't answer the ${what}. Nothing was charged. Please try again in a moment.`);
}

/** The Square location to sell on: events setting, else the POS setting, else the first active location. */
export async function eventLocationId(env, call, getSetting) {
  const set = (await getSetting(env.DB, "events_location_id")) || (await getSetting(env.DB, "pos_location_id"));
  if (set) return set;
  const locs = await call("GET", "/v2/locations");
  const id = (locs.locations || []).find((l) => l.status === "ACTIVE")?.id;
  if (!id) throw new HttpError(502, "Square has no active location to sell tickets on.");
  return id;
}

/** Find the buyer in Square Customers by email, then phone; create them if new. Returns the customer id (or null on any trouble). */
export async function findOrCreateCustomer(call, buyer, { idempotencyKey } = {}) {
  const search = async (filter) => ((await call("POST", "/v2/customers/search", { limit: 1, query: { filter } })).customers || [])[0] || null;
  let c = await search({ email_address: { exact: buyer.email } });
  if (!c && buyer.phone_e164) c = await search({ phone_number: { exact: buyer.phone_e164 } });
  if (c) return c.id;
  const [given, ...rest] = buyer.name.split(/\s+/);
  const created = await call("POST", "/v2/customers", {
    idempotency_key: idempotencyKey || `evc-${buyer.email}`.slice(0, 45),
    given_name: given || buyer.name, family_name: rest.join(" ") || undefined,
    email_address: buyer.email, phone_number: buyer.phone_e164 || undefined,
    note: "Bought event tickets online (GravCap back office)"
  });
  return created.customer?.id || null;
}

/**
 * The CreatePaymentLink body. Ticket types are ad hoc line items; the owner's Square catalog taxes are ORDER-scope taxes
 * (so Square calculates them exactly as in the Dashboard); the ticket fee is one SUBTOTAL_PHASE service charge.
 */
export function paymentLinkBody({ order, event, items, cfg, locationId, customerId, redirectUrl, supportEmail }) {
  const taxes = (cfg.taxes || []).filter((t) => t.id).map((t, i) => ({ uid: `tax-${i}`, catalog_object_id: t.id, scope: "ORDER" }));
  const body = {
    idempotency_key: `evo-${order.public_id}`,
    description: `${event.title} tickets`,
    order: {
      location_id: locationId,
      reference_id: `EV-${order.id}`,
      ...(customerId ? { customer_id: customerId } : {}),
      line_items: items.map((it) => ({
        uid: `t-${it.ticket_type_id}`,
        name: `${it.name}: ${event.title}`.slice(0, 500),
        quantity: String(it.qty),
        base_price_money: usd(it.unit_cents),
        note: `Event ticket · ${event.starts_local.replace("T", " ")}`
      })),
      ...(taxes.length ? { taxes } : {}),
      ...(order.fee_cents > 0 ? {
        service_charges: [{ uid: "fee", name: cfg.fee_name || "Service fee", amount_money: usd(order.fee_cents), calculation_phase: "SUBTOTAL_PHASE", taxable: !!cfg.fee_taxable }]
      } : {}),
      pricing_options: { auto_apply_taxes: false, auto_apply_discounts: false },
      metadata: { gravcap_event_order: String(order.id), gravcap_event: String(event.id) }
    },
    checkout_options: {
      redirect_url: redirectUrl,
      ask_for_shipping_address: false,
      allow_tipping: false,
      ...(supportEmail ? { merchant_support_email: supportEmail } : {})
    },
    pre_populated_data: {
      buyer_email: order.buyer_email,
      ...(order.buyer_phone ? { buyer_phone_number: `+1${order.buyer_phone}` } : {})
    }
  };
  return body;
}

export async function createPaymentLink(call, body) {
  const r = await call("POST", "/v2/online-checkout/payment-links", body);
  const link = r.payment_link || {};
  if (!link.url || !link.order_id) throw new HttpError(502, "Square didn't return a checkout page.");
  return { id: link.id, url: link.url, order_id: link.order_id };
}

export async function deletePaymentLink(call, id) {
  if (!id) return;
  try { await call("DELETE", `/v2/online-checkout/payment-links/${encodeURIComponent(id)}`); } catch { /* already gone or paid: fine */ }
}

/**
 * Ask Square whether this order is paid. Never trusts a webhook body or the redirect: the order is re-read, and its
 * payment must be COMPLETED, belong to this order, and cover the order total.
 */
export async function squarePaidStatus(call, orderId) {
  const order = (await call("GET", `/v2/orders/${encodeURIComponent(orderId)}`)).order;
  if (!order) return { paid: false, state: "MISSING" };
  const total = order.total_money?.amount ?? null;
  const out = {
    paid: false, state: order.state, total_cents: total,
    tax_cents: order.total_tax_money?.amount ?? null, fee_cents: order.total_service_charge_money?.amount ?? null,
    customer_id: order.customer_id || null, payment_id: null
  };
  let paidSum = 0;
  for (const t of order.tenders || []) {
    const pid = t.payment_id || t.id;
    if (!pid) continue;
    let p;
    try { p = (await call("GET", `/v2/payments/${encodeURIComponent(pid)}`)).payment; } catch { continue; }
    if (!p || p.status !== "COMPLETED" || (p.order_id && p.order_id !== order.id)) continue;
    paidSum += p.amount_money?.amount || 0;
    out.payment_id = out.payment_id || p.id;
    if (p.customer_id && !out.customer_id) out.customer_id = p.customer_id;
  }
  out.paid = !!out.payment_id && total !== null && paidSum >= total && order.state !== "CANCELED";
  return out;
}

export async function refundPayment(call, { paymentId, amountCents, key, reason }) {
  const r = await call("POST", "/v2/refunds", {
    idempotency_key: key.slice(0, 45), payment_id: paymentId, amount_money: usd(amountCents), reason: String(reason || "Event ticket refund").slice(0, 192)
  });
  const refund = r.refund || {};
  if (!refund.id || ["REJECTED", "FAILED"].includes(refund.status)) throw new HttpError(502, `Square didn't make the refund${refund.status ? ` (${refund.status})` : ""}.`);
  return { id: refund.id, status: refund.status };
}

/** Points for this order on the buyer's loyalty account. Joins the program only when the buyer ticked the box. */
export async function loyaltyForOrder(call, { customerId, phoneE164, optIn, squareOrderId, locationId, key }) {
  if (!customerId) return "No Square customer, so no points.";
  let acct = ((await call("POST", "/v2/loyalty/accounts/search", { query: { customer_ids: [customerId] }, limit: 1 })).loyalty_accounts || [])[0];
  if (!acct && optIn && phoneE164) {
    const prog = (await call("GET", "/v2/loyalty/programs/main")).program;
    if (!prog?.id) return "Square has no loyalty program.";
    acct = (await call("POST", "/v2/loyalty/accounts", { idempotency_key: `evl-${customerId}`.slice(0, 45), loyalty_account: { program_id: prog.id, mapping: { phone_number: phoneE164 }, customer_id: customerId } })).loyalty_account;
  }
  if (!acct?.id) return "Not a rewards member.";
  const r = await call("POST", `/v2/loyalty/accounts/${encodeURIComponent(acct.id)}/accumulate`, { idempotency_key: key.slice(0, 45), location_id: locationId, accumulate_points: { order_id: squareOrderId } });
  const pts = (r.events || []).reduce((s, e) => s + (e.accumulate_points?.points || 0), 0);
  return pts ? `${pts} reward points added.` : "Rewards member (no points for this order).";
}

/** The taxes set up in the Square Dashboard, for the owner to pick which ones apply to tickets. */
export async function listSquareTaxes(call) {
  const out = [];
  let cursor = null;
  for (let page = 0; page < 5; page++) {
    const r = await call("GET", `/v2/catalog/list?types=TAX${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`);
    for (const o of r.objects || []) {
      if (o.is_deleted) continue;
      const d = o.tax_data || {};
      out.push({ id: o.id, name: d.name || "Tax", percentage: d.percentage || "0", enabled: d.enabled !== false, inclusion: d.inclusion_type || "ADDITIVE" });
    }
    cursor = r.cursor;
    if (!cursor) break;
  }
  return out;
}
