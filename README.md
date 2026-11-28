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

## Sistema completo con Docker Compose

Requisitos: Docker con Compose v2. No hace falta Node para esto: la API y el panel
se construyen en imágenes multi-etapa y el stack levanta los tres servicios.

```bash
cp .env.example .env                    # puertos, credenciales y URLs locales
docker compose up -d --build --wait     # PostgreSQL + API + panel
curl -s http://localhost:3100/api/v1/health
# abre http://localhost:8180 en el navegador
```

`--wait` no vuelve hasta que las tres sondas responden: si algo está roto, el comando
termina con error en vez de dejar un contenedor a medias en segundo plano. Después,
`docker compose ps` muestra la salud de cada servicio y `docker compose logs -f api`
(o `web`, o `postgres`) sus registros.

| Comando | Qué hace |
|---|---|
| `docker compose up -d --build --wait` | Construye lo que cambió y levanta todo |
| `docker compose ps` | Estado y salud de los tres servicios |
| `docker compose logs -f api` | Registros JSON de la API |
| `docker compose down` | Para y elimina los contenedores; **los datos se conservan** |
| `docker compose down --volumes` | Además borra el volumen `postgres-data` (empezar de cero) |

### Puertos

| Servicio | Variable en `.env` | Por defecto | URL |
|---|---|---|---|
| API | `API_PORT` | `3100` | http://localhost:3100/api/v1/health |
| Panel | `WEB_PORT` | `8180` | http://localhost:8180 |
| PostgreSQL | `POSTGRES_PORT` | `5432` | `postgres://mipyme:mipyme@127.0.0.1:5432/mipyme` |

Ningún puerto está escrito en `compose.yaml`: los tres se publican desde el entorno.
Para cambiar uno, edita `.env` y ejecuta `docker compose up -d --wait` sin reconstruir
nada: el contenedor se recrea en el puerto nuevo.

Los valores por defecto no chocan con nada del proyecto ni de la máquina: 3100 y 8180
no son los puertos de los servidores de desarrollo (3000 y 5173) y tampoco los que ya
usan otros proyectos locales (`despensa` 3000/8080/5433, `salon-saas` 8080/8081/5432).
5432 se mantiene porque es el mismo PostgreSQL al que apunta el desarrollo local; para
correr dos bases a la vez, cambia `POSTGRES_PORT` en `.env`.

`.env` es opcional para `docker compose` (los valores por defecto ya funcionan) y
obligatorio para el desarrollo local, porque la API que corre en el host sí necesita
`DATABASE_URL`.

### Cómo se hablan los servicios

```
navegador ──► web (nginx, :8180) ──/api──► api (NestJS, :3100) ──► postgres (:5432)
```

El panel pide `/api` a su propio origen y nginx lo reenvía al servicio `api` por la red
privada de Compose, igual que el proxy de Vite en desarrollo. Por eso **la API no tiene
CORS**: un solo contrato de red en todos los entornos (ver
[decisiones/0005-entrega-docker.md](docs/decisiones/0005-entrega-docker.md)).

La sonda de la API acepta HTTP 200 y nada más. Si PostgreSQL se cae, la API sigue viva
y el cuerpo de `/api/v1/health` dice `degraded` con `checks.database.status: "down"`
(ver la sección del endpoint más abajo): Docker no retira la API por un problema de su
dependencia, y quien necesite el detalle de la base lo lee del cuerpo.

Los datos viven en el volumen nombrado `postgres-data` montado en
`/var/lib/postgresql` (la ruta versionada de PostgreSQL 18). `docker compose down` los
conserva; solo `docker compose down --volumes` los borra.

## Desarrollo local

Requisitos: Node 26 LTS (ver `.nvmrc`) y Docker. Es la alternativa cuando se trabaja en
el código: recarga en caliente y sin reconstruir imágenes.

```bash
npm ci                                 # dependencias de todos los paquetes
cp .env.example .env                   # variables locales (puertos, credenciales, URLs)
docker compose up -d --wait postgres   # solo PostgreSQL, sin API ni panel
npm run dev:api                        # API en http://localhost:3000/api
npm run dev:web                        # panel en http://localhost:5173
```

`up -d postgres` levanta únicamente la base; sin el nombre del servicio, `docker compose
up` construiría y arrancaría también la API y el panel en contenedor.

La API lee el archivo `.env` con `process.loadEnvFile()` de Node (sin `dotenv`) y solo
fuera de producción; una variable real del entorno siempre gana sobre el archivo. La
configuración se valida entera al arrancar y el proceso se niega a levantar si algo
está mal: nunca sirve una petición con una configuración inválida.

El panel usa `/api` relativo en desarrollo: `server.proxy` de Vite lo reenvía a
`http://localhost:3000`, así que la API no necesita CORS. Para apuntar el panel a otra
API, define `VITE_API_BASE_URL` (sin barra final) en `apps/web/.env` o en el entorno del
build; en producción ese es el único ajuste de red del panel.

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

## Panel web: base visual, navegación y PWA

Fase 0 deja el panel listo para recibir pantallas de producto: no hay lógica de negocio,
solo la cáscara y las diez páginas vacías del menú.

```
apps/web/src/
  app/                       # router, providers, layout y páginas del shell
    App.tsx  app-routes.tsx  providers.tsx  manifest.ts  styles.css
    layout/                  # AppShell, sidebar, drawer móvil, navegación
    pages/                   # sin conexión y página no encontrada
  features/<módulo>/pages/   # una página por módulo (inicio, vender, inventario, …)
  shared/
    api/                     # sonda GET /api/v1/health
    lib/                     # cn, temas y el registro de los 10 módulos
    offline/                 # proveedor e indicador de conexión
    theme/                   # proveedor y botón de tema claro/oscuro
    ui/                      # componentes copiados al repo (button, drawer, …)
  test/                      # setup de Vitest y helpers de render
```

- **Router: React Router 8 con su API declarativa** (`BrowserRouter` + `Routes`). Es la
  opción que el equipo ya conoce, no necesita generación de código y las rutas de datos
  (`loader`/`action`) siguen disponibles cuando una pantalla las necesite; las pruebas
  usan `MemoryRouter` y no tocan el historial del navegador.
- **Estilo: Tailwind CSS 4 con tokens en CSS** (`src/app/styles.css`) y componentes
  shadcn/ui copiados a `shared/ui` sobre primitivas Radix (`Dialog` para el drawer). Los
  colores semánticos (`background`, `card`, `muted`, `primary`, `ring`, estados) cambian
  enteros con la clase `.dark`; no se importa ninguna hoja de estilos ajena ni fuente
  externa, porque la instalación local funciona sin internet.
- **Objetivo táctil de 44 px:** el token de espaciado `--spacing-touch: 2.75rem` genera
  `min-h-touch`, `h-touch`, `size-touch` y `min-w-touch`. Botones, enlaces del menú y
  controles del encabezado usan ese mínimo (`docs/plan.md`, sección 5).
- **Tema claro y oscuro:** el interruptor guarda la preferencia en `localStorage`
  (`mipyme-os-theme`) y aplica `.dark` en `<html>`. Un script en línea de `index.html`
  aplica el tema antes de que cargue el paquete de React, así que no hay destello blanco
  al abrir; sin preferencia guardada manda el sistema.
- **Conexión siempre visible:** el indicador combina los eventos `online`/`offline` del
  navegador con una sonda periódica (30 s) a `GET /api/v1/health` usando el tipo
  `HealthResponse` de `packages/contracts`. Estados: **En línea**, **Sin conexión** y
  **API inalcanzable**; se anuncia como región `status` con `aria-live="polite"` y ofrece
  «Comprobar ahora». El contador de operaciones pendientes está reservado para la fase 2
  y muestra 0: todavía no existe cola offline (ni Dexie/IndexedDB).
- **PWA instalable con carga sin red:** `vite-plugin-pwa` 2.0.0 (generateSW) precachea el
  shell (`index.html`, JS, CSS, iconos) y registra el service worker desde el propio
  build (`registerSW.js`). El manifiesto es español (`lang: es`, nombre, colores) y los
  iconos se generan en el repo con `node scripts/generate-pwa-icons.mjs` (sin descargas
  externas). La página `/sin-conexion` es el respaldo en español.
- **Accesibilidad:** enlace «Saltar al contenido», focos visibles con `:focus-visible`,
  `aria-label` en la navegación y en el indicador, `aria-current="page"` en el módulo
  activo, Escape y botón de cierre en el drawer (Radix atrapa el foco), hitos semánticos
  (`header`, `nav`, `main`) y objetivos táctiles de 44 px.

El menú sigue el trabajo, no las tablas: Inicio · Vender · Inventario · Compras ·
Clientes · Dinero · Personal · Contabilidad y fisco · Reportes · Ajustes. Cada módulo
vive en `features/<módulo>/pages/` y muestra su nombre y una nota de «Próximamente»
neutra; cuando llegue la pantalla real, reemplaza ese archivo sin mover la ruta.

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

## Dinero: el valor del kernel `Money`

`apps/api/src/kernel/money.ts` es el único tipo con el que se maneja dinero en el
proyecto. Es TypeScript plano (sin Nest, sin ORM, sin driver), inmutable y con la
moneda siempre pegada al importe.

- **Nunca `number`.** Un `number` es un flotante binario (`0.1 + 0.2` da
  `0.30000000000000004`) y `numeric(24,8)` no cabe en 53 bits. El constructor solo
  acepta `string`, `bigint` o un `Decimal` de decimal.js; un `number` se rechaza en
  tiempo de ejecución, aunque sea entero.
- **40 dígitos significativos.** Es la precisión de la decisión
  [0001](docs/decisiones/0001-persistencia.md): con los 20 dígitos por defecto de
  decimal.js un valor de `numeric(24,8)` pierde dígitos. Un valor que necesitaría más
  de 40 se rechaza (`MoneyPrecisionError`) en vez de redondearse en silencio; para eso
  la suma, la resta y la multiplicación se calculan de forma exacta y solo después se
  comprueba el resultado.
- **La moneda no se convierte.** Códigos aceptados: `CUP`, `MLC`, `USD`, `EUR`, `CAD`,
  `MXN`, `RUB`, `CNY`, `GBP` (`MLC` no es ISO 4217, pero es una moneda cubana real).
  Sumar, restar u ordenar monedas distintas falla con `CurrencyMismatchError`; la tasa
  de cambio es una regla de negocio de tesorería, no algo que decida el kernel.
- **El redondeo es explícito.** `add` y `subtract` son exactos; `multiplyBy`,
  `divideBy`, `round` y `allocate` exigen `{ scale, mode }`. No hay modo por defecto:
  quien no puede decir cómo redondear no obtiene un resultado redondeado a escondidas.

| `mode` | Qué hace | Cuándo |
|---|---|---|
| `half-up` | el empate sube: `10.005` a 2 lugares es `10.01` | precios, facturas, caja |
| `half-even` | el empate va al dígito par (redondeo bancario) | agregados, reportes y nómina |
| `down` | hacia cero: `-10.005` es `-10.00` | la regla dice que el cliente se queda el resto |
| `up` | lejos de cero | cobrar el resto a favor de la empresa |
| `floor` / `ceil` | hacia −∞ / +∞ | asimétricos con importes negativos |

`scale` va de 0 a 8 lugares decimales (`MAX_MONEY_SCALE`), que es lo que cabe en una
columna `numeric(*,8)`.

```ts
total = new Money('19.99', 'CUP').multiplyBy('3', { scale: 2, mode: 'half-up' });
// 59.97 CUP
new Money('10.00', 'CUP').allocate(3, 2).map((part) => part.amount);
// ['3.34', '3.33', '3.33']: no se pierde ni un centavo
new Money('10.00', 'CUP').add(new Money('10.00', 'USD'));
// CurrencyMismatchError
```

**Serialización.** `toRecord()` (y `toJSON()`, así que `JSON.stringify(money)` da lo
mismo) produce exactamente la forma que guarda una columna `numeric`:

```json
{ "amount": "1234567890123456.12345678", "currency": "CUP" }
```

`Money.fromRecord()` valida esa forma de vuelta. El importe se escribe como decimal
canónico (sin ceros de relleno: `10.50` es `10.5`), porque un `numeric` guarda un
valor y el número de decimales visibles es una decisión de la interfaz.

**Errores tipados** (todos extienden `MoneyError` y llevan un `code` estable para el
sobre de error de la API): `MONEY_INVALID_INPUT`, `MONEY_UNSUPPORTED_CURRENCY`,
`MONEY_CURRENCY_MISMATCH`, `MONEY_INVALID_ROUNDING`, `MONEY_PRECISION`,
`MONEY_DIVISION_BY_ZERO` y `MONEY_INVALID_ALLOCATION`.

Lo que el tipo **no** hace, a propósito: convertir monedas, aplicar tasas de cambio,
formatear con separadores de miles ni redondear para mostrar. Las tres primeras son
reglas de negocio (tesorería) y la última es de la interfaz.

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
Fase 0: monorepo, Compose de tres servicios con sondas y volumen persistente, CI con
la suite de integración contra PostgreSQL 18, reglas de fronteras, configuración validada, registros
JSON, sobre de errores, `GET /api/v1/health` con chequeo real de PostgreSQL y el puerto
`UnitOfWork` con su adaptador de PostgreSQL y pruebas de integración contra una base real
listos. La persistencia elegida es Drizzle (ver
[decisiones/0001-persistencia.md](docs/decisiones/0001-persistencia.md)). El panel ya
tiene su base visual (tokens, tema claro/oscuro, shell responsivo, navegación con las
diez páginas vacías, indicador de conexión e instalación PWA con carga sin red); la
cola offline de ventas y las pantallas de negocio siguen en [docs/plan.md](docs/plan.md).
