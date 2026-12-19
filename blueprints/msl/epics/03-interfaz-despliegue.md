# Epic 03: Interfaz y despliegue

> Al terminar existe la SPA visual del MSL (tema claro/oscuro, login, panel en vivo, detalle y
> administración), probada de punta a punta con Playwright y axe, y empaquetada en una imagen Docker
> con su Compose de producción, su server block de Nginx y la guía de despliegue en Ubuntu.

| | |
|---|---|
| **Epic id** | `03-interfaz-despliegue` |
| **Tasks** | `E3-T1` … `E3-T7` |
| **Depends on** | `01-nucleo-servidor` (todo el epic); `02-motor-monitoreo` (desde `E3-T4`) |
| **Unlocks** | nada — es el último epic |
| **Parallel with** | `02-motor-monitoreo` solo para `E3-T1`–`E3-T3` |

No necesitas ningún otro archivo para completar este epic. Todo lo de abajo se repite a propósito.

---

## Stack

React 19 + Vite 8 (SPA en `src/web`, salida `dist/public`) · TypeScript 6 · Tailwind CSS 4 con
tokens CSS-first · TanStack Query + TanStack Router (code-based, sin plugin) · Recharts · lucide-react
· react-hook-form + zod · Inter Variable y JetBrains Mono Variable auto-hospedadas · servidor Hono 5
sobre Node 24 · PostgreSQL 18 · Playwright + axe · Docker detrás de Nginx.
Gestor de paquetes: `pnpm`. Runtime fijado en `.nvmrc` (24.24.0). Versiones en `package.json` y el
lockfile — léelas, nunca las adivines. **No instales paquetes nuevos: ni el CLI de shadcn, ni Radix,
ni `@tanstack/router-plugin`.**

| Tarea | Comando |
|---|---|
| Dev | `pnpm dev` (SPA http://localhost:5173 con proxy a la API en 3000) |
| Typecheck | `pnpm typecheck` |
| Lint | `pnpm lint` |
| Prueba (un archivo) | `pnpm test tests/web/<archivo>.test.ts` |
| Build + humo | `pnpm build` · `pnpm smoke` |
| E2E | `pnpm build` y luego `pnpm test:e2e e2e/<spec>.spec.ts` |
| Servicio local (Postgres 18.7, `127.0.0.1:55432`) | `pnpm db:up` / `pnpm db:down` |
| Imagen | `docker build -t msl:local .` |

**Gate:** `pnpm typecheck && pnpm lint && pnpm test` pasa antes de marcar cualquier tarea como hecha.

`pnpm test` arranca `tests/setup/global-setup.ts`, que necesita Postgres: ejecuta `pnpm db:up`
primero, también en las tareas de solo frontend. Los E2E usan `msl_test`, `e2e/fake-target.ts`
(3201) y el servidor construido (3100), todos definidos en `playwright.config.ts` desde `workspace/`.

## Directory subtree

```
src/web/
  index.html             # existe (epic 01) — edit en T1: script inline data-msl-theme
  main.tsx               # existe — edit en T1 (fuentes, CSS) y T3 (QueryClient, RouterProvider)
  styles/globals.css     # NUEVO (T1): ÚNICO archivo con colores
  lib/theme.ts           # NUEVO (T1)
  lib/types.ts           # NUEVO (T2): tipos de la API + STATUS_META
  lib/api.ts             # NUEVO (T2): apiFetch + ApiError + api.*
  lib/sse.ts             # NUEVO (T4): useLiveUpdates
  lib/dashboard.ts       # NUEVO (T4): funciones puras del panel
  components/ui.tsx      # NUEVO (T2): primitivas estilo shadcn
  components/status-pill.tsx   # NUEVO (T2)
  components/app-shell.tsx     # NUEVO (T3)
  components/system-card.tsx   # NUEVO (T4)
  components/system-form.tsx   # NUEVO (T5)
  router.tsx             # NUEVO (T3); edit en T5
  pages/login.tsx        # NUEVO (T3)
  pages/dashboard.tsx    # NUEVO mínimo (T3); reemplazado en T4
  pages/system-detail.tsx      # NUEVO (T5)
  pages/admin-systems.tsx      # NUEVO (T5)
tests/web/
  theme.test.ts          # T1
  api.test.ts            # T2
  dashboard.test.ts      # T4
e2e/
  admin.spec.ts          # T5
  monitor.spec.ts        # T6
  a11y.spec.ts           # T6
  fake-target.ts  prepare.ts   # existen desde workspace/, solo lectura
Dockerfile  docker-compose.prod.yml  deploy/nginx/msl.conf  docs/db/provision.sql  docs/deploy.md  # NUEVOS (T7)
```

Todo lo que está fuera de este subárbol queda fuera de alcance. Si una tarea parece requerir
editar un archivo no listado, detente e informa.

## Data model touched here

Ninguna tabla nueva. La SPA consume la API:

| Recurso | Forma | Notas |
|---|---|---|
| `SystemSummary` | `id`, `name`, `environment`, `healthUrl`, `readyUrl`, `intervalSeconds`, `timeoutMs`, `allowSelfSigned`, `authHeaderName`, `hasAuthHeader`, `isPaused`, `status`, `consecutiveFailures`, `lastCheckedAt`, `lastVersion`, `lastCommit`, `lastErrorCode`, `createdAt`, `updatedAt` | `status`: `UNKNOWN`, `UP`, `DEGRADED`, `DOWN`, `PAUSED` |
| `Summary` | `total`, `up`, `degraded`, `down`, `paused`, `unknown`, `availability24h` (number o null) | — |
| `TimelineItem` | `systemId`, `buckets` (48 de `UP`/`DEGRADED`/`DOWN`/`NONE`, del más antiguo al más reciente), `latency` (`{ t, ms }[]`) | — |
| `Check` | `checkedAt`, `rawStatus`, `healthHttpStatus`, `readyHttpStatus`, `healthLatencyMs`, `readyLatencyMs`, `healthErrorCode`, `readyErrorCode`, `healthBodyExcerpt`, `readyBodyExcerpt`, `version`, `commit` | — |
| `Incident` | `id`, `status`, `startedAt`, `endedAt`, `firstErrorCode`, `lastErrorCode` | — |
| `Me` | `id`, `username`, `role` | `admin` / `viewer` |

## Contracts

**Consumed** — ya existe, no lo reconstruyas:

| De | Interfaz | Garantía |
|---|---|---|
| `01` | `POST /api/auth/login` · `POST /api/auth/logout` · `GET /api/auth/me` | cookie `msl_session`; 401 `INVALID_CREDENTIALS`; 429 `RATE_LIMITED` |
| `01` | `GET/POST /api/systems`, `GET/PATCH/DELETE /api/systems/:id`, `/pause`, `/resume` | mutaciones con `Content-Type: application/json`; `authHeaderValue` ausente = conservar, `null` = eliminar |
| `02` | `GET /api/summary`, `GET /api/timeline`, `GET /api/systems/:id/checks?hours=`, `GET /api/systems/:id/incidents`, `POST /api/systems/:id/check-now` | formas de la tabla de arriba |
| `02` | `GET /api/events` (SSE) | `system.updated`, `system.deleted`, `summary.updated` |
| `01` | `dist/server/index.js`, `dist/server/migrate.js`, `dist/server/cli/user-create.js` | salidas de `pnpm build` |
| `workspace/` | `e2e/fake-target.ts` | puerto 3201; `POST /__control/up`, `/__control/ready-down`, `/__control/down`; cuerpo con `version` `9.9.9`, `commit` `e2e0001` |
| `workspace/` | `e2e/prepare.ts` | reinicia `msl_test` y crea `e2e-admin` / `E2e-Admin-Passw0rd!` |

**Produced:**

| Export | Firma | Usado por |
|---|---|---|
| `src/web/lib/api.ts` → `apiFetch`, `ApiError`, `api`, `setUnauthorizedHandler` | `apiFetch<T>(path, init?) => Promise<T>` | T3–T5 |
| `src/web/lib/types.ts` → `STATUS_META` | `Record<SystemStatus, { label; tone }>` | T2–T5 |
| `src/web/lib/theme.ts` → `resolveTheme`, `applyTheme`, `THEME_STORAGE_KEY` | `resolveTheme(pref, prefersDark) => "light" \| "dark"` | T3 |
| Tarjeta del panel | `<article data-testid="system-card" data-status={status} aria-label={name}>` | T6 (E2E) |
| Imagen `msl:local` | usuario `node`, `EXPOSE 3000`, `CMD node dist/server/index.js` | despliegue |

## Design tokens (literal — único archivo con colores: `src/web/styles/globals.css`)

| Token | Claro | Oscuro |
|---|---|---|
| `--background` | `#f8fafc` | `#0b1120` |
| `--surface` | `#ffffff` | `#111827` |
| `--surface-2` | `#f1f5f9` | `#1e293b` |
| `--border` | `#e2e8f0` | `#334155` |
| `--foreground` | `#0f172a` | `#e2e8f0` |
| `--muted-foreground` | `#475569` | `#94a3b8` |
| `--primary` / `--primary-foreground` | `#4f46e5` / `#ffffff` | `#818cf8` / `#0b1120` |
| `--status-up` / `--status-up-bg` | `#15803d` / `#dcfce7` | `#4ade80` / `#0f2a1c` |
| `--status-degraded` / `--status-degraded-bg` | `#b45309` / `#fef3c7` | `#fbbf24` / `#2a1f0a` |
| `--status-down` / `--status-down-bg` | `#b91c1c` / `#fee2e2` | `#f87171` / `#2d1214` |
| `--status-paused` / `--status-paused-bg` | `#475569` / `#f1f5f9` | `#94a3b8` / `#1e293b` |

Contenido exacto de `src/web/styles/globals.css` (`E3-T1` lo escribe tal cual):

```css
@import "tailwindcss" source("../");
@custom-variant dark (&:where(.dark, .dark *));

:root {
  --background: #f8fafc;
  --surface: #ffffff;
  --surface-2: #f1f5f9;
  --border: #e2e8f0;
  --foreground: #0f172a;
  --muted-foreground: #475569;
  --primary: #4f46e5;
  --primary-foreground: #ffffff;
  --status-up: #15803d;
  --status-up-bg: #dcfce7;
  --status-degraded: #b45309;
  --status-degraded-bg: #fef3c7;
  --status-down: #b91c1c;
  --status-down-bg: #fee2e2;
  --status-paused: #475569;
  --status-paused-bg: #f1f5f9;
  color-scheme: light;
}

.dark {
  --background: #0b1120;
  --surface: #111827;
  --surface-2: #1e293b;
  --border: #334155;
  --foreground: #e2e8f0;
  --muted-foreground: #94a3b8;
  --primary: #818cf8;
  --primary-foreground: #0b1120;
  --status-up: #4ade80;
  --status-up-bg: #0f2a1c;
  --status-degraded: #fbbf24;
  --status-degraded-bg: #2a1f0a;
  --status-down: #f87171;
  --status-down-bg: #2d1214;
  --status-paused: #94a3b8;
  --status-paused-bg: #1e293b;
  color-scheme: dark;
}

@theme inline {
  --color-background: var(--background);
  --color-surface: var(--surface);
  --color-surface-2: var(--surface-2);
  --color-border: var(--border);
  --color-foreground: var(--foreground);
  --color-muted-foreground: var(--muted-foreground);
  --color-primary: var(--primary);
  --color-primary-foreground: var(--primary-foreground);
  --color-status-up: var(--status-up);
  --color-status-up-bg: var(--status-up-bg);
  --color-status-degraded: var(--status-degraded);
  --color-status-degraded-bg: var(--status-degraded-bg);
  --color-status-down: var(--status-down);
  --color-status-down-bg: var(--status-down-bg);
  --color-status-paused: var(--status-paused);
  --color-status-paused-bg: var(--status-paused-bg);
  --font-sans: "Inter Variable", ui-sans-serif, system-ui, sans-serif;
  --font-mono: "JetBrains Mono Variable", ui-monospace, monospace;
  --animate-pulse-ring: pulse-ring 2s ease-out infinite;

  @keyframes pulse-ring {
    0% {
      box-shadow: 0 0 0 0 color-mix(in srgb, var(--status-down) 45%, transparent);
    }
    70% {
      box-shadow: 0 0 0 10px transparent;
    }
    100% {
      box-shadow: 0 0 0 0 transparent;
    }
  }
}

body {
  background-color: var(--background);
  color: var(--foreground);
  font-family: var(--font-sans);
}
```

Etiquetas: `UP` "En línea", `DEGRADED` "Degradado", `DOWN` "Caído", `PAUSED`
"En pausa", `UNKNOWN` "Verificando".

## Conventions that bite in this area

- Cero colores hex en `.ts`, `.tsx` y `.html` de `src/web`; el grep de los gates lo vigila. Usa clases de token (`bg-surface`, `text-status-down`).
- Estado siempre icono + texto, nunca solo color. Animaciones solo con `motion-safe:`.
- Datos del servidor solo con TanStack Query; el SSE usa `setQueryData`, nunca refetch por evento.
- `<dialog>`, `<select>` y checkbox nativos; todo `<button>` con `type`; todo campo con `<label>`.
- El valor del encabezado de autorización es de solo escritura: nunca se rellena desde el servidor.
- Las pruebas de `tests/web` corren en entorno `node` (sin DOM): solo lógica pura y lectura de archivos.
- Importaciones relativas con extensión (`./ui.tsx`, `../lib/api.ts`); sin alias.
- Los specs E2E no importan código del proyecto y esperan con `toHaveAttribute`/`toBeVisible` y timeouts explícitos, nunca `waitForTimeout`.

Reglas completas: `CLAUDE.md`. Reglas por área: `.claude/rules/web.md`, `.claude/rules/tests.md`.

---

## Tasks

Mismo orden que `tasks.json`. De arriba abajo.

### `E3-T1` — Tokens de diseño y tema claro/oscuro sin parpadeo

**Depends on:** `E1-T1` · **Priority:** p0

Escribe `globals.css` exactamente como el bloque CSS de la sección de tokens de este epic. Añade en `<head>` de `index.html`,
después de `<title>` y antes de cualquier otro script, el script inline
`<script data-msl-theme>` que lee `localStorage.getItem("msl-theme")` y alterna la clase `dark` en
`document.documentElement` (oscuro si `dark`, o si `system`/ausente y
`prefers-color-scheme: dark`), dentro de `try { … } catch (e) {}`. `main.tsx` importa las dos
fuentes de Fontsource y `./styles/globals.css`. `theme.ts` no toca `document`/`window` a nivel de
módulo. La prueba lee los archivos con `node:fs` y comprueba cada token en `:root` y en `.dark`.

**Files**
- `src/web/styles/globals.css` — nuevo
- `src/web/index.html` — edit: script inline del tema
- `src/web/main.tsx` — edit: fuentes y CSS
- `src/web/lib/theme.ts` — nuevo
- `tests/web/theme.test.ts` — nuevo

**Acceptance**

1. **WHEN** `src/web/index.html` is read **THE SYSTEM SHALL** contain the inline `<script data-msl-theme>` inside `<head>`, before the module entry script, so the `dark` class is set before first paint.
2. **WHEN** `src/web/styles/globals.css` is read **THE SYSTEM SHALL** define every token of the design-token table in both the `:root` and the `.dark` block.
3. **WHEN** `resolveTheme` receives `light`, `dark` or `system` with either OS preference **THE SYSTEM SHALL** return `dark` only for `dark`, or for `system` when the OS prefers dark.
4. **WHEN** the hex-literal grep runs over the `.ts`, `.tsx` and `.html` files in `src/web` **THE SYSTEM SHALL** find no match.
5. **WHEN** `pnpm build` runs **THE SYSTEM SHALL** exit 0 and `dist/public/index.html` SHALL contain `data-msl-theme`.

**Verify**

```bash
pnpm db:up
pnpm test tests/web/theme.test.ts
status=0; grep -rnE '#[0-9A-Fa-f]{3}([0-9A-Fa-f]{3})?\b' src/web --include='*.ts' --include='*.tsx' --include='*.html' || status=$?; test "$status" -eq 1
pnpm lint
pnpm typecheck
pnpm build
grep -q 'data-msl-theme' dist/public/index.html
pnpm smoke
```

**Checkpoint**

```bash
git add -A && git commit -m "step 12: tokens y tema"
git tag step-12-tema
```

### `E3-T2` — Primitivas UI, tipos compartidos y cliente API

**Depends on:** `E3-T1` · **Priority:** p0

`ui.tsx`: `cn()` (`twMerge(clsx(...))`), `Button` (cva: `primary|secondary|ghost|destructive`,
`sm|md`), `Input`, `Label`, `Select` nativo, `Switch` (checkbox con `role="switch"`), `Card`,
`Badge`, `Skeleton`, `Dialog` sobre `<dialog>` (`showModal()`/`close()`, `aria-labelledby`, Esc) y
`Alert` (`role="alert"`); anillo de foco `focus-visible:ring-2 ring-primary ring-offset-2
ring-offset-background`. `status-pill.tsx`: icono lucide (`CircleCheck`, `TriangleAlert`,
`CircleX`, `CirclePause`, `LoaderCircle` con `motion-safe:animate-spin`) + texto de `STATUS_META`.
`api.ts`: `credentials: "same-origin"`, en `POST|PATCH|DELETE` `Content-Type: application/json` y
cuerpo `{}` por defecto, 204 → `undefined`, error → `ApiError(status, code, message)`, 401 → handler.
Si un nombre de icono no existe en lucide-react 1.x, `pnpm typecheck` lo dirá: usa el equivalente
que sí exporte y no instales nada.

**Files**
- `src/web/components/ui.tsx` — nuevo
- `src/web/components/status-pill.tsx` — nuevo
- `src/web/lib/types.ts` — nuevo
- `src/web/lib/api.ts` — nuevo
- `tests/web/api.test.ts` — nuevo

**Acceptance**

1. **WHEN** `apiFetch` sends a `POST`, `PATCH` or `DELETE` without a body **THE SYSTEM SHALL** send `Content-Type: application/json`, the body `{}` and `credentials: "same-origin"`.
2. **WHEN** the server answers with an error envelope **THE SYSTEM SHALL** reject with an `ApiError` carrying the HTTP status and `error.code`, and a 401 SHALL also call the registered unauthorized handler once.
3. **WHEN** the server answers 204 **THE SYSTEM SHALL** resolve `apiFetch` with `undefined`.
4. **WHEN** `STATUS_META` is read **THE SYSTEM SHALL** label `UP` "En línea", `DEGRADED` "Degradado", `DOWN` "Caído", `PAUSED` "En pausa" and `UNKNOWN` "Verificando".
5. **WHEN** the hex-literal grep runs over the `.ts`, `.tsx` and `.html` files in `src/web` **THE SYSTEM SHALL** find no match.

**Verify**

```bash
pnpm db:up
pnpm test tests/web/api.test.ts
status=0; grep -rnE '#[0-9A-Fa-f]{3}([0-9A-Fa-f]{3})?\b' src/web --include='*.ts' --include='*.tsx' --include='*.html' || status=$?; test "$status" -eq 1
status=0; grep -rnE '\.(skip|only)\(' tests || status=$?; test "$status" -eq 1
pnpm lint
pnpm typecheck
pnpm build
```

**Checkpoint**

```bash
git add -A && git commit -m "step 13: primitivas ui y cliente api"
git tag step-13-primitivas
```

### `E3-T3` — Router code-based, login y shell autenticado

**Depends on:** `E3-T2`, `E1-T5` · **Priority:** p0

`router.tsx`: `createRootRoute` con `<Outlet />`, ruta `/login`, ruta layout sin path
`id: "authed"` cuyo `beforeLoad` hace `context.queryClient.ensureQueryData(meQuery)` y lanza
`redirect({ to: "/login" })` si falla, `component: AppShell`, índice `/` → `DashboardPage`;
`createRouter({ routeTree, context: { queryClient } })` y la declaración `Register`. El handler de
401 redirige a `/login` y limpia la caché. Login con react-hook-form + zod, `autocomplete`
`username`/`current-password`, mensajes "Usuario o contraseña incorrectos" (401) y "Demasiados
intentos, espera un minuto" (429). Panel mínimo: lista de nombre + `StatusPill`. Shell: "MSL",
navegación, selector de tema `Select` con `aria-label="Tema"` (Claro / Oscuro / Sistema), usuario y
"Salir". `main.tsx`: `QueryClient` (`retry: 1`, `refetchOnWindowFocus: false`) + `RouterProvider`.

**Files**
- `src/web/router.tsx` — nuevo
- `src/web/pages/login.tsx` — nuevo
- `src/web/pages/dashboard.tsx` — nuevo (versión mínima)
- `src/web/components/app-shell.tsx` — nuevo
- `src/web/main.tsx` — edit: QueryClient y RouterProvider

**Acceptance**

1. **WHEN** `pnpm build` runs **THE SYSTEM SHALL** exit 0 with the code-based TanStack Router setup and no `@tanstack/router-plugin` referenced in `package.json`, `vite.config.ts` or `src/web`.
2. **WHEN** `src/web/router.tsx` is read **THE SYSTEM SHALL** contain a `beforeLoad` guard on the authenticated layout route that redirects to `/login`.
3. **WHEN** `pnpm smoke` requests `/login` from the built server **THE SYSTEM SHALL** answer 200 with the SPA entry containing `<div id="root">`.
4. **WHEN** `pnpm lint` and `pnpm typecheck` run **THE SYSTEM SHALL** exit 0 with the router, login page, minimal dashboard and app shell in place.

**Verify**

```bash
status=0; grep -rn 'router-plugin' package.json vite.config.ts src/web || status=$?; test "$status" -eq 1
grep -q 'beforeLoad' src/web/router.tsx
status=0; grep -rnE '#[0-9A-Fa-f]{3}([0-9A-Fa-f]{3})?\b' src/web --include='*.ts' --include='*.tsx' --include='*.html' || status=$?; test "$status" -eq 1
pnpm lint
pnpm typecheck
pnpm build
pnpm smoke
```

**Checkpoint**

```bash
git add -A && git commit -m "step 14: router login y shell"
git tag step-14-router-login
```

### `E3-T4` — Panel visual en vivo (KPIs, tarjetas, sparkline, barra 24 h, SSE)

**Depends on:** `E3-T3`, `E2-T4` · **Priority:** p0

`dashboard.ts` (puro): `STATUS_ORDER` (`DOWN`, `DEGRADED`, `UNKNOWN`, `UP`, `PAUSED`),
`sortSystems` (orden y luego nombre con `localeCompare("es")`), `filterSystems` (`"all"` no filtra),
`isStale` (> 90 000 ms o null en no pausado), `applySystemUpdate`, `removeSystem`,
`sparklinePath(points, width, height)` (vacío con < 2 puntos, si no empieza con `M`). `sse.ts`:
`useLiveUpdates` con `EventSource("/api/events")`, `setQueryData` sobre `["systems"]`,
`["system", id]` y `["summary"]`, una invalidación por reconexión, estado `connected` para el chip
"Reconectando…" (`aria-live="polite"`). Tarjeta: `<article data-testid="system-card"
data-status={status} aria-label={name}>` con nombre enlazado, `StatusPill`, entorno, código de error
mono, versión, commit (7 caracteres), antigüedad, insignia "Sin datos recientes", sparkline SVG con
`text-primary` y barra de 48 segmentos; `DOWN` con `border-status-down` y
`motion-safe:animate-pulse-ring`. Panel: KPIs (Total, En línea, Degradado, Caído, Disponibilidad
24 h con `—` si null), filtros con `Label`, rejilla 1/2/3/4 columnas, estados carga/vacío/error.

**Files**
- `src/web/pages/dashboard.tsx` — edit: reemplaza la versión mínima
- `src/web/components/system-card.tsx` — nuevo
- `src/web/lib/sse.ts` — nuevo
- `src/web/lib/dashboard.ts` — nuevo
- `tests/web/dashboard.test.ts` — nuevo

**Acceptance**

1. **WHEN** `sortSystems` orders systems **THE SYSTEM SHALL** place `DOWN` first, then `DEGRADED`, `UNKNOWN`, `UP` and `PAUSED`, and order systems with the same status by name.
2. **WHEN** `filterSystems` receives an environment or status filter **THE SYSTEM SHALL** return only matching systems, and the value `all` SHALL not filter.
3. **WHEN** `applySystemUpdate` receives a summary whose id exists **THE SYSTEM SHALL** replace that item without duplicating it, and for a new id it SHALL append it, while `removeSystem` SHALL drop the item with the given id.
4. **WHEN** `isStale` evaluates a non-paused system whose `lastCheckedAt` is more than 90 seconds old or null **THE SYSTEM SHALL** return true, and false for a check 30 seconds old.
5. **WHEN** `sparklinePath` receives fewer than 2 points **THE SYSTEM SHALL** return an empty string, and for 2 or more points a path starting with `M`.
6. **WHEN** `pnpm build` runs **THE SYSTEM SHALL** exit 0 and the hex-literal grep over `src/web` SHALL find no match.

**Verify**

```bash
pnpm db:up
pnpm test tests/web/dashboard.test.ts
pnpm test
status=0; grep -rnE '#[0-9A-Fa-f]{3}([0-9A-Fa-f]{3})?\b' src/web --include='*.ts' --include='*.tsx' --include='*.html' || status=$?; test "$status" -eq 1
status=0; grep -rnE '\.(skip|only)\(' tests || status=$?; test "$status" -eq 1
pnpm lint
pnpm typecheck
pnpm build
pnpm smoke
```

**Checkpoint**

```bash
git add -A && git commit -m "step 15: panel en vivo"
git tag step-15-panel
```

### `E3-T5` — Detalle de sistema y administración (alta, edición, pausa, borrado)

**Depends on:** `E3-T4`, `E2-T5` · **Priority:** p0

Detalle: cabecera (nombre, `StatusPill`, entorno, versión, commit, URLs, "Verificar ahora" solo
admin), `LineChart` de Recharts en `ResponsiveContainer` (latencia de health 24 h; trazo
`var(--primary)`, ejes `var(--muted-foreground)`, rejilla `var(--border)`), incidentes y tabla de
los últimos 50 chequeos con extracto en `<details>`. Formulario con los límites de la API
(`intervalSeconds` 10–3600, `timeoutMs` 500–30000, URLs http/https), `Switch` "Aceptar
certificados autofirmados", nombre + valor tipo `password` del encabezado; en edición con
`hasAuthHeader` el valor queda vacío con "Configurado — déjalo vacío para conservarlo" y un
checkbox "Eliminar encabezado" (envía `null`). Admin: tabla con acciones con `aria-label` (Editar,
Pausar/Reanudar, Eliminar), "Nuevo sistema" en `Dialog`, confirmación de borrado en `Dialog`.
Rutas `/systems/$systemId` y `/admin/systems` (redirige a `/` si no es admin). El spec usa
`e2e-admin` / `E2e-Admin-Passw0rd!` y la URL de health `http://127.0.0.1:9/health` (puerto cerrado:
"Verificando" dura hasta el segundo fallo, 30 s después).

**Files**
- `src/web/pages/system-detail.tsx` — nuevo
- `src/web/pages/admin-systems.tsx` — nuevo
- `src/web/components/system-form.tsx` — nuevo
- `src/web/router.tsx` — edit: dos rutas nuevas
- `e2e/admin.spec.ts` — nuevo

**Acceptance**

1. **WHEN** an admin logs in at `/login` and creates a system from `/admin/systems` **THE SYSTEM SHALL** show a card for it on `/` with the label "Verificando".
2. **WHEN** the admin edits that system's name **THE SYSTEM SHALL** show the new name in the admin table and on the dashboard.
3. **WHEN** the admin pauses the system **THE SYSTEM SHALL** show "En pausa" on its card, and WHEN the admin resumes it the card SHALL no longer show "En pausa".
4. **WHEN** the admin opens the system's detail page **THE SYSTEM SHALL** show its name, its health URL and the incidents section.
5. **WHEN** the admin deletes the system and confirms **THE SYSTEM SHALL** remove its row from the admin table and its card from the dashboard.

**Verify**

```bash
pnpm db:up
pnpm lint
pnpm typecheck
pnpm build
pnpm test:e2e e2e/admin.spec.ts
status=0; grep -rnE '#[0-9A-Fa-f]{3}([0-9A-Fa-f]{3})?\b' src/web --include='*.ts' --include='*.tsx' --include='*.html' || status=$?; test "$status" -eq 1
pnpm test
```

**Checkpoint**

```bash
git add -A && git commit -m "step 16: detalle y administracion"
git tag step-16-detalle-admin
```

### `E3-T6` — E2E del ciclo de monitoreo y contraste en ambos temas

**Depends on:** `E3-T5` · **Priority:** p0

`monitor.spec.ts`: `POST http://127.0.0.1:3201/__control/up`; login; crea por la API
(`page.request.post("/api/systems", { data })`) "Objetivo E2E" con health
`http://127.0.0.1:3201/health`, ready `http://127.0.0.1:3201/ready` e `intervalSeconds` 10; en `/`
localiza `getByRole("article", { name: "Objetivo E2E" })` y espera `data-status` `UP`, luego
`ready-down` → `DEGRADED`, `down` → `DOWN`, `up` → `UP`, cada espera con
`toHaveAttribute("data-status", X, { timeout: 60_000 })` y sin recargar. `a11y.spec.ts`: login, crea
un sistema por la API, y para `light` y `dark` fija `localStorage["msl-theme"]` con
`page.addInitScript` antes de cargar, visita `/` y `/systems/<id>`, ejecuta
`new AxeBuilder({ page }).withRules(["color-contrast", "button-name", "label", "link-name"])` y
espera `violations` vacío; comprueba la clase `dark` en `<html>` solo en oscuro. Si axe encuentra un
fallo de contraste, corrige el componente para que use el token correcto — no cambies los valores
de los tokens.

**Files**
- `e2e/monitor.spec.ts` — nuevo
- `e2e/a11y.spec.ts` — nuevo

**Acceptance**

1. **WHEN** the fake target serves `up` **THE SYSTEM SHALL** set that system's dashboard card `data-status` to `UP` within 60 seconds, showing version `9.9.9` and commit `e2e0001`.
2. **WHEN** the fake target switches to `ready-down` **THE SYSTEM SHALL** change the card `data-status` to `DEGRADED` within 60 seconds without a page reload.
3. **WHEN** the fake target switches to `down` **THE SYSTEM SHALL** change the card `data-status` to `DOWN` within 60 seconds, and back to `UP` within 60 seconds after it switches to `up`.
4. **WHEN** axe runs the `color-contrast`, `button-name`, `label` and `link-name` rules on `/` and on a system detail page in the light and the dark theme **THE SYSTEM SHALL** report zero violations.
5. **WHEN** the full Playwright suite runs **THE SYSTEM SHALL** exit 0 with `e2e/admin.spec.ts`, `e2e/monitor.spec.ts` and `e2e/a11y.spec.ts` passing.

**Verify**

```bash
pnpm db:up
pnpm build
pnpm test:e2e e2e/monitor.spec.ts
pnpm test:e2e e2e/a11y.spec.ts
pnpm test:e2e
status=0; grep -rnE '\.(skip|only)\(' tests e2e || status=$?; test "$status" -eq 1
pnpm lint
pnpm typecheck
```

**Checkpoint**

```bash
git add -A && git commit -m "step 17: e2e monitoreo y contraste"
git tag step-17-e2e
```

### `E3-T7` — Docker, Compose de producción, Nginx y documentación de despliegue

**Depends on:** `E3-T6` · **Priority:** p1

`Dockerfile` multi-etapa sobre `node:24.24.0-bookworm-slim`: etapa de build con `corepack enable`,
`pnpm install --frozen-lockfile`, `pnpm build && pnpm prune --prod`; etapa final con
`NODE_ENV=production`, copia `package.json`, `node_modules`, `dist`, `drizzle` con `--chown=node:node`,
`USER node`, `EXPOSE 3000`, `HEALTHCHECK` con `node -e "fetch('http://127.0.0.1:3000/health')…"` y
`CMD ["node", "dist/server/index.js"]`. `docker-compose.prod.yml`: `name: msl-prod`, servicio `msl`
con `image: msl:${MSL_IMAGE_TAG:-local}`, `build: .`, `restart: unless-stopped`, `env_file: .env`,
`ports: "127.0.0.1:${MSL_HOST_PORT:-3000}:3000"`, sin `replicas`. Nginx: upstream
`127.0.0.1:3000`, `server_name msl.internal`, `location /api/events` con `proxy_http_version 1.1`,
`Connection ""`, `proxy_buffering off`, `proxy_cache off`, `proxy_read_timeout 1h`, y `location /`
con `Host`, `X-Forwarded-For`, `X-Forwarded-Proto`. `provision.sql` para el DBA: rol `msl_app` con
la contraseña literal `CAMBIAR_EN_EL_SERVIDOR`, `CREATE DATABASE msl OWNER msl_app`,
`CREATE SCHEMA IF NOT EXISTS msl AUTHORIZATION msl_app`, `search_path`, `REVOKE CREATE ON SCHEMA
public FROM PUBLIC`. `deploy.md` en español con build, migración explícita
`docker compose -f docker-compose.prod.yml run --rm msl node dist/server/migrate.js`, `up -d`,
primer admin, Nginx (`nginx -t`), comprobación con
`(set -a; . ./.env; set +a; curl -s "http://127.0.0.1:${MSL_HOST_PORT:-3000}/ready")`, la nota de que cambiar `MSL_HOST_PORT`
obliga a editar el `upstream` de `deploy/nginx/msl.conf` al mismo puerto (Nginx no lee variables de
entorno), actualización y rollback.

**Files**
- `Dockerfile` — nuevo
- `docker-compose.prod.yml` — nuevo
- `deploy/nginx/msl.conf` — nuevo
- `docs/db/provision.sql` — nuevo
- `docs/deploy.md` — nuevo

**Acceptance**

1. **WHEN** `docker build -t msl:local .` runs **THE SYSTEM SHALL** exit 0 and the image SHALL run as user `node`.
2. **WHEN** the image runs with `-p 127.0.0.1:3300:3000` and the local `.env` **THE SYSTEM SHALL** pass `pnpm smoke --url http://127.0.0.1:3300`.
3. **WHEN** `docker compose -f docker-compose.prod.yml config --quiet` runs **THE SYSTEM SHALL** exit 0.
4. **WHEN** `deploy/nginx/msl.conf` is read **THE SYSTEM SHALL** contain `proxy_buffering off` for `/api/events`, and `docs/db/provision.sql` SHALL contain `CREATE SCHEMA IF NOT EXISTS msl`.
5. **WHEN** `docs/deploy.md` is read **THE SYSTEM SHALL** contain the explicit migration command `node dist/server/migrate.js`.

**Verify**

```bash
docker build -t msl:local .
test "$(docker image inspect --format '{{.Config.User}}' msl:local)" = node
status=0; docker rm -f msl-smoke >/dev/null 2>&1 || status=$?; test "$status" -le 1
docker run -d --name msl-smoke -p 127.0.0.1:3300:3000 --env-file .env msl:local
pnpm smoke --url http://127.0.0.1:3300
docker rm -f msl-smoke
docker compose -f docker-compose.prod.yml config --quiet
grep -q 'proxy_buffering off' deploy/nginx/msl.conf
grep -q 'CREATE SCHEMA IF NOT EXISTS msl' docs/db/provision.sql
grep -q 'node dist/server/migrate.js' docs/deploy.md
pnpm lint
```

**Checkpoint**

```bash
git add -A && git commit -m "step 18: docker y despliegue"
git tag step-18-despliegue
```

---

## Epic acceptance

El epic está terminado cuando todas sus tareas están `done` **y**:

1. **WHEN** the full Playwright suite runs against the built server **THE SYSTEM SHALL** exit 0 with the admin, monitoring and accessibility specs passing.
2. **WHEN** `docker build -t msl:local .` runs after the full suite **THE SYSTEM SHALL** exit 0.

```bash
pnpm db:up
pnpm typecheck && pnpm lint && pnpm test
pnpm build && pnpm test:e2e
docker build -t msl:local .
```

## Pitfalls

- **Instalar el CLI de shadcn o Radix** — no están en la lista verificada; las primitivas son nativas en `ui.tsx`.
- **Usar `dark:` con colores propios** — el tema solo cambia variables; un `dark:bg-…` rompe el contraste verificado.
- **Refetch en cada evento SSE** — 50 sistemas × 2 eventos/min saturan la API; usa `setQueryData`.
- **E2E contra un build viejo** — Playwright arranca `dist/server/index.js`; ejecuta `pnpm build` antes.
- **`waitForTimeout` en E2E** — vuelve flaky el ciclo de estados; espera atributos con timeout.
- **Publicar el contenedor en `0.0.0.0`** — el servidor es compartido; siempre `127.0.0.1` detrás de Nginx.

## Before moving on

- [ ] Todas las tareas del epic están `done` en `tasks.json` — ninguna `in_progress`.
- [ ] Pasaron todos los comandos `verify` de cada tarea, no solo el primero.
- [ ] Ningún comando `verify` se editó ni se saltó.
- [ ] **Cada tarea tiene su etiqueta `checkpoint`** — `git tag -l 'step-*'` lista `step-12-tema` … `step-18-despliegue`.
- [ ] El gate pasa limpio desde la raíz del proyecto.
- [ ] Cada contrato "Produced" existe con la firma indicada.
- [ ] Ningún archivo fuera del subárbol fue modificado.
- [ ] `.env.example` no cambia salvo que se documente `MSL_IMAGE_TAG` (opcional; el default es `local`).
- [ ] Un commit por tarea con el mensaje `step N: …` de su Checkpoint, seguido de su etiqueta.
