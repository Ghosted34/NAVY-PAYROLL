#!/usr/bin/env node
"use strict";
// ============================================================================
// scripts/access-admin.js: access control jobs done on the server itself.
//
//   node scripts/access-admin.js check                 before and after release
//   node scripts/access-admin.js owner <service no>    make this payroll user
//                                                      the hidden system owner
//   node scripts/access-admin.js set-role <service no> <ROLE>   move someone off
//                                                      HICAD to another role
//   node scripts/access-admin.js suspend <service no>  close a HICAD account
//   node scripts/access-admin.js reset-2fa <service no>   lost phone and codes
//   node scripts/access-admin.js verify-audit
//
// These are the only way to give someone the system-owner role or to reset its
// 2FA, so they need access to the server. Each change is in the audit trail.
// ============================================================================

const os = require("os");
const pool = require("../config/db");

const [cmd, id, arg] = process.argv.slice(2);
const by = { actor: `server:${os.userInfo().username}`, target: id };

async function check(store, mfa) {
  const { q, t } = store;
  const [m] = await q("SELECT COUNT(*) AS n FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'roles' AND COLUMN_NAME = 'is_system'", [pool.getMasterDb()]);
  const migrated = Number(m.n) > 0;
  console.log(migrated ? "Migration: done\n" : "Migration: NOT run yet\n");
  const users = await q(`SELECT u.user_id, u.full_name, u.status, u.user_role, e.email FROM ${t("users")} u LEFT JOIN ${t("hr_employees")} e ON e.Empl_ID = u.user_id ORDER BY u.user_role, u.user_id`);
  const roles = await q(`SELECT * FROM ${t("roles")} ORDER BY name`);
  const hicad = users.filter((u) => String(u.user_role).trim().toUpperCase() === "HICAD" && u.status === "active");
  console.log(`People on the HICAD role (${hicad.length}). Each needs an account of their own, never a shared one:`);
  for (const u of hicad) console.log(`   ${u.user_id}  ${u.full_name || ""}`);
  console.log("\nRole".padEnd(31) + "Active users  Manages roles");
  const admins = [];
  for (const r of roles) {
    const n = users.filter((u) => u.status === "active" && String(u.user_role).trim().toLowerCase() === r.name.trim().toLowerCase());
    const [x] = await q(`SELECT COUNT(*) AS n FROM ${t("role_menu_permissions")} p JOIN ${t("menu_items")} i ON i.id = p.menu_item_id WHERE p.role_id = ? AND i.menu_key = 'role-management'`, [r.id]);
    const manages = Number(x.n) > 0 && r.name.toUpperCase() !== "HICAD";
    if (manages) admins.push(...n);
    console.log(`${r.name.padEnd(30)} ${String(n.length).padEnd(13)} ${manages ? "yes" : ""}`);
  }
  const problems = [];
  if (hicad.length + admins.length < 2) problems.push("Only one active user can manage roles and users. Have at least two, so nobody is locked out.");
  const noRole = users.filter((u) => u.status === "active" && !roles.some((r) => r.name.trim().toLowerCase() === String(u.user_role || "").trim().toLowerCase()));
  if (noRole.length) problems.push(`${noRole.length} active user(s) have a role that does not exist and will be refused: ${noRole.map((u) => u.user_id).join(", ")}`);
  if (migrated) {
    for (const u of users.filter((x) => x.status === "active")) if ((await mfa.required(u.user_id)) && !u.email) problems.push(`${u.user_id} needs 2FA but has no e-mail address on their personnel record.`);
  }
  console.log(problems.length ? `\nTo sort out before release:\n - ${problems.join("\n - ")}` : "\nNothing to sort out.");
}

async function main() {
  for (let i = 0; i < 100 && !pool.getMasterDb(); i++) await new Promise((r) => setTimeout(r, 100));
  const store = require("../lib/access/store");
  const mfa = require("../lib/mfa");
  const audit = require("../lib/auditTrail");
  if (cmd === "check") return check(store, mfa);
  if (cmd === "verify-audit") {
    const v = await audit.verify();
    console.log(v.ok ? `The audit trail is intact: ${v.checked} entries.${v.locked ? "" : " Its no-change triggers are missing."}` : `PROBLEM: ${v.problem}`);
    process.exitCode = v.ok ? 0 : 2;
    return;
  }
  const { q, t } = store;
  if ((cmd === "set-role" && id && arg) || (cmd === "suspend" && id)) {
    const [u] = await q(`SELECT user_id FROM ${t("users")} WHERE user_id = ?`, [id]);
    if (!u) throw new Error(`${id} is not a payroll user.`);
    if (cmd === "suspend") {
      await audit.record(null, { ...by, action: "account suspended on the server" });
      await q(`UPDATE ${t("users")} SET status = 'suspended', token = NULL WHERE user_id = ?`, [u.user_id]);
      console.log(`${u.user_id} is suspended.`);
    } else {
      const [r] = await q(`SELECT name, is_system FROM ${t("roles")} WHERE name = ?`, [arg]);
      if (!r || Number(r.is_system)) throw new Error(r ? "Use: owner <service no>" : `There is no role called ${arg}.`);
      await audit.record(null, { ...by, action: "role changed on the server", detail: r.name });
      await q(`UPDATE ${t("users")} SET user_role = ?, token = NULL WHERE user_id = ?`, [r.name, u.user_id]);
      console.log(`${u.user_id} now has the role ${r.name}.`);
    }
    return;
  }
  if ((cmd === "owner" || cmd === "reset-2fa") && id) {
    const [u] = await q(`SELECT user_id FROM ${t("users")} WHERE user_id = ?`, [id]);
    if (!u && cmd === "owner") throw new Error(`${id} is not a payroll user.`);
    if (cmd === "owner") {
      const [r] = await q(`SELECT name FROM ${t("roles")} WHERE is_system = 1 LIMIT 1`);
      if (!r) throw new Error("There is no system-owner role.");
      await audit.record(null, { ...by, action: "system owner given" });
      await q(`UPDATE ${t("users")} SET user_role = ?, token = NULL WHERE user_id = ?`, [r.name, u.user_id]);
      console.log(`${u.user_id} is now a system owner. They set up 2FA at their next sign-in.`);
    } else {
      await audit.record(null, { ...by, action: "2FA reset on the server" });
      await mfa.reset(u ? u.user_id : id);
      console.log(`2FA reset for ${id}.`);
    }
    return;
  }
  console.log("Usage: node scripts/access-admin.js check | owner <service no> | set-role <service no> <ROLE> | suspend <service no> | reset-2fa <service no> | verify-audit");
  process.exitCode = 1;
}

main().catch((e) => { console.error("❌", e.message); process.exitCode = 1; })
  .finally(async () => { await require("../lib/auditTrail").end().catch(() => {}); process.exit(); });
