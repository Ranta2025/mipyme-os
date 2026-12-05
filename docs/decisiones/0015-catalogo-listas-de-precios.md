# 0015 — Catálogo: listas de precios con vigencia y sin solapes

- **Estado:** aceptada
- **Fecha:** 2026-12-04
- **Contexto de la tarea:** fase 1, bloque C3 (`odd/tasks/catalog.md`, S15, S16 y S35-S40)

## Decisión

- **Listas.** Un negocio tiene listas con nombre («Minorista», «Mayorista»), únicas ignorando
  mayúsculas (409 junto a `name`, también con altas simultáneas). La primera lista que crea el
  negocio es la predeterminada; «hacer predeterminada» mueve la marca en una sola sentencia.
  Siempre hay exactamente una lista predeterminada activa en cuanto existe alguna: lo garantiza
  un índice único parcial y un CHECK (`not is_default or is_active`). La predeterminada no se
  desactiva y una inactiva no puede pasar a serlo (409). Nada se borra.
- **Precios.** Un precio es el monto de una clave (lista, producto, variante opcional, unidad,
  moneda) durante el rango semiabierto [`valid_from`, `valid_to`), con `valid_to` opcional. La
  moneda es una de las del kernel, sin conversión automática (S4). El monto es `numeric(24,8)`,
  nunca `number`, y no puede ser negativo. La unidad es la base del producto o una con
  conversión hacia ella. Un producto con variantes puede tener un precio de producto (vale para
  todas) y precios de variante (lo reemplazan); uno sin variantes no puede nombrar una.
- **Sin solapes, garantizado por PostgreSQL.** La restricción de exclusión
  `catalog_price_no_overlap_exclusion` usa `gist` sobre la clave y `tstzrange(valid_from,
  valid_to)`. Necesita la extensión `btree_gist`, que la migración `0008` instala con
  `CREATE EXTENSION IF NOT EXISTS` (es una extensión de confianza: no hace falta ser
  superusuario, y repetir la migración no cambia nada). Una variante ausente se pliega a un uuid
  fijo con `coalesce`, porque `null` nunca es igual a `null` en un índice: sin ese pliegue dos
  precios de producto podrían solaparse. Con dos escrituras simultáneas gana una y la otra
  recibe `23P01`, que la API traduce a 409 `overlappingPrice`.
- **Historia.** Un precio nunca se borra ni cambia de monto. Fijar uno nuevo desde un instante
  cierra el precio abierto de la misma clave en ese instante y inserta el nuevo en una
  transacción; fijar uno que empieza en el pasado es 400; repetir el monto abierto (con ceros de
  relleno incluidos) no escribe nada, ni auditoría. Un precio ya iniciado solo puede terminarse
  en un instante que no sea pasado.
  *Límite honesto:* esto es una regla del caso de uso, no de la base. El rol `mipyme_app` tiene
  `UPDATE` sobre `catalog_price` (lo necesita para escribir `valid_to`) y no hay disparador que
  limite qué columnas cambian; no tiene `DELETE` ni `TRUNCATE`.
- **Resolución (API pública del módulo).** `resolveCatalogPrice` (exportada desde el `index.ts`
  del catálogo, para que el punto de venta la use dentro de su propia transacción) y
  `GET /api/v1/catalog/prices/resolve`: dado producto, variante opcional, unidad, moneda,
  instante y lista opcional (la predeterminada si falta), devuelve el precio de la variante
  vigente; si no hay, el del producto; si no, `price: null` con 200. Listas, productos y
  variantes inactivos no resuelven nada.
- **Permiso `managePrices`: solo el propietario.** Es una suposición del documento ODD, no una
  petición del usuario; cambiarla es una fila de la tabla única de
  [0007](0007-permisos.md) y su prueba. Leer listas y precios exige `viewCatalog` (los cuatro
  roles). Un id de otro negocio responde 404; sin sesión 401; sin permiso 403 sin cambiar nada.
- **Auditoría.** Siete eventos nuevos (`price_list_created`, `price_list_renamed`,
  `price_list_default_changed`, `price_list_deactivated`, `price_list_reactivated`,
  `price_set`, `price_ended`), escritos en la misma transacción y con quién, cuándo y los
  valores anterior y nuevo (monto y moneda en los precios). La tabla sigue siendo append-only.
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

## Consecuencias

- La migración `0008` es aditiva, trae la extensión `btree_gist`, no da `DELETE` ni `TRUNCATE`
  al rol de la aplicación y se aplica dos veces sin error sobre bases con datos de C2.
- El punto de venta (fase posterior) debe usar `resolveCatalogPrice` sobre su propia unidad de
  trabajo y no leer `catalog_price` directamente.
- Pendiente: inventario (I1, I2) y las pantallas, después de las maquetas.
