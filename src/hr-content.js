// Handbook + acknowledgment content, built from Aaron's verbatim text (src/data/handbook.js), and the hashes that go on signatures.
import { HANDBOOK_SRC, ACK_SRC } from "./data/handbook.js";

/** SHA-256 as lowercase hex (string or bytes). */
export async function sha256Hex(data) {
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
  return [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export const HANDBOOK_VERSION = 1;
export const HANDBOOK_EFFECTIVE = "2026-11-26";
export const ACK_VERSION = 1;
export const ESIGN_STATEMENT = "I agree to sign this document electronically. I understand my typed name and drawn signature have the same effect as a handwritten signature.";
export const COMPANY = { name: "GRAVEL CAPITAL BREWING", sub: "GravCap Brewstillery", address: "14 N. Washington Street, Oxford, MI 48371" };
// The wording the owners added around Aaron's text when it became an in-app form. Aaron's policy text itself is unchanged.
export const ACK_APP_NOTE = "Your signed copy is saved in the app and you can download it any time. A copy is placed in your personnel file.";

export function effectiveLong(iso = HANDBOOK_EFFECTIVE) {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d, 12)).toLocaleDateString("en-US", { timeZone: "UTC", month: "long", day: "numeric", year: "numeric" });
}

/** The handbook as shown to people. The attorney disclaimer is included only when `forOwner` is true. */
export function handbookContent({ forOwner = false } = {}) {
  const out = {
    title: "Employee Handbook & Policies and Procedures",
    version: HANDBOOK_VERSION,
    effective_date: HANDBOOK_EFFECTIVE,
    effective_long: effectiveLong(),
    head: HANDBOOK_SRC.head.filter((l) => !/^Effective Date:/.test(l)),
    sections: HANDBOOK_SRC.sections
  };
  if (forOwner) out.owner_disclaimer = HANDBOOK_SRC.disclaimer;
  return out;
}

export function ackContent() {
  return {
    title: "Employee Handbook Acknowledgment Form",
    version: ACK_VERSION,
    handbook_version: HANDBOOK_VERSION,
    effective_date: HANDBOOK_EFFECTIVE,
    effective_long: effectiveLong(),
    head: ACK_SRC.head,
    intro: ACK_SRC.intro,
    lead: ACK_SRC.lead,
    bullets: ACK_SRC.bullets,
    esign: ESIGN_STATEMENT,
    app_note: ACK_APP_NOTE
  };
}

// Canonical text = exactly what a person read, so the hash changes if any wording changes.
export function ackCanonicalText() {
  const a = ackContent();
  return [a.title, `v${a.version}`, `handbook v${a.handbook_version} effective ${a.effective_date}`, a.head.join("\n"), a.intro, a.lead, ...a.bullets.map((b) => `• ${b}`), a.esign].join("\n");
}
export function handbookCanonicalText() {
  const h = handbookContent();
  return [h.title, `v${h.version}`, `effective ${h.effective_date}`, h.head.join("\n"),
    ...h.sections.map((s) => `${s.n}. ${s.title}\n` + s.blocks.map((b) => (b.bullet ? `• ${b.bullet}` : b.p)).join("\n"))].join("\n\n");
}
export const ackHash = () => sha256Hex(ackCanonicalText());
export const handbookHash = () => sha256Hex(handbookCanonicalText());

// Owner-only review notes: the handbook's 2026 numbers checked against official sources on Nov 26, 2026.
// status: ok = matches · note = matches, but something to know · flag = a gap or difference to decide on · unchecked = outside this check.
// Nothing in Aaron's wording was changed because of these notes.
export const FACT_CHECK_DATE = "2026-11-26";
export const FACT_CHECK = [
  { topic: "Minimum wage in 2026", handbook: "$13.73 per hour", official: "$13.73 per hour from Jan 1, 2026.", status: "ok",
    source: { label: "Michigan LEO, minimum wage notice; MCL 408.934", url: "https://www.michigan.gov/leo/news/2025/12/08/michigans-minimum-wage-set-to-increase-on-jan-1-2026" } },
  { topic: "Tipped cash wage in 2026", handbook: "$5.49 per hour if tips bring pay up to the full minimum wage", official: "$5.49 per hour (40% of $13.73), as long as the employee gets at least $8.24 an hour in tips.", status: "ok",
    source: { label: "Michigan LEO Minimum Wage FAQ; MCL 408.934d", url: "https://www.michigan.gov/leo/bureaus-agencies/ber/wage-and-hour/frequently-asked-questions/wage-and-hour/minimum-wage-and-overtime-faq" } },
  { topic: "\"Rates increase on January 1, 2027\"", handbook: "Increase on Jan 1, 2027 (no numbers given)", official: "$15.00 minimum wage; tipped cash wage $6.30 (42%), tips of at least $8.70 an hour.", status: "ok",
    note: "Correct. You may want to print the 2027 numbers in the handbook before January.", source: { label: "MCL 408.934", url: "https://www.legislature.mi.gov/Laws/MCL?objectName=mcl-408-934" } },
  { topic: "Tip credit paperwork", handbook: "\"Tip credit rules apply and must be followed\"", official: "To pay the tipped wage, the employer must tell the employee about the tip rules in writing at or before hire AND get the employee's written consent. Tips must also be reported for payroll tax.", status: "flag",
    note: "The handbook doesn't contain that written notice and consent. Consider a separate tip-credit notice for servers and bartenders to sign (it can be added here as a signature-required document). Also: if you add a service charge, Michigan requires written notice of how it's distributed.", source: { label: "MCL 408.934d(1)(e) and (5)", url: "https://www.legislature.mi.gov/Laws/MCL?objectName=mcl-408-934d" } },
  { topic: "Tip sharing", handbook: "Voluntary, among eligible non-managerial service staff", official: "Voluntary sharing is allowed with staff in the chain of service whose duties aren't primarily managerial or supervisory. Tips belong to the employee.", status: "ok",
    source: { label: "MCL 408.934d(1)(d) and (4)", url: "https://www.legislature.mi.gov/Laws/MCL?objectName=mcl-408-934d" } },
  { topic: "Sick time: 1 hour per 30 hours worked", handbook: "1 hour for every 30 hours worked", official: "Same.", status: "ok",
    source: { label: "MCL 408.963; Michigan LEO Earned Sick Time FAQ", url: "https://www.michigan.gov/leo/bureaus-agencies/ber/wage-and-hour/frequently-asked-questions/wage-and-hour/earned-sick-time-faqs" } },
  { topic: "Sick time use caps", handbook: "40 hours for 10 or fewer employees, 72 hours for larger employers", official: "Same. A small business is 10 or fewer employees, counting part-time, temporary and owners who are employees. At 11 or more employees for 20 or more workweeks (this year or last), the 72-hour cap applies.", status: "note",
    note: "Matches. Keep an eye on headcount as you hire.", source: { label: "MCL 408.963(2)-(5)", url: "https://www.legislature.mi.gov/Laws/MCL?objectName=MCL-408-963" } },
  { topic: "Sick time waiting period", handbook: "Up to 120 days for new hires", official: "Up to 120 calendar days before using accrued time, for people hired on or after Feb 21, 2025. They still accrue during the wait. If you give hours up front instead of accruing, there's no wait.", status: "note",
    note: "Matches. The waiting period only applies to the accrual method.", source: { label: "MCL 408.963(6)", url: "https://www.legislature.mi.gov/Laws/MCL?objectName=MCL-408-963" } },
  { topic: "Alcohol service rules (MLCC)", handbook: "Server-trained supervisor on duty, ID anyone who appears under 30", official: "Not checked. This review covered only the wage, tipped wage and sick time numbers.", status: "unchecked", note: "Have your attorney or the MLCC confirm these." }
];
