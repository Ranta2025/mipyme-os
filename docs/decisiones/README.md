# Decisiones técnicas

Registro corto de las decisiones del proyecto. Una decisión por archivo, con la
alternativa descartada y la consecuencia conocida.

## Índice

- [0001 — Persistencia: Drizzle ORM sobre `pg`](0001-persistencia.md)
- 0002 — Vitest como único ejecutor de pruebas
- 0003 — TypeScript 6, no la última versión 7
- 0004 — `packages/contracts` se compila a `dist`
- [0005 — Entrega: Docker Compose de tres servicios](0005-entrega-docker.md)
- [0006 — Identidad: sesiones, guarda global y auditoría](0006-identidad-sesiones.md)
- [0007 — Permisos: matriz por rol, un solo propietario y endpoints cerrados por defecto](0007-permisos.md)
- [0008 — Base de datos: el propietario migra y la API entra con un rol limitado](0008-base-datos-dos-roles.md)
- [0009 — Ingreso: reservar, verificar fuera de toda unidad y acotar el hash](0009-ingreso-reserva-y-hash-acotado.md)
- [0010 — nginx: resolver propio y upstream en variable para seguir al `api` recreado](0010-nginx-upstream-recreado.md)
- [0011 — Sucursales y auditoría en pantalla: dos capacidades nuevas y reglas que decide la base](0011-sucursales-auditoria.md)
- [0012 — Respaldos: un contenedor que copia y se prueba solo, y una restauración que se hace a mano](0012-respaldos-restauracion.md)
- [0013 — Catálogo: un módulo que copia la vertical de Identidad y deja la puerta abierta al inventario](0013-catalogo-nucleo.md)
- [0014 — Catálogo: variantes, servicios y combos](0014-catalogo-variantes-combos.md)
- [0015 — Catálogo: listas de precios con vigencia y sin solapes](0015-catalogo-listas-de-precios.md)
- [0016 — Inventario: capas FIFO, kardex append-only y un catálogo que pregunta en vez de importar](0016-inventario-fifo-kardex.md)

## 0002 — Vitest como único ejecutor de pruebas

- **Decisión:** Vitest 5 para `apps/api` y `apps/web`; Jest no se instala.
- **Motivo:** el frontend ya usa Vite, así que Vitest comparte su transformación y
  su configuración; un solo ejecutor evita mantener dos toolchains en un equipo de
  6 GB de RAM. En la API se agrega `unplugin-swc` para conservar la metadata de
  decoradores de NestJS cuando lleguen las pruebas de integración.
- **Descartado:** Jest (por defecto en NestJS). Funciona, pero obliga a un segundo
  conjunto de configuración, transformadores y dependencias solo para el backend.
- **Consecuencia:** si en el futuro aparece una librería que solo se prueba con
  Jest, habrá que justificarlo aquí antes de sumar el segundo ejecutor.

## 0003 — TypeScript 6, no la última versión 7

- **Decisión:** TypeScript 6.0.3 en todo el monorepo.
- **Motivo:** `typescript-eslint` 8.74 declara compatibilidad `>=4.8.4 <6.1.0`.
  Instalar TypeScript 7 deja el lint tipado sin soporte.
- **Consecuencia:** al salir soporte para la 7 se sube la versión de TypeScript y
  de `typescript-eslint` en la misma tarea.

## 0004 — `packages/contracts` se compila a `dist`

- **Decisión:** los tipos compartidos se publican desde `dist` (con `.d.ts`) y no
  se consumen como fuente TypeScript.
- **Motivo:** `apps/api` compila con `tsc` y no puede emitir archivos fuera de su
  `rootDir`. Con `dist` ambos proyectos resuelven igual y `check:arch` ve el borde
  entre paquetes.
- **Consecuencia:** los comandos de raíz compilan `contracts` antes de `typecheck`,
  `test` y `build`; si se olvida, `tsc` falla con «Could not find a declaration file».
