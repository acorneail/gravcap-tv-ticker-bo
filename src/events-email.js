// Ticket email for paid events (events branch). Layout and colors follow the Tom Arnold seating email that the
// Facebook Marketing Manager bot built (dark page, gold accents, serif headings, full-width header picture,
// "Admission" box, "Good to know" box, black footer). The header picture and headline are set per event.
//
// Sending: provider "brevo" (Brevo transactional API, key in the BREVO_API_KEY secret) and only when
// EVENT_TICKETS = "1". In sample mode, or before a provider is set up, the email is rendered and saved as a
// preview the owner can open from the back office; nothing is sent.
import { encode } from "uqr";
import { sha256 } from "./lib/crypto.js";

// ---------------- QR as PNG (email apps don't show SVG or data: images) ----------------
const CRC_TABLE = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function crc32(bytes) { let c = 0xffffffff; for (const b of bytes) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
const u32 = (n) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
function chunk(type, data) {
  const t = [...type].map((c) => c.charCodeAt(0));
  const body = new Uint8Array([...t, ...data]);
  return [...u32(data.length), ...body, ...u32(crc32(body))];
}
async function zlib(raw) {
  const cs = new CompressionStream("deflate");
  const buf = await new Response(new Blob([raw]).stream().pipeThrough(cs)).arrayBuffer();
  return new Uint8Array(buf);
}
/** Black-on-white grayscale PNG of a QR code, with a 4-module quiet zone. */
export async function qrPng(text, { scale = 8 } = {}) {
  const { data, size } = encode(String(text), { ecc: "M", border: 0 });
  const quiet = 4, n = size + quiet * 2, px = n * scale;
  const raw = new Uint8Array(px * (px + 1));
  for (let y = 0; y < px; y++) {
    const row = y * (px + 1);
    raw[row] = 0; // filter: none
    const my = Math.floor(y / scale) - quiet;
    for (let x = 0; x < px; x++) {
      const mx = Math.floor(x / scale) - quiet;
      const dark = my >= 0 && my < size && mx >= 0 && mx < size && data[my][mx];
      raw[row + 1 + x] = dark ? 0 : 255;
    }
  }
  const ihdr = [...u32(px), ...u32(px), 8, 0, 0, 0, 0]; // 8-bit grayscale
  return new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, ...chunk("IHDR", ihdr), ...chunk("IDAT", [...await zlib(raw)]), ...chunk("IEND", [])]);
}
/** Signature for a QR image link, so the link can't be used to mint pictures of arbitrary codes. */
export async function qrSig(env, code) { return (await sha256(`qr:${code}:${env.TOKEN_ENC_KEY || "dev-only"}`)).slice(0, 16); }

// ---------------- formatting ----------------
const ESC = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ESC[c]);
const money = (c) => `$${(c / 100).toFixed(2)}`;
function parts(local) { const [d, t = "00:00"] = String(local).split("T"); const [y, m, dd] = d.split("-").map(Number); const [h, mi] = t.split(":").map(Number); return { y, m, dd, h, mi }; }
export function longDate(local) { const p = parts(local); return new Date(Date.UTC(p.y, p.m - 1, p.dd, 12)).toLocaleDateString("en-US", { timeZone: "UTC", weekday: "long", month: "long", day: "numeric", year: "numeric" }); }
export function clock(local) { if (!local) return ""; const p = parts(local); return `${p.h % 12 || 12}:${String(p.mi).padStart(2, "0")} ${p.h >= 12 ? "PM" : "AM"}`; }
const shortDate = (local) => { const p = parts(local); return new Date(Date.UTC(p.y, p.m - 1, p.dd, 12)).toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "numeric" }); };

// Shared inline styles (email clients ignore most <style> rules, so everything important is inline).
const F = "font-family:Arial, Helvetica, sans-serif;";
const SERIF = "font-family:Georgia, 'Times New Roman', Times, serif;";
const GOLD = "#c9a227", INK = "#f4ebd0", BODY = "#e8e0cc";
const label = (t) => `<tr><td style="padding:0 16px 4px 16px; ${F} font-size:11px; letter-spacing:1.5px; text-transform:uppercase; color:${GOLD};">${esc(t)}</td></tr>`;
const value = (html, last = false) => `<tr><td style="padding:0 16px ${last ? 18 : 12}px 16px; ${F} font-size:16px; line-height:22px; color:${INK};">${html}</td></tr>`;
const section = (t) => `<tr><td class="px" style="padding:24px 36px 8px 36px; ${F} font-size:11px; letter-spacing:2px; text-transform:uppercase; color:${GOLD};">${esc(t)}</td></tr>`;
const para = (html, pad = "20px 36px 8px 36px") => `<tr><td class="px" style="padding:${pad}; ${F} font-size:15px; line-height:24px; color:${BODY};"><p style="margin:0;">${html}</p></td></tr>`;

/**
 * m: { event:{title,starts_local,doors_local,ends_local}, venue:{name,address,floor,phone}, buyer_name, order_ref,
 *      tickets:[{code,type,seq,of,qr_url}], items:[{name,qty,unit_cents}], total_cents, header:{image_url,headline},
 *      view_url, support_email, good_to_know:[lines], logo_url, sample, test }
 */
export function renderTicketEmail(m) {
  const ev = m.event, v = m.venue;
  const headline = m.header.headline || "Your Tickets";
  const n = m.tickets.length;
  const subject = `${m.test ? "[TEST] " : ""}${m.sample ? "[SAMPLE] " : ""}Your tickets: ${ev.title}, ${shortDate(ev.starts_local)}`;
  const maps = `https://maps.google.com/?q=${encodeURIComponent(`${v.name}, ${v.address}`)}`;
  const firstName = String(m.buyer_name || "").trim().split(/\s+/)[0] || "there";
  const timeLine = `${clock(ev.starts_local)}${ev.ends_local ? ` to ${clock(ev.ends_local)}` : ""}`;
  const header = m.header.image_url
    ? `<tr><td align="center" style="padding:0;"><img src="${esc(m.header.image_url)}" alt="${esc(ev.title)}" width="600" class="fluid" style="display:block; width:100%; max-width:600px; height:auto; border:0;"></td></tr>`
    : `<tr><td align="center" bgcolor="#000000" style="background-color:#000000; padding:28px 20px 22px 20px;">
        <img src="${esc(m.logo_url)}" alt="GravCap Brewing" width="96" style="display:block; width:96px; height:auto; border:0; margin:0 auto 12px auto;">
        <div style="${SERIF} font-size:26px; line-height:32px; color:${INK};">${esc(ev.title)}</div>
        <div style="${F} font-size:13px; letter-spacing:2px; text-transform:uppercase; color:${GOLD}; padding-top:8px;">${esc(longDate(ev.starts_local))}</div>
      </td></tr>`;
  const ticketBlocks = m.tickets.map((t) => `
          <tr><td class="px" style="padding:0 36px 14px 36px;">
            <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="background-color:#12161f; border:1px solid ${GOLD};">
              <tr><td style="padding:12px 16px; ${F} font-size:13px; color:${INK}; border-bottom:1px dashed #8a7018;">
                <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%"><tr>
                  <td style="${F} font-size:14px; font-weight:bold; color:${INK};">${esc(t.type)}</td>
                  <td align="right" style="${F} font-size:12px; letter-spacing:1px; text-transform:uppercase; color:${GOLD};">Ticket ${t.seq} of ${t.of}</td>
                </tr></table>
              </td></tr>
              <tr><td align="center" style="padding:18px 16px 6px 16px;">
                <img src="${esc(t.qr_url)}" alt="QR code for ticket ${esc(t.code)}" width="200" height="200" style="display:block; width:200px; height:200px; border:0; background-color:#ffffff;">
              </td></tr>
              <tr><td align="center" style="padding:8px 16px 4px 16px; font-family:'Courier New', Courier, monospace; font-size:22px; letter-spacing:3px; font-weight:bold; color:${GOLD};">${esc(t.code)}</td></tr>
              <tr><td align="center" style="padding:0 16px 16px 16px; ${F} font-size:13px; color:#b8b0a0;">${esc(m.buyer_name)} · ${esc(ev.title)}</td></tr>
            </table>
          </td></tr>`).join("");
  const know = [ev.doors_local ? `Doors open at ${clock(ev.doors_local)}${ev.doors_local !== ev.starts_local ? `; the event starts at ${clock(ev.starts_local)}` : ""}.` : null, ...(m.good_to_know || [])].filter(Boolean);
  const html = `<!DOCTYPE html>
<html lang="en" xmlns="http://www.w3.org/1999/xhtml" xmlns:o="urn:schemas-microsoft-com:office:office">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta http-equiv="X-UA-Compatible" content="IE=edge">
  <meta name="x-apple-disable-message-reformatting">
  <title>${esc(subject)}</title>
  <style type="text/css">
    body, table, td, a { -webkit-text-size-adjust:100%; -ms-text-size-adjust:100%; }
    table, td { mso-table-lspace:0pt; mso-table-rspace:0pt; }
    img { -ms-interpolation-mode:bicubic; border:0; height:auto; line-height:100%; outline:none; text-decoration:none; }
    body { margin:0; padding:0; width:100% !important; height:100% !important; background-color:#07080d; }
    a { color:${GOLD}; }
    @media only screen and (max-width:620px) {
      .email-container { width:100% !important; }
      .fluid { width:100% !important; height:auto !important; }
      .px { padding-left:20px !important; padding-right:20px !important; }
    }
  </style>
</head>
<body style="margin:0; padding:0; background-color:#07080d; color:${INK};">
  <div style="display:none; font-size:1px; line-height:1px; max-height:0; max-width:0; opacity:0; overflow:hidden; mso-hide:all;">
    ${esc(`Your ${n === 1 ? "ticket" : `${n} tickets`} for ${ev.title} at ${v.name} on ${longDate(ev.starts_local)}.`)}
  </div>
  <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="background-color:#07080d;">
    <tr>
      <td align="center" style="padding:24px 10px;">
        <!--[if mso]><table role="presentation" cellpadding="0" cellspacing="0" border="0" width="600" align="center"><tr><td><![endif]-->
        <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="600" class="email-container" style="width:600px; max-width:600px; background-color:#0c0f18;">
          ${m.sample || m.test ? `<tr><td align="center" bgcolor="${GOLD}" style="background-color:${GOLD}; padding:10px 20px; ${F} font-size:12px; letter-spacing:1.5px; font-weight:bold; color:#141208; text-transform:uppercase;">${m.test ? "Test email: these tickets don't get anyone in" : "Sample: example data only"}</td></tr>` : ""}
          ${header}
          <tr><td class="px" style="padding:32px 36px 8px 36px; ${SERIF} font-size:22px; line-height:28px; color:${INK}; text-align:center;">${esc(headline)}</td></tr>
          <tr><td class="px" style="padding:0 36px 24px 36px; ${F} font-size:16px; line-height:26px; color:${BODY};">
            <p style="margin:0 0 16px 0;">Dear ${esc(firstName)},</p>
            <p style="margin:0;">Thank you for getting tickets to ${esc(ev.title)} at ${esc(v.name)}. ${n === 1 ? "Your ticket is" : `Your ${n} tickets are`} below. Show the QR code${n === 1 ? "" : "s"} at the door from your phone or on paper.</p>
          </td></tr>
          <tr><td class="px" style="padding:0 36px 8px 36px;">
            <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="background-color:#12161f; border:1px solid ${GOLD};">
              <tr><td align="center" style="padding:14px 20px 6px 20px; ${F} font-size:11px; letter-spacing:2px; text-transform:uppercase; color:${GOLD};">Admission</td></tr>
              <tr><td align="center" style="padding:0 20px 14px 20px; ${SERIF} font-size:20px; line-height:26px; color:${INK};">${esc(ev.title)}</td></tr>
              <tr><td style="padding:0 8px;">
                <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="border-top:1px dashed #8a7018;">
                  <tr><td style="height:16px; line-height:16px; font-size:1px;">&nbsp;</td></tr>
                  ${label("Date")}${value(esc(longDate(ev.starts_local)))}
                  ${label("Time")}${value(esc(timeLine))}
                  ${ev.doors_local ? label("Doors") + value(esc(clock(ev.doors_local))) : ""}
                  ${label("Venue")}${value(`<a href="${esc(maps)}" target="_blank" style="color:${GOLD}; text-decoration:underline;">${esc(v.name)}, ${esc(v.address)}</a>`)}
                  ${v.floor ? label("Where inside") + value(esc(v.floor)) : ""}
                  ${label(n === 1 ? "Ticket" : "Tickets")}${value(m.items.map((i) => `${i.qty} × ${esc(i.name)}`).join("<br>"))}
                  ${label("Order")}${value(`${esc(m.order_ref)}${m.total_cents ? ` · ${money(m.total_cents)} paid` : " · free"}`, true)}
                </table>
              </td></tr>
            </table>
          </td></tr>
          ${section(n === 1 ? "Your ticket" : "Your tickets")}
          ${ticketBlocks}
          <tr><td align="center" class="px" style="padding:10px 36px 8px 36px;">
            <!--[if mso]><v:roundrect xmlns:v="urn:schemas-microsoft-com:vml" href="${esc(m.view_url)}" style="height:48px;v-text-anchor:middle;width:300px;" arcsize="12%" stroke="f" fillcolor="${GOLD}"><center style="color:#141208;font-family:Arial,sans-serif;font-size:16px;font-weight:bold;">View my tickets</center></v:roundrect><![endif]-->
            <!--[if !mso]><!--><a href="${esc(m.view_url)}" target="_blank" style="display:inline-block; background-color:${GOLD}; color:#141208; ${F} font-size:16px; font-weight:bold; line-height:48px; text-decoration:none; padding:0 36px; border-radius:6px;">View my tickets</a><!--<![endif]-->
          </td></tr>
          ${para("This button opens your tickets any time. Keep this email: the link is private to your order.", "8px 36px 8px 36px")}
          ${know.length ? section("Good to know") + `<tr><td class="px" style="padding:0 36px 8px 36px;">
            <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="background-color:#12161f; border:1px solid ${GOLD};">
              ${know.map((l, i) => `<tr><td style="padding:${i ? 0 : 16}px 18px ${i === know.length - 1 ? 16 : 10}px 18px; ${F} font-size:15px; line-height:24px; color:${BODY};">${esc(l)}</td></tr>`).join("")}
            </table></td></tr>` : ""}
          ${para(`We look forward to seeing you on ${esc(longDate(ev.starts_local).replace(/, \d{4}$/, ""))}.`)}
          ${m.support_email || v.phone ? para(`Questions? ${m.support_email ? `Email <a href="mailto:${esc(m.support_email)}" style="color:${GOLD}; text-decoration:underline;">${esc(m.support_email)}</a>` : ""}${m.support_email && v.phone ? " or call " : v.phone ? "Call " : ""}${v.phone ? `<a href="tel:${esc(v.phone.replace(/[^\d+]/g, ""))}" style="color:${GOLD}; text-decoration:underline;">${esc(v.phone)}</a>` : ""}.`, "16px 36px 8px 36px") : ""}
          <tr><td style="height:24px; line-height:24px; font-size:1px;">&nbsp;</td></tr>
          <tr><td align="center" bgcolor="#000000" style="background-color:#000000; padding:28px 36px 6px 36px;">
            <img src="${esc(m.logo_url)}" alt="GravCap Brewing" width="80" style="display:block; width:80px; height:auto; border:0; margin:0 auto;">
          </td></tr>
          <tr><td align="center" bgcolor="#000000" class="px" style="background-color:#000000; padding:8px 36px 36px 36px; ${F} font-size:13px; line-height:21px; color:#b8b0a0;">
            ${esc(v.name)} · ${esc(v.address)}<br>Payments are processed securely by Square.
          </td></tr>
        </table>
        <!--[if mso]></td></tr></table><![endif]-->
      </td>
    </tr>
  </table>
</body>
</html>`;
  const text = [
    m.test ? "TEST EMAIL: these tickets don't get anyone in.\n" : m.sample ? "SAMPLE: example data only.\n" : "",
    headline.toUpperCase(), "",
    `Dear ${firstName},`, "",
    `Thank you for getting tickets to ${ev.title} at ${v.name}. Show the QR code${n === 1 ? "" : "s"} at the door.`, "",
    `Date: ${longDate(ev.starts_local)}`, `Time: ${timeLine}`, ev.doors_local ? `Doors: ${clock(ev.doors_local)}` : null,
    `Venue: ${v.name}, ${v.address}`, v.floor ? `Where inside: ${v.floor}` : null,
    `Order: ${m.order_ref}${m.total_cents ? `, ${money(m.total_cents)} paid` : ""}`, "",
    ...m.tickets.map((t) => `${t.type}, ticket ${t.seq} of ${t.of}: ${t.code}`), "",
    `View my tickets (with QR codes): ${m.view_url}`, "",
    ...know, "",
    m.support_email ? `Questions? ${m.support_email}` : null,
    `${v.name} · ${v.address}`
  ].filter((l) => l !== null).join("\n");
  return { subject, html, text };
}

// ---------------- sending ----------------
/** Whether a real send can happen, and if not, why (shown in Ticket settings). */
export function emailReadiness(env, cfg) {
  if (env.EVENT_TICKETS !== "1") return { live: false, reason: "Sample mode: emails are saved as previews, never sent." };
  if (cfg.email_provider !== "brevo") return { live: false, reason: "No email provider chosen yet: emails are saved as previews." };
  if (!env.BREVO_API_KEY) return { live: false, reason: "The BREVO_API_KEY secret isn't set yet: emails are saved as previews." };
  if (!cfg.email_from) return { live: false, reason: "Add the From address (a sender verified in Brevo)." };
  return { live: true, reason: `Sending through Brevo as ${cfg.email_from_name || "GravCap Brewing"} <${cfg.email_from}>.` };
}
/** Brevo transactional email (POST /v3/smtp/email). Returns { id }. Tests inject env.EMAIL_FETCH. */
export async function sendViaBrevo(env, cfg, { to, toName, subject, html, text }) {
  const f = env.EMAIL_FETCH || fetch;
  const body = {
    sender: { name: cfg.email_from_name || "GravCap Brewing", email: cfg.email_from },
    to: [{ email: to, ...(toName ? { name: toName } : {}) }],
    subject, htmlContent: html, textContent: text, tags: ["event-tickets"]
  };
  if (cfg.email_reply_to) body.replyTo = { email: cfg.email_reply_to };
  const res = await f("https://api.brevo.com/v3/smtp/email", {
    method: "POST", headers: { "api-key": env.BREVO_API_KEY, "content-type": "application/json", accept: "application/json" }, body: JSON.stringify(body)
  });
  let d = {}; try { d = await res.json(); } catch { /* none */ }
  if (!res.ok) throw new Error(`Brevo said ${res.status}${d.message ? `: ${d.message}` : ""}`);
  return { id: d.messageId || null };
}
