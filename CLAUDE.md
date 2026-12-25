# MSL — Monitor de Sistemas en Línea

Herramienta interna del equipo de TI/operaciones: registra sistemas, sondea sus `/health` y `/ready`
cada 30 s desde el servidor y muestra un panel visual en vivo (En línea / Degradado / Caído).

## Comandos

| Tarea                   | Comando                                                                                |
| ----------------------- | -------------------------------------------------------------------------------------- |
| Instalar                | `pnpm install`                                                                         |
| BD local arriba / abajo | `pnpm db:up` · `pnpm db:down` (Postgres 18.7 en `127.0.0.1:55432`)                     |
| Dev (API + SPA)         | `pnpm dev` — API http://localhost:3000 · SPA http://localhost:5173                     |
| Build                   | `pnpm build` (Vite → `dist/public`, tsc → `dist/server`)                               |
| Arrancar build          | `pnpm start`                                                                           |
| Typecheck               | `pnpm typecheck`                                                                       |
| Lint / formato          | `pnpm lint` · `pnpm lint:fix` · `pnpm format`                                          |
| Pruebas                 | `pnpm test` · un archivo: `pnpm test tests/server/auth.test.ts` (requiere la BD local) |
| E2E                     | `pnpm build && pnpm test:e2e`                                                          |
| Humo                    | `pnpm smoke` · contra un servidor corriendo: `pnpm smoke --url http://127.0.0.1:3300`  |
| Migración nueva         | `pnpm db:generate` → revisar el SQL nuevo en `drizzle/`                                |
| Aplicar / verificar     | `pnpm db:migrate` · `pnpm db:check`                                                    |
| Crear usuario           | `MSL_NEW_USER_PASSWORD='...' pnpm user:create --username ana --role admin`             |
| Desactivar usuario      | `pnpm user:disable --username ana`                                                     |

**BD local, dos opciones** (usa una; `DATABASE_URL` y `DATABASE_URL_TEST` de `.env` deciden cuál):

- **Docker:** `pnpm db:up`, puerto 55432, los valores de `.env.example`.
- **PostgreSQL 18 instalado en el equipo** (p. ej. Windows, puerto 5433): sin `pnpm db:up`. Crear una vez el
  rol `msl` y las bases `msl` y `msl_test` con ese rol como dueño, apuntar ambas URLs a ese puerto y correr
  `pnpm db:migrate`. Donde se pida `pnpm db:up`, basta con que ese servicio esté corriendo.

**Gate:** `pnpm typecheck && pnpm lint && pnpm test` pasa antes de marcar cualquier tarea como hecha.

Runtime fijado en `.nvmrc` (Node 24.24.0) y `packageManager` (pnpm 12.29.0). Las versiones de las
dependencias están en `package.json` y `pnpm-lock.yaml` — léelas, nunca las adivines.

## Stack

Node 24 · TypeScript 6 · Hono 5 (API + SSE + estáticos, un solo proceso) · PostgreSQL 18 en
servidor aparte, esquema `msl` · Drizzle ORM + postgres.js · JWT (jose) en cookie httpOnly ·
undici para sondeos · React 19 + Vite 8 · Tailwind 4 · TanStack Query + Router · Recharts ·
Vitest · Playwright + axe · Docker detrás del Nginx existente.

## Arquitectura

**Ruta de un sondeo.** `src/server/index.ts` arranca `createScheduler` (`monitor/scheduler.ts`), que
cada `PROBE_TICK_MS` elige sistemas vencidos → `probeSystem` (`probe.ts`, undici con Agent propio
por `allowSelfSigned`) → `recordCheck` (`monitor/record.ts`: inserta `checks`, actualiza `systems`,
abre/cierra `incidents` en UNA transacción usando `nextState` de `monitor/state.ts`) → `onChecked`
→ `bus.publish` (`events.ts`) → `GET /api/events` (SSE) → `src/web/lib/sse.ts` → `setQueryData`.

**Ruta de una petición.** Navegador → Nginx → Hono `app.ts` → `auth/middleware.ts`
(`requireSession`, `requireAction`, guardia CSRF) → `systems/routes.ts` | `reports.ts` |
`auth/routes.ts` → `systems/repo.ts` / Drizzle (`db/client.ts`) → Postgres. Fuera de `/api`, Hono
sirve `dist/public` y devuelve `index.html` como fallback de la SPA.

**Límites.**

| Capa                      | Puede importar                 | Nunca                                                  |
| ------------------------- | ------------------------------ | ------------------------------------------------------ |
| `src/server/**`           | otros módulos de `src/server/` | nada fuera de `src/server/` (rootDir del build), React |
| `src/server/db/schema.ts` | `drizzle-orm`                  | importaciones relativas                                |
| `src/web/**`              | otros módulos de `src/web/`    | `src/server/**` (tipos se duplican en `lib/types.ts`)  |
| `tests/**`                | `src/**`, `tests/helpers/**`   | la BD de dev (`vitest.config.ts` fuerza `msl_test`)    |
| `e2e/**`                  | paquetes                       | código del proyecto                                    |

**Dónde vive cada cosa.**

| Tema                        | Fuente única                                                                           |
| --------------------------- | -------------------------------------------------------------------------------------- |
| Esquema de BD               | `src/server/db/schema.ts` (esquema `msl`) → `pnpm db:generate`                         |
| Variables de entorno        | `src/server/env.ts` — `loadConfig()`; solo `index.ts`, `migrate.ts`, `cli/*` la llaman |
| Reglas de estado            | `src/server/monitor/state.ts` — `nextState` (función pura)                             |
| Clasificación de respuestas | `src/server/probe.ts` — `classifyResponse`, `errorCodeFrom`, `rawStatus`               |
| Autorización                | `src/server/auth/middleware.ts` — `authorize(actor, action)`                           |
| Tokens de diseño            | `src/web/styles/globals.css`                                                           |
| Etiquetas de estado         | `src/web/lib/types.ts` — `STATUS_META`                                                 |

## Reglas de código

1. **Importaciones relativas con extensión explícita** (`./app.ts`, `./ui.tsx`). Sin alias de ruta.
2. **Validar en el borde:** toda entrada de la API con zod (`zValidator`) antes de la lógica.
3. **Un solo envoltorio de error:** `{ "error": { "code", "message" } }` con el código del conjunto fijo.
4. **Inyección de dependencias:** `createApp(deps)`, `createScheduler(deps)`; reloj inyectable (`now`).
5. **Sin `any`, sin `!` no nulo.** `type` sobre `interface`. Sin archivos barril.
6. **Máximo 300 líneas por archivo** de componente o módulo; si crece, divídelo por responsabilidad.
7. **Sin dependencias nuevas** fuera de `package.json` sin justificarlo en el commit.
8. **Auditoría en la misma transacción** que la mutación, sin secretos en `metadata`.

## Sistema de diseño

Tokens semánticos en `src/web/styles/globals.css`; los componentes usan solo nombres de token.

| Token                                | Claro                 | Oscuro                | Uso                     |
| ------------------------------------ | --------------------- | --------------------- | ----------------------- |
| `--background`                       | `#f8fafc`             | `#0b1120`             | Página                  |
| `--surface`                          | `#ffffff`             | `#111827`             | Tarjetas, diálogos      |
| `--surface-2`                        | `#f1f5f9`             | `#1e293b`             | Barras, celdas alternas |
| `--border`                           | `#e2e8f0`             | `#334155`             | Bordes, separadores     |
| `--foreground`                       | `#0f172a`             | `#e2e8f0`             | Texto                   |
| `--muted-foreground`                 | `#475569`             | `#94a3b8`             | Texto secundario        |
| `--primary` / `--primary-foreground` | `#4f46e5` / `#ffffff` | `#818cf8` / `#0b1120` | Botones, foco, enlaces  |
| `--status-up` / `-bg`                | `#15803d` / `#dcfce7` | `#4ade80` / `#0f2a1c` | En línea                |
| `--status-degraded` / `-bg`          | `#b45309` / `#fef3c7` | `#fbbf24` / `#2a1f0a` | Degradado (ámbar)       |
| `--status-down` / `-bg`              | `#b91c1c` / `#fee2e2` | `#f87171` / `#2d1214` | Caído (rojo)            |
| `--status-paused` / `-bg`            | `#475569` / `#f1f5f9` | `#94a3b8` / `#1e293b` | En pausa / Verificando  |

- **Tipografía:** Inter Variable (cuerpo 14px/20px, títulos 600); JetBrains Mono Variable para
  códigos de error, versión y commit (12px). KPI 30px/36px 700 `tabular-nums`. Auto-hospedadas.
- **Espaciado:** escala de Tailwind (base 4px). **Radio:** 8px botones/inputs, 12px tarjetas, pill completo.
- **Elevación:** claro `shadow-sm` en tarjetas; oscuro solo bordes.
- **Movimiento:** 150ms `ease-out` en hover/foco; anillo pulsante 2s en tarjetas caídas, solo con `motion-safe:`.
- **Layout:** ancho máximo 1600px; rejilla 1/2/3/4 columnas en <640 / sm / lg / 2xl.
- **Tema:** selector Claro / Oscuro / Sistema guardado en `localStorage["msl-theme"]`; clase `.dark` en `<html>` aplicada por el script inline `data-msl-theme` antes del primer pintado.

## Entorno

| Variable                                                          | Requerida desde paso | Usada por                                   | Origen                      |
| ----------------------------------------------------------------- | -------------------- | ------------------------------------------- | --------------------------- |
| `NODE_ENV`, `HOST`, `PORT`, `GIT_COMMIT`                          | 1                    | `env.ts`, `/health`                         | `.env`                      |
| `DATABASE_URL`                                                    | 2                    | servidor, migrador, CLI, drizzle-kit        | `.env` (local) / DBA (prod) |
| `DATABASE_URL_TEST`                                               | 2                    | Vitest, Playwright                          | `.env`                      |
| `MSL_NEW_USER_PASSWORD`                                           | 3                    | `user:create` (solo en la línea de comando) | operador                    |
| `JWT_SECRET`, `SESSION_TTL_HOURS`, `COOKIE_SECURE`, `TRUST_PROXY` | 4                    | `auth/*`                                    | `openssl rand -base64 48`   |
| `MSL_ENCRYPTION_KEY`                                              | 6                    | cifrado AES-256-GCM                         | `openssl rand -base64 32`   |
| `PROBE_TICK_MS`, `PROBE_CONCURRENCY`, `FAILURE_THRESHOLD`         | 8                    | planificador                                | `.env`                      |
| `CHECK_RETENTION_DAYS`, `INCIDENT_RETENTION_DAYS`, `LOG_LEVEL`    | 11                   | retención, logger                           | `.env`                      |
| `MSL_HOST_PORT`                                                   | 18                   | `docker-compose.prod.yml`                   | `.env` de producción        |

`.env.example` está commiteado y sincronizado. `.env` nunca se commitea.

## Reglas por área

Lee el archivo correspondiente antes de editar esa zona:

| Archivo                     | Aplica a                                                  |
| --------------------------- | --------------------------------------------------------- |
| `.claude/rules/server.md`   | `src/server/**`                                           |
| `.claude/rules/database.md` | `src/server/db/**`, `src/server/migrate.ts`, `drizzle/**` |
| `.claude/rules/web.md`      | `src/web/**`                                              |
| `.claude/rules/tests.md`    | `tests/**`, `e2e/**`                                      |

Skills del proyecto: `add-migration`, `add-api-route`, `deploy-ubuntu` (en `.claude/skills/`).

## No negociable

1. Los sondeos corren en el servidor; el navegador solo recibe resultados por REST y SSE.
2. Una sola instancia del proceso: nunca réplicas, cluster ni PM2 (SSE y planificador en memoria).
3. El valor del encabezado de autorización de un sistema nunca se devuelve, registra ni audita.
4. TLS autofirmado solo por sistema (`allowSelfSigned` → Agent de undici); nunca `NODE_TLS_REJECT_UNAUTHORIZED`.
5. Nunca commitear secretos, `.env` ni `dist/`.
6. Nunca editar a mano migraciones aplicadas; migrar es un paso de despliegue, no del arranque.
7. Nunca marcar una tarea como hecha con un gate en rojo.
