# Auction payout recovery checkpoint

This document records the auction payout stage. Fixed-payout integration was
subsequently completed in [FIXED_PAYOUT_DEDUCTIONS.md](FIXED_PAYOUT_DEDUCTIONS.md),
and the signed-in walkthrough is recorded in
[RECOVERY_BROWSER_WALKTHROUGH.md](RECOVERY_BROWSER_WALKTHROUGH.md).

This stage integrates payout release for the restored application's new auction
sessions. CF1/CF2 payout calculations, commission handling and reserves remain
unchanged. The later fixed-payout checkpoint applies the same deductions/funding
policy while preserving the original configured payout calculations.

The organizing admin reviews the figures, then confirms their password to release
a simulated wallet payout. Production release is blocked because live transfer
services are not configured. Declaring a winner does not release funds.

- Prize is value minus the winning discount. Commission comes from the discount.
- The remaining discount is split to the paise among contributing members other
  than the winner and admin, including previous winners and members with dues.
- The prize settles the winner's oldest principal then fine, through the current
  month, in this group only. Existing winner wallet funds are never debited by
  payout release. A separate deduction ledger preserves partial obligations.
- Later installment payments debit only the remaining principal/fine. A settled
  payment contains the full obligation, so pool accounting counts deductions once.
- The admin's available wallet funds any shortfall; held funds cannot be spent.
  Advances are recorded and repaid from later available group collections.
- All deductions, funding, credits and release markers commit together. Locks
  prevent duplicate payouts; changed preview figures require another review.
- Final payout does not complete a group with unpaid installments or unrepaid
  funding. Collections remain open, still bounded by the original duration.

Migration 020 only creates payout_deductions and payout_funding. It does not reset
records. The combined scratch-MySQL suite covers duplicate requests, partial
deductions, later fines, advance repayment, held funds, authorization, stale
previews, transaction rollback after credits, and final settlement. Existing
fixed payout/reserve regressions remain in that same suite.

Frontend lint and production build passed. The signed-in browser walkthrough
was subsequently completed; its scope and limitations are in the linked report.
No GitHub push, master update, phone-demo change or database reset is part of this
checkpoint.
