# Plan de producto y arquitectura (borrador para aprobar)

Fuente de las reglas: [investigacion-cuba.md](investigacion-cuba.md).

## 0. Objetivo

Proyecto de portafolio de un estudiante que resuelve un problema real. Por eso manda esta regla: **una versión pequeña, terminada y demostrable vale más que un ERP a medias.**

- **Problema de la v1:** saber qué se vendió, cuánto queda, cuánto dinero debe haber en caja en cada moneda y cuánto se ganó, aun sin internet.
- **Alcance de la v1:** fases 0 a 2 más un tablero básico (ventas, margen, stock bajo y cierre de caja). Las fases 3 a 6 son la hoja de ruta.
- **Demostrable:** instalable en local con Docker Compose y publicable como demo en línea con datos ficticios.
- **Lo que debe lucir:** concurrencia de stock probada, idempotencia offline, dinero multimoneda, arquitectura verificada en CI.
- **Validación real:** si es posible, mostrar maquetas y la v1 a alguien que lleve un negocio en Cuba.
- **Aviso:** no es un sistema fiscal certificado; las reglas legales no están validadas por un contador.

## 1. Principios que salen de la investigación

1. **La ley es configuración con vigencia.** Tasas, topes, plazos y porcentajes de divisas son datos con `valid_from` / `valid_to` y norma de respaldo. Cada documento guarda la regla que usó; cambiar una tasa no reescribe el pasado.
2. **Multimoneda desde el primer día.** CUP, USD, EUR, MLC y las que se agreguen. Cada movimiento guarda moneda, monto, tasa y origen de la tasa. Los saldos no se mezclan entre monedas.
3. **Funciona sin luz estable ni internet.** Vender nunca depende de la nube.
4. **Nada se borra.** Se anula con un documento inverso y queda auditado.
5. **Vende de todo.** El producto es genérico y se activan capacidades por producto: unidades y conversiones (caja, unidad, libra, kg), variantes, venta por peso, lote y vencimiento, número de serie o IMEI, combos y servicios.

## 2. Módulos

| Fase | Módulo | Contenido |
|---|---|---|
| 0 | Fundación | Monorepo, Docker Compose, CI, reglas de fronteras, sistema de diseño |
| 1 | Identidad | Empresa, sucursales, usuarios, roles y permisos, auditoría, respaldos |
| 1 | Catálogo | Productos, categorías, unidades, códigos de barras, listas de precios |
| 1 | Inventario | Varios almacenes, kardex, costo, transferencias, conteos físicos, mermas, lotes |
| 2 | Caja y POS | Turnos, pagos mixtos y multimoneda, efectivo por denominación, QR y transferencia con referencia, devoluciones, cierre y arqueo, impresión térmica, modo offline |
| 2 | Compras | Proveedores, órdenes, informes de recepción, costos de importación prorrateados, cuentas por pagar |
| 3 | Clientes y facturación | Clientes, contratos, facturas con folio por serie, anulaciones, cuentas por cobrar |
| 3 | Tesorería | Cajas, caja chica, cuentas fiscales en CUP y divisas, depósitos, conciliación, tasas |
| 3 | Precios | Fichas de costos y gastos, márgenes, topes vigentes, historial de precios |
| 4 | Personal y nómina | Trabajadores, contratos, asistencia, pagos, retenciones y aportes |
| 4 | Activos fijos | Alta, depreciación, baja, responsables |
| 5 | Contabilidad | Nomenclador configurable, asientos automáticos, mayor, cierres, estados financieros |
| 5 | Fiscal y cumplimiento | Cálculo de tributos, calendario con alertas, anexos exportables, licencias y vencimientos, expediente de inspección |
| 6 | Dirección | Tableros por rol, márgenes reales, rotación, flujo de caja, exportación a PDF, Excel y CSV, avisos |

| 7 | Tienda virtual (más adelante) | Catálogo público, disponibilidad, pedidos y reservas de stock, entrega o recogida |

La tienda virtual necesita un servidor accesible desde internet; con instalación local habrá que decidir entre sincronizar o exponer el servidor. Se decide en su fase. Desde la v1: el catálogo y el stock solo se usan por la API pública de su módulo, y los eventos salen por un outbox.

Los módulos de fases 4 y 5 dependen de lo pendiente en la sección 7 de la investigación. Desde la fase 1 se emiten eventos de negocio para que la contabilidad se conecte después sin reescribir ventas ni inventario.

## 3. Arquitectura

Monolito modular hexagonal, no microservicios. Reglas: skill `architecture-scaling` v1.1 y su referencia `typescript-nestjs.md`.

```
mipyme-os/
  apps/api/src/{kernel,platform,modules/<feature>/{domain,application,infrastructure,interface}}
  apps/web/src/{app,features/<name>,shared}
  packages/contracts/     # API types shared by api and web
  docs/  odd/
```

- Venta, salida de stock y movimiento de caja ocurren en una sola transacción.
- El stock se protege con bloqueos y restricciones en PostgreSQL, con pruebas de concurrencia.
- Cada operación offline lleva `client_op_id` y el servidor la deduplica.
- Todos los datos cuelgan de `business_id`, aun con una sola empresa instalada.

## 4. Dependencias propuestas

Las versiones se verifican en la fase 0 antes de instalar.

| Necesidad | Propuesta | Motivo |
|---|---|---|
| Datos | PostgreSQL + Prisma o Drizzle (decidir en fase 0 con una prueba de bloqueos y transacciones) | El kardex exige `SELECT ... FOR UPDATE` |
| Dinero | decimal.js y columnas `numeric` | Nunca `number` para dinero |
| Fronteras | dependency-cruiser | La arquitectura se cumple en CI |
| Colas | pg-boss | Evita sumar Redis a la instalación local |
| Web | Vite, React, TanStack Query y Table, React Hook Form, Zod | |
| UI | Tailwind y shadcn/ui (Radix) | Accesible y el código queda en el proyecto |
| Offline | vite-plugin-pwa y Dexie (IndexedDB) | |
| Pruebas | Jest o Vitest, Testcontainers, Playwright | |

Redis y MinIO salen del plan inicial: cada servicio extra pesa en un equipo local con apagones.

## 5. Diseño

Referencias: [UI de POS (Shopify)](https://www.shopify.com/blog/pos-ui), [diseño de tableros ERP (UXmatters)](https://uxmatters.com/mt/archives/2025/02/designing-the-erp-dashboard-user-experience.php), [shadcn/ui](https://ui.shadcn.com). Lo que sigue es una propuesta propia; se valida con maquetas antes de programar pantallas.

- **Inicio según el rol.** El cajero entra a vender, el almacenero a recepciones y conteos, el dueño al resumen.
- **Menú por trabajo, no por tabla:** Inicio · Vender · Inventario · Compras · Clientes · Dinero · Personal · Contabilidad y fisco · Reportes · Ajustes. Cada rol ve solo lo suyo.
- **POS a pantalla completa:** buscador y lector de códigos siempre activos, favoritos, carrito fijo, botón Cobrar grande, atajos de teclado y uso táctil.
- **Primero lo que requiere acción:** stock bajo, vencimientos, deudas, impuestos por pagar y caja sin cerrar.
- **Estado de conexión siempre visible:** en línea, sin conexión y operaciones pendientes.
- **Equipos modestos:** objetivos táctiles de 44 px o más, carga ligera, tablas que pasan a tarjetas en el móvil, tema claro y oscuro.
- **Búsqueda global** con Ctrl+K, asistentes paso a paso y textos en español sin jerga.

## 6. Riesgos

| Riesgo | Respuesta |
|---|---|
| Alcance de ERP completo | Fases entregables; cada una sirve sola |
| Normas que cambian o mal verificadas | Reglas con vigencia; validación con un contador |
| Apagones y pérdida de equipo | Operación local, escritura transaccional, respaldos automáticos fuera del equipo |
| Acceso desde Cuba a proveedores de nube y servicios | Verificar cada proveedor antes de depender de él |
