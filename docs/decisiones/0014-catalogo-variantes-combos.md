# 0014 — Catálogo: variantes, servicios y combos

- **Estado:** aceptada
- **Fecha:** 2026-12-03
- **Contexto de la tarea:** fase 1, bloque C2 (`odd/tasks/catalog.md`, S14 y S29-S34)

## Decisión

- **Tipos de producto.** `stockable`, `service` y `combo`. El tipo se elige al crear y no
  cambia (editarlo responde 409). `service` y `combo` no llevan stock ni seguimiento por lote
  o serie: su modo de seguimiento es siempre `none`.
- **Variantes.** Solo un producto `stockable` tiene variantes. Cada variante tiene SKU propio,
  nombre y de 1 a 5 atributos (por ejemplo talla y color). La combinación de atributos es única
  por producto sin importar mayúsculas ni el orden de las claves. Nunca se borran: se
  desactivan y reactivan.
- **Un solo espacio de SKU.** El SKU de una variante no puede coincidir con el de un producto ni
  con el de otra variante. Lo garantiza la base con un disparador que toma un candado
  consultivo por negocio y SKU, así que dos altas simultáneas dejan una sola ganadora (409).
- **Códigos de barras.** Un código puede nombrar una variante. Si el producto tiene variantes
  el código debe nombrar una; si no las tiene, no puede. La consulta por código devuelve
  producto, variante y unidad. Crear un código toma el producto con `FOR SHARE` y crear la
  primera variante lo toma con `FOR UPDATE`, de modo que nunca queda un producto con variantes
  y un código sin variante.
- **Combos.** Una lista de 1 a 50 componentes, cada uno un producto `stockable` o `service`
  (con su variante si el producto las tiene) y una cantidad positiva en la unidad base del
  componente (decimal solo si se vende por peso). No se anidan, no se contienen a sí mismos y
  no repiten el par producto-variante. La lista se **reemplaza completa** en una transacción y
  deja una sola fila de auditoría (`combo_components_replaced`) con la lista anterior y la
  nueva; repetir la misma lista no escribe nada. Pedir o cambiar componentes de un producto que
  no es combo responde 409.
- **Excepción de privilegios.** `catalog_combo_component` es la única tabla del catálogo donde el
  rol `mipyme_app` puede hacer DELETE, porque los componentes se reemplazan como lista; el
  resto sigue sin DELETE ni TRUNCATE, y la auditoría sigue siendo solo SELECT e INSERT.
- **Orden de bloqueo.** Fila del usuario que actúa, luego fila del producto, luego filas de
  unidades y variantes, siempre por `id` ascendente dentro de cada clase. Un combo toma su fila
  con `FOR UPDATE`, los productos componentes con `FOR SHARE` y luego las variantes con
  `FOR SHARE`.

## Rutas nuevas (prefijo `/api/v1/catalog`)

| Ruta | Permiso |
|---|---|
| `GET products/:id/variants`, `GET variants/:id`, `GET products/:id/combo` | `viewCatalog` |
| `POST products/:id/variants`, `PATCH variants/:id`, `POST variants/:id/deactivate`, `POST variants/:id/reactivate`, `PUT products/:id/combo` | `manageCatalog` |

## Consecuencias

- La migración `0007` extiende los CHECK de tipo y de eventos de auditoría, agrega
  `catalog_variant`, `catalog_combo_component` y `catalog_barcode.variant_id`, y se aplica sobre
  bases con datos de C1.
- Inventario (I1) debe impedir cambiar la unidad base de un producto cuando exista stock.
- Pendiente: listas de precios (C3), inventario (I1, I2) y las pantallas, después de las maquetas.
