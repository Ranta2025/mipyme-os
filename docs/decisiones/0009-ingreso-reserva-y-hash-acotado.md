# 0009 — Ingreso: reservar, verificar fuera de toda unidad y acotar el hash

- **Estado:** aceptada
- **Fecha:** 2026-11-30
- **Contexto de la tarea:** fase 1, ronda H2 (`odd/tasks/identity.md`, S23, S24)

## Decisión

Un intento de ingreso (y un cambio de contraseña propia) deja de ser **una** unidad de
trabajo con argon2 adentro y pasa a ser **tres pasos**, con argon2 en el medio y sin
transacción abierta:

1. **Reservar**, en una unidad corta: leer el usuario y su negocio (dos lecturas por
   índice, sin bloqueo), negar de entrada si el proceso ya tiene el presupuesto lleno,
   tomar los candados de admisión —usuario normalizado y dirección—, contar los fallos de
   la ventana y **reservar una plaza** de verificación.
2. **Verificar** (y en el cambio propio, además **hashear la contraseña nueva**) con
   **ninguna** unidad de trabajo abierta: ni transacción, ni fila bloqueada, ni conexión
   del pool retenida.
3. **Decidir**, en otra unidad corta: en un fallo se vuelve a contar bajo los candados y se
   escribe `login_failed` (o `attempt_throttled` si otro intento de la ventana gastó la
   última plaza mientras este verificaba); en un acierto se bloquea la propia fila, se
   compara con lo verificado y se guardan sesión y auditoría.

El límite sigue en la base: los fallos son filas de auditoría (`login_failed` y
`password_change_failed`), así que el freno y la pantalla de auditoría no pueden
discrepar y no hay estado extra que podar (decisión 0006). Lo que cambia es **cuándo**
se toma el candado: solo en las unidades que deciden, nunca alrededor de argon2.

## Por qué hacía falta

Con el diseño anterior el ingreso tomaba los `pg_advisory_xact_lock` y después verificaba
la contraseña **con la unidad abierta**: durante ~100 ms y 19 MiB de argon2 una conexión
del pool quedaba retenida. El pool de cada proceso tiene 10 conexiones, así que una
ráfaga de 3000 intentos en un usuario agotaba el pool esperando el candado, las lecturas
de sesión de otros usuarios se encolaban detrás y aparecían respuestas de 500. El candado
serializaba bien el límite y a la vez se llevaba por delante el resto de la instalación.

Se descartó **agrandar el pool**: cada conexión que espera también ocupa memoria, y el
problema no es cuántas esperan sino que esperen **con** una conexión. Se descartó
**encolar la petición completa** antes de tocar la base: la cola crecería sin límite y las
lecturas de sesión —que no son parte de la ráfaga— quedarían detrás. Y se descartó un
**contador en tabla propia**: duplicaría el estado del freno, habría que podarlo y podría
discrepar de la auditoría.

## Plazas de admisión, por proceso

`InMemoryLoginAdmission` (`infrastructure/in-memory-login-admission.ts`) cuenta los
intentos de este proceso que están verificando ahora mismo, con las **mismas claves** que
los candados de la base (`loginThrottleLockNames`: usuario y dirección, ordenadas), y
entrega una plaza por cubo mientras el presupuesto de la ventana lo permita: la reserva
pide `maxFailures - fallos` plazas. Por eso:

- una ráfaga que ya llenó el presupuesto se rechaza **sin tomar el candado de la base y
  sin argon2**: la respuesta es rápida y la conexión queda libre para el resto;
- quien tiene que esperar el candado de admisión lo hace solo dentro de una unidad corta
  —contar los fallos y escribir la fila—, nunca durante argon2: el trabajo caro ocurre
  entre unidades, y el hash acotado encola en memoria, sin conexión;
- las operaciones son síncronas, así que «leer el contador y escribirlo» es atómico en el
  bucle de eventos y dos peticiones simultáneas no reservan la misma plaza;
- la plaza se libera al terminar el intento, salga como salga (también si la auditoría
  falla), y liberar dos veces no hace nada.

Nada de esto es estado del negocio: si el proceso muere, el mapa muere con él y lo único
que pasa es que una ráfaga en el proceso nuevo empieza con plazas libres. El límite no se
mueve, porque se cuenta en la auditoría.

**Consecuencia asumida y deliberada:** con el presupuesto ocupado, un ingreso con la
contraseña **correcta** puede recibir `429` mientras las plazas están tomadas. Es el
precio de no verificar más contraseñas de las que el límite permite, y se corrige solo:
esa respuesta deja una fila `attempt_throttled`, que **nunca cuenta para el límite**
(S24), así que el reintento entra en cuanto una plaza se libera o la ventana avanza.

## Hash acotado (4 por proceso)

`BoundedPasswordHasher` envuelve al hasher real en un solo punto
(`identity.module.ts`: es el proveedor `PASSWORD_HASHER` de todo el módulo), así que el
límite vale para el ingreso, el cambio propio, la creación de usuarios y el
restablecimiento del gestor. Admite **4** hashes o verificaciones a la vez
(`DEFAULT_PASSWORD_HASHER_CONCURRENCY`) y encola el resto **en memoria**: un intento en
cola no tiene transacción ni conexión. La plaza se **entrega**, no se libera y se vuelve
a pedir, así que el contador nunca supera el límite entre dos llamadas. Descartado poner
el tope dentro del adaptador de argon2: envolver deja el mismo límite para cualquier
hasher y permite probar la cola con un doble.

## Los otros caminos que hashean

- **Crear usuario y restablecer contraseña por un gestor** (`user-management.service.ts`):
  primero se rechaza en una unidad de solo lectura (actor y objetivo leídos sin bloqueo y
  las mismas comprobaciones de permiso) y se hashea **fuera** de toda unidad; después la
  unidad que guarda bloquea actor y objetivo y **repite** las comprobaciones. La
  precomprobación solo ahorra trabajo a quien no tiene permiso: la decisión se sigue
  tomando bajo los bloqueos, así que S19 se mantiene (un gestor degradado o desactivado en
  paralelo no completa el cambio).
- **Cambio de contraseña propia** (`own-password.service.ts`): lee su propia fila sin
  bloqueo para conocer el nombre de usuario, reserva, verifica la actual y hashea la nueva
  fuera de toda unidad, y recién entonces bloquea su fila y compara el hash guardado con el
  que verificó. Un restablecimiento que se confirmó mientras tanto es un `401` como
  cualquier sesión terminada, nunca una prueba de una contraseña vieja.

El orden de bloqueo de la decisión 0007 se mantiene y es lo que evita el abrazo mortal:
**primero los candados de admisión (usuario y dirección, ordenados), después las filas de
`identity_user` en `id` ascendente**, y ningún camino sostiene una fila mientras espera un
candado de admisión. Ahora además ninguna unidad sostiene un candado mientras corre
argon2. `users-lock-order.e2e.int.spec.ts` prueba los dos órdenes de llegada de un ingreso
y un cambio propio de la misma persona.

## Auditoría del intento rechazado (S24)

Un intento que el freno rechaza deja **una** fila `attempt_throttled`, con el usuario
normalizado, la dirección, el negocio cuando el usuario existe y —en el ingreso— ningún
actor; en el cambio de contraseña propia el actor y el objetivo son la misma persona.
Escribirla
antes de responder `429` es lo que hace visible el ataque sin tocar el límite: es un evento
propio (migración `0004_identity_attempt_throttled_event.sql`) y el conteo solo mira
`login_failed` y `password_change_failed`. Reusar `login_failed` habría hecho que cada
petición rechazada **extendiera** el límite que acaba de alcanzar, es decir, un bloqueo
permanente por insistir.

## Consecuencias

- El límite depende de la base, las plazas de la memoria del proceso y el hash de un tope
  por proceso: con **una** instancia de API —lo que entrega Compose— el límite es
  exactamente `IDENTITY_LOGIN_MAX_FAILURES` por usuario o dirección. Con dos procesos, el
  costo en paralelo puede llegar a duplicarse (cada uno reserva y verifica por su cuenta)
  antes de que el conteo confirmado cierre la ventana. Si algún día la entrega escala la
  API, hay que revisar esta decisión: o un límite compartido, o aceptar que el
  presupuesto de argon2 es por proceso.
- La saturación y la cola son estados transitorios: reiniciar la API no pierde ni un fallo
  (están en la auditoría) y no deja nada que limpiar.
- Medición: [`scripts/load-login-burst.mjs`](../../scripts/load-login-burst.mjs) dispara
  3000 ingresos por el proxy del panel con sondas de sesión y de otro usuario, y falla si
  hay un 5xx o una sonda de 5 s o más. No corre en `npm test`; el README explica cómo
  lanzarlo.
- **Revisión:** si aparece otro camino que hashee contraseñas, tiene que usar el proveedor
  `PASSWORD_HASHER` del módulo (si no, queda fuera del tope) y respetar el orden de
  bloqueo de 0007.
