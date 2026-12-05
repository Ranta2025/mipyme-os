# 0015 — Catálogo: listas de precios con vigencia y sin solapes

- **Estado:** aceptada
- **Fecha:** 2026-12-03
- **Contexto de la tarea:** fase 1, bloque C3 (`odd/tasks/catalog.md`, S15, S16 y S35-S40)

## Decisión

- **Listas.** Un negocio tiene listas con nombre («Minorista», «Mayorista»), únicas ignorando
  mayúsculas (409 junto a `name`, también con altas simultáneas). La primera lista que crea el
  negocio es la predeterminada; «hacer predeterminada» mueve la marca en una sola sentencia.
  Siempre hay exactamente una lista predeterminada activa en cuanto existe alguna: lo garantiza
  el índice único parcial `catalog_price_list_single_default_unique` y el CHECK
  `catalog_price_list_default_active_check` (`not is_default or is_active`). La predeterminada no
  se desactiva y una inactiva no puede pasar a serlo (409). Nada se borra.
- **Precios.** Un precio es el monto de una clave (lista, producto, variante opcional, unidad,
  moneda) durante el rango semiabierto [`valid_from`, `valid_to`), con `valid_to` opcional. La
  moneda es una de las que acepta el kernel en `apps/api/src/kernel/money.ts` (`CUP`, `MLC`,
  `USD`, `EUR`, `CAD`, `MXN`, `RUB`, `CNY`, `GBP`), sin conversión automática (S4). El monto es
  `numeric(24,8)`, nunca `number`, y no puede ser negativo. La unidad es la base del producto o
  una con conversión hacia ella. Un producto con variantes puede tener un precio de producto
  (vale para todas) y precios de variante (lo reemplazan); uno sin variantes no puede nombrar
  una. Las dos tablas cuelgan de `business_id` con llaves compuestas: el precio apunta a la
  lista, al producto, a la unidad y a la variante con `(business_id, …, id)`, y la variante con
  tres columnas, `(business_id, product_id, variant_id)` contra
  `catalog_variant (business_id, product_id, id)`, de modo que una fila no puede mezclar dos
  negocios ni una variante de otro producto; los únicos `FOREIGN KEY` de una columna van a
  `business` y a `identity_user`, que son del módulo de Identidad.
- **Sin solapes, garantizado por PostgreSQL.** La restricción de exclusión
  `catalog_price_no_overlap_exclusion` usa `gist` sobre la clave y `tstzrange(valid_from,
  valid_to)`. Necesita la extensión `btree_gist`, que la migración `0008` instala con
  `CREATE EXTENSION IF NOT EXISTS` (es una extensión de confianza: no hace falta ser
  superusuario, y repetir la migración no cambia nada). El rango es semiabierto, así que dos
  precios que se tocan —`[a, b)` y `[b, c)`— no se solapan y los dos se aceptan; uno sin
  `valid_to` se solapa con todo lo que empiece después. Una variante ausente se pliega a un uuid
  fijo con `coalesce`, porque `null` nunca es igual a `null` en un índice: sin ese pliegue dos
  precios de producto podrían solaparse. Con dos escrituras simultáneas gana una y la otra
  recibe `23P01`, que la API traduce a 409 `overlappingPrice`.
- **Historia.** Un precio nunca se borra ni cambia de monto. Fijar uno nuevo desde un instante
  cierra el precio abierto de la misma clave en ese instante y inserta el nuevo en una
  transacción; fijar uno que empieza en el pasado es 400; repetir el monto abierto (con ceros de
  relleno incluidos, `10.00000000` frente a `10`) no escribe nada, ni fila ni auditoría. Un
  precio ya iniciado solo puede terminarse en un instante que no sea pasado, posterior a su
  inicio y una sola vez (cerrarlo dos veces es 409).
  *Límite honesto:* esto es una regla del caso de uso, no de la base. El rol `mipyme_app` tiene
  `UPDATE` sobre `catalog_price` (lo necesita para los bloqueos `FOR UPDATE` y para escribir
  `valid_to`) y no hay disparador que limite qué columnas cambian; no tiene `DELETE` ni
  `TRUNCATE`.
- **Resolución (API pública del módulo).** `resolveCatalogPrice` (exportada desde el `index.ts`
  del catálogo, para que el punto de venta la use dentro de su propia transacción) y
  `GET /api/v1/catalog/prices/resolve`: dado producto, variante opcional, unidad, moneda,
  instante (el reloj si falta) y lista opcional (la predeterminada si falta o es `null`),
  devuelve el precio de la variante vigente; si no hay, el del producto; si no, `price: null` con
  200. Listas, productos y variantes inactivos no resuelven nada, y los ids desconocidos o de
  otro negocio, o una variante que no es de ese producto, también responden `price: null` con
  200: la pregunta es «¿qué precio aplica?» y «ninguno» es una respuesta completa.
- **Permiso `managePrices`: solo el propietario.** Es una suposición del documento ODD, no una
  petición del usuario; cambiarla es una fila de la tabla única de
  [0007](0007-permisos.md) y su prueba. Leer listas y precios exige `viewCatalog` (los cuatro
  roles). Un id de otro negocio responde 404; sin sesión 401; sin permiso 403 sin cambiar nada.
- **Auditoría.** Siete eventos nuevos (`price_list_created`, `price_list_renamed`,
  `price_list_default_changed`, `price_list_deactivated`, `price_list_reactivated`,
  `price_set`, `price_ended`), escritos en la misma transacción y con quién, cuándo y los
  valores anterior y nuevo (monto y moneda en los precios). La tabla sigue siendo append-only.
  Repetir el estado guardado (mismo nombre, mismas banderas) no escribe auditoría.
- **Privilegios del rol de la aplicación.** La migración `0008` no concede nada: es el mapa
  `APPLICATION_ROLE_PRIVILEGES` de `apps/api/src/platform/database/application-role.ts` el que
  declara `SELECT`, `INSERT` y `UPDATE` sobre `catalog_price_list` y sobre `catalog_price`, y
  `SELECT` e `INSERT` sobre `catalog_audit_log`; `migrate` lo reaplica en cada despliegue y
  revoca antes de conceder. Sobre `catalog_price` el `UPDATE` existe por los bloqueos
  `FOR UPDATE` del caso de uso y por una sola escritura que cambia una columna: terminar un
  precio escribe `valid_to`; el monto nunca se actualiza en su lugar, y el mapa no tiene
  `DELETE` ni `TRUNCATE` en ninguna de las tres tablas.
- **Orden de bloqueo de `price.service.ts`.** Es lo que hace que dos escrituras se serialicen
  en vez de provocar un interbloqueo, y se suma al de [0013](0013-catalogo-nucleo.md) y
  [0014](0014-catalogo-variantes-combos.md):
  1. fila del usuario que actúa (`FOR UPDATE`, la mantiene toda la unidad de trabajo);
  2. fila de la lista de precios;
  3. fila del producto con `FOR SHARE`;
  4. fila de la variante con `FOR SHARE`;
  5. filas de las unidades con `FOR SHARE`, en `id` ascendente;
  6. filas de precio (`set` bloquea el precio abierto de su clave; `end`, el que cierra).

  Terminar un precio toma solo el actor y la fila del precio: no referencia lista, producto,
  variante ni unidad, así que nunca espera detrás de un `set`. Las operaciones sobre listas
  toman el actor, un candado consultivo del negocio (solo al crear, porque un negocio vacío no
  tiene fila que bloquear) y luego todas las listas en `id` ascendente.

## Rutas nuevas (prefijo `/api/v1/catalog`)

| Ruta | Permiso |
|---|---|
| `GET price-lists`, `GET price-lists/:id`, `GET prices`, `GET prices/:id`, `GET prices/resolve` | `viewCatalog` |
| `POST price-lists`, `PATCH price-lists/:id`, `POST price-lists/:id/default`, `POST price-lists/:id/deactivate`, `POST price-lists/:id/reactivate`, `POST prices`, `POST prices/:id/end` | `managePrices` |

`prices/resolve` se declara antes que `prices/:priceId`; si no, `resolve` se leería como un id.
`GET prices` exige `priceListId` en la consulta; la lista solo es opcional al resolver, que es
donde falta significa «la predeterminada».

## Consecuencias

- La migración `0008` es aditiva, trae la extensión `btree_gist` y extiende los CHECK de eventos
  y de tipo de la auditoría; se aplica sobre bases con datos de C2 y una segunda corrida de
  `migrate` la salta por el diario de drizzle.
- La restricción de exclusión está escrita a mano y **no aparece en la instantánea de drizzle**
  (`apps/api/drizzle/meta/0008_snapshot.json`): un cambio posterior de la clave del precio (por
  ejemplo, una columna nueva en la clave) tiene que editar la restricción a mano en su migración,
  porque `drizzle-kit` no genera `EXCLUDE`.
- El punto de venta (fase posterior) debe usar `resolveCatalogPrice` sobre su propia unidad de
  trabajo y no leer `catalog_price` directamente.
- Inventario (I1) no toca los precios: sus tablas, bloqueos y documentos quedan aparte y el
  catálogo solo le presta la resolución de S38 cuando la venta la necesite.
- Pendiente: inventario (I1, I2) y las pantallas, después de las maquetas.

## Límites conocidos

- **Una sola instalación por base de datos.** `business` permite una sola empresa por
  instalación (`business_single_install_check` e `install_key`); las llaves compuestas y
  `business_id` son la defensa en profundidad del modelo, no multiinquilino en una misma base.
- **Sin conversión de moneda, por diseño (S4).** Cada precio es explícito en su moneda; no hay
  tasa de cambio ni precio derivado de otro, así que dos monedas son dos precios y una venta
  resuelve la que pide.
