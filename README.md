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
se construyen en imágenes multi-etapa y el stack levanta la base, la API, el panel y el
servicio de respaldos.

```bash
cp .env.example .env                    # puertos, credenciales y URLs locales
docker compose up -d --build --wait     # PostgreSQL + API + panel
curl -s http://localhost:8180/api/v1/health
# abre http://localhost:8180 en el navegador
```

`--wait` no vuelve hasta que las tres sondas responden: si algo está roto, el comando
termina con error en vez de dejar un contenedor a medias en segundo plano. Después,
`docker compose ps` muestra la salud de cada servicio y `docker compose logs -f api`
(o `web`, o `postgres`) sus registros.

Antes de la primera respuesta, el servicio `migrate` aplica el SQL versionado de
`apps/api/drizzle` sobre el volumen nuevo y termina; la API espera a que salga bien
(`service_completed_successfully`), así que nunca atiende contra un esquema sin migrar.
Las migraciones no corren al arrancar la API: un segundo `up` no repite el SQL aplicado,
pero sí vuelve a reconciliar el rol con el que entra la API (sección siguiente). Los datos
sobreviven a `docker compose down`; solo `docker compose down --volumes` los borra y
deja el stack como recién instalado.

| Comando | Qué hace |
|---|---|
| `docker compose up -d --build --wait` | Construye lo que cambió y levanta todo |
| `docker compose ps` | Estado y salud de los servicios levantados |
| `docker compose logs -f api` | Registros JSON de la API |
| `docker compose down` | Para y elimina los contenedores; **los datos se conservan** |
| `docker compose down --volumes` | Además borra el volumen `postgres-data` (empezar de cero) |

### Dos roles de base de datos

`POSTGRES_USER` es el **propietario** del esquema: es la conexión del servicio `migrate`,
que aplica el SQL y después crea o actualiza el rol con el que entra la API. La API usa un
segundo rol, **limitado**: no es superusuario, no es dueño de ninguna tabla, no puede crear
objetos, no puede crear, alterar ni desactivar los triggers que hacen la auditoría
append-only, y solo tiene los privilegios que usa.

| Tabla | Lo que el rol de la aplicación puede hacer |
|---|---|
| `business` | `SELECT`, `INSERT` |
| `identity_user` | `SELECT`, `INSERT`, `UPDATE` (el `SELECT … FOR UPDATE` de los bloqueos exige `UPDATE`) |
| `identity_session` | `SELECT`, `INSERT`, `UPDATE` |
| `identity_audit_log` | `SELECT`, `INSERT`: solo agregar y leer |

En ninguna tabla hay `DELETE`: nada de lo que hace la API borra filas. El porqué del
modelo, los atributos del rol y el mapa completo están en
[decisiones/0008-base-datos-dos-roles.md](docs/decisiones/0008-base-datos-dos-roles.md).

| Variable en `.env` | Por defecto | Qué es |
|---|---|---|
| `POSTGRES_APP_USER` | `mipyme_app` | Nombre del rol con el que se conecta la API. |
| `POSTGRES_APP_PASSWORD` | `mipyme_app` | Contraseña de ese rol. |

Los dos valores por defecto son de desarrollo local: un despliegue real tiene que cambiar
la contraseña antes de publicar la demo. Ninguno aparece en un registro —`migrate` informa
el nombre del rol, si hubo que crearlo y cuántas tablas recibieron concesiones, nunca la
contraseña— y el rol no puede modificar el historial ni siquiera si los triggers de la
auditoría fallaran: no tiene `UPDATE` ni `DELETE` sobre esa tabla.

`compose.yaml` pasa esos dos valores al servicio `migrate` como `DATABASE_APP_USER` y
`DATABASE_APP_PASSWORD` (los nombres que lee el comando) y arma con ellos el `DATABASE_URL`
de la API. La reconciliación ocurre en **cada** `docker compose up`, no solo la primera
vez: si el rol falta se crea, si existe se le reescriben atributos y contraseña, y en cada
tabla se revoca todo y se concede exactamente lo de la tabla. Así un volumen con datos
termina en el mismo estado que una instalación nueva, y una migración futura que agregue
una tabla recibe sus concesiones sin editar nada —una tabla nueva sin clasificar hace
fallar la suite antes de llegar a producción—. Si falta la contraseña, `migrate` sale con
código distinto de cero y la API no arranca: un despliegue a medias no queda servido.

Para correr las migraciones desde el host (`npm run db:migrate --workspace @mipyme-os/api`)
hacen falta `DATABASE_URL` (del propietario) y `DATABASE_APP_PASSWORD`; `DATABASE_APP_USER`
es opcional y cae en `mipyme_app`.

### Puertos

| Servicio | Variable en `.env` | Por defecto | URL |
|---|---|---|---|
| Panel | `WEB_PORT` | `8180` | http://localhost:8180 (y `/api/v1/health` en ese mismo puerto) |
| PostgreSQL | `POSTGRES_PORT` | `5432` | `postgres://mipyme:mipyme@127.0.0.1:5432/mipyme` |

**La API no publica puerto en el host.** Publicarlo hacía que quien llamara directo
apareciera como la puerta de enlace de Docker (172.18.0.1), una dirección dentro de los
rangos privados que Compose declara de confianza para `X-Real-IP`: bastaba alternar ese
encabezado en cada petición para que el límite por dirección no se disparara nunca, y
al revés, para gastar el cubo de la dirección del panel y dejar al dueño sin ingreso.
Estrechar los rangos no arregla nada —el encabezado lo falsifica cualquiera que alcance
un puerto publicado— así que la única entrada HTTP es el panel, que reenvía `/api` por la
red privada (ver [decisiones/0006-identidad-sesiones.md](docs/decisiones/0006-identidad-sesiones.md),
que documenta el override explícito para hablar con la API sin pasar por el panel).

Ningún puerto está escrito en `compose.yaml`: los dos publicados se toman del entorno.
Para cambiar uno, edita `.env` y ejecuta `docker compose up -d --wait` sin reconstruir
nada: el contenedor se recrea en el puerto nuevo.

Los valores por defecto no chocan con nada del proyecto ni de la máquina: 8180 no es el
puerto del panel en desarrollo (5173) ni el de la API en desarrollo (3000), y tampoco los
que ya usan otros proyectos locales (`despensa` 3000/8080/5433, `salon-saas`
8080/8081/5432). 5432 se mantiene porque es el mismo PostgreSQL al que apunta el
desarrollo local; para correr dos bases a la vez, cambia `POSTGRES_PORT` en `.env`.

`.env` es opcional para `docker compose` (los valores por defecto ya funcionan) y
obligatorio para el desarrollo local, porque la API que corre en el host sí necesita
`DATABASE_URL`.

### Cómo se hablan los servicios

```
navegador ──► web (nginx, :8180) ──/api──► api (NestJS, :3000, red interna) ──► postgres (:5432)
```

El panel pide `/api` a su propio origen y nginx lo reenvía al servicio `api` por la red
privada de Compose, igual que el proxy de Vite en desarrollo. La API **no publica puerto
en el host**: el panel es la única entrada HTTP, y por eso nadie de fuera de la red de
Compose puede abrirle una conexión ni falsificar el `X-Real-IP` con el que nginx separa
un cliente de otro en el freno de ingreso. Por eso **la API no tiene CORS**: un solo
contrato de red en todos los entornos (ver
[decisiones/0005-entrega-docker.md](docs/decisiones/0005-entrega-docker.md) y
[0006](docs/decisiones/0006-identidad-sesiones.md)).

La sonda de la API acepta HTTP 200 y nada más. Si PostgreSQL se cae, la API sigue viva
y el cuerpo de `/api/v1/health` dice `degraded` con `checks.database.status: "down"`
(ver la sección del endpoint más abajo): Docker no retira la API por un problema de su
dependencia, y quien necesite el detalle de la base lo lee del cuerpo.

Si PostgreSQL se detiene, la API **no se cae**: el pool reporta el fallo
(`database.pool.error`, con la clase de la excepción y el `databaseErrorCode` del
servidor), las peticiones que necesitan la base responden el sobre de error, sin texto del
driver y sin que el proceso muera, y `/api/v1/health` queda en `degraded`. Cuando la base
vuelve, la petición siguiente abre una conexión nueva y todo funciona otra vez, sin
reiniciar ningún contenedor; la sonda de Docker nunca retiró la API porque acepta 200.
`database-resilience.int.spec.ts` lo prueba con un relé TCP que corta y restablece la
conexión del servidor real.

Si el contenedor `api` se reemplaza (`docker compose up -d`, o Compose la vuelve a
levantar con otra dirección), nginx en `web` llega al nuevo **sin reiniciar `web`**:
resuelve el nombre `api` en cada petición contra el DNS embebido de Compose y guarda la
respuesta diez segundos como máximo. El bloque y su porqué están en
[decisiones/0010-nginx-upstream-recreado.md](docs/decisiones/0010-nginx-upstream-recreado.md).

Los datos viven en el volumen nombrado `postgres-data` montado en
`/var/lib/postgresql` (la ruta versionada de PostgreSQL 18). `docker compose down` los
conserva; solo `docker compose down --volumes` los borra.

## Respaldos y restauración

No hay nada que instalar ni un cron que configurar: el servicio `backup` es parte del stack
y `docker compose up -d --wait` lo arranca con el resto. Usa la misma imagen que PostgreSQL
(`postgres:18-alpine`) para que `pg_dump` sea de la misma versión que el servidor, no publica
puerto, revisa cada 15 minutos si toca copiar y guarda una copia diaria de toda la base.
Cada copia se **prueba** restaurándola en un PostgreSQL desechable dentro de su propio
contenedor: una copia que no se puede restaurar se descarta y el intento queda como fallo,
así que el panel nunca llama «buena» a una copia que no se haya restaurado una vez. El
diseño y sus porqué están en
[decisiones/0012-respaldos-restauracion.md](docs/decisiones/0012-respaldos-restauracion.md).

El panel **no restaura**: muestra el estado y nada más. Restaurar es un procedimiento a mano
(ver *Restaurar*), porque la base tiene que quedar para ella sola y quien pulsara un botón
tendría que poder apagar el panel y la API que lo sirven.

### Dónde quedan los respaldos

Los archivos se escriben en la carpeta del equipo anfitrión que diga `BACKUP_DIR`, por
defecto `./backups` (al lado de `compose.yaml`). Esa carpeta está en `.gitignore`: un
respaldo no entra al repositorio.

| Variable en `.env` | Por defecto | Qué es |
|---|---|---|
| `BACKUP_DIR` | `./backups` | carpeta donde quedan las copias; puede ser una ruta absoluta |
| `BACKUP_CHECK_SECONDS` | `900` | cada cuántos segundos el servicio revisa si toca copiar (mínimo 1) |
| `BACKUP_INTERVAL_HOURS` | `24` | edad máxima de la copia más nueva antes de hacer otra (de 1 a 8784 horas) |
| `BACKUP_KEEP` | `14` | cuántas copias válidas se conservan (mínimo 1) |

El servicio lee estas variables al arrancar. Los tres números se leen como enteros
decimales: un cero a la izquierda no cambia el valor, `08` son 8 y `010` son 10. Un valor
que no sirve —vacío, `0`, texto, un signo o un número fuera del rango— **no detiene nada**:
escribe una sola línea `AVISO …` en el registro con el valor por defecto que usa en su
lugar (900 s, 24 h o 14, los de la tabla) y sigue copiando; un `BACKUP_KEEP` mal escrito
nunca borra copias.

Cada intento bueno deja `mipyme-<UTC yyyymmddThhmmssZ>.dump` y, al lado, su
`mipyme-….dump.sha256`. Los dos archivos quedan con permisos de solo lectura para su dueño
(`0600`). Cuando hay más de `BACKUP_KEEP` copias válidas, las más viejas se borran solas; una
copia anterior a una restauración (`pre-restore-….dump`) no se borra nunca sola.

Los escribe el contenedor de respaldos, que corre como `root`, así que en Linux quedan a
nombre de `root` con `0600`: para copiarlos a una memoria USB o a otro disco desde una
cuenta normal hace falta `sudo` (por ejemplo `sudo cp mipyme-*.dump* /media/backup/`), o
pasar por el servicio `restore`, que lee cualquier archivo que esté en `BACKUP_DIR`. Ese
mismo `sudo` hace falta para leerlos con `sha256sum -c` (ver *Cómo revisar que se están
haciendo*): sin él, una cuenta normal recibe «Permission denied» en lugar de `OK`. Para
mirar una copia recién copiada, `docker compose run --rm restore <archivo>` imprime el plan
sin cambiar nada.

**Para ponerlas en un disco externo, una memoria USB o una carpeta sincronizada**, cambia
`BACKUP_DIR` en `.env` y vuelve a levantar el stack:

```ini
# .env (ejemplo: un disco conectado; ajusta la ruta real)
BACKUP_DIR=/media/backup/mipyme
```

```bash
docker compose up -d --wait
```

Si la carpeta no acepta escritura —el disco no está conectado, no hay permisos, un disco
externo quedó montado en solo lectura— **no se cae nada**: el intento queda como fallo
`dir_not_writable` en el estado (que vive en un volumen aparte y no depende de esa carpeta),
deja su constancia en el registro, el servicio espera el intervalo normal de revisión
(`BACKUP_CHECK_SECONDS`) y vuelve a intentar. En cuanto la carpeta acepta escritura, el
siguiente chequeo decide otra vez si toca copiar y, cuando toca, hace la copia. El
contenedor no se reinicia por esto.

Si lo que se llena es el disco, el intento falla como `disk_full` y **no se borra ninguna
copia que ya estuviera**: el archivo a medias de ese intento se descarta (nunca queda un
`.dump` con nombre de copia válida) y ninguna copia anterior se toca. La retención solo
actúa después de una copia nueva válida, así que no libera espacio por su cuenta. Hay que
hacer espacio —liberar el disco, o mover a otro medio las parejas `mipyme-….dump` y
`.sha256` más viejas—; mientras tanto el servicio reintenta en cada revisión y, en cuanto
una copia sale bien, la retención normal vuelve a aplicarse. Un volcado que se escribió
entero y solo falló al comprobarse no se declara disco lleno: el problema está en el
archivo, no en el espacio.

> **Un respaldo no es un archivo cualquiera.** Contiene los hashes de las contraseñas, las
> direcciones del registro de auditoría y todos los datos del negocio. Los permisos `0600`
> protegen de otro usuario de la misma máquina, no del robo del equipo ni del disco: si la
> carpeta está en un disco externo o en una memoria USB, ese medio tiene que estar
> protegido (cifrado de disco, guardado bajo llave). La aplicación **no** cifra los
> respaldos ni los sube a internet; si el disco se pierde, se pierden los datos y las
> contraseñas con él.

### Cómo revisar que se están haciendo

**En el panel:** Ajustes → **Respaldos** (propietario y administrador). La pantalla se llama
**Respaldos**, como la entrada de Ajustes, y traduce el estado a palabras llanas con una
etiqueta y un título:

| Etiqueta en pantalla | Título | Qué significa |
|---|---|---|
| «Sin respaldos» | «Todavía no hay ningún respaldo» | todavía no hay ninguna copia válida |
| «Al día» | «Tus datos están respaldados» | hay una copia y es reciente |
| «Atrasado» | «El respaldo está atrasado» | la última copia buena tiene más de dos intervalos |
| «Falló el último intento» | «El último respaldo falló» | el último intento no terminó bien; la copia anterior sigue ahí |
| «Sin información» | «No se pudo leer el estado de los respaldos» | el panel no pudo leer el archivo de estado; no significa que los datos se hayan perdido |

También muestra cuándo fue la última copia correcta, su tamaño y, cuando algo va mal, qué
revisar (la carpeta, el disco, el servicio). Un rol sin la capacidad no ve la entrada y la
URL a mano da «sin permiso».

**En los registros:** `docker compose logs -f backup` muestra una línea por intento
(`backup written: …`, `backup attempt failed: …`) y nunca la contraseña. Una variable mal
escrita deja una sola línea `AVISO …` al arrancar, y un archivo de la carpeta con fecha en
el futuro (más de diez minutos, por un reloj mal puesto) deja una línea de aviso y se ignora
hasta que el reloj se corrija: no se usa para decidir si toca copiar y la retención no lo
borra.

**El archivo de estado:** `status.json` se escribe en el volumen `backup-status`, que la API
monta en solo lectura, no en la carpeta de respaldos. Se puede leer tal cual:
`docker compose exec backup cat /backup-status/status.json`. Tiene cinco campos: la versión
del formato, el intervalo en horas, el último intento (instante y resultado), la última
copia buena (instante, archivo, tamaño, `sha256` y filas por tabla) y, si falló, un código
de fallo. Un intento fallido **no** borra los datos de la última copia buena. El intervalo
que lleva nunca pasa de 8784 horas (366 días) y un archivo con instantes o un intervalo
imposibles se descarta entero: la pantalla muestra «Sin información» en lugar de una fecha
inventada. Si el volumen de estado se pierde pero hay una copia reciente y completa en la
carpeta, el siguiente chequeo escribe el estado a partir de esa copia, así que la pantalla
deja de decir «Sin información» sin esperar al próximo respaldo. «Completa» se comprueba,
no se supone: cada copia se verifica contra su `.sha256` y con `pg_restore --list` antes de
registrar su suma, gana la más nueva que pasa las dos comprobaciones, una copia cuya suma
no coincide se salta con una línea de aviso y nunca se registra como buena, y si ninguna
pasa, ese chequeo hace un respaldo de verdad en lugar de inventar un éxito.

**La suma de verificación**, sin restaurar nada: desde la carpeta de respaldos,
`sudo sha256sum -c mipyme-20261202T030000Z.dump.sha256` responde `OK` o dice que el archivo
está dañado. Es más débil que la prueba que hace el servicio, pero sirve para comprobar que
un archivo copiado a otro disco llegó entero.

### Restaurar

Restaurar pisa los datos actuales: es la única operación del sistema que borra información a
propósito. Se hace con la base para ella sola y con la copia en la mano. El comando está en
el perfil `tools`, así que `docker compose up` nunca lo arranca.

```bash
# 1. Detén el panel y la API: nadie debe estar usando la base. Si el servicio de respaldos
#    está copiando en ese momento, detenlo también.
docker compose stop web api
docker compose stop backup   # solo si hay una copia en curso

# 2. Mira el plan. No cambia nada: comprueba la suma, el archivo y los datos que hay.
docker compose run --rm restore mipyme-20261202T030000Z.dump

# 3. Restaura de verdad.
docker compose run --rm restore mipyme-20261202T030000Z.dump --yes

# 4. Vuelve a levantar: `migrate` reaplica el rol de la aplicación y las migraciones más
#    nuevas que la copia.
docker compose up -d --wait
```

Lo que hace el paso 3, en orden:

1. comprueba la suma de verificación del archivo y que se pueda leer como respaldo;
2. **se niega si hay otras sesiones conectadas** a la base, y lo dice en español: si ves ese
   mensaje, faltó detener algo en el paso 1;
3. guarda el estado actual en `pre-restore-<UTC>.dump`, dentro de la carpeta de respaldos,
   con los mismos permisos y con su `pre-restore-<UTC>.dump.sha256` al lado, antes de tocar
   nada;
4. reemplaza los esquemas de la aplicación (`public` y `drizzle`) por los del respaldo y
   carga el volcado **en una sola transacción**: si algo falla a mitad, la base queda
   exactamente como estaba y el comando sale con error;
5. deja la copia previa y su suma en la carpeta, imprime el comando para volver atrás y pide
   volver a levantar.

Si falta el archivo `.sha256` al lado de la copia, o la suma no coincide, la restauración no
empieza. Si mueves una copia a otro equipo, mueve también su `.sha256`.

> **La restauración no revisa qué contiene el archivo.** Un archivo que sea un respaldo
> válido pero de otra base —de otro negocio, de una prueba— o de una base vacía pasa las
> comprobaciones y se carga tal cual: los datos actuales quedan reemplazados por los de ese
> archivo y el comando termina bien, con código 0. Salir sin error significa «se reemplazó»,
> no «el contenido es el correcto». La forma de volver es la copia `pre-restore-<UTC>.dump`
> que el paso 3 guardó antes de tocar nada.

**Cómo volver atrás después de una restauración.** El paso 3 le escribe a la copia previa su
`.sha256` al lado, en el mismo formato que el de los respaldos, así que el servicio la acepta
directamente y se restaura con el mismo comando, sin escribir ninguna suma a mano:

```bash
docker compose run --rm restore pre-restore-20261202T031000Z.dump --yes
```

Las copias `pre-restore-….dump` no se borran solas —la retención solo mira los
`mipyme-….dump`—: contienen los mismos datos sensibles que un respaldo, así que se acumulan
hasta que se borran a mano cuando ya no hacen falta.

### Los tres caminos de recuperación

**a) Restaurar en la misma instalación.** El caso normal: alguien borró o cambió algo y hay
que volver a como estaba ayer. Se ejecuta la sección *Restaurar* con la copia elegida. Los
datos vuelven al instante de esa copia y **el ingreso funciona con los usuarios de la
copia** (las contraseñas viajan con los datos). Las sesiones también vuelven con sus mismas
fechas de vencimiento, así que las que ya habían vencido siguen vencidas.

**b) Un equipo nuevo con el volumen vacío.** El equipo se rompió o se reemplazó:

1. instala el mismo código (y el mismo `.env`) en el equipo nuevo;
2. copia el `.dump` **y** su `.sha256` a la carpeta que diga `BACKUP_DIR`;
3. levanta solo la base: `docker compose up -d --wait postgres`;
4. restaura como en la sección anterior: `docker compose run --rm restore mipyme-….dump --yes`;
5. levanta todo: `docker compose up -d --wait`.

Vuelven la empresa, los usuarios, las sucursales y la auditoría; la sucursal «Principal»
existe una sola vez, y `migrate` crea el rol de la aplicación, que no viaja en el respaldo.
Después de esto **no** aparece la configuración inicial: la empresa ya existe en la copia, y
se entra con el usuario de la copia.

**c) Una copia de un esquema anterior bajo código nuevo.** Se actualizó el sistema y hay que
volver a una copia hecha antes de la actualización. Funciona **en la misma instalación**,
encima de una base que ya tiene las tablas nuevas: la restauración reemplaza los esquemas de
la aplicación por los del respaldo, así que no choca con lo que la migración nueva agregó.
También funciona en un equipo nuevo con el volumen vacío. En los dos casos, el siguiente
`up` aplica las migraciones que falten —por ejemplo `0005`, que repone la sucursal
«Principal» una sola vez— y reaplica el rol limitado de la aplicación (S24). El registro de
migraciones de la copia dice hasta dónde llegó, así que `migrate` aplica solo lo que falta;
la API espera a que termine y nunca atiende contra un esquema a medio actualizar.

**Qué está probado y qué no.** La suite `npm run test:backup` corre estos guiones dentro de
la misma imagen `postgres:18-alpine` y contra un PostgreSQL desechable con las migraciones
reales del proyecto: guardar una copia con su nombre, su suma y sus permisos; registrar el
éxito y el fallo en `status.json`; la retención; descartar una copia que no se puede
restaurar; el candado y la primera comprobación al arrancar; seguir en pie con PostgreSQL
inalcanzable y con variables mal escritas, que caen a su valor por defecto con una sola
línea; los restos de un intento interrumpido; una carpeta llena; un archivo con fecha en el
futuro; el estado que se escribe a partir de la copia existente cuando falta `status.json`;
la restauración con su plan sin `--yes`, la negativa con sesiones conectadas, la copia
previa, el reemplazo de esquemas en una sola transacción cuando falla a mitad y el rechazo
de una suma que no coincide; restaurar una copia de esquema anterior encima de uno más
nuevo, la misma base y una base vacía; y la conexión de `compose.yaml`. Lo que **no** cubre
una prueba automática es el recorrido completo en el stack entregado: entrar al panel con
los usuarios restaurados, `migrate` aplicando después la migración pendiente y el rol de la
aplicación, y el `up` completo tras una restauración. Esas cosas se comprueban siguiendo
esta sección, que es el procedimiento que hay que recorrer al menos una vez antes de
publicar la demo.

## Desarrollo local

Requisitos: Node 24.7 o superior (el `engines` del `package.json` marca ese mínimo porque
el argon2 de `node:crypto` llega con 24.7; `.nvmrc` y las imágenes fijan Node 26 LTS) y
Docker. Es la alternativa cuando se trabaja en el código: recarga en caliente y sin
reconstruir imágenes.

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
| `IDENTITY_SESSION_COOKIE_NAME` | no | `mipyme_session` | Nombre de la cookie de sesión: letras, números, punto, guion y guion bajo. |
| `IDENTITY_SESSION_COOKIE_SECURE` | no | `auto` | `auto`, `true` o `false`. `auto` enciende `Secure` en `production` y lo apaga fuera de ella; `compose.yaml` fija `false` para la instalación local por HTTP y la demo en línea pone `true`. |
| `IDENTITY_SESSION_ABSOLUTE_TTL_SECONDS` | no | `43200` | Entero entre 60 y 31536000: vida máxima de una sesión, con actividad o sin ella (12 h). |
| `IDENTITY_SESSION_IDLE_TTL_SECONDS` | no | `1800` | Entero entre 60 y 31536000 y nunca mayor que el absoluto: sin peticiones la sesión vence (30 min). |
| `IDENTITY_LOGIN_MAX_FAILURES` | no | `5` | Entero entre 1 y 100: ingresos fallidos por usuario o por dirección antes del `429`. También es el tope de verificaciones simultáneas del proceso sobre un mismo usuario o dirección. |
| `IDENTITY_LOGIN_THROTTLE_WINDOW_SECONDS` | no | `900` | Entero entre 1 y 86400: ventana en la que se cuentan esos fallos (15 min). |
| `IDENTITY_TRUSTED_PROXY_CIDRS` | no | — (ninguno) | Lista de CIDR separada por comas cuyos pares son proxies de confianza (`X-Real-IP`); vacío no confía en ninguno y cada cliente cuenta por su dirección de conexión. Un valor vacío explícito vale como vacío: `compose.yaml` interpola `${IDENTITY_TRUSTED_PROXY_CIDRS-…}` (guion, no `:-`), así que dejar la variable vacía en `.env` no cae en los rangos por defecto, sino que deja de creer el encabezado. |

Las siete `IDENTITY_*` son opcionales y sus valores por defecto son también los del
ejemplo: `IDENTITY_SESSION_COOKIE_NAME=mipyme_session`, `IDENTITY_SESSION_COOKIE_SECURE=auto`,
`IDENTITY_SESSION_ABSOLUTE_TTL_SECONDS=43200`, `IDENTITY_SESSION_IDLE_TTL_SECONDS=1800`,
`IDENTITY_LOGIN_MAX_FAILURES=5`, `IDENTITY_LOGIN_THROTTLE_WINDOW_SECONDS=900`,
`IDENTITY_TRUSTED_PROXY_CIDRS=10.0.0.0/8,172.16.0.0/12,192.168.0.0/16` (este último solo en
`compose.yaml`; fuera de Compose el valor por defecto es no confiar en ningún proxy). No hace
falta escribirlas en `.env`; solo para cambiarlas.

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

## Panel web: shell, identidad, navegación y PWA

Fase 0 dejó el panel listo para recibir pantallas de producto y la fase 1 le puso encima
lo primero que hacía falta: sin sesión no se ve nada. Las diez páginas del menú siguen
vacías; el arranque, el ingreso y la sesión ya son reales.

```
apps/web/src/
  app/                       # router, providers, layout y páginas del shell
    App.tsx  app-routes.tsx  providers.tsx  manifest.ts  styles.css
    layout/                  # AppShell, sidebar, drawer móvil, navegación
    pages/                   # sin conexión y página no encontrada
  features/<módulo>/pages/   # una página por módulo (inicio, vender, inventario, …)
  features/identidad/        # configuración inicial, ingreso, guardas y menú de sesión
  shared/
    api/                     # sonda GET /api/v1/health y cliente de identidad
    lib/                     # cn, temas y el registro de los 10 módulos
    offline/                 # proveedor e indicador de conexión
    session/                 # proveedor de sesión (estado, ingreso, salida, revalidación)
    theme/                   # proveedor y botón de tema claro/oscuro
    ui/                      # componentes copiados al repo (button, drawer, input, …)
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
  externas). La página `/sin-conexion` es el respaldo en español y vive fuera de la sesión
requerida, así que abre también con la API caída al arrancar.
- **Accesibilidad:** enlace «Saltar al contenido», focos visibles con `:focus-visible`,
  `aria-label` en la navegación y en el indicador, `aria-current="page"` en el módulo
  activo, Escape y botón de cierre en el drawer (Radix atrapa el foco), hitos semánticos
  (`header`, `nav`, `main`) y objetivos táctiles de 44 px.

El menú sigue el trabajo, no las tablas: Inicio · Vender · Inventario · Compras ·
Clientes · Dinero · Personal · Contabilidad y fisco · Reportes · Ajustes. Cada módulo
vive en `features/<módulo>/pages/` y muestra su nombre y una nota de «Próximamente»
neutra; cuando llegue la pantalla real, reemplaza ese archivo sin mover la ruta.

### Pantallas de identidad y guardas de ruta

- **Sin sesión solo hay dos pantallas:** `/configuracion-inicial` mientras la instalación
  no tenga empresa, e `/iniciar-sesion` después. Cualquier otra ruta redirige a la que
  corresponda; el shell y su menú no se dibujan para quien no entró.
- **Configuración inicial:** un formulario pide el nombre de la empresa y el propietario
  (nombre completo, nombre de usuario y contraseña). Se crean juntos y la persona queda
  con la sesión iniciada, sin un segundo paso de ingreso. Si alguien abre la ruta cuando
  la empresa ya existe, el panel pasa al ingreso con el mensaje del contrato («La empresa
  ya está configurada. Inicia sesión para continuar.»).
- **Ingreso:** nombre de usuario y contraseña, sin correo. Usuario inexistente, contraseña
  incorrecta y usuario inactivo muestran el mismo mensaje («Usuario o contraseña
  incorrectos.»); los intentos repetidos responden con el aviso de demasiadas solicitudes.
- **Shell con sesión:** el encabezado muestra el nombre completo, el rol traducido
  (Propietario, Administrador, Cajero, Almacenero) y el botón «Cerrar sesión». Si el
  cierre falla por falta de conexión el panel se queda y lo dice: la sesión vive en el
  servidor, así que borrarla solo en el navegador dejaría la cookie válida.
- **Sesión vencida:** la sesión se comprueba al arrancar y cada vez que la ventana
  recupera el foco; si el servidor responde `401` (vencida o revocada), el panel vuelve
  al ingreso en vez de quedarse en un shell que falla en la petición siguiente.
- **API inalcanzable:** un fallo de red no es una contraseña equivocada. El ingreso y la
  configuración inicial dicen «No se pudo conectar con el servidor…» y, si el fallo
  ocurre al comprobar la sesión, la pantalla entera lo explica y ofrece «Reintentar».
  Nunca se culpa a las credenciales por un servidor apagado.
- **Sucursales y auditoría:** Ajustes suma dos entradas que dependen del rol.
  «Sucursales» (propietario y administrador) lista nombre, dirección, teléfono, estado y
  la marca de principal, y permite crear, editar, desactivar y reactivar, con los errores
  de campo junto al campo. «Auditoría» (solo el propietario) muestra lo ocurrido del más
  reciente al más antiguo, con filtros por fecha, tipo de evento y persona, «Cargar más»
  y una tarjeta por fila en el teléfono. Un rol sin la capacidad no ve la entrada y, si
  abre la URL a mano, ve la pantalla de «sin permiso»; la comprobación que vale es la del
  servidor.
- **Respaldos:** Ajustes suma «Respaldos» para el propietario y el administrador. La página
  dice en palabras llanas si hay una copia reciente, cuándo fue la última copia correcta y
  qué revisar cuando está atrasada, falló o no se pudo leer. No tiene botón de restaurar, a
  propósito: recuperar es el procedimiento a mano de la sección «Respaldos y restauración».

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
un evento `http.request` con la latencia. Los errores emiten `http.error` con la clase de
la excepción y, cuando la base rechazó una sentencia, su `databaseErrorCode` (el SQLSTATE:
`23505` única violada, `55P03` bloqueo no disponible, `57P01` apagado por el
administrador). Ni el mensaje ni el texto del driver entran al registro ni a la respuesta:
pueden citar la petición —la contraseña incluida— o la consulta con sus parámetros. El
nivel se filtra con `LOG_LEVEL` y los errores van a `stderr`.

## Identidad: primer arranque, ingreso y sesión

Cinco endpoints, definidos en `packages/contracts/src/identity.ts`. El estado del
arranque, el arranque y el ingreso son públicos; la salida y la lectura de la sesión
exigen sesión.

| Método y ruta | Respuesta | Qué hace |
|---|---|---|
| `GET /api/v1/setup/status` | `200 { setupRequired }` | Dice si la instalación todavía no tiene empresa. |
| `POST /api/v1/setup` | `201` + cuerpo de sesión | Crea empresa y propietario en una sola transacción. `409` desde la segunda vez y también cuando dos arranques llegan a la vez: exactamente uno gana y el perdedor no deja usuarios ni sesiones sueltas. |
| `POST /api/v1/auth/login` | `200` + cuerpo de sesión | Usuario y contraseña. Un único mensaje cubre usuario inexistente, contraseña incorrecta y usuario inactivo; los fallos repetidos por usuario o por dirección responden `429`. |
| `POST /api/v1/auth/logout` | `200 { loggedOut: true }` | Revoca la sesión en el servidor y borra la cookie. |
| `GET /api/v1/auth/session` | `200 { user, business }` | Devuelve el usuario y la empresa de la sesión. |

- **La cookie es el único secreto en el navegador:** un token opaco de 256 bits en una
  cookie `HttpOnly; SameSite=Lax; Path=/`, con `Secure` configurable (`auto` lo enciende
  en producción y lo apaga fuera de ella). En PostgreSQL se guarda solo el hash SHA-256
  del token: una copia de la tabla no se puede reenviar como cookie.
- **Sesiones en PostgreSQL con dos vencimientos:** absoluto (12 h por defecto) e inactivo
  (30 min por defecto sin peticiones), ambos configurables; salir marca `revoked_at` en
  la fila, no la borra.
- **Contraseñas con argon2id** (`m=19456 KiB`, `t=2`, `p=1`, sal de 128 bits, parámetros de
  OWASP para la versión de Node fijada). El valor guardado es la forma PHC, así que un
  hash viejo sigue verificando aunque cambien los parámetros. Ni contraseñas, ni hashes,
  ni tokens aparecen en respuestas, registros o auditoría.
- **El ingreso no espera ni retiene la base:** cada intento pide su turno en una unidad
  corta y **sin esperar** —un candado ocupado por otro intento es un rechazo, no una
  cola—, verifica la contraseña con **ninguna** transacción abierta y decide en otra
  unidad corta. argon2 corre con un tope de cuatro hashes o verificaciones simultáneas por
  proceso y el resto espera en memoria, sin conexión del pool. Cuando una ventana ya está
  agotada, el proceso recuerda hasta cuándo y rechaza el resto de la ráfaga sin volver a
  contar; solo la fila del resultado de un intento que ya verificó espera su candado, con
  una espera acotada por las plazas. Un pico grande en un solo usuario no bloquea las
  lecturas de sesión ni el ingreso de otra persona
  (decisión [0009](docs/decisiones/0009-ingreso-reserva-y-hash-acotado.md)).
- **Un `429` del pico no es un fallo:** el rechazo que decide el límite deja una fila
  `attempt_throttled`, que el límite nunca cuenta; el que ocurre porque la base está
  ocupada no deja fila, porque la base es lo que no pudo tomarla. Por eso, mientras las
  plazas del presupuesto están tomadas o el candado de ese usuario o esa dirección está
  ocupado, un ingreso con la contraseña **correcta** puede recibir `429`, y el reintento
  entra en cuanto una plaza se libera o la ventana avanza. Las plazas y las marcas son por
  proceso: la entrega corre una sola instancia de la API.
- **Auditoría append-only:** el arranque, el ingreso correcto, el ingreso fallido, la
  salida y el intento rechazado por el freno se guardan en `identity_audit_log` (quién,
  cuándo, qué, negocio) en la misma transacción que el cambio que describen —el rechazo,
  en la unidad que lo rechaza—, y un trigger rechaza `UPDATE` y `DELETE`. El único rechazo
  sin fila es el que provoca una base ocupada: no hay fila porque la base es lo que no
  pudo tomarla.
- **Origen comprobado:** una petición que cambia estado y llega con `Origin` de otro host
  responde `403 FORBIDDEN`. Una petición sin `Origin` pasa: los navegadores lo envían en
  esos métodos, así que su ausencia es un cliente que no es un navegador (`curl`, una
  sonda) y no se le puede robar la cookie. El `business_id` y el usuario salen de la
  sesión, nunca del cuerpo ni de la URL: la guarda es global y una ruta se abre solo con
  `@Public()` (salud, estado del arranque, arranque e ingreso).

### Usuarios, roles y permisos

Hay cuatro roles: `owner`, `admin`, `cashier` y `warehouse`. El propietario es uno solo
por instalación, lo crea el primer arranque y nadie puede darlo ni quitarlo; la base lo
garantiza con un índice único parcial y con la exigencia de que esté activo. Un `admin`
gestiona cuentas operativas (`cashier`, `warehouse`): crearlas, cambiarles el nombre y el
rol, desactivarlas, reactivarlas y fijarles una contraseña nueva. Solo el propietario crea
o gestiona administradores. La contraseña propia la cambia cada persona pidiendo la
actual, y quien crea una cuenta escribe la contraseña inicial: no hay cambio forzado en el
primer ingreso. Nadie cambia su propio rol ni se desactiva, las cuentas no se borran y el
nombre de usuario no se edita. Las capacidades, la regla del propietario único y los
endpoints cerrados por defecto están en
[decisiones/0007-permisos.md](docs/decisiones/0007-permisos.md).

Las sucursales y la auditoría sumaron tres capacidades a esa misma tabla
(`packages/contracts/src/identity.ts`): `viewBranchList` y `manageBranches` son del
propietario y del administrador, y `viewAudit` es solo del propietario, porque la
auditoría nombra la dirección de los intentos de todo el equipo y de él mismo
([decisiones/0011-sucursales-auditoria.md](docs/decisiones/0011-sucursales-auditoria.md)).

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
no toca datos ajenos. Desde S24 también crea su propio **rol limitado**
(`it_app_<aleatorio>`): la aplicación que arranca la suite se conecta con ese rol y no con
el propietario, así que cada prueba e2e ejerce la superficie de privilegios real del
despliegue; las migraciones y el SQL del arnés siguen usando la conexión del propietario,
igual que el servicio `migrate`. Por eso esas credenciales necesitan `CREATEROLE` y
`CREATEDB`, y `migrate` además retira permisos que afectan a todo el servidor PostgreSQL
(ver [0008](docs/decisiones/0008-base-datos-dos-roles.md)): apuntá la suite solo a un
servidor desechable, con un superusuario. Son las
mismas por defecto de `compose.yaml`: una base local desechable, no un secreto. La suite
corre en serie (`maxWorkers: 1`) y falla con un mensaje explícito si no hay base de datos,
en lugar de saltear pruebas.

### Prueba de carga del ingreso (S23)

`scripts/load-login-burst.mjs` mide lo que la suite no puede: 3000 ingresos a la vez contra
el stack real. No corre en `npm test` y necesita el stack levantado y dos usuarios —el que
recibe la ráfaga y otro cuya sesión debe seguir respondiendo—:

```bash
docker compose up -d --build --wait
LOAD_USERNAME=ana LOAD_PASSWORD=una-clave-incorrecta \
LOAD_PROBE_USERNAME=beto LOAD_PROBE_PASSWORD='su clave' \
node scripts/load-login-burst.mjs
```

Qué hace, en orden: una ráfaga chica (`LOAD_SMALL`, 50) para ver la forma de las respuestas,
la ráfaga de `LOAD_TOTAL` (3000) disparada de una vez por el **proxy del panel** —la única
entrada del despliegue— y, mientras corre, dos sondas cada 250 ms: una lectura de sesión con
la cookie de `LOAD_PROBE_USERNAME` y un ingreso de esa misma persona. No imprime
contraseñas, tokens ni cuerpos, descarta cada cuerpo sin leerlo, aborta cada petición a los
`LOAD_TIMEOUT_MS` y se relanza a sí mismo con `--max-old-space-size` para no convertirse en
la caída que mide.

| Variable | Por defecto | Qué es |
|---|---|---|
| `LOAD_BASE_URL` | `http://localhost:8180` | Panel; la ráfaga pega en `/api/v1/auth/login` de ese mismo origen. |
| `LOAD_USERNAME` / `LOAD_PASSWORD` | `ana` / `probe-mala` | Usuario atacado y contraseña incorrecta que se envía. |
| `LOAD_PROBE_USERNAME` / `LOAD_PROBE_PASSWORD` | — (obligatorias) | Otra persona: su ingreso y su lectura de sesión son las sondas. |
| `LOAD_TOTAL` / `LOAD_SMALL` | `3000` / `50` | Intentos de la ráfaga grande y de la primera. |
| `LOAD_CONCURRENCY` | = `LOAD_TOTAL` | Peticiones en vuelo de la ráfaga grande. |
| `LOAD_TIMEOUT_MS` | `15000` | Corte por petición. |
| `LOAD_PROBE_INTERVAL_MS` | `250` | Espera entre sondas. |
| `LOAD_MEMORY_CAP_MB` | `256` | Tope de heap del propio proceso. |
| `LOAD_DRY_RUN=1` | — | Imprime el plan y sale sin enviar una sola petición. |

Lo que prueba: el freno sigue respondiendo `429` (un `429` es un aprobado, no un fallo), la
API no devuelve ningún `5xx` ni un error de red bajo la ráfaga, ninguna sonda tarda 5 s o
más y las lecturas de sesión siguen siendo `200`. Medido sobre el stack entregado: 3000
respuestas `429`, ningún `5xx` y las sondas por debajo de 2 s. Sale con código 1 si algo
de eso se rompe, y corta antes de la ráfaga grande si la chica ya trae `5xx`: no sigue
midiendo un stack que se está cayendo.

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

Fase 1 (Identidad), bloque 1: primer arranque con empresa y propietario, ingreso por
usuario y contraseña, sesión opaca en PostgreSQL con vencimiento absoluto e inactivo,
auditoría append-only, guarda global con rutas públicas explícitas, migraciones
versionadas aplicadas por Compose y las pantallas de configuración inicial, ingreso y
sesión en el shell. La decisión está en
[decisiones/0006-identidad-sesiones.md](docs/decisiones/0006-identidad-sesiones.md).

Bloque 2: gestión de usuarios y roles con la matriz de permisos del servidor, la pantalla
de usuarios en Ajustes y el cambio de contraseña propia
([0007](docs/decisiones/0007-permisos.md)). Endurecimiento antes de la demo: el ingreso y
los cambios de contraseña ya no retienen una transacción ni una conexión mientras corre
argon2 y el hash tiene un tope por proceso ([0009](docs/decisiones/0009-ingreso-reserva-y-hash-acotado.md)),
la API entra con un rol de base limitado que reconcilia `migrate`
([0008](docs/decisiones/0008-base-datos-dos-roles.md)) y ni una base caída ni un `api`
reemplazado dejan el panel sin servicio ([0010](docs/decisiones/0010-nginx-upstream-recreado.md)).
Bloque 3: sucursales y auditoría en pantalla. La empresa tiene sucursales con nombre
único (ignorando mayúsculas), dirección y teléfono opcionales, una principal que nunca se
desactiva y ninguna que se borre; el arranque crea «Principal» en la misma transacción
que la empresa y el propietario, y la migración `0005` repone esa sucursal en las
instalaciones que ya tienen datos. La auditoría, que ya era append-only, se lee desde el
panel del más reciente al más antiguo con paginación por cursor, filtros y sin los
eventos de freno salvo que se pidan, y solo el propietario puede leerla
([0011](docs/decisiones/0011-sucursales-auditoria.md)). Bloque 4: respaldos y restauración.
Un cuarto servicio `backup` copia toda la base cada día en una carpeta del equipo
(`BACKUP_DIR`), prueba cada copia restaurándola en un PostgreSQL desechable y deja el
resultado en un archivo de estado que la API lee de un volumen de solo lectura; el panel
muestra ese estado con la capacidad `viewBackups` y restaurar sigue siendo un procedimiento
a mano con el panel y la API detenidos
([0012](docs/decisiones/0012-respaldos-restauracion.md)).

Fase 1, catálogo (bloque C1): categorías en árbol, unidades con conversiones exactas,
productos con SKU único y códigos de barras, con las capacidades `viewCatalog` y
`manageCatalog` y una auditoría que no se puede reescribir
([0013](docs/decisiones/0013-catalogo-nucleo.md)). Aún sin pantallas: primero las maquetas.

Catálogo, bloque C2: variantes con SKU propio y atributos, productos de tipo servicio y
combos con componentes (que pueden ser variantes), con un único espacio de SKU garantizado
por la base ([0014](docs/decisiones/0014-catalogo-variantes-combos.md)).

Catálogo, bloque C3: listas de precios (una predeterminada) con precios fijos por moneda y
vigencia. La base impide que dos precios de la misma clave se solapen en el tiempo (restricción
de exclusión con `btree_gist`), un precio nuevo cierra el abierto en una sola transacción y
nada se borra. Solo el propietario edita precios (`managePrices`) y cada cambio queda
auditado; el catálogo expone `resolveCatalogPrice` y `GET /api/v1/catalog/prices/resolve` para
el punto de venta ([0015](docs/decisiones/0015-catalogo-listas-de-precios.md)).

Inventario, bloque I1: almacenes por sucursal con uno predeterminado, documentos de
existencias (`receipt`, `adjustment_in`, `issue`, `adjustment_out` y su reversión) numerados por
negocio y tipo, capas de costo FIFO y un kardex append-only que es la fuente de verdad del
stock. El saldo de cada (almacén, producto, variante) es la fila que todo movimiento bloquea, en
un orden fijo que evita interbloqueos, y el stock negativo es un ajuste que solo el propietario
activa y que deja el resto valuado y marcado. El catálogo no cambia la unidad base de un producto
con existencias: declara la pregunta y la responde inventario, sin importarlo
([0016](docs/decisiones/0016-inventario-fifo-kardex.md)).
