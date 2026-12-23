// A throwaway schema with the Phase 2 migration applied, and the whole app's
// routes on a local port. Used by rbac.test.js and mfa.test.js.
"use strict";
const config = require("../../config");
const LOCAL = ["localhost", "127.0.0.1", "::1"];
if (process.env.AUTH_E2E !== "1" || !LOCAL.includes(String(config.mysql.host))) {
  console.log("skipped: set AUTH_E2E=1 and a local MYSQL_HOST");
  process.exit(0);
}
const os = require("os");
const path = require("path");

module.exports = async function start(DB) {
  process.env.DB_OFFICERS = DB;
  process.env.AUDIT_HEAD_FILE = path.join(os.tmpdir(), `${DB}-audit-head.json`);
  require("fs").rmSync(process.env.AUDIT_HEAD_FILE, { force: true });
  config.jwt.secret = config.jwt.secret || "test-secret";
  for (const k of Object.keys(config.databases)) config.databases[k] = DB;
  require("node-cron").schedule = () => ({ start() {}, stop() {} });
  const quiet = console.log;
  console.log = () => {};

  const mysql = require("mysql2/promise");
  const admin = await mysql.createConnection({ host: config.mysql.host, port: config.mysql.port,
    user: config.mysql.user, password: config.mysql.password, multipleStatements: true });
  await admin.query(`
    DROP DATABASE IF EXISTS ${DB}; CREATE DATABASE ${DB} CHARACTER SET utf8mb4; USE ${DB};
    CREATE TABLE hr_employees (Empl_ID VARCHAR(50) PRIMARY KEY, Surname VARCHAR(50), OtherName VARCHAR(50),
      Title VARCHAR(20), email VARCHAR(100), gsm_number VARCHAR(20), payrollclass VARCHAR(10), BankACNumber VARCHAR(20),
      exittype VARCHAR(20), DateLeft VARCHAR(20), gradelevel VARCHAR(10), datepmted VARCHAR(20), password VARCHAR(255),
      force_change TINYINT(1), token TEXT, password_changed_at DATETIME, reset_hash CHAR(64), reset_expires_at DATETIME);
    CREATE TABLE py_emplhistory LIKE hr_employees; ALTER TABLE py_emplhistory ADD COLUMN period VARCHAR(20);
    CREATE TABLE users (user_id VARCHAR(50) PRIMARY KEY, full_name VARCHAR(100), email VARCHAR(100), phone_number VARCHAR(20),
      user_role VARCHAR(50), primary_class VARCHAR(50), status VARCHAR(20), expiry_date DATE, token TEXT);
    CREATE TABLE ef_personalinfos (serviceNumber VARCHAR(50));
    CREATE TABLE ef_emolument_forms (id INT, ship VARCHAR(50), command VARCHAR(50));
    CREATE TABLE ef_user_roles (user_id VARCHAR(50), role VARCHAR(50), scope_type VARCHAR(20), scope_value VARCHAR(50), is_active TINYINT);
    CREATE TABLE py_payrollclass (db_name VARCHAR(50), classname VARCHAR(50), status VARCHAR(20), classcode VARCHAR(10));
    INSERT INTO py_payrollclass VALUES ('${DB}','OFFICERS','active','1');
    CREATE TABLE roles (id INT AUTO_INCREMENT PRIMARY KEY, name VARCHAR(50) UNIQUE, description VARCHAR(200));
    CREATE TABLE menu_items (id INT AUTO_INCREMENT PRIMARY KEY, menu_key VARCHAR(100) NOT NULL UNIQUE,
      menu_name VARCHAR(200) NOT NULL, parent_id INT NULL, menu_order INT DEFAULT 0, menu_type VARCHAR(20) DEFAULT 'item');
    CREATE TABLE role_menu_permissions (id INT AUTO_INCREMENT PRIMARY KEY, role_id INT NOT NULL, menu_item_id INT NOT NULL,
      UNIQUE KEY unique_role_menu (role_id, menu_item_id));`);

  // The menus the live table has today: every key the rules use but those the
  // migration adds.
  const rules = require("../../lib/access/rules");
  const added = ["admin-audit", "adjustments", "payded-validation", "back-up", "restore", "payslip-sync", "consolidated-payslip", "listof-exited-members"];
  const menus = new Set(["dashboard", "administration", "data-entry", "utilities", "reports"]);
  for (const r of Object.values(rules)) if (/^[a-z0-9|-]+:(?!DO|FO|CPO|ANY|EMOL)/.test(r)) r.split(":")[0].split("|").forEach((m) => menus.add(m));
  for (const m of menus) if (!added.includes(m)) await admin.query("INSERT INTO menu_items (menu_key, menu_name) VALUES (?, ?)", [m, m]);
  for (const r of ["HICAD", "ADMINISTRATOR", "MANAGER", "CLERK", "EMPTY", "ONLY", "ALLBUT"]) await admin.query("INSERT INTO roles (name, description) VALUES (?, ?)", [r, r]);
  const grant = (role, keys) => admin.query(
    `INSERT INTO role_menu_permissions (role_id, menu_item_id) SELECT r.id, m.id FROM roles r JOIN menu_items m WHERE r.name = ? AND ${keys ? "m.menu_key IN (?)" : "1 = 1"}`, keys ? [role, keys] : [role]);
  await grant("HICAD");
  await grant("ADMINISTRATOR");
  await grant("MANAGER", ["create-user", "control-user", "role-management", "department"]);
  await grant("CLERK", ["payments-deductions", "department"]);

  const migrator = require("../../config/sql/migrator");
  await migrator.connect(DB);
  await migrator.ensureMigrationsTable();
  await migrator.executeMigration("20261223_090000_access_control_phase2.sql", 1);
  await migrator.connection.end();
  // As an administrator would after release: the new menus too.
  await admin.query(`INSERT INTO role_menu_permissions (role_id, menu_item_id, can_view, can_create, can_edit, can_delete, can_approve, can_export)
    SELECT r.id, m.id, 1, 1, 1, 1, 1, 1 FROM roles r JOIN menu_items m WHERE r.name = 'ADMINISTRATOR'
       AND NOT EXISTS (SELECT 1 FROM role_menu_permissions x WHERE x.role_id = r.id AND x.menu_item_id = m.id)`);

  const pool = require("../../config/db");
  for (let i = 0; i < 100; i++) { try { await pool.rawQuery("SELECT 1"); if (pool.getMasterDb()) break; } catch {} await new Promise((r) => setTimeout(r, 100)); }

  const mail = {};
  require("../../providers/email.api").sendOTP = async ({ email_address, code }) => { mail[email_address] = code; };

  const express = require("express");
  const app = express();
  app.set("trust proxy", "loopback");
  app.use(express.json());
  app.use(require("../../middware/pageGate"));
  app.use(express.static(path.join(__dirname, "../../public")));
  require("../../routes")(app);
  const started = await require("../../lib/access/startup").check();
  app.use((err, req, res, next) => res.status(500).json({ error: err.message }));
  const server = await new Promise((r) => { const s = app.listen(0, "127.0.0.1", () => r(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;

  let n = 0;
  async function call(method, url, body, { token, cookie } = {}) {
    n++;
    const res = await fetch(base + url, { method, redirect: "manual",
      headers: { "Content-Type": "application/json", "X-Forwarded-For": `10.9.${(n >> 8) & 255}.${n & 255}`,
        ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(cookie ? { Cookie: cookie } : {}) },
      body: body === undefined || method === "GET" ? undefined : JSON.stringify(body) });
    const text = await res.text();
    let json = {};
    try { json = JSON.parse(text); } catch {}
    return { status: res.status, body: json, text, headers: res.headers, cookie: (res.headers.get("set-cookie") || "").split(";")[0] };
  }
  const argon = require("argon2");
  const pw = await argon.hash("Old-pass-1");
  async function person(id, { role, emol, status = "active", email = `${id.toLowerCase()}@e.test` } = {}) {
    await admin.query("INSERT INTO hr_employees (Empl_ID, Surname, OtherName, Title, email, password, force_change) VALUES (?, 'Test', 'Officer', 'Lt', ?, ?, 0)", [id, email, pw]);
    if (role) await admin.query("INSERT INTO users (user_id, full_name, email, user_role, primary_class, status) VALUES (?, ?, ?, ?, ?, ?)", [id, id, email, role, DB, status]);
    await admin.query("INSERT INTO user_mfa (user_id) VALUES (?)", [id]);
    if (emol) await admin.query("INSERT INTO ef_user_roles VALUES (?, ?, 'GLOBAL', NULL, 1)", [id, emol]);
  }
  const jwt = require("jsonwebtoken");
  /** A login token as the server would sign it, without walking the sign-in. */
  const tokenFor = (id, { mfa, cls = false } = {}) => jwt.sign(
    { user_id: id, full_name: id, primary_class: DB, ...(cls ? { current_class: DB, created_in: "x" } : { created_in: DB }), ...(mfa ? { mfa, mfa_at: Math.floor(Date.now() / 1000) + 1 } : {}) },
    config.jwt.secret, { expiresIn: "1h" });

  async function stop() {
    await require("../../lib/auditTrail").end().catch(() => {});
    server.close();
    await admin.query(`DROP DATABASE IF EXISTS ${DB}`).catch(() => {});
    await admin.end().catch(() => {});
    setImmediate(() => process.exit());
  }
  const say = console.log; void say;
  return { DB, admin, app, base, call, person, tokenFor, mail, stop, started, log: quiet };
};
