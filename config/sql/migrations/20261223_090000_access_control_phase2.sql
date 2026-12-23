-- @scope: master   (hicaddata (officers) only)
-- Migration: access_control_phase2
-- Created: 2026-12-23T09:00:00.000Z
--
-- Actions per role and menu, the hidden system-owner role, 2FA and the admin
-- audit trail. Every role keeps the menus it has now, with every action, so
-- nobody loses work on release day: trim the ticks in Role Management.
-- Before running: node scripts/access-admin.js check

-- UP
ALTER TABLE role_menu_permissions
  ADD COLUMN can_view    TINYINT(1) NOT NULL DEFAULT 1,
  ADD COLUMN can_create  TINYINT(1) NOT NULL DEFAULT 0,
  ADD COLUMN can_edit    TINYINT(1) NOT NULL DEFAULT 0,
  ADD COLUMN can_delete  TINYINT(1) NOT NULL DEFAULT 0,
  ADD COLUMN can_approve TINYINT(1) NOT NULL DEFAULT 0,
  ADD COLUMN can_export  TINYINT(1) NOT NULL DEFAULT 0;

UPDATE role_menu_permissions
   SET can_create = 1, can_edit = 1, can_delete = 1, can_approve = 1, can_export = 1;

ALTER TABLE roles
  ADD COLUMN is_system TINYINT(1) NOT NULL DEFAULT 0,
  ADD COLUMN mfa_level VARCHAR(10) NULL;

UPDATE roles SET is_system = 1 WHERE name = 'HICAD';

INSERT INTO menu_items (menu_key, menu_name, parent_id, menu_order, menu_type)
SELECT x.k, x.n, (SELECT MIN(p.id) FROM menu_items p WHERE p.menu_key = x.par), x.o, 'item'
  FROM (SELECT 'admin-audit' k, 'Admin Audit Trail' n, 'administration' par, 20 o
        UNION ALL SELECT 'adjustments', 'Pay Head Adjustments', 'data-entry', 20
        UNION ALL SELECT 'payded-validation', 'Payments/Deductions Validation', 'data-entry', 21
        UNION ALL SELECT 'back-up', 'Payroll Files Back Up', 'payrollcalculations', 20
        UNION ALL SELECT 'restore', 'Payroll Files Restore', 'payrollcalculations', 21
        UNION ALL SELECT 'payslip-sync', 'Payslip Sync', 'utilities', 20
        UNION ALL SELECT 'consolidated-payslip', 'Consolidated Payslip', 'utilities', 21
        UNION ALL SELECT 'listof-exited-members', 'List of Exited Members', 'reports', 20) x
 WHERE NOT EXISTS (SELECT 1 FROM menu_items m WHERE m.menu_key = x.k);

-- Payslip Sync was entered with Database Restore's name, so the role editor
-- showed two pages called the same.
UPDATE menu_items SET menu_name = 'Payslip Sync'
 WHERE menu_key = 'payslip-sync' AND menu_name = 'Payroll Class Restore';

SET @c = (SELECT COUNT(*) FROM information_schema.columns
  WHERE table_schema = DATABASE() AND table_name = 'roles' AND column_name = 'is_super_admin');
SET @s = IF(@c = 0, 'ALTER TABLE roles ADD COLUMN is_super_admin TINYINT(1) NOT NULL DEFAULT 0', 'DO 0');
PREPARE st FROM @s;
EXECUTE st;
DEALLOCATE PREPARE st;

-- HICAD is the only super admin now. Other roles ticked Super admin used to skip
-- every check: they get every tick instead, to trim like any other role. The old
-- column is kept so the previous version still works after a rollback.
INSERT INTO role_menu_permissions (role_id, menu_item_id, can_view, can_create, can_edit, can_delete, can_approve, can_export)
SELECT r.id, m.id, 1, 1, 1, 1, 1, 1
  FROM roles r CROSS JOIN menu_items m
 WHERE r.is_super_admin = 1 AND r.is_system = 0
   AND NOT EXISTS (SELECT 1 FROM role_menu_permissions x WHERE x.role_id = r.id AND x.menu_item_id = m.id);

CREATE TABLE IF NOT EXISTS user_mfa (
  user_id        VARCHAR(50)  NOT NULL PRIMARY KEY,
  totp_secret    VARCHAR(255) NULL,
  totp_pending   VARCHAR(255) NULL,
  totp_last_step BIGINT       NOT NULL DEFAULT 0,
  email_hash     CHAR(64)     NULL,
  email_expires  BIGINT       NOT NULL DEFAULT 0,
  email_sent     BIGINT       NOT NULL DEFAULT 0,
  fails          INT          NOT NULL DEFAULT 0,
  locked_until   BIGINT       NOT NULL DEFAULT 0,
  reset_at       BIGINT       NOT NULL DEFAULT 0
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS user_mfa_recovery (
  user_id        VARCHAR(50)  NOT NULL,
  code_hash      CHAR(64)     NOT NULL,
  used_at        DATETIME     NULL,
  PRIMARY KEY (user_id, code_hash)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS admin_audit_log (
  id          BIGINT        NOT NULL PRIMARY KEY,
  at          VARCHAR(30)   NOT NULL,
  actor       VARCHAR(50)   NOT NULL,
  actor_role  VARCHAR(50)   NULL,
  ip          VARCHAR(45)   NULL,
  action      VARCHAR(150)  NOT NULL,
  target      VARCHAR(300)  NULL,
  status      SMALLINT      NULL,
  detail      TEXT          NULL,
  prev_hash   CHAR(64)      NOT NULL,
  hash        CHAR(64)      NOT NULL,
  INDEX idx_at (at),
  INDEX idx_actor (actor)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- DOWN
-- The audit trail and the 2FA tables are kept on purpose.
ALTER TABLE role_menu_permissions
  DROP COLUMN can_view, DROP COLUMN can_create, DROP COLUMN can_edit,
  DROP COLUMN can_delete, DROP COLUMN can_approve, DROP COLUMN can_export;
ALTER TABLE roles DROP COLUMN is_system, DROP COLUMN mfa_level;
