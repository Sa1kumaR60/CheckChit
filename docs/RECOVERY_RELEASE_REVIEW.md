# Recovery release review

Review date: 2026-10-26. Branch: `codex/restore-fixed-chit-flow`.

PR #2 was subsequently merged into master as `82f7b45`. The historical results
below describe that release. Follow-up membership safeguards, completed browser
checks and current external prerequisites are recorded in
[LOCAL_RELEASE_PREPARATION.md](LOCAL_RELEASE_PREPARATION.md).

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

## Master conflict resolution

Integrated master commit `50f15d2` into the recovery branch for PR #2. Master
remains unchanged until the pull request is approved and merged.

Compared all 34 conflicted paths with master and the restored `e3800be`
baseline. Eight core financial/controller files on master were byte-identical
to that baseline. For the other files, reviewed the overlapping changes by
domain: verified KYC and fixed-chit logic remain, with the later privacy,
avatar lifecycle, invitation history, password confirmation, daily calendar,
ordered installments and reviewed auction/fixed payouts retained. Master's
validation workflow, KYC setup documentation and environment examples were
also retained. A duplicate payment-validation block introduced by the automatic
merge was removed because the stricter oldest-first validation already exists.

The restored dedicated KYC HTTP test now uses the current contract: invitation
acceptance retries remain successful without duplicate memberships, cancelled
invitations stay in history, sensitive payouts require password confirmation and
a fresh preview, and test months follow the configured payout/settlement dates.
These are disposable fixture/test updates; no application rules were weakened.

Post-resolution validation: 163 backend checks passed, zero failed, one optional
avatar-MySQL check skipped; all 21 dedicated KYC integration checks passed;
frontend lint and production build passed. The application source otherwise
matches the previously verified recovery checkpoint.
