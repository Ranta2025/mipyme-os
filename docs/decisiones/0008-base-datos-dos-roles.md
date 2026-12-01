# 0008 — Base de datos: el propietario migra y la API entra con un rol limitado

- **Estado:** aceptada
- **Fecha:** 2026-11-30
- **Contexto de la tarea:** fase 1, ronda H2 (`odd/tasks/identity.md`, S24)

## Decisión

La instalación usa **dos roles de PostgreSQL**, no uno:

- el **propietario** (`POSTGRES_USER`, por defecto `mipyme`) es el rol del servicio
  `migrate`: es dueño del esquema, aplica el SQL versionado y, después, crea o
  actualiza el rol de la aplicación;
- la **aplicación** (`POSTGRES_APP_USER`, por defecto `mipyme_app`) es un rol de
  ingreso que no es superusuario, no es dueño de ninguna tabla, no puede crear
  objetos —tampoco temporales ni grandes objetos, ver *Base de datos*— y solo tiene
  los privilegios que la API usa. Es el único rol con el que se conecta `apps/api`
  en la entrega.

El mapa de privilegios vive en `apps/api/src/platform/database/application-role.ts`
(`APPLICATION_ROLE_PRIVILEGES`) porque es una decisión revisable, no una lista de
`GRANT` dispersa:

| Tabla | Privilegios de la aplicación | Por qué |
|---|---|---|
| `business` | `SELECT`, `INSERT` | la crea el arranque y después solo se lee; nunca se actualiza ni se borra |
| `identity_user` | `SELECT`, `INSERT`, `UPDATE` | listar, buscar, crear y actualizar nombre, rol, estado activo y hash; `SELECT ... FOR UPDATE` exige `UPDATE`, y es el bloqueo que toman los casos de uso |
| `identity_session` | `SELECT`, `INSERT`, `UPDATE` | se crea al ingresar, se lee en cada petición y se actualiza (último uso, revocación); la salida revoca, no borra |
| `identity_audit_log` | `SELECT`, `INSERT` | append-only en las dos direcciones; sin `UPDATE` ni `DELETE` |

**Ningún `DELETE` en ninguna tabla:** nada de lo que hace la aplicación borra filas.
Las tablas que no están en el mapa (el diario de drizzle-kit, una tabla de una prueba)
quedan fuera de su alcance: primero se revoca todo y solo después se concede lo que el
mapa declara.

## El porqué: lo que el rol único permitía

Hasta esta ronda, `migrate` y la API se conectaban con `POSTGRES_USER`: un superusuario
y el dueño de todas las tablas. Ese rol podía desactivar los triggers de la auditoría,
borrar el rastro, crear objetos y leer todo, así que una inyección de SQL o un proceso
comprometido tenían la base entera. La auditoría append-only ya tenía dos defensas en la
base (`0001_identity_audit_append_only.sql` rechaza `UPDATE` y `DELETE`,
`0002_identity_no_truncate.sql` rechaza `TRUNCATE`), pero las dos se apoyan en triggers
que el dueño de la tabla puede desactivar con un `ALTER TABLE ... DISABLE TRIGGER`. Un
privilegio que falta es una defensa que no se puede desactivar desde la sesión.

Se descartó **un solo rol con RLS**: las políticas por fila protegen el aislamiento
entre negocios, no impiden crear objetos ni cambiar el historial, y la separación por
negocio ya está en el código (el `business_id` sale de la sesión, decisión 0006). Se
descartó también
`SET ROLE` por petición desde el pool: multiplica el estado por conexión, deja el rol
poderoso abierto en la misma sesión y no aporta nada frente a conectar ya con el rol
limitado. Y una base de datos aparte para la aplicación obligaría a un `dblink` o a dos
volúmenes, sin mejorar ningún límite.

## Atributos, esquema y base

El rol se reconcilia con una sola sentencia de atributos, todos fijos y explícitos
(`LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS`). `NOBYPASSRLS`
importa para el día en que una tabla tenga políticas por fila: una política no debe
poder saltarse por el rol de la aplicación.

- **Esquema:** `USAGE` sí, `CREATE` no. Sin `USAGE` las sentencias sin calificar de los
  repositorios no resuelven; sin `CREATE` la aplicación no puede añadir una tabla, una
  función o un trigger. Se revoca también `CREATE` de `PUBLIC` (un no-op en un
  PostgreSQL 15+ nuevo, y el cierre de un volumen viejo donde `PUBLIC` todavía podía
  crear).
- **Base de datos:** `CONNECT` en la de la aplicación y en ninguna otra. Los
  privilegios son **por base**, no por rol: `CONNECT`, `TEMPORARY` y el `EXECUTE`
  de `lo_*` viven en cada base, así que cerrar los de la base de la aplicación
  dejaba al mismo rol pudiendo conectarse con las mismas credenciales a `postgres`
  o a `template1` y crear allí una tabla temporal, una función temporal o un
  grande objeto (corrección del 2026-11-30, segunda vuelta). Un grande objeto se
  guarda en la base que lo creó, así que tampoco se limpia desde la de la
  aplicación. Por eso `migrate` revoca `CONNECT` —del rol y de `PUBLIC`— en toda
  base del clúster que acepte conexiones salvo la de la aplicación, en cada
  corrida, y después **verifica por rol** con `has_database_privilege`: el rol
  tiene que alcanzar la base de la aplicación y ninguna otra; un `CONNECT` que
  sobreviva (una pertenencia a otro rol, un `GRANT` a mano) hace fallar `migrate`
  en vez de informar un despliegue limitado. El nombre de cada base se cita con
  `format(%I)`, nunca se concatena. Lo prueba
  `application-role-other-databases.int.spec.ts` contra PostgreSQL, incluso con
  una base cuyo nombre necesita comillas. Esto **asume un clúster de PostgreSQL
  dedicado a esta aplicación**: `PUBLIC` pierde `CONNECT` en las demás bases y
  cualquier otro sistema del clúster tendría que declarar sus propias
  concesiones.
- **Crear objetos: nada, ni temporales ni grandes objetos** (corrección del
  2026-11-30). `REVOKE ALL … ON DATABASE … FROM <rol>` **no alcanza**: el `TEMPORARY`
  que tiene el rol viene de `PUBLIC`, que lo recibe por defecto en toda base, así que
  el rol seguía creando tablas temporales, funciones en `pg_temp` y esquemas
  temporales. Por la misma razón `select lo_create(0)` creaba un **grande objeto
  persistente** sin ningún `CREATE`: las funciones se crean con `EXECUTE` para
  `PUBLIC` por defecto, y `lo_create`, `lo_creat` y `lo_from_bytea` conservan ese
  valor por defecto (`lo_import` lo perdió en PostgreSQL 17; queda en la lista para
  que un clúster viejo, un valor restaurado o un `GRANT` a mano terminen igual que
  una instalación nueva). Se revoca `TEMPORARY` de la base y `EXECUTE` sobre esas
  cinco firmas (`LARGE_OBJECT_CREATION_FUNCTIONS`) —de `PUBLIC` y del rol— en cada
  corrida, y después se **verifica por rol** con `has_database_privilege` y
  `has_function_privilege`: si algo sobrevive (una pertenencia a otro rol, un
  superusuario, un `GRANT` a mano, un valor por defecto futuro), `migrate` falla con
  código distinto de cero en vez de informar un despliegue limitado. Lo prueba
  `application-role-temporary.int.spec.ts` contra PostgreSQL.
- **Contraseña:** se reescribe en **cada** corrida, no solo al crear el rol. Un volumen
  existente conserva los atributos y la contraseña del rol viejo, y la contraseña es
  justamente lo que la API va a presentar; dejarla como estaba produciría un despliegue
  que informa éxito y deja la API sin poder conectar.

## Qué necesita el usuario de `migrate` para revocar

Tiene que ser **superusuario del clúster**, que es lo que `initdb` crea en Compose
(`POSTGRES_USER`). Cada paso de la reconciliación pide más que ser dueño de una
base, y el primero que lo pide ya es la sentencia de atributos del rol
(`ALTER ROLE … NOSUPERUSER`, solo para superusuarios):

- crear el rol y reescribir sus atributos y su contraseña: `CREATEROLE` no alcanza
  para `NOSUPERUSER`/`NOBYPASSRLS`, así que un rol que solo es dueño de la base
  recibe `42501` acá;
- `REVOKE … ON FUNCTION` sobre `pg_catalog`, que exige ser **dueño de la función o
  superusuario**;
- `REVOKE CONNECT ON DATABASE` sobre **cada otra base del clúster**, que exige ser
  dueño de esa base o superusuario; un rol que solo fuera dueño de la base de la
  aplicación recibe `42501` también acá.

La reconciliación no ignora ninguno de esos errores: `migrate` sale con código
distinto de cero y la API no arranca (`service_completed_successfully`). Eso es
deliberado — un límite a medias es peor que ninguno, y lo primero que se pierde es
justo el privilegio que crea el objeto. La suite de integración necesita lo mismo
de su usuario (crea bases descartables para probar el cierre del clúster); los
contenedores desechables del README arrancan con el superusuario de `initdb`.

## Se reconcilia en cada corrida, no una sola vez

`migrate` aplica el SQL pendiente y **después** llama a `applyApplicationRole`, en cada
`docker compose up`. El SQL se aplica una vez (el diario de drizzle-kit lo recuerda); el
rol se reconcilia siempre:

- el rol se crea si falta y sus atributos y contraseña se reescriben igual;
- **primero se revoca y después se concede** en cada tabla, así que un `GRANT` que dejó
  un mapa anterior, o que puso una persona a mano, desaparece: el estado final es
  exactamente el mapa;
- el `CONNECT` de las demás bases del clúster se vuelve a revocar en cada corrida, así
  que una base agregada al clúster después (con la concesión por defecto de `PUBLIC`)
  también queda cerrada sin editar nada. El cierre vale **después de cada `migrate`**,
  no de forma continua: una base creada a mano entre dos corridas queda abierta a este
  rol hasta la siguiente, y las que ya tengan objetos grandes creados por una versión
  anterior los conservan (el rol deja de alcanzarlos, pero `migrate` no los borra). Un
  control permanente sería restringir el rol a la base de la aplicación en `pg_hba.conf`;
  queda fuera de esta ronda;
- una tabla nueva aparece en el esquema y recibe los privilegios que el mapa declara para
  ella, sin editar la migración.

Eso es lo que deja un volumen con datos en el mismo estado que una instalación nueva, y
lo que prueba `application-role.int.spec.ts` (correr dos veces sobre datos existentes
deja rol y concesiones iguales, y la API sigue sirviendo con ese rol).

Para que el mapa no se quede corto sin que nadie lo note, `application-role.spec.ts` lee
las migraciones que viajan en la imagen y **falla si una migración crea una tabla que
nadie clasificó**. Una tabla nueva sin privilegios declarados no llega a producción.

## Nombres y contraseñas nunca se arman con texto

PostgreSQL no acepta un identificador como parámetro de consulta, así que el nombre del
rol y el de cada tabla terminan dentro de una sentencia. No se concatenan:

1. `assertSqlIdentifier` (`sql-identifier.ts`) rechaza antes de conectar cualquier nombre
   que no sea un identificador simple (`[A-Za-z_][A-Za-z0-9_]{0,62}`), con un mensaje en
   español que **no** repite el valor;
2. cada sentencia se construye con `format(%I)` / `format(%L)` del servidor, así que los
   nombres y la contraseña los cita PostgreSQL mismo.

Una contraseña vacía se rechaza: el rol quedaría con la anterior y la API no podría
entrar. Nada de esto se registra: el módulo no escribe una sola línea de log, y la salida
del `migrate` trae el nombre del rol, si hubo que crearlo y cuántas tablas recibieron
concesiones —nunca la contraseña ni `DATABASE_URL`.

El `migrate` falla con código distinto de cero si no hay `DATABASE_APP_PASSWORD`, si el
nombre del rol no es un identificador, si el rol conserva el privilegio de crear
objetos o si la reconciliación falla: la API espera
`service_completed_successfully`, así que un despliegue a medias no arranca en vez de
arrancar sin conectar.

## Consecuencias

- Variables nuevas (ver el README y `compose.yaml`): `POSTGRES_APP_USER` y
  `POSTGRES_APP_PASSWORD`, con valores por defecto de desarrollo local (`mipyme_app` y
  `mipyme_app`). El servicio `migrate` las recibe como `DATABASE_APP_USER` y
  `DATABASE_APP_PASSWORD`, que es lo que lee `migrate.ts`. Una demo en línea tiene que
  cambiar la contraseña.
- La contraseña del rol de la aplicación entra en el `DATABASE_URL` del servicio `api`:
  si lleva caracteres especiales, hay que codificarlos (`@` como `%40`) o usar una
  alfanumérica, igual que la del propietario.
- El `REVOKE … FROM PUBLIC` de `TEMPORARY`, de `lo_*` y del `CONNECT` de las demás
  bases vale para **todo el clúster**: cualquier otro rol pierde también esas
  capacidades. Es un clúster de un solo sistema; una segunda aplicación en el mismo
  clúster (o en la misma base) tendría que declarar sus propias concesiones. Es una
  asunción explícita de esta decisión, no un efecto que se pueda evitar manteniendo
  el límite: con las mismas credenciales, una base abierta del clúster es una puerta
  para crear objetos persistentes fuera del alcance de la aplicación.
- La suite de integración crea su propio rol limitado por corrida (`it_app_<aleatorio>`) y
  arranca la aplicación con él, así que cada prueba e2e ejerce la superficie de
  privilegios real del despliegue; las migraciones y el SQL del arnés siguen usando la
  conexión del propietario, igual que el servicio `migrate`.
- **Revisión:** una tabla nueva exige una entrada en `APPLICATION_ROLE_PRIVILEGES`, y una
  operación nueva sobre una tabla existente (por ejemplo borrar usuarios) exige revisar
  su lista. Sin eso, la prueba estática o el servidor real rechazan la corrida.
