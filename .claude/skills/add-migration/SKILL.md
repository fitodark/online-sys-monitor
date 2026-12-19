---

name: add-migration
description: Cambiar el esquema de base de datos del MSL (nueva columna, tabla o índice en el esquema msl). Úsalo cuando alguien pida "agregar un campo", "nueva tabla", "cambiar el esquema" o "crear una migración".
---

# Agregar una migración

## Cuándo usarlo

- Cualquier cambio en `src/server/db/schema.ts`.

## Pasos

1. `pnpm db:up`
2. Edita `src/server/db/schema.ts` (esquema `msl`, condiciones SQL sin calificar).
3. `pnpm db:generate` — drizzle-kit escribe un SQL nuevo en `drizzle/` con el nombre que él elige.
4. Lee el SQL más nuevo de `drizzle/`. Si agrega `NOT NULL` a una tabla con filas, primero agrega la columna nullable con backfill y en otra migración la restricción.
5. `pnpm db:migrate` y luego `pnpm db:check`.
6. `pnpm test` (global-setup recrea `msl_test` desde `drizzle/`).

## Verify

```bash
pnpm db:migrate   # expect: exit 0
pnpm db:check     # expect: exit 0, todas las tablas "ok"
pnpm test         # expect: exit 0, 0 failed
```

## Do not

- No inventes el nombre del archivo de migración ni edites una migración ya aplicada.
- No ejecutes migraciones al arrancar la app.
