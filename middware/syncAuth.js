// ============================================================
// Payslip Sync — who may use /api/sync, and who did what
// middware/syncAuth.js
//
// Contract (navy-payslip-sync docs, security.md): Upload, Go live,
// Withdraw and Roll back need the sync role; approving an exporter
// needs a super admin. Hiding the menu is not enough: the API checks
// the role itself on every call.
//
//   requireSync       payroll login whose role has the Payslip Sync menu
//   requireSyncAdmin  ... with "approve" on it (approve exporter keys)
//
// The action each call needs is in lib/access/rules.js. SYNC_ADMIN_ROLES and
// SYNC_MENU_KEYS in .env are no longer read: tick Payslip Sync > Approve in
// Role Management instead.
//
// Use after verifyToken.
// ============================================================

const db = require("../services/sync/db");
const store = require("../lib/access/store");

const MENU = "payslip-sync";
const roleOf = (req) => String((req.access && req.access.role) || req.user_role || "").trim();
const isSyncAdmin = (req) => store.can(req.access, MENU, "approve");

function deny(res, status, code, message) {
  return res.status(status).json({ success: false, code, message });
}

/** A payroll user, not a staff member logged in to print a payslip. */
function payrollLogin(req, res) {
  if (!req.current_class) {
    deny(res, 403, "forbidden", "Payslip Sync needs a payroll login.");
    return false;
  }
  if (!roleOf(req)) {
    deny(res, 403, "forbidden", "Your role could not be read. Log in again.");
    return false;
  }
  return true;
}

async function requireSync(req, res, next) {
  try {
    if (!payrollLogin(req, res)) return;
    req.access = req.access || (await store.load(req.user_id));
    if (store.can(req.access, MENU, "view")) {
      await db.refreshClasses(); // payroll classes from py_payrollclass (cached 60 s)
      return next();
    }
    return deny(res, 403, "forbidden", "Your role does not have access to Payslip Sync.");
  } catch (e) {
    console.error("❌ /api/sync role check:", e.message);
    return deny(res, 500, "error", "Could not check your access to Payslip Sync.");
  }
}

async function requireSyncAdmin(req, res, next) {
  if (!payrollLogin(req, res)) return;
  req.access = req.access || (await store.load(req.user_id));
  if (!isSyncAdmin(req)) return deny(res, 403, "forbidden", "Your role may not approve an exporter.");
  await db.refreshClasses();
  return next();
}

/** Name recorded in the log columns (uploaded_by, published_by, ...). */
function actor(req) {
  return String(req.user_fullname || req.user_name || req.user_id || "unknown").slice(0, 100);
}

/** For the Console: what this user may do. */
function access(req) {
  return { role: roleOf(req) || null, admin: isSyncAdmin(req) };
}

module.exports = { requireSync, requireSyncAdmin, isSyncAdmin, actor, access };
