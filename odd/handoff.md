# mipyme-os: project handoff (written 2026-12-03, at commit cc9c59d)

Read this first if you are an agent taking over. It says where the project stands, what comes next, how the user wants the work done, and what went wrong before. The feature documents are the source for requirements: `odd/tasks/identity.md` (Specs S1-S53, Tasks, Log) is the finished module and the model to copy for the next ones. This file is not a feature document: it holds no Specs, and it never replaces the Log of a feature.

Language: the user speaks Spanish (warm Rioplatense, voseo). Talk to them in Spanish, short answers, one question at a time and then stop. Every technical artifact (code, comments, tests, commit messages, ODD documents, task files) is in English; user-facing app copy and the README are in neutral Spanish. Use they/them for anyone whose pronouns are not stated.

## 1. The project

- **What**: a complete app to manage a Cuban MIPYME (small private business) that sells anything. NestJS API + React 19/Vite/Tailwind 4 panel + PostgreSQL 18, modular hexagonal monolith, npm workspaces, Docker Compose.
- **Why**: it is the user's student portfolio and solves a real problem. A small, finished, demonstrable v1 beats a half ERP. Phase 1 closes with a local Docker install; an online demo with fictitious data comes later; an online store is phase 7.
- **v1 scope** (docs/plan.md section 0): sell, know what is left, how much money must be in the cash box per currency, how much was earned, even without internet. Phases 0 to 2 plus a basic dashboard (sales, margin, low stock, cash close). Phases 3 to 6 are the roadmap.
- **Must show**: proven stock concurrency, offline idempotency (`client_op_id`), multi-currency money, architecture enforced in CI.
- **Not a certified fiscal system**. Legal rules are configuration with validity dates and are NOT validated by an accountant (docs/investigacion-cuba.md section 7 lists what is unverified; gacetaoficial.gob.cu answers 403 to automated clients, do not retry it).
- **Business rules** (README "Reglas de negocio clave", docs/plan.md section 3): everything hangs from `business_id`; stock never negative without explicit owner permission; every stock exit references a document; sale, stock exit and cash movement are ONE transaction; stock protected by locks and constraints with concurrency tests; nothing is deleted, it is cancelled with an inverse document; money is `numeric`/decimal.js, never `number`; rates and caps are data with `valid_from`/`valid_to`.

## 2. Where things stand (2026-12-03)

- Repository: `/home/ranta/programacion/mipyme-os`, GitHub `Ranta2025/mipyme-os`. Branch `feat/phase-1-identity` and `main` are both at `cc9c59d` and pushed. CI (GitHub Actions: lint, types, unit tests, boundaries, build, integration against PostgreSQL 18) was green at `d5ecde9`; the run for `cc9c59d` was still in progress when this was written: check with `gh run list --limit 3`.
- **Phase 0 (foundation)**: done and merged (`odd/tasks/mipyme-os-foundation.md`, decisions 0001 and 0005). One task is still pending there: **T5, UI mockups before product screens** (docs/plan.md section 5 says screens are validated with mockups before coding them).
- **Phase 1, module Identity**: complete. Blocks and rounds, all with independent verify and approved native review:
  - B1 first start, login, opaque sessions, append-only audit (decision 0006).
  - B2 users, roles and the permission matrix (0007).
  - H1 and H2 hardening: bounded login in three phases, limited application database role `mipyme_app`, pool error handling, nginx resolver (0008, 0009, 0010). H2 has one documented review gap: commits `6c391f6..f6aaf4c` (part 4) have no native approval because `f6aaf4c` did not typecheck on its own; the final tree is covered by the recheck and the next slices.
  - B3 branches (always a main branch "Principal"), audit read API and screen, owner only (0011).
  - B4 backups and restore: `backup` service with tested restore, `restore` tool service, status file read by the API, "Respaldos" page (0012).
- Not built yet from the plan: **Catalog**, **Inventory** (both phase 1), then phase 2 **Cash and POS**, **Purchases**, then the dashboard. Nothing of them exists in code.
- Test counts at `cc9c59d`: contracts 26, API 490, web 258 (unit, `npm test`); 164 integration tests (`npm run test:integration`, needs a disposable PostgreSQL); 49 backup script tests (`npm run test:backup`, needs Docker). `npm run lint`, `typecheck`, `check:arch` (13 fixtures, 11 rules), `build` and `db:generate` (no drift) are green. Migrations `0000` to `0005` in `apps/api/drizzle`.
- Decisions: `docs/decisiones/0001, 0005 to 0012` (README index in the same folder).
- The user's own stack runs on their machine in Docker: containers `mipyme-os-*`, volume `mipyme-os_postgres-data`, ports 8180/5432, plus an unrelated `salon-minio` (9000/9001). They are NOT yours: see section 6.

### What the user still has to do (tell them again if not done)
- Add to `.env.example` (you cannot read or write `.env*` files; the user edits it): `POSTGRES_APP_USER=mipyme_app`, `POSTGRES_APP_PASSWORD=mipyme_app` (change it for any real or online deployment: the default is guessable), `BACKUP_DIR=./backups`, `BACKUP_CHECK_SECONDS=900`, `BACKUP_INTERVAL_HOURS=24`, `BACKUP_KEEP=14`. Then `docker compose up -d --build`. Their local image tag `mipyme-os-api:latest` was overwritten by test builds in earlier rounds, so the rebuild is needed.
- Point `BACKUP_DIR` at an external disk when they run it for real, and protect that disk (backups hold password hashes, audit addresses and all business data; the app does not encrypt).

## 3. What comes next

The user's last instruction on workflow: finish B4, push (done), leave this handoff, and continue "from another agent". The next feature is phase 1 **Catalog and Inventory**; the identity ODD header already says "Catalog and inventory get their own documents".

Suggested route (propose it to the user, one question at a time, do not decide product scope alone):
1. Read docs/plan.md (sections 1 to 5), docs/investigacion-cuba.md (sections 1 to 6 for rules; section 7 is unverified) and `odd/tasks/identity.md` (Specs and the Log entries of B3 and B4 show the exact style and the lessons).
2. Run the **idea-challenge** skill on the plan before building (user rule): the Catalog and Inventory design is where the product's weight sits (units and conversions, variants, weight sales, lots and expiry, serial numbers or IMEI, combos and services, kardex, cost method, warehouses, transfers, counts, shrinkage, lots).
3. Do **T5 mockups** with the user first for the screens of this module (product list and form, stock by warehouse, kardex, transfer, count). The plan says screens are validated with mockups before coding; if a real shop owner in Cuba can see them, even better.
4. Write `odd/tasks/catalog.md` and `odd/tasks/inventory.md` (or one document with blocks if the user prefers) following the format in section 5. Proposed blocks, to be confirmed: C1 catalog core (products, categories, units and conversions, barcodes), C2 price lists and price-change audit ("only an authorised role edits prices; who and how much is recorded"), I1 warehouses and kardex with locks and concurrency proofs (`SELECT ... FOR UPDATE`, stock never negative), I2 transfers, counts, shrinkage, lots and expiry. Each block ends with docs, independent verify and native review like B1 to B4.
5. Keep the public API of Catalog and Inventory as the only way other modules reach them (docs/plan.md section 2, last paragraph), emit business events from phase 1 so accounting can connect later, and add the new permissions to the one table in `packages/contracts` (decision 0007 documents it and the lock order).
6. Reuse the identity vertical as the pattern for every module: `domain`, `application/ports`, `infrastructure` (repositories calling `currentTransaction()` on every statement), `interface` (controllers with `@RequirePermission`), shared DTOs in `packages/contracts`, web feature under `apps/web/src/features/<name>`, Spanish error messages in the common envelope, `Cache-Control: no-store` for session-bound reads.

## 4. Repository map

- `apps/api/src/{kernel,platform,modules/<feature>/{domain,application,infrastructure,interface}}`: API. Platform holds config, database (migrate, application role, UnitOfWork), http, logging, health.
- `apps/web/src/{app,features/<name>,shared}`: panel. `packages/contracts`: DTOs, capabilities, error codes shared by both (built by `npm run build:contracts`, which `npm run lint` now runs first because `dist` is git-ignored).
- `apps/api/drizzle`: migrations generated with drizzle-kit; never edit an applied one; commit the snapshot; check the generated SQL (drizzle-kit emitted schema-qualified `"public".x` foreign keys once and they had to be stripped).
- `scripts/backup`: sh scripts of the backup and restore services with Node tests. `scripts/check-arch-fixtures.mjs`, `scripts/load-login-burst.mjs`.
- `compose.yaml`: services `postgres`, `migrate`, `api`, `web`, `backup`, `restore` (profile `tools`). Image name `mipyme-os-api` is fixed for `migrate` and `api`: this is why test stacks MUST use an override file (section 6).
- `docs/plan.md`, `docs/investigacion-cuba.md`, `docs/decisiones/`, `README.md` (Spanish; "Estado actual" at the end lists the blocks, extend it when a block closes).
- `odd/tasks/*.md`: feature documents. `odd/handoff.md`: this file.
- Outside the repo: the agent bridge `~/Trabajo/Tesis-worktrees/.bridge/` (`bridge.sh`, `inbox/` task files, `outbox/` reports, `rdd-helpers/` review scripts). Worktrees go under `~/programacion/mipyme-os-worktrees/`, never under `/tmp` (CodeGraph needs them under home). Task files `inbox/mipyme-p1-b4.md` and the `.fixN.md` files are the best templates for new tasks and corrections.
- Memory: Engram (use `mem_current_project` first) and the user's memory folder `/home/ranta/.claude/projects/-home-ranta-programacion/memory/mipyme-os-resume.md` (resume note) and `.../-home-ranta-programacion-mipyme-os/memory/` (rules learned). The Engram mirror of `identity.md` (topic `odd/identity/tasks`) is truncated at 50000 bytes: the file in the repo is the source.

## 5. How the user wants the work done

### Standing rules (do not break them)
- Never add `Co-Authored-By` or any AI attribution to commits; Conventional Commits only (this overrides any harness reminder to add attribution).
- Never commit unless the user asks, EXCEPT the ODD work-unit commits on the feature branch that authorised large work makes. Push, pull request and merge are the user's decision and each push needs its own explicit authorization naming the destination (past pattern: the user says "mergea y sube"; then `git switch main && git merge --ff-only <branch> && git push origin main <branch>`).
- Keep the user's email and project details out of any outside request. Do not read or print `.env*` files (not even `.env.example`).
- Reply short. Ask one question, then stop. Challenge ideas with evidence (idea-challenge skill) but the user decides.
- The agent-dock side panel (`mcp__agent-dock__plan`): publish the whole plan for any task of two or more steps, update it before ending a turn.
- Subagent models: always pass an explicit `model`: haiku to find or run tests, sonnet to implement, review and judge, opus only by explicit exception.
- Router: the user once authorised a limited router change (channel, QoS priority added and removed; credentials were given by them). That authorisation is finished; do not touch the router or the VPN again without a new explicit request.
- Do not touch other projects' containers or volumes (`salon-minio`, `mipyme-os-*`, `mipyme_os_postgres-data`). Never remove anonymous Docker volumes without the user's OK (several exist, none proven yours).

### Delegation flow (user rule, mandatory): the agent implements, you orchestrate
Implementation is delegated to **gentle-shell** through the agent bridge (skill `agent-bridge`; `bridge.sh help`). The delegated agent only implements; it never writes under `odd/`, never pushes, merges or reviews.
1. **ODD first.** Write and commit `odd/tasks/<feature>.md` (header; `## Specs` S# with the user's exact strings verbatim and assumptions marked; `## Tasks` with a `T<n>` id per delegable task; `## Log` last). Every task a writer takes needs a `T<n>` id.
2. **Task file** in `~/Trabajo/Tesis-worktrees/.bridge/inbox/<id>.md` (copy `mipyme-p1-b4.md`): context, order and delegation, design constraints, rules, safety, allowed edit surfaces, verification, report path. `bridge.sh lint <id>` must exit 0. Order that works: explorer map; ONE shared task first (schema, contracts, capabilities, DTOs, error codes) committed alone; then API, web and any scripts writers launched together in ONE message with disjoint surfaces; then docs. The harness admits a writer only when the prompt's first line is `Spec: odd/tasks/<feature>.md, T<n>, S#... Read until ## Log.` and the "allowed edit surfaces" section holds only paths or globs, one per line.
3. `bridge.sh send gentle <id> <repo>`; then `bridge.sh wait <id>` in the background and end the turn (never poll). A free agent is reused; otherwise the bridge opens a new herdr workspace that stays open until `bridge.sh close <id>`. The workspace stays open after the report: corrections go to the SAME agent with `bridge.sh followup <id> <file> --no-confirm` (file in `inbox/<id>.fixN.md`). Do not edit the worktree while the agent works. A new task is a new workspace; a second simultaneous agent only if the bridge's RAM gate allows (8 GB machine).
4. **Verify the delegation**: read the newest `.jsonl` under `~/.gentle-shell/agent/sessions/--home-ranta-programacion-mipyme-os--/` and count `subagent_run` calls by agent: one `gentle-ai-explore`, the shared task alone, the parallel `gentle-ai-worker` writers in the same message id, no `pkill`/`killall`/`fuser`/`kill ` command. Check commits for AI attribution, surfaces, that every commit typechecks, and that new env variables are reported (not written).
5. **Your own spot check**: `npm run lint`, `typecheck`, `check:arch`, `timeout 280 npm test` (and `npm run test:backup` when scripts changed). One at a time.
6. **Independent verifier**, always (user rule), as a new Agent (model sonnet, run in background): give it the whole feature document, the review base, probes by spec and the safety rules below; it never edits the repo. Blockers go back to the same gentle-shell in ONE correction batch, then ONE recheck limited to those blockers; a second correction only if the same blocker still fails; a new finding does not earn one by itself (log it, or fold small ones into the batch if the user's purpose is clearly served). If the user interrupts, background subagents die and a stopped agent cannot be resumed: clean its leftovers by exact name and relaunch only after the user says to continue.
7. **RDD (receipt-driven development, native review)**, always, after verify. See section 5.1. The consent is the user's: relay the envelope with AskUserQuestion, never answer it yourself.
8. Close only when verify and RDD passed and the ODD Log records it: `bridge.sh stage <id> verified`, `stage <id> reviewed`, `bridge.sh close <id>`. If verify or review cannot run or is declined, keep the workspace open, tell the user, use `close <id> --abandon "<reason>"` only on their decision.
9. Record in the ODD Log (verbatim user decisions with date, verify evidence, review ids, open warnings), update the resume memory, and report briefly.

### 5.1 Native review, step by step (RDD)
Switch: `gentle-ai review mode status` (on by default; the user owns it). Review slices are commit ranges; a slice's TIP must typecheck on its own, and a slice should stay under about 2400 changed lines (3180 was too big).
1. `gentle-ai review assess --cwd <worktree> --agent claude-code --base-ref <prev tip> --committed-only --escalate-item <1-6> --escalate-reason "<one line>" --json`. Name the high-risk item you know applies (1 data/migrations, 2 security, 3 contracts, 4 concurrency, 5 delivery/CI, 6 untestable). `review_due` true means a review is due; `passive` (docs only) needs none.
2. Choose lenses per what was touched (risk, resilience, readability, reliability) and run the STATUS command the assessment returns with `--lenses a,b --lenses-reason "..."`, then the returned START: it returns a consent envelope (granted / declined).
3. Relay it to the user losslessly with AskUserQuestion (max 4 questions per call; split into two calls if there are more slices). Run only the invocation they select.
4. Granted: run the returned status, then the capture commands for all reviewers concurrently from the slice worktree, then the exact acknowledgement the final closure returns. The helper scripts in `~/Trabajo/Tesis-worktrees/.bridge/rdd-helpers/` automate this: `start.py <slice> <lenses> "<reason>"` (reads `assess-<slice>.json` from its own folder, so copy them next to your assess output), `pipeline.py <slice>...` (granted start, status, concurrent reviewers, acknowledgement; it expects the slice worktree at `~/programacion/mipyme-os-worktrees/probe-h2<slice>`; edit the path if you change the convention), `claims.py` and `rv.py` to read findings and re-run a status.
5. `correction_required` means candidate-caused severe findings: read them from the `correction_request` in the status continuation, send them to gentle-shell as a correction round (the native correction cannot be applied to a review-only commit), then re-review from the final tree with a new lineage.
6. The Stop hook reminds about "unreviewed candidates" for the whole range since the last reviewed boundary; if you have already reviewed it by slices, say so and do not start a whole-range review.
7. **Interleaved history** (several areas touched in the same commits, with correction rounds): do not review raw commits (a defect fixed three commits later still blocks the earlier slice, as H2 part 4 showed). Build a review-only chain in a temporary worktree: start at the spec commit, then one commit per area made with `git restore --source=<HEAD> --staged --worktree -- <paths>` (contracts+API, scripts, tests, web), check that what is left out is only docs and ODD, create one detached worktree per tip, assess, review, then remove the worktrees. Say in the consent text that the slices are the final state of each area, not history commits (B4 did this).

### 5.2 Writing the Specs
Specs quote the user's exact strings; assumptions are marked and listed in one line per block; each S# is testable and names the observable effects (status codes, messages, persisted data, privileges). A requirement change appends the user's words verbatim to the Log, rewrites only its S#, reopens only its task. Risk lines per task name the high-risk items (1 to 6). Tests are test-first (observe RED), through the public interface, with the limited database role for anything security-related.

## 6. Safety rules (put them word for word in every task file, correction file and verifier prompt)
- Never `pkill`, `killall`, `fuser -k`, or kill a PID found with `ps`/`pgrep`: containerised processes show on the host. A writer once ran `pkill -f apps/api/dist/main.js` and killed the user's real API. Stop only processes you started, by the PID saved at launch (`$!`).
- `mipyme-os-*` containers, the volume `mipyme-os_postgres-data` and `salon-minio` are the user's: no stop, restart, exec, requests or removal; their ports (8180, 5432, 9000, 9001) are taken. Never run a prune command or delete a volume you cannot prove you created in this task.
- `compose.yaml` names the API image `mipyme-os-api` for every project, so a test stack overwrote the user's image tag once. For every `docker compose` command use `--env-file /dev/null` and an override file kept outside the repository (`-f compose.yaml -f /tmp/<yours>.yaml`) that sets `image:` of `migrate` and `api` to a name of your own (`mipyme-p1-api`).
- Use only your own ports for disposable stacks: 55433 (database), 18180 (web); an old-schema stack on 55434/18181.
- Remove disposable containers with `docker rm -f -v <exact name>` so no anonymous volume stays; `down -v` for your own compose project. Test backup folders are `mktemp -d` (they hold password hashes and may be root-owned: remove them through a throwaway container).
- No remote operations from delegated agents; they never read or write `.env*` files (they report new variables, the user edits `.env.example`).
- Every test run has `timeout`; the machine has 8 GB shared with the desktop; Docker one thing at a time; if a run hangs, bisect, do not rerun unchanged. A bridge guard kills any process above `BRIDGE_MAX_CHILD_MB` (2048) in a task repository.

## 7. Lessons from this project (do not repeat)
- A fix for one blocker must not be completed inside another commit: `f6aaf4c` (H2) and `1dc6515` (B3) did not typecheck alone, which makes review slices unusable. Tell writers every commit must typecheck and pass the tests it touches.
- Writers that skip test-first (T15 of B3) produce specs that need an adversarial read; ask for RED evidence in every writer prompt and say where it was impossible.
- Ask for backend and web writers in ONE message with a shared contract task committed first; a combined scripts writer that is too big fails on infrastructure (network, timeout): split it by surface.
- The ODD append script once wrote a literal `\n` instead of a newline (fix before committing); `rm -rf "$(cat file)"` is blocked by the safety check: remove the literal path.
- Documentation must match what really works: B4's README claimed an older backup restored in place like the other paths until the verifier proved it did not. Spot-run every printed command.
- Silent failure is the worst failure for a backup (bad env value, unwritable folder, full disk, stale status): the status must always tell the truth.
- The migration is the risky part of a block: prove it by upgrading a volume that holds data created with the previous commit, then running migrate twice.
- The first CI run on `main` failed at lint because `packages/contracts/dist` is git-ignored: always build contracts before lint (fixed in `package.json`).

## 8. Open follow-ups (none blocks; most are in the Logs of `identity.md`)
- **Review gap**: H2 part 4 (`6c391f6..f6aaf4c`) has no native approval; B4's first scripts review (`review-9a8b78c8bd38052c`) ended `correction_required` and was replaced by a second one after round 3; the first tests slice was never started because the final one superseded it.
- **Backups**: no `lock_timeout` in the restore (a held lock makes `DROP SCHEMA` wait forever) and a small race between the session check, the pre-restore dump and the restore; dumps are root-owned 0600 (copying to USB on Linux needs `sudo`, documented); `is_backup_due` trusts the newest name with a `.sha256`, so after a discarded corrupt dump and a failed attempt it logs "nothing to do" until the interval passes (status stays honestly `failed`); stray psql output after a restore; cosmetic differences of the restored `public` schema (privileges identical); orphan `initdb` after `kill -9` untested; no application-level encryption (disk encryption advised) and the backup service uses the owner credentials (a read-only backup role is an improvement); no cloud or off-machine copy beyond the chosen folder (the plan lists cloud access from Cuba as a risk to verify per provider).
- **Branches and audit**: `PATCH /branches/:id` is a full replacement (omitted fields are cleared); the audit shows a branch's current name, not its name at event time; no integration tests for keyset ties, for a failed branch insert rolling back setup, or for the restore race; 40P01 and 55P03 are not mapped to a retryable answer; phone input lacks `inputMode`.
- **Login hardening (H2)**: slot leak on commit failure, mark-before-commit, a multi-replica limit of the in-memory marks, the S23 timing under load was not demonstrated on this machine (re-measure on an idle one), the load script's NaN case.
- **Not verified anywhere**: Windows with Docker Desktop, a real external disk, browser rendering of the new screens at 360 px and in dark mode (reviewed by reading only), accessibility audit.
- **Environment unknowns**: the cause of the Wi-Fi drop after the router change was never established; the VPN path showed packet loss of 10 to 20 percent while the router showed 0.
- **Plan items**: T5 mockups, legal items without verification (accountant and Gaceta), online demo (set `POSTGRES_APP_PASSWORD`, `IDENTITY_SESSION_COOKIE_SECURE=true`, a backup folder strategy), phase 7 online store (needs an internet-reachable server: decide sync versus exposing the local server in its own phase).

## 9. Resume checklist
1. `git -C /home/ranta/programacion/mipyme-os status --short` (expect clean), `git log --oneline -5`, `gh run list --limit 3`.
2. Read this file, then `odd/tasks/identity.md` Specs S44-S53 and the last Log entries, then the user's resume memory note.
3. `mem_current_project`, then `mem_search` for the feature topic before asking the user anything already decided.
4. Check the bridge: `~/Trabajo/Tesis-worktrees/.bridge/bridge.sh status` (no open task expected), `docker ps -a` (only the user's containers), `git worktree list` (only the main one).
5. Ask the user one question: which module or step first (suggested: T5 mockups for Catalog and Inventory, then the Catalog ODD). Do not start building before the Specs exist in the ODD and the user has seen them.
