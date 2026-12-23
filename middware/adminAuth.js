// ============================================================================
// middware/adminAuth.js
//
// Extra rules for managing users and roles, on top of the route's own check
// (lib/access/rules.js):
//
//   requireAdminMenu(...menus)  loads the caller's access into req.admin
//   adminAccess(req, menus, action)
//                               the same without answering, for routes that
//                               also serve a user's own profile
//   denyTopAdmin(req, res, what, roleName)
//                               refuses (403) to touch a top administrator's
//                               role or account that can do more than the caller
//   denyStrongerRole(req, res, role)
//                               refuses to give someone a role that can do more
//                               than the caller, so nobody can lift themselves
//                               up through a second account
//
// HICAD, the one super admin, is hidden: it is "not found" to everybody but
// HICAD members, who manage each other in Control User.
//
// Use after verifyToken.
// ============================================================================

const pool = require("../config/db");
const store = require("../lib/access/store");
const mfa = require("../lib/mfa");

function deny(res, status, msg, code) {
  return res.status(status).json({ success: false, error: msg, message: msg, ...(code ? { code } : {}) });
}

function sameUser(a, b) {
  const x = String(a == null ? "" : a).trim().toLowerCase();
  return !!x && x === String(b == null ? "" : b).trim().toLowerCase();
}

async function adminAccess(req, menus, action = "view") {
  const no = (reason, more = {}) => ({ role: null, system: false, allowed: false, reason, perms: new Map(), ...more });
  if (!req.current_class || !req.user_id) return no("login");
  const a = await store.load(req.user_id);
  if (!a.active) return no("inactive");
  const me = { role: a.role, system: a.system, perms: a.perms, roleId: a.roleId };
  if (!menus.some((m) => store.can(a, m, action))) return { ...me, allowed: false, reason: "menu" };
  if (!(await mfa.satisfied(req.token_payload, a.mfa))) return { ...me, allowed: false, reason: "mfa" };
  return { ...me, allowed: true, reason: null };
}

const REASONS = {
  login: "Log in to a payroll class first.",
  inactive: "Your account is not active. Log in again or ask an administrator.",
  menu: "Your role is not allowed to do this. Ask an administrator for access.",
  mfa: "Confirm your second sign-in step to continue.",
};

function requireAdminMenu(...menus) {
  return async (req, res, next) => {
    try {
      const access = await adminAccess(req, menus);
      if (!access.allowed) return deny(res, 403, REASONS[access.reason], access.reason === "mfa" ? "MFA_REQUIRED" : undefined);
      req.admin = access;
      return next();
    } catch (err) {
      console.error("adminAuth check failed:", err.message);
      return deny(res, 500, "Could not check your access.");
    }
  };
}

/** What the role can do that the caller cannot, and whether it is a top one. */
async function compare(req, roleName) {
  const [r] = await store.q(`SELECT id FROM ${store.t("roles")} WHERE name = ? LIMIT 1`, [roleName]);
  const perms = r ? await store.rolePermissions(r.id) : new Map();
  return { more: store.exceeds(perms, (req.admin || req.access).perms), top: store.levelFor(perms) === store.STRONG };
}

async function denyTopAdmin(req, res, what, roleName) {
  if ((req.admin || req.access).system) return false;
  const { more, top } = await compare(req, roleName);
  if (!top || !more.length) return false;
  deny(res, 403, `${roleName} is an administrator role that can do more than yours, so you cannot ${what}.`);
  return true;
}

async function denyStrongerRole(req, res, roleName) {
  const me = req.admin || req.access;
  if (me.system) return false; // recovery: it must be able to restore an administrator
  const { more } = await compare(req, roleName);
  if (!more.length) return false;
  deny(res, 403, `The role ${roleName} can do more than yours, so you cannot give it to someone.`);
  return true;
}

/**
 * The role's name as the roles table spells it, or null when there is no
 * such role. MySQL compares names ignoring case, accents and trailing
 * spaces. HICAD is found only for a HICAD member (asSystem): nobody else
 * can give it.
 */
async function canonicalRole(name, asSystem = false) {
  const n = String(name == null ? "" : name).trim();
  if (!n) return null;
  const [rows] = await pool.query("SELECT name FROM roles WHERE name = ? AND (is_system = 0 OR ?) LIMIT 1", [n, asSystem ? 1 : 0]);
  return rows.length ? rows[0].name : null;
}

module.exports = {
  requireAdminMenu, adminAccess, denyTopAdmin, denyStrongerRole, canonicalRole, sameUser, deny, REASONS,
};
