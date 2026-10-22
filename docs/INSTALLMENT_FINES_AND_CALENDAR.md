# Installment fine and calendar update

New groups created in the wizard have configurable blocks totaling 16 late days.
There is no fine through the 15th. Block day 1 is the 16th; a block amount
replaces the preceding amount. Shorter months simply use fewer late days.
From the next calendar month, the configured monthly amount replaces all
block fines and increases by that amount each additional month. Every unpaid
installment is aged independently. Paid installments stop accruing fines.

The initial editable example is 5 days / INR 100, 5 days / INR 200,
6 days / INR 300, and INR 500 per overdue month. These are example defaults,
not hard-coded charges. All three group types use the same fine policy;
CF1/CF2 principal and payout calculations are unchanged. Existing groups
without a policy retain their previous saved percentage terms. Active group
terms cannot be edited through the wizard.

Run `node scripts/run_migration_018.js` from backend for an existing database.
Fresh schema installs include the tables. No application records are deleted.
Set TEST_CLOCK_ENABLED=true for local development. Production ignores this
flag and uses the real India date. Do not enable it on a live-money deployment.

The admin dashboard offers Start testing calendar, then Advance one day.
The initial date is today's India date (or the admin's previously saved test
date). There is no backward move or date-jump endpoint. Concurrent or stale
requests cannot accidentally advance two days. Each admin controls only their
own groups. Crossing a month boundary requires all elapsed monthly payouts
for their active groups to have been recorded. Fixed payouts are checked in
fixed_chit_payouts; the current legacy auction flow transfers money when it
marks an auction COMPLETED. New auction sessions now require an explicit release record; winner declaration
alone does not satisfy this gate.

Payments, dues, fines, fixed-payout month eligibility, reserve settlement date,
reminders, and month-boundary reports use the group's admin date. Calendar
advancement refreshes member status and queues due reminders transactionally.
Security/session expiry, invitation expiry, audit timestamps, bank timestamps,
and auction elapsed-time timers continue using real time. External settlement
and payment-provider delayed-debit handling are not implemented by this step.

Verification runs in a disposable test database using
`node scripts/test_fixed_recovery.js`; frontend uses npm run lint and build.
No GitHub push is part of this step.
