// routes/roles.js
const express = require("express");
const pool = require('../../config/db');
const verifyToken = require('../../middware/authentication');
const { requireAdminMenu, denyTopAdmin } = require('../../middware/adminAuth');
const store = require('../../lib/access/store');
const router = express.Router();

// Creating, renaming and deleting roles needs the Role Management menu.
// HICAD (is_system) is the one super admin. Only its members see it listed;
// nobody can rename, edit or delete it, or make another role a super admin.
const canManageRoles = requireAdminMenu("role-management");

/** Another role whose name MySQL treats as the same (case, accents, spaces). */
async function nameTaken(name, exceptId) {
  const [rows] = await pool.query(
    "SELECT id FROM roles WHERE name = ? AND id <> ? LIMIT 1",
    [String(name).trim(), exceptId == null ? -1 : exceptId]
  );
  return rows.length > 0;
}

// Get all roles
router.get("/roles", verifyToken, async (req, res) => {
  try {
    const [rows] = await pool.query("SELECT * FROM roles WHERE is_system = 0 OR ? ORDER BY name ASC",
      [req.access && req.access.system ? 1 : 0]);
    res.json(
      rows.map((r) => ({
        id: r.id,
        name: r.name,
        description: r.description,
        mfa_level: r.mfa_level || "",
        // HICAD: only its members see it, to give it in Create / Control User
        ...(Number(r.is_system) ? { is_system: true } : {}),
      })),
    );
  } catch (err) {
    console.error("❌ Failed to fetch roles:", err.message);
    res.status(500).json({ error: "Failed to fetch roles" });
  }
});

//classes for user login
router.get("/classes", async (req, res) => {
  try {
    pool.useDatabase(process.env.DB_OFFICERS);
    // Return display names only. Internal database names are never exposed to
    // an unauthenticated caller; POST /api/users/login resolves the class name.
    const [classes] = await pool.query(
      "SELECT classname AS id, classname AS name FROM py_payrollclass WHERE status = 'active' ORDER BY classname ASC"
    );
    res.json(classes);
  } catch (err) {
    console.error("classes error:", err.message);
    res.status(500).json({ error: "Failed to load classes" });
  }
});

// Get all dbs
router.get("/db_classes", verifyToken, async (req, res) => {
  try {
    const [rows] = await pool.query(
      "SELECT db_name, classname FROM py_payrollclass WHERE status = 'active' ORDER BY db_name ASC"
    );
    res.json(rows);
  } catch (err) {
    console.error("❌ Failed to fetch classname:", err.message);
    res.status(500).json({ error: "Failed to fetch db_classes" });
  }
});


// ============================
// CREATE ROLE
// ============================
router.post("/roles", verifyToken, canManageRoles, async (req, res) => {
  const { name, description } = req.body;

  if (!name || !description)
    return res.status(400).json({ message: "Name and description required" });

  try {
    if (await nameTaken(name))
      return res.status(409).json({ message: `A role called "${name}" already exists.` });
    await pool.query(
      "INSERT INTO roles (name, description) VALUES (?, ?)",
      [name, description]
    );

    res.json({ message: "Role created" });
  } catch (err) {
    console.error("POST /roles error:", err);
    res.status(500).json({ message: "Server error" });
  }
});

// ============================
// UPDATE ROLE
// ============================
router.put("/roles/:id", verifyToken, canManageRoles, async (req, res) => {
  const { id } = req.params;
  const { name, description } = req.body;

  if (!name || !description)
    return res.status(400).json({ message: "Name and description required" });

  try {
    const [cur] = await pool.query("SELECT * FROM roles WHERE id = ? AND is_system = 0", [id]);
    if (!cur.length) return res.status(404).json({ message: "Role not found" });
    if (await denyTopAdmin(req, res, "rename it", cur[0].name)) return;
    if (await nameTaken(name, id))
      return res.status(409).json({ message: `A role called "${name}" already exists.` });

    await pool.query("UPDATE roles SET name = ?, description = ? WHERE id = ?", [name, description, id]);

    res.json({ message: "Role updated" });
  } catch (err) {
    console.error("PUT /roles/:id error:", err);
    res.status(500).json({ message: "Server error" });
  }
});

// ============================
// DELETE ROLE
// ============================
router.delete("/roles/:id", verifyToken, canManageRoles, async (req, res) => {
  const { id } = req.params;

  try {
    const [cur] = await pool.query("SELECT * FROM roles WHERE id = ? AND is_system = 0", [id]);
    if (!cur.length) return res.status(404).json({ message: "Role not found" });
    if (await denyTopAdmin(req, res, "delete it", cur[0].name)) return;
    const [inUse] = await pool.query("SELECT COUNT(*) AS n FROM users WHERE user_role = ?", [cur[0].name]);
    if (Number(inUse[0].n))
      return res.status(409).json({ message: `${inUse[0].n} user(s) still have this role. Give them another role first.` });
    await pool.query("DELETE FROM role_menu_permissions WHERE role_id = ?", [id]);
    await pool.query("DELETE FROM roles WHERE id = ?", [id]);
    store.clear();
    res.json({ message: "Role deleted" });
  } catch (err) {
    console.error("DELETE /roles/:id error:", err);
    res.status(500).json({ message: "Server error" });
  }
});

module.exports = router;