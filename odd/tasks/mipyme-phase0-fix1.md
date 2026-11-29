# mipyme-phase0-fix1 — phase 0 verifier fixes (HEAD a0c65c5)

Fix exactly the four reproduced blockers, test-first (observe RED, then GREEN). No other changes. All code in English; UI copy neutral Spanish; docs Spanish.

## Specs

- S1 (B1): "`check:arch` accepts `apps/api/src/kernel/**` importing `apps/api/src/modules/**`. Add a forbidden rule in `.dependency-cruiser.cjs` and a broken fixture in `scripts/check-arch-fixtures.mjs`."
- S2 (B2): "`check:arch` accepts `modules/<f>/domain` (also application and kernel: the CORE set) importing `apps/api/src/platform/**` (e.g. platform/database/postgres-unit-of-work). Forbid CORE -> platform, with a fixture."
- S3 (B3): "unit of work half commit. Nested `run()` inserts and throws, the outer `run()` catches it and resolves: both rows are committed. This breaks the contract in `apps/api/src/kernel/unit-of-work.ts` ("a failure anywhere in the unit discards the whole unit"; not a savepoint mechanism). Required behavior: the ambient unit becomes rollback-only, the outer `run()` rejects with a clear error that keeps the nested failure as cause, nothing is committed, and the next `run()` starts clean. Apply the same behavior to the in-memory fake. Add a unit test and an integration test in `postgres-unit-of-work.int.spec.ts` asserting zero rows. Also cover the case where the nested failure comes from a nested call that is not awaited inside a try/catch by the same function (caught by an intermediate level)."
- S4 (B4): "`apps/web/src/shared/offline/connectivity-indicator.tsx` (~line 52) overrides the button to 32px with `h-8 min-h-8`. Remove the override so the 44px minimum holds; add a test that fails with the override."
- S5 (scope): "Update README or docs/decisiones only if a described behavior changes. `.env.example` is NOT part of this task (the user will create it). Commit as separate Conventional Commits per fix area (boundaries, unit of work, web)."
- S6 (verification): "Run one at a time: `npm run lint`, `npm run typecheck`, `npm run check:arch` (new fixtures rejected), `timeout 180 npm test`, `timeout 300 npm run test:integration` (disposable PostgreSQL container, removed afterwards), `npm run build`."

## Tasks

- T1 (S1, S2; route: writer): B1+B2 arch boundaries + fixtures. Commit: boundaries.
- T2 (S3; route: writer): B3 unit of work rollback-only + fake + unit/integration tests. Commit: unit of work.
- T3 (S4; route: writer): B4 connectivity 44px button + test. Commit: web.
- T4 (S5, S6; route: orchestrator): full verification + commits + bridge report. No verify/review subagent.

## Log

- L1 (user request verbatim): "[bridge mipyme-phase0-fix1] Lee y ejecuta las instrucciones de /home/ranta/Trabajo/Tesis-worktrees/.bridge/inbox/mipyme-phase0-fix1.md. Al terminar (o si te bloqueas) escribe tu reporte final en /home/ranta/Trabajo/Tesis-worktrees/.bridge/outbox/mipyme-phase0-fix1.md; ese archivo es la señal de fin para Claude Code. Mantén tu lista de TODO visible (herramienta todowrite): crea al empezar una tarea por unidad de trabajo, marca la actual como in_progress y las terminadas como completed a medida que avanzas."
