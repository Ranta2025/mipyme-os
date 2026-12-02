# 0011 — Sucursales y auditoría en pantalla: dos capacidades nuevas y reglas que decide la base

- **Estado:** aceptada
- **Fecha:** 2026-12-02
- **Contexto de la tarea:** fase 1, bloque 3 (`odd/tasks/identity.md`, S35-S43)

## Decisión

Se suman **tres capacidades a la tabla única de permisos** de
[0007](0007-permisos.md) —`viewBranchList`, `manageBranches` y `viewAudit`—, las
sucursales pasan a ser una tabla de la empresa con sus reglas en la base y la
auditoría deja de ser solo un registro para volverse una lectura para el
propietario. No hay una segunda tabla de permisos ni una lista de rutas por rol:
la matriz de `packages/contracts/src/identity.ts` sigue siendo la única fuente, y
la API y el panel la leen del mismo lugar.

Se descartó escribir los permisos de sucursales como condiciones dentro de los
controladores y los de auditoría como un caso aparte «solo el propietario»: son
reglas de la misma tabla y, separadas, la guarda y las acciones que el panel
muestra podrían discrepar sin que ninguna prueba lo note. Se descartó también un
permiso por sucursal: todavía no hay usuarios asignados a sucursales (ver
*Asunciones*), así que un permiso por fila protegería algo que nadie usa.

## D4: la tabla de permisos con las tres capacidades nuevas

| Capacidad | owner | admin | cashier | warehouse |
|---|---|---|---|---|
| Ver la lista de sucursales (`viewBranchList`) | sí | sí | no | no |
| Crear, editar, desactivar y reactivar sucursales (`manageBranches`) | sí | sí | no | no |
| Ver la auditoría (`viewAudit`) | sí | no | no | no |

`viewBranchList` abre la lista y `manageBranches` las cuatro acciones que cambian
una sucursal, igual que `manageBasicUsers` cubre todas las acciones de gestión de
un usuario. Las sucursales las gestionan el propietario y el administrador porque
son la estructura operativa de la empresa, la misma que el administrador ya usa
para las cuentas del local.

La auditoría la lee **solo el propietario** (S41). La razón es el contenido, no la
jerarquía: cada fila nombra la dirección IP desde la que se intentó un ingreso, y
esa lista incluye las direcciones del propio propietario y de todas las personas
de la empresa. Un administrador que pudiera leerla vería los intentos de todos los
demás, incluidos los del propietario. Descartado: dejar que el administrador lea
la auditoría y confiar en que no abuse —el dato ya está entregado cuando se
muestra— y filtrar las direcciones para el administrador, que daría dos vistas
distintas del mismo rastro y una regla más que mantener sin que nadie la haya
pedido.

El evento `attempt_throttled` queda fuera de la lista por defecto (S41). Una
ráfaga de intentos rechazados escribe miles de filas y la auditoría se lee del más
reciente al más antiguo, así que esas filas taparían todo lo demás; pedir ese tipo
de evento es lo que lo muestra.

## Las reglas de la sucursal (S35)

Una sucursal tiene nombre, dirección opcional, teléfono opcional y estado activo.
La empresa **nunca** la borra: se desactiva y se puede reactivar, y una sucursal
desactivada sigue en la lista.

- **Nombre:** de 1 a 80 caracteres después de recortar espacios, único por empresa
  **ignorando mayúsculas**. La migración lo garantiza con el índice único
  `branch_business_name_lower_unique on branch (business_id, lower(name))`, así que
  dos creaciones simultáneas con el mismo nombre tienen exactamente una ganadora y
  la otra recibe `409` con «Ya existe una sucursal con ese nombre.». El nombre se
  compara y se guarda recortado: « Centro» y «Centro» son el mismo nombre.
- **Dirección:** hasta 200 caracteres, opcional. **Teléfono:** hasta 30
  caracteres, opcional, solo dígitos, espacios y los signos `+ - ( )`, que es como
  se escribe un número en Cuba. Un valor vacío o solo con espacios se guarda como
  `null`, no como texto vacío.
- **Una principal por empresa:** el índice único parcial
  `branch_single_main_unique on branch (business_id) where is_main` lo impide
  aunque dos peticiones pasen a la vez por la lectura previa. Un `check` no puede
  contar filas y por eso la regla es un índice parcial, no una restricción de
  tabla, igual que el propietario único de 0007.
- **La principal no se desactiva:** el `check branch_main_active_check` exige que
  `is_main` implique `is_active`, así que la empresa siempre tiene al menos una
  sucursal activa. El caso de uso lo rechaza antes con el mismo `409` y su mensaje
  («La sucursal principal no se puede desactivar.») para que la respuesta sea la
  del contrato y no un error de la base. La principal sí se puede renombrar y
  editar.
- **Nunca `DELETE`:** el rol de la aplicación no tiene ese privilegio sobre la
  tabla y el mapa de privilegios lo deja escrito (ver *El rol de la aplicación*).

Los límites y las normalizaciones viven en `domain/branch.ts` una sola vez: la API
rechaza con un mensaje en español y su campo (`400 VALIDATION_ERROR`) lo que la
base rechazaría con un `500`, incluidos los caracteres de control que PostgreSQL
no puede guardar.

Se descartó **borrar** sucursales: una venta o un movimiento futuro referenciará
una sucursal, y borrarla dejaría el rastro sin dueño; además el catálogo de la
auditoría ya nombra la sucursal de cada evento. Se descartó **elegir otra
principal automáticamente** al desactivar la actual: la empresa pasaría por un
momento sin sucursal activa y el sistema tendría que inventar cuál es la principal.

## El arranque crea la principal y la migración la repone (S36)

`setup` crea la empresa, la sucursal «Principal» y el propietario **en la misma
transacción**: una empresa no existe sin una sucursal activa. El registro de
auditoría `setup` cubre ese alta, así que no se escribe un segundo evento de
sucursal (S38).

Una instalación que ya tiene empresa recibe su «Principal» de la migración
`0005_identity_branches.sql`, una sola vez y sin tocar ningún otro dato:

```sql
INSERT INTO "branch" ("business_id", "name", "is_main", "is_active")
SELECT "business"."id", 'Principal', true, true
  FROM "business"
 WHERE NOT EXISTS (
   SELECT 1 FROM "branch"
    WHERE "branch"."business_id" = "business"."id" AND "branch"."is_main"
 );
```

Es una migración de datos a propósito: `drizzle-kit generate` solo escribe el
esquema, y un arranque que solo cubriera instalaciones nuevas dejaría todo volumen
existente sin sucursal principal. El `where not exists` es lo que la hace
idempotente: aplica sobre datos, un segundo `migrate` sobre el mismo volumen deja
exactamente una «Principal» y correr la sentencia a mano otra vez tampoco duplica
nada. El índice único parcial es la segunda defensa: una segunda principal no se
podría insertar ni con una sentencia equivocada.

## La API de sucursales (S37)

Cinco endpoints, todos bajo la empresa de la sesión:

| Método y ruta | Capacidad | Qué hace |
|---|---|---|
| `GET /api/v1/branches` | `viewBranchList` | La lista de sucursales: nombre, dirección, teléfono, estado y marca de principal. La principal primero y después por nombre |
| `POST /api/v1/branches` | `manageBranches` | Crea una sucursal (nunca principal) y su evento de auditoría en la misma transacción |
| `PATCH /api/v1/branches/:id` | `manageBranches` | Nombre, dirección y teléfono, enviados enteros; audita solo si algo cambió |
| `POST /api/v1/branches/:id/deactivate` | `manageBranches` | Desactiva; la principal responde `409` |
| `POST /api/v1/branches/:id/reactivate` | `manageBranches` | Reactiva; repetirlo no escribe un segundo evento |

- El **negocio sale de la sesión**, nunca del cuerpo ni de la URL (S5), así que
  una sucursal de otra empresa responde `404` y no se puede ni nombrar. El
  identificador se valida y se normaliza antes de cualquier consulta —también en
  mayúsculas— porque la base rechazaría la conversión con un `500`.
- Los endpoints están **cerrados por defecto** (S12): cada uno declara su
  capacidad y una prueba recorre todas las rutas registradas. Sin sesión, `401`;
  con sesión y sin la capacidad, `403` con el mensaje en español y **nada cambia**,
  ni la sucursal ni la auditoría.
- El actor se vuelve a leer de la base dentro de la unidad, así que un
  administrador degradado o desactivado en paralelo no completa la acción (S19).

## Un orden de bloqueo que no se cruza con el de 0007 (S37, S19)

Editar, desactivar y reactivar toman **primero la fila de la sucursal y después la
del actor**; crear toma solo la del actor, porque la fila todavía no existe. La
fila de la sucursal es lo que serializa a dos gestores sobre la misma sucursal, y
la del actor es lo que hace que la comprobación del permiso y su cambio sean un
solo paso. Ningún camino de esta funcionalidad toma candados de admisión (esos son
del ingreso y de la contraseña propia) ni bloquea otra fila de `identity_user` que
la del actor, así que el orden de [0007](0007-permisos.md) —filas de usuario en
`id` ascendente— sigue valiendo y no hay camino que tome una fila de usuario y
después una de sucursal: el ciclo no existe.

Lo prueban `branches-lock-order.e2e.int.spec.ts` con intercalados fijos en los dos
sentidos (una desactivación espera a una edición que ya tiene la fila, y al revés)
y con carreras en orden aleatorio, incluido el propietario desactivando al gestor
mientras este edita una sucursal: sin `500` por «deadlock detected» y sin un cambio
de sucursal sin su fila de auditoría.

## La auditoría: una columna, cuatro eventos y una lectura (S38, S40, S41)

La tabla `identity_audit_log` gana una columna `target_branch_id uuid` nullable,
con su clave foránea a `branch` (`on delete restrict`) y el `check
identity_audit_log_target_branch_check`: la columna está presente **si y solo si**
el evento es uno de los cuatro de sucursal. Es el mismo patrón que ya usa
`target_user_id` para los eventos de usuario: la base no acepta un evento de
sucursal sin sucursal ni una sucursal colgada de un evento que no la nombra.

Cuatro eventos nuevos se suman al conjunto cerrado y al `check` del evento, que la
migración rehace: `branch_created`, `branch_updated`, `branch_deactivated` y
`branch_reactivated`. Se escriben en la misma unidad que el cambio y con el actor;
un `PATCH` que no cambia nada y una reactivación repetida no escriben una segunda
fila. La tabla sigue siendo **append-only**: el trigger que rechaza `UPDATE` y
`DELETE` y el que rechaza `TRUNCATE` no se tocan, y el rol de la aplicación no
tiene esos privilegios.

`GET /api/v1/audit` es una lectura y nada más: no hay endpoint que cambie o borre
un registro y leer la auditoría no se registra (S40), así que una empresa no puede
hacer crecer su propio rastro mirándolo.

- **Alcance:** la auditoría de la empresa de la sesión. Una fila sin negocio —un
  ingreso fallido con un usuario que no existe— no pertenece a ninguna y no se
  lista (asunción de S40).
- **Orden y paginación:** del más reciente al más antiguo con **keyset** sobre
  `(occurred_at, id)`, que es exactamente el índice
  `identity_audit_log_business_occurred_idx`. La página trae **50 filas** por
  defecto y **nunca más de 200**: un `limit` mayor se recorta y uno inválido vuelve
  al valor por defecto, así que el pedido no puede convertirse en una lectura sin
  tope. Se piden `limit + 1` filas para saber si hay página siguiente sin una
  segunda consulta.
- **Cursor opaco:** `nextCursor` lleva el par `(occurred_at, id)` de la última fila
  en base64url y el panel lo devuelve sin tocarlo. Un cursor que no se puede leer
  responde `400` y no una página vacía: vacío se confundiría con el final del
  rastro. El par no es un secreto: nombra una fila que quien consulta ya leyó.
- **Filtros opcionales:** rango de fechas (`from`, `to`, instantes ISO, ambos
  inclusive), uno o más tipos de evento del conjunto cerrado, y una persona como
  actor **o** como objetivo. Un valor que no se entiende —una fecha, un tipo de
  evento o un identificador de usuario— responde `400` con su mensaje y su campo,
  nunca una lista equivocada.
- **Cada fila** trae el evento, el instante en ISO 8601 (la pantalla lo muestra en
  la zona del navegador), el actor y el usuario objetivo con nombre y nombre de
  usuario, el rol anterior y el nuevo de un cambio de rol, la sucursal de un evento
  de sucursal, y el nombre de usuario y la dirección de un intento. **Ninguna fila
  puede llevar una contraseña, un hash ni un token:** el contrato de `audit.ts` no
  tiene un campo capaz de llevarlos y la API arma cada fila solo con las columnas
  que existen (S6).

Se descartó **paginar por `offset`**: el rastro crece por delante, así que cada
página nueva leería filas corridas y repetiría o perdería registros mientras
alguien mira. Se descartó también **una tabla de auditoría por empresa** (el
`business_id` ya está en cada fila y el aislamiento sale de la sesión) y una
**exportación** de la auditoría, que nadie pidió y agrega un archivo con las
direcciones de todo el equipo fuera de la base.

## El rol de la aplicación (S43)

`APPLICATION_ROLE_PRIVILEGES` suma una entrada, y solo una:

| Tabla | Privilegios de la aplicación | Por qué |
|---|---|---|
| `branch` | `SELECT`, `INSERT`, `UPDATE` | listar, buscar, crear y actualizar nombre, dirección, teléfono y estado; `SELECT ... FOR UPDATE` exige `UPDATE`, y es el bloqueo que toman la edición y las dos acciones de estado |

**Ningún `DELETE`**, como en el resto del mapa: nada de lo que hace la aplicación
borra filas y una sucursal desactivada sigue en la lista. `identity_audit_log`
conserva `SELECT` e `INSERT` y la columna nueva no pide un privilegio nuevo. La
migración crea la tabla y `application-role.spec.ts` falla si una migración crea
una tabla que nadie clasificó, así que la entrada del mapa y la tabla viajan
juntas.

## Asunciones (no pedidas por el usuario, cambiables)

- **No hay usuarios asignados a sucursales** y la sesión no lleva una sucursal
  actual: ningún módulo las usa todavía. Llegan con inventario y ventas, y entonces
  sí hará falta decidir qué sucursal opera cada persona.
- **La principal no se cambia** de una sucursal a otra: no hay acción para eso en
  este bloque.
- **No hay exportación de la auditoría.**
- El propietario y el administrador gestionan sucursales; solo el propietario lee
  la auditoría.

Quedan fuera de este bloque los respaldos (B4), asignar usuarios a sucursales y
cualquier permiso por sucursal.

## Consecuencias

- Agregar una capacidad es editar `RolePermissions` y su tabla; agregar un endpoint
  es declararlo o la suite falla. El panel no copia la tabla: muestra el acceso a
  «Sucursales» y «Auditoría» según la capacidad del rol y abrir la URL a mano da la
  pantalla de «sin permiso», pero la comprobación que vale sigue siendo la del
  servidor.
- Mensajes nuevos en el contrato, con su código y su campo: `branchNameTaken`
  (`409`), `branchNotFound` (`404`), `mainBranchCannotBeDeactivated` (`409`) y los
  de validación del nombre, la dirección y el teléfono (`400`, junto al campo).
- La migración `0005_identity_branches.sql` llega con `migrate`: crea la tabla, la
  columna y los índices, repone la «Principal» de las instalaciones con datos y
  rehace el `check` de eventos. Un volumen existente queda igual que una
  instalación nueva.
- **Sin variables de entorno nuevas y sin dependencias nuevas**: no hay tamaño de
  página ni límite configurable, los del contrato (50 y 200) son parte de la API y
  de la pantalla a la vez.
- La pantalla «Auditoría» de S42 no muestra `attempt_throttled` por defecto, así
  que una ráfaga de intentos rechazados no esconde el resto del rastro; la nota de
  la lista explica cómo verlos.
- **Revisión:** cuando inventario o ventas necesiten que una persona opere en una
  sucursal, esta decisión se amplía con la asignación y la sucursal de la sesión, y
  el aislamiento por sucursal tendrá que decidirse ahí, no acá. Si otro rol tiene
  que leer la auditoría, o si el rastro necesita exportarse, se revisa esta
  decisión antes de abrir el endpoint o de sumar la capacidad.
