# Per-group subscriptions

Initial fee: months × INR 50 + ceil(chit value / 100000) × INR 50.
Changes use the CURRENT group terms: positive month difference × INR 100 plus positive lakh-slab difference × INR 100. Reductions never offset increases, and there are no refunds or retained credits. Members equal months. Changes require owner approval before activation. Original cycles never expire due to delays.

## Setup

Run `node scripts/run_migration_022.js` from backend for the normal database. For the demo database, run `node -e "require('dotenv').config({path:'.env.demo',override:true}); const db=require('./db'); require('./scripts/run_migration_022').migrate(db.promise()).finally(()=>db.end())"`.

Create the owner's ADMIN account, then set PLATFORM_OWNER_USER_ID to that account's database user_id in the server environment. Restart the server. Never automatically grant ownership to the first registrant. Owner reviews appear on the admin dashboard; other admins cannot approve changes.

## Current payment limitation

No gateway has been selected or approved. Live checkout intentionally returns 503, and no live API can set PAID from client input. Invitations and activation require a verified, matching PAID subscription. Migration must run before using these routes. This release cannot accept real payments or complete live paid upgrades yet.

Gateway integration must add server-created immutable orders and amount/currency validation, signed webhooks plus server-side payment lookup, idempotent provider event/reference storage, failed/pending retries, receipts and verified upgrade fulfillment. Verify the group is still a draft and terms match under the group lock when fulfilling an order. Never use a browser success callback alone. Member installments remain separate.

Approved zero-cost changes are consumed transactionally when matching wizard terms are saved. Existing membership restrictions still prevent replacing group terms once members have joined; member reconsent and schedule regeneration for that case are not yet implemented. Live positive changes cannot apply until a gateway payment is verified.

## Isolated local subscription rehearsal

Test checkout is available only when all these conditions hold:

- `NODE_ENV` is `development` or `test`.
- `SUBSCRIPTION_TEST_PAYMENTS=true` is explicitly set.
- The database host is loopback (`localhost`, `127.0.0.1`, or `::1`).
- The database name matches `chit_test_<timestamp>_<8 hex characters>` or `chit_mobile_<timestamp>_<8 hex characters>`, and `SELECT DATABASE()` matches that exact configured name.

The application and family-demo databases are excluded. Never rename an application database to enable simulation.

The organizer requests `POST /api/subscriptions/:chitId/test-orders`. The server saves a quote from the current group terms and supplies its order ID, amount, currency and `SIMULATED` mode. Confirmation uses `POST /api/subscriptions/:chitId/test-orders/:orderId/confirm` with `acknowledgement: "SIMULATED_PAYMENT"`. This does not debit or credit any wallet, contact a gateway, or collect real money.

Confirmation locks the group and order together, rejects changed terms, stores a `SIMULATED:` reference and records one audit event. Retrying the same confirmation returns its prior receipt. The platform owner cannot simulate another organizer's subscription. A simulated subscription is rejected when the server is outside the isolated test configuration.

For a positive change, the organizer first requests the terms and the platform owner approves them. The organizer can then create a test order with `changeId`. Saving the exact approved wizard terms consumes the matching paid test order transactionally; retries do not add the fee again. A paid, unapplied change cannot be replaced with another request. Accepted members still prevent changing the group's terms.

The combined MySQL runner applies migrations 022 and 023 to a newly created scratch database and removes it in its cleanup path. Legacy regression fixtures use visibly tagged references, only in disposable test databases; they do not enable the test checkout endpoints for the family demo.

To rehearse simulated subscription payments in the web browser without touching `chit_fund`, run `npm run browser:local` from `backend/`. It creates an isolated `chit_test_<timestamp>_<8 hex>` database (tracked in `.artifacts/browser-local.json`), applies schema and migrations, seeds local `MOCK`-verified test accounts (`9000000000` admin and `9000000001`..`9000000005` members, password `LocalTest2026!`), starts the isolated backend on `http://127.0.0.1:5103` with `SUBSCRIPTION_TEST_PAYMENTS=true`, and launches Vite on `http://localhost:5175` proxying `/api` to that isolated backend. Use `npm run browser:local -- --reset` to start with a fresh scratch database or `npm run browser:local -- --cleanup` to drop the scratch database and remove the state file.
