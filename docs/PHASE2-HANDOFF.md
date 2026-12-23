# Phase 2 — handoff for a new session

Paste the prompt in section 5 into a **new** Claude session. Everything it needs
is in this repo and in `docs/SECURITY-CHANGES-phase1-3.md`.

## 1. First, connect the repo
In the Claude desktop app on the machine that has this code, open a new chat and
use **+ → Add folder** to connect:
`C:\Users\user\Documents\work\NAVY-PAYROLL`
For running the tests, have MySQL/MariaDB available locally.

## 2. What this system is
Node/Express payroll for ~40k personnel, multi-database (one DB per payroll
class, a master "officers" DB). Auth: `hr_employees.password` (argon2), JWT
tokens; a pre-login token (no `current_class`) for self-service personnel, and a
payroll-class token (`current_class`) after `POST /api/users/login`. Roles and
menu permissions live in the master DB (`roles`, `menu_items`,
`role_menu_permissions`); emolument roles in `ef_user_roles`.

## 3. What is already done (Phase 1 & 3)
See `docs/SECURITY-CHANGES-phase1-3.md` for the full list. In short: one-time
reset codes, email-only first-time setup, IP rate limits, sign-out-on-change,
leaver-by-date, `/public` listing off, generic errors, security headers,
unauthenticated DB-name leak closed, personnel password/reset fields protected,
mail-attachment content checks, and a **containment gate**
(`middware/requirePayrollGate.js`) that keeps self-service logins out of payroll
routes. Nothing is deployed.

## 4. Phase 2 scope (the real access-control build)
The gate is interim. Phase 2 replaces it with proper per-route authorisation.

1. **Permission model with actions.** Extend `role_menu_permissions` (or a new
   table) so each role/menu carries actions: view, create, edit, delete, approve,
   export. Migration + a way to edit it in Role Management.
2. **Enforce on every route.** A reusable guard `requirePermission(menu, action)`
   on each route; a route with no rule is denied by default. An automated test
   must try every route against every role and fail if a route has no rule.
3. **Pages follow the same rules.** Drive menus, pages and buttons from the
   user's permissions; refuse to open a page the user lacks (not just hide it);
   require a login before serving page files (except login/password pages).
4. **Retire the super admin bypass; hide HICAD.** Keep HICAD as a hidden
   system-owner account (not shown in role lists or user management); split its
   powers so no normal role bypasses every check.
5. **Admin 2FA.** All administrators; authenticator app (TOTP) or hardware key
   for the highest-privilege roles, email OTP only for lower ones. (Email-OTP
   infrastructure already exists: `lib/passwordReset.js` + Termii provider.)
6. **Tamper-proof admin audit trail** (who, what, when) for every admin action.

Leftover Phase 3 items to fold in:
- Wire `lib/fileSniff.js` into the batch spreadsheet uploaders and **replace the
  `xlsx` (SheetJS 0.18.5) library** (known advisories) — test with real sheets.
- Remove `unsafe-inline` from the CSP using nonces/hashes.
- Dormant/leaver account closure job (clear login, keep records).

## 5. Files and areas to work in
- Authorisation: `middware/adminAuth.js`, `middware/backupAuth.js`,
  `middware/emolumentAuth.js`, `lib/superAdmin.js`, and
  `middware/requirePayrollGate.js` (evolve into per-permission checks).
- Roles/menus: `routes/administration/roles.js`, the role-menu-permissions route,
  tables `roles` / `menu_items` / `role_menu_permissions`.
- Every route group under `routes/` that currently uses bare `verifyToken`.
- Front end: `public/script/sidebar-filter.js`, `navigation.js`, dashboard pages.
- 2FA: `lib/passwordReset.js`, `middware/authLimits.js`, login flow.
- Tests: add `test/auth/rbac.test.js` (route × role matrix).

## 6. Prompt to paste into the new session

> This is the NNCPO / Navy Payroll Node/Express app (folder connected). Phase 1
> and 3 security work is done and documented in
> `docs/SECURITY-CHANGES-phase1-3.md`; read that and `docs/PHASE2-HANDOFF.md`
> first. Do **Phase 2: full role-based access control**, nothing deployed, no
> push to master.
>
> Work in a test copy with MySQL/MariaDB and verify with
> `AUTH_E2E=1 npm run test:auth` plus a new route×role test.
>
> Deliver, in order:
> 1. A permission model with actions (view/create/edit/delete/approve/export)
>    mapped to roles — migration + Role Management editing.
> 2. A `requirePermission(menu, action)` guard enforced on every route; any route
>    with no rule is denied; an automated test that fails if a route is unguarded.
> 3. Pages driven by the same permissions (menus, pages, buttons) and a login
>    required before any page file is served.
> 4. Retire the super-admin bypass and hide the HICAD account (keep it as a hidden
>    recovery account).
> 5. Admin 2FA (authenticator app / hardware key for top roles; email OTP for the
>    rest).
> 6. A tamper-proof admin audit trail.
>
> Keep the containment gate working until per-route permissions replace it. Write
> changes to the connected folder, keep a changelog MD, and tell me what each
> change might break. Ask before anything irreversible.

## 7. Guardrails
- Test on a copy; never push to `master` without sign-off (it auto-deploys).
- New permission checks take effect immediately on release; notify before each
  release; avoid month-end.
- Keep the remediation-plan documents in step with what ships.
