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
  const sqlPath = path.join(__dirname, '../migrations/044_platform_staff_recruitment_and_lifecycle.sql');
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

  await connection.query(
    `ALTER TABLE platform_staff
     MODIFY COLUMN status ENUM('PENDING_MFA', 'ACTIVE', 'SUSPENDED', 'DEACTIVATED') NOT NULL DEFAULT 'ACTIVE'`
  );

  if (!(await hasColumn(connection, 'platform_staff', 'employment_type'))) {
    await connection.query(
      `ALTER TABLE platform_staff ADD COLUMN employment_type ENUM('FULL_TIME', 'PART_TIME', 'CONTRACT', 'INTERN') NULL DEFAULT NULL AFTER reports_to_staff_id`
    );
  }
  if (!(await hasColumn(connection, 'platform_staff', 'compensation_basis'))) {
    await connection.query(
      `ALTER TABLE platform_staff ADD COLUMN compensation_basis ENUM('MONTHLY', 'ANNUAL_CTC', 'HOURLY', 'PER_PROJECT') NULL DEFAULT NULL AFTER employment_type`
    );
  }
  if (!(await hasColumn(connection, 'platform_staff', 'agreed_compensation_inr'))) {
    await connection.query(
      `ALTER TABLE platform_staff ADD COLUMN agreed_compensation_inr DECIMAL(12,2) NULL DEFAULT NULL AFTER compensation_basis`
    );
  }
  if (!(await hasColumn(connection, 'platform_staff', 'joining_date'))) {
    await connection.query(
      `ALTER TABLE platform_staff ADD COLUMN joining_date DATE NULL DEFAULT NULL AFTER agreed_compensation_inr`
    );
  }
  if (!(await hasColumn(connection, 'platform_staff', 'exit_status'))) {
    await connection.query(
      `ALTER TABLE platform_staff ADD COLUMN exit_status ENUM('NONE', 'RESIGNATION_PENDING', 'TERMINATION_PENDING', 'EXIT_IN_PROGRESS', 'EXITED') NOT NULL DEFAULT 'NONE' AFTER joining_date`
    );
  }
  if (!(await hasColumn(connection, 'platform_staff', 'must_change_password'))) {
    await connection.query(
      `ALTER TABLE platform_staff ADD COLUMN must_change_password TINYINT(1) NOT NULL DEFAULT 0 AFTER exit_status`
    );
  }
  if (!(await hasColumn(connection, 'platform_staff', 'hired_from_candidate_id'))) {
    await connection.query(
      `ALTER TABLE platform_staff ADD COLUMN hired_from_candidate_id BIGINT NULL DEFAULT NULL AFTER must_change_password`
    );
  }
  if (!(await hasIndex(connection, 'platform_staff', 'ix_platform_staff_hired_candidate'))) {
    await connection.query(`ALTER TABLE platform_staff ADD INDEX ix_platform_staff_hired_candidate (hired_from_candidate_id)`);
  }
  if (!(await hasIndex(connection, 'platform_staff', 'ix_platform_staff_exit_status'))) {
    await connection.query(`ALTER TABLE platform_staff ADD INDEX ix_platform_staff_exit_status (exit_status, status)`);
  }

  await connection.query(`
    CREATE TABLE IF NOT EXISTS platform_hiring_requests (
      hiring_request_id BIGINT AUTO_INCREMENT PRIMARY KEY,
      request_code VARCHAR(32) NOT NULL UNIQUE,
      department_id BIGINT NOT NULL,
      team_id BIGINT NULL,
      requested_by_staff_id BIGINT NOT NULL,
      target_role_key VARCHAR(64) NOT NULL,
      job_title VARCHAR(160) NOT NULL,
      headcount INT UNSIGNED NOT NULL,
      reserved_count INT UNSIGNED NOT NULL DEFAULT 0,
      filled_count INT UNSIGNED NOT NULL DEFAULT 0,
      responsibilities TEXT NOT NULL,
      qualifications TEXT NOT NULL,
      min_experience_years DECIMAL(4,1) NOT NULL DEFAULT 0.0,
      compensation_basis ENUM('MONTHLY', 'ANNUAL_CTC', 'HOURLY', 'PER_PROJECT') NOT NULL,
      salary_min_inr DECIMAL(12,2) NOT NULL,
      salary_max_inr DECIMAL(12,2) NOT NULL,
      employment_type ENUM('FULL_TIME', 'PART_TIME', 'CONTRACT', 'INTERN') NOT NULL,
      business_justification TEXT NOT NULL,
      target_joining_date DATE NOT NULL,
      approved_snapshot_json JSON NULL,
      status ENUM(
        'SUBMITTED',
        'CHANGES_REQUESTED',
        'APPROVED',
        'PENDING_REAPPROVAL',
        'REJECTED',
        'CANCELLED',
        'CLOSED'
      ) NOT NULL DEFAULT 'SUBMITTED',
      owner_decided_by_staff_id BIGINT NULL,
      owner_decision_note VARCHAR(500) NULL,
      owner_decided_at DATETIME NULL,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      INDEX ix_hiring_req_dept_status (department_id, status),
      INDEX ix_hiring_req_status (status, created_at DESC),
      CONSTRAINT chk_hiring_headcount CHECK (headcount >= 1 AND reserved_count + filled_count <= headcount),
      CONSTRAINT chk_hiring_salary CHECK (salary_min_inr >= 0 AND salary_max_inr >= salary_min_inr),
      CONSTRAINT fk_hiring_req_dept FOREIGN KEY (department_id) REFERENCES platform_departments(department_id) ON DELETE RESTRICT,
      CONSTRAINT fk_hiring_req_team FOREIGN KEY (team_id) REFERENCES platform_department_teams(team_id) ON DELETE SET NULL,
      CONSTRAINT fk_hiring_req_requester FOREIGN KEY (requested_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT,
      CONSTRAINT fk_hiring_req_owner FOREIGN KEY (owner_decided_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT
    ) ENGINE=InnoDB
  `);

  await connection.query(`
    CREATE TABLE IF NOT EXISTS platform_hiring_request_events (
      hiring_event_id BIGINT AUTO_INCREMENT PRIMARY KEY,
      event_uuid CHAR(36) NOT NULL UNIQUE,
      hiring_request_id BIGINT NOT NULL,
      event_type ENUM(
        'CREATED',
        'REVISED',
        'APPROVED',
        'MODIFIED_AND_APPROVED',
        'CHANGES_REQUESTED',
        'PENDING_REAPPROVAL',
        'REJECTED',
        'CANCELLED',
        'CLOSED',
        'HEADCOUNT_RESERVED',
        'HEADCOUNT_RELEASED',
        'HEADCOUNT_FILLED'
      ) NOT NULL,
      actor_staff_id BIGINT NOT NULL,
      from_status VARCHAR(40) NULL,
      to_status VARCHAR(40) NULL,
      note VARCHAR(500) NULL,
      snapshot_json JSON NULL,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      INDEX ix_hiring_events_req (hiring_request_id, hiring_event_id ASC),
      CONSTRAINT fk_hiring_ev_req FOREIGN KEY (hiring_request_id) REFERENCES platform_hiring_requests(hiring_request_id) ON DELETE RESTRICT,
      CONSTRAINT fk_hiring_ev_actor FOREIGN KEY (actor_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT
    ) ENGINE=InnoDB
  `);

  await connection.query(`
    CREATE TABLE IF NOT EXISTS platform_candidates (
      candidate_id BIGINT AUTO_INCREMENT PRIMARY KEY,
      candidate_code VARCHAR(32) NOT NULL UNIQUE,
      hiring_request_id BIGINT NOT NULL,
      department_id BIGINT NOT NULL,
      full_name VARCHAR(140) NOT NULL,
      email VARCHAR(190) NOT NULL,
      phone VARCHAR(20) NULL,
      experience_years DECIMAL(4,1) NOT NULL DEFAULT 0.0,
      qualifications_summary TEXT NOT NULL,
      resume_notes TEXT NULL,
      proposed_compensation_basis ENUM('MONTHLY', 'ANNUAL_CTC', 'HOURLY', 'PER_PROJECT') NOT NULL,
      proposed_salary_inr DECIMAL(12,2) NOT NULL,
      proposed_employment_type ENUM('FULL_TIME', 'PART_TIME', 'CONTRACT', 'INTERN') NOT NULL,
      proposed_joining_date DATE NULL,
      stage ENUM(
        'APPLIED',
        'SCREENING',
        'INTERVIEWING',
        'SHORTLISTED',
        'SUBMITTED_FOR_OWNER_APPROVAL',
        'OWNER_APPROVED',
        'OWNER_REJECTED',
        'INVITED',
        'HIRED',
        'WITHDRAWN'
      ) NOT NULL DEFAULT 'APPLIED',
      is_rehire TINYINT(1) NOT NULL DEFAULT 0,
      rehire_previous_staff_id BIGINT NULL,
      rehire_justification VARCHAR(500) NULL,
      owner_approved_compensation_basis ENUM('MONTHLY', 'ANNUAL_CTC', 'HOURLY', 'PER_PROJECT') NULL,
      owner_approved_salary_inr DECIMAL(12,2) NULL,
      owner_approved_role_key VARCHAR(64) NULL,
      owner_approved_employment_type ENUM('FULL_TIME', 'PART_TIME', 'CONTRACT', 'INTERN') NULL,
      owner_approved_joining_date DATE NULL,
      owner_decided_by_staff_id BIGINT NULL,
      owner_decision_note VARCHAR(500) NULL,
      owner_decided_at DATETIME NULL,
      hired_staff_id BIGINT NULL,
      created_by_staff_id BIGINT NOT NULL,
      legal_hold TINYINT(1) NOT NULL DEFAULT 0,
      legal_hold_reason VARCHAR(255) NULL,
      legal_hold_by_staff_id BIGINT NULL,
      terminal_at DATETIME NULL,
      retention_days INT UNSIGNED NOT NULL DEFAULT 180,
      anonymized_at DATETIME NULL,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      UNIQUE KEY uq_candidate_req_email (hiring_request_id, email),
      INDEX ix_candidates_dept_stage (department_id, stage),
      INDEX ix_candidates_retention (anonymized_at, legal_hold, terminal_at),
      CONSTRAINT chk_cand_salary CHECK (proposed_salary_inr >= 0),
      CONSTRAINT fk_cand_hiring_req FOREIGN KEY (hiring_request_id) REFERENCES platform_hiring_requests(hiring_request_id) ON DELETE RESTRICT,
      CONSTRAINT fk_cand_dept FOREIGN KEY (department_id) REFERENCES platform_departments(department_id) ON DELETE RESTRICT,
      CONSTRAINT fk_cand_rehire_staff FOREIGN KEY (rehire_previous_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT,
      CONSTRAINT fk_cand_owner FOREIGN KEY (owner_decided_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT,
      CONSTRAINT fk_cand_hired_staff FOREIGN KEY (hired_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT,
      CONSTRAINT fk_cand_creator FOREIGN KEY (created_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT,
      CONSTRAINT fk_cand_legal_hold_actor FOREIGN KEY (legal_hold_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT
    ) ENGINE=InnoDB
  `);

  if (!(await hasConstraint(connection, 'platform_staff', 'fk_platform_staff_hired_candidate'))) {
    await connection.query(
      `ALTER TABLE platform_staff
       ADD CONSTRAINT fk_platform_staff_hired_candidate
       FOREIGN KEY (hired_from_candidate_id) REFERENCES platform_candidates(candidate_id) ON DELETE SET NULL`
    );
  }

  await connection.query(`
    CREATE TABLE IF NOT EXISTS platform_candidate_events (
      candidate_event_id BIGINT AUTO_INCREMENT PRIMARY KEY,
      event_uuid CHAR(36) NOT NULL UNIQUE,
      candidate_id BIGINT NOT NULL,
      event_type ENUM(
        'CREATED',
        'STAGE_CHANGED',
        'INTERVIEW_RECORDED',
        'SUBMITTED_FOR_OWNER_APPROVAL',
        'OWNER_APPROVED',
        'OWNER_REJECTED',
        'INVITATION_ISSUED',
        'INVITATION_REVOKED',
        'INVITATION_ACCEPTED_PENDING_MFA',
        'CANDIDATE_HIRED_MFA_ACTIVATED',
        'WITHDRAWN',
        'PRE_ACTIVATION_CANCELLED',
        'LEGAL_HOLD_UPDATED',
        'PII_ANONYMIZED'
      ) NOT NULL,
      actor_staff_id BIGINT NULL,
      from_stage VARCHAR(40) NULL,
      to_stage VARCHAR(40) NULL,
      note VARCHAR(500) NULL,
      metadata_json JSON NULL,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      INDEX ix_cand_events_cand (candidate_id, candidate_event_id ASC),
      CONSTRAINT fk_cand_ev_cand FOREIGN KEY (candidate_id) REFERENCES platform_candidates(candidate_id) ON DELETE RESTRICT,
      CONSTRAINT fk_cand_ev_actor FOREIGN KEY (actor_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT
    ) ENGINE=InnoDB
  `);

  await connection.query(`
    CREATE TABLE IF NOT EXISTS platform_candidate_interviews (
      interview_id BIGINT AUTO_INCREMENT PRIMARY KEY,
      candidate_id BIGINT NOT NULL,
      interviewer_staff_id BIGINT NOT NULL,
      round_name VARCHAR(100) NOT NULL,
      rating TINYINT UNSIGNED NOT NULL,
      recommendation ENUM('STRONG_HIRE', 'HIRE', 'HOLD', 'NO_HIRE') NOT NULL,
      feedback_notes TEXT NOT NULL,
      interviewed_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      INDEX ix_cand_interview_cand (candidate_id, interviewed_at DESC),
      CONSTRAINT chk_interview_rating CHECK (rating BETWEEN 1 AND 5),
      CONSTRAINT fk_cand_int_cand FOREIGN KEY (candidate_id) REFERENCES platform_candidates(candidate_id) ON DELETE RESTRICT,
      CONSTRAINT fk_cand_int_staff FOREIGN KEY (interviewer_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT
    ) ENGINE=InnoDB
  `);

  await connection.query(`
    CREATE TABLE IF NOT EXISTS platform_employee_invitations (
      invitation_id BIGINT AUTO_INCREMENT PRIMARY KEY,
      candidate_id BIGINT NOT NULL,
      hiring_request_id BIGINT NOT NULL,
      department_id BIGINT NOT NULL,
      team_id BIGINT NULL,
      email VARCHAR(190) NOT NULL,
      token_hash CHAR(64) NOT NULL UNIQUE,
      delivery_channel ENUM('MANUAL_HANDOFF', 'EMAIL_PENDING', 'EMAIL_SENT') NOT NULL DEFAULT 'MANUAL_HANDOFF',
      status ENUM('PENDING', 'ACCEPTED', 'EXPIRED', 'REVOKED') NOT NULL DEFAULT 'PENDING',
      expires_at DATETIME NOT NULL,
      issued_by_staff_id BIGINT NOT NULL,
      accepted_staff_id BIGINT NULL,
      accepted_at DATETIME NULL,
      revoked_by_staff_id BIGINT NULL,
      revoked_at DATETIME NULL,
      revoke_reason VARCHAR(255) NULL,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      INDEX ix_invite_cand_status (candidate_id, status),
      INDEX ix_invite_expires (status, expires_at),
      CONSTRAINT fk_inv_cand FOREIGN KEY (candidate_id) REFERENCES platform_candidates(candidate_id) ON DELETE RESTRICT,
      CONSTRAINT fk_inv_req FOREIGN KEY (hiring_request_id) REFERENCES platform_hiring_requests(hiring_request_id) ON DELETE RESTRICT,
      CONSTRAINT fk_inv_dept FOREIGN KEY (department_id) REFERENCES platform_departments(department_id) ON DELETE RESTRICT,
      CONSTRAINT fk_inv_team FOREIGN KEY (team_id) REFERENCES platform_department_teams(team_id) ON DELETE SET NULL,
      CONSTRAINT fk_inv_issuer FOREIGN KEY (issued_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT,
      CONSTRAINT fk_inv_accepted_staff FOREIGN KEY (accepted_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT,
      CONSTRAINT fk_inv_revoker FOREIGN KEY (revoked_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT
    ) ENGINE=InnoDB
  `);

  await connection.query(`
    CREATE TABLE IF NOT EXISTS platform_staff_separation_requests (
      separation_request_id BIGINT AUTO_INCREMENT PRIMARY KEY,
      separation_code VARCHAR(32) NOT NULL UNIQUE,
      separation_type ENUM('RESIGNATION', 'TERMINATION_RECOMMENDATION') NOT NULL,
      staff_id BIGINT NOT NULL,
      department_id BIGINT NOT NULL,
      initiated_by_staff_id BIGINT NOT NULL,
      reason TEXT NOT NULL,
      evidence_summary TEXT NULL,
      notice_period_days INT UNSIGNED NULL,
      requested_last_working_date DATE NOT NULL,
      recommend_immediate_suspension TINYINT(1) NOT NULL DEFAULT 0,
      status ENUM(
        'SUBMITTED',
        'PENDING_OWNER_APPROVAL',
        'APPROVED',
        'REJECTED',
        'WITHDRAWN'
      ) NOT NULL DEFAULT 'PENDING_OWNER_APPROVAL',
      owner_decided_by_staff_id BIGINT NULL,
      owner_decision_note VARCHAR(500) NULL,
      owner_decided_at DATETIME NULL,
      approved_last_working_date DATE NULL,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      INDEX ix_sep_staff_status (staff_id, status),
      INDEX ix_sep_dept_status (department_id, status),
      CONSTRAINT fk_sep_staff FOREIGN KEY (staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT,
      CONSTRAINT fk_sep_dept FOREIGN KEY (department_id) REFERENCES platform_departments(department_id) ON DELETE RESTRICT,
      CONSTRAINT fk_sep_initiator FOREIGN KEY (initiated_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT,
      CONSTRAINT fk_sep_owner FOREIGN KEY (owner_decided_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT
    ) ENGINE=InnoDB
  `);

  await connection.query(`
    CREATE TABLE IF NOT EXISTS platform_staff_suspensions (
      suspension_id BIGINT AUTO_INCREMENT PRIMARY KEY,
      suspension_code VARCHAR(32) NOT NULL UNIQUE,
      staff_id BIGINT NOT NULL,
      department_id BIGINT NOT NULL,
      suspended_by_staff_id BIGINT NOT NULL,
      linked_separation_id BIGINT NULL,
      incident_category ENUM('SECURITY_INCIDENT', 'POLICY_BREACH', 'MISCONDUCT', 'COMPLIANCE_HOLD', 'TERMINATION_PENDING') NOT NULL,
      justification TEXT NOT NULL,
      status ENUM(
        'PENDING_OWNER_REVIEW',
        'CONFIRMED_BY_OWNER',
        'LIFTED_BY_OWNER',
        'ESCALATED_TO_TERMINATION'
      ) NOT NULL DEFAULT 'PENDING_OWNER_REVIEW',
      review_due_at DATETIME NOT NULL,
      owner_reviewed_by_staff_id BIGINT NULL,
      owner_review_note VARCHAR(500) NULL,
      owner_reviewed_at DATETIME NULL,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      INDEX ix_susp_status_due (status, review_due_at),
      INDEX ix_susp_staff (staff_id, status),
      CONSTRAINT fk_susp_staff FOREIGN KEY (staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT,
      CONSTRAINT fk_susp_dept FOREIGN KEY (department_id) REFERENCES platform_departments(department_id) ON DELETE RESTRICT,
      CONSTRAINT fk_susp_actor FOREIGN KEY (suspended_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT,
      CONSTRAINT fk_susp_sep FOREIGN KEY (linked_separation_id) REFERENCES platform_staff_separation_requests(separation_request_id) ON DELETE RESTRICT,
      CONSTRAINT fk_susp_owner FOREIGN KEY (owner_reviewed_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT
    ) ENGINE=InnoDB
  `);

  await connection.query(`
    CREATE TABLE IF NOT EXISTS platform_staff_exit_checklists (
      exit_id BIGINT AUTO_INCREMENT PRIMARY KEY,
      exit_code VARCHAR(32) NOT NULL UNIQUE,
      staff_id BIGINT NOT NULL,
      separation_request_id BIGINT NOT NULL,
      department_id BIGINT NOT NULL,
      status ENUM('OPEN', 'READY_FOR_CLOSURE', 'CLOSED') NOT NULL DEFAULT 'OPEN',
      closed_by_staff_id BIGINT NULL,
      closed_at DATETIME NULL,
      closure_note VARCHAR(500) NULL,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      UNIQUE KEY uq_exit_checklist_sep (separation_request_id),
      INDEX ix_exit_staff_status (staff_id, status),
      CONSTRAINT fk_exit_staff FOREIGN KEY (staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT,
      CONSTRAINT fk_exit_sep FOREIGN KEY (separation_request_id) REFERENCES platform_staff_separation_requests(separation_request_id) ON DELETE RESTRICT,
      CONSTRAINT fk_exit_dept FOREIGN KEY (department_id) REFERENCES platform_departments(department_id) ON DELETE RESTRICT,
      CONSTRAINT fk_exit_closer FOREIGN KEY (closed_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT
    ) ENGINE=InnoDB
  `);

  await connection.query(`
    CREATE TABLE IF NOT EXISTS platform_staff_exit_items (
      exit_item_id BIGINT AUTO_INCREMENT PRIMARY KEY,
      exit_id BIGINT NOT NULL,
      item_key ENUM(
        'TASK_HANDOVER',
        'DOCUMENTS_RETURN',
        'EQUIPMENT_RETURN',
        'ACCESS_REVOCATION',
        'COMPANY_PAYMENT_SETTLEMENT',
        'KNOWLEDGE_TRANSFER'
      ) NOT NULL,
      title VARCHAR(160) NOT NULL,
      status ENUM('PENDING', 'COMPLETED', 'WAIVED_BY_OWNER') NOT NULL DEFAULT 'PENDING',
      completed_by_staff_id BIGINT NULL,
      completion_note VARCHAR(500) NULL,
      completed_at DATETIME NULL,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      UNIQUE KEY uq_exit_item_key (exit_id, item_key),
      CONSTRAINT fk_exit_item_exit FOREIGN KEY (exit_id) REFERENCES platform_staff_exit_checklists(exit_id) ON DELETE RESTRICT,
      CONSTRAINT fk_exit_item_actor FOREIGN KEY (completed_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT
    ) ENGINE=InnoDB
  `);

  const triggers = [
    ['trg_platform_hiring_events_no_update', `CREATE TRIGGER trg_platform_hiring_events_no_update BEFORE UPDATE ON platform_hiring_request_events FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'platform_hiring_request_events is append-only: updates are forbidden'`],
    ['trg_platform_hiring_events_no_delete', `CREATE TRIGGER trg_platform_hiring_events_no_delete BEFORE DELETE ON platform_hiring_request_events FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'platform_hiring_request_events is append-only: deletes are forbidden'`],
    ['trg_platform_cand_events_no_update', `CREATE TRIGGER trg_platform_cand_events_no_update BEFORE UPDATE ON platform_candidate_events FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'platform_candidate_events is append-only: updates are forbidden'`],
    ['trg_platform_cand_events_no_delete', `CREATE TRIGGER trg_platform_cand_events_no_delete BEFORE DELETE ON platform_candidate_events FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'platform_candidate_events is append-only: deletes are forbidden'`],
  ];
  for (const [name, ddl] of triggers) {
    await connection.query(`DROP TRIGGER IF EXISTS ${name}`);
    await connection.query(ddl);
  }

  await connection.query(`
    INSERT IGNORE INTO platform_permissions (permission_key, category, description) VALUES
      ('platform.recruitment.hiring.read', 'Recruitment', 'View hiring requests, candidate pipelines, and interviews'),
      ('platform.recruitment.hiring.manage', 'Recruitment', 'Create/revise hiring requests, screen/interview/shortlist candidates within department'),
      ('platform.recruitment.hiring.approve', 'Recruitment', 'Approve/modify/reject hiring requests and final candidate compensation'),
      ('platform.recruitment.invitations.manage', 'Recruitment', 'Issue and revoke single-use employee invitations for Owner-approved candidates'),
      ('platform.staff.lifecycle.read', 'Staff Lifecycle', 'View staff suspensions, resignations, terminations, and exit checklists'),
      ('platform.staff.suspend.temporary', 'Staff Lifecycle', 'Execute emergency temporary access suspension for department subordinates'),
      ('platform.staff.terminate.recommend', 'Staff Lifecycle', 'Submit manager-recommended termination requests for department subordinates'),
      ('platform.staff.lifecycle.approve', 'Staff Lifecycle', 'Review emergency suspensions, decide resignations/terminations, and close exits')
  `);

  await connection.query(`
    INSERT IGNORE INTO platform_role_permissions (role_id, permission_id)
    SELECT r.role_id, p.permission_id
    FROM platform_roles r
    JOIN platform_permissions p ON (
      r.role_key = 'PLATFORM_OWNER'
      AND (p.permission_key LIKE 'platform.recruitment.%' OR p.permission_key LIKE 'platform.staff.lifecycle.%' OR p.permission_key IN ('platform.staff.suspend.temporary', 'platform.staff.terminate.recommend'))
    ) OR (
      r.role_key IN ('SUPPORT_LEAD', 'SUPPORT_AGENT', 'OPS_ANALYST', 'COMMS_MANAGER', 'SECURITY_AUDITOR')
      AND p.permission_key = 'platform.staff.lifecycle.read'
    )
  `);

  await connection.query(
    `INSERT INTO schema_migrations (version, name, checksum)
     VALUES ('044', '044_platform_staff_recruitment_and_lifecycle', ?)
     ON DUPLICATE KEY UPDATE checksum = VALUES(checksum)`,
    [checksum]
  );
}

async function rollback(connection) {
  for (const name of [
    'trg_platform_cand_events_no_delete',
    'trg_platform_cand_events_no_update',
    'trg_platform_hiring_events_no_delete',
    'trg_platform_hiring_events_no_update',
  ]) {
    await connection.query(`DROP TRIGGER IF EXISTS ${name}`);
  }

  if (await hasTable(connection, 'platform_staff')) {
    if (await hasConstraint(connection, 'platform_staff', 'fk_platform_staff_hired_candidate')) {
      await connection.query(`ALTER TABLE platform_staff DROP FOREIGN KEY fk_platform_staff_hired_candidate`);
    }
    for (const idx of ['ix_platform_staff_hired_candidate', 'ix_platform_staff_exit_status']) {
      if (await hasIndex(connection, 'platform_staff', idx)) {
        await connection.query(`ALTER TABLE platform_staff DROP INDEX ${idx}`);
      }
    }
    for (const col of [
      'hired_from_candidate_id',
      'must_change_password',
      'exit_status',
      'joining_date',
      'agreed_compensation_inr',
      'compensation_basis',
      'employment_type',
    ]) {
      if (await hasColumn(connection, 'platform_staff', col)) {
        await connection.query(`ALTER TABLE platform_staff DROP COLUMN ${col}`);
      }
    }
    await connection.query(
      `UPDATE platform_staff SET status = 'SUSPENDED' WHERE status = 'PENDING_MFA'`
    );
    await connection.query(
      `ALTER TABLE platform_staff MODIFY COLUMN status ENUM('ACTIVE', 'SUSPENDED', 'DEACTIVATED') NOT NULL DEFAULT 'ACTIVE'`
    );
  }

  for (const table of [
    'platform_staff_exit_items',
    'platform_staff_exit_checklists',
    'platform_staff_suspensions',
    'platform_staff_separation_requests',
    'platform_employee_invitations',
    'platform_candidate_interviews',
    'platform_candidate_events',
    'platform_candidates',
    'platform_hiring_request_events',
    'platform_hiring_requests',
  ]) {
    await connection.query(`DROP TABLE IF EXISTS ${table}`);
  }

  if (await hasTable(connection, 'platform_permissions')) {
    await connection.query(
      `DELETE prp FROM platform_role_permissions prp
       JOIN platform_permissions p ON p.permission_id = prp.permission_id
       WHERE p.permission_key LIKE 'platform.recruitment.%'
          OR p.permission_key IN ('platform.staff.lifecycle.read', 'platform.staff.suspend.temporary', 'platform.staff.terminate.recommend', 'platform.staff.lifecycle.approve')`
    );
    await connection.query(
      `DELETE psp FROM platform_staff_permissions psp
       JOIN platform_permissions p ON p.permission_id = psp.permission_id
       WHERE p.permission_key LIKE 'platform.recruitment.%'
          OR p.permission_key IN ('platform.staff.lifecycle.read', 'platform.staff.suspend.temporary', 'platform.staff.terminate.recommend', 'platform.staff.lifecycle.approve')`
    );
    await connection.query(
      `DELETE FROM platform_permissions
       WHERE permission_key LIKE 'platform.recruitment.%'
          OR permission_key IN ('platform.staff.lifecycle.read', 'platform.staff.suspend.temporary', 'platform.staff.terminate.recommend', 'platform.staff.lifecycle.approve')`
    );
  }

  await connection.query(
    `DELETE FROM schema_migrations WHERE version = '044' AND name = '044_platform_staff_recruitment_and_lifecycle'`
  );
}

if (require.main === module) {
  require('dotenv').config({ path: path.join(__dirname, '../.env'), quiet: true });
  const db = require('../db');
  const isRollback = process.argv.includes('--rollback');
  (isRollback ? rollback(db.promise()) : migrate(db.promise()))
    .then(() => console.log(`Platform recruitment & lifecycle migration 044 ${isRollback ? 'rolled back' : 'complete'}.`))
    .catch((error) => {
      console.error('Migration 044 failed:', error.code || error.message);
      process.exitCode = 1;
    })
    .finally(() => db.end());
}

module.exports = { migrate, rollback };
