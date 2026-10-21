# Profile photos

Photos use unique WebP storage keys in `users.avatar_key`. The original upload is
not retained. Uploads accept still JPEG, PNG and WebP images up to 10 MiB / 40
megapixels. Sharp applies EXIF orientation, the user's square crop, a 512×512
resize, WebP encoding and default metadata stripping. Animated files and HEIC
are rejected with a readable message.

## Local setup

1. Install backend and frontend dependencies with `npm ci` in each directory.
2. Configure `backend/.env` from `.env.example` and use MySQL 8+ with InnoDB.
3. Run `npm run migrate:avatars` in the backend **before** starting the new server.
   Fresh databases already include both avatar tables in `schema.sql`.
4. Keep `AVATAR_STORAGE_PROVIDER=local` for development. Optional
   `AVATAR_LOCAL_DIR` is an absolute directory outside the web server's static
   roots. Existing files under `backend/uploads/avatars/users/...` remain readable.
5. Start the backend and frontend as usual. Avatar tests use synthetic images,
   temporary directories and fake database transactions; they never modify a
   real user. Run `npm run test:avatars`.

## Production

Set `NODE_ENV=production`, `AVATAR_STORAGE_PROVIDER=s3`, `AVATAR_S3_BUCKET`,
and `AVATAR_S3_REGION`. For another S3-compatible service, also configure its
HTTPS endpoint and path-style option if needed. The AWS SDK uses the normal
credential chain; prefer a workload role over long-lived keys. Grant only
GetObject, PutObject and DeleteObject within `avatars/users/*`. Keep bucket
public access blocked, encryption enabled and credentials outside Git.

For a single-server persistent-volume deployment, local storage is supported
only with `AVATAR_LOCAL_PERSISTENT=true`. Mount the volume at
`AVATAR_LOCAL_DIR`, give only the application account write access, and back it
up. Multiple local-storage servers require the same shared persistent volume.
This flag confirms persistence; it does not create a volume.

The API returns `/api/profile/avatar` as the photo URL. This endpoint validates
the bearer token, looks up the signed-in user's key, and serves the image with
`Cache-Control: private, no-store` and `X-Content-Type-Options: nosniff`. The
frontend fetches it with its authenticated API client and releases its blob URL
on replacement/unmount. `/uploads` is no longer publicly served. Do not expose
the local upload directory or bucket through a proxy/static hosting rule. Images
of other users require a separate authorized endpoint if introduced later.
KYC storage and its access rules are separate and unchanged.

## Moving existing photos to object storage

Keep the old local volume available at `AVATAR_LOCAL_DIR` on the migration host
and every server that may still read local keys. Configure the S3 target and run
`npm run migrate:avatar-storage`. It copies local files, normalizes/validates
them, verifies the stored bytes, and conditionally changes each user's reference
only if that user has not changed their photo. The update and audit entry are
transactional. Old files are queued for cleanup after commit.

Existing absolute URLs are never fetched. To map URLs originally produced by
this application to matching local files, set `AVATAR_LEGACY_ORIGIN` to their
exact origin. Only `/uploads/avatars/users/<numeric-id>/<32-hex>.webp` paths are
accepted. Unapproved URLs or missing files are reported for manual attention;
the database reference is preserved. Other legacy filename conventions require
an explicit reviewed import mapping. Re-running the migration skips completed
S3 records. Back up the database and volume before migration.

## Recovery and deletion

Each new key gets a durable cleanup job **before** the storage write. Staged
jobs are due after 24 hours, allowing crash/uncertain-write recovery. A successful
transaction updates the user, records the audit, queues the old key and removes
the new key's job. A confirmed failure expedites the unused new key's job. A
lost COMMIT acknowledgement returns 503 and retains the new object until its
actual database reference can be checked. The client refreshes its reference.

The backend cron worker runs every five minutes. It locks due jobs with
`FOR UPDATE SKIP LOCKED`, preserves any currently referenced image, and retries
storage failures with bounded backoff. Monitor server messages for repeated
cleanup failures and the due-job count/attempts. Keep at least one backend
worker running. A removed image becomes inaccessible through the API as soon
as the reference is cleared; storage deletion can follow later. Database and
object-store backups/version histories need an explicit retention/expiry policy:
removing a live object does not erase backups automatically.

Changes are limited to ten attempts per user per ten-minute window, shared
across servers through MySQL. Apply reverse-proxy request/body timeouts and
connection limits in production as well as the application's multipart and
image-processing limits. Authenticate requests before parsing upload bodies.

## Test commands

Run `npm run test:avatars` in the backend for the isolated image, transaction
and HTTP suite. For the MySQL suite, explicitly set `AVATAR_TEST_MYSQL_PORT`
and optionally `AVATAR_TEST_MYSQL_USER`/`AVATAR_TEST_MYSQL_PASSWORD`, then run
`npm run test:avatars:mysql`. The suite creates and drops only a random
`avatar_test_*` database; the test account needs database-creation privileges.
Use a disposable database server, not production.

Run `npm run test:photos` in `new_react` after installing Playwright's Chromium
browser (`npx playwright install chromium`). Alternatively set
`PLAYWRIGHT_CHANNEL=msedge` or `chrome` to use an installed browser. These
tests mock API responses and use synthetic photo fixtures. They verify the
editor, authenticated image fetch, cancellation, retry, removal, reload and
mobile keyboard behavior without using real accounts.

## Release checks

Run avatar tests, frontend build and the browser tests. In a disposable MySQL
database, apply migration 015 twice and verify real concurrent upload/delete,
audit rollback and worker retry behavior. In a private test bucket, verify put,
read, delete, denied anonymous access and migration before enabling S3 in
production. No live database or bucket is changed by the isolated test suite.
