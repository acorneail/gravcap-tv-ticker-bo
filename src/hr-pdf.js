// Branded PDFs for the HR documents: the handbook, and the signed acknowledgment (with its signature record).
// Built with pdf-lib in the Worker. Only standard fonts are used, so text is cleaned to what those fonts can print.
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import { LOGO_PNG_B64 } from "./data/logo.js";
import { COMPANY, effectiveLong } from "./hr-content.js";

const FOREST = rgb(0.122, 0.227, 0.165), GOLD = rgb(0.941, 0.663, 0.173), INK = rgb(0.17, 0.165, 0.145), MUTED = rgb(0.435, 0.424, 0.384);
const RULE = rgb(0.84, 0.82, 0.76), PALE = rgb(0.97, 0.965, 0.945), RED = rgb(0.6, 0.16, 0.14), SIGINK = rgb(0.05, 0.12, 0.35);
const W = 612, H = 792, M = 56;

/** Keep only characters Helvetica (WinAnsi) can print; swap the rest for "?". */
export function pdfSafe(s) {
  return String(s ?? "").replace(/[\u2018\u2019]/g, "’").replace(/[^\u0009\u0020-\u007E\u00A0-\u00FF\u2019\u2018\u201C\u201D\u2013\u2014\u2022\u2026\u20AC\u2122]/g, "?").replace(/\t/g, " ");
}
const b64ToBytes = (b64) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));

export const fmtEastern = (iso) => (iso ? new Date(iso).toLocaleString("en-US", { timeZone: "America/Detroit", month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" }) : "");

class Writer {
  constructor(doc, fonts, logo, footerLabel) { this.doc = doc; this.f = fonts; this.logo = logo; this.footerLabel = footerLabel; this.page = null; this.y = 0; this.newPage(); }
  newPage() { this.page = this.doc.addPage([W, H]); this.y = H - M; }
  ensure(h) { if (this.y - h < M + 22) this.newPage(); }
  width(text, size, font = this.f.reg) { return font.widthOfTextAtSize(text, size); }
  lines(text, size, font, maxW) {
    const out = [];
    for (const para of pdfSafe(text).split("\n")) {
      let line = "";
      for (const word of para.split(/\s+/).filter(Boolean)) {
        const t = line ? line + " " + word : word;
        if (this.width(t, size, font) <= maxW) line = t;
        else { if (line) out.push(line); line = word; }
      }
      out.push(line);
    }
    return out;
  }
  text(text, { size = 10.5, font = this.f.reg, color = INK, indent = 0, after = 6, lead = 1.38, maxW } = {}) {
    const ls = this.lines(text, size, font, (maxW || W - 2 * M) - indent);
    for (const l of ls) {
      this.ensure(size * lead);
      this.y -= size * lead;
      this.page.drawText(l, { x: M + indent, y: this.y, size, font, color });
    }
    this.y -= after;
  }
  bullet(text, opts = {}) {
    const size = opts.size || 10.5;
    const ls = this.lines(text, size, this.f.reg, W - 2 * M - 16);
    ls.forEach((l, i) => {
      this.ensure(size * 1.38);
      this.y -= size * 1.38;
      if (i === 0) this.page.drawCircle({ x: M + 5, y: this.y + size * 0.32, size: 1.8, color: GOLD });
      this.page.drawText(l, { x: M + 16, y: this.y, size, font: this.f.reg, color: INK });
    });
    this.y -= opts.after ?? 4;
  }
  heading(text, { size = 12.5 } = {}) {
    this.ensure(size + 28);
    this.y -= 10 + size;
    this.page.drawRectangle({ x: M, y: this.y - 4, width: 3, height: size + 6, color: GOLD });
    this.page.drawText(pdfSafe(text), { x: M + 10, y: this.y, size, font: this.f.bold, color: FOREST });
    this.y -= 9;
  }
  rule(color = RULE) { this.page.drawLine({ start: { x: M, y: this.y }, end: { x: W - M, y: this.y }, thickness: 0.8, color }); this.y -= 10; }
  banner(title, sub) {
    // first-page brand header
    const lw = 46, lh = lw * (this.logo.height / this.logo.width);
    this.page.drawImage(this.logo, { x: M, y: H - M - lh + 6, width: lw, height: lh });
    this.page.drawText(pdfSafe(COMPANY.name), { x: M + lw + 14, y: H - M - 14, size: 17, font: this.f.bold, color: FOREST });
    this.page.drawText(pdfSafe(COMPANY.sub + " · Oxford, Michigan"), { x: M + lw + 14, y: H - M - 30, size: 10, font: this.f.reg, color: MUTED });
    this.y = H - M - lh - 8;
    this.page.drawRectangle({ x: M, y: this.y, width: W - 2 * M, height: 3, color: GOLD });
    this.y -= 26;
    this.text(title, { size: 19, font: this.f.bold, color: FOREST, after: 2, lead: 1.2 });
    if (sub) this.text(sub, { size: 10.5, color: MUTED, after: 10 });
  }
  footers() {
    const pages = this.doc.getPages();
    pages.forEach((p, i) => {
      p.drawLine({ start: { x: M, y: M - 6 }, end: { x: W - M, y: M - 6 }, thickness: 0.6, color: RULE });
      p.drawText(pdfSafe(this.footerLabel), { x: M, y: M - 20, size: 8, font: this.f.reg, color: MUTED });
      const t = `Page ${i + 1} of ${pages.length}`;
      p.drawText(t, { x: W - M - this.width(t, 8), y: M - 20, size: 8, font: this.f.reg, color: MUTED });
    });
  }
}

async function start(footerLabel, title) {
  const doc = await PDFDocument.create();
  doc.setTitle(pdfSafe(title)); doc.setAuthor("Gravel Capital Brewing"); doc.setCreator("Gravcap Back Office"); doc.setProducer("Gravcap Back Office");
  const f = { reg: await doc.embedFont(StandardFonts.Helvetica), bold: await doc.embedFont(StandardFonts.HelveticaBold), ital: await doc.embedFont(StandardFonts.HelveticaOblique) };
  const logo = await doc.embedPng(b64ToBytes(LOGO_PNG_B64));
  return new Writer(doc, f, logo, footerLabel);
}

/** The branded handbook. `content` comes from handbookContent(); the owner disclaimer page is drawn only if content.owner_disclaimer exists. */
export async function renderHandbookPdf(content) {
  const w = await start(`Gravel Capital Brewing · Employee Handbook v${content.version} · Effective ${content.effective_long}`, content.title);
  const [org, , title, addr1, addr2, owners] = content.head;
  w.banner(title || content.title, [addr1, addr2].filter(Boolean).join(", "));
  w.text(owners || "", { size: 10.5, color: MUTED, after: 2 });
  w.text(`Version ${content.version} · Effective ${content.effective_long}`, { size: 10.5, font: w.f.bold, color: FOREST, after: 12 });
  if (content.owner_disclaimer) {
    const boxLines = w.lines(content.owner_disclaimer, 9.5, w.f.reg, W - 2 * M - 24);
    const h = 30 + boxLines.length * 13.5;
    w.ensure(h + 8);
    w.page.drawRectangle({ x: M, y: w.y - h, width: W - 2 * M, height: h, color: rgb(1, 0.96, 0.88), borderColor: GOLD, borderWidth: 1 });
    w.page.drawText("OWNER COPY ONLY · Attorney review note (staff never see this)", { x: M + 12, y: w.y - 16, size: 9, font: w.f.bold, color: rgb(0.55, 0.33, 0.03) });
    boxLines.forEach((l, i) => w.page.drawText(l, { x: M + 12, y: w.y - 32 - i * 13.5 + 2, size: 9.5, font: w.f.reg, color: INK }));
    w.y -= h + 14;
  }
  for (const s of content.sections) {
    w.heading(`${s.n}. ${s.title}`);
    for (const b of s.blocks) { if (b.bullet) w.bullet(b.bullet); else w.text(b.p, { after: 7 }); }
  }
  w.footers();
  return w.doc.save();
}

function drawStrokes(page, strokes, box) {
  // strokes live in a 600x200 space (y down); fit into box {x,y,w,h} with y up
  const sx = box.w / 600, sy = box.h / 200, s = Math.min(sx, sy);
  const ox = box.x + (box.w - 600 * s) / 2, oy = box.y + box.h - (box.h - 200 * s) / 2;
  for (const st of strokes) {
    for (let i = 1; i < st.length; i++) {
      page.drawLine({ start: { x: ox + st[i - 1][0] * s, y: oy - st[i - 1][1] * s }, end: { x: ox + st[i][0] * s, y: oy - st[i][1] * s }, thickness: 1.5, color: SIGINK });
    }
    if (st.length === 1) page.drawCircle({ x: ox + st[0][0] * s, y: oy - st[0][1] * s, size: 0.9, color: SIGINK });
  }
}

/**
 * The acknowledgment form. `rec` is null for the blank form, or the signed record:
 * { employee_name, position, checks[], strokes, signed_at, ip, user_agent, doc_hash, handbook_hash, record_hash, doc_version,
 *   handbook_version, counter:{ name, typed_name, at, ip } | null, is_example }
 */
export async function renderAckPdf(ack, rec) {
  const w = await start(`Gravel Capital Brewing · Handbook Acknowledgment v${ack.version} · Handbook v${ack.handbook_version}, effective ${ack.effective_long}`, ack.title);
  w.banner(ack.title, "Owners: Aaron and Michelle Corneail · " + COMPANY.address);
  if (rec && rec.is_example) {
    w.page.drawText("EXAMPLE DATA · not a real employee", { x: W - M - 190, y: H - M - 10, size: 9, font: w.f.bold, color: RED });
  }
  w.text(ack.head.find((l) => /^IMPORTANT/.test(l)) || "", { size: 10, font: w.f.bold, color: FOREST, after: 8 });
  w.heading("ACKNOWLEDGMENT OF RECEIPT AND AGREEMENT");
  w.text(ack.intro, { after: 8 });
  w.text(ack.lead, { font: w.f.bold, after: 6 });
  ack.bullets.forEach((b, i) => {
    const ticked = rec ? (rec.checks || []).includes(b) : false;
    const ls = w.lines(b, 10.5, w.f.reg, W - 2 * M - 26);
    w.ensure(ls.length * 14.5 + 4);
    const top = w.y;
    w.page.drawRectangle({ x: M + 2, y: top - 12, width: 10, height: 10, borderColor: FOREST, borderWidth: 1, color: ticked ? rgb(0.9, 0.96, 0.92) : undefined });
    if (ticked) {
      w.page.drawLine({ start: { x: M + 4, y: top - 7.5 }, end: { x: M + 6.8, y: top - 10.2 }, thickness: 1.6, color: FOREST });
      w.page.drawLine({ start: { x: M + 6.8, y: top - 10.2 }, end: { x: M + 11, y: top - 3.4 }, thickness: 1.6, color: FOREST });
    }
    ls.forEach((l) => { w.y -= 14.5; w.page.drawText(l, { x: M + 22, y: w.y, size: 10.5, font: w.f.reg, color: INK }); });
    w.y -= 4;
  });
  w.heading("EMPLOYEE INFORMATION & SIGNATURE");
  const row = (label, value) => {
    w.ensure(30);
    w.page.drawText(label, { x: M, y: w.y - 12, size: 9, font: w.f.bold, color: MUTED });
    w.page.drawText(pdfSafe(value || ""), { x: M + 150, y: w.y - 12, size: 11, font: w.f.reg, color: INK });
    w.page.drawLine({ start: { x: M + 148, y: w.y - 15 }, end: { x: W - M, y: w.y - 15 }, thickness: 0.6, color: RULE });
    w.y -= 26;
  };
  row("Employee printed name", rec ? rec.employee_name : "");
  row("Position", rec ? rec.position : "");
  row("Date and time signed", rec ? fmtEastern(rec.signed_at) : "");
  w.ensure(86);
  w.page.drawText("Employee signature", { x: M, y: w.y - 12, size: 9, font: w.f.bold, color: MUTED });
  w.page.drawRectangle({ x: M + 148, y: w.y - 74, width: 260, height: 78, borderColor: RULE, borderWidth: 0.8, color: PALE });
  if (rec) drawStrokes(w.page, rec.strokes || [], { x: M + 152, y: w.y - 72, w: 252, h: 74 });
  w.y -= 88;
  w.text(ack.esign, { size: 8.5, color: MUTED, after: 10 });
  w.heading("SUPERVISOR / OWNER COUNTERSIGNATURE", { size: 11.5 });
  if (rec && rec.counter) {
    row("Countersigned by", `${rec.counter.typed_name} (${rec.counter.name})`);
    row("Date and time", fmtEastern(rec.counter.at));
  } else {
    w.text(rec ? "Waiting for Aaron or Michelle Corneail to countersign." : "Completed in the app by Aaron or Michelle Corneail after the employee signs.", { size: 10, font: w.f.ital, color: MUTED, after: 8 });
  }
  w.text(ack.app_note, { size: 9.5, color: MUTED, after: 10 });
  if (rec) {
    w.heading("SIGNATURE RECORD", { size: 10.5 });
    const kv = [
      ["Document", `${ack.title}, version ${rec.doc_version}`],
      ["Handbook", `Version ${rec.handbook_version}, effective ${ack.effective_long}`],
      ["Signed (UTC)", rec.signed_at],
      ["IP address", rec.ip || "not available"],
      ["Device", (rec.user_agent || "not available").slice(0, 150)],
      ["Document hash (SHA-256)", rec.doc_hash],
      ["Handbook hash (SHA-256)", rec.handbook_hash || ""],
      ["Record hash (SHA-256)", rec.record_hash]
    ];
    for (const [k, v] of kv) {
      const ls = w.lines(v, 8, w.f.reg, W - 2 * M - 140);
      w.ensure(ls.length * 10.5 + 3);
      w.page.drawText(pdfSafe(k), { x: M, y: w.y - 9, size: 8, font: w.f.bold, color: MUTED });
      ls.forEach((l, i) => w.page.drawText(l, { x: M + 130, y: w.y - 9 - i * 10.5, size: 8, font: w.f.reg, color: INK }));
      w.y -= ls.length * 10.5 + 3;
    }
  }
  w.footers();
  return w.doc.save();
}
