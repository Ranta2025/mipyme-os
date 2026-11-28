# 0001 — Persistencia: Drizzle ORM sobre `pg`

- **Estado:** aceptada
- **Fecha:** 2026-11-28
- **Contexto de la tarea:** fase 0, paso 4 (`odd/tasks/mipyme-os-foundation.md`, T4)

## Decisión

PostgreSQL 18 con **Drizzle ORM 0.45.4** y el driver **`pg` 8.23.1**, versiones
exactas en `apps/api/package.json`. Las migraciones se generan con
`drizzle-kit@0.31.11` (se instala cuando exista la primera tabla, en la fase 1).

El acceso a datos queda detrás de un puerto del kernel, `UnitOfWork`, con un
adaptador de PostgreSQL que guarda la transacción en un contexto asíncrono. Ni el
dominio ni los casos de uso mencionan un cliente, un driver ni un tipo del ORM.

## Criterios y por qué

La aplicación vive de tres cosas que el ORM no puede esconder:

1. **Bloqueos de fila.** El kardex y la caja se protegen con `SELECT ... FOR UPDATE`;
   si el ORM no lo tiene, se escribe SQL a mano en el camino caliente.
2. **Transacción única.** Venta, salida de stock y movimiento de caja son una sola
   unidad atómica, y el mismo `run()` se usa dentro de otro sin abrir una segunda
   conexión.
3. **Dinero exacto.** Columnas `numeric` y ningún `number` de JavaScript en el
   camino. Un sigma mal redondeado es un problema contable, no un detalle.

El resto de criterios son coste de instalación (equipo de 6 GB), flujo de
migraciones y fidelidad de los errores de PostgreSQL para mapearlos a errores de
dominio.

## Método

- PostgreSQL real: contenedor `postgres:18-alpine`, PostgreSQL 18.7, puerto 55433.
- Node 26.13.1. Versiones confirmadas con `npm view` antes de instalar y fijadas
  exactas; las dos pruebas se ejecutaron sobre la misma base y el mismo esquema de
  tabla (`numeric(24,8)`).
- Prisma se probó en su versión estable **7.10.1**. `npm view prisma dist-tags`
  devuelve `latest: 8.0.0-rc.36` mientras `@prisma/client` publica
  `latest: 7.10.1`: el canal `latest` de Prisma está en release candidate, así que
  instalar «la última» no es una opción.
- Los scripts de la prueba se escribieron fuera del repositorio y se borraron al
  terminar; nada de la prueba quedó en el árbol.

## Medidas

| Criterio | Drizzle 0.45.4 + `pg` | Prisma 7.10.1 + `@prisma/adapter-pg` |
|---|---|---|
| Instalación | 15 paquetes, 7,2 s, `node_modules` 18 MB (63 MB con `drizzle-kit`) | 330 MB (`@prisma` 167 MB), 460 s de reloj en la primera instalación |
| Dependencia del driver | `pg` directo | Prisma 7 **obliga** a un adaptador (`@prisma/adapter-pg` + `pg`): no ahorra el driver |
| `SELECT ... FOR UPDATE` | API del constructor de consultas: `.for('update')` | Solo SQL crudo (`$queryRawUnsafe`); el DSL no lo expone |
| Espera del bloqueo | Espera 250 ms y lee el valor confirmado por la otra transacción | Igual: 252 ms y lee el valor confirmado |
| `lock_timeout` (150 ms) | Falla a los 162 ms con SQLSTATE **`55P03`** en `error.cause.code` | Falla a los 254 ms como **`P2010`**; el `55P03` está enterrado en `error.meta.driverAdapterError.cause.originalCode` |
| Violación de restricción | `error.cause.code === '23505'` | También `P2010` (mismo envoltorio) |
| Rollback por excepción | 0 filas, error propagado | 0 filas, error propagado |
| `rollback()` explícito | `TransactionRollbackError` que el envoltorio consume, 0 filas | No hay equivalente sin lanzar |
| `run()` anidado (contexto asíncrono) | Mismo `txid_current()` y mismo `pg_backend_pid()`; termina con un pool de **una** conexión | Funciona con el mismo truco de `AsyncLocalStorage`, pero el anidamiento **nativo** (`$transaction` dentro de `$transaction`) abre una segunda conexión |
| Atomicidad del anidamiento nativo | No aplica: no se usa | **Rota**: con un pool de 4, la transacción interna confirmó sola y **sobrevivió** al rollback de la externa (fila `note = 'inner committed alone'` persistida); con un pool de 1 falla con `P2028` |
| Migraciones | `drizzle-kit generate` en 1,34 s **sin base de datos**, SQL plano versionado en el repo (`0000_*.sql` + diario); `drizzle-kit migrate` en 1,47 s, control en `drizzle.__drizzle_migrations` | `prisma migrate dev` en 2,65 s, **necesita una base sombra** (permiso `CREATE DATABASE`), dialecto propio y `@map` para tablas en `snake_case`; control en `_prisma_migrations` |
| Generación de código | Ninguna: el esquema es TypeScript | `prisma generate` en 2,2 s escribe ~176 KB de cliente en TypeScript; hay que regenerar en cada build y en CI |
| `numeric(24,8)` de ida y vuelta | Devuelve **string** exacto (`1234567890123456.12345678`); `sum()` también string | Devuelve objeto `Decimal2`; `toString()` exacto; `sum()` también `Decimal2` |
| Memoria del proceso cliente | 293 MB RSS en la prueba | 122 MB RSS en la prueba |

Nota de dinero medida en las dos: `numeric(24,8)` no cabe en el `number` de
JavaScript (`Number('1234567890123456.12345678')` da `1234567890123456`), y
`decimal.js` con su precisión por defecto (20 dígitos significativos) **también
pierde dígitos** con ese valor (`1234567890123456.12350000`). Con
`Decimal.set({ precision: 40 })` el resultado es exacto. Eso es una consecuencia
para el tipo `Money`, no para el ORM.

## Ganador y motivo

Gana **Drizzle**, en este orden:

1. **`FOR UPDATE` y códigos de error de primera clase.** El diseño de stock y caja
   se apoya en bloqueos de fila y en distinguir «conflicto de unicidad» (`23505`),
   «bloqueo no disponible» (`55P03`) y «saldo insuficiente» (dominio). Con Drizzle
   el SQLSTATE llega en `error.cause.code`; con Prisma todo se convierte en `P2010`
   y el código real queda en un objeto interno del adaptador.
2. **Atomicidad sin trampas.** El anidamiento nativo de Prisma confirma solo la
   transacción interna y deja datos a medias, que es exactamente el fallo que la
   arquitectura quiere impedir. Drizzle no ofrece un anidamiento «mágico»: la
   unidad se propaga por contexto asíncrono desde el adaptador y punto.
3. **SQL propio y migraciones revisables.** El proyecto necesita SQL que ningún
   DSL cubre bien (bloqueos, índices parciales, restricciones `check`). Con Drizzle
   el esquema es TypeScript y las migraciones son archivos `.sql` en el repo, sin
   base sombra ni generación de cliente. Prisma obliga a dialecto propio, `@map`
   para `snake_case` y un paso de `generate` en cada build.
4. **Coste en el equipo de 6 GB.** 63 MB y una instalación de un minuto frente a
   330 MB y ocho minutos, más regenerar el cliente en CI.
5. **Riesgo de versiones.** El canal `latest` de Prisma está en release candidate y
   los dos paquetes que deben ir en pareja publican versiones mayores distintas.

Lo que se pierde y se asume: Drizzle no genera tipos para SQL crudo (el SQL crudo
se revisa a mano y se cubre con pruebas de integración), su herramienta de
migraciones es más joven que Prisma Migrate y no hay un objeto decimal propio (se
usa `decimal.js`, que ya estaba en la API). Prisma tenía a favor el DSL único para
tipos y migraciones y su tipo `Decimal`; no compensa los puntos 1 y 2.

**Descartado:** Prisma (motivos arriba). **Descartado:** `pg` sin ORM; el esquema
tipado y la generación de migraciones ahorran más de lo que cuesta la dependencia.

## Consecuencias

- **Puerto en el kernel.** `apps/api/src/kernel/unit-of-work.ts` define
  `run(work: () => Promise<T>): Promise<T>`. El contrato está probado con un falso
  en memoria (`kernel/testing/in-memory-unit-of-work.test-support.ts`) y contra
  PostgreSQL (`platform/database/postgres-unit-of-work.int.spec.ts`): confirmar,
  deshacer, anidar en la unidad ambiente y no dejar contexto tras un fallo.
- **Adaptador.** `platform/database/postgres-unit-of-work.ts` guarda la
  transacción de Drizzle en un `AsyncLocalStorage`. Un `run()` anidado se une a la
  transacción ambiente; no hay punto de guardado, así que un fallo interno tumba la
  unidad completa (una venta no se puede «medio confirmar»).
- **Repositorios.** Viven en `modules/<funcionalidad>/infrastructure/` y usan
  `PostgresUnitOfWork.currentTransaction()`. Es el único lugar donde aparece un
  tipo de Drizzle; `domain/` y `application/` solo ven el puerto. La regla
  `no-framework-in-core` de `.dependency-cruiser.cjs` ya prohíbe `drizzle-orm` y
  `pg` en `kernel/`, `domain/` y `application/`.
- **Dinero.** Columnas `numeric(precision, 8)`; los valores viajan como `string` y
  se operan con `decimal.js` configurado con `precision: 40` (el valor por defecto
  de 20 pierde dígitos con `numeric(24,8)`). Nunca `number`.
- **Errores.** Los adaptadores leen `error.cause.code` y lo traducen a errores de
  dominio; `55P03` significa «reintentar» y `23505` «conflicto».
- **Migraciones.** `drizzle-kit generate` produce SQL plano que se revisa y se
  versiona; `drizzle-kit migrate` lo aplica en el arranque del entorno o en CI.
  Ambas versiones quedan fijadas exactas cuando entre la primera tabla.
- **Outbox (decisión para las fases siguientes).** Un evento de negocio
  (notificación, sincronización con la tienda virtual) se escribe como fila de una
  tabla `outbox_event` **dentro del mismo `unitOfWork.run()`** que el cambio de
  negocio, con el mismo `business_id` y un id de evento; un despachador posterior
  (pg-boss, sin Redis) entrega al menos una vez y el consumidor deduplica por id de
  evento. Se decide ahora porque la unidad de trabajo es lo que hace atómico el
  «cambio + evento»; la tabla y el despachador llegan con la primera funcionalidad
  que emita eventos. Nada de publicar a una cola desde el caso de uso: si la
  transacción se deshace, el evento se deshace con ella.
- **Pruebas de integración.** `npm run test:integration` ejecuta
  `apps/api/src/**/*.int.spec.ts` contra un PostgreSQL real, cada corrida en su
  propio esquema desechable, en serie (`maxWorkers: 1`). `npm test` sigue sin
  necesitar base de datos.
- **Revisión.** Si en una fase posterior el esquema tipado de Prisma o su DSL
  resultan imprescindibles, esta decisión se revisa con medidas nuevas, no por
  preferencia.

## Reproducir la prueba

```bash
docker run -d --name mipyme-phase0-spike -p 55433:5432 \
  -e POSTGRES_PASSWORD=mipyme -e POSTGRES_USER=mipyme -e POSTGRES_DB=mipyme \
  postgres:18-alpine
# ... pruebas contra postgres://mipyme:mipyme@127.0.0.1:55433/mipyme ...
docker rm -f mipyme-phase0-spike
```

Las credenciales son las mismas por defecto de `compose.yaml`: es una base
desechable local, no un secreto.
