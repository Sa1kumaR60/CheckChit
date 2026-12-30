const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');

async function hasTable(connection, table) {
  const [[row]] = await connection.query(
    `SELECT 1 AS found FROM information_schema.TABLES
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? LIMIT 1`,
    [table]
  );
  return Boolean(row);
}

async function hasColumn(connection, table, column) {
  const [[row]] = await connection.query(
    `SELECT 1 AS found FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ? LIMIT 1`,
    [table, column]
  );
  return Boolean(row);
}

async function hasConstraint(connection, table, constraintName) {
  const [[row]] = await connection.query(
    `SELECT 1 AS found FROM information_schema.TABLE_CONSTRAINTS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND CONSTRAINT_NAME = ? LIMIT 1`,
    [table, constraintName]
  );
  return Boolean(row);
}

async function hasIndex(connection, table, indexName) {
  const [[row]] = await connection.query(
    `SELECT 1 AS found FROM information_schema.STATISTICS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND INDEX_NAME = ? LIMIT 1`,
    [table, indexName]
  );
  return Boolean(row);
}

async function migrate(connection) {
  const sqlPath = path.join(__dirname, '../migrations/043_platform_departments_and_hierarchy.sql');
  const rawSql = await fs.readFile(sqlPath, 'utf8');
  const checksum = crypto.createHash('sha256').update(rawSql).digest('hex');

  await connection.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version VARCHAR(64) PRIMARY KEY,
      name VARCHAR(190) NOT NULL,
      checksum CHAR(64) NULL,
      applied_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
    ) ENGINE=InnoDB
  `);

  await connection.query(`
    CREATE TABLE IF NOT EXISTS platform_departments (
      department_id BIGINT AUTO_INCREMENT PRIMARY KEY,
      department_code VARCHAR(32) NOT NULL UNIQUE,
      name VARCHAR(120) NOT NULL UNIQUE,
      description VARCHAR(500) NULL,
      status ENUM('ACTIVE', 'INACTIVE') NOT NULL DEFAULT 'ACTIVE',
      manager_staff_id BIGINT NULL,
      created_by_staff_id BIGINT NULL,
      deactivated_by_staff_id BIGINT NULL,
      deactivated_at DATETIME NULL,
      deactivation_reason VARCHAR(255) NULL,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      UNIQUE KEY uq_platform_dept_manager (manager_staff_id),
      INDEX ix_platform_dept_status_mgr (status, manager_staff_id),
      CONSTRAINT fk_platform_dept_mgr FOREIGN KEY (manager_staff_id) REFERENCES platform_staff(staff_id) ON DELETE SET NULL,
      CONSTRAINT fk_platform_dept_creator FOREIGN KEY (created_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE SET NULL,
      CONSTRAINT fk_platform_dept_deactivator FOREIGN KEY (deactivated_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE SET NULL
    ) ENGINE=InnoDB
  `);

  await connection.query(`
    CREATE TABLE IF NOT EXISTS platform_department_teams (
      team_id BIGINT AUTO_INCREMENT PRIMARY KEY,
      department_id BIGINT NOT NULL,
      name VARCHAR(100) NOT NULL,
      description VARCHAR(255) NULL,
      team_lead_staff_id BIGINT NULL,
      status ENUM('ACTIVE', 'INACTIVE') NOT NULL DEFAULT 'ACTIVE',
      appointed_by_staff_id BIGINT NULL,
      appointed_at DATETIME NULL,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      UNIQUE KEY uq_dept_team_name (department_id, name),
      UNIQUE KEY uq_platform_team_lead (team_lead_staff_id),
      INDEX ix_dept_team_lead (team_lead_staff_id, status),
      CONSTRAINT fk_dept_team_dept FOREIGN KEY (department_id) REFERENCES platform_departments(department_id) ON DELETE RESTRICT,
      CONSTRAINT fk_dept_team_lead FOREIGN KEY (team_lead_staff_id) REFERENCES platform_staff(staff_id) ON DELETE SET NULL,
      CONSTRAINT fk_dept_team_appointer FOREIGN KEY (appointed_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE SET NULL
    ) ENGINE=InnoDB
  `);

  if (!(await hasColumn(connection, 'platform_staff', 'department_id'))) {
    await connection.query(`ALTER TABLE platform_staff ADD COLUMN department_id BIGINT NULL AFTER role_id`);
  }
  if (!(await hasColumn(connection, 'platform_staff', 'team_id'))) {
    await connection.query(`ALTER TABLE platform_staff ADD COLUMN team_id BIGINT NULL AFTER department_id`);
  }
  if (!(await hasColumn(connection, 'platform_staff', 'reports_to_staff_id'))) {
    await connection.query(`ALTER TABLE platform_staff ADD COLUMN reports_to_staff_id BIGINT NULL AFTER team_id`);
  }
  if (!(await hasIndex(connection, 'platform_staff', 'ix_platform_staff_dept_team'))) {
    await connection.query(`ALTER TABLE platform_staff ADD INDEX ix_platform_staff_dept_team (department_id, team_id, status)`);
  }
  if (!(await hasConstraint(connection, 'platform_staff', 'fk_platform_staff_dept'))) {
    await connection.query(
      `ALTER TABLE platform_staff ADD CONSTRAINT fk_platform_staff_dept FOREIGN KEY (department_id) REFERENCES platform_departments(department_id) ON DELETE RESTRICT`
    );
  }
  if (!(await hasConstraint(connection, 'platform_staff', 'fk_platform_staff_team'))) {
    await connection.query(
      `ALTER TABLE platform_staff ADD CONSTRAINT fk_platform_staff_team FOREIGN KEY (team_id) REFERENCES platform_department_teams(team_id) ON DELETE SET NULL`
    );
  }
  if (!(await hasConstraint(connection, 'platform_staff', 'fk_platform_staff_reports_to'))) {
    await connection.query(
      `ALTER TABLE platform_staff ADD CONSTRAINT fk_platform_staff_reports_to FOREIGN KEY (reports_to_staff_id) REFERENCES platform_staff(staff_id) ON DELETE SET NULL`
    );
  }

  await connection.query(`
    CREATE TABLE IF NOT EXISTS platform_department_transfer_requests (
      department_transfer_id BIGINT AUTO_INCREMENT PRIMARY KEY,
      staff_id BIGINT NOT NULL,
      from_department_id BIGINT NOT NULL,
      to_department_id BIGINT NOT NULL,
      to_team_id BIGINT NULL,
      requested_by_staff_id BIGINT NOT NULL,
      request_reason VARCHAR(500) NOT NULL,
      status ENUM(
        'PENDING_SOURCE_MANAGER',
        'PENDING_TARGET_MANAGER',
        'PENDING_OWNER_APPROVAL',
        'APPROVED',
        'REJECTED',
        'CANCELLED'
      ) NOT NULL DEFAULT 'PENDING_SOURCE_MANAGER',
      source_manager_staff_id BIGINT NULL,
      source_manager_decision ENUM('RECOMMEND', 'OBJECT', 'WAIVED_BY_OWNER') NULL,
      source_manager_note VARCHAR(500) NULL,
      source_manager_decided_at DATETIME NULL,
      target_manager_staff_id BIGINT NULL,
      target_manager_decision ENUM('RECOMMEND', 'OBJECT', 'WAIVED_BY_OWNER') NULL,
      target_manager_note VARCHAR(500) NULL,
      target_manager_decided_at DATETIME NULL,
      owner_staff_id BIGINT NULL,
      owner_decision ENUM('APPROVE', 'REJECT') NULL,
      owner_note VARCHAR(500) NULL,
      owner_override_used TINYINT(1) NOT NULL DEFAULT 0,
      owner_decided_at DATETIME NULL,
      cancelled_by_staff_id BIGINT NULL,
      cancelled_reason VARCHAR(255) NULL,
      cancelled_at DATETIME NULL,
      effective_at DATETIME NULL,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      INDEX ix_dept_xfer_staff_status (staff_id, status),
      INDEX ix_dept_xfer_from_status (from_department_id, status),
      INDEX ix_dept_xfer_to_status (to_department_id, status),
      CONSTRAINT fk_dept_xfer_staff FOREIGN KEY (staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT,
      CONSTRAINT fk_dept_xfer_from FOREIGN KEY (from_department_id) REFERENCES platform_departments(department_id) ON DELETE RESTRICT,
      CONSTRAINT fk_dept_xfer_to FOREIGN KEY (to_department_id) REFERENCES platform_departments(department_id) ON DELETE RESTRICT,
      CONSTRAINT fk_dept_xfer_to_team FOREIGN KEY (to_team_id) REFERENCES platform_department_teams(team_id) ON DELETE SET NULL,
      CONSTRAINT fk_dept_xfer_requester FOREIGN KEY (requested_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT,
      CONSTRAINT fk_dept_xfer_src_mgr FOREIGN KEY (source_manager_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT,
      CONSTRAINT fk_dept_xfer_tgt_mgr FOREIGN KEY (target_manager_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT,
      CONSTRAINT fk_dept_xfer_owner FOREIGN KEY (owner_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT,
      CONSTRAINT fk_dept_xfer_canceller FOREIGN KEY (cancelled_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT
    ) ENGINE=InnoDB
  `);

  await connection.query(`
    CREATE TABLE IF NOT EXISTS platform_department_assignment_history (
      history_id BIGINT AUTO_INCREMENT PRIMARY KEY,
      event_uuid CHAR(36) NOT NULL UNIQUE,
      staff_id BIGINT NOT NULL,
      from_department_id BIGINT NULL,
      to_department_id BIGINT NULL,
      from_team_id BIGINT NULL,
      to_team_id BIGINT NULL,
      from_org_role ENUM('OWNER', 'MANAGER', 'TEAM_LEAD', 'MEMBER', 'UNASSIGNED') NULL,
      to_org_role ENUM('OWNER', 'MANAGER', 'TEAM_LEAD', 'MEMBER', 'UNASSIGNED') NOT NULL,
      change_type ENUM(
        'INITIAL_ASSIGN',
        'MANAGER_APPOINTED',
        'MANAGER_REPLACED',
        'MANAGER_REMOVED_ON_DEACTIVATION',
        'TEAM_LEAD_APPOINTED',
        'TEAM_LEAD_REMOVED',
        'TEAM_ASSIGNED',
        'TEAM_DEACTIVATED',
        'REPORTING_UPDATED',
        'TRANSFER_APPROVED'
      ) NOT NULL,
      department_transfer_id BIGINT NULL,
      approved_by_staff_id BIGINT NOT NULL,
      reason VARCHAR(255) NULL,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      INDEX ix_dept_hist_staff (staff_id, created_at DESC, history_id DESC),
      INDEX ix_dept_hist_to_dept (to_department_id, created_at DESC),
      CONSTRAINT fk_dept_hist_staff FOREIGN KEY (staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT,
      CONSTRAINT fk_dept_hist_from_dept FOREIGN KEY (from_department_id) REFERENCES platform_departments(department_id) ON DELETE RESTRICT,
      CONSTRAINT fk_dept_hist_to_dept FOREIGN KEY (to_department_id) REFERENCES platform_departments(department_id) ON DELETE RESTRICT,
      CONSTRAINT fk_dept_hist_from_team FOREIGN KEY (from_team_id) REFERENCES platform_department_teams(team_id) ON DELETE RESTRICT,
      CONSTRAINT fk_dept_hist_to_team FOREIGN KEY (to_team_id) REFERENCES platform_department_teams(team_id) ON DELETE RESTRICT,
      CONSTRAINT fk_dept_hist_xfer FOREIGN KEY (department_transfer_id) REFERENCES platform_department_transfer_requests(department_transfer_id) ON DELETE RESTRICT,
      CONSTRAINT fk_dept_hist_actor FOREIGN KEY (approved_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT
    ) ENGINE=InnoDB
  `);

  await connection.query(`
    CREATE TABLE IF NOT EXISTS platform_department_tasks (
      task_id BIGINT AUTO_INCREMENT PRIMARY KEY,
      task_code VARCHAR(32) NOT NULL UNIQUE,
      department_id BIGINT NOT NULL,
      team_id BIGINT NULL,
      title VARCHAR(180) NOT NULL,
      description TEXT NULL,
      category VARCHAR(64) NOT NULL DEFAULT 'GENERAL',
      priority ENUM('LOW', 'MEDIUM', 'HIGH', 'URGENT') NOT NULL DEFAULT 'MEDIUM',
      weight_points TINYINT UNSIGNED NOT NULL DEFAULT 1,
      status ENUM(
        'ASSIGNED',
        'IN_PROGRESS',
        'SUBMITTED_FOR_REVIEW',
        'CHANGES_REQUESTED',
        'APPROVED',
        'ESCALATED',
        'CANCELLED'
      ) NOT NULL DEFAULT 'ASSIGNED',
      assigned_to_staff_id BIGINT NOT NULL,
      assigned_by_staff_id BIGINT NOT NULL,
      review_assigned_to_staff_id BIGINT NULL,
      reviewed_by_staff_id BIGINT NULL,
      review_note VARCHAR(500) NULL,
      reviewed_at DATETIME NULL,
      escalated_to_staff_id BIGINT NULL,
      escalation_reason VARCHAR(255) NULL,
      escalated_at DATETIME NULL,
      due_at DATETIME NULL,
      submitted_at DATETIME NULL,
      completed_at DATETIME NULL,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      INDEX ix_dept_tasks_dept_status (department_id, status, due_at),
      INDEX ix_dept_tasks_assignee (assigned_to_staff_id, status),
      INDEX ix_dept_tasks_reviewer (review_assigned_to_staff_id, status),
      INDEX ix_dept_tasks_team (team_id, status),
      CONSTRAINT fk_dept_task_dept FOREIGN KEY (department_id) REFERENCES platform_departments(department_id) ON DELETE RESTRICT,
      CONSTRAINT fk_dept_task_team FOREIGN KEY (team_id) REFERENCES platform_department_teams(team_id) ON DELETE SET NULL,
      CONSTRAINT fk_dept_task_assignee FOREIGN KEY (assigned_to_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT,
      CONSTRAINT fk_dept_task_assigner FOREIGN KEY (assigned_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT,
      CONSTRAINT fk_dept_task_rev_assignee FOREIGN KEY (review_assigned_to_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT,
      CONSTRAINT fk_dept_task_reviewer FOREIGN KEY (reviewed_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT,
      CONSTRAINT fk_dept_task_escalated FOREIGN KEY (escalated_to_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT
    ) ENGINE=InnoDB
  `);

  await connection.query(`
    CREATE TABLE IF NOT EXISTS platform_department_task_events (
      task_event_id BIGINT AUTO_INCREMENT PRIMARY KEY,
      event_uuid CHAR(36) NOT NULL UNIQUE,
      task_id BIGINT NOT NULL,
      event_type ENUM(
        'CREATED',
        'ASSIGNED',
        'REASSIGNED',
        'STATUS_CHANGED',
        'REVIEW_REASSIGNED',
        'REVIEW_APPROVED',
        'REVIEW_CHANGES_REQUESTED',
        'ESCALATED',
        'CANCELLED'
      ) NOT NULL,
      actor_staff_id BIGINT NOT NULL,
      from_status VARCHAR(40) NULL,
      to_status VARCHAR(40) NULL,
      from_assignee_staff_id BIGINT NULL,
      to_assignee_staff_id BIGINT NULL,
      from_reviewer_staff_id BIGINT NULL,
      to_reviewer_staff_id BIGINT NULL,
      escalated_to_staff_id BIGINT NULL,
      note VARCHAR(500) NULL,
      metadata_json JSON NULL,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      INDEX ix_dept_task_events_task (task_id, task_event_id ASC),
      CONSTRAINT fk_dept_te_task FOREIGN KEY (task_id) REFERENCES platform_department_tasks(task_id) ON DELETE RESTRICT,
      CONSTRAINT fk_dept_te_actor FOREIGN KEY (actor_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT
    ) ENGINE=InnoDB
  `);

  const triggers = [
    ['trg_platform_dept_inactive_no_mgr_bi', `CREATE TRIGGER trg_platform_dept_inactive_no_mgr_bi BEFORE INSERT ON platform_departments FOR EACH ROW BEGIN IF NEW.status = 'INACTIVE' AND NEW.manager_staff_id IS NOT NULL THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Inactive department cannot retain an active manager assignment'; END IF; END`],
    ['trg_platform_dept_inactive_no_mgr_bu', `CREATE TRIGGER trg_platform_dept_inactive_no_mgr_bu BEFORE UPDATE ON platform_departments FOR EACH ROW BEGIN IF NEW.status = 'INACTIVE' AND NEW.manager_staff_id IS NOT NULL THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Inactive department cannot retain an active manager assignment'; END IF; END`],
    ['trg_platform_team_inactive_no_lead_bi', `CREATE TRIGGER trg_platform_team_inactive_no_lead_bi BEFORE INSERT ON platform_department_teams FOR EACH ROW BEGIN IF NEW.status = 'INACTIVE' AND NEW.team_lead_staff_id IS NOT NULL THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Inactive team cannot retain an active team lead assignment'; END IF; END`],
    ['trg_platform_team_inactive_no_lead_bu', `CREATE TRIGGER trg_platform_team_inactive_no_lead_bu BEFORE UPDATE ON platform_department_teams FOR EACH ROW BEGIN IF NEW.status = 'INACTIVE' AND NEW.team_lead_staff_id IS NOT NULL THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Inactive team cannot retain an active team lead assignment'; END IF; END`],
    ['trg_platform_staff_no_stale_leadership', `CREATE TRIGGER trg_platform_staff_no_stale_leadership BEFORE UPDATE ON platform_staff FOR EACH ROW BEGIN IF NOT (NEW.department_id <=> OLD.department_id) THEN IF EXISTS (SELECT 1 FROM platform_departments WHERE manager_staff_id = OLD.staff_id AND NOT (department_id <=> NEW.department_id)) OR EXISTS (SELECT 1 FROM platform_department_teams WHERE team_lead_staff_id = OLD.staff_id AND NOT (department_id <=> NEW.department_id)) THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Remove or replace active leadership appointment before changing department'; END IF; END IF; END`],
    ['trg_platform_dept_history_no_update', `CREATE TRIGGER trg_platform_dept_history_no_update BEFORE UPDATE ON platform_department_assignment_history FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'platform_department_assignment_history is append-only: updates are forbidden'`],
    ['trg_platform_dept_history_no_delete', `CREATE TRIGGER trg_platform_dept_history_no_delete BEFORE DELETE ON platform_department_assignment_history FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'platform_department_assignment_history is append-only: deletes are forbidden'`],
    ['trg_platform_dept_task_events_no_update', `CREATE TRIGGER trg_platform_dept_task_events_no_update BEFORE UPDATE ON platform_department_task_events FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'platform_department_task_events is append-only: updates are forbidden'`],
    ['trg_platform_dept_task_events_no_delete', `CREATE TRIGGER trg_platform_dept_task_events_no_delete BEFORE DELETE ON platform_department_task_events FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'platform_department_task_events is append-only: deletes are forbidden'`],
  ];
  for (const [name, ddl] of triggers) {
    await connection.query(`DROP TRIGGER IF EXISTS ${name}`);
    await connection.query(ddl);
  }

  await connection.query(`
    INSERT IGNORE INTO platform_departments (department_code, name, description, status) VALUES
      ('DEPT-SUP', 'Customer Support', 'Member and organizer support ticket triage, guidance, and escalations', 'ACTIVE'),
      ('DEPT-MKT', 'Marketing', 'Non-financial customer outreach, templates, campaigns, and growth analytics', 'ACTIVE'),
      ('DEPT-OPS', 'Operations', 'Day-to-day platform operations, directory governance, and operational SLAs', 'ACTIVE'),
      ('DEPT-RISK', 'Investigation & Risk', 'Platform compliance, account risk reviews, and internal investigations', 'ACTIVE'),
      ('DEPT-TECH', 'Technology', 'Platform engineering, reliability, integrations, and security operations', 'ACTIVE'),
      ('DEPT-FIN', 'Finance & Administration', 'Internal company administration and corporate governance', 'ACTIVE')
  `);

  await connection.query(`
    INSERT IGNORE INTO platform_permissions (permission_key, category, description) VALUES
      ('platform.departments.read', 'Departments', 'View organisational departments, teams, and reporting hierarchy'),
      ('platform.departments.manage', 'Departments', 'Create, update, deactivate departments and appoint or replace managers'),
      ('platform.departments.teams.manage', 'Departments', 'Create teams and appoint or replace team leads within department scope'),
      ('platform.departments.tasks.read', 'Departments', 'View scoped department tasks, workloads, and task event timelines'),
      ('platform.departments.tasks.assign', 'Departments', 'Assign department tasks, review submitted work, and escalate issues'),
      ('platform.departments.transfers.read', 'Departments', 'View and initiate interdepartmental employee transfer requests'),
      ('platform.departments.transfers.recommend', 'Departments', 'Submit source or target manager transfer recommendations'),
      ('platform.departments.transfers.approve', 'Departments', 'Approve, reject, or waive missing manager recommendations on transfers')
  `);

  await connection.query(`
    INSERT IGNORE INTO platform_role_permissions (role_id, permission_id)
    SELECT r.role_id, p.permission_id
    FROM platform_roles r
    JOIN platform_permissions p ON (
      r.role_key = 'PLATFORM_OWNER' AND p.permission_key LIKE 'platform.departments.%'
    ) OR (
      r.role_key IN ('SUPPORT_LEAD', 'SUPPORT_AGENT', 'OPS_ANALYST', 'COMMS_MANAGER', 'SECURITY_AUDITOR')
      AND p.permission_key IN (
        'platform.departments.read',
        'platform.departments.tasks.read',
        'platform.departments.transfers.read'
      )
    )
  `);

  await connection.query(
    `INSERT INTO schema_migrations (version, name, checksum)
     VALUES ('043', '043_platform_departments_and_hierarchy', ?)
     ON DUPLICATE KEY UPDATE checksum = VALUES(checksum)`,
    [checksum]
  );
}

async function rollback(connection) {
  for (const name of [
    'trg_platform_dept_task_events_no_delete',
    'trg_platform_dept_task_events_no_update',
    'trg_platform_dept_history_no_delete',
    'trg_platform_dept_history_no_update',
    'trg_platform_staff_no_stale_leadership',
    'trg_platform_team_inactive_no_lead_bu',
    'trg_platform_team_inactive_no_lead_bi',
    'trg_platform_dept_inactive_no_mgr_bu',
    'trg_platform_dept_inactive_no_mgr_bi',
  ]) {
    await connection.query(`DROP TRIGGER IF EXISTS ${name}`);
  }

  for (const table of [
    'platform_department_task_events',
    'platform_department_tasks',
    'platform_department_assignment_history',
    'platform_department_transfer_requests',
  ]) {
    await connection.query(`DROP TABLE IF EXISTS ${table}`);
  }

  if (await hasTable(connection, 'platform_staff')) {
    if (await hasConstraint(connection, 'platform_staff', 'fk_platform_staff_reports_to')) {
      await connection.query(`ALTER TABLE platform_staff DROP FOREIGN KEY fk_platform_staff_reports_to`);
    }
    if (await hasConstraint(connection, 'platform_staff', 'fk_platform_staff_team')) {
      await connection.query(`ALTER TABLE platform_staff DROP FOREIGN KEY fk_platform_staff_team`);
    }
    if (await hasConstraint(connection, 'platform_staff', 'fk_platform_staff_dept')) {
      await connection.query(`ALTER TABLE platform_staff DROP FOREIGN KEY fk_platform_staff_dept`);
    }
    if (await hasIndex(connection, 'platform_staff', 'ix_platform_staff_dept_team')) {
      await connection.query(`ALTER TABLE platform_staff DROP INDEX ix_platform_staff_dept_team`);
    }
    if (await hasColumn(connection, 'platform_staff', 'reports_to_staff_id')) {
      await connection.query(`ALTER TABLE platform_staff DROP COLUMN reports_to_staff_id`);
    }
    if (await hasColumn(connection, 'platform_staff', 'team_id')) {
      await connection.query(`ALTER TABLE platform_staff DROP COLUMN team_id`);
    }
    if (await hasColumn(connection, 'platform_staff', 'department_id')) {
      await connection.query(`ALTER TABLE platform_staff DROP COLUMN department_id`);
    }
  }

  await connection.query(`DROP TABLE IF EXISTS platform_department_teams`);
  await connection.query(`DROP TABLE IF EXISTS platform_departments`);

  if (await hasTable(connection, 'platform_permissions')) {
    await connection.query(
      `DELETE prp FROM platform_role_permissions prp
       JOIN platform_permissions p ON p.permission_id = prp.permission_id
       WHERE p.permission_key LIKE 'platform.departments.%'`
    );
    await connection.query(
      `DELETE psp FROM platform_staff_permissions psp
       JOIN platform_permissions p ON p.permission_id = psp.permission_id
       WHERE p.permission_key LIKE 'platform.departments.%'`
    );
    await connection.query(`DELETE FROM platform_permissions WHERE permission_key LIKE 'platform.departments.%'`);
  }

  await connection.query(
    `DELETE FROM schema_migrations WHERE version = '043' AND name = '043_platform_departments_and_hierarchy'`
  );
}

if (require.main === module) {
  require('dotenv').config({ path: path.join(__dirname, '../.env'), quiet: true });
  const db = require('../db');
  const isRollback = process.argv.includes('--rollback');
  (isRollback ? rollback(db.promise()) : migrate(db.promise()))
    .then(() => console.log(`Platform department migration 043 ${isRollback ? 'rolled back' : 'complete'}.`))
    .catch((error) => {
      console.error('Migration 043 failed:', error.code || error.message);
      process.exitCode = 1;
    })
    .finally(() => db.end());
}

module.exports = { migrate, rollback };
