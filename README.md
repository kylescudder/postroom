# Postroom

A private workspace for email rules, inbox previews and a durable record of every sorting decision. Runs on Herman; the production hostname is assigned during host setup.

## Development

Use **Bun 1.4.4**. Run `bun install --frozen-lockfile`, copy `.env.example` to `.env`, and configure a Better Auth instance and allowed user IDs. Provision a local Postgres database:

```sh
docker run -d --name postroom-db -e POSTGRES_HOST_AUTH_METHOD=trust -e POSTGRES_DB=postroom -p 5432:5432 postgres:18-alpine
bun run db:migrate
bun run dev
```

Open http://localhost:3016 and sign in. After signing in, `bun run db:seed you@example.com` optionally adds a paused fictional example for that user; no personal rules are shipped. Add a mail account, then create your own rule and enable it before requesting a preview. The UI uses the real database; it never manufactures run results. Start `bun run worker` separately to process queued requests. Both processes must use the same database and environment.

For an isolated preview with synthetic mail and a disposable database, use `bun e2e/run.ts --preview`. It builds the app, starts it with the real worker and a loopback fixture mail server, and prints its URL. The fixture users' passwords are random and exist only in that process's environment. It never connects to your mailbox. Stop it with Ctrl-C.

## Checks

See [CONTRIBUTING.md](CONTRIBUTING.md). Run:

```sh
bun run format:check
bun run lint
bun run typecheck
bun run test
bun run build
bun run test:e2e
```

Tests provision disposable Postgres clusters using `initdb` and `pg_ctl` (Homebrew PostgreSQL on macOS; if Postgres stops with "postmaster became multithreaded", export `LC_ALL=en_US.UTF-8`). Adapter and browser tests require `openssl`; browser tests need `bun x playwright install chromium`.

`bun run test:e2e` builds the production application and runs it with the real worker (`server/worker.ts`) against a throwaway database. Disposable users with random passwords sign in through the real sign-in page: an operator, a second allowlisted colleague (for cross-user checks) and a verified address that is not on the allowlist. The only external service replaced is the mail provider: a loopback IMAPS server (`scripts/imap-fixture.ts`) with a throwaway certificate and synthetic messages, which records every command so tests can prove previews never move mail. Brevo is configured with a dummy key and never called. A full run fails if any test is skipped, flaky or missing (`e2e/verify-results.ts`). Real passkeys, email delivery, real mail providers, live moves and production deployment need separate verification.

## Database

Drizzle owns [src/server/schema.ts](src/server/schema.ts). Generate migrations with `bun run db:generate`, commit them and apply with `bun run db:migrate`. Migrations are additive. Column removal takes two releases: stop using it first, drop it after that image is deployed. Rule revisions and run snapshots are immutable through application operations. Run history pages through all recorded runs, newest first, in groups of 50. Search by mailbox name, status, mode or run ID and filter by status, mode, trigger and inclusive Europe/London dates. Individual run details remain available by run ID.

## Users and mail accounts

Everything is scoped to the signed-in user: each user sees and changes only their own mail accounts, rules, revisions and runs. Users add IMAP accounts on the **Mail accounts** page (name, server, port, username, password). Saving checks the connection read-only: TLS with certificate verification against the entered server name, a successful login, IMAP MOVE support and a read-only INBOX open. Failures show a fixed explanation; provider error text is never shown or stored.

Passwords are sealed with AES-256-GCM using the host-only `MAILBOX_ENCRYPTION_KEY`, bound to the owning user and account ID, and are never returned to the browser. Leaving the password blank on edit keeps the stored one. Server names must be names, not IP addresses, and every DNS answer must be a public address: Postroom refuses loopback, private, link-local, CGNAT and similar ranges, so accounts cannot reach Herman, its containers or the LAN. Each user can connect up to ten accounts.

Each rule applies to **all** of its owner's accounts (including ones added later) or to **selected** accounts. Enabling a rule requires that choice. Runs are per account: a preview queues one run for each account with enabled rules, and each run snapshots only the rules that apply to that account and uses that account's credentials. An account cannot be deleted while a rule selects it, while it has queued or running runs, or while it has unresolved move attempts; deleting keeps run history (with the account name).

Rules created before per-user scoping have no owner and are hidden. An operator assigns them, unchanged and paused, with `bun server/assign-rules.ts owner@example.com --apply` after that person has signed in.

Each run snapshots its rules. A dedicated Postgres session advisory lock serializes workers across all accounts. Move intents are written before mailbox mutation, and pending or uncertain intents block subsequent live execution for the same account. A database restore cannot undo mailbox moves.

## Deployment

Deployment belongs to Herman. Build and migration instructions, scheduling, secrets and rollback are in [deploy/README.md](deploy/README.md). The repository includes a container and CI checks; deployment automation is set up by the Herman operator. Merging does not automatically deploy until that host integration exists.

## Arrival-triggered rules

Set `MAIL_WATCH_ENABLED=true` on the continuous worker (`bun run worker`) to
watch every mail account's INBOX using IMAP IDLE. Arrival notifications queue the
existing rule runner for that account only; no SMTP forwarding or public webhook
endpoint is needed. Each account gets a separate read-only IMAPS connection with
its own credentials and the same TLS and address checks as the runner. The worker
reloads the account list every 30 seconds, so added, edited and removed accounts
are picked up without a restart, and records each listener's state for the
accounts page. Servers without IDLE use ImapFlow's polling fallback.

Arrivals are grouped over three seconds and queued on the next worker poll
(normally within another two seconds). Runs remain serial; a busy worker processes
the request after its current run. Notifications coalesce into one queued automatic
run, with at most one queued successor while an automatic run is active. Removing
mail does not trigger a run. Each run evaluates the enabled-rule snapshot against
INBOX using the normal candidate limits, rather than only the triggering email.

The listener reconnects with backoff (one second up to one minute), queues a
catch-up after startup/reconnection, and requests another sweep every 15 minutes.
Temporary queue failures retry after 30 seconds. Paused rules, and rules that do
not apply to the account, do not create automatic runs. Automatic runs appear in run
history with trigger `imap` and use previews unless `MAIL_MOVES_ENABLED=true`;
the runner's live-move checks still apply. `--once` and `--schedule` do not start
the listener. Listening defaults off; enabling it on Herman requires updating the
worker's runtime environment and restarting that worker.

## Runtime configuration

| Variable                   | Required   | Purpose                                                               |
| -------------------------- | ---------- | --------------------------------------------------------------------- |
| `DATABASE_URL`             | yes        | Dedicated Postgres service database                                   |
| `APP_ORIGIN`               | yes        | Exact external origin; https in production                            |
| `BETTER_AUTH_URL`          | yes        | Must equal APP_ORIGIN; HTTPS in production                            |
| `BETTER_AUTH_SECRET`       | yes        | Stable random secret, at least 32 characters; runtime only            |
| `BREVO_API_KEY`            | yes        | Transactional email API key; runtime only                             |
| `AUTH_EMAIL_FROM`          | yes        | App sender on an authenticated domain                                 |
| `AUTH_EMAIL_DAILY_LIMIT`   | 40         | Per-app daily email budget                                            |
| `AUTH_ALLOWED_EMAILS`      | yes        | Comma-separated permitted verified email addresses; empty denies all  |
| `HOST`                     | optional   | Listen address, defaults to loopback; container uses `0.0.0.0`        |
| `PORT`                     | optional   | Web port, defaults to `3016`                                          |
| `MAIL_WATCH_ENABLED`       | optional   | Arrival-triggered runs in the continuous worker; defaults off         |
| `MAIL_MOVES_ENABLED`       | optional   | Only literal `true` permits live requests; defaults off               |
| `MAILBOX_ENCRYPTION_KEY`   | accounts   | 32 random bytes, base64; seals account passwords (web and worker)     |
| `IMAP_CA_CERT`             | optional   | Extra PEM CA trusted for every account; never disables verification   |
| `IMAP_ALLOW_PRIVATE_HOSTS` | tests only | `true` permits loopback/private mail servers; never set in production |
| `MAX_CANDIDATES`           | optional   | Per-pass processing limit, defaults to `2000`                         |
| `SOURCE_REVISION`          | production | Immutable source/image identifier saved with runs                     |

Never commit `.env`. Email bodies, snippets, credentials and raw protocol logs are not saved. Subjects and message dates are private operational data; restrict database/report access and backups.

## Rule behavior

The processor has no provider policies. Simple rules support an exact sender, exact domain (no implicit subdomains), or exact decoded subject, plus common KEEP phrases and reply-to checks. Custom rules store composable `all`, `any` and `not` conditions in the database. Fields include sender/reply-to addresses and domains, subject, arbitrary named headers and an optional bounded plain-text snippet. Comparisons include equality, containment, prefix/suffix, presence, explicit domain/subdomain checks and RE2 patterns. The visual editor supports these same conditions; adding a provider needs no deployment.

Patterns run through RE2JS, with bounded definition size, node count, nesting and input length. Arbitrary JavaScript, SQL, lookarounds and backreferences are unsupported. Exact subjects preserve whitespace. Missing/ambiguous evidence remains uncertain, including under NOT; it cannot authorize a move. Optional headers can be expressed as `any: [not exists, condition]` when their absence is explicitly allowed.

Candidate IMAP searches are conservative supersets. Conditions that cannot be translated safely use a broad INBOX search, subject to `MAX_CANDIDATES`; local evaluation determines the actual decision. Only requested headers are read. Snippet conditions request at most 1,500 bytes of an unencoded plain-text body; unavailable or encoded content stays uncertain. Headers/snippets are never persisted with run history.

Conflicting destinations or KEEP decisions leave messages in INBOX. Safe reads use BODY.PEEK. Live execution requires IMAP MOVE and existing exact destination folders; there is no COPY/STORE/EXPUNGE fallback, folder creation, deletion or automatic undo.

A failed run records its cause in run history: a missing destination folder (with the server's own spelling when only the separator or case differs), too many search candidates, a rejected search, missing headers, or a connection or login problem. Anything else is reported with the stage it stopped at. The worker also writes one line per failure to its log (`Run <id> failed while <stage>: …`) containing only the error class, Postroom's reason, the mail library's fixed codes and stack frame locations. Error messages and server responses are never logged or stored because they can echo the login, folder names or mail content.

## Private rule configuration

`bun run db:seed` adds only a paused fictional example. Personal sender lists, folder names and business conditions belong in the database, managed through the site or a private import file. An example definition:

```json
[
  {
    "name": "Routine delivery notices",
    "kind": "conditions",
    "destination": "INBOX/Deliveries",
    "match": {
      "all": [
        {
          "field": "fromDomain",
          "op": "equals",
          "value": "dispatch.example.test"
        },
        {
          "field": "header",
          "header": "X-Event-Type",
          "op": "equals",
          "value": "delivery.completed"
        }
      ]
    },
    "keepWhen": {
      "field": "subject",
      "op": "contains",
      "value": "action required"
    }
  }
]
```

Validate with `bun run db:import /private/rules.json owner@example.com`; apply explicitly with `--apply`. Rules belong to that signed-in user; selected account IDs must be theirs. The importer validates the entire batch and writes atomically under the mailbox lock. Unique names match that user's existing rules and create new revisions; other names create rules. Imports always pause every imported rule and preserve prior revisions and run snapshots. Duplicate names are rejected. Keep import files outside Git and deployment images.

Old unsupported policy definitions appear paused with a migration notice. They are never interpreted by provider-specific fallback code. Rebuild their conditions in the editor or import reviewed private definitions; do not enable until a preview confirms behavior. Existing queued snapshots with unsupported definitions fail before mailbox access. Historical snapshots remain readable and unchanged. No SQL schema migration is needed for the versioned JSON definition change.

The worker takes an initial discovery pass and one additional pass for arrivals, then records later arrivals as deferred. A crash may interrupt the run. Uncertain source absence is never presented as a confirmed move. Do not blindly retry an uncertain attempt; inspect the run and move-intent records and reconcile with the operator.
