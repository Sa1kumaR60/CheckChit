# Monthly auction and installment update

Approved rules are implemented in `backend/services/monthlyRules.js`, `groupFinance.js`, and `auctionFlow.js`. The active auction routes use the new flow; legacy auction service/controller files are not routed.

## Local setup

Run `node scripts/migrate_monthly_rules.js` from backend to apply migration 017 to the two explicitly named local databases. Existing schemas and system configuration are retained. Demo setup also installs the new tables without creating an organizer account by default. Register fresh accounts in the app.

`TEST_CLOCK_ENABLED=true` enables the admin calendar outside production. Each click advances one day for that admin's groups. Auction countdowns always use elapsed server time. Restart the backend after configuration changes.

## Rules

- Highest rupee discount wins. Opening minimum equals full commission. Subsequent bid minimum equals the leader plus the auction's chosen increment. Any amount at or above that minimum is accepted, to paise precision.
- A transaction locks the auction while accepting bids, cancelling bids, withdrawing, declaring a winner or releasing a payout. Withdrawn members cannot return that month or become leader through cancellation. The current leader cannot withdraw or bid against themselves.
- Group timers are copied when each auction starts. Admin heartbeats preserve manual control. After the grace period, a fresh stable-bid countdown precedes the final window. A higher bid resets the countdown. Reconnection requires explicit resume. No bids leaves the auction unresolved.
- Auction closing marks the winner only. Release separately settles that chit’s oldest obligations, then credits the net simulated payout, commission and member discount shares. Member wallets are not debited for payout settlement. Admin funding is debited from available simulated wallet balance; late collections repay the recorded advance first.
- Installments are bounded by duration. Auction installments must be settled oldest first. The current calendar month opens on day 1, subject to the group start date. Full month payments only; partial prize offsets reduce the remaining obligation.
- No fine in the installment's month. The following month uses non-overlapping day ranges covering 1–31. Each range replaces the preceding fine. Later months use the configured fixed fine multiplied by elapsed later months, separately per installment.
- The final eligible member's last-month allocation skips bidding. Fixed groups use their assigned member and normal commission-deducted prize.
- Calendar advances refresh member status and local reminders. Support requests are stored locally; no external support delivery is configured.

## Verification and limitations

`node --test tests/monthlyRules.test.js tests/demo.test.js` checks date, money and simulation rules. `node scripts/test_monthly_integration.js` creates labeled disposable local fixtures and checks concurrent bids/payments, timer phases, withdrawal, cancellation, separate close/release, offsets, fine recovery, final allocation and advance repayment. The approved reset removes these fixtures. Frontend validation uses `npm run lint` and `npm run build`.

Bank payment collection, provider effective-payment timestamps, reversals and bank payouts are not connected to this checkout. Wallet entries are local simulation; production payout release and unverified wallet funding are blocked. A configured statutory discount policy is required for production bidding. This update is not a real-money launch approval.

Reset script: `node scripts/reset_local_application_data.js` previews counts; `--execute` deletes application records from verified loopback `chit_fund` and `chit_demo_family` databases. It preserves `kyc_schema_migrations`, `system_fee_configs`, schemas and credentials. Uploaded documents and old demo login files are cleared separately with checked workspace paths. It does not reset auto-increment identifiers, preventing old tokens from acquiring a newly reused identity.
