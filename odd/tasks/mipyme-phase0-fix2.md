# mipyme-phase0-fix2 — closed-unit guard (HEAD 2797dc1)

Second and last correction of blocker B3 (unit of work). Test-first (observe RED, then GREEN). No other changes.

## Specs

- S1 (closed guard): "Once the outer transaction finishes (commit OR rollback) the ambient unit is marked closed. Any later use of it from the leftover async context must throw a clear error and leave no row: `currentTransaction()` (or whatever hands repositories their transaction) and a nested `run()` join. A nested `run()` invoked from a closed unit must reject; it must NOT silently open a new transaction. Also guard a transaction handle obtained BEFORE the unit closed and used afterwards, if the adapter design allows that path; if it cannot be guarded, state it in the report and in the contract docs. Same behavior in the in-memory fake. Calls from a fresh context keep working. Keep all existing tests green."
- S2 (tests C+D): "Scenarios reproduced against real PostgreSQL: inside an outer `run()`, start `void uow.run(...)` with a delay before its insert and let the outer callback return. The outer unit commits; the async context still holds that finished transaction, so the late write lands on a released pooled connection in autocommit: C: late nested run inserts and then fails: the row stays committed. D: late nested run just writes: the row is committed, no error at all. Required: unit tests (fake) and integration tests (postgres) for C and D, asserting the late call rejects and zero rows."
- S3 (docs): "Update the contract comment in `apps/api/src/kernel/unit-of-work.ts`."
- S4 (verification): "Run one at a time, report `<command>: <observed result>`: `npm run lint`, `npm run typecheck`, `npm run check:arch`, `timeout 180 npm test`, `timeout 300 npm run test:integration` (disposable PostgreSQL 18 container if the image is present, removed afterwards), `npm run build`."

## Tasks

- T1 (S1, S2, S3; route: writer): closed-unit guard in both adapters + shared kernel helper + unit/integration tests C+D + contract docs. Commit: unit of work (orchestrator commits after reading diff).
- T2 (S4; route: orchestrator): full verification + commit + bridge report. No verify/review subagent.

## Log

- L1 (user request verbatim): "[bridge mipyme-phase0-fix2] Lee y ejecuta las instrucciones de /home/ranta/Trabajo/Tesis-worktrees/.bridge/inbox/mipyme-phase0-fix2.md. Al terminar (o si te bloqueas) escribe tu reporte final en /home/ranta/Trabajo/Tesis-worktrees/.bridge/outbox/mipyme-phase0-fix2.md; ese archivo es la señal de fin para Claude Code. Mantén tu lista de TODO visible (herramienta todowrite): crea al empezar una tarea por unidad de trabajo, marca la actual como in_progress y las terminadas como completed a medida que avanzas."
