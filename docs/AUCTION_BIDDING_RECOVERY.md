# Auction bidding on the restored application

This stage changes auctions only. Fixed groups retain their original wizard,
payout, commission and reserve services. No family-demo baseline was imported.

- Group creation fixes the method to highest rupee discount and derives the
  opening minimum from the commission rate. No admin-configurable discount cap.
  A discount cannot exceed the entire chit value. Production bid acceptance still
  requires the existing configured live discount policy.
- Every bid is a whole-rupee amount at least the current bid plus the increment
  fixed at auction start. Increment need not divide the bid. The current leader
  cannot raise their own bid or withdraw. Transactions serialize conflicting bids.
- Members with dues may bid, subject to existing KYC checks. Previous winners
  cannot bid again. Exit is permanent for that month's bidding only.
- The admin starts and normally closes auctions. Group timers are snapshotted at
  start (defaults 5-minute disconnect wait, 5-minute stability, 3-minute final
  window). Heartbeat alone does not resume manual control. A new bid during either
  automatic phase restarts stability. Server timers run even with no browser open.
- No-bid auctions wait for action rather than inventing a winner. Cancellation
  records the admin's reason. When all challengers exit, an existing leader wins.
  In the final month a sole eligible member skips bidding at the commission minimum.
- Auctions start in monthly order, in their own month, on or before the 15th.
  The test calendar cannot advance with a new auction running, or cross a month
  with an unreleased new payout. It does not create auctions automatically.
- Closing records winner, discount and prize before offsets. No wallet transfer
  occurs. New payout release, dues offsets, commission and dividends are the next
  stage. New months cannot start until the prior payout is recorded as released.
  Legacy auction records and legacy API handlers remain for old records; the
  new auction screen displays their history without converting their money flow.

Apply `node scripts/run_migration_019.js` from backend. It only adds auction-only
settings/session/bid/exit tables. Run `node scripts/test_fixed_recovery.js` for
isolated MySQL regression checks. No application reset or GitHub push is required.

Automatic timing requires the backend to remain running. Stored deadlines survive
restart; overdue phases are processed when the worker resumes. Auction elapsed
minutes use real time; installment eligibility uses the admin's test calendar.
