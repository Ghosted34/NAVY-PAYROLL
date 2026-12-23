"use strict";
// /admin-audit: read, check and export the admin audit trail. Nothing here can
// change it (lib/auditTrail.js).
const express = require("express");
const router = express.Router();
const verifyToken = require("../../middware/authentication");
const audit = require("../../lib/auditTrail");

const filters = (q) => ({ actor: q.actor, from: q.from, to: q.to, search: q.search, page: q.page, limit: q.limit });
const wrap = (fn) => (req, res) => fn(req, res).catch((err) => {
  console.error("❌ Audit trail:", err.message);
  if (!res.headersSent) res.status(500).json({ error: "Could not read the audit trail." });
});

router.get("/", verifyToken, wrap(async (req, res) => res.json(await audit.list(filters(req.query)))));
router.get("/verify", verifyToken, wrap(async (req, res) => res.json(await audit.verify())));
router.get("/export", verifyToken, wrap(async (req, res) => {
  const { rows } = await audit.list({ ...filters(req.query), page: 1, limit: 5000 });
  const cols = ["id", "at", "actor", "actor_role", "ip", "action", "target", "status", "detail"];
  // A leading = + - @ would run as a formula in Excel.
  const cell = (v) => `"${String(v == null ? "" : v).replace(/^([=+\-@\t])/, "'$1").replace(/"/g, '""')}"`;
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", 'attachment; filename="admin-audit-trail.csv"');
  res.send("\ufeff" + [cols.join(","), ...rows.map((r) => cols.map((c) => cell(r[c])).join(","))].join("\r\n"));
}));

module.exports = router;
