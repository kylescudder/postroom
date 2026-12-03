# Better Auth browser evidence

Source: `6ca2bef697b74e5f30bbf6be9afdb156925869da` (clean). Bun 1.4.4, Chromium desktop 1440×1000 and mobile 390×844, disposable PostgreSQL, fictional operator/mail fixtures. Command: `bun run test:e2e`, exit 0: 16 passed, 0 failed/flaky/skipped. Run started 2026-12-03T08:17:38.347Z. `SOURCE_REVISION` was the fixture marker `working-tree`; the source tree matches this commit.

Assertions cover real password login/invalid credentials; private name/photo persistence and removal; sign-in-again after stale-session passkey refusal; sign-out; anonymous/invalid/cross-origin API denial; rules, validation, previews and data-driven routing. API-only scenarios have no visual surface. PNGs are unaltered captures, not mockups.

| Test / project | Result | Evidence |
| --- | --- | --- |
| password sign-in is offered alongside email code, magic link and passkey without sign-up / desktop | Passed | [01-desktop-sign-in.png](01-desktop-sign-in.png) |
| password sign-in is offered alongside email code, magic link and passkey without sign-up / mobile | Passed | [02-mobile-sign-in.png](02-mobile-sign-in.png) |
| profile changes and photos persist, can be removed, and sign-out revokes the session / desktop | Passed | [03-desktop-profile.png](03-desktop-profile.png) |
| profile changes and photos persist, can be removed, and sign-out revokes the session / mobile | Passed | [04-mobile-profile.png](04-mobile-profile.png) |
| rules can be created, revised, paused and found after reload / desktop | Passed | [05-desktop-rules.png](05-desktop-rules.png) |
| rules can be created, revised, paused and found after reload / mobile | Passed | [06-mobile-rules.png](06-mobile-rules.png) |
| invalid rule input is explained without saving / desktop | Passed | [07-desktop-validation.png](07-desktop-validation.png) |
| invalid rule input is explained without saving / mobile | Passed | [08-mobile-validation.png](08-mobile-validation.png) |
| a preview records proposed moves and keep reasons without moving mail / desktop | Passed | [09-desktop-preview-decisions.png](09-desktop-preview-decisions.png) |
| a preview records proposed moves and keep reasons without moving mail / mobile | Passed | [10-mobile-preview-decisions.png](10-mobile-preview-decisions.png) |
| overview supports light and dark layouts without horizontal overflow / desktop | Passed | [11-desktop-overview-light.png](11-desktop-overview-light.png) |
| overview supports light and dark layouts without horizontal overflow / mobile | Passed | [12-mobile-overview-light.png](12-mobile-overview-light.png) |
| API refuses signed-out, invalid and cross-origin requests / desktop | Passed | API-only; visual evidence N/A |
| API refuses signed-out, invalid and cross-origin requests / mobile | Passed | API-only; visual evidence N/A |
| a new service can be configured with nested header conditions and processed without deployment / desktop | Passed | [15-desktop-data-driven-preview.png](15-desktop-data-driven-preview.png) |
| a new service can be configured with nested header conditions and processed without deployment / mobile | Passed | [16-mobile-data-driven-preview.png](16-mobile-data-driven-preview.png) |

Local verification also passed 32 unit/database/IMAP tests (171 assertions), typecheck, lint, formatting, production and Docker builds, and native image JPEG codec in a read-only/no-network container. Shared browser sign-in route inspected at 1280×800 and 390×844 with no console errors. No mailbox or production database was used. Browser harness reported connection-aborted diagnostics during intentional reloads; assertions all pass.

Limitations: real Brevo delivery, physical-device passkey creation/sign-in and production deployment remain unverified. Mobile Chromium is not iOS Safari.
