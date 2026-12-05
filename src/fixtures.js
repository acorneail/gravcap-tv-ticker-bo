// Example data used until Square and Xero are connected. Every row is stored with is_example = 1
// and every screen shows an "Example data" badge while any example rows exist.
import { addDays, dateInTz, mondayOf, weekday, zonedToUtcIso, DEFAULT_TZ } from "./lib/time.js";
import { bucketFor } from "../public/js/shared/analytics.js";

function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const EX_TEAM = [
  { id: "EX-TM-maya", name: "Maya Chen", job: "Bartender", email: "maya.chen@example.com" },
  { id: "EX-TM-luis", name: "Luis Ortega", job: "Lead Bartender", email: "luis.ortega@example.com" },
  { id: "EX-TM-jordan", name: "Jordan Hale", job: "Bartender", email: "jordan.hale@example.com" },
  { id: "EX-TM-taylor", name: "Taylor Quinn", job: "Bartender", email: "taylor.quinn@example.com" },
  { id: "EX-TM-sam", name: "Sam Patel", job: "Server", email: "sam.patel@example.com" },
  { id: "EX-TM-avery", name: "Avery Kim", job: "Server", email: "avery.kim@example.com" },
  { id: "EX-TM-riley", name: "Riley Brooks", job: "Kitchen", email: "riley.brooks@example.com" },
  { id: "EX-TM-chris", name: "Chris Walsh", job: "Kitchen", email: "chris.walsh@example.com" },
  { id: "EX-TM-dana", name: "Dana Flores", job: "Floor Manager", email: "dana.flores@example.com" }
];

// Weekly pattern: weekday (0 Sun..6 Sat) -> [start, end] local time
const PATTERN = {
  "EX-TM-maya": { 3: ["16:00", "23:00"], 4: ["16:00", "23:00"], 5: ["15:00", "23:30"], 6: ["14:00", "23:59"], 0: ["12:00", "20:00"] },
  "EX-TM-luis": { 1: ["16:00", "22:00"], 2: ["16:00", "22:00"], 3: ["16:00", "23:00"], 5: ["15:00", "23:59"], 6: ["14:00", "23:59"] },
  "EX-TM-jordan": { 1: ["16:00", "22:00"], 2: ["16:00", "22:00"], 4: ["16:00", "22:00"], 5: ["15:00", "23:59"], 6: ["14:00", "23:59"] },
  "EX-TM-taylor": { 3: ["11:00", "16:00"], 4: ["11:00", "16:00"], 5: ["11:00", "17:00"], 6: ["11:00", "17:00"] },
  "EX-TM-sam": { 1: ["11:00", "16:00"], 3: ["16:00", "22:00"], 5: ["16:00", "23:00"], 6: ["16:00", "23:00"], 0: ["12:00", "20:00"] },
  "EX-TM-avery": { 2: ["11:00", "16:00"], 3: ["11:00", "17:00"], 5: ["16:00", "23:00"], 6: ["16:00", "23:00"], 0: ["12:00", "20:00"] },
  "EX-TM-riley": { 1: ["10:00", "18:00"], 2: ["10:00", "18:00"], 3: ["10:00", "18:00"], 5: ["10:00", "18:00"], 6: ["11:00", "20:00"] },
  "EX-TM-chris": { 2: ["10:00", "18:00"], 3: ["10:00", "18:00"], 5: ["12:00", "21:00"], 6: ["12:00", "21:00"], 0: ["11:00", "18:00"] },
  "EX-TM-dana": { 2: ["14:00", "22:00"], 3: ["14:00", "22:00"], 5: ["15:00", "23:59"], 6: ["14:00", "23:59"], 0: ["11:00", "19:00"] }
};

export const EX_PRODUCTS = [
  { name: "Tito's Handmade Vodka", size_label: "1.75L", bottle_oz: 59.2, bottle_cost_cents: 3200 },
  { name: "Buffalo Trace Bourbon", size_label: "750ml", bottle_oz: 25.4, bottle_cost_cents: 3000 },
  { name: "Tanqueray Gin", size_label: "1L", bottle_oz: 33.8, bottle_cost_cents: 3200 },
  { name: "Patrón Silver", size_label: "750ml", bottle_oz: 25.4, bottle_cost_cents: 4800 },
  { name: "Captain Morgan Spiced", size_label: "1L", bottle_oz: 33.8, bottle_cost_cents: 2200 },
  { name: "House Bourbon", size_label: "750ml", bottle_oz: 25.4, bottle_cost_cents: 1900 },
  { name: "Jameson Irish Whiskey", size_label: "1.75L", bottle_oz: 59.2, bottle_cost_cents: 3800 }
];

// Menu: Square item name, category, price, pour spec (product, oz)
const MENU = [
  { item: "Tito's & Soda", cat: "Cocktails", price: 800, pour: ["Tito's Handmade Vodka", 1.5], w: 5 },
  { item: "Oak & Gravel Old Fashioned", cat: "Cocktails", price: 1200, pour: ["Buffalo Trace Bourbon", 2.0], w: 3 },
  { item: "Gin & Tonic", cat: "Cocktails", price: 800, pour: ["Tanqueray Gin", 1.5], w: 2 },
  { item: "Patrón Shot", cat: "Liquor", price: 1000, pour: ["Patrón Silver", 1.5], w: 2 },
  { item: "Captain & Coke", cat: "Cocktails", price: 800, pour: ["Captain Morgan Spiced", 1.5], w: 2 },
  { item: "Well Bourbon", cat: "Liquor", price: 600, pour: ["House Bourbon", 1.5], w: 3 },
  { item: "Jameson Shot", cat: "Liquor", price: 700, pour: ["Jameson Irish Whiskey", 1.5], w: 3 },
  { item: "House IPA (16 oz Pint)", cat: "Draft Beer", price: 700, w: 9 },
  { item: "Gravel Pils (16 oz Pint)", cat: "Draft Beer", price: 650, w: 5 },
  { item: "Oxford Stout (16 oz Pint)", cat: "Draft Beer", price: 750, w: 3 },
  { item: "House Cabernet (Glass)", cat: "Wine", price: 900, w: 2 },
  { item: "Pinot Grigio (Glass)", cat: "Wine", price: 900, w: 1 },
  { item: "Pub Smash Burger & Fries", cat: "Kitchen", price: 1550, w: 4 },
  { item: "Wings (10)", cat: "Kitchen", price: 1400, w: 3 }
];

const BARTENDERS = ["EX-TM-maya", "EX-TM-luis", "EX-TM-jordan", "EX-TM-taylor"];

/** Build the whole example data set relative to "today" in the business time zone. */
export function buildFixtures(now = new Date(), tz = DEFAULT_TZ) {
  const rand = rng(20261125);
  const today = dateInTz(now, tz);
  const thisMonday = mondayOf(today);

  // Shifts: last week, this week, next week
  const shifts = [];
  for (let d = addDays(thisMonday, -7); d <= addDays(thisMonday, 13); d = addDays(d, 1)) {
    for (const tm of EX_TEAM) {
      const p = PATTERN[tm.id][weekday(d)];
      if (!p) continue;
      shifts.push({
        id: `EX-SH-${tm.id.slice(6)}-${d}`,
        team_member_id: tm.id,
        job_title: tm.job,
        start_at: zonedToUtcIso(d, p[0], tz),
        end_at: zonedToUtcIso(d, p[1], tz),
        date: d
      });
    }
  }

  // Sales for the last 21 days, attributed to the bartender on shift
  const weighted = MENU.flatMap((m) => Array(m.w).fill(m));
  const sales = [];
  for (let i = 21; i >= 1; i--) {
    const d = addDays(today, -i);
    const wd = weekday(d);
    for (const tmId of BARTENDERS) {
      if (!PATTERN[tmId][wd]) continue;
      const busy = wd === 5 || wd === 6 ? 2.2 : 1;
      const drinks = Math.round((tmId === "EX-TM-taylor" ? 9 : 22) * busy * (0.85 + rand() * 0.3));
      for (let n = 0; n < drinks; n++) {
        const m = weighted[Math.floor(rand() * weighted.length)];
        const qty = 1;
        let gross = m.price * qty;
        let discount = 0;
        const compChance = tmId === "EX-TM-jordan" ? 0.14 : 0.02;
        if (rand() < compChance) discount = gross; // full comp
        else if (tmId === "EX-TM-jordan" && rand() < 0.25) discount = Math.round(gross * 0.25);
        const orderId = `EX-ORD-${d}-${tmId.slice(6)}-${n}`;
        sales.push({
          id: `${orderId}:1`,
          order_id: orderId,
          business_date: d,
          team_member_id: tmId,
          item_name: m.item,
          category_name: m.cat,
          bucket: bucketFor(m.cat, m.item),
          quantity: qty,
          gross_cents: gross,
          discount_cents: discount,
          is_void: 0
        });
      }
    }
  }

  // Pour specs
  const pourSpecs = MENU.filter((m) => m.pour).map((m) => ({ product: m.pour[0], square_item_name: m.item, oz_per_sale: m.pour[1] }));

  // Bottle counts: end = last Sunday before today, begin = a week earlier, plus an older one
  let end = addDays(today, -1);
  while (weekday(end) !== 0) end = addDays(end, -1);
  const begin = addDays(end, -7);
  const older = addDays(begin, -7);

  // Liquor purchases (bottles) within the period
  const purchased = { "Tito's Handmade Vodka": 3, "Buffalo Trace Bourbon": 2, "Tanqueray Gin": 1, "Patrón Silver": 2, "Captain Morgan Spiced": 1, "House Bourbon": 1, "Jameson Irish Whiskey": 0 };
  const beginBottles = { "Tito's Handmade Vodka": 4.2, "Buffalo Trace Bourbon": 6.5, "Tanqueray Gin": 3.0, "Patrón Silver": 2.8, "Captain Morgan Spiced": 2.5, "House Bourbon": 5.0, "Jameson Irish Whiskey": 3.1 };
  const targetVar = { "Tito's Handmade Vodka": 0.13, "Buffalo Trace Bourbon": 0.1, "Tanqueray Gin": 0.03, "Patrón Silver": 0.25, "Captain Morgan Spiced": 0.05, "House Bourbon": 0.04, "Jameson Irish Whiskey": 0.06 };

  const soldOz = {};
  for (const s of sales) {
    if (s.business_date <= begin || s.business_date > end) continue;
    const m = MENU.find((x) => x.item === s.item_name);
    if (m && m.pour) soldOz[m.pour[0]] = (soldOz[m.pour[0]] || 0) + m.pour[1] * s.quantity;
  }
  const endBottles = {};
  for (const p of EX_PRODUCTS) {
    const usedOz = (soldOz[p.name] || 0) * (1 + targetVar[p.name]);
    let e = beginBottles[p.name] + purchased[p.name] - usedOz / p.bottle_oz;
    if (e < 0) { beginBottles[p.name] += Math.ceil(-e) + 1; e = beginBottles[p.name] + purchased[p.name] - usedOz / p.bottle_oz; }
    endBottles[p.name] = Math.round(e * 10) / 10;
  }
  const olderBottles = Object.fromEntries(EX_PRODUCTS.map((p) => [p.name, Math.round((beginBottles[p.name] + 1.4) * 10) / 10]));

  const counts = [
    { count_date: older, count_type: "weekly", counted_by: "Dana Flores (example)", bottles: olderBottles },
    { count_date: begin, count_type: "weekly", counted_by: "Dana Flores (example)", bottles: beginBottles },
    { count_date: end, count_type: "weekly", counted_by: "Dana Flores (example)", bottles: endBottles }
  ];

  // Uploaded supplier invoices
  const uploads = [
    {
      vendor: "liquor", file_name: "example-liquor-invoice.xlsx", invoice_number: "EX-LQ-1042", invoice_date: addDays(begin, 3),
      lines: EX_PRODUCTS.filter((p) => purchased[p.name] > 0).map((p, i) => ({
        sku: `LQ-${100 + i}`, description: `${p.name} ${p.size_label}`, quantity: purchased[p.name], unit: "Bottle", units_per_case: 1,
        unit_cost_cents: p.bottle_cost_cents, product: p.name
      }))
    },
    {
      vendor: "sysco", file_name: "example-sysco-export-prior.csv", invoice_number: "EX-SY-7710", invoice_date: addDays(begin, -4),
      lines: [
        { sku: "7012345", description: "Boneless Chicken Wings 40 lb", quantity: 2, unit: "Case", unit_cost_cents: 8600 },
        { sku: "5501122", description: "Ground Beef 80/20 10 lb", quantity: 4, unit: "Case", unit_cost_cents: 4590 },
        { sku: "3300981", description: "Brioche Buns 48 ct", quantity: 3, unit: "Case", unit_cost_cents: 3120 },
        { sku: "2209876", description: "Fryer Oil 35 lb", quantity: 2, unit: "Jug", unit_cost_cents: 4250 }
      ]
    },
    {
      vendor: "sysco", file_name: "example-sysco-export.csv", invoice_number: "EX-SY-7788", invoice_date: addDays(begin, 3),
      lines: [
        { sku: "7012345", description: "Boneless Chicken Wings 40 lb", quantity: 2, unit: "Case", unit_cost_cents: 9580 },
        { sku: "5501122", description: "Ground Beef 80/20 10 lb", quantity: 4, unit: "Case", unit_cost_cents: 4650 },
        { sku: "3300981", description: "Brioche Buns 48 ct", quantity: 3, unit: "Case", unit_cost_cents: 3120 },
        { sku: "2209876", description: "Fryer Oil 35 lb", quantity: 2, unit: "Jug", unit_cost_cents: 4250 }
      ]
    },
    {
      vendor: "brewing", file_name: "example-brewing-supplies.xlsx", invoice_number: "EX-BR-301", invoice_date: addDays(begin, 1),
      lines: [
        { sku: "MALT-2ROW", description: "2-Row Pale Malt 50 lb", quantity: 10, unit: "Bag", unit_cost_cents: 5400 },
        { sku: "HOP-CIT", description: "Citra Hops 1 lb", quantity: 8, unit: "Lb", unit_cost_cents: 2150 },
        { sku: "YST-US05", description: "US-05 Dry Yeast 500 g", quantity: 2, unit: "Each", unit_cost_cents: 7800 }
      ]
    }
  ];

  const xero = {
    pnl: {
      mtd: [
        { label: "Total Income", value: 9842000 }, { label: "Total Cost of Sales", value: 2671000 },
        { label: "Gross Profit", value: 7171000 }, { label: "Total Operating Expenses", value: 5630000 }, { label: "Net Profit", value: 1541000 }
      ],
      ytd: [
        { label: "Total Income", value: 121450000 }, { label: "Total Cost of Sales", value: 33120000 },
        { label: "Gross Profit", value: 88330000 }, { label: "Total Operating Expenses", value: 70110000 }, { label: "Net Profit", value: 18220000 }
      ]
    },
    bank: [
      { account: "Main Operating Checking (example)", closing: 4218000 },
      { account: "Payroll & Sales Tax Reserve (example)", closing: 1850000 },
      { account: "Square Clearing (example)", closing: 389000 }
    ],
    bills: [
      { contact: "Sysco (example)", number: "EX-SY-7788", due: addDays(today, 4), status: "AUTHORISED", amount_due: 72910 },
      { contact: "Liquor Distributor (example)", number: "EX-LQ-1042", due: addDays(today, 6), status: "DRAFT", amount_due: 34200 },
      { contact: "DTE Energy (example)", number: "EX-DTE-1125", due: addDays(today, 9), status: "AUTHORISED", amount_due: 118400 }
    ]
  };

  return { team: EX_TEAM, shifts, sales, products: EX_PRODUCTS, pourSpecs, counts, uploads, xero, today };
}
