# Local release preparation

Updated 2026-10-27, after recovery PR #2 was merged into master (`82f7b45`).
The follow-up safeguards are on `codex/complete-recovery-safeguards`.

## Completed locally

- Fixed and auction activation require all contributing members to have joined.
  Pending invitations and inactive accounts do not count. Fixed groups also need
  one accepted member in every payout position, matching their membership record.
- Validation runs under the group lock shared with invitation acceptance. Failed
  activation leaves the group waiting. Already-active incomplete auction groups
  cannot start a new auction. Existing records are not reset or silently changed.
- Group details show joined/required counts and provide refresh and activation.
  The creation wizard can save the group and open member management while waiting.
  This uses the existing verified invitation flow; no friend-list feature was added.
- Full backend checks: 171 passed, zero failed, zero skipped. The avatar MySQL
  checks now run in their own disposable database in the combined suite.
- Dedicated HTTP/KYC checks: all 21 passed, including attempted activation before
  and after actual invitation acceptance. Frontend lint and build passed.
- The read-only `npm run check:release` reports the local recovery schema present,
  payment provider absent and live KYC unconfigured. It prints no credentials or
  member records. This checks required columns, not every production constraint.
  `npm run check:release -- --require-live` deliberately fails until live operation
  is implemented and verified; a local schema pass is not launch approval.

## Browser evidence

Disposable users, fictional KYC and simulated wallets only:

1. Auction group showed 2/3 accepted members and disabled activation. The final
   member claimed their invitation in a separate signed-in tab; refresh showed
   3/3 and activation succeeded. Fixed group activation preserved its ₹900 payout
   after ₹100 commission on the ₹1,000 sample.
2. A ₹600 bid was placed in a ₹3,000 group. Leaving the admin auction screen stopped
   its heartbeat. The real worker elapsed through the configured one-minute
   reconnect, one-minute stability and one-minute final windows without modifying
   deadlines or invoking a close endpoint. The member screen showed FINAL and
   then COMPLETED/CLOSED with ₹2,400 prize, payout still pending. Default 5/5/3
   settings and explicit resume/reset paths remain covered by automated tests.
3. CF2 ₹1,000 prize offset ₹1,000 of a ₹1,200 installment. The member paid the
   remaining ₹200 through the screen; dues became zero and wallet balance ₹99,800.
   Closure was blocked on October 15. The admin advanced each day individually to
   October 31, reviewed settlement and confirmed their password. The group closed,
   with ₹50 deferred commission and ₹150 surplus transferred to the admin wallet.

Local screenshots: `.artifacts/safeguards/automatic-auction.png` and
`.artifacts/safeguards/cf2-closed.png`. These are ignored verification artifacts.
The rehearsal server was stopped and its disposable database removed on October
27. The real application database was not reset.

## GitHub protection completed

On October 27, a classic protection rule was saved for `master`: pull requests,
successful `validate` checks from GitHub Actions, branches up to date, resolved
conversations, and enforcement for administrators. Force pushes and deletion are
disabled. GitHub's branch API confirmed `protected: true`, with the `validate`
check enforced for everyone. No mandatory second-person approval was added because
no separate reviewer has been identified. This does not provide independent human
review. Evidence: `.artifacts/safeguards/master-protected.png`.

## Deployment sequence once hosting exists

1. Select the target host/database and record the deployed commit and configuration.
   Keep family-demo services and data separate from the main application.
2. Take a consistent database backup and private file/object-storage backup. Store
   backups encrypted with restricted access. Restore them into a separate staging
   environment and verify balances, memberships, files and transaction counts.
3. Install locked dependencies and build the frontend. Apply any missing foundation
   migrations, then scripts `run_migration_018.js` through `run_migration_021.js` in
   order from `backend`. Rehearse on the restored copy first. Do not run a reset or
   demo seed script against the application database.
4. Run `npm run check:release` against the target. Missing columns block rollout.
   Migrations 018–021 are additive and leave historical records intact. They do
   not run automatically at application startup.
5. Validate HTTPS, restricted database access, private uploads, production secrets,
   provider callbacks, monitoring, backups and restart behavior. Configure
   `BIND_HOST` appropriately for the host; rehearsal explicitly binds to loopback.
6. Run signed-in fixed and auction flows against staging, including concurrent
   requests, repeated callbacks and failed transfers. Only then schedule deployment.
7. For rollback, stop writes and restore the previous tested application build.
   Do not drop new accounting tables or restore an old database over new financial
   transactions. Reconcile any post-deployment transactions before database recovery.

No hosting has been selected, no production backup/restore has been certified,
and no deployment was performed in this follow-up.

## External work still required

- Payment provider: choose an approved integration and sandbox access, then build
  verified funding/payout callbacks, idempotency, reconciliation and failure recovery.
  The requested exception for a bank debit before the fine deadline needs trusted
  provider evidence and remains unimplemented. Screenshots/member claims alone
  must not change financial records. Simulated payouts remain blocked in production.
- KYC: obtain provider access through the secure configuration process, complete
  sandbox evidence tests, then controlled live verification. Simulation is not KYC.
- Production: complete the operational and regulatory review before enabling money.
  No provider contract, account, spending commitment or legal approval is implied.
- Independent review: identify a second reviewer before requiring their approval.
  The protected pull-request and automated-check workflow is already enabled.
