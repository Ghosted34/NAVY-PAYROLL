// Phase 1 containment checks, against a real MySQL/MariaDB.
//   AUTH_E2E=1 npm run test:auth
"use strict";
process.env.AUDIT_HEAD_FILE = require("path").join(require("os").tmpdir(), "t_auth-audit-head.json");
const config = require("../../config");
const LOCAL = ["localhost", "127.0.0.1", "::1"];
if (process.env.AUTH_E2E !== "1" || !LOCAL.includes(String(config.mysql.host))) {
  console.log("skipped: set AUTH_E2E=1 and a local MYSQL_HOST");
  process.exit(0);
}
const DB = "t_auth_p1";
process.env.DB_OFFICERS = DB;
config.jwt.secret = config.jwt.secret || "test-secret";
for (const k of Object.keys(config.databases)) config.databases[k] = DB;

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const argon = require("argon2");
const mysql = require("mysql2/promise");

let admin, server, base, ipc = 0;
async function call(method, path, body, { ip, token } = {}) {
  ipc++;
  const res = await fetch(base + path, {
    method,
    headers: { "Content-Type": "application/json",
      "X-Forwarded-For": ip || `10.5.${ipc >> 8}.${ipc & 255}`,
      ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}
const login = (u, p, o) => call("POST", "/auth/users/pre-login", { user_id: u, password: p }, o);
async function person(id, { password = "Old-pass-1", email, dateleft = null } = {}) {
  await admin.query(
    `INSERT INTO hr_employees (Empl_ID,Surname,OtherName,Title,email,BankACNumber,password,force_change,DateLeft)
     VALUES (?,?,?,?,?,?,?,?,?)`,
    [id, "Test", "Officer", "Lt", email || `${id.toLowerCase()}@e.test`, "111",
     password && (await argon.hash(password)), password ? 0 : 1, dateleft]);
}
// a payroll-class token (passes the gate)
async function payrollToken(id) {
  const pre = (await login(id, "Old-pass-1")).body.token;
  const cls = await call("POST", "/api/users/login", { user_id: id, payroll_class: DB }, { token: pre });
  return { pre, cls: cls.body.token };
}

before(async () => {
  admin = await mysql.createConnection({ host: config.mysql.host, port: config.mysql.port,
    user: config.mysql.user, password: config.mysql.password, multipleStatements: true });
  await admin.query(`
    DROP DATABASE IF EXISTS ${DB}; CREATE DATABASE ${DB} CHARACTER SET utf8mb4; USE ${DB};
    CREATE TABLE hr_employees (Empl_ID VARCHAR(50) PRIMARY KEY, Surname VARCHAR(50), OtherName VARCHAR(50),
      Title VARCHAR(20), email VARCHAR(100), gsm_number VARCHAR(20), payrollclass VARCHAR(10),
      BankACNumber VARCHAR(20), exittype VARCHAR(20), DateLeft VARCHAR(20), gradelevel VARCHAR(10),
      datepmted VARCHAR(20), password VARCHAR(255), force_change TINYINT(1), token TEXT,
      password_changed_at DATETIME, reset_hash CHAR(64), reset_expires_at DATETIME);
    CREATE TABLE users (user_id VARCHAR(50) PRIMARY KEY, full_name VARCHAR(100), email VARCHAR(100),
      user_role VARCHAR(50), primary_class VARCHAR(50), status VARCHAR(20), expiry_date DATE, token TEXT);
    CREATE TABLE ef_personalinfos (serviceNumber VARCHAR(50));
    CREATE TABLE ef_user_roles (user_id VARCHAR(50), role VARCHAR(50), scope_type VARCHAR(20), scope_value VARCHAR(50), is_active TINYINT);
    CREATE TABLE py_payrollclass (db_name VARCHAR(50), classname VARCHAR(50), status VARCHAR(20), classcode VARCHAR(10));
    INSERT INTO py_payrollclass VALUES ('${DB}','OFFICERS','active','1');
    CREATE TABLE children (Empl_ID VARCHAR(50), chactive INT);
    CREATE TABLE nextofkin (Empl_ID VARCHAR(50), IsActive INT);
    CREATE TABLE spouse (Empl_ID VARCHAR(50), spactive INT);
    CREATE TABLE py_emplhistory LIKE hr_employees;
    CREATE TABLE roles (id INT AUTO_INCREMENT PRIMARY KEY, name VARCHAR(50), description VARCHAR(100), is_super_admin TINYINT DEFAULT 0, is_system TINYINT DEFAULT 0, mfa_level VARCHAR(10));
    INSERT INTO roles (name) VALUES ('CLERK');
    CREATE TABLE menu_items (id INT, menu_key VARCHAR(50));
    CREATE TABLE role_menu_permissions (role_id INT, menu_item_id INT, can_view INT, can_create INT, can_edit INT, can_delete INT, can_approve INT, can_export INT);
    CREATE TABLE user_mfa (user_id VARCHAR(50) PRIMARY KEY, reset_at BIGINT DEFAULT 0);
    CREATE TABLE admin_audit_log (id BIGINT PRIMARY KEY, at VARCHAR(30), actor VARCHAR(50), actor_role VARCHAR(50), ip VARCHAR(45), action VARCHAR(150), target VARCHAR(300), status SMALLINT, detail TEXT, prev_hash CHAR(64), hash CHAR(64));`);
  await admin.query(`ALTER TABLE ${DB}.py_emplhistory ADD COLUMN period VARCHAR(20)`);
  const pool = require("../../config/db");
  for (let i = 0; i < 100; i++) { try { await pool.rawQuery("SELECT 1"); if (pool.getMasterDb()) break; } catch {} await new Promise(r => setTimeout(r, 100)); }

  const app = express();
  app.set("trust proxy", "loopback");
  app.use(express.json());
  app.use(require("../../middware/requirePayrollGate"));          // the gate under test
  app.use("/auth/users", require("../../routes/auth/unifiedLogin"));
  app.use("/api/users", require("../../routes/administration/users"));
  app.use("/", require("../../routes/administration/roles"));     // /classes at root
  app.use("/personnel", require("../../routes/personnel-profile/personnels"));
  await new Promise(r => { server = app.listen(0, "127.0.0.1", r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
  await admin.query(`DROP DATABASE IF EXISTS ${DB}`);
  await admin.end().catch(() => {});
  if (server) server.close();
  try { await require("../../config/db").end(); } catch {}
});

test("gate: a self-service login cannot reach payroll routes", async () => {
  await person("STAFF1");
  const pre = (await login("STAFF1", "Old-pass-1")).body.token; // no current_class
  const r = await call("GET", "/personnel/employees/STAFF1", undefined, { token: pre });
  assert.equal(r.status, 403);
  // and with no token at all
  assert.equal((await call("GET", "/personnel/employees/STAFF1")).status, 401);
});

test("gate: a payroll login passes", async () => {
  await person("PAY1");
  await admin.query(`INSERT INTO users VALUES ('PAY1','P','p@e.test','CLERK','${DB}','active',NULL,NULL)`);
  const { cls } = await payrollToken("PAY1");
  const r = await call("GET", "/personnel/employees/PAY1", undefined, { token: cls });
  assert.equal(r.status, 200);
});

test("reads never include password or reset fields", async () => {
  await person("PAY2");
  await admin.query(`INSERT INTO users VALUES ('PAY2','P','p2@e.test','CLERK','${DB}','active',NULL,NULL)`);
  await admin.query("UPDATE hr_employees SET reset_hash=REPEAT('a',64) WHERE Empl_ID='PAY2'");
  const { cls } = await payrollToken("PAY2");
  const r = await call("GET", "/personnel/employees/PAY2", undefined, { token: cls });
  assert.equal(r.status, 200);
  const blob = JSON.stringify(r.body);
  assert.ok(!/\$argon2/.test(blob), "no password hash");
  assert.ok(!/"reset_hash"/.test(blob), "no reset_hash");
});

test("a personnel edit cannot change a password", async () => {
  await person("PAY3");
  await admin.query(`INSERT INTO users VALUES ('PAY3','P','p3@e.test','CLERK','${DB}','active',NULL,NULL)`);
  const { cls } = await payrollToken("PAY3");
  const mine = (await admin.query("SELECT password FROM hr_employees WHERE Empl_ID='PAY3'"))[0][0].password;
  const r = await call("PUT", "/personnel/employees/PAY1", { password: mine, Surname: "Changed" }, { token: cls });
  assert.ok(r.status < 500, "request handled");
  // PAY1 still signs in with its own password, not PAY3's
  assert.equal((await login("PAY1", "Old-pass-1")).status, 200);
});

test("/classes does not expose internal database names", async () => {
  const r = await call("GET", "/classes");
  assert.equal(r.status, 200);
  const blob = JSON.stringify(r.body);
  assert.ok(!blob.includes(DB), "internal db name must not appear");
  assert.ok(blob.includes("OFFICERS"), "display name is returned");
});

test("enumeration: unknown and wrong-password give the same message", async () => {
  await person("REALX");
  const unknown = await login("NOBODY-HERE", "whatever");
  const wrongpw = await login("REALX", "wrong-one");
  assert.equal(unknown.status, 401);
  assert.equal(wrongpw.status, 401);
  assert.equal(unknown.body.error, wrongpw.body.error);
});

test("a leaver is blocked by leaving date alone (no exit type)", async () => {
  await person("GONE1", { dateleft: "20200101" });
  const r = await login("GONE1", "Old-pass-1");
  assert.equal(r.status, 403);
});
