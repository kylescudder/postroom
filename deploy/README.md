# Herman deployment

The web app and worker run on Herman against a dedicated Postgres database. Deployment and host changes are owned by the Herman operator/agent. Start with live moves disabled and all imported rules paused. Keep the existing email sweep unchanged during setup.

## Build and processes

Use the committed Bun version and lockfile. Build the production image without authentication secrets:

```sh
docker build -t postroom:<revision> .
```

Provide server secrets at runtime through the host's existing protected env/secret mechanism. Never pass private keys or mailbox passwords as build arguments. Set `SOURCE_REVISION` to the immutable source commit/image revision. Use the same env file and database for migrations, web and worker.

1. Back up the database and run `bun server/migrate.ts` from the new image before swapping the web image.
2. Use the site or `bun server/import-rules.ts /private/rules.json owner@example.com --apply` to create private rules for a signed-in user. The importer creates new revisions for that user's matching unique names and always pauses imports. `bun server/seed.ts owner@example.com` is optional and creates only a fictional paused example for a user with no rules. Do not seed E2E fixtures in production.
3. Run the image's default command for web service, proxying its port `3016` through the existing host routing with TLS.
4. Run `bun server/worker.ts` as a separate supervised process/container to drain UI-requested runs. It polls every two seconds and handles one mailbox run at a time.
5. `/healthz` verifies database connectivity. Also monitor worker liveness and queued/running run age: a healthy web process does not imply a healthy worker.

The web pool is capped at three connections. One serial worker uses two (one reserved advisory-lock session and one work connection); acceptance and migration scripts use one each. Sequential deployment maintenance plus web and worker use at most six runtime connections, leaving two of the role limit of eight for operator work. Owner migrations use their separate role and run while both services are stopped. Use one worker. It serves every user's mail accounts serially.

## Authentication

Use Better Auth with the app's Postgres-backed sessions, verified-email allowlist and Brevo transactional email. Set `BETTER_AUTH_URL` equal to `APP_ORIGIN` (HTTPS in production), a stable random `BETTER_AUTH_SECRET` of at least 32 characters, `BREVO_API_KEY`, `AUTH_EMAIL_FROM`, `AUTH_EMAIL_DAILY_LIMIT=40` and `AUTH_ALLOWED_EMAILS`. Removing an address revokes access on the next protected request. An empty allowlist denies everyone. No authentication key is compiled into the image.

Password, email code, magic link and passkey use `/auth/sign-in`; `/profile` manages names, a database-stored photo, password and passkeys. Open sign-up is disabled. An approved address creates its account through an email code or magic link and can set a password through the reset email. Authentication tables are additive owner migrations; runtime must have access to the new auth/profile tables. No existing account migration is required because this service has never launched.

Authenticate the sender domain in Brevo. Verify actual email delivery, sign-in, refresh, sign-out, photo upload and a non-allowlisted account on the host. Test passkeys on a real device. Local automation uses disposable users and an isolated mail boundary and does not prove hosted delivery or device passkeys. Do not expose database or mail credentials to the browser.

## Mailbox and scheduling

Users add their own IMAP accounts on the site; mailbox credentials are no longer host environment variables (`IMAP_HOST`, `IMAP_USER`, `IMAP_PASSWORD` and `IMAP_PORT` are ignored). Generate `MAILBOX_ENCRYPTION_KEY` once (`openssl rand -base64 32`) and give the same value to web and worker through the protected env file. Back it up with the other runtime secrets: without it, stored account passwords cannot be decrypted and users must re-enter them. Changing it has the same effect. Without the key the accounts page explains that accounts are unavailable and no account can be saved or used.

Accounts require IMAPS with certificate verification, MOVE support and a public server address. Rules created before per-user scoping are hidden until assigned with `bun server/assign-rules.ts owner@example.com` (dry run) and `--apply`, after that user has signed in; assignment keeps them paused.

UI previews queue one `dry_run` request per mail account with enabled rules and need the continuous worker. A host scheduler may enqueue and drain one daily preview per account with `bun server/worker.ts --schedule` or, **only after cutover**, one live sweep with `bun server/worker.ts --schedule --live`. Use a timer with **10:00 Europe/London** and explicit DST handling. Do not silently use UTC for this local-time schedule. Do not run a loop to replay missed daily slots; one catch-up request suffices.

For arrival-triggered execution, set `MAIL_WATCH_ENABLED=true` on the continuous
worker and restart it. This adds one read-only IMAPS connection per mail account;
check each provider's connection allowance. Keep a single continuous worker. The listener
uses IDLE where available (ImapFlow polls otherwise), groups arrivals over three
seconds and queues on the next two-second worker cycle. Automatic runs use trigger
`imap`, preview mode until `MAIL_MOVES_ENABLED=true`, and the existing serial
runner. A queued automatic request absorbs further notifications; arrivals during
execution may queue one successor. Startup/reconnection and a 15-minute catch-up
cover missed notifications. Catch-ups evaluate the
whole INBOX under normal rule/candidate limits. Failed connections retry with
bounded backoff and failed queue writes retry after 30 seconds; listener warnings
omit credentials and raw provider errors.

Enable the listener in preview mode first and inspect automatic run history.
Verify an actual provider arrival and reconnection before relying on it. Check
listener disconnect/queue warnings as well as failed runs: worker heartbeat health
alone does not prove the listener is connected. The daily timer may remain as an
additional sweep, but is not required for the listener's catch-up. One-shot
`--schedule`/`--once` invocations never open the listener. To stop arrival-triggered
runs, set `MAIL_WATCH_ENABLED=false` and restart the worker; already queued runs
remain durable. To prevent live execution as well, disable `MAIL_MOVES_ENABLED`.

Before production moves, compare previews against all original rules and exceptions, resolve discrepancies, and verify provider flags and reconciliation. Coordinate a window with no active old sweep; disable the old trigger, confirm it is stopped, then set `MAIL_MOVES_ENABLED=true` and enable the new trigger. There must be one production writer. A UI live button cannot override the environment switch.

## Recovery and retention

A started move has a durable `move_attempts` row. `pending` means completion was never recorded; `uncertain` means it could not be established safely. Both block live runs. On restart, the next worker holding the mailbox lock marks abandoned running runs interrupted. Inspect their run messages and pending intents before another live run. A missing source UID alone does not prove this service moved the message. Do not clear unresolved records merely to unblock the queue. Manual resolution tooling is a follow-up; preserve evidence and reconcile with the operator first.

No automatic retention job is shipped in this initial release. Until a retention policy/job is configured on Herman, private message subjects and run metadata are retained. Proposed policy: redact message metadata after 90 days; retain summaries/revisions for a year; preserve unresolved identities. Host backups should be encrypted and access controlled. Verify restoration with live moves disabled.

For rollback, stop both new trigger and worker, confirm the mailbox lock is released, and reconcile any in-flight moves before restoring the old trigger. Mail already moved stays moved. Never restore stale database state against an actively mutating mailbox or perform bulk reverse moves.

## Host acceptance

Return the deployed immutable revision/image, hostname, migration result, secret configuration status (names only), worker/scheduler identifiers, health results and sanitized first preview evidence. Confirm alerts for failed/partial runs, stale heartbeats and queue age. Real provider MOVE, hosted authentication, backup restore and old-schedule cutover remain unverified until exercised there.

## Versioned rule migration

The generic processor accepts version 2 definitions, with sender/domain/subject shortcuts or composable custom conditions. Existing simple definitions are normalized on read. Unsupported old definitions are shown paused and cannot enter new runs until replaced. The worker rejects unsupported queued snapshots before mailbox access; historical revisions and completed-run snapshots are never rewritten.

Stop the worker, back up the database and export old definitions privately before migrating. Translate each old policy to generic conditions in a private file; validate and compare fixtures before importing it. Import matching unique names atomically to retain IDs and create new revisions. Imports force `enabled=false`, even if the file requests enabling. Preview and review before enabling. No provider-specific converter, personal presets or production rule file belongs in the repository or image. Runtime schemas are unchanged, so no new SQL migration is required.

Keep private rule exports, credentials and operational evidence outside Git and deployment images. Automated screenshots and reports must use fictional fixture data; production rule values belong only in the private database and protected import files.

## Immutable automated release

The Release workflow checks main, builds native ARM64/AMD64 images with a pinned
source revision and public Better Auth runtime configuration.
Deployment is gated by `DEPLOY_ENABLED == 'true'` (leave unset while preparing).
Configure `VITE_Better Auth runtime configuration
and a protected main-only production environment with distinct Access/HMAC secrets.
Never put mailbox data, private rule exports or runtime credentials in CI.

Herman's deploy-core owns the Compose files, receiver, backup/migration hooks,
acceptance and coordinated web/worker transaction. Follow its `docs/postroom.md`
adoption sequence. Both services use the same image; SOURCE_REVISION is built into
it and must not be overridden at runtime. Worker sets POSTROOM_ROLE=worker to select
the image health probe. There is no source checkout or local build on the host.
Both processes stop before owner migrations; both recover to the previous digest
on failed startup/acceptance. A first failed release stops both. Migrations must
remain compatible with the previous image; mailbox changes are never reversed.

Health and `bun server/accept.ts` are read-only, provider-free checks. Worker
liveness requires progress within 60 seconds (idle cycles and run lock assertions),
so a stalled worker fails health even if web remains healthy. Health/acceptance do
not prove Better Auth runtime configuration.
This integration does not authorize launch, seed/import, scheduling, mailbox
operations, public routing or enabling releases. Keep existing rules paused and
MAIL_MOVES_ENABLED=false until a separately approved cutover.
