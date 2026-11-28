# MiPyME OS — Gestión integral para empresas privadas cubanas

## Visión
Aplicación para gestionar una MiPyME o empresa privada cubana que vende cualquier
tipo de producto: inventario con kardex, POS que sigue vendiendo sin internet,
compras, clientes y proveedores, tesorería multimoneda, nómina, activos,
contabilidad, cumplimiento fiscal y tableros por rol.

## Stack
- Backend: NestJS + TypeScript
- Frontend: React + TypeScript + Vite, instalable como PWA
- Base de datos: PostgreSQL
- Infra local: Docker Compose
- Resto de dependencias: ver [docs/plan.md](docs/plan.md)

## Documentación
- [Investigación: registros y obligaciones en Cuba](docs/investigacion-cuba.md)
- [Plan: módulos, arquitectura y diseño](docs/plan.md)
- [Especificación y tareas](odd/tasks/mipyme-os-foundation.md)

## Arquitectura
Monolito modular hexagonal, organizado por funcionalidad.

## Reglas de negocio clave
- Todo cuelga de `business_id`.
- Stock nunca negativo sin permiso explícito del rol dueño (configurable).
- Toda salida de stock referencia un documento (venta, ajuste o transferencia).
- Cada venta offline genera `client_op_id`; el servidor lo deduplica.
- Anular no borra: crea un movimiento inverso auditable.
- Cierre de caja diario obligatorio antes de vender al día siguiente (configurable).
- Solo un rol autorizado edita precios; queda registrado quién y cuánto.
- Tasas, topes y demás reglas legales son configuración con fecha de vigencia.

## Alcance
Proyecto de portafolio. Primera versión: inventario, caja y POS offline multimoneda, compras y tablero básico.
No es un sistema fiscal certificado.

## Estado actual
Planificación. Todavía no hay código.
