"use strict";
// ============================================================================
// lib/auditTrail.js
//
// Who did what, and when: every change and export made by a payroll or
// emolument user, every administrator sign-in, 2FA change and refused change.
//
// Tamper-evident:
//   - rows are only ever inserted; triggers refuse UPDATE and DELETE
//   - each row's hash covers the row and the hash before it, keyed with
//     AUDIT_KEY, so an edited, removed or inserted row breaks the chain
//   - the latest row is also noted in logs/audit-head.json, outside the
//     database, so cutting rows off the end shows too
// Someone who controls the database, this server's files AND the key can still
// rewrite history. Copy the head to another machine to close that.
//
// For administrator actions the row is written BEFORE the action, and the
// action is refused if it cannot be written.
// ============================================================================

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const mysql = require("mysql2/promise");
const config = require("../config");
const masterPool = require("../config/db");

const HEAD_FILE = process.env.AUDIT_HEAD_FILE || path.join(__dirname, "..", "logs", "audit-head.json");
const GENESIS = "0".repeat(64);
const KEY = process.env.AUDIT_KEY ||
  crypto.createHmac("sha256", String(config.jwt.secret)).update("navy-payroll audit").digest();
const SECRET_FIELD = /pass|pwd|token|secret|otp|code$|hash|pin$|credential|response/i;
const ADMIN = /^(role-management|create-user|control-user|database-|admin-audit|payroll-class-setup|change-payroll-class|company-profile|monthly-yearly|yearly|payslip-sync)/;

let db = null;
function pool() {
  // Its own connection, so a table in another payroll class can never be hit.
  // AUDIT_DB_USER may be an account with only SELECT and INSERT on this table.
  if (!db) db = mysql.createPool({
    host: config.mysql.host, port: config.mysql.port, database: masterPool.getMasterDb(), connectionLimit: 2,
    user: process.env.AUDIT_DB_USER || config.mysql.user,
    password: process.env.AUDIT_DB_USER ? process.env.AUDIT_DB_PASSWORD : config.mysql.password,
  });
  return db;
}

const cut = (v, n) => (v == null ? null : [...String(v).replace(/[\u0000-\u001f]/g, " ")].slice(0, n).join(""));
const FIELDS = ["id", "at", "actor", "actor_role", "ip", "action", "target", "status", "detail"];
function hashOf(row, prev) {
  return crypto.createHmac("sha256", KEY)
    .update(JSON.stringify([prev, ...FIELDS.map((f) => (row[f] == null ? null : String(row[f])))])).digest("hex");
}

/** The request body without secrets, short enough to keep. */
function redact(v, depth = 0) {
  if (v == null || typeof v === "number" || typeof v === "boolean") return v;
  if (typeof v === "string") return cut(v, 200);
  if (depth > 3) return "…";
  if (Array.isArray(v)) return v.length > 20 ? [...v.slice(0, 20).map((x) => redact(x, depth + 1)), `… ${v.length} in all`] : v.map((x) => redact(x, depth + 1));
  if (Buffer.isBuffer(v)) return `[${v.length} bytes]`;
  return Object.fromEntries(Object.entries(v).slice(0, 40).map(([k, x]) => [k, SECRET_FIELD.test(k) ? "[hidden]" : redact(x, depth + 1)]));
}

let queue = Promise.resolve();
function record(req, { action, target, status = null, detail = null, actor, role }) {
  const row = {
    at: new Date().toISOString(),
    actor: cut(actor || (req && req.user_id) || "system", 50),
    actor_role: cut(role || (req && req.access && req.access.role) || (req && req.user_role) || null, 50),
    ip: cut(req && req.ip, 45),
    action: cut(action, 150),
    target: cut(target || (req && String(req.originalUrl || "").split("?")[0]) || null, 300),
    status,
    detail: detail == null ? null : cut(typeof detail === "string" ? detail : JSON.stringify(detail), 4000),
  };
  const run = queue.then(() => insert(row));
  queue = run.catch(() => {});
  return run;
}

async function insert(row) {
  const c = await pool().getConnection();
  try {
    // One writer at a time, across every copy of the app.
    const [[l]] = await c.query("SELECT GET_LOCK('navy_payroll_audit', 10) AS ok");
    if (!Number(l.ok)) throw new Error("audit trail is busy");
    try {
      const [[last]] = await c.query("SELECT id, hash FROM admin_audit_log ORDER BY id DESC LIMIT 1");
      row.id = last ? Number(last.id) + 1 : 1;
      const prev = last ? last.hash : GENESIS;
      const hash = hashOf(row, prev);
      await c.query(
        `INSERT INTO admin_audit_log (${FIELDS.join(", ")}, prev_hash, hash) VALUES (${FIELDS.map(() => "?").join(", ")}, ?, ?)`,
        [...FIELDS.map((f) => row[f]), prev, hash]);
      try {
        fs.mkdirSync(path.dirname(HEAD_FILE), { recursive: true });
        fs.writeFileSync(HEAD_FILE, JSON.stringify({ id: row.id, hash, at: row.at }));
      } catch (e) { console.error("Audit head not saved:", e.message); }
      return row.id;
    } finally {
      await c.query("SELECT RELEASE_LOCK('navy_payroll_audit')").catch(() => {});
    }
  } finally {
    c.release();
  }
}

/** Called by the guard. False when it has refused the request. */
async function watch(req, res, key, rule) {
  const reading = req.method === "GET" && rule.action !== "export";
  if (reading || !["menu", "emol", "payroll"].includes(rule.type)) return true;
  const admin = (rule.type === "menu" && rule.menus.some((m) => ADMIN.test(m))) || (rule.roles || []).includes("EMOL_ADMIN");
  const detail = { params: redact(req.params), body: redact(req.body) };
  if (admin) {
    try {
      await record(req, { action: key, detail });
    } catch (err) {
      console.error("⛔ Audit trail not writable:", err.message);
      res.status(503).json({ success: false, code: "AUDIT_DOWN", error: "This cannot be done now: the audit trail is not available.", message: "This cannot be done now: the audit trail is not available." });
      return false;
    }
  }
  res.on("finish", () => {
    record(req, { action: admin ? `result ${key}` : key, status: res.statusCode, detail: admin ? null : detail })
      .catch((e) => console.error("Audit trail:", e.message));
  });
  return true;
}

/** Walk the chain. { ok, checked, problem? } */
async function verify() {
  let prev = GENESIS, id = 0, checked = 0;
  for (;;) {
    const [rows] = await pool().query(`SELECT ${FIELDS.join(", ")}, prev_hash, hash FROM admin_audit_log WHERE id > ? ORDER BY id LIMIT 2000`, [id]);
    if (!rows.length) break;
    for (const r of rows) {
      if (Number(r.id) !== id + 1) return { ok: false, checked, problem: `Entries ${id + 1} to ${Number(r.id) - 1} are missing.` };
      if (r.prev_hash !== prev || hashOf(r, prev) !== r.hash) return { ok: false, checked, problem: `Entry ${r.id} has been changed.` };
      prev = r.hash; id = Number(r.id); checked++;
    }
  }
  let head = null;
  try { head = JSON.parse(fs.readFileSync(HEAD_FILE, "utf8")); } catch { /* none yet */ }
  if (head && head.id > id) return { ok: false, checked, problem: `Entries after ${id} have been removed (the last was ${head.id}).` };
  if (!head && checked) return { ok: false, checked, problem: "The head file is missing, so removed entries at the end cannot be ruled out." };
  const [tr] = await pool().query("SELECT TRIGGER_NAME FROM information_schema.TRIGGERS WHERE EVENT_OBJECT_SCHEMA = DATABASE() AND EVENT_OBJECT_TABLE = 'admin_audit_log'");
  return { ok: true, checked, locked: tr.length >= 2 };
}

/** The triggers that refuse UPDATE and DELETE. Needs the TRIGGER privilege. */
async function ensureTriggers() {
  for (const ev of ["UPDATE", "DELETE"]) {
    const name = `admin_audit_no_${ev.toLowerCase()}`;
    const [has] = await masterPool.rawQuery("SELECT 1 FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA = ? AND TRIGGER_NAME = ?", [masterPool.getMasterDb(), name]);
    if (has.length) continue;
    const c = await mysql.createConnection({ host: config.mysql.host, port: config.mysql.port, user: config.mysql.user, password: config.mysql.password, database: masterPool.getMasterDb() });
    try {
      await c.query(`CREATE TRIGGER ${name} BEFORE ${ev} ON admin_audit_log FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'The audit trail cannot be changed'`);
    } finally { await c.end(); }
  }
}

async function list({ actor, from, to, search, page = 1, limit = 50 }) {
  const w = [], p = [];
  if (actor) { w.push("actor = ?"); p.push(String(actor)); }
  if (from) { w.push("at >= ?"); p.push(String(from)); }
  if (to) { w.push("at < ?"); p.push(String(to)); }
  if (search) { w.push("(action LIKE ? OR target LIKE ? OR detail LIKE ?)"); const s = `%${String(search).replace(/[\\%_]/g, "\\$&")}%`; p.push(s, s, s); }
  const where = w.length ? `WHERE ${w.join(" AND ")}` : "";
  const n = Math.min(Math.max(parseInt(limit, 10) || 50, 1), 5000), pg = Math.max(parseInt(page, 10) || 1, 1);
  const [rows] = await pool().query(`SELECT ${FIELDS.join(", ")} FROM admin_audit_log ${where} ORDER BY id DESC LIMIT ? OFFSET ?`, [...p, n, (pg - 1) * n]);
  const [[c]] = await pool().query(`SELECT COUNT(*) AS n FROM admin_audit_log ${where}`, p);
  return { rows, total: Number(c.n), page: pg, limit: n };
}

const end = async () => { await queue; if (db) { await db.end(); db = null; } };

module.exports = { record, watch, verify, ensureTriggers, list, redact, end };
