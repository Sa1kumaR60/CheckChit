# Original website recovery baseline

Recorded 2026-10-21 on `codex/restore-fixed-chit-flow`.

The active backend (`backend/index.js`) and frontend restore the original full
application from saved Git snapshot `e3800be`. All 202 eligible backend/frontend
source files match that snapshot, ignoring line ending differences. Environment
files, uploads, storage, and application records were not restored or reset.

This checkpoint preserves CF1/CF2 creation, positions, commissions, fixed payouts,
and reserve settlement. It is not the completed combined auction upgrade.
The previous auction implementation remains preserved at `8f2ac8a` on
`codex/auction-logic-update`; additional files from it remain in this checkout,
but its replacement auction/payment/test-calendar flow is not integrated into
the restored application. Older auction-update documentation describes that
previous implementation, not the active recovery baseline.

Validation: `node scripts/test_fixed_recovery.js` in backend runs 44 checks in a
fresh disposable local test database and removes only that test database.
Frontend validation uses `npm run lint` and `npm run build` in new_react.
These checks do not establish live payment-provider or production readiness.

Next stages, each requiring its own verification:

1. Save this restored baseline locally and review the original user flow.
2. Correct installment ordering, duration bounds, and dues.
3. Integrate fine rules and the test calendar.
4. Integrate approved auction rules and automatic completion.
5. Integrate payout deductions, commission, and dividend allocation.
6. Review fixed and auction flows together before publishing the correction.

The proposed member list and full-membership start restriction are deferred at
the user's request. The family demo stays separate on `phone_demo`. This
checkpoint does not push to GitHub or change master or phone_demo.
