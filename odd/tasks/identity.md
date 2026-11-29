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
- B1 (S2-S9) delegated to gentle-shell, pending: contracts and persistence first, then API and web writers in parallel.
- B2 (S1) pending: user management, roles and permission guard.
- B3 (S1) pending: branches and audit screen.
- B4 (S1) pending: backups and restore.

## Log
- L1: "ya cuando termines de configurar todo, revisa lo de la fase 0 que todo este bien y si pasa todo sigue con la siguente"
- 2026-11-29 (user): "tambien cuando delegues una tarea , ejemplo una funcionalidad que hay que hacerle backend y frontend le dices a gentle shell que lo haga en parelelo con los agentes worker para ahorrar tiempo", "siempre que vayas a delegar dejale listo el odd , recuerda tu orquestas el implementa".
- 2026-11-29: flow per block: gentle implements, verify agent, native review, corrections to the same agent, then close. Each block must stay reviewable.
