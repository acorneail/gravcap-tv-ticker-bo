#!/usr/bin/env node
// Create (or reset) the first manager login, or issue a one-time set-password link.
// Usage:
//   npm run seed:admin -- --email you@example.com --name "Aaron" [--remote]
//   npm run seed:admin -- --invite --email you@example.com --name "Aaron" --base-url https://....workers.dev [--remote]
// Password mode reads GRAVCAP_ADMIN_PASSWORD, or generates one and prints it once.
// --invite never creates or prints a password; it prints a 7-day set-password link once.
import { execFileSync } from "node:child_process";
import { writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hashPassword, randomToken, passwordProblems, sha256 } from "../src/lib/crypto.js";

const args = process.argv.slice(2);
const arg = (k) => { const i = args.indexOf(`--${k}`); return i === -1 ? null : args[i + 1]; };
const email = (arg("email") || "").trim().toLowerCase();
const name = (arg("name") || "Manager").trim();
const remote = args.includes("--remote");
const invite = args.includes("--invite");
const baseUrl = (arg("base-url") || process.env.APP_BASE_URL || "").replace(/\/$/, "");
if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) { console.error("Pass --email you@example.com"); process.exit(1); }

function runSql(sql) {
  const dir = mkdtempSync(join(tmpdir(), "gravcap-seed-"));
  const file = join(dir, "seed.sql");
  writeFileSync(file, sql, { mode: 0o600 });
  try {
    execFileSync("npx", ["wrangler", "d1", "execute", "DB", remote ? "--remote" : "--local", "--file", file], {
      stdio: ["ignore", "ignore", "inherit"],
      env: process.env
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
const q = (s) => "'" + String(s).replace(/'/g, "''") + "'";

if (invite) {
  if (!/^https?:\/\//.test(baseUrl)) { console.error("Pass --base-url https://your-worker.subdomain.workers.dev"); process.exit(1); }
  const token = randomToken(32);
  const expires = new Date(Date.now() + 7 * 86400 * 1000).toISOString();
  const tokenHash = await sha256(token);
  const sql = `DELETE FROM invites WHERE email = ${q(email)} AND used_at IS NULL;
INSERT INTO invites (token_hash, email, name, role, expires_at, created_by) VALUES (${q(tokenHash)}, ${q(email)}, ${q(name)}, 'admin', ${q(expires)}, NULL);`;
  runSql(sql);
  const url = `${baseUrl}/invite.html#${token}`;
  console.log(`Manager set-password link ready for ${email} (${remote ? "live" : "local"} database).`);
  console.log(`It works once and expires ${new Date(expires).toLocaleDateString("en-US")} (7 days).`);
  console.log(url);
  process.exit(0);
}

let password = process.env.GRAVCAP_ADMIN_PASSWORD;
let generated = false;
if (!password) { password = randomToken(15); generated = true; }
const problem = passwordProblems(password);
if (problem) { console.error(problem); process.exit(1); }

const hash = await hashPassword(password);
const sql = `INSERT INTO users (email, name, role, password_hash) VALUES (${q(email)}, ${q(name)}, 'admin', ${q(hash)})
ON CONFLICT(email) DO UPDATE SET role='admin', password_hash=excluded.password_hash, disabled=0, name=excluded.name;
DELETE FROM sessions WHERE user_id = (SELECT id FROM users WHERE email = ${q(email)});`;
runSql(sql);
console.log(`Manager login ready for ${email} (${remote ? "live" : "local"} database).`);
if (generated) console.log(`Temporary password (shown once, save it in your password manager): ${password}`);
