# 0012 — Respaldos: un contenedor que copia y se prueba solo, y una restauración que se hace a mano

- **Estado:** aceptada
- **Fecha:** 2026-12-02
- **Contexto de la tarea:** fase 1, bloque 4 (`odd/tasks/identity.md`, S44-S53)

## Decisión

Los respaldos son un **cuarto servicio de Compose** —`backup`, con la imagen
`postgres:18-alpine`— que escribe un `pg_dump` en formato custom de toda la base en una
carpeta del equipo anfitrión (`BACKUP_DIR`, por defecto `./backups`), **prueba cada copia
restaurándola en un PostgreSQL desechable dentro de su propio contenedor** y deja el
resultado en un archivo pequeño, `status.json`, que la API lee de un volumen montado en
solo lectura. La restauración **no** es una función del panel: es
`docker compose run --rm restore <archivo> --yes`, un procedimiento a mano que exige
detener el panel y la API (decisión y comandos en el README).

El sistema no copia datos fuera del equipo: no hay subida a la nube, no hay cifrado hecho
por la aplicación y no hay pantalla que dispare un respaldo ni una restauración. La
protección de las copias es el disco donde quedan (ver *Asunciones*).

Se eligió esta forma porque el riesgo que el plan nombra es «apagones y pérdida de
equipo»: la copia tiene que existir **sin que nadie se acuerde de hacerla**, tiene que
estar **fuera de la base** y tiene que servir de verdad el día que se necesite. Un archivo
que se escribe pero nunca se restauró no cumple la tercera condición, y por eso la
verificación es parte del respaldo y no un paso aparte.

## Un contenedor con un bucle, no cron del equipo anfitrión (S44, S45)

El servicio corre la misma imagen que el servidor de base de datos —así `pg_dump` y
`pg_restore` son siempre de la versión que responde— y ejecuta `scripts/backup/backup-loop.sh`,
un guion versionado montado en solo lectura, no una línea de `command:`. Publica **ningún
puerto**.

| Pieza | Valor |
|---|---|
| Servicio | `backup` (`postgres:18-alpine`), `restart: unless-stopped` |
| Entrada | `/opt/mipyme-backup/backup-loop.sh` (desde `scripts/backup/`, solo lectura) |
| Carpeta | `${BACKUP_DIR:-./backups}` montada en `/backups`; `./backups` está en `.gitignore` |
| Cadencia | revisa cada `BACKUP_CHECK_SECONDS` (900 s) y copia si no hay copia válida o la más nueva supera `BACKUP_INTERVAL_HOURS` (24 h) |
| Credenciales | las del propietario, por variables `PG*`; la contraseña va en `PGPASSWORD`, nunca en un argumento ni en un registro |
| Espera a | `postgres` sana y `migrate` terminado bien |

Por qué un contenedor con bucle y no `cron` del anfitrión:

- **Funciona igual en Linux y en Windows con Docker Desktop.** La instalación es la
  computadora de un negocio, no un servidor administrado; un cron del anfitrión obliga a
  un guion distinto por sistema y a alguien que lo instale.
- **Se pone al día al arrancar.** La primera comprobación corre al iniciar, así que un
  equipo que estuvo apagado hace su copia en cuanto vuelve. Un cron con hora fija se
  salta el día entero, que es exactamente el caso del apagón.
- **No depende de la herramienta del anfitrión ni de su versión.** El `pg_dump` viaja con
  el servidor, y la contraseña vive en el entorno de Compose, no en un archivo de cron.
- **Una base caída no se convierte en un bucle de caídas.** Sin PostgreSQL el intento
  falla con `database_unreachable`, la última copia buena queda intacta y el servicio
  sigue vivo esperando el siguiente chequeo; `restart: unless-stopped` solo cubre que el
  proceso se caiga.
- **Dos copias no corren a la vez.** Un `flock` sobre un archivo oculto en la carpeta de
  respaldos (`.mipyme-backup.lock`) serializa los intentos, también entre dos contenedores
  sobre la misma carpeta; el candado muere con su proceso, así que un intento interrumpido
  no bloquea el siguiente.
- **Una carpeta que no acepta escritura no se convierte en un bucle de reinicios.** El
  candado se abre dentro de la carpeta de respaldos, así que un disco externo desconectado
  o remontado en solo lectura falla justo ahí. Ese fallo se registra como
  `dir_not_writable` en `status.json` —el volumen de estado es aparte y no depende de esa
  carpeta—, deja su constancia en el registro y el bucle espera el `BACKUP_CHECK_SECONDS`
  normal y vuelve a intentar; cuando la carpeta acepta escritura, el chequeo siguiente
  decide otra vez si toca copiar. El contenedor no sale ni se reinicia.

Descartado: `cron` del anfitrión (arriba), un temporizador dentro de PostgreSQL (mezcla los
papeles: la base tendría que copiarse a sí misma y no podría verificar la copia como un
cliente aparte) y copiar después de cada escritura (la escritura ya es transaccional; el
plan pide respaldos automáticos diarios, no un archivo de registro continuo).

## La restauración probada: una copia que no se puede restaurar no se guarda (S47)

Un intento, en este orden, en `scripts/backup/attempt.sh`:

1. la carpeta existe y acepta archivos, y el disco tiene espacio (`dir_not_writable`,
   `disk_full`);
2. PostgreSQL responde (`database_unreachable`);
3. `pg_dump --format=custom --no-owner --no-privileges` escribe bajo un **nombre
   temporal** (`.mipyme-<UTC>.dump.part`): nadie ve una copia a medias con el nombre
   final; si se queda sin espacio a mitad es `disk_full` —el espacio libre y el mensaje de
   `pg_dump` se miden **antes** de borrar el archivo a medias, que si no devolvería el
   espacio que acaba de liberar—, y cualquier otra falla del volcado es `dump_failed`;
4. la suma de verificación se escribe y **no queda vacía** —con la carpeta exactamente
   llena el archivo se crea y lo que falla es la escritura— y `pg_restore --list` acepta el
   volcado; un volcado escrito entero que falla aquí, o al verificar su suma con el nombre
   final, es `dump_failed`, nunca `disk_full`;
5. `tested-restore.sh` restaura la copia en un clúster desechable (`verify_failed`);
6. **solo entonces** el archivo se renombra a `mipyme-<UTC yyyymmddThhmmssZ>.dump`, se
   escribe su `.sha256` y, ya con el nombre final, `sha256sum -c` desde la carpeta lo
   verifica: sin eso el intento falla y no deja nada;
7. se reescribe `status.json` y, con una copia nueva válida, la retención borra las más
   viejas.

Una copia cuenta solo si tiene su `.sha256` no vacío y ese control pasa **después** de la
escritura, además de `pg_restore --list` y la restauración probada. Con el disco lleno el
intento termina en `disk_full` —no en `dump_failed`— y el estado conserva la última copia
buena: nunca queda un archivo a medias con nombre de copia válida, y la restauración se
niega a usar un archivo así.

Un intento fallido no borra ninguna copia que ya estuviera: la retención solo corre
después de una copia nueva válida (S46), así que con el disco lleno **no se libera espacio
solo**. El propietario hace espacio o mueve a otro medio las parejas `mipyme-*.dump` y
`.sha256` más viejas; el bucle reintenta en cada chequeo y la retención normal vuelve a
aplicarse después del siguiente intento bueno. Borrar copias válidas por cuenta propia en
un disco lleno sería el peor cambio posible, y tampoco ayuda cuando lo que llena el disco
es una sola copia.

`--no-owner --no-privileges` está en los dos guiones a propósito: una copia tiene que
poder restaurarse en un equipo nuevo cuyos roles se llamen distinto, y `migrate` vuelve a
crear el rol de la aplicación y sus concesiones en el siguiente `up` (S24, S49).

El clúster desechable del paso 5 vive **dentro del contenedor de respaldos**:

- se crea en un directorio de `mktemp -d` y se borra al terminar, también si lo
  interrumpen;
- `initdb` y `postgres` corren como el usuario `postgres` de la imagen (`gosu`), con
  `listen_addresses = ''`: solo escucha en un socket de unix dentro de ese directorio, sin
  TCP, así que ninguna otra cosa puede conectarse;
- el clúster vivo solo se lee, con el entorno `PG*` del servicio;
- `fsync`, `synchronous_commit` y `full_page_writes` van apagados porque ese clúster se
  borra en segundos.

Y comprueba tres cosas: que el `pg_restore` termina en 0, que **todas** las tablas de
aplicación de la base viva existen en la copia restaurada y que la cantidad de
migraciones aplicadas coincide con la de la base viva. Las filas por tabla se guardan en
el estado como información, no como regla.

Por qué se paga el costo de arrancar un segundo PostgreSQL por cada respaldo: una suma de
verificación solo prueba que los bytes no cambiaron, no que el archivo esté completo ni que
se pueda restaurar. Un `pg_dump` cortado por un corte de energía, un archivo copiado a
medias a un disco extraíble o un esquema incompleto pasan la suma y fallan la restauración.
La restauración probada convierte «hay un archivo» en «este archivo puede devolver el
negocio»; una copia que no pasa se borra y el intento se registra como fallo, así que la
copia que el panel llama buena es una que ya se restauró una vez.

Descartado: confiar en el código de salida de `pg_dump` (una interrupción deja un archivo
truncado con nombre final), verificar solo la suma y verificar restaurando sobre la base
viva (tocaría los datos de producción).

## El archivo de estado y la única lectura de la API (S48, S51, S52)

`status.json` se escribe de forma atómica (temporal en el mismo volumen y renombre) y tiene
**exactamente cinco campos**, definidos en `packages/contracts/src/backups.ts`:
`schemaVersion`, `intervalHours`, `lastAttempt` (`at` y `result`), `lastSuccess` (instante,
nombre, tamaño, `sha256` y filas por tabla; `null` hasta la primera copia válida) y
`failureCode`. El código de fallo sale de un conjunto cerrado —`dir_not_writable`,
`database_unreachable`, `dump_failed`, `verify_failed`, `disk_full`, `unexpected`— y un
intento fallido **no toca** los campos de la última copia buena: el panel sigue diciendo
cuál es el último archivo que realmente existe.

El lector de la API es estricto y responde `unknown` —nunca una fecha inventada ni un `500`—
cuando el archivo falta, no se puede leer, no tiene la forma publicada, lleva un intervalo
mayor de 8784 horas (366 días) o un instante más de diez minutos en el futuro; la misma
tolerancia de diez minutos aplica el servicio de respaldos a los nombres de archivo. Y si el
volumen de estado se pierde pero la carpeta tiene una copia reciente y completa, el
siguiente chequeo escribe el estado a partir de esa copia —instante, tamaño y suma salen del
archivo— en lugar de quedarse en `unknown` hasta el próximo respaldo. «Completa» se
comprueba, no se supone: cada candidata se verifica contra su `.sha256` (el nombre que la
suma registra tiene que ser el de esa copia) y con `pg_restore --list`, gana la más nueva que
pasa las dos comprobaciones, una cuya suma no coincide se salta con una línea de aviso y
nunca se registra como buena, y si ninguna pasa ese chequeo hace un respaldo de verdad en vez
de inventar un éxito.

La API lee ese archivo desde `BACKUP_STATUS_PATH` (por defecto
`/backup-status/status.json`), el volumen `backup-status` montado **en solo lectura** en el
servicio `api`. La API nunca ve un `pg_dump`: si viera la carpeta, cualquier fallo suyo
sería una fuga de hashes de contraseña y de la auditoría entera. El archivo se abre, se
comprueba su tamaño contra un tope y se lee como mucho ese tope, así que la memoria del
proceso no depende de lo que esté montado.

`GET /api/v1/backups/status` responde un estado y nada más:

| Estado | Cuándo |
|---|---|
| `never` | todavía no hay ninguna copia válida |
| `ok` | hay copia válida y no está atrasada |
| `stale` | la última copia buena es más vieja que **dos veces** `intervalHours`: un intento perdido es un aviso, dos seguidos son un estado que hay que decir |
| `failed` | el último intento falló (y, si hay copia previa, no está atrasada: `stale` gana, porque el hueco creciente es el hecho más grave) |
| `unknown` | el archivo falta, no se puede leer o no es válido. Nunca un `500`: la respuesta honesta es «no lo sé» |

El cuerpo lleva el estado, los dos instantes, el tamaño de la última copia válida y, si
falló, el código. No lleva nombre de archivo, ni ruta, ni la copia: el panel no necesita
saber dónde está el respaldo para decir cómo está. La capacidad es `viewBackups`, del
propietario y del administrador (el estado no tiene nada sensible y el administrador puede
tener que actuar), cerrada por defecto como el resto (S12): `403` para los otros roles,
`401` sin sesión, `Cache-Control: no-store`. Leer el estado no se audita, y un respaldo o
una restauración tampoco: la auditoría cuenta cambios de datos, no mantenimiento del
equipo.

La pantalla «Respaldos» (S52) traduce esos cinco estados a frases llanas —«Tus datos están
respaldados», «El respaldo está atrasado», «El último respaldo falló», «Sin respaldos»,
«No se pudo leer el estado de los respaldos»—, muestra la última copia con su instante en
la zona del navegador y su tamaño, y para `stale`, `failed` y `unknown` dice qué revisar
(la carpeta, el disco, el servicio). **No tiene botón de restaurar**: restaurar es un
procedimiento a mano, y la pantalla lo dice.

Se descartó que la API leyera la carpeta de respaldos para mostrar el nombre o el listado:
duplicaría el riesgo anterior a cambio de un dato que el panel no necesita. Se descartó
también guardar el estado en la base: un respaldo del que no se puede escribir el estado
—disco lleno, base caída— tiene que poder registrarse justamente cuando la base o el disco
son el problema, y un archivo pequeño en su propio volumen lo consigue.

## La restauración es un procedimiento a mano (S49)

El servicio `restore` usa la misma imagen y los mismos guiones, tiene el perfil `tools`
(así `docker compose up` nunca lo arranca) y no publica nada. En orden, con `--yes`:

1. comprueba el `.sha256` de al lado y que `pg_restore --list` lea el archivo;
2. **se niega si hay otras sesiones conectadas a la base** (cuenta las conexiones de
   cliente que no son la suya) y lo dice en español, con el comando para detener el panel y
   la API (y el servicio de respaldos, si está copiando en ese momento);
3. escribe `pre-restore-<UTC>.dump` del estado actual, le escribe al lado su
   `pre-restore-<UTC>.dump.sha256` y lo verifica con `pg_restore --list` y `sha256sum -c`
   (si esa copia no se puede escribir, o el volcado o su suma quedan dañados, borra los
   archivos a medias y no restaura nada);
4. abre **una sola transacción** con `psql`, borra dentro de ella los esquemas de la
   aplicación con `CASCADE`, vuelve a crear `public` y carga el volcado (`--clean
   --if-exists --no-owner --no-privileges`) por esa misma conexión;
5. cualquier fallo sale con código distinto de cero y un mensaje en español.

Sin `--yes` solo imprime el plan y no toca nada. La negativa por sesiones conectadas
distingue una de varias en español: «hay 1 sesión conectada» y «hay N sesiones conectadas».

- **Una sola transacción, abierta por `psql`.** `pg_restore --single-transaction` no sirve
  para este caso, porque no puede envolver el borrado de esquemas que hace falta debajo. La
  transacción la abre `psql` (`BEGIN`) y el SQL del volcado se le transmite por la tubería,
  así que el borrado y la carga se confirman juntos: si algo falla a mitad, PostgreSQL
  deshace todo y la base queda exactamente como estaba. Sin eso, una restauración fallida
  dejaría media base vieja y media nueva, que es peor que no haber restaurado.
- **El `COMMIT` solo se imprime si el volcado se generó entero.** El código de salida de
  `pg_restore` no llega al final de una tubería, así que un testigo recuerda que falló; sin
  el `COMMIT`, la sesión termina con la transacción abierta y PostgreSQL la revierte, de modo
  que un guion truncado nunca deja media restauración confirmada.
- **Se reemplazan los esquemas de la aplicación, no objeto por objeto.** `pg_restore --clean`
  borra cosa por cosa y se detiene en el primer objeto del que algo dependa: una base que ya
  corrió una migración más nueva es exactamente ese caso, y por eso antes una copia de
  esquema anterior no se podía restaurar encima (S50 c). Borrar `public` y `drizzle` con
  `CASCADE` y volver a crear `public` deja la base con la forma que el volcado espera, sea
  cual sea lo que la migración nueva agregó.
- **La copia previa** existe porque restaurar el archivo equivocado es la única forma de
  perder el trabajo del día: primero se guarda lo que hay, después se pisa. Esa copia tiene
  también modo `0600` y **su propio `.sha256` al lado**, en el mismo formato que el de los
  respaldos: sin él el servicio rechaza el archivo, así que la restauración se lo escribe
  para que la copia de seguridad sea restaurable tal cual, sin que nadie componga una suma a
  mano. Volver atrás es `docker compose run --rm restore pre-restore-<UTC>.dump --yes`.
  Retención no la borra nunca (`pre-restore-*` no coincide con el patrón de nombres), así que
  se acumula hasta que alguien la borre a mano.
- **La restauración no valida el contenido, solo la forma.** Un volcado válido de otra base
  —otro negocio, una prueba— o de una base vacía pasa la suma y `pg_restore --list`, se carga
  igual y el comando termina en 0: los datos actuales quedan reemplazados por los del archivo
  y el éxito significa «se reemplazó», no «es lo que había que restaurar». No hay ningún dato
  dentro del volcado que permita distinguir el negocio correcto, y comprobarlo a mano sería
  una promesa que el comando no puede cumplir; la red de seguridad es la copia previa, que se
  escribe antes de tocar nada y es la forma de volver.
- **Nada de `--yes` por defecto:** el comando sin la opción es la forma de mirar antes de
  romper.
- **Después de restaurar hay que volver a levantar**: el siguiente `docker compose up` corre
  `migrate`, que reaplica el rol de la aplicación y sus concesiones (el volcado va sin
  dueño ni privilegios) y aplica las migraciones más nuevas que la copia. La API espera a
  que `migrate` salga bien, así que no atiende contra un esquema a medio actualizar.

Por qué no hay un botón en el panel: la restauración necesita la base para ella sola y
destruye los datos actuales, así que **quien pueda pulsarla tiene que poder apagar el panel
y la API que la sirven**, y eso no lo puede hacer una petición HTTP. Un botón con diálogo
de confirmación daría a cualquier propietario o administrador —o a un error de la propia
pantalla— un solo clic entre el negocio y la pérdida del día. Además el procedimiento no se
audita ni se puede auditar bien: ocurre con la API detenida, que es justamente la que
escribe la auditoría.

Descartado: restaurar en caliente (habría sesiones y escrituras a mitad), `--clean` sin
copia previa, y una restauración «parcial» de una tabla suelta (el volcado es de la base
entera; recuperar una tabla es una operación de experto con el archivo en la mano).

## Las tres formas de recuperar (S50) y qué está probado

Los tres caminos comparten el procedimiento del README:

- **(a) restaurar en la misma instalación.** Se detiene el panel y la API, se restaura una
  copia anterior con `--yes` y se vuelve a levantar. Los datos vuelven al instante de la
  copia y **el ingreso funciona con los usuarios restaurados**, porque los hashes viajan en
  el volcado. Las sesiones también vuelven como estaban, con sus mismas fechas de
  vencimiento: una que ya había vencido sigue vencida.
- **(b) equipo nuevo con volumen vacío.** Se instala el mismo código, se pone la copia (y su
  `.sha256`) en la carpeta de respaldos, se levanta solo PostgreSQL, se restaura y se
  levanta todo. La empresa, los usuarios, las sucursales y la auditoría vuelven; la
  sucursal «Principal» existe **una sola vez** (está en la copia, y la migración que la
  repone es idempotente) y `migrate` crea el rol de la aplicación, que no viaja en el
  volcado.
- **(c) una copia de un esquema anterior bajo código nuevo.** Funciona **en la misma
  instalación**, encima de una base que ya corrió migraciones más nuevas, y también en un
  equipo nuevo con el volumen vacío: en los dos casos la restauración reemplaza los esquemas
  de la aplicación por los del respaldo y el siguiente `up` aplica las migraciones que
  falten (por ejemplo `0005`, que rellena exactamente una sucursal «Principal») y reaplica el
  rol limitado de la aplicación con sus concesiones (S24). El registro de migraciones de la
  copia dice hasta dónde llegó, así que `migrate` aplica solo lo que falta.

**Qué prueba la suite y qué no.** `npm run test:backup` corre los guiones dentro de la
misma imagen `postgres:18-alpine`, contra un PostgreSQL desechable propio y con las
migraciones reales del proyecto:

- el intento guarda un archivo con nombre, suma de verificación y modo `0600`, y registra
  el éxito; `status.json` tiene exactamente los cinco campos publicados;
- una variable mal escrita cae a su valor por defecto con una sola línea y el bucle sigue
  vivo, y un `BACKUP_KEEP` mal escrito no borra copias;
- los restos de un intento interrumpido (`.part` viejos y las carpetas temporales de la
  restauración probada) se borran sin tocar nada más;
- con el disco lleno el intento falla como `disk_full` —también cuando el espacio se
  acaba a mitad del volcado—, sin dejar archivo a medias y sin borrar ninguna copia
  anterior; un nombre con fecha en el futuro no cuenta para la decisión ni para la
  retención;
- faltando `status.json` pero con una copia válida reciente, el estado se escribe desde esa
  copia, y nunca se inventa un éxito cuando no hay ninguna;
- un fallo se registra con su código y conserva la última copia buena; una carpeta que no
  se puede escribir —también cuando lo que no se puede abrir es el candado dentro de
  ella— sale como `dir_not_writable`, el bucle sigue vivo y reintenta, y no como una
  caída;
- la retención se aplica solo después de una copia válida y nunca toca archivos ajenos ni
  `pre-restore-*`;
- una copia que no pasa la restauración probada se borra;
- la primera comprobación corre al arrancar, no se solapan dos intentos (candado) y el
  servicio sigue en pie con PostgreSQL inalcanzable;
- la contraseña no aparece en ninguna salida, ni en `status.json`, ni en una línea de
  comandos;
- la restauración: el plan sin `--yes` no cambia nada, se niega con sesiones conectadas y lo
  dice en español, escribe la copia previa, restaura, **deja los datos como estaban cuando
  falla a mitad** (una vista que depende de una tabla que el volcado recrea) y rechaza una
  suma que no coincide; y una copia de esquema anterior se restaura encima de uno más nuevo,
  sobre la misma base y sobre una base vacía, con el registro de migraciones de la copia
  intacto;
- la conexión de Compose se lee como texto: imagen, guion versionado, `BACKUP_DIR`, volumen
  de estado en solo lectura, perfil `tools` y ningún puerto.

Lo que **no** cubre una prueba automática es el recorrido de punta a punta en el stack
entregado: entrar al panel con los usuarios restaurados y `migrate` aplicando las
migraciones pendientes y el rol de la aplicación después de restaurar en un volumen vacío.
Las piezas están probadas por separado —el volcado, la restauración, `migrate` y sus
concesiones, el ingreso—, pero la secuencia completa se comprueba siguiendo el
procedimiento del README; conviene recorrerlo al menos una vez antes de publicar la demo y
anotar el resultado en la especificación. La pantalla «Respaldos» se prueba con respuestas
simuladas de la API, no contra el servicio real.

## Nombres, permisos y retención (S44, S46)

- **Nombre fijo:** `mipyme-<UTC yyyymmddThhmmssZ>.dump`, de ancho constante, así que ordenar
  los nombres como texto es ordenarlos por fecha; es lo que usan la retención y la decisión
  de si toca copiar.
- **Suma de verificación al lado:** `<hash>  <nombre>`, el mismo formato que produce
  `sha256sum`, así que `sudo sha256sum -c mipyme-….dump.sha256` funciona desde la carpeta.
  Un archivo con su `.sha256` es la marca de «completo»: un intento interrumpido deja un
  `.part` que ningún patrón reconoce.
- **Modo `0600`** (`umask 077`) para el volcado y su suma: contienen los hashes de las
  contraseñas y todas las direcciones de la auditoría. `status.json` es `0644` a propósito:
  lo lee el contenedor de la API, que corre como usuario sin privilegios, desde su montaje
  de solo lectura.
- **Retención:** solo después de una copia nueva válida, solo sobre nombres que coinciden
  con el patrón **y** tienen su `.sha256`, y solo hasta dejar las `BACKUP_KEEP` más nuevas
  (14 por defecto, mínimo 1). Nada se borra tras un intento fallido y `pre-restore-*` nunca
  entra en la cuenta.
- **Nombres del futuro.** Un archivo con fecha más de diez minutos en el futuro (un reloj
  mal puesto) no cuenta como copia reciente, no es el más nuevo para la retención y
  **nunca** lo borra la retención: el bucle deja una línea de aviso y lo ignora hasta que el
  reloj se corrija.
- **Restos de un intento interrumpido.** Un corte de energía deja archivos
  `.mipyme-….dump.part`; el bucle los borra bajo el candado, solo los dos nombres que crea
  `attempt.sh` y solo si tienen más de una hora, así que nunca molesta a un intento en
  curso. La restauración probada barre por nombre exacto las carpetas temporales que dejó un
  `kill -9`, sin buscar procesos ni matar nada. Y una copia previa a una restauración que no
  se pudo terminar se borra a sí misma antes de abortar.
- **Dueño de los archivos.** El contenedor de respaldos corre como `root`, así que en Linux
  los volcados quedan a nombre de `root` con `0600`: copiarlos a un disco externo desde una
  cuenta normal necesita `sudo` (`sudo cp …`), y leerlos para comprobar la suma también
  (`sudo sha256sum -c …`, sin `sudo` responde «Permission denied»), o el servicio `restore`,
  que lee cualquier archivo que se ponga en `BACKUP_DIR` (acepta el nombre dentro de esa
  carpeta o una ruta completa).

## Variables de entorno

| Variable | Por defecto | Qué es |
|---|---|---|
| `BACKUP_DIR` | `./backups` | carpeta del anfitrión donde quedan las copias; ignorada por git |
| `BACKUP_CHECK_SECONDS` | `900` | cada cuánto revisa el servicio si toca copiar |
| `BACKUP_INTERVAL_HOURS` | `24` | edad máxima de la copia más nueva antes de hacer otra |
| `BACKUP_KEEP` | `14` | cuántas copias válidas se conservan (mínimo 1) |

`BACKUP_STATUS_PATH` no se escribe en `.env`: `compose.yaml` lo fija en
`/backup-status/status.json` para `backup` y para `api`, y el valor por defecto de la API
sin Compose es el mismo camino. Los tres números se leen como enteros decimales: un cero a
la izquierda es solo presentación y se quita antes de cualquier cuenta (en `sh` un cero a la
izquierda se lee como octal), así que `08` son 8 y `010` son 10, y lo que llega a
`status.json` es siempre un número JSON válido. Un valor que no sirve —vacío, `0`, texto, un
signo o un número fuera del rango— **no** detiene el bucle: el servicio usa el valor
documentado (900 s, 24 h o 14) con **una** línea `AVISO …` en `docker compose logs backup`
que nombra la variable, y sigue copiando. `BACKUP_INTERVAL_HOURS` se limita a 8784 horas
(366 días), el mismo tope que acepta el lector de `status.json`, así que el servicio nunca
escribe un archivo que la API tenga que descartar. Un `BACKUP_KEEP` mal escrito cae al valor
por defecto y nunca borra copias.

## Asunciones (no pedidas por el usuario, cambiables)

- **Respaldo diario de toda la base.** No hay copias incrementales ni archivo de registro
  continuo (WAL).
- **La carpeta la elige el propietario** y nada sale del equipo por sí solo: no hay subida a
  la nube, porque el plan lista el acceso a la nube desde Cuba como un riesgo a verificar
  por proveedor.
- **La aplicación no cifra las copias:** la protección es el disco cifrado del equipo o del
  medio extraíble. Es un pendiente, no una propiedad que ya exista.
- **El servicio de respaldos usa las credenciales del propietario.** Un rol de respaldo de
  solo lectura es un pendiente.
- **El contenedor de respaldos corre como `root`** (el `entrypoint` del servicio es el
  bucle, así que no cambia de usuario como haría el de la imagen), y por eso los volcados
  quedan a nombre de `root`; en Linux copiarlos a un disco externo necesita `sudo` o el
  servicio `restore`. Correr el bucle como un usuario sin privilegios es un pendiente.
- **El propietario y el administrador leen el estado** y nadie dispara un respaldo ni una
  restauración desde el panel.
- **La auditoría no registra respaldos ni restauraciones.**

## Descartado

- **`cron` del anfitrión:** un guion y una instalación por sistema operativo, sin ponerse al
  día tras un apagón y con la contraseña en un archivo del equipo.
- **Subir las copias a un servicio en la nube:** no está pedido y agrega una dependencia de
  red y de confianza que el plan todavía no decidió.
- **Cifrar el archivo con una clave de la aplicación:** la clave tendría que estar en el
  mismo equipo para que un arranque desatendido pudiera restaurar, así que no protege del
  robo del equipo; el cifrado del disco sí.
- **Un botón de restaurar en el panel:** no puede detener la API que lo sirve y pone la
  pérdida de datos a un clic.
- **Que la API vea la carpeta de respaldos:** un fallo de la API sería una fuga de hashes y
  de la auditoría.
- **Copiar solo la auditoría o solo algunas tablas:** el volcado es de la base entera; una
  copia parcial no reconstruye una empresa.

## Consecuencias

- `docker compose up` levanta ahora un cuarto servicio que escribe archivos. Si `BACKUP_DIR`
  no se puede escribir o el disco está lleno, el intento falla con su código
  (`dir_not_writable` o `disk_full`), el panel lo muestra, la copia anterior no se toca y
  el servicio reintenta en cada chequeo; hacer espacio o mover copias viejas es trabajo
  del propietario, porque un intento fallido no borra nada.
- **Variables nuevas para `.env.example`**, reportadas y no escritas por quien implementó la
  documentación: `BACKUP_DIR=./backups`, `BACKUP_CHECK_SECONDS=900`,
  `BACKUP_INTERVAL_HOURS=24`, `BACKUP_KEEP=14`.
- La carpeta de respaldos crece según `BACKUP_KEEP` más las copias previas a una
  restauración, que no se borran solas. Las dos contienen los mismos datos sensibles.
- Restaurar revive las sesiones que existían en la copia, con sus marcas de vencimiento; los
  usuarios vuelven con sus hashes, así que el ingreso funciona sin tocar nada más.
- El estado del respaldo es un archivo pequeño, no una tabla: se puede escribir aunque la
  base sea el problema, y el panel lo lee sin que la API vea una copia.
- **Revisión:** si el negocio necesita copias fuera del equipo, cifrado por la aplicación,
  un rol de respaldo de solo lectura, copias incrementales o restaurar desde el panel, esta
  decisión se amplía primero —cada una cambia el riesgo de la carpeta, no solo el comando—.
