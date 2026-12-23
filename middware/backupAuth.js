// ============================================================================
// middware/backupAuth.js
//
//   requireMenu(key)    the caller's role may view that menu. The action
//                       (download, delete, restore …) is checked before this,
//                       by the route's line in lib/access/rules.js.
//   isSuperAdmin(req)   the hidden system owner. Only it may restore master
//                       data or program code, because that changes every
//                       payroll class, including who may do what.
//
// Use after verifyToken.
// ============================================================================

const store = require("../lib/access/store");

function requireMenu(menuKey) {
  return async (req, res, next) => {
    try {
      const access = req.access || (await store.load(req.user_id));
      if (req.current_class && store.can(access, menuKey, "view")) {
        req.access = access;
        return next();
      }
      return res.status(403).json({ success: false, error: "Your role is not allowed to do this. Ask an administrator for access." });
    } catch (err) {
      console.error("backupAuth check failed:", err.message);
      return res.status(500).json({ success: false, error: "Could not check your access." });
    }
  };
}

const isSuperAdmin = (req) => !!(req.access && req.access.system);

/** Forget cached role checks (after roles or permissions are restored). */
const clearCache = () => store.clear();

module.exports = { requireMenu, isSuperAdmin, clearCache };
