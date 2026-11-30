# 0006 — Identidad: sesiones opacas en PostgreSQL, guarda global y auditoría append-only

- **Estado:** aceptada
- **Fecha:** 2026-11-29
- **Contexto de la tarea:** fase 1, bloque 1 (`odd/tasks/identity.md`, S2-S9)

## Decisión

El bloque `identity` (primer arranque, ingreso, sesión y auditoría) se escribe como
módulo hexagonal en `apps/api/src/modules/identity/`: `domain/` y `application/` son
TypeScript plano detrás de puertos, `infrastructure/` usa Drizzle con
`currentTransaction()` en cada sentencia y `interface/` tiene controladores, DTOs, la
cookie y la guarda. `index.ts` es la única superficie para otro módulo.

Los endpoints son exactamente los de `packages/contracts` (`IDENTITY_PATHS`):
`GET /api/v1/setup/status` y `POST /api/v1/setup` públicos, `POST /api/v1/auth/login`
público, `POST /api/v1/auth/logout` y `GET /api/v1/auth/session` con sesión. Códigos:
`201` al crear el negocio, `200` en ingreso y salida.

## Sesiones (S4, S6)

- **Token opaco de 256 bits** (`randomBytes(32).toString('base64url')`) en cookie
  `HttpOnly; SameSite=Lax; Path=/; Max-Age=<TTL absoluto>`; la base guarda **solo el
  SHA-256** del token. Un hash simple basta: el token ya es aleatorio de alta entropía,
  lo que hay que impedir es que una copia de la tabla se pueda reenviar como cookie.
- **`Secure` configurable con `auto` por defecto:** encendido en `production` y apagado
  fuera de ella. `compose.yaml` fuerza `IDENTITY_SESSION_COOKIE_SECURE=false` porque la
  instalación local es HTTP y el navegador descartaría la cookie; la demo en línea pone
  `true`. Descartado: deducirlo del `Origin` o del `X-Forwarded-Proto` de cada petición
  — la cookie se emite al ingresar, no en cada respuesta, y un valor deducido cambia a
  mitad de sesión.
- **Vencimiento absoluto e inactivo** son reglas evaluadas con el reloj, no columnas:
  cambiar la configuración aplica a todas las sesiones y nadie tiene que reescribir
  filas. La sesión se considera viva si `now < createdAt + absoluto` **y**
  `now < lastUsedAt + inactivo`; cada petición aceptada mueve `lastUsedAt`.
- **Salir revoca**: `revoked_at` en la fila (no se borra) y `Set-Cookie` con
  `Max-Age=0`. El token es un secreto que nunca aparece en respuestas, registros ni
  auditoría; solo viaja en la cabecera `Set-Cookie` de la respuesta que lo crea.

## Cookie con nombre propio, sin dependencias

El parseo y la serialización de la cookie están en `interface/session-cookie.ts` (unas
treinta líneas, con prueba exacta del valor serializado) en vez de `cookie-parser`. Se
descartó la dependencia: hay una sola cookie, su formato es parte del contrato y
`cookie-parser` no aporta nada que estas pruebas no cubran.

## Guarda global con rutas públicas explícitas (S5)

La sesión se exige en una **guarda global** (`APP_GUARD`) del módulo de identidad, y una
ruta solo se abre con `@Public()` (`platform/http/public-route.ts`): salud, estado del
arranque, arranque e ingreso. Así el valor por defecto de un controlador nuevo es
«cerrado»: olvidar el marcado cierra el endpoint, no lo abre. La guarda resuelve la
sesión y adjunta `{ sessionId, userId, businessId }` a la petición; ningún DTO lee
`business_id` ni el usuario del cuerpo o de la URL.

Se descartó la alternativa de marcar lo privado (`@RequireSession()`): un endpoint
nuevo nacería público por olvido.

## CSRF por origen, comparando host y puerto (S5)

Una petición que cambia estado (`POST`, `PUT`, `PATCH`, `DELETE`) cuyo `Origin` no es el
origen al que se dirigió la petición se rechaza con `403 FORBIDDEN` y el mensaje del
contrato. Se comparan **host y puerto**: el puerto es parte del origen, y una página
servida desde otro puerto de la misma máquina sí puede ser una página ajena
(`Origin: http://127.0.0.1:1` contra un servidor en `127.0.0.1:8180`). Comparar solo el
host dejaba pasar exactamente ese caso.

El **esquema no se compara, a propósito**: el panel se publica por HTTPS en una demo en
línea y el proxy que termina el TLS reenvía HTTP plano a la API, así que la API ve `http`
detrás de un `Origin` `https`. Comparar el esquema rechazaría toda la demo. Lo que
identifica al par que importa es host y puerto; `SameSite=Lax` ya impide que la cookie
viaje desde otro sitio.

Que el puerto coincida depende de que el proxy reenvíe el `Host` que recibió: nginx usa
`proxy_set_header Host $http_host` (no `$host`, que borra el puerto) y el proxy de Vite
en desarrollo conserva el `Host` (`changeOrigin: false`), así que el puerto publicado
sobrevive al proxy. Un proxy que borre el puerto provoca un `403` en todas las
peticiones, que es la dirección segura de fallar. Descartada la lista de orígenes
permitidos en el entorno: habría que mantenerla sincronizada con cada IP de la LAN y un
valor mal puesto abre o cierra la API entera.

La única excepción es el `:443` que el proxy TLS reenvía en el `Host` cuando el `Origin`
no lleva puerto (`Origin: https://app.local` con `Host: app.local:443`): son el mismo
origen. Ningún otro puerto se normaliza, ni siquiera el otro predeterminado, para que
`Origin: http://127.0.0.1:443` contra `Host: 127.0.0.1` o `Origin: https://app.local:80`
contra `Host: app.local` sigan siendo orígenes ajenos (S25).

Una petición **sin `Origin`** se deja pasar: los navegadores lo envían en todos los
métodos que cambian estado, así que su ausencia significa un cliente que no es un
navegador (`curl`, una sonda), que no se puede engañar para reenviar una cookie. Se
descartó una lista de orígenes permitidos en el entorno: habría que mantenerla sincronizada
con cada IP de la LAN y un valor mal puesto abre o cierra la API entera.

## Un negocio por instalación, decidido por la base (S2)

`business` tiene `install_key` siempre `1` con índice único y `check (install_key = 1)`.
Dos arranques concurrentes pueden pasar los dos la lectura «¿hay negocio?»; la
restricción única deja que **exactamente uno** inserte y el otro recibe `23505`, que el
adaptador traduce a `SetupAlreadyCompletedError` y la interfaz al `409 CONFLICT` del
contrato. Toda la unidad del perdedor se deshace, así que no quedan usuarios ni sesiones
sueltas. Se descartó `SELECT ... FOR UPDATE` sobre una fila centinela: obliga a sembrar
una fila y a bloquearla en cada arranque, y una restricción única es más barata y
declarativa. Se descartó también «contar y luego insertar»: es exactamente el
check-then-act que falla con dos peticiones simultáneas.

Los nombres de usuario son únicos **ignorando mayúsculas** con índice sobre
`lower(username)`; se guarda el nombre como se escribió para no cambiar lo que ve la
persona. El ingreso compara contra el mismo índice.

El nombre de usuario está acotado: entre 3 y 40 caracteres, y sin caracteres de control
(un `\u0000` no se puede guardar en `text` y hacía fallar la inserción con un `500`). En
el arranque se **rechaza** con `400`; en el ingreso nunca se rechaza por su forma —
se quitan los caracteres de control y se recorta a 40 — para que un nombre desconocido,
uno larguísimo y uno real recorran el mismo `401` y la fila de auditoría que el freno
cuenta quede acotada.

## Contraseñas (S6)

`node:crypto` de Node 26 con **argon2id**, `m=19456 KiB` (19 MiB), `t=2`, `p=1` — la
recomendación de OWASP para argon2id — y sal aleatoria de 128 bits por hash. El valor
guardado es la forma PHC (`$argon2id$v=19$m=19456,t=2,p=1$sal$tag`), así que la
verificación lee los parámetros del propio valor y un hash viejo sigue funcionando tras
un cambio de parámetros. `scrypt` se descartó: argon2id es la primera recomendación de
OWASP y está en la biblioteca estándar, sin dependencia nativa.

El hash y la verificación corren **entre** unidades de trabajo, nunca dentro de una
(~100 ms con estos parámetros): sostener una transacción abierta ese tiempo serializaría
escrituras ajenas y, bajo una ráfaga, retendría conexiones del pool. Desde S23 hay además
un tope de cuatro hashes o verificaciones simultáneas por proceso y el resto espera en
memoria ([0009](0009-ingreso-reserva-y-hash-acotado.md)).

En el ingreso, **todo intento cuesta exactamente una verificación**: un usuario que no
existe y uno inactivo verifican contra un hash argon2id fijo (`DUMMY_PASSWORD_HASH` en
`domain/password.ts`, con los mismos parámetros OWASP) y
responden el mismo `401`. Sin eso, saltear argon2 para un usuario inexistente devolvía
una respuesta mucho más rápida y convertía el tiempo en un oráculo de qué usuarios
existen. La verificación se hace antes de mirar `is_active` por la misma razón.

## Auditoría append-only y freno de ingreso, una sola fuente (S3, S7)

`identity_audit_log` guarda arranque, ingreso correcto, ingreso fallido, salida y el
intento rechazado por el freno, con `business_id`, actor, nombre de usuario normalizado,
dirección y momento. Se escribe
**en la misma transacción** que el cambio que describe: por eso el caso de uso del
ingreso devuelve un resultado (`ok` / `invalid` / `throttled`) y el controlador lanza
después la excepción HTTP; lanzar dentro de `unitOfWork.run()` desharía justamente la
fila de auditoría del fallo.

- **Nunca se actualiza, se borra ni se vacía:** un trigger
  (`0001_identity_audit_append_only.sql`) rechaza `UPDATE` y `DELETE` con
  `RAISE EXCEPTION`, y otro por tabla (`0002_identity_no_truncate.sql`) rechaza
  `TRUNCATE`. Hacía falta el segundo: `TRUNCATE` no toca filas, así que no dispara los
  triggers de fila, y su forma `... CASCADE` alcanza tablas que nadie nombró (vaciar
  `business` vacía también usuarios, sesiones y auditoría). La regla queda en la base, no
  en la ausencia de un método del repositorio.
- **`TRUNCATE` se bloquea con un trigger `BEFORE TRUNCATE ... FOR EACH STATEMENT` por
  tabla, no con un *event trigger*:** PostgreSQL no dispara event triggers para
  `TRUNCATE` (comprobado en PostgreSQL 18: un trigger de `ddl_command_start` registra
  `CREATE TABLE` y no se entera de un `TRUNCATE`), así que ese camino parecería una
  guarda y no bloquearía nada. El trigger de tabla sí corre antes del vaciado y puede
  abortarlo, también en cada tabla alcanzada por `CASCADE`. Descartado además
  `ddl_command_end`: corre después y solo la reversión salva las filas. Crear un trigger
  solo exige ser dueño de la tabla, así que no depende de que el servicio `migrate` corra
  como superusuario.
- **`business_id` es anulable solo ahí:** un ingreso fallido con un usuario que no
  existe no tiene negocio que atribuir, y descartar la fila escondería un intento contra
  la instalación. Es la única tabla del bloque sin negocio obligatorio; queda escrito en
  el esquema.
- **El freno cuenta esas mismas filas:** `login_failed` por usuario normalizado **o** por
  dirección dentro de la ventana configurada; al llegar al límite, el ingreso responde
  `429` (mensaje por defecto de la plataforma) aunque la contraseña sea correcta. Se
  descartó una tabla aparte de intentos: duplicaría estado, habría que podarlo y podría
  discrepar con la auditoría. El intento rechazado deja **una** fila propia,
  `attempt_throttled`, que el conteo no mira: reusar `login_failed` habría hecho que
  insistir extendiera el límite que se acaba de alcanzar (S24). Consecuencia asumida: la
  auditoría crece con los intentos fallidos y con los rechazados (es su propósito) y el
  índice `(event, occurred_at)` mantiene la cuenta barata.
- **La cuenta y el registro son un solo paso atómico:** antes de contar, el ingreso toma
  un *advisory lock* de transacción por el usuario normalizado y otro por la dirección
  (siempre los dos en orden fijo para no bloquearse en ciclo). Desde S23 la admisión no
  espera: los dos nombres se toman con `tryLock` (`pg_try_advisory_xact_lock`) y un
  candado ocupado por otro intento es un rechazo, no una cola; solo la unidad que escribe
  el **resultado** de un intento que ya verificó usa `lock` (`pg_advisory_xact_lock`) con
  espera, y eso es lo que mantiene exacto el conteo de S3/S22 —lo fija el caso de la
  sexta contraseña de `identity.security.int.spec.ts`
  ([0009](0009-ingreso-reserva-y-hash-acotado.md))—. Así dos intentos simultáneos no
  pueden leer los dos «todavía no hay fallos» y verificar los dos la contraseña: el que
  espera ve el `login_failed` que el anterior confirmó. El bloqueo se
  libera al terminar la unidad de trabajo, que desde S23 es corta: cubre la cuenta y la
  fila de auditoría, nunca la verificación. El tope de verificaciones simultáneas lo dan
  las plazas de admisión del proceso, para que un pico no gaste argon2 en intentos que el
  límite va a rechazar ([0009](0009-ingreso-reserva-y-hash-acotado.md)). Se descartó un
  contador en memoria **del límite**: no vale con dos procesos de API y no sobrevive a un
  reinicio.
- **Dirección del cliente:** la del socket, salvo que el par sea un proxy declarado en
  `IDENTITY_TRUSTED_PROXY_CIDRS`; en ese caso se cree `X-Real-IP` (que nginx fija desde
  `$remote_addr` y un cliente no puede añadir). El valor por defecto es **vacío: no se
  confía en nadie**, porque creer ese encabezado de cualquier par permite elegir el
  propio cubo del freno y, además, dejar sin servicio la dirección de otro cliente.
  `compose.yaml` declara los rangos privados de la red de Docker
  (`10.0.0.0/8,172.16.0.0/12,192.168.0.0/16`), así que a través de nginx cada navegador
  cuenta por separado. Eso solo es seguro porque la API no publica puerto (sección
  siguiente): el único par que puede abrirle una conexión es el nginx del panel, que es
  justamente el que escribe el encabezado. Con el proxy de Vite en desarrollo todas las
  peticiones llegan del loopback: un solo cliente, que es lo que hay. Un valor reenviado
  que no sea una dirección IP se ignora, porque termina en la auditoría.

## El puerto de la API no se publica (S3)

La entrega publicaba la API en el host (`API_PORT`, 3100). Con esa configuración, quien
llamaba directo no llegaba como sí mismo: llegaba desde la puerta de enlace de Docker
(`172.18.0.1`), una dirección dentro de los rangos privados que `compose.yaml` declara de
confianza para `X-Real-IP`. Bastaba alternar ese encabezado en cada petición para
estrenar un cubo por dirección del freno cada vez —el límite por dirección no llegaba a
dispararse— y, al revés, para gastar el cubo de la dirección del panel y dejar al dueño
sin ingreso. Estrechar los rangos no arregla nada: con la API
alcanzable desde el host cualquiera falsifica el encabezado. Tampoco sirve dejarla en «no
confiar en nadie» dentro de Compose, porque entonces todas las peticiones llegan desde el
nginx del panel y comparten un solo cubo, que es el defecto que la lista de rangos existe
para evitar.

Por eso `compose.yaml` **no publica ningún puerto del servicio `api`**: la única entrada
HTTP es el puerto del panel, que reenvía `/api` al servicio `api` por la red privada. El
encabezado que escribe nginx sigue siendo creíble porque el par que lo escribe es el
propio nginx y nadie más puede abrir una conexión al contenedor. La sonda de la API no
cambia (sigue siendo `fetch('http://127.0.0.1:3000/api/v1/health')` desde dentro del
contenedor); desde el host la salud se consulta por el panel,
`http://localhost:8180/api/v1/health`.

- **Valor explícito vacío:** la interpolación es `${IDENTITY_TRUSTED_PROXY_CIDRS-…}`
  (guion), no `${…:-…}` (guion y dos puntos). La segunda forma trata un valor vacío como
  ausente y vuelve al valor por defecto, así que un `.env` con
  `IDENTITY_TRUSTED_PROXY_CIDRS=` seguía confiando en la red privada, lo contrario de lo
  que documenta el README. Con la primera, vacío es vacío y no se confía en ningún par; la
  API ya lo interpreta como lista vacía, y `app.config.spec.ts` lo fija.
- **Acceso directo, opt-in:** quien necesite hablar con la API sin pasar por el panel
  escribe su propio archivo de override —fuera del repo, nunca versionado— y lo
  superpone:

  ```yaml
  # depuracion.local.yaml: NO se versiona. Reabre el puerto solo en el loopback y, a la
  # vez, deja de creer proxy alguno: cada llamada cuenta por su dirección de conexión y
  # el encabezado X-Real-IP se ignora.
  services:
    api:
      ports:
        - '127.0.0.1:3100:3000'
      environment:
        IDENTITY_TRUSTED_PROXY_CIDRS: ''
  ```

  ```bash
  docker compose -f compose.yaml -f depuracion.local.yaml up -d --wait
  ```

  Ese override es seguro justamente porque vacía la lista y escucha solo en el loopback:
  el puerto publicado deja de ser un cubo elegible por el cliente. Con los rangos privados
  de confianza **y** el puerto publicado se vuelve al defecto que esta corrección cierra,
  y por eso no hay un archivo así en el repo: versionarlo sería abrir el agujero por
  defecto.
- **Prueba del despliegue:** `apps/api/src/platform/config/compose-publish.spec.ts` lee
  `compose.yaml` sin dependencias y exige que el bloque de `api` no tenga `ports:`, que el
  panel sí lo tenga y que la interpolación de los CIDR sea la de guion. Corre en
  `npm test`.

## Migraciones (S9)

`infrastructure/identity.schema.ts` es la fuente; el SQL versionado vive en
`apps/api/drizzle` (`0000_identity_schema.sql` + `0001_identity_audit_append_only.sql` +
`0002_identity_no_truncate.sql` + `meta/_journal.json`, el diario de drizzle-kit
0.31.11). La migración del trigger se
escribe a mano porque ningún `diff` de esquema expresa un trigger; se revisa como el
resto del SQL.

- **Se aplican explícitamente**, nunca al arrancar la API: un `migrate` service en
  `compose.yaml` usa la misma imagen (que incluye `apps/api/drizzle`) y ejecuta
  `node apps/api/dist/platform/database/migrate.js`; la API espera
  `service_completed_successfully`. Así `docker compose up -d --build --wait` aplica el
  esquema desde un volumen vacío, un segundo `up` no repite nada y `docker compose down`
  sigue funcionando sin tocar datos. Descartado migrar en `main.ts`: dos procesos de API
  competirían por el esquema y el arranque de la API dejaría de ser «sirve lo que hay».
- **Desarrollo:** `npm run db:migrate --workspace @mipyme-os/api` (compila la API y
  ejecuta el mismo archivo compilado). `npm run db:generate --workspace @mipyme-os/api`
  regenera el SQL desde el esquema; generar no necesita base de datos.
- **Pruebas:** la suite de integración crea un esquema desechable con `search_path`
  apuntado ahí, aplica **las migraciones reales** (`migrationsSchema` = ese esquema, para
  que el diario no se comparta entre corridas) y prueba en servidor real las
  restricciones, el trigger y el arranque concurrente.

## Inyección de dependencias sin decoradores en `application/`

Los casos de uso son clases planas construidas con `useFactory`, y se inyectan por
**token simbólico** (`SETUP_SERVICE`, `SESSION_SERVICE`, …) con `@Inject`. Con un
`import type` (lo que exige `consistent-type-imports`) la clase es solo un tipo en
tiempo de ejecución y Nest no puede resolverla; el token evita decorar `application/` y
mantiene el lint como está. El mismo patrón se usa para las políticas
(`SESSION_COOKIE_SETTINGS`) y los repositorios (`BUSINESS_REPOSITORY`, …).

## Consecuencias

- `PlatformModule` pasa a ser `@Global()` y exporta `APP_CONFIG`: identidad y las
  funcionalidades siguientes inyectan la configuración y el `UnitOfWork` sin importar la
  plataforma, y sin crear un segundo módulo de base de datos (un segundo pool).
- `AllExceptionsFilter` reconoce `ApiErrorException`, que lleva su propio código y
  mensaje. Sin eso, un `401` de credenciales saldría con el mensaje por defecto y el
  texto real escondido en `details`, contra el contrato.
- Los controladores que existían solo para pruebas (`error-envelope.e2e.spec.ts`) se
  marcan `@Public()`: la guarda global los cerraría y taparía el filtro que prueban.
- Variables nuevas (ver el README y `compose.yaml`): `IDENTITY_SESSION_COOKIE_NAME`,
  `IDENTITY_SESSION_COOKIE_SECURE`, `IDENTITY_SESSION_ABSOLUTE_TTL_SECONDS`,
  `IDENTITY_SESSION_IDLE_TTL_SECONDS`, `IDENTITY_LOGIN_MAX_FAILURES`,
  `IDENTITY_LOGIN_THROTTLE_WINDOW_SECONDS` y `IDENTITY_TRUSTED_PROXY_CIDRS`, todas
  opcionales y validadas al arrancar. La última es una lista de CIDR separada por comas
  (por defecto vacía) y `compose.yaml` fija los rangos privados de su red con la forma
  `${VAR-default}`, así que un valor vacío en `.env` significa no confiar en nadie.
- **La API no publica puerto en el host** y `API_PORT` quedó sin uso: el panel es la
  única entrada HTTP del sistema desplegado.
- **Errores de validación con campo:** el contrato agrega `FieldError` y
  `fieldErrors?` al sobre de error. Un cuerpo rechazado sigue mandando los mensajes en
  `details` (compatible con lo anterior) y ahora también en `fieldErrors`, cada uno con
  el campo al que pertenece, para que la pantalla lo muestre junto a su input. Los
  textos y su campo viven en `IDENTITY_VALIDATION_MESSAGES` y
  `IDENTITY_VALIDATION_FIELD_BY_MESSAGE`, así que la API y el panel no pueden discrepar.
- **Los registros de error no llevan texto de la excepción:** el filtro global registra
  clase de la excepción, código estable, estado y `requestId`, nunca el mensaje ni el
  stack. Un `SyntaxError` del lector de JSON trae el cuerpo —contraseña incluida— y el
  error de drizzle trae la consulta con sus parámetros (el hash de la contraseña o el del
  token de sesión), así que copiarlos era filtrar secretos por el registro y por la
  respuesta. Por lo mismo, el sobre solo copia los mensajes de validación propios: el
  mensaje de cualquier otra excepción puede citar la petición y se descarta.
- **Revisión:** si aparece un segundo origen legítimo (por ejemplo el panel en otro
  host), esta decisión se revisa con una lista de orígenes explícita y su prueba; hoy no
  hay ninguno porque el panel habla con su mismo origen.
