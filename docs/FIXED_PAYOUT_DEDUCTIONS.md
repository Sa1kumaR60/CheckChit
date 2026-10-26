# Reviewed fixed-chit payouts

Fixed CF1/CF2 payouts now have a review step showing the configured member prize,
oldest-first principal/fine deductions through the current month, net wallet
credit, remaining obligations and required admin funding. Release requires a
fresh preview token and the existing password confirmation. Production transfer
is blocked; these are simulated wallet credits, not bank payouts.

The stored fixed payout amount remains the configured amount. A separate receipt
and deduction ledger explain the difference between it and the wallet credit.
CF1 saved monthly payouts, monthly commission, legacy CF2 separate commission,
and CF2 reserve commission/final closure retain their existing calculations.
Partial deductions reduce member and group dues and are counted once when a later
wallet payment completes that installment. Fines remain calculated separately
for each unpaid installment using the effective admin date.

The admin funds collection shortfalls from available wallet balance (excluding
held funds). Later group receipts repay the recorded advance. A group cannot
complete with an outstanding advance. Reserve commission calculations do not
treat borrowed admin funding as earned reserve. CF2 final review reconciles net
payouts, payments plus deductions, advance debits and repayments before allowing
the final surplus transfer.

The public fixed-payout release endpoint always uses the reviewed flow. The
existing internal helper's unreviewed branch remains for the original regression
fixtures; it is not an alternative public release endpoint. Payout review still
requires the existing full joined membership and assigned recipient checks.
The deferred member-list/activation redesign is not included.

Migration 021 creates three accounting tables and does not reset data. Run
`node scripts/run_migration_021.js` from backend before loading the new code.
The recovery runner applies it twice to verify repeatability in its disposable
database. All 75 recovery checks passed, including new CF1/CF2 deductions,
funding repayment, reserve closure, stale previews, duplicate release races,
held funds, ownership, production blocking and rollback after wallet credits.
Frontend lint and build passed. The signed-in browser walkthrough was subsequently
completed; see [RECOVERY_BROWSER_WALKTHROUGH.md](RECOVERY_BROWSER_WALKTHROUGH.md)
for the verified cases and limits.

This checkpoint is local to codex/restore-fixed-chit-flow. No GitHub push, phone
demo update, database reset or real payout was performed.
