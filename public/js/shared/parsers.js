// Pure spreadsheet helpers shared by the browser (upload UI) and the Worker (validation).
// No DOM, no network: safe to unit test in Node.

export const MAPPABLE_FIELDS = [
  { key: "description", label: "Item description", required: true },
  { key: "quantity", label: "Quantity", required: true },
  { key: "unit_cost", label: "Unit cost", required: false },
  { key: "extended", label: "Line total", required: false },
  { key: "sku", label: "Item # / SKU", required: false },
  { key: "unit", label: "Unit / pack", required: false },
  { key: "units_per_case", label: "Bottles per case", required: false },
  { key: "invoice_number", label: "Invoice #", required: false },
  { key: "invoice_date", label: "Invoice date", required: false }
];

const HINTS = {
  description: ["description", "item description", "product", "product name", "item name", "item", "desc", "name"],
  quantity: ["qty", "quantity", "qty shipped", "shipped", "cases", "qty ordered", "units"],
  unit_cost: ["unit price", "price", "unit cost", "cost", "case price", "each", "price each"],
  extended: ["extended", "ext price", "extended price", "total", "line total", "amount", "ext"],
  sku: ["sku", "item #", "item number", "item no", "supc", "product #", "code", "upc"],
  unit: ["unit", "uom", "pack", "pack size", "size", "pk"],
  units_per_case: ["bottles per case", "per case", "case pack", "btl/cs", "units per case"],
  invoice_number: ["invoice", "invoice #", "invoice number", "inv #", "inv no"],
  invoice_date: ["invoice date", "date", "inv date", "ship date", "delivery date"]
};

export function normalizeHeader(h) {
  return String(h == null ? "" : h)
    .toLowerCase()
    .replace(/[_\-.]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Stable key for a header row, used to recognise the same vendor layout next time. */
export function headerSignature(headers) {
  return headers.map(normalizeHeader).filter(Boolean).join("|");
}

/** Best-guess mapping {field: headerIndex}. Exact hint matches win over partial ones. */
export function guessMapping(headers) {
  const norm = headers.map(normalizeHeader);
  const used = new Set();
  const mapping = {};
  for (const pass of ["exact", "partial"]) {
    for (const field of MAPPABLE_FIELDS) {
      if (mapping[field.key] !== undefined) continue;
      const hints = HINTS[field.key];
      let found = -1;
      for (const hint of hints) {
        found = norm.findIndex((h, i) => !used.has(i) && h && (pass === "exact" ? h === hint : h.includes(hint)));
        if (found !== -1) break;
      }
      if (found !== -1) {
        mapping[field.key] = found;
        used.add(found);
      }
    }
  }
  return mapping;
}

/** Re-apply a saved mapping (stored by header name) to a new file's headers. */
export function mappingFromSaved(saved, headers) {
  const norm = headers.map(normalizeHeader);
  const out = {};
  for (const [field, headerName] of Object.entries(saved || {})) {
    const idx = norm.indexOf(normalizeHeader(headerName));
    if (idx !== -1) out[field] = idx;
  }
  return out;
}

export function mappingToSaved(mapping, headers) {
  const out = {};
  for (const [field, idx] of Object.entries(mapping)) {
    if (idx !== undefined && idx !== null && idx !== "" && headers[idx] !== undefined) out[field] = String(headers[idx]);
  }
  return out;
}

/** "$1,234.50", "(12.00)", "1234.5", 12 -> integer cents. Returns null when not a number. */
export function parseMoneyToCents(v) {
  if (v === null || v === undefined) return null;
  if (typeof v === "number") return Number.isFinite(v) ? Math.round(v * 100) : null;
  let s = String(v).trim();
  if (!s) return null;
  let neg = false;
  if (/^\(.*\)$/.test(s)) { neg = true; s = s.slice(1, -1); }
  s = s.replace(/[$,\s]/g, "");
  if (s.startsWith("-")) { neg = !neg; s = s.slice(1); }
  if (!/^\d*\.?\d+$/.test(s)) return null;
  const cents = Math.round(parseFloat(s) * 100);
  return neg ? -cents : cents;
}

export function parseQuantity(v) {
  if (v === null || v === undefined || v === "") return null;
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  const s = String(v).replace(/,/g, "").trim();
  if (!/^-?\d*\.?\d+$/.test(s)) return null;
  return parseFloat(s);
}

function pad(n) { return String(n).padStart(2, "0"); }

/** Accepts ISO dates, US M/D/YYYY, M/D/YY, Excel serial numbers and Date objects. Returns YYYY-MM-DD or null. */
export function parseDate(v) {
  if (v === null || v === undefined || v === "") return null;
  if (v instanceof Date && !isNaN(v)) return `${v.getUTCFullYear()}-${pad(v.getUTCMonth() + 1)}-${pad(v.getUTCDate())}`;
  if (typeof v === "number" && v > 20000 && v < 80000) {
    const ms = Math.round((v - 25569) * 86400 * 1000);
    const d = new Date(ms);
    return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
  }
  const s = String(v).trim();
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return validDate(+m[1], +m[2], +m[3]);
  m = s.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{2}|\d{4})$/);
  if (m) {
    let y = +m[3];
    if (y < 100) y += 2000;
    return validDate(y, +m[1], +m[2]);
  }
  return null;
}

function validDate(y, mo, d) {
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCMonth() !== mo - 1) return null;
  return `${y}-${pad(mo)}-${pad(d)}`;
}

/** Validate a mapping before use. */
export function mappingErrors(mapping) {
  const errs = [];
  if (mapping.description === undefined) errs.push("Pick the column for Item description.");
  if (mapping.quantity === undefined) errs.push("Pick the column for Quantity.");
  if (mapping.unit_cost === undefined && mapping.extended === undefined) errs.push("Pick a Unit cost or Line total column.");
  return errs;
}

/**
 * Turn raw sheet rows (arrays, header row excluded) into normalized line items.
 * Skips blank rows and subtotal/total rows. Fills unit cost or line total from the other.
 */
export function applyMapping(rows, mapping, opts = {}) {
  const lines = [];
  const skipped = [];
  const get = (row, key) => (mapping[key] === undefined ? undefined : row[mapping[key]]);
  let invoiceNumber = opts.invoiceNumber || null;
  let invoiceDate = opts.invoiceDate || null;

  rows.forEach((row, i) => {
    const rowNum = i + 2; // +1 header, +1 human
    if (!row || row.every((c) => c === null || c === undefined || String(c).trim() === "")) return;
    const description = String(get(row, "description") ?? "").trim();
    if (!description) { skipped.push({ row: rowNum, reason: "No description" }); return; }
    if (/^(sub\s*total|total|invoice total|grand total|tax)\b/i.test(description)) { skipped.push({ row: rowNum, reason: "Total row" }); return; }
    const quantity = parseQuantity(get(row, "quantity"));
    if (quantity === null) { skipped.push({ row: rowNum, reason: "Quantity is not a number" }); return; }
    let unitCost = parseMoneyToCents(get(row, "unit_cost"));
    let ext = parseMoneyToCents(get(row, "extended"));
    if (unitCost === null && ext === null) { skipped.push({ row: rowNum, reason: "No price" }); return; }
    if (unitCost === null) unitCost = quantity ? Math.round(ext / quantity) : 0;
    if (ext === null) ext = Math.round(unitCost * quantity);
    const upc = parseQuantity(get(row, "units_per_case"));
    if (!invoiceNumber && get(row, "invoice_number")) invoiceNumber = String(get(row, "invoice_number")).trim();
    if (!invoiceDate && get(row, "invoice_date") !== undefined) invoiceDate = parseDate(get(row, "invoice_date"));
    lines.push({
      sku: get(row, "sku") == null ? null : String(get(row, "sku")).trim() || null,
      description,
      quantity,
      unit: get(row, "unit") == null ? null : String(get(row, "unit")).trim() || null,
      units_per_case: upc && upc > 0 ? upc : 1,
      unit_cost_cents: unitCost,
      ext_cents: ext
    });
  });

  const totalCents = lines.reduce((s, l) => s + l.ext_cents, 0);
  return { lines, skipped, totalCents, invoiceNumber, invoiceDate };
}

export const VENDORS = {
  sysco: { key: "sysco", name: "Sysco", xeroContact: "Sysco", bucket: "food" },
  liquor: { key: "liquor", name: "Liquor distributor", xeroContact: "Liquor Distributor", bucket: "liquor" },
  brewing: { key: "brewing", name: "Brewing supplies", xeroContact: "Brewing Supplies", bucket: "beer" }
};
