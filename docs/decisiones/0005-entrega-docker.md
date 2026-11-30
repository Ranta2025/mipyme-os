# 0005 — Entrega: Docker Compose de tres servicios, mismo origen y puertos en `.env`

- **Estado:** aceptada
- **Fecha:** 2026-11-28
- **Contexto de la tarea:** fase 0, paso 7 (`odd/tasks/mipyme-os-foundation.md`, T4)

## Decisión

`compose.yaml` levanta el sistema completo con tres servicios:

| Servicio | Imagen | Qué hace |
|---|---|---|
| `postgres` | `postgres:18-alpine` | Base de datos con volumen nombrado persistente y sonda `pg_isready`. |
| `api` | construcción multi-etapa de `apps/api/Dockerfile` sobre `node:26-alpine` | Corre `node apps/api/dist/main.js` como usuario `node` y sirve `GET /api/v1/health` contra `DATABASE_URL`. No migra: un servicio `migrate` aparte aplica el SQL y reconcilia el rol de la aplicación antes de que la API arranque (S9, [0008](0008-base-datos-dos-roles.md)). |
| `web` | construcción multi-etapa de `apps/web/Dockerfile` + `nginx:stable-alpine` | Sirve el `dist` de Vite y reenvía `/api` al servicio `api`. |

El panel y la base publican en el host solo puertos que vienen del entorno
(`WEB_PORT` y `POSTGRES_PORT`), con valores por defecto que no chocan con los
servidores de desarrollo documentados (API 3000, panel 5173) ni con los valores
por defecto de los otros proyectos locales (`despensa` 3000/8080/5433,
`salon-saas` 8080/8081/5432): **8180** para el panel. La base de datos sí queda en
5432 porque es el mismo PostgreSQL que usa el desarrollo local, no otra instancia.

**La API no publica ningún puerto en el host.** Se llega a ella solo por el proxy
del panel. La primera versión sí la publicaba (`API_PORT`, 3100) y eso convertía
el freno de ingreso en algo elegible por el cliente: quien llamaba directo
aparecía como la puerta de enlace de Docker, una dirección dentro de los rangos
privados que Compose declara de confianza para `X-Real-IP`, así que podía elegir
su propio cubo con un encabezado en cada petición. La corrección y su porqué
están en [0006-identidad-sesiones.md](0006-identidad-sesiones.md); `API_PORT`
quedó sin uso.

## Proxy en `web`, no CORS en la API

El panel ya usa `/api` relativo en desarrollo y el proxy de Vite lo reenvía a la
API; en la entrega nginx hace lo mismo (`proxy_pass http://api:3000`). Se elige
**proxy, no CORS**, porque mantiene un único contrato de red en todos los
entornos: la API no gana middleware ni una lista de orígenes que configurar, y
no hay una rama de código que solo exista en producción. La alternativa (CORS en
la API) obliga a añadir dependencias y a probar dos caminos, y un origen mal
configurado abre la API a cualquier página.

`VITE_API_BASE_URL` sigue existiendo para apuntar el panel a otra API, pero la
entrega no lo necesita: el bundle publicado habla con su mismo origen.

## Sondas (`healthcheck`)

- `postgres`: `pg_isready`; de él depende `api`.
- `api`: `fetch('http://127.0.0.1:3000/api/v1/health')` aceptando **solo HTTP
  200**; de él depende `web`.
- `web`: `wget -q -O /dev/null http://127.0.0.1/`.

Aceptar 200 en la API es deliberado: `/api/v1/health` responde 200 con
`status: "degraded"` cuando PostgreSQL no contesta, y el contrato del endpoint
(README) separa «la API está viva» de «la base de datos responde». Un 503 haría
que Docker retirara la API por un problema de su dependencia. Quien necesite el
detalle de la base de datos lee `checks.database.status`.

La sonda vive en `compose.yaml` y no en los Dockerfile para tener un solo lugar
donde se leen los tres servicios; los intervalos y los tiempos de gracia son los
mismos en todos.

## Imágenes

- **Multi-etapa con una sola instalación.** La etapa `deps` copia los cuatro
  `package.json` y el `package-lock.json` y corre `npm ci`. La etapa `build`
  compila `packages/contracts` y después la app, y hace `npm prune --omit=dev`.
  La etapa final copia el árbol podado: TypeScript, el CLI de Nest y Vitest no
  viajan a producción.
- **`COPY` explícito de fuentes.** Se copian `src`, `public`, `index.html` y los
  `tsconfig`, nunca el directorio completo de la app: así ningún `node_modules`
  anidado del host entra en la imagen, sin depender de cómo interprete Docker
  los patrones de `.dockerignore`.
- **La API corre como `node`,** no como root, y no escribe en disco.
- **`nginx:stable-alpine` va sin versión menor fija.** Es la única etiqueta
  flotante del stack: `nginx` publica etiquetas por versión mayor.menor, y fijar
  una que no exista rompe el build. `postgres:18-alpine` y `node:26-alpine` sí
  son versiones mayores explícitas, igual que las dependencias del repo.

## Volumen

`postgres-data:/var/lib/postgresql`. PostgreSQL 18 guarda el clúster en una ruta
versionada (`/var/lib/postgresql/18/...`), así que el volumen se monta un nivel
arriba de `data`; montar `.../data` (la convención de las versiones 16 y 17)
deja el volumen inservible. `docker compose down` conserva los datos;
`docker compose down --volumes` es el único comando que los borra.

## Descartado

- **CORS en la API:** segundo contrato de red, código y configuración nuevos, y
  un origen mal puesto abre la API. El proxy resuelve lo mismo sin tocar la API.
- **`vite preview` como servidor de producción:** está pensado para verificar un
  build, no para servir un panel; nginx además resuelve la caída a `index.html`
  de las rutas de React Router y las cabeceras de caché del shell y del service
  worker.
- **Un solo contenedor con panel y API:** ahorra un servicio y pierde la
  separación que la arquitectura ya tiene, además de obligar a exponer el
  servidor Node detrás de nginx de todas formas.
- **Imagen única de desarrollo montando el código:** no es lo que se publica. El
  desarrollo local sigue con `npm run dev:api` y `npm run dev:web`.

## Consecuencias

- `docker compose up -d` ya no significa «solo PostgreSQL»: levanta el sistema
  completo. El desarrollo local arranca la base con
  `docker compose up -d --wait postgres`.
- Un cambio en `apps/web/nginx.conf` o en un Dockerfile exige
  `docker compose up -d --build`.
- La **API no se conecta como el propietario del esquema**: usa el rol limitado que crea
  o actualiza `migrate` (`POSTGRES_APP_USER`), y por eso `DATABASE_URL` del servicio `api`
  lleva la contraseña de ese rol y no la de `POSTGRES_USER`
  ([0008](0008-base-datos-dos-roles.md)). Cualquiera de las dos contraseñas que entre en
  una URL y lleve caracteres especiales tiene que ir codificada (`@` como `%40`), o ser
  alfanumérica.
- La verificación sin contenedores es `docker compose config` (lee, interpola y
  valida el archivo; no construye ni arranca nada).
- La suite de integración corre en CI contra un servicio `postgres:18-alpine`
  con `DATABASE_URL` e `INTEGRATION_DATABASE_URL`, en un job que espera al de
  calidad para no tener dos jobs pesados en paralelo en un runner de 6 GB.
