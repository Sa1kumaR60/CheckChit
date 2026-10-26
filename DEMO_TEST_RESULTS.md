# Family demo verification — 15 October 2026

Verified the current Desktop checkout and the public app served from it.

## Passed

- Frontend lint, production build, and Git whitespace checks.
- Three isolated checks covering demo database/storage isolation, fictional KYC identities, and calendar due dates including leap years.
- Twenty-five concurrent registrations, logins, distinct demo verifications, authenticated live connections, invitation acceptance, installments, and bids using genuine HTTP and a disposable MySQL database.
- Replacing a bid retains one bid per member. All enrolled members can read the shared bid board.
- Closing an auction creates one winner payout. Repeated closure and late bids are rejected. Wallet balances plus reserves match all simulated deposits exactly.
- A repeated installment cannot debit twice. Twenty bid requests racing auction closure cannot change the closed result or duplicate settlement.
- Real Chrome interactions at Android and iPhone screen sizes: self-registration, login, demo KYC, authenticated photo upload and persistence after reload, wallet access, offline explanation and recovery, and resuming a valid sign-in on app launch.
- Separate member and organizer browsers see a submitted bid automatically and reconnect after going offline.
- Public ngrok HTTPS verification: organizer login, authenticated WSS connection, valid app manifest and service worker. The manifest includes credentials so ngrok's welcome cookie is respected.
- Event startup helper started the actual server, keep-awake process, and ngrok tunnel. The sharing page and QR code were generated locally.

The full rehearsal used temporary databases named `chit_demo_test_...`. They and their temporary storage were removed, including an abandoned database from an earlier interrupted run. The persistent family demo uses `chit_demo_family`; the ordinary application database was not used for these tests.

## Human rehearsal still needed

The user has one physical phone available for the first installation check. Native Android and iPhone installation are not certified by screen-size emulation. Confirm installation and launch on the available phone, then repeat on the other platform when available.

Screenshot evidence is in `.artifacts/demo-browser`. Event instructions, simulation limits, and startup/backup steps are in `FAMILY_DEMO.md`.
