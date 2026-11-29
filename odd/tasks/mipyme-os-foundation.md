# mipyme-os-foundation
Objective: start the Cuban MSME management app. Branch: feat/phase-0-foundation. Delivery: ask-on-risk. Test runner: Vitest (`npm test`, `npm run test:integration`).

## Specs
- S1: "vamos a hacer el proyecto de la descripcion del readme", "una aplicacion que gestione una mipyme en cuba que sea bien completa".
- S2: "el stack tecnologico que usaremos sera nestjs para el backend y react en el frontend con ts", "postgres para bases de datos, y alguna dependencia mas dependiendo de loq ue planifiquemos".
- S3: "en la arquitectura que sea hexagonal va a ser un proyecto que escala bastante, en gentle-shell hice una skill global, para la arquitectura de como organizarla buscala y registrala aqui , modificala si lo crees necesario siempre y cuando la mejore".
- S4: "busca informacion verificada de todo lo que maneja una mipyme grande en cuba actualmente, todo el registro que lleva y de ahi saca todo a implementar".
- S5: "el diseno que sea moderno busca referencia de disenos que sea facil para el usuario y comoda y rambien en la parte de el panel de la mipyme que los acomode que sea facil de manejar".
- S6: "la mipyme vende de todo , osea no hay un producto fijo".
- S7: "las principales tecnologias que uso son nestjs, express siempre con ts, en forntend react, y tambien gin de go" (skill); "la idea de la aplicacion es una para portafolio soy estudiante y quiero tener proyectos buenos pero que solucionen problemas reales".
- S8: "si me parece perfecto y mas adelante se puede incluir tienda virtual tambien. dale empieza, la implementacion delegasela a gentle-shell". Approved: portfolio v1, local install plus online demo. Online store: roadmap only.

## Tasks
- T1 (S3) inline, done: skill improved to v1.1 and registered in `.atl/skill-registry.md`.
- T2 (S4) inline, partial: `docs/investigacion-cuba.md`; official gazette not readable, section 7 pending.
- T3 (S1, S2, S5, S6) inline, done as draft: `docs/plan.md`, README. Deployment approved (S8).
- T7 (S7) inline, done: skill v1.2 (Express and Gin references); portfolio v1 scope in the plan.
- T4 (S2, S3, S8) delegated to gentle-shell, verified: phase 0 scaffold, commits 9ae9bbb..a0c65c5; fixes d372551, 03353c6, 2797dc1, 7c00df8, 13bc2d1. Pending: `.env.example` (README depends on it).
- T5 (S5) pending: UI mockups before product screens.
- T6+ pending: one task per module phase in `docs/plan.md`.

## Log
- L1: "vamos a hacer el proyecto de la descripcion del readme , a ver la idea es una aplicacion que gestione una mipyme en cuba que sea bien completa, el stack tecnologico que usaremos sera nestjs para el backend y react en el frontend con ts, con eso sera suficiente, postgres para bases de datos, y alguna dependencia mas dependiendo de loq ue planifiquemos, ahora en la arquitectura que sea hexagonal va a ser un proyecto que escala bastante, en gentle-shell hice una skill global, para la arquitectura de como organizarla buscala y registrala aqui , modificala si lo crees necesario siempre y cuando la mejore, para que va a hacer la aplicacion busca informacion verificada de todo lo que maneja una mipyme grande en cuba actualmente, todo el registro que lleva y de ahi saca todo a implementar, el diseno que sea moderno busca referencia de disenos que sea facil para el usuario y comoda y rambien en la parte de el panel de la mipyme que los acomode que sea facil de manejar, ahora la mipyme vende de todo , osea no hay un producto fijo para que entiendas, empieza"
- 2026-11-28: user's new stack (NestJS) supersedes the README's Go stack. This request also supersedes the earlier note to wait for salon-saas.
- 2026-11-28: gazette returned 403 to automated download; not bypassed. Next: deployment decision, then T4.
- 2026-11-28 (user): "a la skill, las principales tecnologias que uso son nestjs, express siempre con ts, en forntend react, y tambien gin de go , para que tengas en cuenta a ver la idea de la aplicacion es una para portafolio soy estudiante y quiero tener proyectos buenos pero que solucionen problemas reales"
- 2026-11-28 (user): "si me parece perfecto y mas adelante se puede incluir tienda virtual tambien. dale empieza, la implementacion delegasela a gentle-shell". T4 route: delegated (user request).
- 2026-11-28: T4 slice is about 8200 authored changed lines (lockfile excluded). Choose the PR chain strategy only when publishing is requested.
- 2026-11-28: delegation checked in session transcripts (gentle-ai-worker used). No AI attribution in commits. One line in `docs/plan.md` changed outside the writer's surfaces (Drizzle decision), accepted.
- 2026-11-28: independent verifier (high-risk item 5) found B1 kernel->modules and B2 core->platform not rejected by check:arch, B3 unit-of-work half commit, B4 32px touch target. B1, B2, B4 closed on first correction; B3 closed on second (late nested writes, 13bc2d1). Parent rerun at 13bc2d1: `npm test` 117 API + 42 web passed.
- Advisory: a driver handle captured inside a unit and used after it closes still writes (documented in `unit-of-work.ts`); repositories must call `currentTransaction()` per statement.
- Advisories left: money constructor does not enforce the scale-8 limit; `apps/api/Dockerfile` cites a missing decision 0004; bad JSON body echoes parser text in `error.details`.
- Not run: GitHub workflow. `.env.example`: denied by permission settings for both agents; the user creates it.
- 2026-11-28: native review of 85810f3..8c18ff2 unavailable: lens_context_budget_exceeded (no authority created). Needs smaller candidates; pending user decision.
- 2026-11-29 (user): "revisa lo de la fase 0 que todo este bien y si pasa todo sigue con la siguente". Rerun at a822d1a: npm ci, lint, typecheck, check:arch (13/13), 117 API + 42 web tests, 13 integration tests, build, compose up (health ok, web 200, proxy 200, degraded with DB stopped): all pass.
- 2026-11-29: correction: the "missing decision 0004" advisory was wrong; 0004 is in `docs/decisiones/README.md`.
- 2026-11-29: phase 0 closes without native review (budget exceeded) and with `.env.example` still missing. Phase 1 is tracked in `odd/tasks/identity.md`.
