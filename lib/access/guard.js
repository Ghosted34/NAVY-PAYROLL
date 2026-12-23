"use strict";
// ============================================================================
// lib/access/guard.js
//
// Puts the check from lib/access/rules.js on every route as it is mounted.
// Deny by default: a route with no rule answers 403 to everyone.
//
//   guarded(app)                    use() that protects each router it mounts
//   requirePermission(menu, action) the same check, for a route by hand
//   authorise(req, rule)            the decision alone: null, or { status, … }
// ============================================================================

const verifyToken = require("../../middware/authentication");
const rules = require("./rules");
const store = require("./store");
const mfa = require("../mfa");
const audit = require("../auditTrail");
const input = require("./input");
const { fetchEmolRoles } = require("../../middware/emolumentAuth");

const refuse = (code, message, status = 403) => ({ status, code, message });
const FORBIDDEN = refuse("FORBIDDEN", "Your role is not allowed to do this. Ask an administrator for access.");
const INACTIVE = refuse("INACTIVE", "Your payroll account is not active. Ask an administrator.");
const NO_CLASS = refuse("NO_CLASS", "Log in to a payroll class to use this.");
const MFA = refuse("MFA_REQUIRED", "Confirm your second sign-in step to continue.");

function parse(rule) {
  if (["public", "login", "handler", "payroll"].includes(rule)) return { type: rule };
  if (rule.startsWith("emol:")) return { type: "emol", roles: rule.slice(5).split(",") };
  const m = /^([a-z0-9|-]+):(\w+)(@login)?$/.exec(rule);
  if (!m || !store.ACTIONS.includes(m[2])) throw new Error(`Bad access rule "${rule}"`);
  return { type: "menu", menus: m[1].split("|"), action: m[2], anyLogin: !!m[3] };
}

/** null when allowed. Needs verifyToken first (except for public/handler). */
async function authorise(req, r) {
  if (r.type === "public" || r.type === "handler") return null;
  if (!req.user_id) return refuse("LOGIN", "Please Log In", 401);
  if (r.type === "login") return null;

  if (r.type === "emol") {
    const roles = await fetchEmolRoles(req.user_id);
    const fits = roles.filter((x) => x.role === "EMOL_ADMIN" || r.roles.includes("ANY") || r.roles.includes(x.role));
    if (!fits.length) return FORBIDDEN;
    // Someone with two roles keeps the one whose second step is done.
    for (const x of fits) if (await mfa.satisfied(req.token_payload, mfa.emolLevel(x.role))) return null;
    return MFA;
  }

  if (!req.current_class && !r.anyLogin) return NO_CLASS;
  const access = await store.load(req.user_id);
  if (!access.active) return r.anyLogin ? FORBIDDEN : INACTIVE;
  req.access = access;
  req.user_role = access.role; // the role now, not the one in the token
  if (r.type === "menu" && !r.menus.some((m) => store.can(access, m, r.action))) return FORBIDDEN;
  if (!(await mfa.satisfied(req.token_payload, access.mfa))) return MFA;
  return null;
}

function answer(res, no) {
  return res.status(no.status).json({ success: false, code: no.code, error: no.message, message: no.message });
}

function handlerFor(rule, key) {
  const r = parse(rule);
  if (r.type === "public" || r.type === "handler") return null;
  const check = async (req, res, next) => {
    try {
      const no = await authorise(req, r);
      if (no) {
        if (no.code === "FORBIDDEN" && req.method !== "GET") audit.record(req, { action: `refused ${key}`, status: 403 }).catch(() => {});
        return answer(res, no);
      }
      const wrong = await input.check(req, key);
      if (wrong) {
        audit.record(req, { action: `refused ${key}`, status: wrong.status, detail: wrong.code }).catch(() => {});
        return answer(res, wrong);
      }
      if (!(await audit.watch(req, res, key, r))) return;
      next();
    } catch (err) {
      console.error(`Access check failed (${key}):`, err.message);
      answer(res, refuse("ACCESS_ERROR", "Could not check your access.", 500));
    }
  };
  return (req, res, next) => (req.user_id ? check(req, res, next) : verifyToken(req, res, () => check(req, res, next)));
}

const denyAll = (key) => (req, res) => {
  console.error(`⛔ No access rule for ${key}: add one to lib/access/rules.js`);
  answer(res, FORBIDDEN);
};

const seen = []; // [{ key, rule }] for the test and the start-up check
const done = new WeakSet();

/** Insert the check into one route, straight after its verifyToken if it has one. */
function protectRoute(prefix, route) {
  for (const method of Object.keys(route.methods)) {
    const key = `${method.toUpperCase()} ${prefix === "/" ? "" : prefix}${route.path}`;
    const rule = Object.prototype.hasOwnProperty.call(rules, key) ? rules[key] : null;
    seen.push({ key, rule });
    const h = rule ? handlerFor(rule, key) : denyAll(key);
    if (!h) continue;
    const at = route.stack.findIndex((l) => l.handle === verifyToken || l.handle === verifyToken.allowLocked) + 1;
    route[method === "_all" ? "all" : method](h);
    route.stack.splice(at, 0, route.stack.pop());
  }
}

function protect(prefix, router) {
  if (!router || !router.stack || done.has(router)) return;
  done.add(router);
  for (const l of router.stack) {
    if (l.route) protectRoute(prefix, l.route);
    else if (l.handle && l.handle.stack) protect(prefix, l.handle);
  }
}

function guarded(app) {
  return {
    use(path, ...handlers) {
      if (typeof path !== "string") return app.use(path, ...handlers);
      handlers.flat().forEach((h) => protect(path, h));
      return app.use(path, ...handlers);
    },
  };
}

const requirePermission = (menu, action) => handlerFor(`${menu}:${action}`, `${menu}:${action}`);

module.exports = { guarded, requirePermission, authorise, parse, answer, protect, seen };
