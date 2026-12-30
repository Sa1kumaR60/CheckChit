const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');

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

async function migrate(connection) {
  const sqlPath = path.join(__dirname, '../migrations/032_platform_command_center_ops.sql');
  const rawSql = await fs.readFile(sqlPath, 'utf8');
  const checksum = crypto.createHash('sha256').update(rawSql).digest('hex');

  await connection.query(`ALTER TABLE support_ticket_messages MODIFY COLUMN sender_id INT NULL`);
  if (!(await hasColumn(connection, 'support_ticket_messages', 'sender_staff_id'))) {
    await connection.query(`ALTER TABLE support_ticket_messages ADD COLUMN sender_staff_id BIGINT NULL AFTER sender_id`);
  }
  if (!(await hasConstraint(connection, 'support_ticket_messages', 'fk_ticket_msg_staff'))) {
    await connection.query(
      `ALTER TABLE support_ticket_messages ADD CONSTRAINT fk_ticket_msg_staff FOREIGN KEY (sender_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT`
    );
  }

  await connection.query(`ALTER TABLE support_ticket_audit_logs MODIFY COLUMN actor_id INT NULL`);
  if (!(await hasColumn(connection, 'support_ticket_audit_logs', 'actor_staff_id'))) {
    await connection.query(`ALTER TABLE support_ticket_audit_logs ADD COLUMN actor_staff_id BIGINT NULL AFTER actor_id`);
  }
  if (!(await hasConstraint(connection, 'support_ticket_audit_logs', 'fk_ticket_audit_staff'))) {
    await connection.query(
      `ALTER TABLE support_ticket_audit_logs ADD CONSTRAINT fk_ticket_audit_staff FOREIGN KEY (actor_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT`
    );
  }

  await connection.query(`
    CREATE TABLE IF NOT EXISTS platform_feedback (
      feedback_id BIGINT AUTO_INCREMENT PRIMARY KEY,
      user_id INT NULL,
      category VARCHAR(64) NOT NULL DEFAULT 'GENERAL',
      rating TINYINT NULL,
      sentiment ENUM('POSITIVE', 'NEUTRAL', 'NEGATIVE') NOT NULL DEFAULT 'NEUTRAL',
      summary VARCHAR(200) NOT NULL,
      details TEXT NOT NULL,
      source_channel ENUM('IN_APP', 'SUPPORT', 'PHONE', 'EMAIL', 'WHATSAPP') NOT NULL DEFAULT 'IN_APP',
      status ENUM('NEW', 'REVIEWED', 'ACTIONED', 'CLOSED') NOT NULL DEFAULT 'NEW',
      assigned_staff_id BIGINT NULL,
      created_by_staff_id BIGINT NULL,
      resolution_note VARCHAR(500) NULL,
      resolved_at DATETIME NULL,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      INDEX ix_platform_feedback_status (status, created_at DESC),
      INDEX ix_platform_feedback_user (user_id, created_at DESC),
      CONSTRAINT fk_feedback_user FOREIGN KEY (user_id) REFERENCES users(user_id) ON DELETE SET NULL,
      CONSTRAINT fk_feedback_assignee FOREIGN KEY (assigned_staff_id) REFERENCES platform_staff(staff_id) ON DELETE SET NULL,
      CONSTRAINT fk_feedback_creator_staff FOREIGN KEY (created_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE SET NULL
    ) ENGINE=InnoDB
  `);

  await connection.query(`
    CREATE TABLE IF NOT EXISTS platform_communication_templates (
      template_id BIGINT AUTO_INCREMENT PRIMARY KEY,
      template_key VARCHAR(80) NOT NULL UNIQUE,
      channel ENUM('IN_APP', 'EMAIL', 'SMS', 'WHATSAPP') NOT NULL,
      name VARCHAR(120) NOT NULL,
      subject VARCHAR(180) NULL,
      body_template TEXT NOT NULL,
      allowed_variables_json JSON NOT NULL,
      is_active TINYINT(1) NOT NULL DEFAULT 1,
      created_by_staff_id BIGINT NOT NULL,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      INDEX ix_comms_tpl_channel (channel, is_active),
      CONSTRAINT fk_comms_tpl_creator FOREIGN KEY (created_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT
    ) ENGINE=InnoDB
  `);

  await connection.query(`
    CREATE TABLE IF NOT EXISTS platform_outreach_logs (
      outreach_id BIGINT AUTO_INCREMENT PRIMARY KEY,
      user_id INT NOT NULL,
      staff_id BIGINT NOT NULL,
      channel ENUM('IN_APP', 'EMAIL', 'SMS', 'WHATSAPP') NOT NULL,
      template_id BIGINT NULL,
      subject VARCHAR(180) NULL,
      message_preview VARCHAR(300) NOT NULL,
      status ENUM('SENT', 'QUEUED', 'DELIVERED', 'UNAVAILABLE', 'SKIPPED', 'FAILED') NOT NULL,
      failure_code VARCHAR(80) NULL,
      provider_reference VARCHAR(190) NULL,
      notification_id INT NULL,
      reason VARCHAR(255) NOT NULL,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      INDEX ix_outreach_user (user_id, created_at DESC),
      INDEX ix_outreach_channel_status (channel, status, created_at DESC),
      CONSTRAINT fk_outreach_user FOREIGN KEY (user_id) REFERENCES users(user_id) ON DELETE CASCADE,
      CONSTRAINT fk_outreach_staff FOREIGN KEY (staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT,
      CONSTRAINT fk_outreach_tpl FOREIGN KEY (template_id) REFERENCES platform_communication_templates(template_id) ON DELETE SET NULL,
      CONSTRAINT fk_outreach_notif FOREIGN KEY (notification_id) REFERENCES notifications(notification_id) ON DELETE SET NULL
    ) ENGINE=InnoDB
  `);

  await connection.query(`
    CREATE TABLE IF NOT EXISTS platform_call_logs (
      call_id BIGINT AUTO_INCREMENT PRIMARY KEY,
      user_id INT NOT NULL,
      staff_id BIGINT NOT NULL,
      direction ENUM('OUTBOUND', 'INBOUND') NOT NULL DEFAULT 'OUTBOUND',
      outcome ENUM('CONNECTED', 'NO_ANSWER', 'BUSY', 'CALLBACK_REQUESTED', 'VOICEMAIL') NOT NULL,
      duration_seconds INT NOT NULL DEFAULT 0,
      reason VARCHAR(255) NOT NULL,
      notes VARCHAR(500) NULL,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      INDEX ix_call_logs_user (user_id, created_at DESC),
      INDEX ix_call_logs_staff (staff_id, created_at DESC),
      CONSTRAINT fk_call_log_user FOREIGN KEY (user_id) REFERENCES users(user_id) ON DELETE CASCADE,
      CONSTRAINT fk_call_log_staff FOREIGN KEY (staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT
    ) ENGINE=InnoDB
  `);

  await connection.query(`
    CREATE TABLE IF NOT EXISTS platform_campaigns (
      campaign_id BIGINT AUTO_INCREMENT PRIMARY KEY,
      title VARCHAR(160) NOT NULL,
      channel ENUM('IN_APP', 'EMAIL', 'SMS', 'WHATSAPP') NOT NULL,
      template_id BIGINT NULL,
      subject VARCHAR(180) NULL,
      body_text TEXT NOT NULL,
      audience_filter_json JSON NOT NULL,
      estimated_recipient_count INT NOT NULL DEFAULT 0,
      status ENUM('DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'REJECTED', 'SCHEDULED', 'SENDING', 'COMPLETED', 'CANCELLED') NOT NULL DEFAULT 'DRAFT',
      requires_approval TINYINT(1) NOT NULL DEFAULT 1,
      created_by_staff_id BIGINT NOT NULL,
      submitted_at DATETIME NULL,
      approved_by_staff_id BIGINT NULL,
      approved_at DATETIME NULL,
      rejection_reason VARCHAR(255) NULL,
      scheduled_at DATETIME NULL,
      dispatched_at DATETIME NULL,
      completed_at DATETIME NULL,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      INDEX ix_campaign_status (status, scheduled_at, created_at DESC),
      CONSTRAINT fk_campaign_tpl FOREIGN KEY (template_id) REFERENCES platform_communication_templates(template_id) ON DELETE SET NULL,
      CONSTRAINT fk_campaign_creator FOREIGN KEY (created_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT,
      CONSTRAINT fk_campaign_approver FOREIGN KEY (approved_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT
    ) ENGINE=InnoDB
  `);

  await connection.query(`
    CREATE TABLE IF NOT EXISTS platform_campaign_recipients (
      recipient_id BIGINT AUTO_INCREMENT PRIMARY KEY,
      campaign_id BIGINT NOT NULL,
      user_id INT NOT NULL,
      channel ENUM('IN_APP', 'EMAIL', 'SMS', 'WHATSAPP') NOT NULL,
      status ENUM('QUEUED', 'SENT', 'DELIVERED', 'UNAVAILABLE', 'SKIPPED', 'FAILED') NOT NULL DEFAULT 'QUEUED',
      provider_reference VARCHAR(190) NULL,
      failure_code VARCHAR(80) NULL,
      notification_id INT NULL,
      updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      UNIQUE KEY uq_campaign_recipient (campaign_id, user_id),
      INDEX ix_campaign_recip_status (campaign_id, status),
      CONSTRAINT fk_camp_recip_camp FOREIGN KEY (campaign_id) REFERENCES platform_campaigns(campaign_id) ON DELETE CASCADE,
      CONSTRAINT fk_camp_recip_user FOREIGN KEY (user_id) REFERENCES users(user_id) ON DELETE CASCADE,
      CONSTRAINT fk_camp_recip_notif FOREIGN KEY (notification_id) REFERENCES notifications(notification_id) ON DELETE SET NULL
    ) ENGINE=InnoDB
  `);

  await connection.query(`
    CREATE TABLE IF NOT EXISTS platform_automation_rules (
      rule_id BIGINT AUTO_INCREMENT PRIMARY KEY,
      name VARCHAR(120) NOT NULL,
      event_key ENUM('USER_REGISTERED', 'KYC_VERIFIED', 'KYC_STALLED', 'CHIT_INVITATION_PENDING', 'SUPPORT_TICKET_OPENED') NOT NULL,
      channel ENUM('IN_APP', 'EMAIL', 'SMS', 'WHATSAPP') NOT NULL,
      template_id BIGINT NOT NULL,
      delay_minutes INT NOT NULL DEFAULT 0,
      is_enabled TINYINT(1) NOT NULL DEFAULT 0,
      requires_approval TINYINT(1) NOT NULL DEFAULT 1,
      created_by_staff_id BIGINT NOT NULL,
      approved_by_staff_id BIGINT NULL,
      approved_at DATETIME NULL,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      INDEX ix_auto_rule_event (event_key, is_enabled),
      CONSTRAINT fk_auto_rule_tpl FOREIGN KEY (template_id) REFERENCES platform_communication_templates(template_id) ON DELETE RESTRICT,
      CONSTRAINT fk_auto_rule_creator FOREIGN KEY (created_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT,
      CONSTRAINT fk_auto_rule_approver FOREIGN KEY (approved_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT
    ) ENGINE=InnoDB
  `);

  await connection.query(`
    INSERT IGNORE INTO platform_permissions (permission_key, category, description) VALUES
      ('platform.feedback.read', 'Support', 'Read non-financial user feedback and complaint records'),
      ('platform.feedback.manage', 'Support', 'Categorize, assign, resolve, and record user feedback'),
      ('platform.comms.send_individual', 'Communications', 'Send individual non-financial outreach notifications and messages'),
      ('platform.comms.call_log', 'Communications', 'Log and view non-financial staff phone outreach calls'),
      ('platform.campaigns.approve', 'Communications', 'Approve, reject, or schedule multi-user communication campaigns'),
      ('platform.workflows.manage', 'Communications', 'Create, enable, and manage automated non-financial outreach rules')
  `);

  await connection.query(`
    INSERT IGNORE INTO platform_role_permissions (role_id, permission_id)
    SELECT r.role_id, p.permission_id
    FROM platform_roles r
    JOIN platform_permissions p ON r.role_key = 'PLATFORM_OWNER'
    WHERE p.permission_key IN (
      'platform.feedback.read',
      'platform.feedback.manage',
      'platform.comms.send_individual',
      'platform.comms.call_log',
      'platform.campaigns.approve',
      'platform.workflows.manage'
    )
  `);

  await connection.query(`
    INSERT IGNORE INTO platform_role_permissions (role_id, permission_id)
    SELECT r.role_id, p.permission_id
    FROM platform_roles r
    JOIN platform_permissions p ON r.role_key = 'SUPPORT_LEAD'
    WHERE p.permission_key IN (
      'platform.feedback.read',
      'platform.feedback.manage',
      'platform.comms.send_individual',
      'platform.comms.call_log'
    )
  `);

  await connection.query(`
    INSERT IGNORE INTO platform_role_permissions (role_id, permission_id)
    SELECT r.role_id, p.permission_id
    FROM platform_roles r
    JOIN platform_permissions p ON r.role_key = 'SUPPORT_AGENT'
    WHERE p.permission_key IN ('platform.feedback.read', 'platform.comms.call_log')
  `);

  await connection.query(`
    INSERT IGNORE INTO platform_role_permissions (role_id, permission_id)
    SELECT r.role_id, p.permission_id
    FROM platform_roles r
    JOIN platform_permissions p ON r.role_key = 'OPS_ANALYST'
    WHERE p.permission_key IN ('platform.feedback.read')
  `);

  await connection.query(`
    INSERT IGNORE INTO platform_role_permissions (role_id, permission_id)
    SELECT r.role_id, p.permission_id
    FROM platform_roles r
    JOIN platform_permissions p ON r.role_key = 'COMMS_MANAGER'
    WHERE p.permission_key IN (
      'platform.comms.send_individual',
      'platform.comms.call_log',
      'platform.workflows.manage'
    )
  `);

  await connection.query(
    `INSERT INTO schema_migrations (version, name, checksum)
     VALUES ('032', '032_platform_command_center_ops', ?)
     ON DUPLICATE KEY UPDATE checksum = VALUES(checksum)`,
    [checksum]
  );
}

async function rollback(connection) {
  await connection.query(`DROP TABLE IF EXISTS platform_automation_rules`);
  await connection.query(`DROP TABLE IF EXISTS platform_campaign_recipients`);
  await connection.query(`DROP TABLE IF EXISTS platform_campaigns`);
  await connection.query(`DROP TABLE IF EXISTS platform_call_logs`);
  await connection.query(`DROP TABLE IF EXISTS platform_outreach_logs`);
  await connection.query(`DROP TABLE IF EXISTS platform_communication_templates`);
  await connection.query(`DROP TABLE IF EXISTS platform_feedback`);

  await connection.query(`
    DELETE FROM platform_permissions
    WHERE permission_key IN (
      'platform.feedback.read',
      'platform.feedback.manage',
      'platform.comms.send_individual',
      'platform.comms.call_log',
      'platform.campaigns.approve',
      'platform.workflows.manage'
    )
  `);

  if (await hasConstraint(connection, 'support_ticket_audit_logs', 'fk_ticket_audit_staff')) {
    await connection.query(`ALTER TABLE support_ticket_audit_logs DROP FOREIGN KEY fk_ticket_audit_staff`);
  }
  if (await hasColumn(connection, 'support_ticket_audit_logs', 'actor_staff_id')) {
    await connection.query(`DELETE FROM support_ticket_audit_logs WHERE actor_id IS NULL AND actor_staff_id IS NOT NULL`);
    await connection.query(`ALTER TABLE support_ticket_audit_logs DROP COLUMN actor_staff_id`);
  }
  await connection.query(`ALTER TABLE support_ticket_audit_logs MODIFY COLUMN actor_id INT NOT NULL`);

  if (await hasConstraint(connection, 'support_ticket_messages', 'fk_ticket_msg_staff')) {
    await connection.query(`ALTER TABLE support_ticket_messages DROP FOREIGN KEY fk_ticket_msg_staff`);
  }
  if (await hasColumn(connection, 'support_ticket_messages', 'sender_staff_id')) {
    await connection.query(`DELETE FROM support_ticket_messages WHERE sender_id IS NULL AND sender_staff_id IS NOT NULL`);
    await connection.query(`ALTER TABLE support_ticket_messages DROP COLUMN sender_staff_id`);
  }
  await connection.query(`ALTER TABLE support_ticket_messages MODIFY COLUMN sender_id INT NOT NULL`);

  await connection.query(`DELETE FROM schema_migrations WHERE version = '032'`);
}

if (require.main === module) {
  require('dotenv').config({ path: path.join(__dirname, '../.env'), quiet: true });
  const db = require('../db');
  migrate(db.promise())
    .then(() => console.log('Platform Command Center ops migration 032 complete.'))
    .catch((error) => {
      console.error('Migration 032 failed:', error.code || error.message);
      process.exitCode = 1;
    })
    .finally(() => db.end());
}

module.exports = { migrate, rollback };
