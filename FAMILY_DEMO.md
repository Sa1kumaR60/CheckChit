# Family demo — Smart Chit Fund

The event runs from this laptop. Android and iPhone users open the same HTTPS link, add the app to their home screen, open that installed app, and register themselves.

## Start and share

1. Connect the laptop to power and reliable internet. Keep the lid open.
2. If the ngrok account has not been connected, open **Connect ngrok.cmd**. Copy your authtoken from the ngrok dashboard into its hidden local prompt. Never paste it into chat or a shared file.
3. Open **Start Family Demo.cmd**. It prepares the separate demo database without clearing existing demo records, builds the app, starts the server and tunnel, and keeps the laptop awake while the server runs.
4. The script prints the HTTPS family-app link. Share that link, or open `backend/storage/demo/chit_demo_family/event-share.html` to display the QR code.
5. Your private organizer login is in `backend/storage/demo/chit_demo_family/organizer-login.txt`. Sign in with it on your own phone. Do not share that account or file.

The ngrok free plan may show a Visit Site welcome screen. Members should continue to the site once before installing. The assigned ngrok domain is tied to your account; keep using that same account and domain. A later cloud deployment on a different domain can require reinstalling the home-screen app.

## On each phone

- Android: open the HTTPS link in Chrome → menu → Install app or Add to home screen.
- iPhone: open the HTTPS link in Safari → Share → Add to Home Screen. Enable Open as Web App if shown.
- Open the installed app, choose Register, and create a Member account. Use a demo-only password, not a password reused elsewhere.
- Each new account receives **₹10,000 simulated funds** with a ledger entry. No bank account is charged.
- In Profile → KYC & Verification → Complete Demo Verification, the app creates a distinct fictional identity. No government account or real identity documents are needed.

## Suggested live demonstration

1. Register and verify the participants. Everyone can keep their own phone open.
2. Organizer: create an **AUCTION** chit in the existing creation wizard. Set total members and duration to the actual participating count. For 25 members, an example is chit value ₹6,250, duration 25 months, 25 members, and start date today: ₹250 per installment per member.
3. Configure the monthly rules and invite participants by the phone numbers they registered. Members accept invitations from their dashboard after completing demo verification.
4. Activate the group. Members pay installment **1** from their simulated wallets.
5. Open Auctions, select the group, and open installment 1 after collection. All participants select that group on their own phones.
6. Members submit discount bids. The organizer and other members see changes automatically. Watch the displayed connection status read **Live**.
7. Close the auction. Check the declared winner, winner wallet payout, other paid members' dividends, organizer commission, reserve, transaction histories, report, and notifications.
8. Demonstrate profile photo upload/removal, notification preferences, reminders, and active-session management. Fixed chits retain the current website's existing flow.

Use the actual attendance count when creating the group. A 25-member group needs 25 paid members for full collection; missing payments can prevent opening the auction. The existing partial-collection approval must be reviewed explicitly if used. Monthly schedules remain monthly; creating a new demo group is the simplest way to repeat a session.

## What is simulated

Money, deposits, and KYC are clearly marked as demo. SMS and email providers are not connected: delivery is simulated in the private server log. For member password recovery, the organizer can read the simulated code/link from that private log; it is not exposed to unauthenticated visitors. Organizer recovery uses the private local login record, not public demo reset. There is no real UPI/bank transfer integration in this checkout.

This checkout does not contain the newer chat/communications module that was present during the earlier planning review. The demo packages the features currently present here; it does not restore files from another checkout.

## Stop, restart, and preserve data

- Open **Stop Family Demo.cmd** to stop only the recorded demo processes. Accounts, groups, photos, and transactions remain saved.
- Start again with **Start Family Demo.cmd**, using the same ngrok account. Installed apps reconnect when the server and tunnel return. Reopening the app resumes a still-valid sign-in; expired or revoked sessions require signing in again.
- Stop the demo, then open **Backup Family Demo.cmd**. The private backup under `backend/storage/demo-backups` includes database records, uploaded files, and the demo encryption/signing configuration. Keep the entire backup private.
- Never run `reset_db.js` or migrations against your ordinary database for this demonstration. The demo uses `chit_demo_family`; the ordinary application database and its files are separate.
- Do not delete `.env.demo` or the demo storage folder between sessions. They contain the keys and photos needed to retain access to the demo records.

If a phone shows Offline or Reconnecting, restore internet and check that the laptop and tunnel are running. Screens refresh automatically after reconnection. Failed actions are not queued for later automatic payment or bidding; check the current status before retrying.

For a same-Wi-Fi browser backup, run `demo/Start-Family-Demo.ps1 -LocalOnly` and open the laptop's LAN address on port 5080. The network and Windows firewall must allow phone-to-laptop access. A plain HTTP LAN address is for browser use; use the HTTPS link for installation.

## Verification

- Frontend: `npm run lint` and `npm run build` in `new_react`.
- Guard/date tests: `npm run test:demo` in `backend`.
- Isolated 25-person SQL/HTTP/WebSocket rehearsal: `npm run test:demo:mysql` in `backend`.
- Browser rehearsal: set `DEMO_BROWSER_TESTS=1`, then run the same rehearsal. It uses installed Chrome, Android and iPhone screen sizes, genuine APIs, a disposable database, private-photo persistence, live bidding in separate browsers, and offline recovery. Browser checks do not certify native Safari installation; rehearse once with an actual Android and iPhone before the event.

Test databases have random names beginning `chit_demo_test_` and are removed afterward. Browser screenshots use fictional test users and are saved under `.artifacts/demo-browser`.
