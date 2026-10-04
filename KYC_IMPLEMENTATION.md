# DigiLocker-only KYC

Both admins and members must share Aadhaar identity evidence and an issued PAN document.
The account's display name remains editable; the verified legal name comes from the evidence.
There is no admin approval, rejection, document-review or override workflow.

## Development setup

1. Install backend and frontend dependencies with `npm ci` in each directory.
2. Configure the local MySQL settings in `backend/.env`.
3. Run `npm run migrate:kyc` from `backend`. Migration 014 preserves history, requires existing
   accounts to verify again, and records its completion so rerunning it does not revoke new verifications.
   Run this script rather than executing the migration SQL directly: the runner checks existing columns.
4. For development, use `KYC_PROVIDER=MOCK`, `KYC_LIVE_ENABLED=false`, and
   `FRONTEND_URL=http://localhost:5173`. The current local configuration selects this mode.
5. Start the backend with `npm start` and the frontend with `npm run dev`.
6. Sign in as an admin or member, open My Profile → KYC, and select **Start local KYC simulation**.
   Choose a fictional identity and outcome, check simulated consent, and share the fictional evidence.

The simulator sends no SMS and collects no real IDs. Its result is always labelled **Simulation passed**.
Simulation enables development eligibility only; the legacy `users.verification_status` stays `PENDING`.
Production and staging configurations cannot use the simulator. A production instance with missing
or inactive live credentials denies verification and eligibility.

## Verification and invitations

- Five-minute sessions; at most five new sessions per account per ten minutes.
- Restarting invalidates the previous attempt, including in-flight provider work.
- Browser state tokens are stored only as SHA256 digests. Authorization codes are consumed once.
  Completed callbacks can be repeated by the same authenticated user without another provider exchange.
- Session expiry, cancellation, provider failure and document mismatch remain unverified and can be retried.
- Both document names must match after Unicode normalization and token reordering. Ambiguous matches
  are not automatically accepted; the user corrects the source records and retries.
- Server-side HMACs identify Aadhaar reference keys and PANs. No full card numbers, DOB, access tokens,
  XML or document files are persisted by the new flow. Document integrity is checked before parsing.
- Identity claims have unique constraints by identity, document type and environment. One account cannot
  switch to another claimed identity. Simulation and live identities have separate claim namespaces.
- KYC changes, history, identity claims and notifications commit in one transaction.
- Invitation issuance and acceptance lock the group and check the current verification of both parties.
  Only the group's organizer can issue an invitation; only its intended recipient can accept it.
  Empty fixed-chit slots are reserved without invitations. Members must register and verify first.
- The admin can look up an exact registered member phone number or view enrolled member status.
  Responses contain only the member's display identity and verification boolean, with a simulation label
  when applicable. They do not expose government identifiers, failure reasons or documents.
- Bidding is guarded by KYC. This repository currently has no wallet withdrawal endpoint.
- Historical private document files are not deleted by this migration and are no longer served through
  the retired KYC document route. The new flow creates no document files.

## Tests

`npm test` in `backend` runs the policy, document adapter and callback transaction unit tests.
`npm run test:kyc:mysql` creates a fresh local scratch database, installs the schema, tests migration,
verification, duplicates, invitation access and production guards, and drops only that scratch database.
It requires local MySQL credentials with permission to create/drop a scratch database.
The application database is never reset by this test script.

For browser checks, first build `new_react`, then run
`$env:KYC_UI_TEST='true'; npm run test:kyc:mysql` in a backend PowerShell terminal.
This launches a separate headless browser with isolated admin and member contexts.
The combined validation passed 66 unit/accounting tests and 22 MySQL/browser integration checks,
including missing-PAN recovery and verified-only invitations. Frontend build and
lint for the changed frontend files also passed.

Run `npm run test:all:mysql` to validate CF1, CF2 reserve accounting, wizard funding,
KYC policy and migrations together in a scratch database. GitHub Actions runs this
suite, the KYC API suite, the frontend build and changed-screen lint.

KYC uses migration 014 in the combined project. The runner recognizes the standalone
KYC migration's version 8 marker, records version 14, and preserves new verification.
The fixed-chit migration 008 and its runner remain available separately.

`npm run build` in `new_react` builds the frontend. The KYC simulator provides missing Aadhaar,
missing PAN, document mismatch, provider outage and cancellation scenarios. Shared identity A lets
two accounts exercise duplicate detection. These simulated checks do not prove a live integration.

## Live activation

The screenshot supplied during implementation shows terminated access to a service branded
Sandbox. It is not evidence of active DigiLocker requester access. Live mode is disabled.

Use `backend/.env.kyc.example` to configure approved requester access. The direct DigiLocker adapter
requires explicit endpoint URLs, an HTTPS frontend callback, PKCE, both document permissions and a
private, stable `KYC_HASH_PEPPER` of at least 32 characters. It only sends credentials/tokens to the
allowlisted official DigiLocker hosts; aggregator services need their own approved adapter.

Confirm the endpoints/scopes and payload mapping against the specification supplied during partner
onboarding before enabling live mode. The adapter currently expects a stable 64-hex Aadhaar
`reference_key`, account `eaadhaar=Y`, a HMAC-protected `KycRes/UidData` Aadhaar XML payload,
and one active `PANCR` XML certificate issued by `in.gov.pan` / Income Tax Department.
Missing or unsupported evidence fails closed. No placeholder identity is accepted.

Run a controlled pilot with consenting real accounts before deployment. Confirm actual consent,
both document retrievals, same-person matching, stable duplicate identifiers across accounts,
document HMACs, cancellation, outages and invitation checks. Neither live credentials nor a real
provider pilot were available during this implementation.

Official references:
- https://apisetu.gov.in/digilocker
- https://sandbox.api-setu.in/
- https://docs.apisetu.gov.in/document-central/dl-xml-format/Appendix.html
- https://img1.digitallocker.gov.in/assets/img/Digital%20Locker%20Authorized%20Partner%20API%20Specification%20v1.11.pdf
