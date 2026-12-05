// Event tickets: pure helpers (no database, no Square) so they are easy to test.
// Pricing estimate, ticket codes, event input validation, slugs and availability math.
import { HttpError } from "./lib/http.js";
import { zonedToUtcIso, DEFAULT_TZ } from "./lib/time.js";

// ---------------- mode ----------------
/** EVENT_TICKETS: "0" (default, off) | "sample" (fake events, simulated checkout, no Square) | "1" (live through Square). */
export function eventsMode(env) {
  const v = String(env.EVENT_TICKETS ?? "0").trim().toLowerCase();
  if (v === "1" || v === "live") return "live";
  if (v === "sample") return "sample";
  return "off";
}

// ---------------- money ----------------
export function dollarsToCents(v, name = "Price") {
  if (typeof v === "number" && Number.isInteger(v) && v >= 0 && v < 10_000_000) return v;
  const s = String(v ?? "").replace(/[$,\s]/g, "");
  if (!/^\d{1,6}(\.\d{1,2})?$/.test(s)) throw new HttpError(400, `${name} must be a dollar amount like 15 or 12.50.`);
  return Math.round(parseFloat(s) * 100);
}

/**
 * Our estimate of what Square will charge. Square is the final word (its total replaces ours once paid), but these
 * are the same rules: the fee is one order-level service charge (per paid ticket + a percent of the ticket subtotal),
 * and each selected Square tax applies to the tickets (plus the fee when the fee is taxable).
 * lines: [{ price_cents, qty }]; cfg: { fee_per_ticket_cents, fee_pct, fee_taxable, taxes: [{ percentage }] }
 */
export function computeTotals(lines, cfg = {}) {
  const subtotal = lines.reduce((s, l) => s + l.price_cents * l.qty, 0);
  const paidQty = lines.reduce((s, l) => s + (l.price_cents > 0 ? l.qty : 0), 0);
  let fee = 0;
  if (subtotal > 0) {
    fee = paidQty * (Number(cfg.fee_per_ticket_cents) || 0) + Math.round(subtotal * (Number(cfg.fee_pct) || 0) / 100);
  }
  const base = subtotal + (cfg.fee_taxable ? fee : 0);
  const tax = subtotal > 0 ? (cfg.taxes || []).reduce((s, t) => s + Math.round(base * (parseFloat(t.percentage) || 0) / 100), 0) : 0;
  return { subtotal_cents: subtotal, fee_cents: fee, tax_cents: tax, total_cents: subtotal + fee + tax, qty: lines.reduce((s, l) => s + l.qty, 0) };
}

// ---------------- ticket codes ----------------
const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
export const QR_PREFIX = "GRAVCAP-T:";

/** 10 random Crockford base32 characters (50 bits). */
export function newTicketCode(rand = crypto.getRandomValues.bind(crypto)) {
  const b = rand(new Uint8Array(10));
  let s = "";
  for (let i = 0; i < 10; i++) s += CROCKFORD[b[i] & 31];
  return s;
}
export const formatCode = (c) => `${c.slice(0, 5)}-${c.slice(5)}`;

/** Whatever the scanner or the door person typed -> the stored code, or null. Accepts the QR text, dashes, spaces, lower case, O/0 and I/L/1 mix-ups. */
export function normalizeCode(input) {
  let s = String(input || "").trim().toUpperCase();
  if (s.startsWith(QR_PREFIX)) s = s.slice(QR_PREFIX.length);
  s = s.replace(/[^0-9A-Z]/g, "").replace(/O/g, "0").replace(/[IL]/g, "1");
  if (s.length !== 10 || [...s].some((ch) => !CROCKFORD.includes(ch))) return null;
  return s;
}

// ---------------- slugs ----------------
export function slugify(title, dateStr) {
  const base = String(title || "event").toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
    .replace(/&/g, " and ").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60).replace(/-+$/, "") || "event";
  return dateStr ? `${base}-${dateStr}` : base;
}

// ---------------- validation ----------------
const LOCAL_RE = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})$/;
/** 'YYYY-MM-DDTHH:MM' wall time in the business time zone -> { local, utc } (or nulls when empty and optional). */
export function localTime(v, name, { required = false, tz = DEFAULT_TZ } = {}) {
  const s = String(v ?? "").trim().slice(0, 16);
  if (!s) {
    if (required) throw new HttpError(400, `${name} is required.`);
    return { local: null, utc: null };
  }
  const m = LOCAL_RE.exec(s);
  if (!m || +m[2] > 23 || +m[3] > 59 || isNaN(Date.parse(m[1] + "T00:00:00Z"))) throw new HttpError(400, `${name} must be a date and time.`);
  return { local: s, utc: zonedToUtcIso(m[1], `${m[2]}:${m[3]}`, tz) };
}

const intOrNull = (v, name, min, max) => {
  if (v === null || v === undefined || String(v).trim() === "") return null;
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) throw new HttpError(400, `${name} must be a whole number from ${min} to ${max}.`);
  return n;
};
const text = (v, name, max, { required = false } = {}) => {
  const s = String(v ?? "").replace(/\r\n/g, "\n").trim();
  if (required && !s) throw new HttpError(400, `${name} is required.`);
  if (s.length > max) throw new HttpError(400, `${name} is too long (${max} characters at most).`);
  return s;
};

/** Owner's event form -> clean values. Throws a 400 with a plain message for anything wrong. */
export function validateEventInput(b, { tz = DEFAULT_TZ } = {}) {
  const title = text(b.title, "Title", 120, { required: true });
  const description = text(b.description, "Description", 5000);
  const starts = localTime(b.starts_local, "Event date and time", { required: true, tz });
  const doors = localTime(b.doors_local, "Doors time", { tz });
  const ends = localTime(b.ends_local, "End time", { tz });
  const salesStart = localTime(b.sales_start_local, "Sales start", { tz });
  const salesEnd = localTime(b.sales_end_local, "Sales end", { tz });
  if (doors.utc && doors.utc > starts.utc) throw new HttpError(400, "Doors time has to be before the event starts.");
  if (ends.utc && ends.utc <= starts.utc) throw new HttpError(400, "End time has to be after the event starts.");
  if (salesStart.utc && salesEnd.utc && salesEnd.utc <= salesStart.utc) throw new HttpError(400, "Sales end has to be after sales start.");
  if (salesEnd.utc && salesEnd.utc > (ends.utc || starts.utc)) {
    throw new HttpError(400, ends.utc ? "Sales end can't be after the event ends." : "Sales end can't be after the event starts (add an end time to keep selling during the event).");
  }
  const isFree = b.is_free === true || b.is_free === 1 || b.is_free === "1";
  const capacity = isFree ? null : intOrNull(b.capacity, "Overall capacity", 1, 100000);
  const status = b.status === "published" ? "published" : "draft";
  // A free event has no tickets at all: no types, capacity, sales window, door PIN or ticket email.
  const rawTypes = isFree ? [] : Array.isArray(b.ticket_types) ? b.ticket_types : [];
  if (rawTypes.length > 12) throw new HttpError(400, "Up to 12 ticket types per event.");
  const types = rawTypes.map((t, i) => {
    const name = text(t.name, `Ticket type ${i + 1} name`, 60, { required: true });
    return {
      id: t.id ? Number(t.id) : null,
      name,
      description: text(t.description, `${name} description`, 200) || null,
      price_cents: dollarsToCents(t.price_cents !== undefined ? t.price_cents : t.price, `${name} price`),
      qty: intOrNull(t.qty, `${name} quantity`, 0, 100000) ?? (() => { throw new HttpError(400, `${name} quantity is required.`); })(),
      max_per_order: intOrNull(t.max_per_order, `${name} limit per order`, 1, 20) ?? 10,
      active: t.active === false || t.active === 0 ? 0 : 1,
      sort: i
    };
  });
  const names = types.map((t) => t.name.toLowerCase());
  if (new Set(names).size !== names.length) throw new HttpError(400, "Two ticket types have the same name.");
  if (status === "published" && !isFree && !types.some((t) => t.active && t.qty > 0)) throw new HttpError(400, "Add at least one ticket type with a quantity before publishing.");
  const doorPin = b.door_pin === undefined || b.door_pin === null ? undefined : String(b.door_pin).trim();
  if (doorPin && !/^\d{4,8}$/.test(doorPin)) throw new HttpError(400, "Door PIN must be 4 to 8 digits.");
  const headline = text(b.email_headline, "Email headline", 80) || null;
  if (isFree) { salesStart.local = salesStart.utc = salesEnd.local = salesEnd.utc = null; }
  return {
    title, description, status, capacity, types, door_pin: isFree ? undefined : doorPin, is_free: isFree ? 1 : 0,
    email_header_image_id: !isFree && b.email_header_image_id ? Number(b.email_header_image_id) : null, email_headline: isFree ? null : headline,
    starts_local: starts.local, starts_at: starts.utc, doors_local: doors.local, doors_at: doors.utc,
    ends_local: ends.local, ends_at: ends.utc,
    sales_start_local: salesStart.local, sales_start_at: salesStart.utc, sales_end_local: salesEnd.local, sales_end_at: salesEnd.utc,
    image_id: b.image_id ? Number(b.image_id) : null
  };
}

// ---------------- buyer ----------------
export function validateBuyer(b) {
  const name = text(b.name, "Name", 80, { required: true });
  const email = text(b.email, "Email", 120, { required: true }).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) throw new HttpError(400, "Enter a valid email address.");
  let phone = String(b.phone || "").replace(/\D/g, "");
  if (phone.length === 11 && phone[0] === "1") phone = phone.slice(1);
  if (phone && phone.length !== 10) throw new HttpError(400, "Enter a 10-digit phone number, or leave it blank.");
  return { name, email, phone: phone || null, phone_e164: phone ? `+1${phone}` : null };
}

// ---------------- availability ----------------
/**
 * types: [{ id, qty, active }], used: Map(typeId -> sold + held), capacity: number|null.
 * Returns Map(typeId -> how many more can be sold right now).
 */
export function availability(types, used, capacity) {
  const totalUsed = [...used.values()].reduce((s, n) => s + n, 0);
  const capLeft = capacity == null ? Infinity : Math.max(0, capacity - totalUsed);
  const out = new Map();
  for (const t of types) {
    const left = t.active ? Math.max(0, t.qty - (used.get(t.id) || 0)) : 0;
    out.set(t.id, Math.min(left, capLeft));
  }
  return out;
}

/** "on_sale" | "not_yet" | "ended" | "sold_out" | "canceled" | "draft" | "past" */
export function salesState(ev, { now = new Date().toISOString(), left = 1 } = {}) {
  if (ev.status === "canceled") return "canceled";
  if (ev.status !== "published") return "draft";
  if (ev.is_free) return (ev.ends_at || ev.starts_at) < now ? "past" : "free"; // no tickets: just show it until it's over
  const end = ev.sales_end_at || ev.starts_at;
  if ((ev.ends_at || ev.starts_at) < now && end < now) return "past";
  if (ev.sales_start_at && now < ev.sales_start_at) return "not_yet";
  if (now > end) return "ended";
  if (left <= 0) return "sold_out";
  return "on_sale";
}

// ---------------- add to calendar (free events) ----------------
const calStamp = (iso) => String(iso).replace(/[-:]/g, "").replace(/\.\d{3}/, "").replace(/Z?$/, "Z"); // 20261130T000000Z
/** End time for calendars: the event's end, or two hours after the start. */
export function calendarEnd(ev) { return ev.ends_at || new Date(Date.parse(ev.starts_at) + 2 * 3600000).toISOString(); }
export function googleCalendarUrl(ev, { location = "", details = "", rrule = "" } = {}) {
  const u = new URL("https://calendar.google.com/calendar/render");
  u.searchParams.set("action", "TEMPLATE");
  u.searchParams.set("text", ev.title);
  u.searchParams.set("dates", `${calStamp(ev.starts_at)}/${calStamp(calendarEnd(ev))}`);
  if (details) u.searchParams.set("details", details.slice(0, 1500));
  if (location) u.searchParams.set("location", location);
  if (rrule) u.searchParams.set("recur", rrule.startsWith("RRULE:") ? rrule : `RRULE:${rrule}`);
  return u.toString();
}
export function outlookWebUrl(ev, { location = "", details = "" } = {}) {
  const u = new URL("https://outlook.live.com/calendar/0/deeplink/compose");
  u.searchParams.set("path", "/calendar/action/compose");
  u.searchParams.set("rru", "addevent");
  u.searchParams.set("subject", ev.title);
  u.searchParams.set("startdt", new Date(ev.starts_at).toISOString());
  u.searchParams.set("enddt", new Date(calendarEnd(ev)).toISOString());
  if (details) u.searchParams.set("body", details.slice(0, 1500));
  if (location) u.searchParams.set("location", location);
  return u.toString();
}
const icsText = (v) => String(v || "").replace(/\\/g, "\\\\").replace(/\r?\n/g, "\\n").replace(/([,;])/g, "\\$1");
/** Fold to 75 octets per RFC 5545 (approximated by characters; continuation lines start with a space). */
function icsFold(line) { const out = []; let s = line; while (s.length > 74) { out.push(s.slice(0, 74)); s = " " + s.slice(74); } out.push(s); return out.join("\r\n"); }
/** A one-event .ics file (Outlook desktop, Apple Calendar, and anything else that opens .ics). */
export function eventIcs(ev, { location = "", details = "", url = "", uidHost = "gravcapbrewing.com", now = new Date(), rrule = "", exdates = [], uid = "" } = {}) {
  const ex = (exdates || []).map((iso) => `EXDATE:${calStamp(iso)}`);
  const lines = [
    "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//GravCap Brewing//Events//EN", "CALSCALE:GREGORIAN", "METHOD:PUBLISH",
    "BEGIN:VEVENT",
    `UID:${uid || `event-${ev.id || ev.slug}@${uidHost}`}`,
    `DTSTAMP:${calStamp(now.toISOString())}`,
    `DTSTART:${calStamp(ev.starts_at)}`,
    `DTEND:${calStamp(calendarEnd(ev))}`,
    rrule ? `RRULE:${String(rrule).replace(/^RRULE:/, "")}` : null,
    ...ex,
    `SUMMARY:${icsText(ev.title)}`,
    location ? `LOCATION:${icsText(location)}` : null,
    details ? `DESCRIPTION:${icsText(details)}` : null,
    url ? `URL:${url}` : null,
    "END:VEVENT", "END:VCALENDAR"
  ].filter(Boolean);
  return lines.map(icsFold).join("\r\n") + "\r\n";
}
