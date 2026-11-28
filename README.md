# MiPyME OS — Gestión integral para empresas privadas cubanas

## Visión
Aplicación para gestionar una MiPyME o empresa privada cubana que vende cualquier
tipo de producto: inventario con kardex, POS que sigue vendiendo sin internet,
compras, clientes y proveedores, tesorería multimoneda, nómina, activos,
contabilidad, cumplimiento fiscal y tableros por rol.

## Stack
- Backend: NestJS 12 + TypeScript (Node 26 LTS)
- Frontend: React 19 + TypeScript + Vite 8, Tailwind CSS 4
- Base de datos: PostgreSQL 18 en Docker Compose
- Monorepo: npm workspaces
- Resto de dependencias: ver [docs/plan.md](docs/plan.md)

## Documentación
- [Investigación: registros y obligaciones en Cuba](docs/investigacion-cuba.md)
- [Plan: módulos, arquitectura y diseño](docs/plan.md)
- [Especificación y tareas](odd/tasks/mipyme-os-foundation.md)
- [Decisiones técnicas](docs/decisiones/README.md)

## Arquitectura
Monolito modular hexagonal, organizado por funcionalidad.

```
mipyme-os/
  apps/api/           NestJS: kernel, platform y modules/<funcionalidad>
  apps/web/           React: app, features/<funcionalidad> y shared
  packages/contracts/ Tipos de la API compartidos por api y web
  docs/  odd/         Documentación y especificación
```

### Fronteras verificadas

`npm run check:arch` cruza el código con las reglas de `.dependency-cruiser.cjs` y
después ejecuta `npm run test:arch`, que escribe un fixture roto por regla en un
directorio temporal: si una regla no rechaza su violación, el chequeo falla.

- Capas de la API: `interface -> application -> domain`; `infrastructure` solo hacia
  `application` y `domain`. Ninguna capa importa en sentido inverso.
- `domain/`, `application/` y `kernel/` no importan `@nestjs/*`, ni paquetes HTTP
  u ORM/drivers.
- Otra funcionalidad se importa solo por `modules/<funcionalidad>/index.ts`.
- Sin ciclos y sin imports entre `apps/api` y `apps/web`.

Las carpetas de cada capa se crean cuando su primer código las necesita: las
reglas ya existen y exigen desde el primer archivo que aparece en ellas.

## Desarrollo local
Requisitos: Node 26 LTS (ver `.nvmrc`) y Docker.

```bash
npm ci                  # dependencias de todos los paquetes
docker compose up -d    # PostgreSQL local
cp .env.example .env    # variables locales
npm run dev:api         # API en http://localhost:3000/api
npm run dev:web         # panel en http://localhost:5173
```

La API lee el archivo `.env` con `process.loadEnvFile()` de Node (sin `dotenv`) y solo
fuera de producción; una variable real del entorno siempre gana sobre el archivo. La
configuración se valida entera al arrancar y el proceso se niega a levantar si algo
está mal: nunca sirve una petición con una configuración inválida.

| Variable | Obligatoria | Por defecto | Regla |
|---|---|---|---|
| `DATABASE_URL` | sí | — | URL de PostgreSQL (`postgres://` o `postgresql://`). El valor nunca aparece en los mensajes de error. |
| `PORT` | no | `3000` | Entero entre 1 y 65535. |
| `NODE_ENV` | no | `development` | `development`, `test` o `production`. |
| `LOG_LEVEL` | no | `info` | `error`, `warn`, `info` o `debug`. |
| `DATABASE_PROBE_TIMEOUT_MS` | no | `1000` | Entero entre 100 y 10000: presupuesto del chequeo de base de datos en `/health`. |

Si falta o está mal una variable, el arranque falla con una línea JSON en `stderr`
(`config.invalid`) que enumera todas las variables inválidas a la vez.

## Comandos
| Comando | Qué hace |
|---|---|
| `npm run lint` | ESLint (flat config) en todo el monorepo |
| `npm run typecheck` | TypeScript estricto en todos los paquetes |
| `npm test` | Pruebas unitarias con Vitest (no necesita base de datos) |
| `npm run test:integration` | Pruebas de integración contra PostgreSQL real (ver abajo) |
| `npm run build` | Compila contracts, API y panel |
| `npm run check:arch` | Fronteras con dependency-cruiser y autoprueba de reglas |
| `npm run test:arch` | Prueba cada regla de frontera contra un fixture roto |
| `npm run format` | Formatea con Prettier |

## API: salud, errores y registros

### `GET /api/v1/health`

Es el único endpoint de la fase 0. Responde **siempre HTTP 200** y el estado va en el
cuerpo:

```json
{
  "app": "MiPyME OS API",
  "status": "ok",
  "uptimeSeconds": 12,
  "checks": { "database": { "status": "up", "latencyMs": 3 } }
}
```

- `status: "ok"` y `checks.database.status: "up"`: la API y PostgreSQL responden.
- `status: "degraded"` y `checks.database.status: "down"`: la API responde y la base de
datos no. Sigue siendo 200 a propósito: un 503 haría que un proxy o un orquestador
retire la API por un problema de su dependencia y confunda «la API está viva» con «la
base de datos está disponible». El cuerpo dice cuál de las dos falla.
- Sin respuesta: la API está caída.

**Qué debe usar cada sonda:** CI y el `healthcheck` de Docker consultan
`GET /api/v1/health` y aceptan HTTP 200; si además necesitan saber de la base de datos,
leen `checks.database.status`. El placeholder `GET /api/health` de la fase 0 se retiró
para no tener dos rutas de salud con contratos distintos.

El chequeo abre una conexión TCP real a `DATABASE_URL` con un timeout corto y habla el
primer paso del protocolo de PostgreSQL (un `StartupMessage` v3); así no confunde
«hay algo escuchando en el puerto» con «PostgreSQL responde». Todavía no se validan
credenciales: eso llega cuando un caso de uso real consulte por el puerto
`UnitOfWork`; el chequeo de salud sigue detrás del puerto `DatabaseProbe` y no cambia
su contrato cuando eso pase.

### Errores

Todas las respuestas de error comparten un sobre estable, sin trazas ni detalles
internos:

```json
{
  "error": {
    "code": "NOT_FOUND",
    "message": "El recurso solicitado no existe.",
    "requestId": "5f0c1f5e-8f0f-4a1e-9d4b-2f0f2b8f0c11"
  }
}
```

- `code` es lo que el cliente usa para decidir; no cambia. Valores actuales:
`VALIDATION_ERROR`, `BAD_REQUEST`, `UNAUTHORIZED`, `FORBIDDEN`, `NOT_FOUND`, `CONFLICT`,
`UNPROCESSABLE_ENTITY`, `TOO_MANY_REQUESTS`, `INTERNAL_ERROR` y `HTTP_<status>` como
último recurso.
- `message` es el texto en español que se puede mostrar al usuario.
- `requestId` es el mismo que llega en la cabecera `x-request-id`; sirve para encontrar
la línea de registro de esa petición.
- `details` aparece solo cuando hay detalle útil: los campos rechazados por el
validador en un 400, o el mensaje propio de una excepción de dominio.

### Registros

Una línea JSON por evento, con `time`, `level`, `msg` y campos:

```json
{"time":"2026-11-28T17:00:00.000Z","level":"info","msg":"http.request","requestId":"…","method":"GET","path":"/api/v1/health","statusCode":200,"durationMs":4}
```

Cada petición recibe un `x-request-id` (se reutiliza el que llega si es seguro) y emite
un evento `http.request` con la latencia; los errores emiten `http.error`, con la traza
solo dentro del registro, nunca en la respuesta. El nivel se filtra con `LOG_LEVEL` y
los errores van a `stderr`.

## Persistencia: puerto `UnitOfWork` y Drizzle

La decisión y sus medidas están en
[decisiones/0001-persistencia.md](docs/decisiones/0001-persistencia.md): PostgreSQL 18
con Drizzle ORM 0.45.4 y `pg` 8.23.1, fijados exactos.

- `apps/api/src/kernel/unit-of-work.ts` es el puerto: `run(fn)`. Confirma al
  resolverse, deshace todo al fallar y, si se llama dentro de otra `run()`, se une a la
  unidad ambiente en lugar de abrir una segunda transacción.
- `apps/api/src/platform/database/` tiene el adaptador: un pool `pg`, el cliente de
  Drizzle y la transacción guardada en `AsyncLocalStorage`.
- Los repositorios de `infrastructure/` piden la transacción con `currentTransaction()`;
  `domain/` y `application/` solo ven el puerto, y `npm run check:arch` lo exige.

## Pruebas de integración

`npm test` no toca la base de datos. `npm run test:integration` sí: los bloqueos
(`SELECT ... FOR UPDATE`), el rollback y el aislamiento solo existen en el servidor.

Usa `INTEGRATION_DATABASE_URL` (o `DATABASE_URL`) y, si no hay ninguna, apunta a una
base desechable en el puerto 55433:

```bash
docker run -d --name mipyme-test-db -p 55433:5432 \
  -e POSTGRES_PASSWORD=mipyme -e POSTGRES_USER=mipyme -e POSTGRES_DB=mipyme \
  postgres:18-alpine
npm run test:integration
```

Cada corrida crea su propio esquema `it_<aleatorio>` y lo elimina al terminar, así que
no toca datos ajenos. Esas credenciales son las mismas por defecto de `compose.yaml`:
una base local desechable, no un secreto. La suite corre en serie (`maxWorkers: 1`) y
falla con un mensaje explícito si no hay base de datos, en lugar de saltear pruebas.

## Reglas de negocio clave
- Todo cuelga de `business_id`.
- Stock nunca negativo sin permiso explícito del rol dueño (configurable).
- Toda salida de stock referencia un documento (venta, ajuste o transferencia).
- Cada venta offline genera `client_op_id`; el servidor la deduplica.
- Anular no borra: crea un movimiento inverso auditable.
- Cierre de caja diario obligatorio antes de vender al día siguiente (configurable).
- Solo un rol autorizado edita precios; queda registrado quién y cuánto.
- Tasas, topes y demás reglas legales son configuración con fecha de vigencia.

## Alcance
Proyecto de portafolio. Primera versión: inventario, caja y POS offline multimoneda, compras y tablero básico.
No es un sistema fiscal certificado.

## Estado actual
Fase 0: monorepo, Compose, CI, reglas de fronteras, configuración validada, registros
JSON, sobre de errores, `GET /api/v1/health` con chequeo real de PostgreSQL y el puerto
`UnitOfWork` con su adaptador de PostgreSQL y pruebas de integración contra una base real
listos. La persistencia elegida es Drizzle (ver
[decisiones/0001-persistencia.md](docs/decisiones/0001-persistencia.md)). El panel sigue
con una pantalla de relleno y los módulos de negocio siguen en
[docs/plan.md](docs/plan.md).
