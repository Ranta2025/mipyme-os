# 0016 — Inventario: capas FIFO, kardex append-only y un catálogo que pregunta en vez de importar

- **Estado:** aceptada
- **Fecha:** 2026-12-04
- **Contexto de la tarea:** fase 1, bloque I1 (`odd/tasks/catalog.md`, S17-S25)

## Decisión

- **Módulo y frontera.** Inventario es un módulo propio (`apps/api/src/modules/inventory`) con
  las mismas capas que Identidad y Catálogo: `domain`, `application` con puertos,
  `infrastructure` (cada sentencia llama a `currentTransaction()`) e `interface`. No copia las
  tablas del catálogo: pregunta por un producto con `findCatalogStockFacts`, que el catálogo
  exporta desde su `index.ts`, a través de un adaptador (`CatalogStockFactsReader`). En el otro
  sentido, **el catálogo no importa inventario**: declara el puerto `PRODUCT_STOCK_USAGE` y este
  módulo lo implementa y lo provee, por eso `InventoryModule` es `@Global` y exporta ese único
  token. La regla `api-module-internals-are-private` de dependency-cruiser sostiene el borde, y
  las dos lecturas corren dentro de la transacción del que pregunta, así que el producto no
  cambia entre la comprobación y el movimiento.
- **Datos.** Nueve tablas: `inventory_warehouse`, `inventory_settings`, `inventory_stock_balance`,
  `inventory_document`, `inventory_document_counter`, `inventory_document_line`, `inventory_layer`,
  `inventory_kardex` e `inventory_audit_log`, más el `outbox_event` compartido, que vive en
  `apps/api/src/platform/outbox` y no en el módulo. Todas cuelgan de `business_id`; las llaves
  compuestas van a la fila propia (`(business_id, warehouse_id)`, `(business_id, document_id,
  line_number)`, `(business_id, layer_id)`) y a las del catálogo
  (`(business_id, product_id)` y `(business_id, product_id, variant_id)` contra
  `catalog_variant (business_id, product_id, id)`), de modo que un saldo, una línea, una capa o
  una fila de kardex nunca mezclan negocios ni nombran una variante de otro producto. Los únicos
  `FOREIGN KEY` de una columna van a `business`, a `identity_user` y a `branch`, que son del
  módulo de Identidad: para la sucursal la migración agrega el índice
  `branch_business_id_id_unique` y usa `(business_id, branch_id)`, porque I1 no puede importar el
  esquema de Identidad.
- **Almacenes.** Varios por sucursal, con el nombre único por sucursal ignorando mayúsculas
  (`inventory_warehouse_branch_name_lower_unique`, 409 junto a `name`, también con altas
  simultáneas). El primero del negocio es el predeterminado; «hacer predeterminado» bloquea todas
  las filas en `id` ascendente y el adaptador limpia la marca y pone la nueva en dos sentencias,
  así que el índice único parcial `inventory_warehouse_single_default_unique` (`business_id` donde
  `is_default`) nunca ve dos predeterminados. El CHECK `inventory_warehouse_default_active_check`
  (`not is_default or is_active`) impide que una inactiva quede como predeterminada, y el caso de
  uso devuelve 409 antes. Desactivar el predeterminado es 409, y desactivar un almacén con saldo
  distinto de cero también (409 `warehouseHasStock`; un saldo negativo cuenta como existencias,
  porque es una deuda de recepción, no un cero). Nada se borra: se desactiva y se reactiva, y
  repetir el estado guardado no escribe auditoría. Ningún almacén se crea solo.
- **Saldos y kardex.** El saldo de `(almacén, producto, variante)` es la suma de sus filas de
  kardex; `inventory_stock_balance` cachea ese valor en una fila por clave (índice único con
  `coalesce(variant_id, uuid cero)`, porque `null` nunca es igual a `null`) y **esa fila es el
  objeto de bloqueo** de todo movimiento. Cada fila de kardex guarda documento, línea, almacén,
  producto, variante (opcional), cantidad con signo, capa, costo unitario, moneda, actor e
  instante. La cantidad es `numeric(18,4)` en la unidad base del producto y el costo
  `numeric(24,8)` con una moneda del conjunto del kernel (`apps/api/src/kernel/money.ts`); viajan
  como cadenas decimales exactas, nunca como `number`.
- **El kardex no se reescribe.** `inventory_kardex` tiene `document_id` NOT NULL con llave
  compuesta al documento y a la línea, así que una salida sin documento es imposible en la base.
  La migración `0009` instala el mismo par de guardas que las auditorías: disparadores
  `inventory_append_only` contra UPDATE y DELETE en documentos, líneas, kardex y auditoría, y
  disparadores `inventory_no_truncate` a nivel de sentencia, porque `TRUNCATE` no toca filas y
  vaciaría la tabla sin dispararlos. El estado de un documento es solo `posted`
  (`inventory_document_status_check`): no hay borrador ni anulación, un error se corrige con una
  reversión.
- **FIFO por capa (S3, «PEPS / FIFO por lote»).** Una entrada (`receipt`, `adjustment_in`) crea una
  capa por línea con cantidad recibida, cantidad restante igual, costo unitario, moneda, instante
  y documento; el índice `inventory_layer_fifo_idx` ordena las capas con algo restante por
  `(received_at, id)`. Una salida (`issue`, `adjustment_out`) consume de la más antigua a la más
  nueva y escribe **una fila de kardex por capa consumida, con el costo de esa capa**; el costo de
  la salida es lo que consumió, y se informa **por moneda**: dos monedas nunca se suman, ni en la
  capa ni en la respuesta (`costs` viene ordenado por moneda). La regla vive en `domain/fifo.ts`
  como función pura (`consumeLayers`), sin reloj, sin bloqueos y sin E/S; el caso de uso la llama
  con las capas que leyó bajo el bloqueo y persiste los restos. Una capa en cero queda para la
  historia: no entra en el índice FIFO, ni en `GET layers`, ni se consume. Las capas son por
  `(almacén, producto, variante)`.
- **Documentos.** `receipt` y `adjustment_in` suman con costo unitario y moneda por línea (el par
  es obligatorio: `inventory_document_line_cost_pair_check` exige los dos o ninguno, y el caso de
  uso rechaza una entrada sin costo, decisión de T17, porque toda entrada crea una capa y toda
  fila de kardex de entrada nombra su capa); `issue` y `adjustment_out` restan y **no** llevan
  costo (400 `costNotAllowed`): lo que cuesta una salida es lo que costaron las capas que
  consumió. `issue` además exige un motivo; en los otros tipos es opcional y, cuando existe, va de
  1 a 200 caracteres. Todas las cantidades se piden positivas y el tipo decide el signo. Un
  documento vacío es 400 (400 `emptyDocument`) y el mismo producto y variante no puede aparecer
  dos veces (`inventory_document_line_key_unique`, 400 `duplicateDocumentLine`). Cada documento
  lleva número secuencial por negocio y tipo (`inventory_document_business_type_number_unique`,
  contador bloqueado `FOR UPDATE` en `inventory_document_counter` antes de los saldos, avanzado en
  la misma unidad de trabajo que la inserción: dos recepciones simultáneas reciben 1 y 2). Un
  documento se publica en una transacción y **nunca se edita**: el controlador no tiene `PATCH` ni
  `DELETE` y la base los rechaza igual.
- **Un evento por publicación.** Cada documento publicado —reversiones incluidas— escribe una fila
  en el `outbox_event` compartido (`inventory_document_posted`, con documento, tipo, número,
  almacén e instante) en la misma transacción: si la publicación se deshace, el evento se va con
  ella. La fila nace pendiente (`published_at` null) y el índice parcial
  `outbox_event_pending_idx` deja encontrar lo pendiente; un disparador escrito a mano
  (`outbox_event_publish_only`) permite **solo** cambiar `published_at`, porque el rol de la
  aplicación recibe `UPDATE` por tabla y no por columna. Hoy nada publica todavía: no hay
  despachador.
- **Orden de bloqueo.** Es lo que hace que dos escrituras se serialicen en vez de provocar un
  interbloqueo, y se suma al de [0013](0013-catalogo-nucleo.md),
  [0014](0014-catalogo-variantes-combos.md) y [0015](0015-catalogo-listas-de-precios.md):
  1. fila del usuario que actúa (`FOR UPDATE`, la mantiene toda la unidad de trabajo: permiso y
     cambio no se pueden separar por una degradación concurrente);
  2. fila del almacén (`FOR UPDATE`, y tiene que estar activo para recibir un movimiento);
  3. contador `(negocio, tipo)` del documento;
  4. filas de saldo de las claves del documento, en orden **almacén, producto, variante**, todo
     ascendente y con la variante ausente primero, sin repetir clave (`domain/lock-order.ts`
     ordena y deduplica la lista antes de bloquear);
  5. filas de capa de cada clave (las abiertas `FOR UPDATE`, más la última para valuar lo no
     cubierto), en ese mismo orden de clave.

  Una reversión cambia el paso 2 por un candado consultivo por transacción sobre
  `(negocio, documento)` (`pg_advisory_xact_lock`), porque `inventory_document` es append-only y no
  se puede bloquear `FOR UPDATE`: dos correcciones del mismo documento se esperan y la segunda lee
  la reversión de la primera y responde 409. El resto del orden es el mismo, con el contador de
  `reversal`. Los almacenes toman el actor, un candado consultivo del negocio al crear (un negocio
  vacío no tiene fila que bloquear) y luego todas las filas en `id` ascendente; los ajustes toman
  el actor y su fila. Los cuatro escenarios de S20 tienen prueba de integración con transacciones
  en paralelo: salidas simultáneas sobre existencias limitadas, dos peticiones con las mismas
  claves en orden opuesto, la misma capa consumida dos veces y dos reversiones del mismo
  documento.
- **Stock negativo.** `allow_negative_stock` es un booleano por negocio en
  `inventory_settings` (`false` por defecto, una fila por negocio, creada al primer cambio: un
  negocio que nunca la tocó lee `false`). Solo el propietario la cambia, con la capacidad
  `manageInventorySettings`, y el cambio escribe `negative_stock_enabled` o
  `negative_stock_disabled` con el valor anterior y el nuevo; repetir el valor guardado no escribe
  nada. La salida lee el ajuste **bajo los bloqueos de saldo**, así que el propietario no puede
  apagarlo entre la comprobación y la escritura. Con el ajuste apagado, la salida se rechaza
  cuando el saldo quedaría por debajo de cero (409 `insufficientStock`), no solo cuando se acaban
  las capas: el saldo es la caché que S18 define. Con el ajuste encendido, la salida consume lo que
  exista y registra el resto en **una fila de kardex `uncovered`**, sin capa, valuada al costo
  unitario de la capa más reciente de la clave, o en `CUP` y costo `0` si la clave nunca tuvo una
  (`inventory_kardex.currency` es NOT NULL y `consumeLayers` responde `null` en ese caso, así que
  el caso de uso elige la moneda explícitamente). El CHECK
  `inventory_kardex_uncovered_check` obliga a que «sin capa» y «no cubierto» digan lo mismo. Esas
  filas quedan marcadas para que I2 las reconcilie con una recepción. Nada se escribe antes de
  planear todas las salidas: sin existencias suficientes no avanza el contador, no se toca una
  capa, no hay fila de kardex ni de documento y el saldo no se mueve.
- **Reversión.** Es un documento propio (`type` `reversal`) con su propia serie de números, el
  almacén del original, el motivo que la persona escribe y líneas que copian las del original con
  su costo. Reglas: solo se revierte un documento publicado; **una sola vez** (índice único
  parcial `inventory_document_reverses_unique` más la comprobación previa); **una reversión nunca
  se revierte** (409 `reversalOfReversal`: un error sobre un error es un documento nuevo del tipo
  opuesto); y una entrada cuyas capas ya consumió una salida posterior no se revierte (409
  `reversalLayersConsumed`), porque devolverla quitaría existencias que otro documento ya tomó. La
  reversión de una entrada consume exactamente las capas que la entrada creó; la de una salida
  devuelve capa por capa lo que cada fila de kardex tomó, y la parte no cubierta vuelve solo al
  saldo. Cada fila de kardex del original se refleja con el signo opuesto, la misma capa y el mismo
  costo, y las filas del kardex tienen que sumar la cantidad de su línea: si no suman el caso de
  uso no revierte y falla con un error de cableado (500), no con un rechazo del contrato, porque
  un kardex que no cuadra con su documento es un defecto y no una petición de una persona. La reversión también escribe su evento de outbox y tampoco se edita
  después.
- **Guarda del catálogo.** Una vez que un producto tiene cualquier fila de saldo o de kardex, el
  catálogo rechaza con 409 (`productHasStock`, junto a `baseUnitId` o `soldByWeight`) cambiar su
  unidad base o dejar de venderlo por peso: las cantidades están guardadas en la unidad base y una
  cantidad decimal solo es legal mientras se vende por peso. El catálogo declara la pregunta
  (`ProductStockUsage.hasStockActivity`) en su propia capa de aplicación y el inventario la
  responde con dos `exists` en su transacción; el catálogo no importa inventario y el inventario
  solo importa el `index.ts` del catálogo. El resto de los campos del producto sigue editable.
- **Permisos.** `viewInventory` lo llevan los cuatro roles (un cajero consulta existencias para
  vender), `manageInventory` el propietario, el administrador y el rol de almacén, y
  `manageInventorySettings` solo el propietario; el cajero recibe 403 en toda escritura, que es la
  única celda que S24 nombra. La matriz es la tabla única de [0007](0007-permisos.md)
  (`packages/contracts/src/identity.ts`) y el inventario la lee del usuario en la base, dentro de
  la unidad de trabajo. Un id de otro negocio responde 404, un uuid malformado también (404 antes
  de consultar, para no convertirlo en 500), sin sesión 401 y sin permiso 403 sin cambiar nada.
- **Auditoría.** `inventory_audit_log` guarda quién, cuándo y los valores anterior y nuevo, con un
  conjunto cerrado de siete eventos (`warehouse_created`, `warehouse_renamed`,
  `warehouse_default_changed`, `warehouse_deactivated`, `warehouse_reactivated`,
  `negative_stock_enabled`, `negative_stock_disabled`) y dos clases de destino (`warehouse`,
  `inventory_settings`). Las publicaciones de documentos **no** escriben auditoría: su rastro es el
  documento, sus líneas, el kardex y el evento de outbox.
- **Privilegios del rol de la aplicación.** La migración `0009` no concede nada: es el mapa
  `APPLICATION_ROLE_PRIVILEGES` de `apps/api/src/platform/database/application-role.ts` el que
  declara `SELECT`, `INSERT` y `UPDATE` sobre `inventory_warehouse`, `inventory_settings`,
  `inventory_stock_balance`, `inventory_layer`, `inventory_document_counter` y `outbox_event`;
  `SELECT` e `INSERT` sobre `inventory_document`, `inventory_document_line`, `inventory_kardex` e
  `inventory_audit_log`. `migrate` revoca antes de conceder y reaplica el mapa en cada despliegue;
  el mapa no tiene `DELETE` ni `TRUNCATE` en ninguna tabla, y el `UPDATE` del outbox está limitado
  por el disparador a `published_at`.

## Rutas nuevas (prefijo `/api/v1/inventory`)

| Ruta | Permiso |
|---|---|
| `GET warehouses`, `GET balances`, `GET kardex`, `GET layers`, `GET documents`, `GET documents/:documentId`, `GET settings` | `viewInventory` |
| `POST warehouses`, `PATCH warehouses/:warehouseId`, `POST warehouses/:warehouseId/default`, `POST warehouses/:warehouseId/deactivate`, `POST warehouses/:warehouseId/reactivate`, `POST documents`, `POST documents/:documentId/reversal` | `manageInventory` |
| `PUT settings` | `manageInventorySettings` |

Los permisos son los que declara cada controlador (`@RequirePermission`); las constantes están en
`INVENTORY_PATHS` de `packages/contracts/src/inventory.ts`. Renombrar es `PATCH` y los cambios de
estado (`default`, `deactivate`, `reactivate`) son `POST` sobre su propio camino, porque cada uno
es una transición con su propio rechazo. Los ajustes son un `PUT` del cuerpo completo, porque el
ajuste es un solo booleano. No hay `GET warehouses/:id`: la lista ya trae las banderas.

## Consecuencias

- La migración `0009` es aditiva, tiene una mitad escrita a mano (las llaves a tablas de otros
  módulos, las guardas append-only, el disparador del outbox y el índice de `branch`) y se aplica
  sobre bases con datos de C3; una segunda corrida de `migrate` la salta por el diario de drizzle.
- El punto de venta (fase 2) publica documentos `issue` a través de la capa de aplicación del
  inventario, con su propia unidad de trabajo y las reglas de bloqueo de S20; no escribe las tablas
  directamente.
- Transferencias, conteos físicos, mermas, lotes, vencimientos y números de serie quedan en I2:
  hoy un documento nombra un solo almacén y una capa no guarda lote.
- El `outbox_event` ya está compartido y con una sola clase de evento: los eventos de catálogo no
  se emiten en C1-C3 y siguen pendientes como cierre de este bloque.
- El kardex es la fuente de verdad del stock y el saldo una caché: toda lectura de saldo y toda
  escritura pasan por la misma clave, así que un saldo no puede separarse de la suma de sus filas
  sin que el caso de uso lo note al revertir.
- Pendiente: I2 y las pantallas, después de las maquetas.

## Límites conocidos

- **Una sola instalación por base de datos.** `business` permite una sola empresa por instalación
  (`business_single_install_check` e `install_key`); `business_id` y las llaves compuestas son la
  defensa en profundidad del modelo, no multiinquilino en una misma base.
- **El kardex no guarda saldo corrido.** Cada fila tiene la cantidad con signo y el costo, pero no
  el saldo acumulado: una pantalla que muestre «saldo tras el movimiento» lo calcula, y dos filas
  del mismo instante se ordenan por `id`.
- **La lista de documentos no tiene cursor.** Es una página acotada por `limit` y ordenada del más
  nuevo al más viejo (`occurred_at`, `id`), sin el cursor por llaves que sí tiene el kardex; el
  comentario de `domain/kardex-cursor.ts` y el encabezado de
  `infrastructure/postgres-inventory-document.repository.ts` todavía dicen que la lista pagina por
  llaves, y no es así.
- **No hay migración de I2 todavía.** Lotes, series, transferencias y conteos no están modelados:
  `tracking_mode` sigue reservado en el catálogo y una salida no puede nombrar un lote o una serie.
- **El saldo puede ser negativo y la base no lo impide.** `inventory_stock_balance.quantity` no
  tiene CHECK; la regla de S20 la sostiene el caso de uso bajo el bloqueo de la fila y el ajuste
  del propietario. Una escritura futura que no replique ese orden podría dejar el saldo en
  negativo sin el ajuste encendido.
- **Nada publica el outbox todavía.** Las filas quedan con `published_at` null: el disparador y el
  privilegio existen para el despachador que llegue después.
- **El comentario de `INVENTORY_PATHS.settings` dice `PATCH`** y el controlador es `PUT` con 200;
  el código y esta tabla siguen al controlador.
