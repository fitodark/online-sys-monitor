---
description: Pruebas Vitest y Playwright
paths:
  - "tests/**"
  - "e2e/**"
---

# Pruebas

- Vitest corre en entorno `node`, un archivo a la vez (`fileParallelism: false`), contra `msl_test`. `pnpm db:up` debe estar arriba.
- `tests/setup/global-setup.ts` recrea el esquema `msl` de `msl_test` desde `drizzle/` una vez por ejecución; cada archivo que escribe filas llama `resetDb(sql)` (de `tests/helpers/db.ts`) en `beforeEach`.
- Las pruebas del servidor usan `createApp(deps).request(...)` con dependencias inyectadas (reloj, sondeo falso). Nada de `setTimeout` reales para esperar estado si hay reloj inyectable.
- Servidores falsos HTTP con `node:http` en puerto 0, siempre en `127.0.0.1`.
- Nunca `.skip(` ni `.only(` en el repo; el gate lo busca.
- E2E: Playwright levanta `e2e/fake-target.ts` (3201) y el servidor construido (3100) tras `e2e/prepare.ts`. Ejecuta `pnpm build` antes de `pnpm test:e2e`.
- Los specs E2E no importan código del proyecto; credenciales e2e: `e2e-admin` / `E2e-Admin-Passw0rd!`.
- Esperas en E2E con `expect(...).toHaveAttribute(...)` y timeouts explícitos, nunca `waitForTimeout`.
