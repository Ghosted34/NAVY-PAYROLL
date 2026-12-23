"use strict";
// Run once after the routes are mounted. Says plainly when something needed
// for access control is missing; nothing is opened because of it.
const guard = require("./guard");
const store = require("./store");
const audit = require("../auditTrail");
const pool = require("../../config/db");

async function check() {
  const missing = guard.seen.filter((r) => !r.rule).map((r) => r.key);
  if (missing.length) console.error(`⛔ ${missing.length} route(s) have no access rule and are refused:\n   ${missing.join("\n   ")}`);
  try {
    // The database pool opens in the background as the app starts.
    for (let i = 0; i < 60 && !pool.getMasterDb(); i++) await new Promise((r) => setTimeout(r, 500));
    if (!(await store.ready())) {
      console.error("⛔ The Phase 2 migration has not run: all payroll and administrator access is refused.\n   Run: npm run migrate:up officers");
      return false;
    }
    await audit.ensureTriggers().catch((e) => console.error("⚠️  The audit trail's no-change triggers are missing (the database user needs the TRIGGER privilege):", e.message));
    const v = await audit.verify();
    if (!v.ok) console.error("⛔ ADMIN AUDIT TRAIL:", v.problem);
  } catch (err) {
    console.error("⛔ Access control check failed:", err.message);
    return false;
  }
  for (const [name, use] of [["MFA_KEY", "2FA secrets"], ["AUDIT_KEY", "the audit trail"]])
    if (!process.env[name]) console.warn(`⚠️  ${name} is not set in .env: ${use} use a key made from JWT_SECRET, so changing JWT_SECRET would break them.`);
  return true;
}
module.exports = { check };
