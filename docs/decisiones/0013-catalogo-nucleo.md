# 0013 — Catálogo: un módulo que copia la vertical de Identidad y deja la puerta abierta al inventario

- **Estado:** aceptada
- **Fecha:** 2026-12-03
- **Contexto de la tarea:** fase 1, bloque C1 (`odd/tasks/catalog.md`, S7-S13)

## Decisión

El catálogo es un módulo propio (`apps/api/src/modules/catalog`) con las mismas capas que
Identidad: `domain`, `application` con puertos, `infrastructure` (cada sentencia llama a
`currentTransaction()`) e `interface`. Los demás módulos lo alcanzan solo por su `index.ts`.

- **Datos.** Categorías (árbol), unidades y conversiones, productos y códigos de barras.
  Todo cuelga de `business_id` con llaves compuestas, de modo que una fila nunca apunta a
  otro negocio; un id de otro negocio responde 404. SKU, código de barras y nombre de
  categoría entre hermanas son únicos ignorando mayúsculas, garantizado por la base: con
  creaciones simultáneas gana una y la otra recibe 409. Nada se borra: se desactiva.
- **Cantidades.** Los factores y cantidades son decimales exactos (`numeric`, cadenas en
  los DTO, nunca `number`). Un producto vendido por peso admite cantidad decimal; los demás,
  enteros. Una conversión en uso no se cambia: solo se agregan nuevas.
- **Puertas abiertas.** `tracking_mode` (`none`, `lot`, `serial`) existe desde ahora con
  valor `none`; el tipo de producto es `stockable` y su CHECK se extiende con una migración
  nueva cuando lleguen servicios, combos y variantes (C2).
- **Permisos.** `viewCatalog` (los cuatro roles) y `manageCatalog` (propietario y
  administrador) están en la tabla única de `packages/contracts` (ver
  [0007](0007-permisos.md)). La comprobación y el cambio corren en la misma transacción.
- **Auditoría.** `catalog_audit_log` es append-only (disparadores contra UPDATE, DELETE y
  TRUNCATE) y guarda quién, cuándo y los valores anterior y nuevo. El rol `mipyme_app`
  solo tiene SELECT e INSERT sobre ella.
- **Orden de bloqueo.** Mover una categoría toma **todas las categorías del negocio en
  orden ascendente de `id`** antes de recorrer el árbol; así dos movimientos que formarían
  un ciclo se serializan y el segundo es rechazado. Se respeta además el orden de 0007.

## Rutas (prefijo `/api/v1/catalog`)

| Ruta | Permiso |
|---|---|
| `GET categories`, `GET units`, `GET units/:id/conversions`, `GET products`, `GET products/:id`, `GET products/:id/barcodes`, `GET barcodes/lookup`, `GET barcodes/:id` | `viewCatalog` |
| `POST/PATCH` de categorías, unidades, conversiones, productos; `deactivate` y `reactivate`; `POST products/:id/barcodes`; `POST barcodes/:id/deactivate` | `manageCatalog` |

## Consecuencias

- La migración `0006` es aditiva y se aplica sobre bases con datos de Identidad.
- Inventario (I1) reutiliza `business_id`, las llaves compuestas y el orden de bloqueo.
- Pendiente fuera de C1: pantallas web (después de las maquetas), variantes, combos,
  servicios y listas de precios.
