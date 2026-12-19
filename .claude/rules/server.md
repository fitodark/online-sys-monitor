---

description: Convenciones del servidor Hono (API, SSE, sondeo, planificador)
paths:

- "src/server/**"

---

# Servidor

- Importaciones relativas SIEMPRE con extensión `.ts` (`./app.ts`). Sin alias. `tsc -p tsconfig.build.json` las reescribe a `.js`.
- Nada en `src/server/**` importa fuera de `src/server/` (rootDir del build). La versión se lee con `readFileSync(new URL("../../package.json", import.meta.url))`.
- Solo `index.ts`, `migrate.ts` y `cli/*.ts` llaman a `loadConfig()`. El resto recibe `config`, `db`, `publish`, `scheduler` por inyección (`AppDeps`).
- Toda entrada pasa por `zValidator` de `@hono/zod-validator`; un fallo responde 400 `VALIDATION_FAILED` con el envoltorio de error.
- Envoltorio de error único: `{ "error": { "code": "<CODE>", "message": "<texto>" } }`. Códigos: `VALIDATION_FAILED` 400, `UNAUTHENTICATED` 401, `INVALID_CREDENTIALS` 401, `FORBIDDEN` 403, `CSRF_REJECTED` 403, `NOT_FOUND` 404, `CONFLICT` 409, `UNSUPPORTED_MEDIA_TYPE` 415, `RATE_LIMITED` 429, `INTERNAL` 500.
- Cada ruta mutante: `requireSession` → `requireAction("<acción>")` → lógica → `writeAudit` en la MISMA transacción.
- El valor del encabezado de autorización de un sistema nunca sale de `systems/repo.ts` en claro hacia la API, los logs ni `audit_events.metadata`. Solo `hasAuthHeader`.
- Sondeos: `request` y `Agent` importados de `undici`. Nunca `NODE_TLS_REJECT_UNAUTHORIZED`, nunca un Agent pasado al `fetch` global.
- Regla de instancia única: el bus SSE y el planificador viven en memoria del proceso. Nunca cluster, réplicas ni PM2.
- El bus se crea con `createEventBus()` en `index.ts`; ningún módulo declara colecciones mutables a nivel de módulo para estado en tiempo real.
- Errores del planificador se registran con el logger y nunca tiran el proceso.
