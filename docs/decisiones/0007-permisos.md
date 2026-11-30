# 0007 — Permisos: matriz por rol, un solo propietario y endpoints cerrados por defecto

- **Estado:** aceptada
- **Fecha:** 2026-11-29
- **Contexto de la tarea:** fase 1, bloque 2 (`odd/tasks/identity.md`, S10-S22)

## Decisión

Los permisos de la instalación son una **tabla de capacidades por rol**, no una lista de
rutas permitidas por rol. La tabla vive en `packages/contracts/src/identity.ts`
(`IDENTITY_ROLE_PERMISSIONS`) y la leen la API, las pruebas y el panel; así la guarda, el
caso de uso y las acciones que el panel muestra no pueden discrepar. Cada endpoint privado
**declara** la capacidad que necesita o «cualquier usuario con sesión» (S12), y una ruta
que no declara nada se rechaza.

Se descartó escribir los permisos como condiciones sueltas dentro de cada controlador:
cada endpoint nuevo repetiría la decisión y, con dos superficies (API y panel), dos
copias acaban separándose. Se descartó también una tabla de roles en la base: los cuatro
roles son parte del producto y su matriz se revisa como código, no como dato editable por
un administrador.

## D1: la matriz de S11

| Capacidad | owner | admin | cashier | warehouse |
|---|---|---|---|---|
| Ver la lista de usuarios | sí | sí | no | no |
| Crear, editar, desactivar, reactivar y cambiar la contraseña de `cashier` y `warehouse` | sí | sí | no | no |
| Crear un `admin`, cambiar un rol hacia o desde `admin`, o gestionar un `admin` | sí | no | no | no |
| Cambiar el propio nombre completo | sí | no | no | no |
| Cambiar la propia contraseña | sí | sí | sí | sí |

Las capacidades son `viewUserList`, `manageBasicUsers`, `manageAdmins`,
`changeOwnFullName` y `changeOwnPassword`; `manageBasicUsers` cubre todas las acciones de
gestión sobre `cashier` y `warehouse` (S10). Dos reglas no se expresan en la tabla y por
eso están aparte en `domain/permissions.ts`: **nadie cambia su propio rol ni se
desactiva**, y a nadie se le da ni se le quita el rol `owner`. A quien puede gestionar
`cashier` y `warehouse` le corresponde cambiarles el nombre completo; el nombre propio de
un `admin`, `cashier` o `warehouse` no lo cambia nadie, solo el del propietario por sí
mismo.

## D2: solo el propietario crea y gestiona administradores

Un `admin` administra las cuentas operativas (`cashier`, `warehouse`) y no toca a otro
`admin`, al `owner` ni a sí mismo —salvo su propia contraseña—. La razón es de
responsabilidad: si un `admin` pudiera nombrar a otro, el conjunto de administradores
crecería sin que el propietario lo sepa y ninguna cuenta quedaría por encima de ese
conjunto. Descartado: dejar que cualquier `admin` gestione administradores y confiar en
la auditoría para reconstruir quién hizo qué —la auditoría explica lo ocurrido, no
reemplaza el límite.

El servidor decide con la misma tabla que el panel. Las acciones que el rol no permite no
se muestran, y abrir la URL a mano da la pantalla de «sin permiso»; pero el panel es
conveniencia: la comprobación que vale es la del servidor, que además **vuelve a leer de
la base** el rol y el estado activo en cada petición.

## D3: sin cambio de contraseña forzado en el primer ingreso

Quien crea una cuenta escribe la contraseña inicial y la persona entra directo con ella;
no hay pantalla obligatoria de cambio ni marca de «contraseña provisional» en la base
(S15). Se descartó el cambio forzado: la cuenta la crea alguien de la misma instalación
que ya conoce a la persona, y una pantalla obligatoria se convierte en un trámite que se
salta con una contraseña igual de elegida por el mismo tercero. La contraseña propia se
cambia cuando la persona quiera, pidiendo la actual (S14), y cada cambio queda auditado.

## Un solo propietario, decidido por la base (S11)

`setup` es el único camino que crea el rol `owner`. La regla no se deja solo al código:
la migración `0003_identity_users_and_permissions.sql` agrega un **índice único parcial**
`identity_user_single_owner_unique on identity_user (business_id) where role = 'owner'` y el
`check identity_user_owner_active_check` exige que el propietario esté activo. La base
rechaza la segunda fila de propietario aunque dos peticiones simultáneas pasen las dos
por la lectura previa; la que pierde recibe el conflicto y su unidad se deshace. Un
`check` no puede contar filas y por eso la regla es un índice único parcial, no una
restricción de tabla.

## Cerrado por defecto (S12)

- Una ruta solo se abre con `@Public()` (salud, estado del arranque, arranque e ingreso).
  Toda ruta privada declara `@RequirePermission(...)` con una capacidad de la
  matriz o `@AnySignedIn()`; **una ruta que no declara nada responde 403**, y una prueba
  recorre todas las rutas registradas para que una nueva sin declaración falle la suite.
  Descartado lo contrario (marcar lo privado): un endpoint nuevo nacería público por
  olvido.
- **Sin sesión: `401`.** Con sesión y sin la capacidad: `403` con el mensaje en español
  del contrato, y **nada cambia** —ni la fila del usuario ni la auditoría.
- **Rol y estado activo se leen de la base en cada petición**, nunca del cliente ni de una
  copia en la sesión. Una cuenta desactivada pierde el acceso de inmediato, y desactivar,
  cambiar el rol o restablecer una contraseña revoca todas las sesiones de esa persona en
  la misma transacción (S13).
- **El usuario objetivo se busca dentro del `business_id` de la sesión**; un identificador
  de otro negocio responde `404`, no `403`, para no confirmar que existe.
- La comprobación del permiso y el cambio que autoriza corren en la **misma
  transacción**: un gestor degradado o desactivado en paralelo no alcanza a completar la
  acción que ya no le corresponde (S19).

## Un orden de bloqueo para el ingreso y la revocación (S13, S14, S19)

El ingreso y el cambio de contraseña propia tocan los mismos dos recursos: los
**candados de admisión** (los candados por usuario y por dirección que serializan el
conteo de S3/S22) y las **filas de `identity_user`**. Desde S23 esos candados son
`tryLock` (`pg_try_advisory_xact_lock`): no esperan y un candado ocupado es un rechazo,
no una cola; solo la unidad que escribe el **resultado** de un intento que ya verificó
usa `lock` (`pg_advisory_xact_lock`) con espera, que es lo que mantiene exacto el conteo
de S3/S22 —el caso de la sexta contraseña de `identity.security.int.spec.ts` lo fija
([0009](0009-ingreso-reserva-y-hash-acotado.md))—. Para que dos
peticiones no se esperen en ciclo, todo camino que toma los dos los toma en el mismo
orden:

1. Los candados de admisión del usuario y de la dirección, siempre en el mismo orden
   entre ellos (nombres ordenados).
2. Las filas de `identity_user` que la operación necesite, en `id` ascendente.

Ningún camino sostiene una fila y después espera un candado de admisión; el orden
inverso es el abrazo mortal entre un ingreso y un cambio de contraseña propia de la
misma persona (un `500` con «deadlock detected»). Los caminos de gestión (restablecer
contraseña, desactivar, reactivar, cambiar rol) no toman candados de admisión y solo
bloquean filas en `id` ascendente, que es lo que ya exige S19. El cierre de sesión
(S28) sigue el mismo orden: bloquea primero la fila de `identity_user` y después
revoca la fila de sesión, así que un cierre que corre contra una acción revocadora
no forma ciclo. Desde S23 la verificación de argon2 del ingreso corre **sin ninguna
unidad de trabajo abierta**, así que ni siquiera entra en este orden: no serializa dos
usuarios distintos ni retiene una conexión. Lo que serializa la ráfaga de un mismo
usuario son el candado de admisión de S3 y las plazas de admisión del proceso
([0009](0009-ingreso-reserva-y-hash-acotado.md)).

## Ninguna sesión de un estado viejo (S13)

Revocar en la misma transacción no alcanza si un ingreso leyó su estado antes y guarda
la sesión después: la revocación no ve la fila todavía no confirmada. Por eso el
ingreso **decide sobre la fila bloqueada**: verifica la contraseña con una lectura sin
bloqueo y, justo antes de guardar la sesión, bloquea su propia fila y compara lo que
verificó —hash, estado activo, rol y negocio— con lo que hay en la fila. Si algo cambió,
responde el mismo `401` y el mismo registro de auditoría que una contraseña incorrecta.
Si la fila sigue igual, la revocación concurrente espera ese bloqueo y revoca la sesión
recién guardada en su propia transacción. En los dos órdenes de llegada, una vez que la
revocación confirma no queda ninguna sesión de un estado anterior. El cambio de la
contraseña propia vuelve a leer su fila bajo bloqueo antes de verificar la contraseña
actual, para no aceptar una prueba de un hash que ya cambió.

Desde S23 ese mismo hueco existe para la **sesión** de una petición ya autenticada: crear
un usuario, restablecer una contraseña y cambiar la propia hashean con ninguna unidad
abierta, y en esa ventana un cierre de sesión, un cambio de rol, una desactivación o un
restablecimiento pueden revocar la sesión que hizo la petición. Por eso la unidad que
guarda el hash bloquea primero la fila del actor —el orden de esta decisión— y **vuelve a
leer su sesión** (`application/live-session.ts`): revocada, vencida o de otro usuario,
responde `401` y no escribe nada. La fila del usuario es el punto de serialización, y por
eso la relectura basta sin bloquear la fila de la sesión: todo camino que revoca sesiones
—cierre de sesión, restablecimiento, cambio propio, desactivación, cambio de rol— bloquea
esa fila antes de tocar las sesiones, así que la revocación o ya confirmó cuando se lee, o
espera a esta unidad y revoca la sesión que acaba de quedar.

Un identificador de usuario que no es un `uuid` responde `404` del mismo modo que uno de
otro negocio: la validación ocurre en la interfaz antes de cualquier consulta, porque la
base rechazaría la conversión con un `500`.

## Consecuencias

- Agregar una capacidad es editar `RolePermissions` y su tabla; agregar un endpoint es
  declararlo o la suite falla. Ninguna de las dos cosas pide tocar la guarda.
- `IDENTITY_ASSIGNABLE_ROLES` excluye `owner` a propósito: el tipo del contrato impide
  que un cuerpo de petición nombre ese rol.
- Los eventos de auditoría nuevos (usuario creado, nombre o rol cambiado, desactivado,
  reactivado, contraseña restablecida por un gestor, contraseña propia cambiada, cambio
  de contraseña fallido y el intento rechazado por el freno) llevan usuario objetivo y, en
  un cambio de rol, el rol anterior y el nuevo; la migración
  `0003_identity_users_and_permissions.sql` los agrega con sus `check` (S16) y
  `0004_identity_attempt_throttled_event.sql` suma `attempt_throttled` (S24).
- **Revisión:** si aparece un rol nuevo, o una capacidad que dependa del objetivo y no del
  actor (por ejemplo «editar el nombre de un `admin`»), esta tabla y `domain/permissions.ts`
  se amplían juntos y con sus pruebas.
