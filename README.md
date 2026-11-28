# MiPyME OS — Gestión integral para empresas privadas cubanas

## Visión
Aplicación para gestionar una MiPyME o empresa privada cubana que vende cualquier
tipo de producto: inventario con kardex, POS que sigue vendiendo sin internet,
compras, clientes y proveedores, tesorería multimoneda, nómina, activos,
contabilidad, cumplimiento fiscal y tableros por rol.

## Stack
- Backend: NestJS 12 + TypeScript (Node 26 LTS)
- Frontend: React 19 + TypeScript + Vite 8, Tailwind CSS 4
- Base de datos: PostgreSQL 18 en Docker Compose
- Monorepo: npm workspaces
- Resto de dependencias: ver [docs/plan.md](docs/plan.md)

## Documentación
- [Investigación: registros y obligaciones en Cuba](docs/investigacion-cuba.md)
- [Plan: módulos, arquitectura y diseño](docs/plan.md)
- [Especificación y tareas](odd/tasks/mipyme-os-foundation.md)
- [Decisiones técnicas](docs/decisiones/README.md)

## Arquitectura
Monolito modular hexagonal, organizado por funcionalidad.

```
mipyme-os/
  apps/api/           NestJS: kernel, platform y modules/<funcionalidad>
  apps/web/           React: app, features/<funcionalidad> y shared
  packages/contracts/ Tipos de la API compartidos por api y web
  docs/  odd/         Documentación y especificación
```

## Desarrollo local
Requisitos: Node 26 LTS (ver `.nvmrc`) y Docker.

```bash
npm ci                  # dependencias de todos los paquetes
docker compose up -d    # PostgreSQL local
cp .env.example .env    # variables locales
npm run dev:api         # API en http://localhost:3000/api
npm run dev:web         # panel en http://localhost:5173
```

## Comandos
| Comando | Qué hace |
|---|---|
| `npm run lint` | ESLint (flat config) en todo el monorepo |
| `npm run typecheck` | TypeScript estricto en todos los paquetes |
| `npm test` | Pruebas unitarias con Vitest |
| `npm run test:integration` | Pruebas de integración (todavía no hay) |
| `npm run build` | Compila contracts, API y panel |
| `npm run check:arch` | Reglas de fronteras con dependency-cruiser |
| `npm run format` | Formatea con Prettier |

## Reglas de negocio clave
- Todo cuelga de `business_id`.
- Stock nunca negativo sin permiso explícito del rol dueño (configurable).
- Toda salida de stock referencia un documento (venta, ajuste o transferencia).
- Cada venta offline genera `client_op_id`; el servidor la deduplica.
- Anular no borra: crea un movimiento inverso auditable.
- Cierre de caja diario obligatorio antes de vender al día siguiente (configurable).
- Solo un rol autorizado edita precios; queda registrado quién y cuánto.
- Tasas, topes y demás reglas legales son configuración con fecha de vigencia.

## Alcance
Proyecto de portafolio. Primera versión: inventario, caja y POS offline multimoneda, compras y tablero básico.
No es un sistema fiscal certificado.

## Estado actual
Fase 0: monorepo, Compose, CI y reglas de fronteras listos. La API y el panel
arrancan con una pantalla de relleno; los módulos siguen en [docs/plan.md](docs/plan.md).
