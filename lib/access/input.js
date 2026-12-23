"use strict";
// ============================================================================
// lib/access/input.js
//
// Checks made for a route once its caller is allowed (lib/access/guard.js):
//
//  1. Several routes put a field name from the request straight into SQL
//     (/check/:field/:value, and updates built from the body's keys). Only
//     plain column names may reach them, and never a password column.
//  2. An administrator's e-mail address and service number decide where their
//     password and 2FA codes go. Only someone with Control User > Edit may
//     change them; otherwise a clerk could take over an administrator.
// ============================================================================

const store = require("./store");
const { fetchEmolRoles } = require("../../middware/emolumentAuth");

const COLUMN = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const SECRET = /^(password|password_changed_at|force_change|reset_hash|reset_expires_at|token|storage_used_bytes)$/i;
const BODY_AS_COLUMNS = /^(POST|PUT|PATCH) \/(personnel\/|company\/paysystem|api\/v1\/salary-(scales|groups))/;
const plain = (v) => String(v == null ? "" : v).replace(/_SLASH_/g, "/").trim();

/** Service numbers whose sign-in details this request changes. */
function changes(req, key) {
  const b = req.body || {};
  const hasEmail = Object.keys(b).some((k) => k.toLowerCase() === "email");
  switch (key) {
    case "PUT /personnel/employees/:id":
      return hasEmail ? [plain(req.params.id)] : [];
    case "PUT /fo/personnel/:svcno/contact":
    case "PUT /admin/personnel/:svcno/contact":
      return [plain(req.params.svcno)];
    case "DELETE /personnel/employees/:id":
      return [plain(req.params.id)];
    case "PUT /regno/update-regno":
      return [plain(b.oldRegNo), plain(b.newRegNo)];
    case "PUT /admin/personnel/commission":
    case "POST /admin/personnel/change-svcno":
      return [plain(b.old_svc_no), plain(b.new_svc_no)];
    default:
      return [];
  }
}

/** May the caller change this person's e-mail or service number? */
async function maySetSignIn(req, userId) {
  if (!userId) return true;
  const mfa = require("../mfa");
  const target = await store.load(userId);
  if (!target.system && !(await mfa.required(userId))) return true;
  const me = await store.load(req.user_id);
  if (target.system && !me.system) return false; // HICAD members only
  // An officer (FO, CPO) with no administrator role: emolument admins may too
  if (!target.mfa && !(await fetchEmolRoles(userId)).some((r) => r.role === "EMOL_ADMIN") &&
      (await fetchEmolRoles(req.user_id)).some((r) => r.role === "EMOL_ADMIN") &&
      (await mfa.satisfied(req.token_payload, store.STRONG))) return true;
  return store.can(me, "control-user", "edit") && (await mfa.satisfied(req.token_payload, me.mfa)) &&
    (me.system || target.mfa < store.STRONG || !store.exceeds(target.perms, me.perms).length);
}

/** null, or { status, code, message }. */
async function check(req, key) {
  const bad = { status: 400, code: "BAD_FIELD", message: "The request names a field that is not allowed." };
  const field = req.params && req.params.field;
  if (field !== undefined && (!COLUMN.test(field) || SECRET.test(field))) return bad;
  if (BODY_AS_COLUMNS.test(key) && req.body && typeof req.body === "object" && !Array.isArray(req.body)) {
    for (const k of Object.keys(req.body)) {
      if (!COLUMN.test(k)) return bad;
      if (SECRET.test(k)) delete req.body[k];
    }
  }
  for (const id of changes(req, key)) {
    if (!(await maySetSignIn(req, id))) {
      return { status: 403, code: "ADMIN_ACCOUNT", message: `${id} is an administrator or emolument officer, so this can only be changed by an emolument administrator or someone who manages users.` };
    }
  }
  return null;
}

module.exports = { check, maySetSignIn, COLUMN };
