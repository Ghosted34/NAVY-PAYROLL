"use strict";
// ============================================================================
// lib/access/store.js
//
// What a payroll user may do, read from the master database on every request
// (never from the login token), so a change of role, status or permission
// applies at once.
//
// No role skips the checks. HICAD (roles.is_system, hidden) is the one super
// admin: it may do everything (systemPermissions below); its ticks are ignored.
// A role that can change users, roles or permissions, or run a restore, is a
// top administrator (mfa STRONG).
// ============================================================================

const pool = require("../../config/db");

const ACTIONS = ["view", "create", "edit", "delete", "approve", "export"];

// HICAD: every page and every action. Written out here, not a way round the
// checks: it still needs its 2FA, and everything it does is in the audit trail.
let everything = null;
function systemPermissions() {
  if (!everything) {
    everything = new Map();
    for (const rule of Object.values(require("./rules"))) {
      const m = /^([a-z0-9|-]+):(\w+)/.exec(rule);
      if (m && ACTIONS.includes(m[2])) for (const k of m[1].split("|")) everything.set(k, new Set(ACTIONS));
    }
    // menus and pages that are not on a route of their own
    for (const k of ["dashboard", "administration", "personel-profile", "data-entry", "file-update", "payrollcalculations",
      "reference-tables", "utilities", "reports", "audit-trail", "irregular-one-off-payments", "emolument-form-processing"])
      everything.set(k, new Set(ACTIONS));
  }
  return everything;
}

// Any change right on these makes a role a top administrator for 2FA.
const TOP_MENUS = ["role-management", "create-user", "control-user", "database-restore"];
// Any right on these makes it an administrator.
const ADMIN_MENUS = [
  ...TOP_MENUS, "admin-audit", "payroll-class-setup", "switch-payroll-class",
  "change-payroll-class", "change-registration-number", "company-profile",
  "monthly-yearly-processing", "yearly-processing", "database-backup",
  "payslip-sync", "ippis-payments",
];
const NONE = 0, EMAIL = 1, STRONG = 2;

const CACHE_MS = 15 * 1000;
const permCache = new Map(); // role id → { perms, at }

const t = (name) => `\`${String(pool.getMasterDb()).replace(/`/g, "``")}\`.\`${name}\``;
const q = async (sql, params) => (await pool.rawQuery(sql, params))[0];

async function rolePermissions(roleId) {
  const hit = permCache.get(roleId);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.perms;
  const rows = await q(
    `SELECT m.menu_key, ${ACTIONS.map((a) => `p.can_${a}`).join(", ")}
       FROM ${t("role_menu_permissions")} p JOIN ${t("menu_items")} m ON m.id = p.menu_item_id
      WHERE p.role_id = ?`, [roleId]);
  const perms = new Map();
  for (const r of rows) {
    const set = perms.get(r.menu_key) || new Set();
    // Nothing without view: the page itself could not be opened.
    if (Number(r.can_view)) for (const a of ACTIONS) if (Number(r[`can_${a}`])) set.add(a);
    if (set.size) perms.set(r.menu_key, set);
  }
  permCache.set(roleId, { perms, at: Date.now() });
  return perms;
}

/** The 2FA level a set of permissions calls for. */
function levelFor(perms) {
  for (const m of TOP_MENUS) {
    const s = perms.get(m);
    if (s && [...s].some((a) => a !== "view" && a !== "export")) return STRONG;
  }
  return ADMIN_MENUS.some((m) => perms.has(m)) ? EMAIL : NONE;
}

/** The access of one payroll user; { active: false } when there is none. */
async function load(userId) {
  const none = { userId, active: false, role: null, system: false, perms: new Map(), mfa: NONE };
  const rows = await q(
    `SELECT u.user_id, u.status, u.expiry_date, r.id AS role_id, r.name AS role_name, r.is_system, r.mfa_level
       FROM ${t("users")} u LEFT JOIN ${t("roles")} r ON r.name = u.user_role
      WHERE u.user_id = ? LIMIT 1`, [userId]);
  const u = rows[0];
  if (!u || !u.role_id) return none;
  if (String(u.status || "active").trim().toLowerCase() !== "active") return none;
  if (u.expiry_date) {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    if (new Date(u.expiry_date) < today) return none;
  }
  const system = !!Number(u.is_system);
  const perms = system ? systemPermissions() : await rolePermissions(u.role_id);
  const set = { email: EMAIL, strong: STRONG }[u.mfa_level] || NONE; // can raise, never lower
  const mfa = system ? STRONG : Math.max(set, levelFor(perms));
  return { userId: u.user_id, active: true, role: u.role_name, roleId: u.role_id, system, perms, mfa };
}

const can = (access, menu, action) =>
  !!(access && access.active && access.perms.get(menu) && access.perms.get(menu).has(action));

/** Permissions in `a` that are not in `b`, as ["menu:action", …]. */
function exceeds(a, b) {
  const out = [];
  for (const [m, s] of a) for (const x of s) if (!(b.get(m) && b.get(m).has(x))) out.push(`${m}:${x}`);
  return out;
}

const clear = () => permCache.clear();

/** Has the Phase 2 migration run? Everything is refused until it has. */
async function ready() {
  const rows = await q(
    `SELECT COUNT(*) AS n FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = ? AND ((TABLE_NAME = 'roles' AND COLUMN_NAME = 'is_system')
         OR (TABLE_NAME = 'role_menu_permissions' AND COLUMN_NAME = 'can_approve')
         OR (TABLE_NAME = 'user_mfa' AND COLUMN_NAME = 'reset_at')
         OR (TABLE_NAME = 'admin_audit_log' AND COLUMN_NAME = 'hash'))`, [pool.getMasterDb()]);
  return Number(rows[0].n) === 4;
}

module.exports = {
  ACTIONS, systemPermissions, NONE, EMAIL, STRONG,
  load, can, exceeds, rolePermissions, levelFor, clear, ready, t, q,
};
