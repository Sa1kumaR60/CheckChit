-- Migration 046: Phase 4 Company Finance, Budgets & Financial Approvals

CREATE TABLE IF NOT EXISTS platform_department_budgets (
  budget_id BIGINT AUTO_INCREMENT PRIMARY KEY,
  scope_type ENUM('COMPANY_WIDE', 'DEPARTMENT') NOT NULL,
  department_id BIGINT NULL,
  department_id_key BIGINT GENERATED ALWAYS AS (COALESCE(department_id, 0)) STORED,
  fiscal_year CHAR(7) NOT NULL,
  period_key CHAR(7) NOT NULL,
  allocated_amount_inr DECIMAL(14,2) NOT NULL DEFAULT 0.00,
  delegated_limit_per_expense_inr DECIMAL(14,2) NOT NULL DEFAULT 0.00,
  delegated_monthly_limit_inr DECIMAL(14,2) NOT NULL DEFAULT 0.00,
  committed_amount_inr DECIMAL(14,2) NOT NULL DEFAULT 0.00,
  paid_amount_inr DECIMAL(14,2) NOT NULL DEFAULT 0.00,
  status ENUM('ACTIVE', 'CLOSED') NOT NULL DEFAULT 'ACTIVE',
  approved_by_staff_id BIGINT NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_pdb_scope_dept_period (scope_type, department_id_key, period_key),
  INDEX ix_pdb_fy_period (fiscal_year, period_key),
  CONSTRAINT chk_pdb_scope_dept CHECK (
    (scope_type = 'COMPANY_WIDE' AND department_id IS NULL) OR
    (scope_type = 'DEPARTMENT' AND department_id IS NOT NULL)
  ),
  CONSTRAINT chk_pdb_non_neg CHECK (
    allocated_amount_inr >= 0 AND
    delegated_limit_per_expense_inr >= 0 AND
    delegated_monthly_limit_inr >= 0 AND
    committed_amount_inr >= 0 AND
    paid_amount_inr >= 0 AND
    (committed_amount_inr + paid_amount_inr) <= allocated_amount_inr
  ),
  CONSTRAINT fk_pdb_dept FOREIGN KEY (department_id) REFERENCES platform_departments(department_id) ON DELETE RESTRICT,
  CONSTRAINT fk_pdb_approver FOREIGN KEY (approved_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS platform_budget_requests (
  budget_request_id BIGINT AUTO_INCREMENT PRIMARY KEY,
  request_code VARCHAR(32) NOT NULL UNIQUE,
  scope_type ENUM('COMPANY_WIDE', 'DEPARTMENT') NOT NULL,
  department_id BIGINT NULL,
  budget_id BIGINT NULL,
  period_key CHAR(7) NOT NULL,
  request_type ENUM('INITIAL', 'INCREASE') NOT NULL,
  requested_amount_inr DECIMAL(14,2) NOT NULL,
  requested_delegated_limit_inr DECIMAL(14,2) NULL,
  requested_delegated_monthly_limit_inr DECIMAL(14,2) NULL,
  justification VARCHAR(500) NOT NULL,
  revision_count INT UNSIGNED NOT NULL DEFAULT 0,
  requested_by_staff_id BIGINT NOT NULL,
  status ENUM('PENDING_OWNER', 'APPROVED', 'REJECTED', 'CANCELLED') NOT NULL DEFAULT 'PENDING_OWNER',
  active_initial_key VARCHAR(64) GENERATED ALWAYS AS (
    CASE WHEN request_type = 'INITIAL' AND status = 'PENDING_OWNER'
      THEN CONCAT(scope_type, ':', COALESCE(department_id, 0), ':', period_key)
      ELSE NULL
    END
  ) STORED,
  decided_by_staff_id BIGINT NULL,
  decision_note VARCHAR(500) NULL,
  decided_at DATETIME NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_pbr_active_initial (active_initial_key),
  INDEX ix_pbr_status (status, period_key),
  CONSTRAINT chk_pbr_amt CHECK (requested_amount_inr > 0),
  CONSTRAINT fk_pbr_dept FOREIGN KEY (department_id) REFERENCES platform_departments(department_id) ON DELETE RESTRICT,
  CONSTRAINT fk_pbr_budget FOREIGN KEY (budget_id) REFERENCES platform_department_budgets(budget_id) ON DELETE RESTRICT,
  CONSTRAINT fk_pbr_requester FOREIGN KEY (requested_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT,
  CONSTRAINT fk_pbr_decider FOREIGN KEY (decided_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS platform_budget_events (
  event_id BIGINT AUTO_INCREMENT PRIMARY KEY,
  event_uuid CHAR(36) NOT NULL UNIQUE,
  budget_id BIGINT NOT NULL,
  actor_staff_id BIGINT NOT NULL,
  event_type ENUM('CREATED', 'INCREASED', 'REQUEST_REVISED', 'LIMITS_UPDATED', 'COMMITTED', 'PAID', 'COMMITMENT_RELEASED', 'REVERSAL_CREDITED', 'CLOSED') NOT NULL,
  before_json JSON NULL,
  after_json JSON NULL,
  reason VARCHAR(500) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX ix_pbe_budget (budget_id, created_at),
  CONSTRAINT fk_pbe_budget FOREIGN KEY (budget_id) REFERENCES platform_department_budgets(budget_id) ON DELETE RESTRICT,
  CONSTRAINT fk_pbe_actor FOREIGN KEY (actor_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS platform_staff_compensation_history (
  comp_id BIGINT AUTO_INCREMENT PRIMARY KEY,
  staff_id BIGINT NOT NULL,
  compensation_basis ENUM('MONTHLY', 'ANNUAL_CTC', 'HOURLY', 'PER_PROJECT') NOT NULL,
  amount_inr DECIMAL(12,2) NOT NULL,
  effective_from DATE NOT NULL,
  effective_to DATE NULL,
  source_type ENUM('HIRED_CANDIDATE', 'OWNER_DIRECT_APPROVAL', 'OWNER_REVISION') NOT NULL,
  approved_by_staff_id BIGINT NOT NULL,
  approval_note VARCHAR(500) NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX ix_psch_staff_eff (staff_id, effective_from, effective_to),
  CONSTRAINT chk_psch_amt CHECK (amount_inr >= 0),
  CONSTRAINT fk_psch_staff FOREIGN KEY (staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT,
  CONSTRAINT fk_psch_approver FOREIGN KEY (approved_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS platform_vendors (
  vendor_id BIGINT AUTO_INCREMENT PRIMARY KEY,
  vendor_code VARCHAR(32) NOT NULL UNIQUE,
  name VARCHAR(160) NOT NULL,
  category VARCHAR(64) NOT NULL,
  contact_email VARCHAR(190) NULL,
  tax_identifier_optional VARCHAR(32) NULL,
  status ENUM('ACTIVE', 'INACTIVE') NOT NULL DEFAULT 'ACTIVE',
  created_by_staff_id BIGINT NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT fk_pv_creator FOREIGN KEY (created_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS platform_recurring_expense_templates (
  template_id BIGINT AUTO_INCREMENT PRIMARY KEY,
  template_code VARCHAR(32) NOT NULL UNIQUE,
  scope_type ENUM('COMPANY_WIDE', 'DEPARTMENT') NOT NULL,
  department_id BIGINT NULL,
  vendor_id BIGINT NULL,
  expense_category ENUM('WEBSITE_DOMAIN_HOSTING', 'MAINTENANCE_INFRA', 'VENDOR_PAYMENT', 'OPERATIONAL', 'OTHER') NOT NULL,
  title VARCHAR(160) NOT NULL,
  description VARCHAR(500) NOT NULL,
  expected_amount_inr DECIMAL(14,2) NOT NULL,
  frequency ENUM('MONTHLY', 'QUARTERLY', 'ANNUAL') NOT NULL DEFAULT 'MONTHLY',
  next_run_date DATE NOT NULL,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_by_staff_id BIGINT NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT chk_pret_amt CHECK (expected_amount_inr > 0),
  CONSTRAINT fk_pret_dept FOREIGN KEY (department_id) REFERENCES platform_departments(department_id) ON DELETE RESTRICT,
  CONSTRAINT fk_pret_vendor FOREIGN KEY (vendor_id) REFERENCES platform_vendors(vendor_id) ON DELETE RESTRICT,
  CONSTRAINT fk_pret_creator FOREIGN KEY (created_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS platform_recurring_amount_changes (
  change_id BIGINT AUTO_INCREMENT PRIMARY KEY,
  template_id BIGINT NOT NULL,
  old_amount_inr DECIMAL(14,2) NOT NULL,
  new_amount_inr DECIMAL(14,2) NOT NULL,
  reason VARCHAR(500) NOT NULL,
  requested_by_staff_id BIGINT NOT NULL,
  status ENUM('PENDING_OWNER', 'APPROVED', 'REJECTED') NOT NULL DEFAULT 'PENDING_OWNER',
  decided_by_staff_id BIGINT NULL,
  decision_note VARCHAR(500) NULL,
  decided_at DATETIME NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT chk_prac_amt CHECK (new_amount_inr > 0),
  CONSTRAINT fk_prac_tpl FOREIGN KEY (template_id) REFERENCES platform_recurring_expense_templates(template_id) ON DELETE RESTRICT,
  CONSTRAINT fk_prac_req FOREIGN KEY (requested_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT,
  CONSTRAINT fk_prac_dec FOREIGN KEY (decided_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS platform_company_expenses (
  expense_id BIGINT AUTO_INCREMENT PRIMARY KEY,
  expense_code VARCHAR(32) NOT NULL UNIQUE,
  scope_type ENUM('COMPANY_WIDE', 'DEPARTMENT') NOT NULL,
  department_id BIGINT NULL,
  budget_id BIGINT NULL,
  incurred_period_key CHAR(7) NOT NULL,
  expense_category ENUM('STAFF_SALARY', 'STAFF_FEE', 'PROJECT_MILESTONE_FEE', 'WEBSITE_DOMAIN_HOSTING', 'MAINTENANCE_INFRA', 'VENDOR_PAYMENT', 'OPERATIONAL', 'OTHER') NOT NULL,
  vendor_id BIGINT NULL,
  target_staff_id BIGINT NULL,
  target_comp_id BIGINT NULL,
  salary_period_key VARCHAR(48) NULL,
  resubmitted_from_expense_id BIGINT NULL,
  recurring_template_id BIGINT NULL,
  recurring_period_key VARCHAR(32) NULL,
  submitted_by_staff_id BIGINT NOT NULL,
  title VARCHAR(160) NOT NULL,
  description VARCHAR(500) NOT NULL,
  amount_inr DECIMAL(14,2) NOT NULL,
  paid_total_inr DECIMAL(14,2) NOT NULL DEFAULT 0.00,
  invoice_reference VARCHAR(120) NULL,
  evidence_exception_reason VARCHAR(500) NULL,
  incurred_date DATE NOT NULL,
  approval_status ENUM('PENDING_MANAGER', 'PENDING_OWNER', 'PENDING_INDEPENDENT_OWNER', 'APPROVED', 'REJECTED', 'CANCELLED') NOT NULL,
  approval_scope ENUM('DELEGATED_MANAGER', 'OWNER', 'INDEPENDENT_OWNER') NULL,
  approved_by_staff_id BIGINT NULL,
  approval_note VARCHAR(500) NULL,
  approved_at DATETIME NULL,
  assigned_payment_staff_id BIGINT NULL,
  payment_status ENUM('UNPAID', 'PARTIALLY_PAID', 'PAID', 'CANCELLED') NOT NULL DEFAULT 'UNPAID',
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_pce_salary_period (target_staff_id, salary_period_key),
  UNIQUE KEY uq_pce_recurring_gen (recurring_template_id, recurring_period_key),
  INDEX ix_pce_dept_period (department_id, incurred_period_key, approval_status),
  INDEX ix_pce_payment_status (approval_status, payment_status),
  INDEX ix_pce_pay_assignee (assigned_payment_staff_id, payment_status),
  CONSTRAINT chk_pce_amt CHECK (amount_inr > 0 AND paid_total_inr >= 0 AND paid_total_inr <= amount_inr),
  CONSTRAINT fk_pce_dept FOREIGN KEY (department_id) REFERENCES platform_departments(department_id) ON DELETE RESTRICT,
  CONSTRAINT fk_pce_budget FOREIGN KEY (budget_id) REFERENCES platform_department_budgets(budget_id) ON DELETE RESTRICT,
  CONSTRAINT fk_pce_vendor FOREIGN KEY (vendor_id) REFERENCES platform_vendors(vendor_id) ON DELETE RESTRICT,
  CONSTRAINT fk_pce_target_staff FOREIGN KEY (target_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT,
  CONSTRAINT fk_pce_comp FOREIGN KEY (target_comp_id) REFERENCES platform_staff_compensation_history(comp_id) ON DELETE RESTRICT,
  CONSTRAINT fk_pce_resub FOREIGN KEY (resubmitted_from_expense_id) REFERENCES platform_company_expenses(expense_id) ON DELETE RESTRICT,
  CONSTRAINT fk_pce_rec_tpl FOREIGN KEY (recurring_template_id) REFERENCES platform_recurring_expense_templates(template_id) ON DELETE RESTRICT,
  CONSTRAINT fk_pce_submitter FOREIGN KEY (submitted_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT,
  CONSTRAINT fk_pce_approver FOREIGN KEY (approved_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT,
  CONSTRAINT fk_pce_pay_assignee FOREIGN KEY (assigned_payment_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS platform_expense_events (
  event_id BIGINT AUTO_INCREMENT PRIMARY KEY,
  event_uuid CHAR(36) NOT NULL UNIQUE,
  expense_id BIGINT NOT NULL,
  actor_staff_id BIGINT NOT NULL,
  event_kind ENUM('SUBMITTED', 'RESUBMITTED', 'APPROVED', 'REJECTED', 'CANCELLED', 'PAYMENT_ASSIGNED', 'PAYMENT_REASSIGNED', 'PAYMENT_RECORDED', 'PAYMENT_CORRECTED', 'REFUND_APPLIED', 'REVERSAL_APPLIED') NOT NULL,
  from_approval_status VARCHAR(32) NULL,
  to_approval_status VARCHAR(32) NULL,
  from_payment_status VARCHAR(32) NULL,
  to_payment_status VARCHAR(32) NULL,
  note VARCHAR(500) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX ix_pee_exp (expense_id, created_at),
  CONSTRAINT fk_pee_exp FOREIGN KEY (expense_id) REFERENCES platform_company_expenses(expense_id) ON DELETE RESTRICT,
  CONSTRAINT fk_pee_actor FOREIGN KEY (actor_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS platform_finance_authorizations (
  auth_id BIGINT AUTO_INCREMENT PRIMARY KEY,
  staff_id BIGINT NOT NULL UNIQUE,
  processing_limit_inr DECIMAL(14,2) NOT NULL,
  can_initiate_reversals TINYINT(1) NOT NULL DEFAULT 0,
  status ENUM('ACTIVE', 'SUSPENDED', 'REVOKED') NOT NULL DEFAULT 'ACTIVE',
  authorized_by_staff_id BIGINT NOT NULL,
  revoked_at DATETIME NULL,
  revoked_reason VARCHAR(500) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT chk_pfa_limit CHECK (processing_limit_inr >= 0),
  CONSTRAINT fk_pfa_staff FOREIGN KEY (staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT,
  CONSTRAINT fk_pfa_auth_by FOREIGN KEY (authorized_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS platform_finance_authorization_events (
  event_id BIGINT AUTO_INCREMENT PRIMARY KEY,
  event_uuid CHAR(36) NOT NULL UNIQUE,
  auth_id BIGINT NOT NULL,
  staff_id BIGINT NOT NULL,
  actor_staff_id BIGINT NOT NULL,
  event_type ENUM('GRANTED', 'LIMIT_UPDATED', 'SUSPENDED', 'REACTIVATED', 'REVOKED') NOT NULL,
  before_json JSON NULL,
  after_json JSON NULL,
  reason VARCHAR(500) NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX ix_pfae_staff (staff_id, created_at),
  CONSTRAINT fk_pfae_auth FOREIGN KEY (auth_id) REFERENCES platform_finance_authorizations(auth_id) ON DELETE RESTRICT,
  CONSTRAINT fk_pfae_staff FOREIGN KEY (staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT,
  CONSTRAINT fk_pfae_actor FOREIGN KEY (actor_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS platform_expense_payments (
  expense_payment_id BIGINT AUTO_INCREMENT PRIMARY KEY,
  payment_code VARCHAR(32) NOT NULL UNIQUE,
  expense_id BIGINT NOT NULL,
  amount_inr DECIMAL(14,2) NOT NULL,
  payment_date DATE NOT NULL,
  payment_method ENUM('BANK_TRANSFER', 'UPI_CORPORATE', 'CARD', 'CHEQUE', 'OTHER') NOT NULL,
  payment_reference VARCHAR(120) NOT NULL UNIQUE,
  note VARCHAR(500) NULL,
  processed_by_staff_id BIGINT NOT NULL,
  is_corrected TINYINT(1) NOT NULL DEFAULT 0,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX ix_pep_exp_proc (expense_id, processed_by_staff_id),
  CONSTRAINT chk_pep_amt CHECK (amount_inr > 0),
  CONSTRAINT fk_pep_exp FOREIGN KEY (expense_id) REFERENCES platform_company_expenses(expense_id) ON DELETE RESTRICT,
  CONSTRAINT fk_pep_proc FOREIGN KEY (processed_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS platform_expense_evidence (
  evidence_id BIGINT AUTO_INCREMENT PRIMARY KEY,
  evidence_uuid CHAR(36) NOT NULL UNIQUE,
  entity_type ENUM('EXPENSE', 'PAYMENT', 'PAYMENT_CORRECTION', 'REVERSAL', 'DISCREPANCY') NOT NULL,
  entity_id BIGINT NOT NULL,
  original_filename VARCHAR(255) NOT NULL,
  mime_type VARCHAR(100) NOT NULL,
  file_size_bytes INT UNSIGNED NOT NULL,
  storage_key VARCHAR(128) NOT NULL UNIQUE,
  sha256_hex CHAR(64) NOT NULL,
  scan_status ENUM('QUARANTINED', 'CLEAN', 'REJECTED') NOT NULL DEFAULT 'QUARANTINED',
  scanner_name VARCHAR(64) NULL,
  scanned_at DATETIME NULL,
  uploaded_by_staff_id BIGINT NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX ix_pee_entity (entity_type, entity_id, scan_status),
  CONSTRAINT fk_peev_uploader FOREIGN KEY (uploaded_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS platform_payment_corrections (
  correction_id BIGINT AUTO_INCREMENT PRIMARY KEY,
  correction_code VARCHAR(32) NOT NULL UNIQUE,
  expense_payment_id BIGINT NOT NULL,
  prior_correction_id BIGINT NULL,
  requested_by_staff_id BIGINT NOT NULL,
  reason VARCHAR(500) NOT NULL,
  before_json JSON NOT NULL,
  after_json JSON NOT NULL,
  evidence_id BIGINT NULL,
  status ENUM('PENDING_OWNER', 'APPROVED', 'REJECTED') NOT NULL DEFAULT 'PENDING_OWNER',
  approved_by_staff_id BIGINT NULL,
  decision_note VARCHAR(500) NULL,
  decided_at DATETIME NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_ppc_pay FOREIGN KEY (expense_payment_id) REFERENCES platform_expense_payments(expense_payment_id) ON DELETE RESTRICT,
  CONSTRAINT fk_ppc_prior FOREIGN KEY (prior_correction_id) REFERENCES platform_payment_corrections(correction_id) ON DELETE RESTRICT,
  CONSTRAINT fk_ppc_req FOREIGN KEY (requested_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT,
  CONSTRAINT fk_ppc_ev FOREIGN KEY (evidence_id) REFERENCES platform_expense_evidence(evidence_id) ON DELETE RESTRICT,
  CONSTRAINT fk_ppc_app FOREIGN KEY (approved_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS platform_expense_reversals (
  reversal_id BIGINT AUTO_INCREMENT PRIMARY KEY,
  reversal_code VARCHAR(32) NOT NULL UNIQUE,
  reversal_kind ENUM('VENDOR_CASH_REFUND', 'BANK_REVERSAL') NOT NULL,
  expense_id BIGINT NOT NULL,
  expense_payment_id BIGINT NULL,
  amount_inr DECIMAL(14,2) NOT NULL,
  reference_number VARCHAR(120) NOT NULL UNIQUE,
  reason VARCHAR(500) NOT NULL,
  initiated_by_staff_id BIGINT NOT NULL,
  status ENUM('PENDING_APPROVAL', 'APPROVED', 'REJECTED') NOT NULL DEFAULT 'PENDING_APPROVAL',
  approved_by_staff_id BIGINT NULL,
  decision_note VARCHAR(500) NULL,
  occurred_date DATE NOT NULL,
  approved_at DATETIME NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT chk_per_amt CHECK (amount_inr > 0),
  CONSTRAINT fk_per_exp FOREIGN KEY (expense_id) REFERENCES platform_company_expenses(expense_id) ON DELETE RESTRICT,
  CONSTRAINT fk_per_pay FOREIGN KEY (expense_payment_id) REFERENCES platform_expense_payments(expense_payment_id) ON DELETE RESTRICT,
  CONSTRAINT fk_per_init FOREIGN KEY (initiated_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT,
  CONSTRAINT fk_per_app FOREIGN KEY (approved_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS platform_vendor_credits (
  vendor_credit_id BIGINT AUTO_INCREMENT PRIMARY KEY,
  credit_code VARCHAR(32) NOT NULL UNIQUE,
  vendor_id BIGINT NOT NULL,
  original_expense_id BIGINT NOT NULL,
  credit_amount_inr DECIMAL(14,2) NOT NULL,
  utilised_amount_inr DECIMAL(14,2) NOT NULL DEFAULT 0.00,
  remaining_amount_inr DECIMAL(14,2) GENERATED ALWAYS AS (credit_amount_inr - utilised_amount_inr) STORED,
  reason VARCHAR(500) NOT NULL,
  created_by_staff_id BIGINT NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT chk_pvc_bounds CHECK (credit_amount_inr > 0 AND utilised_amount_inr >= 0 AND utilised_amount_inr <= credit_amount_inr),
  CONSTRAINT fk_pvc_vendor FOREIGN KEY (vendor_id) REFERENCES platform_vendors(vendor_id) ON DELETE RESTRICT,
  CONSTRAINT fk_pvc_exp FOREIGN KEY (original_expense_id) REFERENCES platform_company_expenses(expense_id) ON DELETE RESTRICT,
  CONSTRAINT fk_pvc_creator FOREIGN KEY (created_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS platform_vendor_credit_utilizations (
  utilization_id BIGINT AUTO_INCREMENT PRIMARY KEY,
  vendor_credit_id BIGINT NOT NULL,
  applied_expense_id BIGINT NOT NULL,
  amount_inr DECIMAL(14,2) NOT NULL,
  applied_by_staff_id BIGINT NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT chk_pvcu_amt CHECK (amount_inr > 0),
  CONSTRAINT fk_pvcu_cred FOREIGN KEY (vendor_credit_id) REFERENCES platform_vendor_credits(vendor_credit_id) ON DELETE RESTRICT,
  CONSTRAINT fk_pvcu_exp FOREIGN KEY (applied_expense_id) REFERENCES platform_company_expenses(expense_id) ON DELETE RESTRICT,
  CONSTRAINT fk_pvcu_actor FOREIGN KEY (applied_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS platform_company_income (
  income_id BIGINT AUTO_INCREMENT PRIMARY KEY,
  income_code VARCHAR(32) NOT NULL UNIQUE,
  income_class ENUM('OPERATING_REVENUE', 'CAPITAL_INFLOW') NOT NULL,
  source_type ENUM('ORGANIZER_SUBSCRIPTION', 'OTHER_OPERATING', 'CAPITAL_CONTRIBUTION') NOT NULL,
  source_payment_ref VARCHAR(190) NULL UNIQUE,
  fiscal_year CHAR(7) NOT NULL,
  period_key CHAR(7) NOT NULL,
  gross_amount_inr DECIMAL(14,2) NOT NULL,
  gateway_fee_inr DECIMAL(14,2) NOT NULL DEFAULT 0.00,
  net_settlement_inr DECIMAL(14,2) NOT NULL,
  adjusted_refund_inr DECIMAL(14,2) NOT NULL DEFAULT 0.00,
  payment_status ENUM('INITIATED', 'CONFIRMED', 'FAILED', 'REFUNDED', 'SIMULATED_EXCLUDED') NOT NULL,
  is_realised TINYINT(1) NOT NULL DEFAULT 0,
  reconciliation_status ENUM('UNRECONCILED', 'RECONCILED', 'DISCREPANCY') NOT NULL DEFAULT 'UNRECONCILED',
  recorded_by_staff_id BIGINT NULL,
  received_at DATETIME NULL,
  notes VARCHAR(500) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX ix_pci_fy_period (fiscal_year, period_key, income_class, is_realised),
  CONSTRAINT chk_pci_non_neg CHECK (gross_amount_inr >= 0 AND gateway_fee_inr >= 0 AND adjusted_refund_inr >= 0),
  CONSTRAINT fk_pci_rec FOREIGN KEY (recorded_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE SET NULL
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS platform_company_income_events (
  event_id BIGINT AUTO_INCREMENT PRIMARY KEY,
  event_uuid CHAR(36) NOT NULL UNIQUE,
  income_id BIGINT NOT NULL,
  actor_staff_id BIGINT NULL,
  event_type ENUM('CREATED', 'SYNCED', 'STATUS_UPDATED', 'REFUND_ADJUSTED', 'RECONCILED', 'DISCREPANCY_FLAGGED') NOT NULL,
  before_json JSON NULL,
  after_json JSON NULL,
  note VARCHAR(500) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_pcie_inc FOREIGN KEY (income_id) REFERENCES platform_company_income(income_id) ON DELETE RESTRICT,
  CONSTRAINT fk_pcie_actor FOREIGN KEY (actor_staff_id) REFERENCES platform_staff(staff_id) ON DELETE SET NULL
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS platform_company_income_adjustments (
  adjustment_id BIGINT AUTO_INCREMENT PRIMARY KEY,
  adjustment_uuid CHAR(36) NOT NULL UNIQUE,
  income_id BIGINT NOT NULL,
  adjustment_type ENUM('PARTIAL_REFUND', 'FULL_REFUND', 'REVERSAL') NOT NULL,
  adjustment_amount_inr DECIMAL(14,2) NOT NULL,
  provider_refund_ref VARCHAR(190) NOT NULL UNIQUE,
  reason VARCHAR(500) NOT NULL,
  recorded_by_staff_id BIGINT NOT NULL,
  occurred_at DATETIME NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT chk_pcia_amt CHECK (adjustment_amount_inr > 0),
  CONSTRAINT fk_pcia_inc FOREIGN KEY (income_id) REFERENCES platform_company_income(income_id) ON DELETE RESTRICT,
  CONSTRAINT fk_pcia_actor FOREIGN KEY (recorded_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS platform_finance_reconciliation_runs (
  run_id BIGINT AUTO_INCREMENT PRIMARY KEY,
  run_uuid CHAR(36) NOT NULL UNIQUE,
  period_from DATE NOT NULL,
  period_to DATE NOT NULL,
  synced_count INT UNSIGNED NOT NULL DEFAULT 0,
  matched_count INT UNSIGNED NOT NULL DEFAULT 0,
  discrepancy_count INT UNSIGNED NOT NULL DEFAULT 0,
  run_by_staff_id BIGINT NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_pfrr_actor FOREIGN KEY (run_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS platform_finance_discrepancies (
  discrepancy_id BIGINT AUTO_INCREMENT PRIMARY KEY,
  run_id BIGINT NOT NULL,
  income_id BIGINT NULL,
  source_ref VARCHAR(190) NULL,
  discrepancy_type ENUM('MISSING_PROVIDER_REF', 'AMOUNT_MISMATCH', 'STATUS_MISMATCH', 'UNRECONSTRUCTED_HISTORICAL_SUBSCRIPTION', 'GATEWAY_SETTLEMENT_MISMATCH') NOT NULL,
  details VARCHAR(500) NOT NULL,
  proposed_resolution VARCHAR(500) NULL,
  proposed_by_staff_id BIGINT NULL,
  status ENUM('OPEN', 'PROPOSED', 'RESOLVED', 'REJECTED') NOT NULL DEFAULT 'OPEN',
  decided_by_staff_id BIGINT NULL,
  decision_note VARCHAR(500) NULL,
  decided_at DATETIME NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_pfd_run FOREIGN KEY (run_id) REFERENCES platform_finance_reconciliation_runs(run_id) ON DELETE RESTRICT,
  CONSTRAINT fk_pfd_inc FOREIGN KEY (income_id) REFERENCES platform_company_income(income_id) ON DELETE RESTRICT,
  CONSTRAINT fk_pfd_prop FOREIGN KEY (proposed_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT,
  CONSTRAINT fk_pfd_dec FOREIGN KEY (decided_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS platform_finance_export_logs (
  export_id BIGINT AUTO_INCREMENT PRIMARY KEY,
  export_uuid CHAR(36) NOT NULL UNIQUE,
  exported_by_staff_id BIGINT NOT NULL,
  exporter_name VARCHAR(120) NOT NULL,
  report_type VARCHAR(64) NOT NULL,
  export_format ENUM('PDF', 'XLSX') NOT NULL,
  filters_json JSON NULL,
  watermark_text VARCHAR(255) NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_pfel_actor FOREIGN KEY (exported_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS platform_finance_alert_rules (
  rule_id INT AUTO_INCREMENT PRIMARY KEY,
  rule_key VARCHAR(64) NOT NULL UNIQUE,
  threshold_amount_inr DECIMAL(14,2) NULL,
  threshold_count INT UNSIGNED NULL,
  is_enabled TINYINT(1) NOT NULL DEFAULT 1,
  updated_by_staff_id BIGINT NULL,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT fk_pfar_actor FOREIGN KEY (updated_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE SET NULL
) ENGINE=InnoDB;

INSERT IGNORE INTO platform_finance_alert_rules (rule_key, threshold_amount_inr, threshold_count, is_enabled) VALUES
  ('HIGH_VALUE_PAYMENT', 50000.00, NULL, 1),
  ('MULTIPLE_PAYMENT_ATTEMPTS', NULL, 2, 1),
  ('REFUND_OR_REVERSAL_INITIATED', NULL, 1, 1),
  ('BUDGET_INCREASE_REQUESTED', NULL, 1, 1),
  ('DUPLICATE_PAYMENT_REFERENCE', NULL, 1, 1),
  ('FINANCE_LIMIT_EXCEEDED', NULL, 1, 1),
  ('UNUSUAL_EXPORT_BURST', NULL, 5, 1),
  ('RECONCILIATION_DISCREPANCY', NULL, 1, 1),
  ('FINANCE_PAYMENT_QUEUE_UNASSIGNED', NULL, 1, 1);

CREATE TABLE IF NOT EXISTS platform_finance_risk_alerts (
  alert_id BIGINT AUTO_INCREMENT PRIMARY KEY,
  alert_code VARCHAR(32) NOT NULL UNIQUE,
  source_event_key VARCHAR(120) NULL UNIQUE,
  rule_key VARCHAR(64) NOT NULL,
  severity ENUM('MEDIUM', 'HIGH', 'CRITICAL') NOT NULL DEFAULT 'MEDIUM',
  entity_type VARCHAR(64) NOT NULL,
  entity_id VARCHAR(64) NOT NULL,
  summary VARCHAR(500) NOT NULL,
  status ENUM('OPEN', 'ACKNOWLEDGED', 'RESOLVED') NOT NULL DEFAULT 'OPEN',
  acknowledged_by_staff_id BIGINT NULL,
  acknowledged_at DATETIME NULL,
  acknowledgement_note VARCHAR(500) NULL,
  resolved_by_staff_id BIGINT NULL,
  resolved_at DATETIME NULL,
  resolution_reason VARCHAR(500) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX ix_pfra_status (status, created_at),
  CONSTRAINT fk_pfra_ack FOREIGN KEY (acknowledged_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT,
  CONSTRAINT fk_pfra_res FOREIGN KEY (resolved_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT
) ENGINE=InnoDB;

INSERT IGNORE INTO platform_permissions (permission_key, category, description) VALUES
  ('platform.finance.read', 'FINANCE', 'View authorised company or departmental finance dashboards and reports'),
  ('platform.finance.expense.submit', 'FINANCE', 'Submit company or departmental expenses and budget requests'),
  ('platform.finance.expense.approve_delegated', 'FINANCE', 'Approve eligible departmental expenses within delegated limits'),
  ('platform.finance.payment.process', 'FINANCE', 'Process approved expense payments within processing limit and initiate reversals'),
  ('platform.finance.reconcile', 'FINANCE', 'Investigate subscription income and payment reconciliation discrepancies'),
  ('platform.finance.export', 'FINANCE', 'Export watermarked financial reports in PDF or Excel'),
  ('platform.finance.manage', 'FINANCE', 'Owner-only full finance authority: budgets, limits, compensation, approvals and alerts');

INSERT IGNORE INTO platform_role_permissions (role_id, permission_id)
SELECT r.role_id, p.permission_id
FROM platform_roles r
JOIN platform_permissions p ON p.permission_key LIKE 'platform.finance.%'
WHERE r.role_key = 'PLATFORM_OWNER';

-- Immutable triggers
DROP TRIGGER IF EXISTS trg_pbe_no_update;
CREATE TRIGGER trg_pbe_no_update BEFORE UPDATE ON platform_budget_events FOR EACH ROW
SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'platform_budget_events is append-only';

DROP TRIGGER IF EXISTS trg_pbe_no_delete;
CREATE TRIGGER trg_pbe_no_delete BEFORE DELETE ON platform_budget_events FOR EACH ROW
SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'platform_budget_events is append-only';

DROP TRIGGER IF EXISTS trg_psch_immutable_bu;
CREATE TRIGGER trg_psch_immutable_bu BEFORE UPDATE ON platform_staff_compensation_history FOR EACH ROW
BEGIN
  IF NOT (
    OLD.effective_to IS NULL AND NEW.effective_to IS NOT NULL AND
    NEW.staff_id = OLD.staff_id AND
    NEW.compensation_basis = OLD.compensation_basis AND
    NEW.amount_inr = OLD.amount_inr AND
    NEW.effective_from = OLD.effective_from AND
    NEW.source_type = OLD.source_type AND
    NEW.approved_by_staff_id = OLD.approved_by_staff_id AND
    NEW.approval_note = OLD.approval_note
  ) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'platform_staff_compensation_history is immutable except one-time effective_to closure';
  END IF;
END;

DROP TRIGGER IF EXISTS trg_psch_no_delete;
CREATE TRIGGER trg_psch_no_delete BEFORE DELETE ON platform_staff_compensation_history FOR EACH ROW
SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'platform_staff_compensation_history cannot be deleted';

DROP TRIGGER IF EXISTS trg_pee_no_update;
CREATE TRIGGER trg_pee_no_update BEFORE UPDATE ON platform_expense_events FOR EACH ROW
SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'platform_expense_events is append-only';

DROP TRIGGER IF EXISTS trg_pee_no_delete;
CREATE TRIGGER trg_pee_no_delete BEFORE DELETE ON platform_expense_events FOR EACH ROW
SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'platform_expense_events is append-only';

DROP TRIGGER IF EXISTS trg_pfae_no_update;
CREATE TRIGGER trg_pfae_no_update BEFORE UPDATE ON platform_finance_authorization_events FOR EACH ROW
SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'platform_finance_authorization_events is append-only';

DROP TRIGGER IF EXISTS trg_pfae_no_delete;
CREATE TRIGGER trg_pfae_no_delete BEFORE DELETE ON platform_finance_authorization_events FOR EACH ROW
SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'platform_finance_authorization_events is append-only';

DROP TRIGGER IF EXISTS trg_pep_immutable_bu;
CREATE TRIGGER trg_pep_immutable_bu BEFORE UPDATE ON platform_expense_payments FOR EACH ROW
BEGIN
  IF NOT (
    OLD.is_corrected = 0 AND NEW.is_corrected = 1 AND
    NEW.payment_code = OLD.payment_code AND
    NEW.expense_id = OLD.expense_id AND
    NEW.amount_inr = OLD.amount_inr AND
    NEW.payment_date = OLD.payment_date AND
    NEW.payment_method = OLD.payment_method AND
    NEW.payment_reference = OLD.payment_reference AND
    NEW.processed_by_staff_id = OLD.processed_by_staff_id
  ) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'platform_expense_payments is immutable';
  END IF;
END;

DROP TRIGGER IF EXISTS trg_pep_no_delete;
CREATE TRIGGER trg_pep_no_delete BEFORE DELETE ON platform_expense_payments FOR EACH ROW
SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'platform_expense_payments cannot be deleted';

DROP TRIGGER IF EXISTS trg_peev_no_delete;
CREATE TRIGGER trg_peev_no_delete BEFORE DELETE ON platform_expense_evidence FOR EACH ROW
SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'platform_expense_evidence cannot be deleted';

DROP TRIGGER IF EXISTS trg_pcie_no_update;
CREATE TRIGGER trg_pcie_no_update BEFORE UPDATE ON platform_company_income_events FOR EACH ROW
SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'platform_company_income_events is append-only';

DROP TRIGGER IF EXISTS trg_pcie_no_delete;
CREATE TRIGGER trg_pcie_no_delete BEFORE DELETE ON platform_company_income_events FOR EACH ROW
SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'platform_company_income_events is append-only';

DROP TRIGGER IF EXISTS trg_pcia_no_update;
CREATE TRIGGER trg_pcia_no_update BEFORE UPDATE ON platform_company_income_adjustments FOR EACH ROW
SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'platform_company_income_adjustments is append-only';

DROP TRIGGER IF EXISTS trg_pcia_no_delete;
CREATE TRIGGER trg_pcia_no_delete BEFORE DELETE ON platform_company_income_adjustments FOR EACH ROW
SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'platform_company_income_adjustments is append-only';

DROP TRIGGER IF EXISTS trg_pfel_no_update;
CREATE TRIGGER trg_pfel_no_update BEFORE UPDATE ON platform_finance_export_logs FOR EACH ROW
SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'platform_finance_export_logs is append-only';

DROP TRIGGER IF EXISTS trg_pfel_no_delete;
CREATE TRIGGER trg_pfel_no_delete BEFORE DELETE ON platform_finance_export_logs FOR EACH ROW
SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'platform_finance_export_logs is append-only';
