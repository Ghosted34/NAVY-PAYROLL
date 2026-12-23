# Phase 2: local click-through test

Do this on your own machine, on a copy of the database. Never on the live one.

## 1. Set up (once)
1. **Check the database address.** `.env.local` must have `MYSQL_HOST=localhost` (or
   127.0.0.1). The app and the migration use `.env.local` first. `.env` in this folder
   points to another server, so do not remove `.env.local`, and do not set
   NODE_ENV=production in the terminal.
2. Add `MFA_KEY` and `AUDIT_KEY` to `.env.local` (see `.env.example`).
3. Back up your local officers database.
4. In the project folder:

       npm install
       node -p "require('./config').mysql.host"

   The last line must say localhost or 127.0.0.1. If it says anything else, stop.

       npm run migrate:status officers

   The only pending migration should be `20261223_090000_access_control_phase2.sql`.
   If more are listed, stop.

       npm run migrate:up officers
       node scripts/access-admin.js check

5. Codes go to real mailboxes. On the local database, point your test people at
   your own address:

       UPDATE hr_employees SET email = 'you@example.com' WHERE Empl_ID IN ('HICAD', '<manager>', '<clerk>', '<finance officer>');

6. `npm run dev`, then open http://localhost:5500. Use a normal window for HICAD and a
   private window for the other person: two people in one window mix up their logins.

## 2. HICAD
- [ ] Sign in as HICAD. "Confirm it is you" opens. Ask for the code, enter it, scan the
      picture with an authenticator app, enter the app's code.
- [ ] Ten recovery codes show. Save them, tick the box, continue.
- [ ] Open Payroll and choose a class. The dashboard shows every menu.
- [ ] Control Payroll Users lists HICAD accounts, and the role list includes HICAD.
- [ ] Create a user with the role MANAGER and another with DATA_ENTRY.
- [ ] Role Management > Configure Roles: choose DATA_ENTRY, open Utilities, untick
      everything for Payroll Class Backup, save. Do the same for OPERATOR.
- [ ] Administration > Admin Audit Trail shows what you just did. "Check for tampering"
      says Intact.
- [ ] Sign out and in again. A code from the app gets you in; the same code a second
      time does not.

## 3. MANAGER (private window)
- [ ] Sign-in asks to set up the authenticator app.
- [ ] No Role Management, Control Payroll Users or Admin Audit Trail in the menu.
- [ ] Create Payroll User does not offer HICAD.
- [ ] Open http://localhost:5500/dashboard.html#role-management: it is refused.
- [ ] Run one report and export it. Open Current Personnel and edit a test person.

## 4. DATA_ENTRY (private window)
- [ ] Sign-in asks for an e-mailed code only.
- [ ] Payroll Class Backup is gone from Utilities.
- [ ] Batch upload, variation, input documentation and personnel pages open and save.
- [ ] As HICAD, untick Delete on one of their pages. When they reload, the Delete
      buttons are gone.

## 5. Finance Officer
- [ ] Sign-in asks for an e-mailed code only. The ship pages then open.
- [ ] Choosing "Not now" still opens their own payslip and form. Their ship pages do not
      open until they confirm.
- [ ] Change an ordinary person's e-mail: it works, and HICAD sees it in the audit trail.
- [ ] Try to change another FO's e-mail: refused.

## 6. Ordinary staff
- [ ] Someone with no payroll account signs in with no second step, and opens their
      payslip, messages and emolument form.
- [ ] Signed out, http://localhost:5500/dashboard.html sends you to the sign-in page.

## 7. If something goes wrong
- "Your role is not allowed to do this" on a page someone should have: note the page,
  the role and the button.
- Locked out of 2FA: `node scripts/access-admin.js reset-2fa <service no>`
- Undo: put the old code back, then `npm run migrate:down officers`, or restore the
  backup from step 3.
