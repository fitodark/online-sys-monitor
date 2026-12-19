# Epic 01: Núcleo del servidor

> Al terminar existe un servidor Hono ejecutable con `/health`, la base de datos `msl` con su
> esquema y migraciones, usuarios con CLI, sesión JWT con roles y CSRF, y la API de sistemas.

| | |
|---|---|
| **Epic id** | `01-nucleo-servidor` |
| **Tasks** | `E1-T1` … `E1-T6` |
| **Depends on** | nada — empieza aquí (tras el Bootstrap de `blueprint.md` §10) |
| **Unlocks** | `02-motor-monitoreo`, `03-interfaz-despliegue` |
| **Parallel with** | ninguno |

No necesitas ningún otro archivo para completar este epic. Todo lo de abajo se repite a propósito.

---

## Stack

Hono 5 sobre Node 24 · TypeScript 6 · Tailwind 4 (solo a partir del epic 03) · PostgreSQL 18
(esquema `msl`) · Drizzle ORM + postgres.js · JWT HS256 (jose) en cookie httpOnly · Docker.
Gestor de paquetes: `pnpm`. Runtime fijado en `.nvmrc` (24.24.0). Las versiones de dependencias
están en `package.json` y el lockfile — léelas, nunca las adivines. **No instales paquetes nuevos.**

| Tarea | Comando |
|---|---|
| Dev | `pnpm dev` |
| Typecheck | `pnpm typecheck` |
| Lint | `pnpm lint` (`pnpm lint:fix` para corregir) |
| Prueba (un archivo) | `pnpm test tests/server/<archivo>.test.ts` |
| Build + humo | `pnpm build` · `pnpm smoke` |
| Migraciones | `pnpm db:generate` · `pnpm db:migrate` · `pnpm db:check` |
| Servicio local (Postgres 18.7, `127.0.0.1:55432`) | `pnpm db:up` / `pnpm db:down` |

**Gate:** `pnpm typecheck && pnpm lint && pnpm test` pasa antes de marcar cualquier tarea como hecha.

Las tareas que prueban contra la base de datos arrancan Postgres primero con `pnpm db:up`. El
`docker-compose.yml` que lo define llegó desde `workspace/` y ya está en la raíz: no lo escribes y
nunca sustituyes la BD real por un falso.

## Directory subtree

```
src/server/
  env.ts                 # NUEVO (T1); se amplía en T2, T4, T6: loadConfig() y rawEnv()
  app.ts                 # NUEVO (T1); editado en T5, T6: createApp(deps)
  index.ts               # NUEVO (T1); editado en T5: entrada del proceso
  migrate.ts             # NUEVO (T2): migrador programático
  db/schema.ts           # NUEVO (T2): esquema msl
  db/client.ts           # NUEVO (T2): createDb(url)
  security.ts            # NUEVO (T3): scrypt + AES-256-GCM
  users/users.ts         # NUEVO (T3): repositorio + runUserCreate/runUserDisable
  cli/user-create.ts     # NUEVO (T3)
  cli/user-disable.ts    # NUEVO (T3)
  auth/session.ts        # NUEVO (T4): JWT + cookie
  auth/middleware.ts     # NUEVO (T4): requireSession, authorize, requireAction, csrfGuard
  auth/routes.ts         # NUEVO (T5): login/logout/me + limitador
  audit.ts               # NUEVO (T5): writeAudit
  systems/repo.ts        # NUEVO (T6): CRUD + toSystemSummary
  systems/routes.ts      # NUEVO (T6): /api/systems
src/web/
  index.html             # NUEVO (T1): entrada Vite mínima
  main.tsx               # NUEVO (T1): monta un <h1>
drizzle/                 # GENERADO (T2) por `pnpm db:generate`; nombres los elige drizzle-kit
tests/server/
  security-users.test.ts # T3
  session.test.ts        # T4
  auth.test.ts           # T5
  systems.test.ts        # T6
# ya en la raíz desde workspace/, solo lectura: package.json, tsconfig*.json, vite.config.ts,
# vitest.config.ts, drizzle.config.ts, docker-compose.yml, tests/setup/global-setup.ts,
# tests/helpers/db.ts, scripts/smoke-health.ts, scripts/db-check.ts, .env.example
```

Todo lo que está fuera de este subárbol queda fuera de alcance. Si una tarea parece requerir
editar un archivo no listado, detente e informa.

## Data model touched here

Todas las tablas en el esquema `msl`; PK `uuid` con `gen_random_uuid()`; fechas `timestamptz`.
El esquema Drizzle completo (copiar tal cual en `src/server/db/schema.ts`) está en
`blueprint.md` §4 — es la única excepción a "no leas el blueprint", porque es código literal.

| Entidad | Campos | Notas |
|---|---|---|
| `users` | `id`, `username` (único, minúsculas), `password_hash`, `role` (`admin`/`viewer`), `token_version`, `is_active`, `last_login_at`, `created_at`, `updated_at` | se desactiva, nunca se borra |
| `systems` | `id`, `name`, `environment` (`PROD`/`QA`/`DEV`), `health_url`, `ready_url`, `interval_seconds` (10..3600, def. 30), `timeout_ms` (500..30000, def. 5000), `allow_self_signed`, `auth_header_name`, `auth_header_value_enc`, `is_paused`, `current_status`, `consecutive_failures`, `last_checked_at`, `last_version`, `last_commit`, `last_error_code`, `deleted_at`, timestamps | nombre único entre no borrados (índice parcial) |
| `checks` | `system_id`, `checked_at`, `raw_status`, `health_*`, `ready_*`, `version`, `commit` | lo escribe el epic 02 |
| `incidents` | `system_id`, `status` (`DOWN`/`DEGRADED`), `started_at`, `ended_at`, `first_error_code`, `last_error_code` | máx. uno abierto por sistema; T6 los cierra al pausar/borrar |
| `audit_events` | `actor_id`, `actor_ip`, `action`, `target_type`, `target_id`, `occurred_at`, `metadata` | solo-inserción; nunca secretos en `metadata` |

## Contracts

**Consumed** — ya existe, no lo reconstruyas:

| De | Interfaz | Garantía |
|---|---|---|
| `workspace/` | `tests/helpers/db.ts` → `TEST_DATABASE_URL`, `createTestSql()`, `resetDb(sql)` | trunca las 5 tablas de `msl` en `msl_test` |
| `workspace/` | `tests/setup/global-setup.ts` | recrea el esquema `msl` en `msl_test` desde `drizzle/` antes de las pruebas |
| `workspace/` | `pnpm smoke` (`scripts/smoke-health.ts`) | arranca `dist/server/index.js` y comprueba `/health`, `/`, `/login`, `/api/does-not-exist` |
| `workspace/` | `pnpm db:check` (`scripts/db-check.ts`) | exige las 5 tablas + `msl.__drizzle_migrations` |

**Produced** — los epics siguientes dependen de estas firmas:

| Export | Firma | Usado por |
|---|---|---|
| `src/server/env.ts` → `loadConfig`, `rawEnv`, `AppConfig` | `loadConfig(source?: Record<string, string \| undefined>): AppConfig` | 02, 03 |
| `src/server/db/client.ts` → `createDb`, `Db` | `createDb(url: string): { sql: postgres.Sql; db: Db }` | 02 |
| `src/server/app.ts` → `createApp`, `AppDeps` | `createApp(deps: AppDeps): Hono` con `AppDeps = { config; db; now?; publish? }` | 02 |
| `src/server/auth/middleware.ts` → `requireSession`, `requireAction`, `authorize`, `errorBody` | middlewares de Hono | 02 |
| `src/server/security.ts` → `encryptSecret`, `decryptSecret` | `(plain, keyB64) => string` / `(value, keyB64) => string` | 02 |
| `src/server/systems/repo.ts` → `SystemSummary`, `toSystemSummary`, `getAuthHeader`, `MslEvent` | ver §5 del blueprint | 02, 03 |
| `src/server/audit.ts` → `writeAudit` | `(dbOrTx, entry) => Promise<void>` | 02 |
| `dist/server/cli/user-create.js` | CLI `--username <u> --role admin\|viewer`, contraseña en `MSL_NEW_USER_PASSWORD` | 03 (`e2e/prepare.ts`) |

**Forma del resumen de sistema (`SystemSummary`):** `id`, `name`, `environment`, `healthUrl`,
`readyUrl`, `intervalSeconds`, `timeoutMs`, `allowSelfSigned`, `authHeaderName`, `hasAuthHeader`,
`isPaused`, `status`, `consecutiveFailures`, `lastCheckedAt`, `lastVersion`, `lastCommit`,
`lastErrorCode`, `createdAt`, `updatedAt`. **Nunca** el valor del encabezado ni su texto cifrado.

**Envoltorio de error:** `{ "error": { "code", "message" } }` con `VALIDATION_FAILED` 400,
`UNAUTHENTICATED` 401, `INVALID_CREDENTIALS` 401, `FORBIDDEN` 403, `CSRF_REJECTED` 403,
`NOT_FOUND` 404, `CONFLICT` 409, `UNSUPPORTED_MEDIA_TYPE` 415, `RATE_LIMITED` 429, `INTERNAL` 500.

## Conventions that bite in this area

- Importaciones relativas **con** extensión `.ts` (`./app.ts`); sin alias. `tsc -p tsconfig.build.json` las reescribe a `.js`.
- `loadConfig()` solo se llama en `index.ts`, `migrate.ts` y `cli/*.ts`; importar `env.ts` no tiene efectos. `process.env` gana sobre `.env`; valores vacíos = ausentes.
- Cada paso añade a `loadConfig` solo sus variables (columna "Requerida desde el paso"): T1 `NODE_ENV`, `HOST`, `PORT`, `GIT_COMMIT` · T2 `DATABASE_URL`, `DATABASE_URL_TEST` · T4 `JWT_SECRET`, `SESSION_TTL_HOURS`, `COOKIE_SECURE`, `TRUST_PROXY` · T6 `MSL_ENCRYPTION_KEY`. `.env` ya trae todas.
- `src/server/db/schema.ts` no tiene importaciones relativas (drizzle-kit lo carga solo).
- Nunca inventes el nombre de un archivo de migración: es "la migración que emite `pnpm db:generate`".
- Auditoría en la misma transacción que la mutación; `metadata` sin contraseñas ni encabezados.
- Las mutaciones bajo `/api` exigen `Content-Type: application/json` y `Origin` = host.

Reglas completas del proyecto: `CLAUDE.md`. Reglas por área: `.claude/rules/server.md`,
`.claude/rules/database.md`, `.claude/rules/tests.md`. Ambas están en la raíz del proyecto desde
el Bootstrap.

---

## Tasks

Mismo orden que `tasks.json`. Ese orden es el orden de construcción: de arriba abajo.

### `E1-T1` — Andamiaje ejecutable: servidor Hono con /health y SPA mínima

**Depends on:** nada · **Priority:** p0 — metadato para recortes, no un orden

Primera acción: `pnpm lint:fix`, que reconcilia una vez el formato de los archivos copiados desde
`workspace/`. `env.ts` exporta `rawEnv()` (une `parseEnv` del `.env` —saltado si `NODE_ENV=test`—
con `process.env`, que gana) y `loadConfig()` con zod. `app.ts` añade cabeceras de seguridad
(CSP `default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline';
img-src 'self' data:; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'self';
form-action 'self'`, `nosniff`, `no-referrer`, `DENY`), `GET /health` →
`{ status: "ok", version, commit }` con la versión leída de
`new URL("../../package.json", import.meta.url)`, un 404 JSON para `/api/*`, `serveStatic` de
`./dist/public` y fallback a `index.html`. `index.html` con `lang="es"`, `<div id="root">` y
`<script type="module" src="./main.tsx">`; `main.tsx` monta un `<h1>MSL — Monitor de Sistemas en Línea</h1>`.

**Files**
- `src/server/env.ts` — nuevo
- `src/server/app.ts` — nuevo
- `src/server/index.ts` — nuevo
- `src/web/index.html` — nuevo
- `src/web/main.tsx` — nuevo

**Acceptance**

1. **WHEN** `pnpm build` runs **THE SYSTEM SHALL** exit 0 and produce `dist/server/index.js` and `dist/public/index.html`.
2. **WHEN** `pnpm smoke` starts the built server on a free port **THE SYSTEM SHALL** answer `GET /health` with 200 and a JSON body whose `status` is `"ok"`, whose `version` equals the `version` in `package.json` and whose `commit` is `null` or a string.
3. **WHEN** `pnpm smoke` requests `/` and `/login` **THE SYSTEM SHALL** answer 200 with `text/html` containing `<div id="root">`.
4. **WHEN** `pnpm smoke` requests `GET /api/does-not-exist` **THE SYSTEM SHALL** answer 404 with a JSON body whose `error.code` is `NOT_FOUND` instead of the SPA page.
5. **WHEN** `pnpm lint` and `pnpm typecheck` run **THE SYSTEM SHALL** exit 0 on the tree that includes every file copied from `workspace/`.

**Verify**

```bash
pnpm lint
pnpm typecheck
pnpm build
test -f dist/server/index.js
test -f dist/public/index.html
pnpm smoke
```

**Checkpoint**

```bash
git add -A && git commit -m "step 1: andamiaje ejecutable"
git tag step-01-andamiaje
```

### `E1-T2` — Base de datos local, esquema msl y primera migración

**Depends on:** `E1-T1` · **Priority:** p0

Copia el esquema de `blueprint.md` §4 en `schema.ts`. `client.ts` exporta `createDb(url)` con
`postgres(url, { max: 10, idle_timeout: 20, connect_timeout: 10, onnotice: () => {} })` y
`drizzle(sql, { schema })`. `migrate.ts` aplica con `migrationsFolder: "drizzle"`,
`migrationsSchema: "msl"`, `migrationsTable: "__drizzle_migrations"`, imprime
`migrations applied` y sale con 1 ante error. Genera y aplica en este orden: `pnpm db:up`,
`pnpm db:generate`, `sed -i 's/CREATE SCHEMA "msl";/CREATE SCHEMA IF NOT EXISTS "msl";/' drizzle/*.sql`
(única edición manual permitida, antes de aplicar), `pnpm db:migrate`. `index.ts` aún no abre
conexión.

**Files**
- `src/server/db/schema.ts` — nuevo
- `src/server/db/client.ts` — nuevo
- `src/server/migrate.ts` — nuevo
- `src/server/env.ts` — edit: `DATABASE_URL` (obligatoria), `DATABASE_URL_TEST` (opcional)
- `drizzle/**` — generado por `pnpm db:generate`

**Acceptance**

1. **WHEN** `pnpm db:up` runs **THE SYSTEM SHALL** exit 0 only after the `db` service healthcheck `pg_isready -h 127.0.0.1` passes, with Postgres published on `127.0.0.1:55432`.
2. **WHEN** `pnpm db:migrate` runs against the `msl` database **THE SYSTEM SHALL** exit 0 and `pnpm db:check` SHALL report `msl.users`, `msl.systems`, `msl.checks`, `msl.incidents`, `msl.audit_events` and `msl.__drizzle_migrations` as present and `drizzle.__drizzle_migrations` and `public.__drizzle_migrations` as absent.
3. **WHEN** `pnpm db:migrate` runs a second time **THE SYSTEM SHALL** exit 0 without applying any migration again.
4. **WHEN** the SQL files in `drizzle/` are searched for the literal `CREATE SCHEMA "msl";` **THE SYSTEM SHALL** find no match, because the generated statement reads `CREATE SCHEMA IF NOT EXISTS "msl";`.
5. **WHEN** `pnpm smoke` runs after this step **THE SYSTEM SHALL** still pass with `DATABASE_URL` now required by `loadConfig`.

**Verify**

```bash
pnpm db:up
pnpm db:migrate
pnpm db:migrate
pnpm db:check
status=0; grep -l 'CREATE SCHEMA "msl";' drizzle/*.sql || status=$?; test "$status" -eq 1
pnpm lint
pnpm typecheck
pnpm build
node dist/server/migrate.js
pnpm smoke
```

**Checkpoint**

```bash
git add -A && git commit -m "step 2: base de datos y esquema"
git tag step-02-base-datos
```

### `E1-T3` — Seguridad (scrypt, AES-256-GCM) y usuarios con CLI

**Depends on:** `E1-T2` · **Priority:** p0

`security.ts`: `hashPassword` → `scrypt$16384$8$1$<salt_b64>$<hash_b64>` (sal 16 bytes, clave 64),
`verifyPassword` con `timingSafeEqual`; `encryptSecret` → `v1:<iv_b64>:<tag_b64>:<ct_b64>`
(AES-256-GCM, IV 12 bytes), `decryptSecret` lanza ante formato, clave o etiqueta inválidos.
`users.ts`: repositorio y `runUserCreate`/`runUserDisable` que devuelven el código de salida
(0 ok · 1 uso/validación · 2 ya existe · 3 no encontrado). Las entradas CLI responden a `--help`
con el uso y exit 0 **antes** de `loadConfig()`; si no, leen la contraseña de
`rawEnv().MSL_NEW_USER_PASSWORD` (≥ 12). No uses bcrypt ni argon2.

**Files**
- `src/server/security.ts` — nuevo
- `src/server/users/users.ts` — nuevo
- `src/server/cli/user-create.ts` — nuevo
- `src/server/cli/user-disable.ts` — nuevo
- `tests/server/security-users.test.ts` — nuevo

**Acceptance**

1. **WHEN** `hashPassword` hashes a password **THE SYSTEM SHALL** return a string of the form `scrypt$N$r$p$salt$hash`, and `verifyPassword` SHALL return true for that password and false for any other.
2. **WHEN** `encryptSecret` encrypts a value with a 32-byte key **THE SYSTEM SHALL** return `v1:<iv_b64>:<tag_b64>:<ct_b64>`, `decryptSecret` SHALL return the original value, and decrypting an altered ciphertext SHALL throw.
3. **WHEN** `runUserCreate` receives `--username Ana.Ops --role admin` with a password of 12 or more characters **THE SYSTEM SHALL** insert one `msl.users` row with username `ana.ops`, role `admin` and `token_version` 0, and return exit code 0.
4. **WHEN** `runUserCreate` receives an existing username **THE SYSTEM SHALL** return exit code 2 and insert nothing, and WHEN the password is missing or shorter than 12 characters it SHALL return exit code 1.
5. **WHEN** `runUserDisable` disables an active user **THE SYSTEM SHALL** set `is_active` to false, increment `token_version` by 1 and return 0, and for an unknown username it SHALL return exit code 3.
6. **WHEN** `pnpm user:create --help` and `pnpm user:disable --help` run **THE SYSTEM SHALL** exit 0 and print usage without connecting to the database.

**Verify**

```bash
pnpm db:up
pnpm test tests/server/security-users.test.ts
pnpm user:create --help
pnpm user:disable --help
status=0; grep -rnE '\.(skip|only)\(' tests || status=$?; test "$status" -eq 1
pnpm lint
pnpm typecheck
```

**Checkpoint**

```bash
git add -A && git commit -m "step 3: seguridad y usuarios"
git tag step-03-seguridad-usuarios
```

### `E1-T4` — Sesión JWT, autorización y guardia CSRF

**Depends on:** `E1-T3` · **Priority:** p0

`session.ts`: HS256 con `jose`, claims `sub`, `role`, `tv`, `exp` = ahora + `SESSION_TTL_HOURS`;
cookie `msl_session` con `HttpOnly`, `SameSite=Strict`, `Path=/`, `Max-Age`, y `Secure` si
`COOKIE_SECURE=true` (helpers de `hono/cookie`). `middleware.ts`: `requireSession` recarga el
usuario en cada petición y rechaza si no existe, está inactivo o `tv` ≠ `token_version`;
`authorize(actor, action)` es el único punto de decisión (`viewer` solo `system.read`);
`csrfGuard` para `POST|PUT|PATCH|DELETE`. La prueba monta una app Hono mínima con estos middlewares.

**Files**
- `src/server/auth/session.ts` — nuevo
- `src/server/auth/middleware.ts` — nuevo
- `src/server/env.ts` — edit: `JWT_SECRET` (≥ 32), `SESSION_TTL_HOURS` (1..24, def. 8), `COOKIE_SECURE`, `TRUST_PROXY`
- `tests/server/session.test.ts` — nuevo

**Acceptance**

1. **WHEN** `createSessionToken` signs a user and `verifySessionToken` reads it with the same `JWT_SECRET` **THE SYSTEM SHALL** return the claims `sub`, `role` and `tv`, and SHALL reject a token signed with another secret or past its `exp`.
2. **WHEN** a request without a valid `msl_session` cookie reaches a route guarded by `requireSession` **THE SYSTEM SHALL** answer 401 with `error.code` `UNAUTHENTICATED`.
3. **WHEN** the token's `tv` differs from the user's `token_version`, or the user's `is_active` is false, **THE SYSTEM SHALL** answer 401 with `error.code` `UNAUTHENTICATED`.
4. **WHEN** `authorize` is evaluated **THE SYSTEM SHALL** allow `viewer` only `system.read` and allow `admin` every action, and a route guarded by `requireAction` SHALL answer 403 with `error.code` `FORBIDDEN` for a denied action.
5. **WHEN** a `POST` reaches the CSRF guard without `Content-Type: application/json` **THE SYSTEM SHALL** answer 415 with `error.code` `UNSUPPORTED_MEDIA_TYPE`, and WHEN its `Origin` host differs from the request host it SHALL answer 403 with `error.code` `CSRF_REJECTED`.

**Verify**

```bash
pnpm db:up
pnpm test tests/server/session.test.ts
status=0; grep -rnE '\.(skip|only)\(' tests || status=$?; test "$status" -eq 1
pnpm lint
pnpm typecheck
pnpm build
node dist/server/cli/user-create.js --help
pnpm smoke
```

**Checkpoint**

```bash
git add -A && git commit -m "step 4: sesion y autorizacion"
git tag step-04-sesion
```

### `E1-T5` — Login, logout y me con auditoría

**Depends on:** `E1-T4` · **Priority:** p0

`audit.ts` elimina de `metadata` las claves que coincidan con
`/password|authorization|authheadervalue|token|secret|cookie/i` antes de insertar. `routes.ts`:
`POST /login` (zod; limitador en memoria creado dentro de la fábrica, 10 intentos por IP por 60 s
con reloj `deps.now`; ante usuario inexistente ejecuta `verifyPassword` contra un hash ficticio),
`POST /logout` (204, `Max-Age=0`), `GET /me`. IP: primera entrada de `X-Forwarded-For` si
`TRUST_PROXY=true`, si no `getConnInfo` en try/catch (`"unknown"` en pruebas). `app.ts` pasa a
`AppDeps = { config, db, now? }`, monta `/api/auth` y `csrfGuard` en `/api/*`; `index.ts` crea la BD.
`requireSession` se monta por sub-router (`/api/auth/me`, `/api/auth/logout` aquí; `/api/systems/*`,
`/api/events` y reportes después), **nunca en `/api/*`**, para que un `/api/*` sin ruta siga
respondiendo 404 `NOT_FOUND` en `pnpm smoke`. El `app.all("/api/*")` 404 del paso 1 se registra
**después** de todos los `app.route(...)` (Hono resuelve en orden de registro).

**Files**
- `src/server/auth/routes.ts` — nuevo
- `src/server/audit.ts` — nuevo
- `src/server/app.ts` — edit: `AppDeps`, rutas de auth, CSRF
- `src/server/index.ts` — edit: `createDb` y cierre
- `tests/server/auth.test.ts` — nuevo

**Acceptance**

1. **WHEN** `POST /api/auth/login` receives valid credentials of an active user **THE SYSTEM SHALL** answer 200 with `{ user: { id, username, role } }`, set an `msl_session` cookie with `HttpOnly`, `SameSite=Strict` and `Path=/`, update `last_login_at` and write one `auth.login` row to `msl.audit_events`.
2. **WHEN** the password is wrong or the user is disabled **THE SYSTEM SHALL** answer 401 with `error.code` `INVALID_CREDENTIALS`, set no cookie and write one `auth.login_failed` audit row whose `metadata` contains no password.
3. **WHEN** one client IP sends an 11th login attempt within 60 seconds **THE SYSTEM SHALL** answer 429 with `error.code` `RATE_LIMITED`.
4. **WHEN** `GET /api/auth/me` is called with the cookie from a successful login **THE SYSTEM SHALL** answer 200 with the same user, and `POST /api/auth/logout` SHALL answer 204 and expire the cookie with `Max-Age=0`.
5. **WHEN** `COOKIE_SECURE` is `true` **THE SYSTEM SHALL** add the `Secure` attribute to the session cookie.

**Verify**

```bash
pnpm db:up
pnpm test tests/server/auth.test.ts
pnpm test
status=0; grep -rnE '\.(skip|only)\(' tests || status=$?; test "$status" -eq 1
pnpm lint
pnpm typecheck
pnpm build
pnpm smoke
```

**Checkpoint**

```bash
git add -A && git commit -m "step 5: login con auditoria"
git tag step-05-login
```

### `E1-T6` — API de sistemas (CRUD, pausa, borrado lógico, encabezado cifrado)

**Depends on:** `E1-T5` · **Priority:** p0

`repo.ts`: `toSystemSummary` (nunca el valor ni el cifrado), CRUD, `updateSystem` con semántica
`authHeaderValue` ausente = conservar, `null` = eliminar nombre y valor, string = reemplazar;
`pauseSystem` (`PAUSED`), `resumeSystem` (`UNKNOWN`, contador 0) y `softDeleteSystem` cierran el
incidente abierto; `getAuthHeader(row, key)` para el motor; tipo `MslEvent`. `routes.ts`: GET lista,
POST (201), GET/PATCH/DELETE por id, `/pause`, `/resume`; validación zod con los límites de la
tabla de datos; auditoría en la misma transacción; `deps.publish?.(evento)` tras cada mutación
(`system.updated` o `system.deleted`). `AppDeps` añade `publish?`.

**Files**
- `src/server/systems/repo.ts` — nuevo
- `src/server/systems/routes.ts` — nuevo
- `src/server/app.ts` — edit: monta `/api/systems`, `publish?` en `AppDeps`
- `src/server/env.ts` — edit: `MSL_ENCRYPTION_KEY` (base64 de 32 bytes)
- `tests/server/systems.test.ts` — nuevo

**Acceptance**

1. **WHEN** an admin sends `POST /api/systems` with a valid body **THE SYSTEM SHALL** answer 201 with a system summary whose `status` is `UNKNOWN` and whose `hasAuthHeader` is true only if `authHeaderValue` was sent, and SHALL write one `system.create` audit row.
2. **WHEN** a body has an invalid URL, an `intervalSeconds` outside 10–3600 or a `timeoutMs` outside 500–30000 **THE SYSTEM SHALL** answer 400 with `error.code` `VALIDATION_FAILED`, and a name already used by a non-deleted system SHALL answer 409 with `error.code` `CONFLICT`.
3. **WHEN** system summaries are returned by `GET /api/systems` or `GET /api/systems/:id`, or audit metadata is written, **THE SYSTEM SHALL** NOT include the plaintext auth header value, and `msl.systems.auth_header_value_enc` SHALL start with `v1:`.
4. **WHEN** `PATCH /api/systems/:id` omits `authHeaderValue` **THE SYSTEM SHALL** keep the stored value, WHEN it sends `null` it SHALL remove it, and WHEN it sends a string it SHALL replace it.
5. **WHEN** a viewer calls `POST /api/systems`, `PATCH`, `DELETE`, `/pause` or `/resume` **THE SYSTEM SHALL** answer 403 with `error.code` `FORBIDDEN`, and an unknown or soft-deleted id SHALL answer 404 with `error.code` `NOT_FOUND`.
6. **WHEN** an admin pauses, resumes and deletes a system **THE SYSTEM SHALL** report `status` `PAUSED`, then `UNKNOWN` with `consecutiveFailures` 0, then set `deleted_at` while keeping the row, writing `system.pause`, `system.resume` and `system.delete` audit rows.

**Verify**

```bash
pnpm db:up
pnpm test tests/server/systems.test.ts
pnpm test
status=0; grep -rnE '\.(skip|only)\(' tests || status=$?; test "$status" -eq 1
pnpm lint
pnpm typecheck
pnpm build
pnpm smoke
```

**Checkpoint**

```bash
git add -A && git commit -m "step 6: api de sistemas"
git tag step-06-api-sistemas
```

---

## Epic acceptance

El epic está terminado cuando todas sus tareas están `done` **y**:

1. **WHEN** the full Vitest suite runs against `msl_test` **THE SYSTEM SHALL** exit 0 with the security, session, auth and systems tests passing.
2. **WHEN** `pnpm smoke` starts the built server after `E1-T6` **THE SYSTEM SHALL** answer `GET /health` with 200 using only the variables already present in the `.env` copied from `.env.example`.

```bash
pnpm db:up
pnpm typecheck && pnpm lint && pnpm test
pnpm build && pnpm smoke
```

## Pitfalls

- **Llamar `loadConfig()` al importar un módulo** — rompe las pruebas y el `--help` de la CLI; solo `index.ts`, `migrate.ts` y `cli/*.ts` lo llaman.
- **Exigir variables de pasos posteriores** — `loadConfig` en T1 no conoce `JWT_SECRET`; cada tarea añade solo las suyas.
- **Olvidar el `sed` de T2** — el migrador crea el esquema `msl` antes de aplicar, y un `CREATE SCHEMA "msl";` sin `IF NOT EXISTS` falla.
- **Filtrar el encabezado de autorización** — revisa respuestas, logs y `audit_events.metadata`; la prueba de T6 lo busca.
- **Un `Origin` distinto del host en pruebas** — `app.request()` no envía `Origin`; las pruebas de CSRF lo ponen a mano.

## Before moving on

- [ ] Todas las tareas del epic están `done` en `tasks.json` — ninguna `in_progress`.
- [ ] Pasaron todos los comandos `verify` de cada tarea, no solo el primero.
- [ ] Ningún comando `verify` se editó ni se saltó.
- [ ] **Cada tarea tiene su etiqueta `checkpoint`** — `git tag -l 'step-*'` lista `step-01-andamiaje` … `step-06-api-sistemas`.
- [ ] El gate pasa limpio desde la raíz del proyecto.
- [ ] Cada contrato "Produced" existe con la firma indicada.
- [ ] Ningún archivo fuera del subárbol fue modificado (salvo el formato de `pnpm lint:fix` en T1).
- [ ] `.env.example` no cambia: ya trae todas las variables de este epic.
- [ ] Un commit por tarea con el mensaje `step N: …` de su Checkpoint, seguido de su etiqueta.
