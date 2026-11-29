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

## Consecuencias

- Agregar una capacidad es editar `RolePermissions` y su tabla; agregar un endpoint es
  declararlo o la suite falla. Ninguna de las dos cosas pide tocar la guarda.
- `IDENTITY_ASSIGNABLE_ROLES` excluye `owner` a propósito: el tipo del contrato impide
  que un cuerpo de petición nombre ese rol.
- Los eventos de auditoría nuevos (usuario creado, nombre o rol cambiado, desactivado,
  reactivado, contraseña restablecida por un gestor, contraseña propia cambiada y cambio
  de contraseña fallido) llevan usuario objetivo y, en un cambio de rol, el rol anterior
  y el nuevo; la migración `0003_identity_users_and_permissions.sql` los agrega con sus
  `check` (S16).
- **Revisión:** si aparece un rol nuevo, o una capacidad que dependa del objetivo y no del
  actor (por ejemplo «editar el nombre de un `admin`»), esta tabla y `domain/permissions.ts`
  se amplían juntos y con sus pruebas.
