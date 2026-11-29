# identity
Objective: phase 1, Identidad. Branch: feat/phase-1-identity (from feat/phase-0-foundation). Delivery: ask-on-risk. Test runner: Vitest (`npm test`, `npm run test:integration`). Catalog and inventory get their own documents.

## Specs
- S1: plan module "Identidad": "Empresa, sucursales, usuarios, roles y permisos, auditoría, respaldos". User: "si pasa todo sigue con la siguente".
- S2 first run: while no business exists, the app asks for the business name and the owner (full name, username, password) and creates both in one transaction, with the owner signed in. Once a business exists, setup is refused (HTTP 409), also when two setup requests run concurrently: exactly one wins.
- S3 login: sign in with username and password (no email: cashiers on a LAN may not have one). Usernames are unique ignoring case. A wrong user and a wrong password give the same status and the same message. Repeated failures for one username or one address are throttled (HTTP 429). An inactive user cannot sign in.
- S4 session: server-side sessions in PostgreSQL; the browser gets a random opaque token in an HttpOnly, SameSite=Lax cookie; only a hash of the token is stored. Sessions expire (absolute and idle limits, configurable) and logout revokes them. `Secure` is configurable: on for the online demo, off for a local HTTP install; the default in production is on.
- S5 isolation and CSRF: `business_id` and the user come from the session, never from the request body or URL. State-changing requests from a foreign origin are refused. Every endpoint requires a session unless it is explicitly marked public (health, setup status, setup, login).
- S6 secrets: passwords are hashed with argon2id (or scrypt if argon2id is not stable in the pinned Node) with OWASP-recommended parameters, verified against current docs. Passwords, hashes and session tokens never appear in responses, logs or audit records.
- S7 audit: setup, successful login, failed login, logout are stored as audit records (who, when, what, business), written in the same transaction as the change they describe; records are never updated or deleted.
- S8 web: first-run screen, login screen, logout and signed-in user in the shell. Without a session only those screens are reachable; an expired session returns to login. Spanish neutral UI copy, field errors next to the field, 44 px targets, usable at phone width, light and dark. If the API is unreachable the screen says so instead of showing a wrong-password error.
- S9 persistence: first real schema with drizzle-kit migrations as versioned SQL, applied explicitly and on `docker compose up`; repositories use `currentTransaction()` on every statement and never keep the handle. `docker compose up -d --build --wait` works from an empty volume.
- Assumptions (not asked by the user, changeable): roles are `owner`, `admin`, `cashier`, `warehouse`; block 1 only creates the owner; one business per install, with `business_id` on every table.

### Block 2: users, roles and permissions (S1, "usuarios, roles y permisos")
Everything marked **proposal** comes from the orchestrator, not from the user. D1-D3 stand as proposed (see Log, 2026-11-29); the user may still change them.

- S10 user management (proposal): the people allowed by S11 list users and create one (full name, username, role, initial password), edit full name and role, deactivate and reactivate, and set a new password. Users are never deleted. The username cannot be changed. Username rules, password rules and argon2id parameters are the ones of S2, S3 and S6, through the same code.
- S11 permissions (proposal, D1 and D2). There is exactly one `owner` per business; it is created only by setup. Nobody can give or remove the `owner` role or deactivate the owner, also under concurrent requests, and the database enforces the single owner.

  | Capability | owner | admin | cashier | warehouse |
  |---|---|---|---|---|
  | See the user list | yes | yes | no | no |
  | Create, edit, deactivate, reactivate, reset password of `cashier` and `warehouse` | yes | yes | no | no |
  | Create an `admin`, change a role to or from `admin`, or manage an `admin` | yes | no | no | no |
  | Change own full name | yes | no | no | no |
  | Change own password | yes | yes | yes | yes |

  Nobody changes their own role or deactivates themselves. An admin cannot manage the owner, another admin, or themselves (except their own password). For everyone but the owner, a manager allowed by this table changes the full name.
- S12 enforcement: the server decides. It is closed by default: every endpoint that is not public declares either the permission it needs or "any signed-in user", and an endpoint that declares nothing is refused (a test covers all registered routes). No session gives 401; a signed-in user without the permission gets 403 with a Spanish message and nothing changes. Role and active state are read from the database on every request, never taken from the client or cached in the session. Target users are looked up inside the session's `business_id`; one outside it gives 404.
- S13 immediate effect: an inactive user's session is rejected on every protected endpoint (today only `/auth/session` checks `is_active`). Deactivation, role change and password reset revoke all sessions of that user in the same transaction. Changing your own password keeps the current session and revokes the others.
- S14 own password (proposal): requires the current password. A wrong current password changes nothing and is throttled like a failed login (S3), including under parallel requests.
- S15 passwords set by a manager (proposal, D3): the manager types the initial or new password. No forced change at the next sign-in. No password appears in responses, logs or audit records (S6), including validation and database errors.
- S16 audit: user created, name or role changed, deactivated, reactivated, password reset by a manager, and own password changed are audit records with actor, target user, time and business (plus old and new role for a role change), in the same transaction as the change, append-only (S7). Needs a new migration for the new events and the target user.
- S17 web: users screen under "Ajustes" with the actions S11 allows to the signed-in role; actions that are not allowed are not shown, and opening the URL without permission shows a no-permission screen. A change-own-password screen for everyone. Field errors next to the field, Spanish neutral copy, 44 px targets, phone width, light and dark, unreachable API message (S8). Any 401 returns to login, and a late focus revalidation must not bring back the signed-in shell after logout (review finding on `session-provider.tsx`). Per-role navigation of the other modules is defined by each module's own document.
- S18 migrations: first restore the missing drizzle-kit snapshots so that `npm run db:generate` with an unchanged schema produces no migration. New migrations are generated and reviewed as SQL; applied migrations are never edited; they apply over a database that already holds B1 data and from an empty volume.

#### Decisions (taken as proposed)
- D1: the permission table of S11.
- D2: only the owner creates and manages admins.
- D3: no forced password change at first sign-in.

#### Defaults so implementation does not stop to ask (proposal)
- S19 behaviour: the permission check and the change it allows run in the same transaction, so a manager deactivated or demoted concurrently cannot complete it. Concurrent edits of the same user leave one consistent result with its matching audit records.
- S20 user list: everyone allowed to see it sees all users of the business, with the owner and, for an admin, other admins read-only. It shows full name, username, role and active state, ordered by full name. No search or pagination in this block.
- S21 edge rules: a username stays taken after deactivation; a duplicate username (ignoring case) gives 409 next to the field, also under concurrent creation. An admin may change a user between `cashier` and `warehouse`. Resetting one's own password through the manager action is refused; the own-password screen is the only way. Repeating a deactivation or reactivation succeeds without a second audit record.
- S22 own-password throttle: wrong current passwords count in the same per-username and per-address limit as failed logins, answer 429 when exceeded, and are audited as failed password changes.

### Hardening before the online demo (H, after B2)
Open findings of the verifier and the native reviews. Not part of B2.
- S23 load: a burst of logins on one username or address does not hold database connections while it waits or hashes; with 3000 concurrent attempts, session checks and another user's login answer under 5 s and without 500s. The per-window limit of S3 still holds. An unhandled database pool error does not crash the API.
- S24 database and audit: the application connects with a role that does not own the tables and cannot disable triggers; failed logins of unknown users and throttled attempts are audited; 500 logs carry a safe database error code besides the class, never driver text.
- S25 edges: behind TLS, an explicit default port in `Host` is accepted; a non-400 error is not labelled as a validation error; input past the username limit is rejected at login instead of truncated; setup checks whether a business exists before hashing; `/auth/session` sends `Cache-Control: no-store`; `package.json` requires the Node version argon2 needs.
- S26 web: a 2xx answer that is not JSON is reported as unexpected, not unreachable; the offline help stays reachable when the API is down at start; the shape of error `details` is checked.
- S27 tests: the migration breakpoint test checks what its comment claims, and `applyMigrations` and the migrate CLI have behaviour tests.

## Tasks
- B1 (S2-S9) delegated to gentle-shell, done: 091fa6f, 781b1a1, e2efcfb, 6ea7bd4, b5b459f; corrections 5225b69, 68aff92, 81bb9df, fe3bd44, 305b36a, 30fb61d. Verified; native review partial (see Log).
- B2 (S1, S10-S22) ready to delegate, NOT sent yet (user: continue later). Route: delegated to gentle-shell (user rule).
  - B2.1 (S18) drizzle-kit snapshots, alone in its commit. Pending.
  - B2.2 (S11, S16, S19-S22) contracts and migrations (single owner, audit events and target user). Pending, before B2.3 and B2.4.
  - B2.3 (S10-S16, S19-S22) API, parallel with B2.4. Pending.
  - B2.4 (S17) web, parallel with B2.3. Pending.
  - B2.5 docs: decision 0007 (permissions) and README. Pending.
- B3 (S1) pending: branches and audit screen.
- B4 (S1) pending: backups and restore.
- H (S23-S27) specified, pending: after B2 and before publishing the demo. It can run before B3.

## Log
- L1: "ya cuando termines de configurar todo, revisa lo de la fase 0 que todo este bien y si pasa todo sigue con la siguente"
- 2026-11-29 (user): "tambien cuando delegues una tarea , ejemplo una funcionalidad que hay que hacerle backend y frontend le dices a gentle shell que lo haga en parelelo con los agentes worker para ahorrar tiempo", "siempre que vayas a delegar dejale listo el odd , recuerda tu orquestas el implementa".
- 2026-11-29: flow per block: gentle implements, verify agent, native review, corrections to the same agent, then close. Each block must stay reviewable.
- 2026-11-29: B1 round 1 delivered. Parent rerun at b5b459f: lint, typecheck, check:arch 13/13, `npm test` 198 API + 98 web: pass. No AI attribution; commits inside the allowed surfaces; session transcript shows the API and web workers launched in the same turn.
- 2026-11-29: independent verifier over 88638e6..b5b459f. S2, S4, S9 pass; S3, S5, S6, S8 fail; S7 partial. Blockers: V1 (S6) password and token hashes logged through driver errors; V2 (S6) malformed JSON echoes the password in `details` and logs; V3 (S3) parallel logins bypass the throttle; V4 (S3) client-chosen `X-Real-IP` through the published API port bypasses the throttle and can lock out the web client's address; V5 (S3, security defect beyond the spec text) response time reveals existing users; V6 (S5) same host on another port passes the origin check; V7 (S8) server field errors are not next to their fields; V8 (S8) a 502 does not report an unreachable API. Parent confirmed V1-V6 by reading the cited code.
- 2026-11-29: also in the correction round: TRUNCATE empties the audit log (S7) and an overlong or NUL username returns 500.
- 2026-11-29: advisories left open: app database role is superuser and table owner; failed logins of unknown users have no business and 429 attempts are not audited; pool `error` unhandled (predates B1); signed-in shell survives revocation until focus; lockout of a known username by 5 failures; guard does not check `is_active` (check before B2); `package.json` allows Node below 24.7 although argon2 needs it; setup hashes before checking and `/auth/session` has no `Cache-Control`.
- Next: correction by the same agent, recheck limited to these findings, then native review.
- 2026-11-29: correction round 1: commits 5225b69, 68aff92, 81bb9df, fe3bd44, 305b36a. Parent rerun at 305b36a: lint, typecheck, `npm test` 215 API + 108 web: pass.
- 2026-11-29: recheck limited to the findings: V1-V3, V5-V10 closed with live probes; migration 0002 applies over existing data. V4 still open: with default Compose settings the API port is published, direct callers appear as the Docker gateway (inside the trusted 172.16.0.0/12), so rotating X-Real-IP avoids 429 and spoofing the web client address locks out the owner. An explicitly empty IDENTITY_TRUSTED_PROXY_CIDRS falls back to the default ranges. The committed V4 probe never exercises the Compose default. Second correction sent for V4 only.
- 2026-11-29: new advisories from the recheck, left open: under 1500+ concurrent logins on one username, session checks exceed 5 s and 3000 produced some 500s (likely pool connections held while waiting for the throttle lock); 500 logs carry only the error class; a NUL inside a username is stripped and input past 40 characters is ignored at login; an explicit :443 or :80 in Host is refused behind a TLS proxy.
- 2026-11-29: correction round 2 (V4): commit 30fb61d. The API publishes no host port (the web proxy is the only entry) and an explicitly empty IDENTITY_TRUSTED_PROXY_CIDRS trusts nobody. Parent live check on a fresh default stack: rotating spoofed headers give 429 from the 6th, two simultaneous clients are throttled separately, the owner signs in from another client, a container on another network cannot reach the API, the empty override stays empty. `npm test` 220 API + 108 web: pass. All verifier blockers are closed. A process on the Docker host can still reach container addresses directly (advisory).
- Next: native review.
- 2026-11-29: native review of the whole block (88638e6..HEAD) unavailable: lens_context_budget_exceeded; 091fa6f (lockfile churn) and e2efcfb (4535 lines) also exceed it alone. User granted three smaller candidates; all approved and acknowledged: persistence 091fa6f..781b1a1 (review-94b259faba7a6474, reliability), web e2efcfb..6ea7bd4 (review-4cbb87e7d676205c, risk+resilience+reliability), corrections e007ad2..30fb61d (review-3451302a0f8fed52). NOT natively reviewed: 091fa6f and the API module commit e2efcfb (covered by the independent verifier; only its later corrections were reviewed).
- 2026-11-29: non-blocking review findings, later work. Persistence: no drizzle-kit snapshots under drizzle/meta, so the next `db:generate` would likely recreate existing tables (confirmed by the parent: only `_journal.json`); weak statement-breakpoint test; applyMigrations/CLI behaviour test noted missing in that slice; TRUNCATE gap (fixed later by 0002). Web: focus revalidation can restore the signed-in shell after logout (session-provider.tsx); a 2xx non-JSON body reports unreachable; offline help is hidden when the API is down at boot; `details` shape is not validated. Corrections: the throttle lock holds pool connections through argon2 (same as the flood advisory); explicit default port in Host is refused behind TLS; a non-400 array message is labelled VALIDATION_ERROR; login truncates usernames to 40 characters.
- 2026-11-29: rule from B2 on: delegate small work-unit commits so each fits the native review budget (slices of 2248 lines passed, 4535 did not).
- 2026-11-29: `.env.example` edited by the user, checked against compose.yaml and the API config from the output the user pasted, committed in 62b0817.
- 2026-11-29 (user): "si deja el odd listo pero no delegues dejalo todo listo para continuas en otro momento"
- 2026-11-29: B2 specified from the code at 120330e. `SessionService.resolve` does not read the user (`is_active` only checked by `current`); `drizzle/meta` holds only `_journal.json`.
- 2026-11-29: delivery notes for B2. Commits of at most about 600 authored changed lines, one behaviour each, tests with their code: native review rejected 4535 lines in one commit and the lockfile-heavy contracts commit, while slices up to 2248 lines passed. No new dependencies expected; any lockfile change goes alone and is reported. Verification must exercise the shipped Compose defaults (in B1 a regression test passed while the shipped configuration stayed vulnerable).
- Resume here: (1) get D1-D3 from the user and update S11/S15; (2) check the draft `~/Trabajo/Tesis-worktrees/.bridge/inbox/mipyme-p1-b2.md` against any change and `bridge.sh lint mipyme-p1-b2`; (3) `bridge.sh send gentle mipyme-p1-b2 /home/ranta/programacion/mipyme-os` and `bridge.sh wait` in the background (do not edit bridge.sh while a wait runs); (4) on the report: check delegation and commits, rerun a check, independent verifier over the whole document, then native review per slice (consent is the user's); corrections to the same agent; (5) close. Review base for B2: the commit that adds this specification.
- 2026-11-29 (user): "todo lo pendiente dejalo listo para cuando empecemos directo sea directo a codigo". Taken as: D1-D3 stand as proposed and the next session starts by delegating B2, without further questions.
- Start here (replaces the earlier "Resume here" note): run `bridge.sh lint mipyme-p1-b2`, then `bridge.sh send gentle mipyme-p1-b2 /home/ranta/programacion/mipyme-os`, then `bridge.sh wait mipyme-p1-b2` in the background (do not edit bridge.sh while it waits). On the report: check delegation (two parallel writers) and commit sizes, rerun a check, independent verifier over this whole document (B2 scope), then native review per commit slice (consent is the user's); corrections to the same agent; close. Review base for B2: the commit HEAD points to when the task is sent. B3, B4, catalog and inventory are specified later, while the previous block is being implemented.

- 2026-11-29 (user): "continua". B2 delegated to gentle-shell (task mipyme-p1-b2). The review base for B2 is the commit that adds this line.
