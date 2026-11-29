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

## Tasks
- B1 (S2-S9) delegated to gentle-shell, in correction (8 verifier blockers): commits 091fa6f, 781b1a1, e2efcfb, 6ea7bd4, b5b459f; API and web writers ran in parallel.
- B2 (S1) pending: user management, roles and permission guard.
- B3 (S1) pending: branches and audit screen.
- B4 (S1) pending: backups and restore.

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

