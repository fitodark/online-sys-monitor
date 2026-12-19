---
description: Esquema Drizzle, migraciones y acceso a Postgres
paths:
  - "src/server/db/**"
  - "src/server/migrate.ts"
  - "drizzle/**"
  - "drizzle.config.ts"
---

# Base de datos

- Todas las tablas viven en el esquema `msl` (`pgSchema("msl")`). Nunca en `public`.
- `src/server/db/schema.ts` no tiene importaciones relativas (drizzle-kit lo carga solo).
- Condiciones SQL de CHECK e índices parciales con nombres de columna sin calificar: ``sql`deleted_at is null` ``.
- Cambio de esquema = editar `schema.ts` → `pnpm db:generate` → revisar el SQL emitido (el archivo más nuevo en `drizzle/`) → `pnpm db:migrate` → `pnpm db:check`.
- Nunca editar a mano una migración ya aplicada ni inventar su nombre; drizzle-kit lo elige. Única excepción documentada: la reescritura `CREATE SCHEMA "msl";` → `CREATE SCHEMA IF NOT EXISTS "msl";` del paso 2, antes de aplicarla.
- Migraciones: paso explícito de despliegue (`node dist/server/migrate.js`), nunca al arrancar la app.
- Cambios en producción: expandir y luego contraer; nunca una migración destructiva en el mismo despliegue que el código que la necesita.
- `checks` y `audit_events` son solo-inserción. `systems` se borra lógicamente (`deleted_at`); toda consulta filtra `deleted_at is null`.
- Escritura de un chequeo: insertar `checks` + actualizar `systems` + abrir/cerrar `incidents` en UNA transacción (`recordCheck`).
