# Recovery release review

Review date: 2026-10-26. Branch: `codex/restore-fixed-chit-flow`.

## Scope

The correction restores the original CF1/CF2 application, then integrates ordered
installments, duration bounds, current-month dues, configurable fine blocks,
the daily testing calendar, highest-discount auctions and reviewed payouts.
Fixed payout calculations, member positions and CF2 reserve settlement remain
part of the recovered application. The family demo remains on `phone_demo`.

The proposed friend/member-list workflow and its activation redesign remain
deferred by user request.

## Evidence

- The focused recovery suite passed all 75 checks.
- Frontend lint and production build passed at the browser checkpoint.
- Signed-in browser evidence and excluded cases are documented in
  [RECOVERY_BROWSER_WALKTHROUGH.md](RECOVERY_BROWSER_WALKTHROUGH.md).
- The full backend suite additionally checks security confirmations, session
  revocation, KYC evidence, invitation privacy, notifications and wallet integrity.
  Its obsolete demo-adapter test was updated to the current server-session
  simulator contract, preserving unique fictional identities and the configured
  redirect origin. Application behavior was not changed by that test correction.
- Final full-suite result: 164 total, 163 passed, zero failures, one skipped.
  The standalone avatar-storage MySQL test requires an explicit
  `AVATAR_TEST_MYSQL_PORT` and was not enabled in this run. Its skipped status
  must not be counted as a pass. The runner removed its disposable database.

## Publication boundary

Changes are saved locally. Publication must use the recovered application branch;
it must not replace or merge the family-demo application into the recovered flow.
No application database reset is required. Existing databases need migrations
018 through 021 before serving the integrated installment/auction/payout code.
The local application already received these migrations during recovery.

Simulated wallet settlement and simulated KYC do not establish real bank transfer
or provider readiness. This review does not approve real-money operation.
