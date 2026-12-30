-- Rollback Migration 046: Phase 4 Company Finance, Budgets & Financial Approvals

DROP TRIGGER IF EXISTS trg_pfel_no_delete;
DROP TRIGGER IF EXISTS trg_pfel_no_update;
DROP TRIGGER IF EXISTS trg_pcia_no_delete;
DROP TRIGGER IF EXISTS trg_pcia_no_update;
DROP TRIGGER IF EXISTS trg_pcie_no_delete;
DROP TRIGGER IF EXISTS trg_pcie_no_update;
DROP TRIGGER IF EXISTS trg_peev_no_delete;
DROP TRIGGER IF EXISTS trg_pep_no_delete;
DROP TRIGGER IF EXISTS trg_pep_immutable_bu;
DROP TRIGGER IF EXISTS trg_pfae_no_delete;
DROP TRIGGER IF EXISTS trg_pfae_no_update;
DROP TRIGGER IF EXISTS trg_pee_no_delete;
DROP TRIGGER IF EXISTS trg_pee_no_update;
DROP TRIGGER IF EXISTS trg_psch_no_delete;
DROP TRIGGER IF EXISTS trg_psch_immutable_bu;
DROP TRIGGER IF EXISTS trg_pbe_no_delete;
DROP TRIGGER IF EXISTS trg_pbe_no_update;

DROP TABLE IF EXISTS platform_finance_risk_alerts;
DROP TABLE IF EXISTS platform_finance_alert_rules;
DROP TABLE IF EXISTS platform_finance_export_logs;
DROP TABLE IF EXISTS platform_finance_discrepancies;
DROP TABLE IF EXISTS platform_finance_reconciliation_runs;
DROP TABLE IF EXISTS platform_company_income_adjustments;
DROP TABLE IF EXISTS platform_company_income_events;
DROP TABLE IF EXISTS platform_company_income;
DROP TABLE IF EXISTS platform_vendor_credit_utilizations;
DROP TABLE IF EXISTS platform_vendor_credits;
DROP TABLE IF EXISTS platform_expense_reversals;
DROP TABLE IF EXISTS platform_payment_corrections;
DROP TABLE IF EXISTS platform_expense_evidence;
DROP TABLE IF EXISTS platform_expense_payments;
DROP TABLE IF EXISTS platform_finance_authorization_events;
DROP TABLE IF EXISTS platform_finance_authorizations;
DROP TABLE IF EXISTS platform_expense_events;
DROP TABLE IF EXISTS platform_company_expenses;
DROP TABLE IF EXISTS platform_recurring_amount_changes;
DROP TABLE IF EXISTS platform_recurring_expense_templates;
DROP TABLE IF EXISTS platform_vendors;
DROP TABLE IF EXISTS platform_staff_compensation_history;
DROP TABLE IF EXISTS platform_budget_events;
DROP TABLE IF EXISTS platform_budget_requests;
DROP TABLE IF EXISTS platform_department_budgets;

DELETE prp FROM platform_role_permissions prp
JOIN platform_permissions p ON p.permission_id = prp.permission_id
WHERE p.permission_key LIKE 'platform.finance.%';

DELETE psp FROM platform_staff_permissions psp
JOIN platform_permissions p ON p.permission_id = psp.permission_id
WHERE p.permission_key LIKE 'platform.finance.%';

DELETE FROM platform_permissions
WHERE permission_key LIKE 'platform.finance.%';

DELETE FROM schema_migrations
WHERE version = '046' AND name = '046_platform_company_finance';
