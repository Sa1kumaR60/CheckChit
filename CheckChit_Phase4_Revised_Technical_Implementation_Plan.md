# CheckChit Command Center — Phase 4 Revised Final Technical Implementation Plan

**Status:** Planning only — not approved for implementation  
**Revision date:** 29 December 2026  
**Migration proposed:** `046_platform_company_finance.sql`  
**Schema target:** 13 core tables + 12 supporting tables = **25 new tables** (implemented in `046_platform_company_finance.sql`)  
**Permissions:** 7 existing proposed Finance permissions; no new permission keys  

> This document is a revised technical plan only. It does not authorise package installation, source-code changes, migration creation, schema changes, database changes, deployment, or activation. Migration `042` must remain untouched and unapplied. Phases 1–3 and their existing migrations remain unchanged.

---

## 1. Purpose, scope and non-negotiable boundaries

Phase 4 adds an internal Company Finance Management System to the CheckChit Command Center. It is intended to track company cash receipts, actual cash payments, approved expense commitments, budgets, approvals, refunds, bank reversals, vendor credits, and reconciliation. It is **not** a full accounting package and does not replace the Company's CA/accounting software.

The Company is intended to be a Private Limited Company. The planned financial year is April–March, subject to confirmation by the Company's CA and legal advisers.

### 1.1 In scope

- Company-wide and department monthly budgets.
- Department expense requests, company-wide expenses and approval routing.
- Approved commitments, partial payments and actual cash outflows.
- Staff salary, staff fees, project/milestone fees and effective-dated compensation history.
- Central Finance payment processing across departments, subject to employee-specific authorisation and limits.
- Subscription and other operating income records, separately from capital contributions.
- Subscription-income reconciliation, discrepancies, vendor refunds, bank reversals and vendor credit notes.
- Private evidence uploads, authenticated downloads and watermarked PDF/XLSX exports.
- Risk alerts and an immutable audit trail.

### 1.2 Explicitly out of scope

- Double-entry statutory books, statutory financial statements, GST/TDS/PF/ESI calculations, statutory payroll, tax filing, or CA functions.
- Direct bank integration, bank mandates, payment initiation, or a claim that Command Center permissions grant bank-transfer authority.
- Changes to the consumer CheckChit application, organiser subscription pricing/checkout, chit calculations, installments, member payments, auctions, payouts, commissions, membership rules, or customer financial workflows.
- Access to customer chit financial data, including member balances, wallet data, installments, auctions, bids, payout records, settlement accounts, or chit values.

### 1.3 Existing product and database boundaries

- The consumer application and Command Center remain separate applications.
- Finance endpoints remain under `/api/platform/finance/*` and use corporate DTOs and corporate table names.
- Finance queries must not access customer chit finance tables such as `payments`, `auctions`, `bids`, `fixed_chit_payouts`, `admin_settlement_accounts`, `installment_payment_transactions`, `payout_disbursement_transactions`, or `chits.chit_value`.
- Subscription data may be read from `group_subscriptions` and `subscription_changes` only to identify genuine company revenue. This is read-only and must not alter the consumer subscription workflow.
- The subscription checkout currently returns HTTP 503 because a live gateway is not configured. No live subscription income may be presumed.
- Migration `042` remains intentionally unapplied. Migration `046` must not cause the migration runner to apply or repair `042` automatically.
- Preserve the existing Phase 1, 2 and 3 implementation, migrations `043`, `044` and `045`, and all unrelated uncommitted work.

---

## 2. Approved business rules carried into this revision

### 2.1 Budget model

- Budgets are monthly, with `period_key = 'YYYY-MM'` and financial year `YYYY-YY`.
- The Owner creates and approves company-wide and department budgets. There are no automatically seeded budget allocations and no automatic transfer of unused balances between months.
- Annual and quarterly views are calculated by aggregating monthly records; they are not separate spending buckets.
- Company-wide budgets are separate from department budgets. No automatic transfers between them.
- A company-wide budget is used for genuinely shared expenses such as domain, hosting and shared software. Such expenses are not automatically charged to Technology.
- For a given month, the database must prevent more than one company-wide budget and more than one budget for a given department. The Owner must still explicitly create a budget; the constraint does not create budget rows for months that have not been opened.
- Department delegated limits are shared across all managers in that department.
- A manager has no delegated spending authority unless an active department budget and positive per-expense and monthly delegated limits exist.
- Managers may approve only non-salary operational/vendor expenses within the per-expense limit, shared monthly limit and available budget.
- Company-wide allocations, company-wide spending approvals, all salary/compensation approvals, above-limit expenses and budget increases are Owner-only.
- A department expense that exceeds available budget cannot be approved until the Owner first approves a budget increase with a mandatory reason. The expense then follows its normal approval route.
- Budget availability counts paid spending plus outstanding approved commitments without double-counting. A partial payment moves value from committed to paid; it does not increase total budget consumption.
- An approved December expense paid in January remains committed against the December budget. The actual cash outflow is reported in January. The payment must not consume January's budget a second time.
- One pending `INITIAL` budget request is allowed per scope/department/month. The requester may revise that request with revision history. A new initial request is allowed only after the prior one is rejected or cancelled.

### 2.2 Expenses and payments

- Approved-but-unpaid expenses are commitments, not actual cash expenditure.
- Partial payments are supported. The sum of effective payment records cannot exceed the approved expense amount.
- Expense status progresses `UNPAID` → `PARTIALLY_PAID` → `PAID`.
- Cancelling an approved unpaid expense requires a reason, preserves the record, releases the commitment and restores the relevant budget. It does not create a refund or payment transaction.
- A paid expense cannot be cancelled. Use the relevant vendor-refund or bank-reversal workflow.
- Every payment record requires amount, actual payment date, method, bank transaction/reference number, and receipt or transaction evidence. A short note is optional.
- Finance employees may record payments for all departments, but payment processing access does not grant expense approval authority.
- The same authorised Finance employee who made the real-world transfer may record that payment in Command Center, subject to their Command Center authorisation and cumulative per-expense limit. Actual bank authority remains separate.
- Owner receives every payment notification. The relevant Department Manager is notified only for expenses in that manager's department.

### 2.3 Salary, compensation and privacy

- Individual salary expenses are separate from staff fees and project/milestone fees.
- One salary expense per employee per salary month. Project/milestone fees are separate and must be uniquely identified by project/milestone.
- Partial salary/fee payments are supported.
- Compensation history is effective-dated and append-only in business meaning. A new Owner-approved compensation change closes the prior effective period and creates a new history row; periods must not overlap.
- Owner has full compensation visibility.
- Managers see only aggregate salary/fee spend for their department, not employee-level salary details.
- Authorised Finance employees see only the employee name, exact approved amount, salary period and payment status needed to process the payment. They do not see annual CTC, compensation history or individual hourly rates.
- Legacy staff with missing compensation fields must not have compensation values invented or backfilled from assumptions.

### 2.4 Income and reconciliation

- `OPERATING_REVENUE` and `CAPITAL_INFLOW` remain distinct.
- Operating revenue sources are organiser subscriptions and other operating income. Capital contributions are not revenue.
- A subscription is realised income only when supported by genuine confirmed payment evidence. Initiated, failed, simulated, test, approved-only or ambiguous records are not realised income.
- Exclude `SIMULATED:` and `REGRESSION_FIXTURE:` provider references.
- Historical subscription upgrades must not be inferred as separate receipts when the source record has been updated in place and no distinct payment evidence exists. Ambiguous records become discrepancies.
- Gross subscription revenue and actual net bank settlement are recorded separately. Gateway fees are separate expenses. Unmatched amounts become discrepancies.
- Vendor cash refunds, vendor credit notes, bank reversals and cancellation of unpaid expenses are distinct events.
- Refunds/reversals link to the original expense/payment. The original expense/payment is retained; no duplicate refund, over-refund or over-reversal is allowed.
- Finance employees may investigate discrepancies and propose a resolution with evidence. Owner approves or rejects the proposal.

### 2.5 Approval, authorisation and governance

- No employee approves their own expense, budget request, payment correction, refund or bank-reversal request.
- An Owner-submitted expense requires approval by a second distinct active `PLATFORM_OWNER`. If only one active Owner exists, the request is blocked until a second independent Owner is available.
- An Owner remains subject to audit even though no configured payment-processing limit applies to Owner payment processing.
- Finance processing limits are Command Center controls, not bank-transfer limits.
- Finance employee limits apply cumulatively per expense per Finance employee. Splitting one expense into smaller instalments must not bypass the limit. Another appropriately authorised Finance employee or the Owner may process the remainder.
- Multiple central Finance employees may process payments across all departments. Only separately authorised users may initiate refund/reversal requests; payment-processing permission alone is insufficient for reversal initiation.
- On Finance employee suspension or deactivation, immediately revoke Finance processing authority and sessions, preserve history, reassign pending Finance tasks and notify the Owner.
- Financial records and supporting evidence have an eight-year minimum retention target, subject to CA/legal confirmation. No routine deletion is permitted before the retention period.

---

## 3. Revision summary: six corrections integrated

| Correction | Revised design | Table-count impact |
|---|---|---:|
| Payment corrections | Explicit data-entry correction workflow, separate from vendor cash refunds and bank reversals; original payment never overwritten; correction approval cannot represent a new transfer. | 0 new tables |
| Budget uniqueness | Database unique key covers company-wide and department scope/month; scope consistency checks prevent NULL/invalid department scope. | 0 new tables |
| Recurring expense idempotency | Unique template + scheduled occurrence key on generated expense; row locking plus unique constraint protects concurrent/retried generation. | 0 new tables |
| Evidence security | Quarantine-first upload, size and signature validation, malware scanning, clean-only authenticated download and no public storage URL/path. | 0 new tables; extra columns/statuses |
| Finance authorisation lifecycle | Keep one unique authorisation row per staff member; update that row and write each change to both `platform_finance_authorization_events` (typed `ENUM`, FK-constrained, before/after JSON snapshots, dedicated append-only triggers) and `platform_audit_logs` in the same transaction. | +1 supporting table (`platform_finance_authorization_events`) |
| Risk alert lifecycle | Add `RESOLVED` with mandatory reason, resolver and timestamp; acknowledgement is a separate state. | 0 new tables |

The implemented schema is **25 tables** (`13` core + `12` supporting). Adding `platform_finance_authorization_events` provides a dedicated foreign-keyed (`fk_pfae_auth`, `fk_pfae_staff`), typed `ENUM('GRANTED', 'LIMIT_UPDATED', 'SUSPENDED', 'REACTIVATED', 'REVOKED')` ledger with structured `before_json`/`after_json` snapshots and dedicated append-only triggers (`trg_pfae_no_update`, `trg_pfae_no_delete`), enabling direct authorization-history queries in `GET /api/platform/finance/authorizations` without scanning global `platform_audit_logs`, while still writing transactionally to `platform_audit_logs`.

---

## 4. Dependencies and infrastructure additions

### 4.1 Reporting dependencies

- Add `pdfkit` and `exceljs` to the backend only after separate implementation approval.
- Use them for watermarked PDF and XLSX reports.
- Do not install packages during this planning stage.

### 4.2 Evidence storage and malware scanning

- Store evidence under a private directory such as `backend/storage/finance_evidence/`, never under public `/uploads` or a static web root.
- Use `multer` with streaming/strict limits. Proposed initial technical limits for review: **10 MB per file** and **25 MB per request**. These are proposed defaults, not previously approved business policy.
- Initial allowed evidence formats: PDF, JPEG and PNG. The client-supplied MIME type and filename extension are untrusted.
- Verify the actual file signature/magic bytes against the allowed format, reject mismatches, reject empty files and reject unsupported formats.
- Generate a cryptographically random storage filename. Keep the original filename only as display metadata after sanitisation; never use it as a path.
- Compute SHA-256 and persist the digest and storage metadata.
- Upload first into a quarantine location. The file is not downloadable or usable as approved evidence until malware scanning completes and returns clean.
- Integrate with a malware-scanning adapter, preferably a managed ClamAV/`clamd` service if available in the deployment environment. Scanner unavailability, timeout, unknown result or positive detection must fail closed: retain the file in quarantine or reject it; never mark it clean by default.
- Persist scan state (`PENDING_SCAN`, `CLEAN`, `QUARANTINED`, `REJECTED`), scan time and scanner/version metadata. Only `CLEAN` evidence can be downloaded or satisfy payment/evidence requirements.
- Serve files only through authenticated `GET /api/platform/finance/evidence/:evidenceId`. Every download rechecks the caller's current permissions, department scope, entity relationship and clean scan status. Do not return a filesystem path, storage key, direct file URL or public object-storage URL.
- Log evidence upload, scan result, download and denial events without logging file contents or secrets.

### 4.3 Customer isolation

- Finance DTOs use corporate names such as `expense_payment_id`, `payment_reference` and `invoice_reference`.
- Finance SQL must be reviewed to prove no reads from customer chit finance tables or customer financial columns.
- Subscription sync is a narrowly scoped read-only exception for `group_subscriptions` and `subscription_changes`; do not join to customer instalment, payout, auction or settlement data.

---

## 5. Migration `046` schema — 25 tables

The following is the target logical schema. Exact SQL types, indexes, foreign keys, constraints, generated columns and trigger definitions must be validated against the deployed MySQL version before implementation. The migration must fail closed if required generated-column or enforced `CHECK`-constraint behaviour is unsupported.

### A. Core tables — 13

#### 1. `platform_department_budgets`

Purpose: monthly company-wide and department budget records.

Key fields: `budget_id` PK; `scope_type` (`COMPANY_WIDE`, `DEPARTMENT`); nullable `department_id` FK to `platform_departments`; `fiscal_year` CHAR(7); `period_key` CHAR(7) (`YYYY-MM`); `allocated_amount_inr`; `delegated_limit_per_expense_inr`; `delegated_monthly_limit_inr`; `committed_amount_inr`; `paid_amount_inr`; `status` (`ACTIVE`, `CLOSED`); `approved_by_staff_id`; timestamps.

Required constraints:
- Stored generated `department_id_key = COALESCE(department_id, 0)`.
- `UNIQUE(scope_type, department_id_key, period_key)`.
- `CHECK`: `COMPANY_WIDE` requires `department_id IS NULL`; `DEPARTMENT` requires a non-NULL valid department.
- Non-negative monetary values; `committed_amount_inr + paid_amount_inr <= allocated_amount_inr`.
- Validate `period_key` and `fiscal_year` consistently using April–March fiscal-year rules.
- The unique key provides at-most-one row for each applicable scope/month even under concurrent inserts. It does not auto-create missing budgets.

#### 2. `platform_budget_requests`

Key fields: `budget_request_id` PK; unique `request_code`; scope/department; nullable `budget_id`; `period_key`; `request_type` (`INITIAL`, `INCREASE`); requested allocation and delegated limits; justification; revision count; requester; status (`PENDING_OWNER`, `APPROVED`, `REJECTED`, `CANCELLED`); decision actor/note/time.

Required constraints:
- Generated stored `active_initial_key`: a deterministic key containing scope, canonical department key and period only when `request_type='INITIAL' AND status='PENDING_OWNER'`; otherwise NULL.
- Unique index on `active_initial_key` enforces one pending initial request per applicable scope/month. Company-wide scope must use the same canonical zero department key as the budget table.
- Revisions update the pending request with a revision event; they do not create additional pending initial requests.
- A rejected/cancelled initial request releases the key so a new request can be created.

#### 3. `platform_budget_events` — append-only

Records budget creation, increases, request revisions, limit changes, commitments, payments, commitment releases, reversal credits and closure. Add appropriate actor, related budget/request/expense/payment references, amount delta, period, reason and timestamp. `BEFORE UPDATE` and `BEFORE DELETE` triggers reject mutation/deletion.

#### 4. `platform_staff_compensation_history`

Key fields: `comp_id` PK; `staff_id` FK; basis (`MONTHLY`, `ANNUAL_CTC`, `HOURLY`, `PER_PROJECT`); amount; `effective_from`; `effective_to`; source (`HIRED_CANDIDATE`, `OWNER_DIRECT_APPROVAL`, `OWNER_REVISION`); approving Owner; approval note; timestamps.

Required constraints:
- Prevent overlapping effective periods for the same staff member in the service transaction, with appropriate row locking.
- An update trigger permits only the one-time closure of an open row's `effective_to`; all other fields remain identical. Deletion is forbidden.
- A newly approved compensation change closes the prior open period and inserts a new row in one transaction.
- Do not infer values for legacy staff whose compensation fields are NULL.

#### 5. `platform_vendors`

Key fields: `vendor_id` PK; unique vendor code; name; category; optional contact email and tax identifier; status (`ACTIVE`, `INACTIVE`); creator and timestamps. Do not expose vendor tax/contact data to roles that do not need it.

#### 6. `platform_company_expenses`

Key fields: `expense_id` PK; unique expense code; scope (`COMPANY_WIDE`, `DEPARTMENT`); nullable department; budget FK; `incurred_period_key`; category (`STAFF_SALARY`, `STAFF_FEE`, `PROJECT_MILESTONE_FEE`, `WEBSITE_DOMAIN_HOSTING`, `MAINTENANCE_INFRA`, `VENDOR_PAYMENT`, `OPERATIONAL`, `OTHER`); optional vendor/staff/compensation references; `salary_period_key`; optional resubmission link; optional recurring template; submitter; title/description; amount; `paid_total_inr`; invoice reference; evidence exception reason; incurred date; approval status (`PENDING_MANAGER`, `PENDING_OWNER`, `PENDING_INDEPENDENT_OWNER`, `APPROVED`, `REJECTED`, `CANCELLED`); approval scope; approver/note/time; payment status (`UNPAID`, `PARTIALLY_PAID`, `PAID`, `CANCELLED`).

New recurring-idempotency fields:
- Nullable `scheduled_occurrence_key` identifying the scheduled occurrence. Use canonical values such as `YYYY-MM`, `YYYY-Q1`…`YYYY-Q4`, or `YYYY`, according to the template frequency.
- `UNIQUE(recurring_template_id, scheduled_occurrence_key)`. Both fields are NULL for ordinary non-recurring expenses; generated expenses must set both. Add a scope check requiring the two fields to be either both NULL or both non-NULL. This database constraint is the final duplicate guard.

Other constraints:
- `UNIQUE(target_staff_id, salary_period_key)` using canonical salary/project identifiers, to prevent duplicate salary-period and project/milestone fee records.
- `CHECK(paid_total_inr >= 0 AND paid_total_inr <= amount_inr)`.
- Scope consistency: company-wide expense has no department; department expense has a valid department.
- Resubmissions link to a prior rejected expense; preserve the original rejected row and its decision history.
- The expense retains its original budget period even when payments occur in later months.

#### 7. `platform_expense_events` — append-only

Records submission, approval routing, approval/rejection, resubmission, commitment, payment, payment-data correction, cancellation, refund/reversal, credit-note utilisation and lifecycle changes. Add actor, event type, before/after values where appropriate, reason, related IDs and timestamp. Updates/deletes are forbidden.

#### 8. `platform_expense_reversals` — append-only business records

Key fields: `reversal_id` PK; unique reversal code; kind (`VENDOR_CASH_REFUND`, `BANK_REVERSAL`); expense FK; optional original `expense_payment_id`; amount; unique external/reference number where applicable; mandatory reason; initiator; status (`PENDING_APPROVAL`, `APPROVED`, `REJECTED`); approver; actual occurred date; decision time; evidence references; timestamps.

Required constraints/workflow:
- Final approval is Owner-only. If a Finance employee initiates, an Owner approves. If an Owner initiates, a second distinct active Owner must approve.
- Lock the original expense/payment and existing approved reversal rows before checking cumulative limits.
- Prevent duplicate references and cumulative approved refunds/reversals above the eligible original payment/expense amount.
- Vendor cash refund and bank reversal must be separately typed and separately reported.
- Original expense and payment rows are retained.

#### 9. `platform_company_income`

Key fields: `income_id` PK; unique income code; class (`OPERATING_REVENUE`, `CAPITAL_INFLOW`); source (`ORGANIZER_SUBSCRIPTION`, `OTHER_OPERATING`, `CAPITAL_CONTRIBUTION`); nullable unique source payment reference; fiscal year/period; gross amount; gateway fee; net settlement; adjusted refund; status (`INITIATED`, `CONFIRMED`, `FAILED`, `REFUNDED`, `SIMULATED_EXCLUDED`); `is_realised`; reconciliation status (`UNRECONCILED`, `RECONCILED`, `DISCREPANCY`); recorder; received time.

Required constraints/workflow:
- Realised revenue requires verified confirmed payment evidence and a valid source reference, not merely an approved subscription change.
- Capital inflow is excluded from operating revenue totals.
- Keep gross, fee and net settlement amounts distinct.
- Refund/reversal adjustments are linked and append-only; do not overwrite the original income record.

#### 10. `platform_company_income_events` — append-only

Records income sync, confirmation, exclusion, reconciliation status and other income lifecycle events. Updates/deletes are forbidden.

#### 11. `platform_company_income_adjustments` — append-only

Records linked refund/reversal adjustments with amount, type, source reference, evidence, actor and timestamp. Prevent duplicate source adjustment references and over-adjustments.

#### 12. `platform_finance_reconciliation_runs`

Key fields: run ID/UUID; date range; counts synced/matched/discrepant; operator; timestamp. Enforce idempotency for repeated source sync runs and retain run history.

#### 13. `platform_finance_discrepancies`

Key fields: discrepancy ID; run FK; optional income FK; type/details; proposed resolution; proposer; status (`OPEN`, `PROPOSED`, `RESOLVED`, `REJECTED`); decision actor/note/time; evidence references. Finance employee proposes with reason/evidence; Owner decides. Preserve proposal and decision history.

### B. Supporting tables — 12

#### 14. `platform_finance_authorizations`

One current authorisation row per staff member:
- `auth_id` PK; `staff_id` UNIQUE FK; `processing_limit_inr`; `can_initiate_reversals`; status (`ACTIVE`, `SUSPENDED`, `REVOKED`); authorising Owner; status-change actor/time/reason; last revocation metadata; timestamps.
- Do not insert a second row when an employee is suspended, revoked or reactivated. Update the existing row under `SELECT ... FOR UPDATE`.
- Limit changes, suspension, revocation and reactivation require Owner authority, mandatory reason and password/MFA reconfirmation.
- Every change writes atomically to `platform_finance_authorization_events` (table 14b / 25th table) and `platform_audit_logs` in the same database transaction.

#### 14b. `platform_finance_authorization_events` — append-only

Dedicated immutable lifecycle ledger for Finance processor authorizations (`event_id` PK, `event_uuid` UNIQUE, `auth_id` FK, `staff_id` FK, `actor_staff_id` FK, `event_type` ENUM `GRANTED`/`LIMIT_UPDATED`/`SUSPENDED`/`REACTIVATED`/`REVOKED`, `before_json`, `after_json`, `reason`, `created_at`), protected by `trg_pfae_no_update` and `trg_pfae_no_delete`.

#### 15. `platform_expense_payments` — immutable original payment records

Key fields: payment ID/code; expense FK; amount; actual payment date; method; unique payment reference; optional note; processor staff ID; creation time.

- Preserve original entered values permanently. Do not edit or delete the original transaction row.
- A minimal `is_corrected` indicator may be set once for display/audit convenience, but it must not replace the original data or be used as the corrected value.
- The effective payment projection is the original row plus the latest approved correction record, if one exists. All reports must make corrected values traceable to both records.
- Actual bank transfers are not initiated by this table or endpoint.

#### 16. `platform_payment_corrections`

Explicitly represents **data-entry corrections only**. It is not a refund or bank reversal.

Key fields: correction ID; payment FK; sequence number; optional link to preceding correction; correction type; proposed corrected amount/date/reference; mandatory reason; requester; status (`PENDING_OWNER`, `APPROVED`, `REJECTED`); Owner decision actor/note/time; evidence references; timestamps.

Required constraints/workflow:
- Permit only one pending correction request per payment at a time, enforced by a generated active-pending key and unique index.
- Allow a later correction request only after the previous request reaches a terminal decision; link it to the prior approved correction so the audit chain is preserved.
- Freeze correction contents after decision. Preserve rejected requests and reasons.
- Approval updates the effective reporting projection and recalculates payment/expense aggregates transactionally. It does **not** create another payment row, initiate a transfer, create a refund, create a bank reversal, or create a cash receipt.
- Corrected effective total must remain within the approved expense amount. If evidence indicates an actual excess transfer or a real cash return, use the relevant reversal/refund workflow instead.
- An amount/date/reference correction must include evidence sufficient to show the corrected value describes the same existing transaction.

#### 17. `platform_expense_evidence`

Key fields: evidence ID; entity type (`EXPENSE`, `PAYMENT`, `PAYMENT_CORRECTION`, `REVERSAL`, `DISCREPANCY`); entity ID; sanitised original filename; validated MIME; file size; opaque random storage key; SHA-256; uploader; scan state (`PENDING_SCAN`, `CLEAN`, `QUARANTINED`, `REJECTED`); scanner/version and scan timestamp; creation time.

- Evidence metadata is immutable except for the controlled monotonic scan-state transition and required scan metadata.
- Delete is forbidden through ordinary application paths. Retention/archive is controlled under the eight-year policy and legal hold.
- A file in `PENDING_SCAN`, `QUARANTINED` or `REJECTED` state cannot satisfy approval/payment evidence requirements and cannot be downloaded.

#### 18. `platform_vendor_credits`

Tracks non-cash vendor credit notes: vendor, original expense, credit amount, utilised amount, remaining amount, reason and creator. A vendor credit is not cash income and must not appear as a bank receipt.

#### 19. `platform_vendor_credit_utilizations` — append-only

Tracks each application of a credit note against a future vendor invoice/expense. Lock the credit row and target expense during utilisation; prevent over-utilisation and duplicate application.

#### 20. `platform_recurring_expense_templates`

Key fields: template ID/code; scope/department; optional vendor; category; title; expected amount; frequency (`MONTHLY`, `QUARTERLY`, `ANNUAL`); next run date; active flag; creator and timestamps.

- A template produces a draft only. Each draft follows normal evidence, approval and payment workflows; there is no auto-approval or auto-payment.
- Template scope must agree with its department/company-wide configuration.
- The scheduled occurrence key must be calculated deterministically from the template frequency and scheduled due date.

#### 21. `platform_recurring_amount_changes`

Records old/new amount, mandatory reason, requester and Owner/authorised approver decision. A change applies only to future generated drafts after approval. Existing expenses and previously generated drafts remain unchanged.

#### 22. `platform_finance_export_logs` — append-only

Records exporter staff ID/name, timestamp, report type, format (`PDF`, `XLSX`), filters, watermark and export ID. Updates/deletes forbidden. Do not store sensitive report contents in the log.

#### 23. `platform_finance_alert_rules`

Owner-configurable risk rules, including high-value payments, repeated payment attempts/corrections, refund/reversal initiation, budget increases, duplicate references, processing-limit thresholds, unusual export patterns and reconciliation discrepancies. Store thresholds, counts, enabled state and update actor/time.

#### 24. `platform_finance_risk_alerts`

Key fields: alert ID/code; unique deterministic `source_event_key`; rule key; severity (`MEDIUM`, `HIGH`, `CRITICAL`); entity type/ID; summary; status (`OPEN`, `ACKNOWLEDGED`, `RESOLVED`); acknowledged actor/time; resolved actor/time/reason; creation/update timestamps.

Required lifecycle:
- `OPEN` may become `ACKNOWLEDGED` or `RESOLVED`.
- `ACKNOWLEDGED` may become `RESOLVED`.
- Acknowledgement is receipt/ownership only; it does not close the alert.
- Resolution requires a non-empty reason (minimum length enforced by service), resolving employee and timestamp.
- Resolved alerts are terminal and cannot be silently reopened. A new occurrence creates a new alert with a new `source_event_key`, linked to the prior alert/entity where appropriate. Enforce status/metadata consistency: resolved rows require resolver, timestamp and reason; unresolved rows cannot carry resolution metadata.
- Repeated evaluation of the same source event must not create duplicate alerts; use a deterministic `source_event_key` with a unique constraint/index. A new event, even for the same entity/rule, receives a new key.

---

## 6. Payment correction, refund and reversal workflows

These are three separate workflows and must remain separate in the database, service layer, UI and reports.

### 6.1 Data-entry correction — existing transfer, wrong Command Center record

1. Finance employee identifies a data-entry mistake in the recorded amount, actual payment date or transaction reference.
2. Employee submits a correction request against the existing `expense_payment_id`, with a mandatory reason and evidence showing the actual original transfer.
3. System locks the payment, expense and pending correction slot; only one pending correction per payment is allowed.
4. Owner gives final approval. If the requester is an Owner, a second distinct active Owner must approve. The requester cannot approve their own correction.
5. On approval, system writes an immutable decision/event and updates the effective payment projection. Original payment values remain unchanged.
6. Recalculate expense paid total, payment status and relevant budget committed/paid split in the same transaction. Cash-flow reporting uses the corrected date; the expense remains charged to its original budget period.
7. No new payment record or bank movement is created. No refund or reversal record is created.
8. If the evidence instead shows a genuine extra transfer, returned payment or vendor refund, reject the data correction path and use the separate relevant workflow.

### 6.2 Vendor cash refund — vendor returns money

1. Owner or a Finance employee with `can_initiate_reversals=1` submits a refund request linked to the original expense/payment.
2. Record amount, actual receipt date, payment/reference and mandatory reason/evidence.
3. A different authorised person approves. Lock original expense/payment and prior approved refund totals.
4. Reject duplicates and any cumulative refund greater than the eligible original amount.
5. On approval, retain the original expense/payment and create the append-only refund record. Restore the applicable current-period budget according to the approved budget policy.
6. Record the incoming cash recovery separately from operating revenue. Do not classify a vendor refund as subscription revenue or ordinary new operating revenue.

### 6.3 Bank reversal — bank returns/reverses the outgoing transfer

1. Initiator submits a bank-reversal request linked to the original payment, with bank evidence, reference, amount, actual date and reason.
2. Independent authorised approver decides; self-approval is prohibited.
3. Lock source payment/expense and prior approved reversals; prevent duplicate/over-reversal.
4. Preserve the original payment. On approval, record the reversal and restore the current-period budget amount as defined by the finance ledger.
5. Reopen the corresponding expense amount as unpaid/partially paid only when the expense remains valid and payable. Do not automatically create a replacement payment.
6. A later re-payment is a new payment record with its own evidence and reference.

### 6.4 Vendor credit note — non-cash credit

- Record the credit separately and link it to the original vendor expense.
- Do not record cash income or bank receipt.
- Apply the credit to a future vendor invoice through append-only utilization records; lock the credit and target expense and prevent over-utilisation.

### 6.5 Cancellation of approved unpaid expense

- Requires reason and approval under the applicable approval route.
- Releases the unpaid commitment and restores budget availability.
- Does not create payment, refund, bank reversal or income records.
- Paid expenses cannot use this cancellation path.

---

## 7. Concurrency and transactional integrity requirements

All checks that govern money, commitments, limits or idempotency must be protected by database transactions and row-level locks. UI checks are advisory only.

- **Budget approval/increase:** lock the target budget row and applicable pending request. Recalculate available allocation using committed + paid values; write budget and event updates atomically.
- **Expense approval:** lock budget and expense rows. Recalculate available budget and shared delegated department limit before approval.
- **Payment processing:** lock the expense row and the Finance authorisation row; verify status is ACTIVE; calculate the processor's cumulative effective payment total for that expense; verify the per-expense employee limit and remaining expense amount; insert payment, update aggregate totals and budget split, and write audit/events in one transaction.
- **Employee payment cap:** use the same lock ordering for concurrent attempts. Splitting payments must not bypass cumulative per-expense per-employee cap. A race must resolve to one accepted action or a clear rejection, never an over-limit result.
- **Payment correction:** lock payment, expense, correction chain and related budget row; validate effective corrected totals and recalculate aggregates before commit.
- **Refund/bank reversal:** lock original payment/expense and approved reversal totals; validate remaining refundable/reversible amount before insertion/approval.
- **Vendor credit:** lock credit and target expense; validate remaining credit before utilization.
- **Recurring draft generation:** lock template row, derive deterministic scheduled occurrence key, insert draft; rely on unique `(recurring_template_id, scheduled_occurrence_key)` as the final concurrency guard. A duplicate-key retry returns the existing draft rather than generating another.
- **Finance authorisation changes:** lock the single authorisation row; update status/limit/version and insert structured immutable audit record in the same transaction. Payment processing rechecks current authorisation under lock, so stale sessions cannot process after suspension/revocation.
- **Risk alert generation:** use unique source-event/idempotency key so repeated background scans or retries do not create duplicate alerts.

Use one documented lock acquisition order across services to reduce deadlocks. Deadlock retries must be bounded and idempotent; never blindly retry an action that may already have committed.

---

## 8. Finance permissions and access scope — 7 permissions, unchanged

1. `platform.finance.read` — View authorised dashboard and records. Owner: company-wide. Department Manager: own department, with aggregate salary/fee data only. Finance employee: central processing/reconciliation views and only the salary fields required for payment.
2. `platform.finance.expense.submit` — Submit expenses, corrected resubmissions and recurring draft requests.
3. `platform.finance.expense.approve_delegated` — Department Manager approval only for own-department, non-salary operational/vendor expenses within delegated per-expense and shared monthly limits.
4. `platform.finance.payment.process` — Record approved payments and submit data-entry correction requests. Actual processing is additionally gated by an ACTIVE `platform_finance_authorizations` row and the cumulative per-expense limit. Refund/bank-reversal initiation additionally requires `can_initiate_reversals=1`; this permission alone is not sufficient.
5. `platform.finance.reconcile` — Investigate subscription/income discrepancies and submit evidence-backed resolution proposals. Owner makes final decisions.
6. `platform.finance.export` — Generate role- and scope-limited watermarked PDF/XLSX exports.
7. `platform.finance.manage` — Owner-only management: budgets and budget approvals; company-wide/above-limit/salary approvals; compensation history; Finance employee authorisations and limits; alert rules; final discrepancy, payment-correction and reversal approvals.

No new permission key is required for the six corrections. They are enforced through existing permission gates, explicit authorisation attributes, workflow ownership and database constraints.

---

## 9. Backend services, routes and lifecycle integration

### 9.1 Services

- `backend/services/platform/financeEvidenceService.js` — private uploads, quarantine, MIME/signature checks, file-size enforcement, SHA-256, scanner adapter, scan-state transitions and authenticated evidence download.
- `backend/services/platform/financeBudgetService.js` — company-wide and department budgets, unique-scope creation, initial/increase requests, revisions, approvals, row locking, availability and delegated limits.
- `backend/services/platform/financeExpenseService.js` — expense submission, approvals, resubmissions, commitments, cancellations, partial payments, salary/fee records, compensation history integration, vendor credits, refunds and bank reversals.
- `backend/services/platform/financePaymentCorrectionService.js` — explicit data-entry correction requests, independent approval, immutable correction chain, effective-payment projection and aggregate recalculation. It must never call bank/payment transfer APIs or create reversal rows.
- `backend/services/platform/financeAuthorizationService.js` — unique authorisation-row lifecycle, limit changes, suspension/revocation/reactivation, row locks, versioning and transactional `recordPlatformAudit` writes.
- `backend/services/platform/financeIncomeService.js` — read-only subscription sync, genuine-payment filtering, income classification, settlement/fee reconciliation and discrepancy proposals.
- `backend/services/platform/financeRecurringExpenseService.js` — deterministic schedule key, template locking, idempotent draft generation, amount-change approval and future-only application.
- `backend/services/platform/financeExportService.js` — PDF/XLSX generation, scope enforcement, confidential watermark, export log and `recordPlatformAudit` integration.
- `backend/services/platform/financeAlertsService.js` — Owner-configurable rule evaluation, idempotent alert creation, acknowledgement, resolution and Owner notifications.
- Existing `backend/services/platform/staffLifecycleService.js` — immediately deactivate Finance authorisation and revoke relevant sessions during emergency suspension/deactivation; reassign pending Finance tasks; preserve audit history; do not block required exit/suspension completion.

### 9.2 Authentication and route integration

- Add the seven Finance permissions through existing `platformAuth.js` permission computation and explicit DENY rules.
- Keep all routes under `/api/platform/finance/*`.
- Apply platform authentication, CSRF protection, role/scope enforcement and sensitive-confirmation rate limits to budget approvals, expenses, payment processing, corrections, refunds/reversals, authorisation changes, reconciliation and exports.
- Validate request bodies server-side; never trust front-end totals, dates, payment status, permission claims or file MIME headers.
- Ensure the current Finance authorisation is rechecked at action time, not only at login.

### 9.3 Audit requirements

Use existing immutable `platform_audit_logs` and the Finance event tables. Include actor, subject/entity, action, outcome, reason, timestamp and before/after values where applicable. Do not log passwords, session tokens, full document contents or unnecessary personal data. Audit writes for critical state changes must be in the same transaction as the state change.

---

## 10. Command Center UI plan

Update `command_center/src/platformApi.js`, `App.jsx` and `Layout.jsx`; add Finance navigation only for authorised roles.

- `/finance` — consolidated dashboard: confirmed income, paid actual expenses, outstanding approved commitments, available company-wide and department budgets, pending approvals, pending payment processing, refunds/bank reversals, reconciliation discrepancies and monthly income-vs-expenditure trends. Salary details remain restricted.
- `/finance/budgets` — monthly company-wide and department budgets, initial requests, revisions, increases, commitments, paid totals and approval history. Owner can create/manage; Managers see only their own department scope.
- `/finance/expenses` — expense submission/review, supporting evidence, status, partial payment history, resubmissions, cancellations, payment corrections and refund/reversal workflows with separate labels and actions.
- `/finance/income` — genuine confirmed operating income, capital inflows separately, subscription sync, gross/fee/net settlement, discrepancies and resolution proposals.
- `/finance/settings` — authorised Finance employee limits/status/reversal initiation, compensation history (Owner-only details), recurring templates/amount changes, alert thresholds/rules and risk alerts. Do not expose full compensation history to Finance employees or Managers.
- Risk alert interface must display `OPEN`, `ACKNOWLEDGED` and `RESOLVED` distinctly. Acknowledge and Resolve must be separate actions; Resolve requires a reason.
- Payment correction UI must say **Correct recorded payment data** and clearly state that it does not transfer, refund or reverse money.
- Vendor refund and bank reversal must be separate actions with distinct evidence requirements and status labels.
- Evidence preview/download is enabled only after scan status is `CLEAN` and a fresh server-side access check succeeds.

Dashboard date filters: current month, previous month, current FY, previous FY and custom range; department filter only for authorised scopes.

---

## 11. Export, evidence retention and record lifecycle

- PDF and XLSX outputs are watermarked with exporter identity and timestamp.
- Log exporter, timestamp, report type, format, filters and watermark in `platform_finance_export_logs`; apply role/scope restrictions before generating the file.
- Owner can export all company data. Authorised Finance employees can export reports required for payment/reconciliation. Department Managers can export only their department budgets/expenses and aggregate salary/fee amounts. Other roles cannot export Finance reports.
- Financial records and evidence must be retained for at least eight years, subject to CA/legal confirmation.
- Implement controlled archive and legal-hold support. No routine deletion before the retention deadline. Deletion after the deadline is allowed only where legally permitted and after Owner/CA policy approval; preserve required audit metadata.
- Define encryption at rest, backup protection, restore testing, key rotation and storage access monitoring before production use. These are deployment controls, not assumptions that private folder placement alone is sufficient.

---

## 12. Implementation sequence — only after explicit approval

### Stage 0 — Read-only preflight

- Reconfirm the current branch, uncommitted work, migration state, DB schema state and installed package versions.
- Confirm migrations `043`, `044`, `045` are present as expected; confirm `042` remains unapplied and is not invoked.
- Confirm actual MySQL version and enforced `CHECK`/generated-column behaviour.
- Confirm `platform_audit_logs` is immutable and its writer can participate in the same transaction as authorisation changes.
- Confirm malware scanner availability, quarantine location, file-size limits, storage encryption and backup policy.
- No changes during this stage.

### Stage 1 — Dependencies and Migration 046

After separate approval:
- Install `pdfkit` and `exceljs`.
- Configure the malware-scanning adapter and private evidence directories. Do not weaken fail-closed behaviour when scanner is absent.
- Create `backend/migrations/046_platform_company_finance.sql`, rollback script, migration runner and schema synchronisation updates.
- Create the 25 tables (13 core + 12 supporting), foreign keys, generated columns, unique indexes, check constraints and append-only triggers.
- Validate apply, idempotency, rollback and reapply on a disposable clone only. Rollback must not run against a populated/active Finance database without explicit backup and separate approval.
- Update `backend/schema.sql` and `verify_schema_sync.js` only as part of the approved migration work.

### Stage 2 — Backend services and lifecycle

Implement the services in Section 9, including transactional locking, correction/refund/reversal separation, recurring idempotency, secure evidence scanning, immutable audit and Finance authorisation revocation on staff lifecycle events.

### Stage 3 — Controllers and routes

Add Finance controllers/routes, schemas, DTOs and access checks. Verify no query can expose customer chit financial information.

### Stage 4 — Command Center UI

Add Finance pages and navigation, role-specific views, correction/refund/reversal distinctions, scan status, risk alert lifecycle and scoped exports.

### Stage 5 — Testing and regression

Run Finance integration tests, concurrency tests, Command Center E2E flows, MySQL regression suite, KYC regression suite, lint and production build. Use an isolated scratch database. Do not activate Finance in the live local DB until a separate activation approval is given.

### Stage 6 — Local activation and later production review

Local Migration 046 activation requires separate explicit approval after the tests pass. Production deployment, live bank operations, payment provider integration and statutory accounting configuration require separate review and approvals. No step is authorised by this plan alone.

---

## 13. Acceptance tests

The previous plan referred to 32 acceptance tests without including the referenced test section. This revision replaces that incomplete reference with the following explicit acceptance suite. Implement at least these tests; add edge cases discovered during implementation.

### Budgets and expense approvals

1. One company-wide budget can be created for a month; a second insert for the same month is rejected by the database unique constraint.
2. One department budget can be created for a department/month; a duplicate is rejected.
3. Concurrent requests attempting to create the same company-wide or department budget result in exactly one row.
4. Scope consistency rejects company-wide rows with a department and department rows without a valid department.
5. Period/fiscal-year validation correctly handles March/April boundary and rejects mismatched fiscal years.
6. Only one pending initial budget request exists for the same scope/month; concurrent requests cannot create duplicates.
7. Revising a pending initial request increments revision history without creating a second request.
8. Rejected/cancelled initial request releases uniqueness so a new request can be submitted.
9. Department shared delegated cap aggregates all managers' approved commitments and paid expenses without double-counting partial payments.
10. Manager approval is denied when no active budget or positive delegated limits exist.
11. Company-wide budget allocation, increase and expense approval are Owner-only.
12. Expense above available budget is blocked until an Owner-approved budget increase with mandatory reason is recorded.
13. Owner cannot approve their own expense; second distinct active Owner is required. With only one active Owner, workflow remains blocked.
14. Manager cannot approve own expense and cannot approve salary or staff compensation expenses.
15. Manager views show only department aggregate salary/fee values, not individual amounts or compensation history.
16. Duplicate salary expense for the same employee/month is rejected; project milestone fees use their own unique reference.
17. Cancelling an approved unpaid expense releases commitment and preserves history without creating a refund/payment transaction.
18. Paid expense cancellation is blocked and directs the user to the relevant reversal/refund workflow.

### Payments and employee processing limits

19. Partial payments update expense status and move budget value from committed to paid without double-counting.
20. A payment that would make effective paid total exceed the approved expense amount is rejected.
21. Duplicate payment references are rejected, including concurrent attempts.
22. Payment creation requires amount, actual date, method, reference and clean supporting evidence.
23. Finance employee can record payment for any department only with an ACTIVE authorisation and applicable permission.
24. Finance employee cannot approve an expense merely because they can process its payment.
25. Employee-specific cumulative per-expense limit is enforced across multiple instalments; splitting payments cannot bypass the limit.
26. Two concurrent payment attempts by the same employee cannot jointly exceed their per-expense limit.
27. Concurrent Finance employees processing the same expense cannot cause expense total or budget paid/committed amounts to exceed valid limits.
28. Suspended/revoked Finance authorisation blocks new payment processing even if the staff session remains open.
29. Owner payment processing is not constrained by a configured employee limit but remains audited.

### Payment corrections — distinct from real cash movements

30. Payment correction request requires a reason and evidence and cannot be approved by its requester.
31. Only one pending correction per payment is allowed, including under concurrent requests.
32. Approved correction changes the effective recorded payment projection while preserving original payment values and correction history.
33. Approving a correction does not insert a new payment record, initiate a bank transfer, create a vendor refund, create a bank reversal or create cash income.
34. Correction amount/date changes recalculate expense paid totals, payment status and budget split atomically; cash-flow period reflects corrected date while original budget period remains unchanged.
35. Corrected effective total above approved expense amount is rejected or routed to discrepancy handling; it is not silently accepted.
36. A later correction links to the preceding approved correction; prior correction records remain unchanged.
37. If evidence shows an actual cash refund or bank transfer reversal, data-entry correction path is rejected and the appropriate separate workflow is required.

### Refunds, bank reversals and vendor credits

38. Vendor cash refund requires a separate request, evidence and independent approval; original payment remains preserved.
39. Partial and full vendor refunds are accepted only up to the eligible original amount; over-refunds and duplicate references are rejected.
40. Bank reversal is recorded separately from vendor refund; approval preserves the original payment and reopens only the valid outstanding expense amount.
41. Cumulative bank reversals cannot exceed the eligible original payment; concurrent duplicate/reversal attempts are safely rejected.
42. Vendor credit note is non-cash, excluded from income/cash receipt totals, and cannot be utilised beyond its remaining amount.
43. Cancellation of an unpaid expense creates no payment, refund or reversal record.

### Recurring expense idempotency

44. One recurring template/scheduled occurrence can generate only one expense draft.
45. Concurrent scheduled jobs generating the same occurrence return the same draft or a duplicate-safe result; they do not create two drafts.
46. Retrying a failed job or rerunning a completed job is idempotent because the database unique key is authoritative.
47. Quarterly and annual templates produce deterministic occurrence keys and do not collide with monthly occurrences.
48. Template amount change requires approval and reason; only future generated drafts use the new amount, while existing drafts/expenses remain unchanged.

### Evidence security

49. A file with spoofed MIME type or mismatched signature is rejected.
50. Files above configured per-file or per-request limits are rejected before persistent storage.
51. Files remain unavailable while scan state is pending; infected/unknown scan results remain quarantined/rejected.
52. Scanner outage, timeout or error fails closed and never marks evidence clean.
53. Only clean evidence can be downloaded; every download rechecks authentication, permission, department scope and entity relationship.
54. API responses never reveal local filesystem paths, storage keys or public file URLs.
55. Storage filenames are random and do not contain user-controlled path components; evidence hash and scan result are retained.

### Finance authorisation lifecycle and audit

56. Creating authorisation for a staff member creates one row; subsequent suspension/revocation/reactivation/limit changes update that same unique row.
57. Suspension, revocation, reactivation and limit changes each create structured immutable audit history with before/after values, actor, subject, reason and timestamp.
58. Authorisation update and audit write commit atomically; if audit insertion fails, the authorisation change rolls back.
59. Concurrent limit changes and payment attempts use row locks/version checks; stale authorisation cannot bypass a new lower limit or suspension.
60. Staff exit/emergency suspension immediately blocks Finance processing, revokes sessions as required, reassigns pending Finance work and preserves historical records.

### Risk alerts, reconciliation, exports and regression

61. Alert can move from OPEN to ACKNOWLEDGED; acknowledgement does not set resolved fields or close the alert.
62. Alert can move from OPEN or ACKNOWLEDGED to RESOLVED only with resolving actor, timestamp and mandatory reason.
63. Resolved alert is terminal; a later occurrence creates a new linked alert rather than silently reopening the old one.
64. Repeated evaluation of the same source event creates one alert due to the idempotency key.
65. Risk rules generate alerts for configured high-value payments, repeated attempts/corrections, refund/reversal initiation, budget increases, duplicate references, limit events, unusual exports and reconciliation discrepancies.
66. Subscription sync excludes initiated, failed, simulated, regression-fixture, approved-only and ambiguous multi-upgrade records from realised income.
67. Repeated subscription sync is idempotent; genuine confirmed payments and linked refund adjustments are not duplicated.
68. Gross subscription revenue, gateway fee and net settlement reconcile separately; unmatched amounts create discrepancies.
69. Capital contribution is reported separately and excluded from operating revenue.
70. Finance employee may propose reconciliation resolution with evidence; only Owner can make the final decision.
71. Export is role/department scoped, watermarked, logged and audited; unauthorized export is denied.
72. Manager export excludes individual salary/compensation details; Finance employee export excludes annual CTC and compensation history.
73. Evidence and Finance records are retained under the eight-year minimum policy and cannot be deleted through ordinary application routes.
74. Finance API integration tests prove no customer chit finance tables/columns are queried or exposed.
75. Existing Phase 1–3 tests and workflows remain unchanged and pass, including department, staff lifecycle, leave, attendance and work-time regression suites.
76. Full regression passes: MySQL tests, KYC tests, Command Center E2E, backend lint/tests and frontend lint/build.

---

## 14. Remaining technical risks and decisions to confirm before implementation

1. **CA/legal confirmation:** Confirm financial-year treatment, statutory recordkeeping and retention/deletion rules with the Company's CA/legal adviser. The eight-year retention target is the approved planning baseline but must be validated.
2. **Payment provider is not live:** The current subscription checkout returns 503 and existing subscription source tables were reported empty in the read-only assessment. Revenue sync can be implemented, but no real subscription income exists until the gateway is integrated and genuine confirmations are received.
3. **Malware scanner availability:** The deployment environment must provide a functioning scanner endpoint/service and operational monitoring. Until configured and tested, evidence uploads must remain quarantined or be disabled; fail-open is prohibited.
4. **Evidence limits:** 10 MB/file and 25 MB/request are proposed initial technical defaults for review, not prior business decisions. Confirm or adjust before implementation.
5. **Storage protection:** Confirm encryption at rest, backup encryption, restore tests, key ownership/rotation and retention archive strategy.
6. **Finance authorisation history:** Verify `recordPlatformAudit` can write through the same DB transaction connection and that `platform_audit_logs` preserves the required structured before/after payload. If not, stop and propose a dedicated audit-history table as a documented schema revision; do not weaken the requirement.
7. **Initial Finance staffing:** Finance & Administration department currently has no manager assigned in the assessed local state. Owner must appoint the manager and authorise Finance employees before delegated or central processing can be used.
8. **Second Owner constraint:** Owner-submitted expenses require a second distinct active Owner. If the company has only one active Owner, those approvals remain blocked until the governance prerequisite is met.
9. **Initial thresholds and limits:** Owner must configure employee processing limits, reversal-initiation flags and risk alert thresholds. No unapproved monetary thresholds should be hard-coded.
10. **Legacy compensation data:** Existing staff records may have NULL compensation fields and no historical compensation table. Populate history only from verified Owner-approved source documents; do not infer past salary values.
11. **Budget amounts:** Initial company-wide and department allocations have not been specified. The system should allow Owner-created budgets without inventing allocations.
12. **MySQL capability:** Confirm version-specific support for stored generated columns, enforced `CHECK` constraints, triggers and required locking semantics before writing Migration 046.
13. **Bank operations:** The Command Center records and governs company finance activity but does not establish bank authority or initiate transfers. Bank mandate/access control remains a separate company/banking process.

---

## 15. Approval boundary and current status

This revised plan is complete for review only. It does **not** approve or perform any implementation work.

Until explicit approval is given:
- Do not install `pdfkit`, `exceljs` or any other package.
- Do not edit backend/frontend source files, `package.json`, migration files or `schema.sql`.
- Do not create Migration `046` or run any migration.
- Do not change any local, shared or production database.
- Do not touch Migration `042`.
- Do not alter Phases 1–3 or consumer CheckChit workflows.

**Next gate:** Owner reviews this revised plan and explicitly approves or requests further changes. Implementation, local Migration 046 activation and production deployment each remain separate approval gates.
