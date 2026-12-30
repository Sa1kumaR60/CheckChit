// Read-only schema verification tool: checks schema.sql covers all active migrations (001-042)
// and optionally checks configured MySQL DB against schema.sql without making mutations.
const fs = require('node:fs');
const path = require('node:path');

const REQUIRED_SCHEMA_TABLES = [
  // Core schema
  'users',
  'chits',
  'chit_monthly_rules',
  'chit_member_slots',
  'chit_invitations',
  'chit_members',
  'payments',
  'penalties',
  'monthly_pools',
  'auctions',
  'bids',
  'notifications',
  'audit_logs',
  'monthly_reports',
  'member_reliability_history',
  'password_reset_tokens',
  'user_sessions',
  'user_kyc',
  'user_kyc_history',
  'kyc_verification_sessions',
  'kyc_identity_claims',
  'fixed_chit_payouts',
  'admin_settlement_accounts',
  // 016 Communications & 018-021 Auctions/Settlements
  'user_notification_preferences',
  'notification_deliveries',
  'chat_rooms',
  'chat_messages',
  'chat_message_revisions',
  'chat_member_state',
  'chat_acknowledgements',
  'communication_limits',
  'login_devices',
  'payment_provider_events',
  'phone_verifications',
  'admin_test_dates',
  'installment_fine_policies',
  'auction_settings',
  'auction_sessions',
  'auction_offers',
  'auction_exits',
  'payout_deductions',
  'payout_funding',
  'fixed_payout_deductions',
  'fixed_payout_funding',
  'fixed_payout_receipts',
  // 022 Subscriptions
  'group_subscriptions',
  'subscription_changes',
  'subscription_test_orders',
  // 023 Push notifications
  'push_devices',
  'push_deliveries',
  // 024 AI Assistant
  'ai_conversations',
  'ai_messages',
  'ai_usage_logs',
  // 025 Support Tickets
  'support_tickets',
  'support_ticket_messages',
  'support_ticket_audit_logs',
  // 026 Platform Identity, RBAC & Audit
  'schema_migrations',
  'platform_roles',
  'platform_permissions',
  'platform_role_permissions',
  'platform_staff',
  'platform_staff_permissions',
  'platform_sessions',
  'platform_audit_logs',
  'platform_mfa_recovery_codes',
  'platform_mfa_enrollment_tokens',
  // 027 Support Internal Notes
  'support_ticket_internal_notes',
  // 032 Command Center Ops
  'platform_feedback',
  'platform_communication_templates',
  'platform_outreach_logs',
  'platform_call_logs',
  'platform_campaigns',
  'platform_campaign_recipients',
  'platform_automation_rules',
  // 036 Direct Installments
  'installment_payment_transactions',
  // 037 Auction Dividends & Shared Payouts
  'installment_dividend_credits',
  'installment_dividend_allocations',
  'dividend_residual_payouts',
  'payout_method_change_requests',
  'payout_disbursement_transactions',
  'payout_recovery_inflows',
  'payment_reference_registry',
  // 038 Batch 3 Prize, Commission, Advances, Ledger, Transfers & Reconciliation
  'organizer_commission_obligations',
  'organizer_advances',
  'organizer_advance_allocations',
  'inter_group_transfers',
  'group_ledger_entries',
  'group_reconciliations',
  // 039 Batch 4 Internal Treasury Conversions
  'group_treasury_conversions',
  // 040 Batch 5 Member Position Interchange
  'position_interchange_requests',
  // 047 Complete wallet & historical archive removal (tables retired)
  // 043 Phase 1 Department Management & Organisational Hierarchy
  'platform_departments',
  'platform_department_teams',
  'platform_department_transfer_requests',
  'platform_department_assignment_history',
  'platform_department_tasks',
  'platform_department_task_events',
  // 044 Phase 2 Staff Management & Recruitment
  'platform_hiring_requests',
  'platform_hiring_request_events',
  'platform_candidates',
  'platform_candidate_events',
  'platform_candidate_interviews',
  'platform_employee_invitations',
  'platform_staff_separation_requests',
  'platform_staff_suspensions',
  'platform_staff_exit_checklists',
  'platform_staff_exit_items',
  // 045 Phase 3 Attendance, Leave & Work-Time Management
  'platform_work_policy_config',
  'platform_department_work_schedules',
  'platform_staff_work_schedules',
  'platform_attendance_records',
  'platform_attendance_breaks',
  'platform_attendance_events',
  'platform_company_holidays',
  'platform_leave_types',
  'platform_leave_balances',
  'platform_leave_requests',
  'platform_approved_work_apps',
  'platform_work_sessions',
  'platform_work_activity_events',
  'platform_work_activity_daily_aggregates',
  'platform_work_session_disputes',
  'platform_companion_devices',
  // 046 Phase 4 Company Finance, Budgets & Financial Approvals
  'platform_department_budgets',
  'platform_budget_requests',
  'platform_budget_events',
  'platform_staff_compensation_history',
  'platform_vendors',
  'platform_recurring_expense_templates',
  'platform_recurring_amount_changes',
  'platform_company_expenses',
  'platform_expense_events',
  'platform_finance_authorizations',
  'platform_finance_authorization_events',
  'platform_expense_payments',
  'platform_expense_evidence',
  'platform_payment_corrections',
  'platform_expense_reversals',
  'platform_vendor_credits',
  'platform_vendor_credit_utilizations',
  'platform_company_income',
  'platform_company_income_events',
  'platform_company_income_adjustments',
  'platform_finance_reconciliation_runs',
  'platform_finance_discrepancies',
  'platform_finance_export_logs',
  'platform_finance_alert_rules',
  'platform_finance_risk_alerts',
];

const REQUIRED_SCHEMA_SNIPPETS = [
  "ENUM('ADMIN', 'MEMBER', 'SUPPORT_ADMIN')",
  'assigned_staff_id BIGINT NULL',
  'reviewed_by_staff_id BIGINT NULL',
  'sender_staff_id BIGINT NULL',
  'actor_staff_id BIGINT NULL',
  'trg_platform_audit_no_update',
  'trg_platform_audit_no_delete',
  'platform.users.contact.email.read',
  'platform.users.contact.phone.read',
  'platform.users.contact.full.read',
  'platform.users.contact.reveal',
  'platform.staff.mfa.reset',
  'platform.staff.mfa.enroll.authorize',
  'platform.feedback.read',
  'platform.campaigns.approve',
  'platform.campaigns.reconcile',
  'platform.workflows.manage',
  'mfa_pending_secret_encrypted',
  'mfa_last_totp_step',
  'sending_lease_until DATETIME NULL',
  'sending_lease_token VARCHAR(64) NULL',
  'idempotency_key VARCHAR(120) NULL',
  'COMPLETED_WITH_ISSUES',
  'reconciled_by_staff_id BIGINT NULL',
  'pending_payment_expiry_hours INT NULL',
  'confirmed_principal DECIMAL(12, 2) NOT NULL DEFAULT 0.00',
  'uq_ipt_active_utr',
  'chk_pdt_recovered_cap',
  'chk_pmcr_consumed_cap',
  'uq_prr_active_ref',
  'trg_pdt_integrity_bu',
  'trg_pri_recovery_au',
  'chk_oa_bounds',
  'chk_oa_single_target',
  'chk_oco_bounds',
  'trg_oa_integrity_bu',
  'trg_oaa_consume_ai',
  'trg_pdt_advance_repay_au',
  'trg_gle_no_update',
  'trg_gle_no_delete',
  'TREASURY_BANK_TO_CASH',
  'TREASURY_CASH_TO_BANK',
  'trg_gtc_integrity_bu',
  'trg_gtc_no_delete',
  'position_interchange_requests',
  'uq_pir_active_initiator',
  'uq_pir_active_target',
  'chk_pir_completion_requires_consents',
  'trg_pir_one_active_per_member_bi',
  'trg_pir_immutable_terminal',
  'trg_pir_no_delete',
  'trg_gtc_ref_ai',
  // 043 Department Management
  'trg_platform_dept_inactive_no_mgr_bi',
  'trg_platform_team_inactive_no_lead_bu',
  'trg_platform_staff_no_stale_leadership',
  'trg_platform_dept_history_no_update',
  'trg_platform_dept_task_events_no_delete',
  'review_assigned_to_staff_id',
  'platform.departments.manage',
  'platform.departments.transfers.approve',
  // 044 Staff Management & Recruitment
  'trg_platform_hiring_events_no_update',
  'trg_platform_cand_events_no_delete',
  'fk_platform_staff_hired_candidate',
  'platform.recruitment.hiring.approve',
  'platform.staff.lifecycle.approve',
  // 045 Attendance, Leave & Work-Time Management
  'trg_platform_attendance_events_no_update',
  'trg_platform_work_activity_no_delete',
  'sp_purge_expired_work_activity',
  'uq_attendance_staff_work_date',
  'platform.attendance.correct',
  'platform.leave.review',
  'platform.worktime.apps.manage',
  // 046 Company Finance, Budgets & Financial Approvals
  'uq_pdb_scope_dept_period',
  'uq_pbr_active_initial',
  'uq_pce_salary_period',
  'uq_pce_recurring_gen',
  'trg_pfae_no_update',
  'trg_pep_immutable_bu',
  'trg_pfel_no_delete',
  'platform.finance.manage',
  'platform.finance.payment.process',
];

function extractCreateTables(sql) {
  const names = new Set();
  const regex = /CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?`?([a-zA-Z0-9_]+)`?/gi;
  let match;
  while ((match = regex.exec(sql)) !== null) {
    names.add(match[1]);
  }
  return names;
}

function checkSchemaFile() {
  const schemaPath = path.join(__dirname, '../schema.sql');
  const schemaSql = fs.readFileSync(schemaPath, 'utf8');
  const foundTables = extractCreateTables(schemaSql);

  const missingTables = REQUIRED_SCHEMA_TABLES.filter((t) => !foundTables.has(t));
  const missingSnippets = REQUIRED_SCHEMA_SNIPPETS.filter((snippet) => !schemaSql.includes(snippet));

  const sqlMigrations = [
    path.join(__dirname, '../migrations/024_ai_conversations.sql'),
    path.join(__dirname, '../migrations/025_support_tickets.sql'),
    path.join(__dirname, '../migrations/026_platform_identity_rbac_audit.sql'),
    path.join(__dirname, '../migrations/027_support_internal_notes_and_bridge.sql'),
    path.join(__dirname, '../migrations/029_platform_contact_permissions.sql'),
    path.join(__dirname, '../migrations/030_platform_mfa_and_recovery.sql'),
    path.join(__dirname, '../migrations/031_platform_mfa_enrollment_tokens.sql'),
    path.join(__dirname, '../migrations/032_platform_command_center_ops.sql'),
    path.join(__dirname, '../migrations/033_platform_campaign_recovery_and_idempotency.sql'),
    path.join(__dirname, '../migrations/034_platform_campaign_reconciliation.sql'),
    path.join(__dirname, '../migrations/035_platform_campaigns_reconcile.sql'),
    path.join(__dirname, '../migrations/036_direct_installments.sql'),
    path.join(__dirname, '../migrations/037_auction_dividends_and_shared_payouts.sql'),
    path.join(__dirname, '../migrations/038_prize_commission_advances_ledger_and_reconciliation.sql'),
    path.join(__dirname, '../migrations/039_treasury_conversions.sql'),
    path.join(__dirname, '../migrations/040_position_interchange.sql'),
    path.join(__dirname, '../migrations/043_platform_departments_and_hierarchy.sql'),
  ];
  const unrecordedMigrationTables = [];
  for (const migPath of sqlMigrations) {
    const migTables = extractCreateTables(fs.readFileSync(migPath, 'utf8'));
    for (const table of migTables) {
      if (!foundTables.has(table)) {
        unrecordedMigrationTables.push(`${path.basename(migPath)}:${table}`);
      }
    }
  }

  return {
    schemaTableCount: foundTables.size,
    missingTables,
    missingSnippets,
    unrecordedMigrationTables,
    inSync: missingTables.length === 0 && missingSnippets.length === 0 && unrecordedMigrationTables.length === 0,
  };
}

const OPTIONAL_RETIREMENT_TABLES = new Set([
  'historical_wallet_transfer_archive',
  'historical_wallet_funding_archive',
]);

const APPROVED_LEGACY_EXTRA_TABLES = new Set([
  'wallets',
  'wallet_transfers',
  'wallet_transfer_quotes',
  'wallet_funding_orders',
  'transactions',
  'admin_advances',
  'auction_bid_events',
  'auction_runtime',
  'auction_withdrawals',
  'daily_finance_notices',
  'group_rules',
  'payout_offsets',
  'support_requests',
  'kyc_schema_migrations',
]);

const REQUIRED_MIGRATION_TABLE_MAP = [
  { version: '026', file: '026_platform_identity_rbac_audit.sql', tables: ['platform_roles', 'platform_permissions', 'platform_staff', 'platform_audit_logs'] },
  { version: '027', file: '027_support_internal_notes_and_bridge.sql', tables: ['support_ticket_internal_notes'] },
  { version: '030', file: '030_platform_mfa_and_recovery.sql', tables: ['platform_mfa_recovery_codes'] },
  { version: '031', file: '031_platform_mfa_enrollment_tokens.sql', tables: ['platform_mfa_enrollment_tokens'] },
  { version: '032', file: '032_platform_command_center_ops.sql', tables: ['platform_feedback', 'platform_campaigns', 'platform_automation_rules'] },
  {
    version: '043',
    file: '043_platform_departments_and_hierarchy.sql',
    tables: [
      'platform_departments',
      'platform_department_teams',
      'platform_department_transfer_requests',
      'platform_department_assignment_history',
      'platform_department_tasks',
      'platform_department_task_events',
    ],
  },
  {
    version: '044',
    file: '044_platform_staff_recruitment_and_lifecycle.sql',
    tables: [
      'platform_hiring_requests',
      'platform_hiring_request_events',
      'platform_candidates',
      'platform_candidate_events',
      'platform_candidate_interviews',
      'platform_employee_invitations',
      'platform_staff_separation_requests',
      'platform_staff_suspensions',
      'platform_staff_exit_checklists',
      'platform_staff_exit_items',
    ],
  },
  {
    version: '045',
    file: '045_platform_attendance_leave_worktime.sql',
    tables: [
      'platform_work_policy_config',
      'platform_department_work_schedules',
      'platform_staff_work_schedules',
      'platform_attendance_records',
      'platform_attendance_breaks',
      'platform_attendance_events',
      'platform_company_holidays',
      'platform_leave_types',
      'platform_leave_balances',
      'platform_leave_requests',
      'platform_approved_work_apps',
      'platform_work_sessions',
      'platform_work_activity_events',
      'platform_work_activity_daily_aggregates',
      'platform_work_session_disputes',
      'platform_companion_devices',
    ],
  },
  {
    version: '046',
    file: '046_platform_company_finance.sql',
    tables: [
      'platform_department_budgets',
      'platform_budget_requests',
      'platform_budget_events',
      'platform_staff_compensation_history',
      'platform_vendors',
      'platform_recurring_expense_templates',
      'platform_recurring_amount_changes',
      'platform_company_expenses',
      'platform_expense_events',
      'platform_finance_authorizations',
      'platform_finance_authorization_events',
      'platform_expense_payments',
      'platform_expense_evidence',
      'platform_payment_corrections',
      'platform_expense_reversals',
      'platform_vendor_credits',
      'platform_vendor_credit_utilizations',
      'platform_company_income',
      'platform_company_income_events',
      'platform_company_income_adjustments',
      'platform_finance_reconciliation_runs',
      'platform_finance_discrepancies',
      'platform_finance_export_logs',
      'platform_finance_alert_rules',
      'platform_finance_risk_alerts',
    ],
  },
];

async function inspectDatabaseAgainstSchema(conn, schemaTables) {
  const [rows] = await conn.query(
    `SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE()`
  );
  const liveTables = new Set(rows.map((r) => r.TABLE_NAME));

  let appliedVersions = new Set();
  if (liveTables.has('schema_migrations')) {
    const [migRows] = await conn.query(`SELECT version FROM schema_migrations`);
    appliedVersions = new Set(migRows.map((m) => String(m.version)));
  }

  const missingInLiveDb = REQUIRED_SCHEMA_TABLES.filter((t) => !liveTables.has(t));
  const missingRequiredTables = missingInLiveDb.filter((t) => !OPTIONAL_RETIREMENT_TABLES.has(t));
  const missingOptionalRetirementTables = missingInLiveDb.filter((t) => OPTIONAL_RETIREMENT_TABLES.has(t));

  const unappliedRequiredMigrations = [];
  for (const mig of REQUIRED_MIGRATION_TABLE_MAP) {
    const missingAnyTable = mig.tables.some((t) => !liveTables.has(t));
    if (missingAnyTable) {
      unappliedRequiredMigrations.push(mig.file);
    }
  }

  const unappliedOptionalMigrations = !appliedVersions.has('042')
    ? ['042_retire_wallet_tables_and_legacy_views.sql']
    : [];

  const supersededMigrations =
    !appliedVersions.has('042') && appliedVersions.has('047')
      ? [
          {
            version: '042',
            file: '042_retire_wallet_tables_and_legacy_views.sql',
            status: 'SUPERSEDED_BY_047',
            reason: 'Wallet and historical archive tables were retired directly by Migration 047.',
          },
        ]
      : [];

  const intentionallyUnappliedMigrations =
    !appliedVersions.has('042') && !appliedVersions.has('047')
      ? ['042_retire_wallet_tables_and_legacy_views.sql']
      : [];

  const extraInLiveDb = [...liveTables].filter((t) => !schemaTables.has(t)).sort();
  const legacyTablesPreserved = extraInLiveDb.filter((t) => APPROVED_LEGACY_EXTRA_TABLES.has(t));
  const unexpectedExtraTables = extraInLiveDb.filter((t) => !APPROVED_LEGACY_EXTRA_TABLES.has(t));

  return {
    database: (await conn.query('SELECT DATABASE() AS db'))[0][0].db,
    liveTableCount: liveTables.size,
    databaseInSync: missingRequiredTables.length === 0 && unappliedRequiredMigrations.length === 0,
    appliedMigrations: [...appliedVersions].sort(),
    missingInLiveDb,
    missingRequiredTables,
    missingOptionalRetirementTables,
    unappliedRequiredMigrations,
    unappliedOptionalMigrations,
    supersededMigrations,
    intentionallyUnappliedMigrations,
    extraInLiveDb,
    legacyTablesPreserved,
    unexpectedExtraTables,
  };
}

async function checkDatabaseTables(schemaTables) {
  require('dotenv').config({ path: path.join(__dirname, '../.env'), quiet: true });
  const mysql = require('mysql2/promise');
  const conn = await mysql.createConnection({
    host: process.env.DB_HOST,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
  });
  try {
    return await inspectDatabaseAgainstSchema(conn, schemaTables);
  } finally {
    await conn.end();
  }
}

async function main() {
  const schemaReport = checkSchemaFile();
  const output = { schemaReport };

  if (process.argv.includes('--check-db')) {
    const schemaTables = extractCreateTables(
      fs.readFileSync(path.join(__dirname, '../schema.sql'), 'utf8')
    );
    output.databaseReport = await checkDatabaseTables(schemaTables);
    if (!output.databaseReport.databaseInSync) {
      process.exitCode = 1;
    }
  }

  console.log(JSON.stringify(output, null, 2));
  if (!schemaReport.inSync) {
    process.exitCode = 1;
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error('Schema sync verification failed:', error.code || error.message);
    process.exitCode = 1;
  });
}

module.exports = {
  checkSchemaFile,
  inspectDatabaseAgainstSchema,
  extractCreateTables,
  REQUIRED_SCHEMA_TABLES,
};
