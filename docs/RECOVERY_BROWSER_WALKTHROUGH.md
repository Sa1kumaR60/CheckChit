# Recovery browser walkthrough

Completed with disposable local accounts and simulated wallets. CF1 was exercised in normal Chrome admin/member tabs; CF2, auction settlement and the next-day checks continued in the built-in browser after Chrome disconnected.

## Verified results

- CF1: configured payout 900, installment deduction 900, remaining payment 100. Paying the remainder cleared dues and completed the group. Commission remained 100.
- CF2: full configured prize 1,000, deduction 1,000, remaining payment 200. Paying 200 cleared the 1,200 installment. Deferred reserve commission remained separate; dashboard identifies final settlement as pending.
- Auction: 3,000 value, 4% commission, opening minimum 120 and increment 100. A member with dues bid 600; next minimum became 700 and the leading bidder could not bid again.
- Manual closing declared the winner without paying them. Reviewed release deducted 1,000 from the 2,400 prize, credited 1,400, allocated commission 120 and dividends 240 each to the other two members, with 2,000 admin funding.
- The unpaid nonwinner received their dividend. Advancing the calendar from October 15 to October 16 produced 1,100 due (1,000 principal plus 100 fine). The cleared winner still had zero dues and no future installment available.
- Separate signed-in admin/member sessions remained isolated.

## Corrections from the walkthrough

Dashboard dues now come from installment obligations even before a monthly pool exists. Partial payout deductions count toward settled collections. Payment history distinguishes wallet payments from payout deductions, and payment notifications report the actual wallet debit. Running auctions appear on member dashboards; auction history reflects the current status. Fine deadlines and paid-penalty labels are explicit.

## Validation and limits

The combined recovery suite passed all 75 checks, including transaction rollback, duplicate release protection, ordered installments, fine blocks, auction takeover timers, fixed payout calculations and CF2 reserve closure. Frontend lint, production build and diff checks passed.

The browser walkthrough did not wait through the full automatic auction timer sequence or complete CF2 end-of-duration closure; those paths were covered by automated checks. No bank transfers, real KYC verification or live payment-provider verification occurred. Application and family-demo data were not reset. This is a local recovery checkpoint, not a production-readiness certification.

Reproduce with `node backend/scripts/browser_rehearsal.js` after building the frontend. Run from the backend directory if the environment requires it. The script prints its disposable database name; `--resume NAME` reopens it and `--cleanup NAME` removes only a validated rehearsal database. Stop its server before cleanup. Screenshots are kept locally under `.artifacts/browser-walkthrough/`.
