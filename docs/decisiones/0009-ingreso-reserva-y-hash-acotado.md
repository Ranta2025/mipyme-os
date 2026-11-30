# 0009 — Ingreso: reservar, verificar fuera de toda unidad y acotar el hash

- **Estado:** aceptada
- **Fecha:** 2026-11-30
- **Contexto de la tarea:** fase 1, ronda H2 (`odd/tasks/identity.md`, S23, S24)

## Decisión

Un intento de ingreso (y un cambio de contraseña propia) deja de ser **una** unidad de
trabajo con argon2 adentro y pasa a ser **tres pasos**, con argon2 en el medio y sin
transacción abierta:

1. **Reservar**, en una unidad corta: negar de entrada si el proceso ya tiene el
   presupuesto lleno o la ventana marcada como agotada, leer el usuario y su negocio (dos
   lecturas por índice, sin bloqueo), **intentar** los candados de admisión —usuario
   normalizado y dirección— sin esperar, contar los fallos de la ventana y **reservar una
   plaza** de verificación. Un candado ocupado por otro intento es un rechazo, no una
   cola.
2. **Verificar** (y en el cambio propio, además **hashear la contraseña nueva**) con
   **ninguna** unidad de trabajo abierta: ni transacción, ni fila bloqueada, ni conexión
   del pool retenida.
3. **Decidir**, en otra unidad corta: en un fallo se vuelve a contar y se escribe
   `login_failed` (o `attempt_throttled` si otro intento de la ventana gastó la última
   plaza mientras este verificaba) bajo el candado de admisión **con espera**; en un
   acierto se bloquea la propia fila, se compara con lo verificado y se guardan sesión y
   auditoría.

El límite sigue en la base: los fallos son filas de auditoría (`login_failed` y
`password_change_failed`), así que el freno y la pantalla de auditoría no pueden
discrepar y no hay estado extra que podar (decisión 0006). Lo que cambia es **cómo se
toma el candado y qué recuerda el proceso**: la admisión no espera —un candado ocupado es
un rechazo—, solo espera la unidad que escribe el resultado de un intento que ya
verificó, y el proceso recuerda hasta cuándo está agotada una ventana para rechazar el
resto de la ráfaga sin contar y sin candado.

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

Sacar argon2 de la unidad tampoco alcanzaba: cada rechazo seguía necesitando una conexión
del pool para contar la ventana y escribir su fila. Con 3000 intentos y diez conexiones la
cola del pool se agotaba igual, y una parte de la ráfaga moría con el error de espera de
conexión (`timeout exceeded when trying to connect`), que no había forma de clasificar y
salía como `500`. Por eso la corrección tiene dos mitades: la admisión que no espera y la
ventana agotada que el proceso recuerda.

## Plazas y ventanas agotadas, por proceso

`InMemoryLoginAdmission` (`infrastructure/in-memory-login-admission.ts`) guarda dos cosas
de este proceso: los intentos que están verificando ahora mismo —las plazas— y hasta cuándo
una ventana que la base reportó agotada sigue agotada. Las plazas usan las **mismas claves**
que los candados de la base (`loginThrottleLockNames`: usuario y dirección, ordenadas), y las
marcas usan la clave del cubo que se marca —la misma de su candado— o la del par exacto
(`loginThrottlePairName`), que ningún candado de la base usa. Las plazas entregan una
reserva por cubo mientras el presupuesto de la ventana lo permita: la reserva pide
`maxFailures - fallos` plazas. Por eso:

- una ráfaga que ya llenó el presupuesto se rechaza **sin contar la ventana, sin tomar el
  candado de la base y sin argon2**: la respuesta es rápida y la conexión de esa unidad
  queda libre enseguida para el resto;
- un candado de admisión ocupado por otro intento no se espera: es un rechazo idéntico al
  del presupuesto, así que nada espera con una conexión en la mano;
- el trabajo caro ocurre entre unidades y el hash acotado encola en memoria, sin conexión;
- las operaciones son síncronas, así que «leer el contador y escribirlo» es atómico en el
  bucle de eventos y dos peticiones simultáneas no reservan la misma plaza;
- la plaza se libera al terminar el intento, salga como salga (también si la auditoría
  falla), y liberar dos veces no hace nada.

**La ventana agotada se recuerda hasta su instante exacto.** Cuando una unidad cuenta los
fallos y encuentra el límite alcanzado —al reservar o al escribir un fallo— guarda en el
mapa el instante en que la ventana se abre: el fallo contado más antiguo del cubo que se
marca (`oldestFailureAt`, que `countFailures` devuelve junto con el total) más `windowMs`.
No es una estimación: mientras la marca vale no se admite ningún intento de ese cubo, así
que no se puede agregar ningún fallo, y la ventana se abre exactamente cuando el fallo más
antiguo sale de ella. El primer intento posterior a ese instante vuelve a contar —la marca
se borra al consultarla vencida— y, si los fallos que quedan siguen sosteniendo el límite,
la vuelve a marcar. Cuando dos unidades marcan el mismo cubo se queda con el instante
mayor.

**La marca nunca cubre más de lo que la base rechazaría.** `countFailures` cuenta la
**unión** de los dos cubos, así que llegar al límite no dice cuál lo llenó: un intento
puede tocar el límite porque su nombre de usuario acumula un solo fallo y su dirección
está agotada. Marcar los dos cubos en ese caso bloquea para toda la ventana un nombre de
usuario que la base todavía dejaría entrar —y con él a la persona que, con la contraseña
correcta y desde su propia dirección, no ha fallado nunca—. Por eso `countFailures`
devuelve, además de la unión, el total y el instante más antiguo de **cada** cubo, y la
regla de `exhaustedWindowMarks` (`domain/login-throttle.ts`) marca solo el cubo que llegó
al límite por sí mismo; cuando ninguno lo hizo, marca el **par exacto** de usuario y
dirección, que es la ventana más ancha que esa unión realmente cierra: ese nombre de
usuario desde esa dirección, y nada más. Una marca que vence antes de tiempo solo cuesta
un conteo nuevo; una que dura de más rechaza un intento que la base permite, que es el
defecto que esta regla corrige.

El rechazo rápido no es gratis: sigue escribiendo su fila `attempt_throttled` (S24), que
el ingreso atribuye al negocio del usuario cuando lo conoce. Lo que ahorra es el conteo y
el candado, no la auditoría.

Nada de esto es estado del negocio: si el proceso muere, los mapas mueren con él y lo
único que pasa es que una ráfaga en el proceso nuevo empieza con plazas libres y sin
marcas. El límite no se mueve, porque se cuenta en la auditoría.

**Consecuencia asumida y deliberada:** con el presupuesto ocupado, con la ventana marcada
agotada o con el candado de admisión de su usuario o su dirección tomado por otro intento,
un ingreso con la contraseña **correcta** puede recibir `429`. Es el precio de no verificar
más contraseñas de las que el límite permite y de no encolar a nadie, y se corrige solo:
esa respuesta deja una fila `attempt_throttled`, que **nunca cuenta para el límite** (S24),
así que el reintento entra en cuanto una plaza se libera o la ventana avanza.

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
  bloqueo para conocer el nombre de usuario, reserva —con el mismo candado sin espera y la
  misma marca de ventana—, verifica la actual y hashea la nueva fuera de toda unidad, y
  recién entonces bloquea su fila y compara el hash guardado con el que verificó, con un
  fallo escrito bajo el candado con espera. Un restablecimiento que se confirmó mientras
  tanto es un `401` como cualquier sesión terminada, nunca una prueba de una contraseña
  vieja.

**La sesión de la petición se vuelve a leer en la unidad que guarda.** El hash corre con
ninguna unidad abierta, así que en esos ~100 ms un cierre de sesión, un cambio de rol, una
desactivación o un restablecimiento pueden terminar la sesión que hizo la petición: sin
volver a leerla, la unidad que guarda escribiría el hash y respondería `200` sobre una
sesión que ya no existe (S13, S28). La relectura vive en `application/live-session.ts`
(`requireLiveSession`) y la llaman los tres caminos que hashean fuera de una unidad con una
sesión ya emitida: la creación de usuario y el restablecimiento del gestor —la sesión del
**actor**— y el cambio de contraseña propia —la suya—. Corre después de bloquear la fila
del actor y en el orden de [0007](0007-permisos.md), y eso es lo que la hace suficiente sin
bloquear la fila de la sesión: todo camino que revoca sesiones bloquea antes la fila del
usuario, así que la revocación o ya confirmó —y la respuesta es `401` sin escribir nada— o
espera a esta unidad y revoca la sesión que acaba de quedar. El ingreso también hashea
fuera de la unidad, pero no tiene sesión que releer: su relectura es la fila del usuario
bajo bloqueo, con la comparación de hash, estado, rol y negocio que ya describe 0007. Y el
arranque tampoco tiene sesión: su relectura es el conteo de negocios dentro de la unidad
(S25).

## El único candado que espera

`PostgresLoginThrottleRepository` tiene dos primitivas y la diferencia es deliberada
(S23):

- `tryLock` usa `pg_try_advisory_xact_lock`: **no espera**. Reintenta tres veces con 2 ms
  de pausa, porque las secciones críticas de este proceso duran milisegundos y un fallo
  que ya gastó su argon2 merece su fila (S7); si no lo consigue, el intento se rechaza con
  `429`. La espera está acotada por construcción —tres llamadas que no esperan, no una
  espera del servidor de duración desconocida—. La usan la admisión del ingreso y la del
  cambio de contraseña propia.
- `lock` usa `pg_advisory_xact_lock` y espera. Solo la usan las unidades que escriben el
  **resultado** de un intento que ya verificó una contraseña: `login_failed` y
  `password_change_failed`.

La espera de la fila del resultado se queda porque sin ella el límite deja de ser exacto:
si el conteo y la fila no son atómicos, una reserva que cuenta mientras otra unidad
todavía no confirmó su fallo ve una plaza que no existe y termina verificando una
contraseña de más. `identity.security.int.spec.ts` lo mostró durante la corrección al
dejar el candado no bloqueante también en esa punta: la ráfaga verificaba una sexta
contraseña contra cinco plazas. Con el candado con espera en la fila del resultado, una
ráfaga de 40 o de 60 intentos contra cinco plazas verifica como mucho cinco (la prueba lo
fija), porque la espera está acotada por las plazas de admisión —como mucho, el
presupuesto de la ventana— y una unidad la sostiene solo para contar e insertar una fila,
nunca durante argon2.

El orden de bloqueo de la decisión 0007 se mantiene y es lo que evita el abrazo mortal:
**primero los candados de admisión (usuario y dirección, ordenados), después las filas de
`identity_user` en `id` ascendente**, y ningún camino sostiene una fila mientras espera un
candado de admisión. Los dos nombres se toman siempre en el mismo orden, así que dos
intentos que comparten solo uno de los dos cubos —misma dirección, usuarios distintos— se
rechazan o se esperan, nunca forman un ciclo;
`postgres-login-throttle.repository.int.spec.ts` fija ese caso. Ahora además ninguna
unidad sostiene un candado mientras corre argon2. `users-lock-order.e2e.int.spec.ts`
prueba los dos órdenes de llegada de un ingreso y un cambio propio de la misma persona.

## Base ocupada es rechazo, base caída es error (S34)

Un intento que falla porque la base está **ocupada** —`40001` conflicto de serialización,
`40P01` abrazo mortal, `55P03` candado no disponible y el error de espera del pool
(`timeout exceeded when trying to connect`)— se responde `429`, igual que un rechazo del
freno: la base no pudo tomar la unidad, no está rota. La clasificación vive en
`kernel/database-contention.ts`, junto al puerto de unidad de trabajo, porque «la base no
pudo servir esta unidad porque está ocupada» es una propiedad del puerto y no de una
funcionalidad; el kernel no importa el driver, así que lee el SQLSTATE de la forma que
expone el adaptador (`code`, o `cause.code` del error que drizzle envuelve) y reconoce el
tiempo de espera del pool por su mensaje, que es lo único que `pg-pool` entrega.

Lo que **no** clasifica es una base caída ni un esquema que falta: conexión rechazada,
host desconocido, servidor apagándose o relación inexistente siguen el camino de error y
responden el sobre de `500` sin texto del driver (S34). La lista es blanca y corta a
propósito: una base que no está es un defecto de la instalación, y responderlo como `429`
le mentiría a quien opera.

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

Todo rechazo que **decide el límite** deja su fila: la unidad que rechaza la escribe antes
de responder. El rechazo por base ocupada es la excepción y no deja ninguna: la base es
justamente lo que no pudo tomar la fila, y escribir una que dijera «el límite rechazó este
intento» afirmaría algo que el límite nunca miró. La respuesta es la misma —`429` con el
mensaje en español—, así que el cliente reintenta igual.

## Consecuencias

- El límite depende de la base, las plazas de la memoria del proceso y el hash de un tope
  por proceso: con **una** instancia de API —lo que entrega Compose— el límite es
  exactamente `IDENTITY_LOGIN_MAX_FAILURES` por usuario o dirección. Con dos procesos, el
  costo en paralelo puede llegar a duplicarse (cada uno reserva y verifica por su cuenta)
  antes de que el conteo confirmado cierre la ventana. Si algún día la entrega escala la
  API, hay que revisar esta decisión: o un límite compartido, o aceptar que el
  presupuesto de argon2 es por proceso.
- La saturación y las esperas son estados transitorios: reiniciar la API no pierde ni un
  fallo (están en la auditoría) y solo descarta las plazas y las marcas de ventana, que la
  unidad siguiente vuelve a leer de la base.
- Medición: [`scripts/load-login-burst.mjs`](../../scripts/load-login-burst.mjs) dispara
  3000 ingresos por el proxy del panel con sondas de sesión y de otro usuario, y falla si
  hay un 5xx o una sonda de 5 s o más. Sobre el stack entregado, la ráfaga de 3000
  respondió 3000 veces `429`, sin ningún `5xx`, y las sondas de sesión y de otro usuario
  quedaron por debajo de 2 s. No corre en `npm test`; el README explica cómo lanzarlo.
- **Revisión:** si aparece otro camino que hashee contraseñas, tiene que usar el proveedor
  `PASSWORD_HASHER` del módulo (si no, queda fuera del tope) y respetar el orden de
  bloqueo de 0007.
