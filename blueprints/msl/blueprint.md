# MSL — Monitor de Sistemas en Línea — Blueprint

> Generado por The Architect el 2026-12-17
> Shape: internal-tool · `knowledge/shapes/internal-tool.md` (con motor de sondeo en proceso)
> Runtime track: ts-node · `knowledge/runtime-tracks/ts-node.md`
> Modo de emisión: bundle (`blueprints/msl/`: `blueprint.md`, `tasks.json`, `epics/`, `workspace/`)
> Versión del blueprint: 1
> Versiones verificadas por última vez: 2026-12-17 — procedencia por paquete en §11

---

## 1. Visión general y no-objetivos

### Visión

MSL es una herramienta web interna para el equipo de TI/operaciones. Un administrador da de alta
cada sistema de la organización con sus URLs `/health` y `/ready` (que responden
`{"status":"ok","version":"1.0.0","commit":null}`). El **servidor** del MSL —nunca el navegador—
sondea ambas URLs cada 30 s, guarda cada resultado en PostgreSQL 18 (servidor aparte, base `msl`,
esquema `msl`) y empuja los cambios por SSE a un panel visual: cada sistema en verde (En línea),
ámbar (Degradado: `/health` bien pero `/ready` falla) o rojo (Caído), con el código de error
(`HTTP_503`, `TIMEOUT`, `ECONNREFUSED`, `DEPTH_ZERO_SELF_SIGNED_CERT`, `STATUS_NOT_OK`…), la versión
y el commit desplegado.

Arranca con ~20 sistemas y está dimensionado para 50, en servidores propios o ajenos, algunos con
HTTPS autofirmado y algunos protegidos por un token de autorización. Corre como **un contenedor
Docker** en un servidor Ubuntu que comparte con otras aplicaciones, detrás del Nginx existente.

### Usuarios

| Persona | Qué viene a hacer | Frecuencia |
|---|---|---|
| Operador de TI (`viewer`) | Mirar el panel, ver qué sistema está caído, con qué código y qué commit corre | Diaria, panel abierto todo el día |
| Administrador del MSL (`admin`) | Dar de alta/editar/pausar/borrar sistemas, forzar un chequeo | Semanal |
| Responsable de un sistema | Abrir el detalle: latencia, incidentes, últimas respuestas | Cuando su sistema falla |

### Objetivos — alcance v1

1. Registro de sistemas con URL de health obligatoria, ready opcional, intervalo (10–3600 s),
   timeout, encabezado de autorización opcional cifrado y opción de TLS autofirmado.
2. Sondeo del lado del servidor cada 30 s con clasificación exacta (§5) y umbral de 3 fallos.
3. Panel visual en vivo por SSE: KPIs, tarjetas por sistema con estado, sparkline de latencia,
   barra de 24 h, versión, commit y antigüedad del último chequeo; temas claro/oscuro/sistema.
4. Historial: incidentes abiertos/cerrados y chequeos con código HTTP, error y extracto de respuesta.
5. Inicio de sesión con usuario y contraseña (JWT en cookie httpOnly), roles `admin` y `viewer`,
   auditoría de cada cambio.
6. El MSL expone su propio `/health` y `/ready` con el mismo formato, para poder monitorearse.

### No-objetivos — fuera del alcance de v1

| No se construye | Por qué no ahora | Revisar cuando |
|---|---|---|
| Alertas por correo, Teams o Slack | El usuario pidió "basta con ver en rojo"; la tabla `incidents` ya deja la base para v2 | El equipo pierda una caída por no estar mirando el panel |
| SSO / LDAP / Active Directory | Usuario y contraseña con JWT es lo confirmado; un IdP añade integración y dependencia | Más de ~15 usuarios o auditoría exija identidad corporativa |
| Gestión de usuarios por UI | Pocos usuarios; los scripts `user:create` / `user:disable` bastan y no abren superficie de ataque | Altas/bajas más de una vez al mes |
| Página de estado pública | Herramienta interna; exponerla cambia el modelo de seguridad | Negocio pida comunicar estado a clientes |
| Monitores TCP, ping o búsqueda de palabra clave | Los sistemas ya exponen `/health` y `/ready` con formato JSON | Haya sistemas sin endpoint HTTP de salud |
| Multi-instancia / alta disponibilidad del MSL | El bus SSE y el planificador viven en memoria; dos instancias duplican sondeos | Se requiera SLA sobre el propio monitor |
| PM2 | Un único camino de despliegue (Docker) reduce variantes que probar | Se prohíba Docker en el servidor |
| Multi-tenant | Una sola organización | Otra área quiera su propio MSL aislado |
| Métricas tipo Prometheus | El panel y los logs JSON cubren la necesidad | Exista un stack de observabilidad que las consuma |

**El constructor no implementa nada de esta tabla**, aunque parezca una adición pequeña al trabajar
un paso vecino. Si un paso parece requerir un no-objetivo, es un defecto del blueprint: detente y
repórtalo en vez de ampliar el alcance.

### Métricas de éxito

| Métrica | Objetivo | Cómo se mide |
|---|---|---|
| Tiempo de detección de una caída | ≤ 2 min (3 fallos × 30 s + tick) | `incidents.started_at` − primer `checks.checked_at` no-UP de ese tramo |
| Frescura del panel | 0 tarjetas con insignia "Sin datos recientes" con el MSL sano | Insignia visible si `lastCheckedAt` > 90 s |
| Carga en el MSL con 50 sistemas | Un sondeo por sistema por intervalo, sin importar cuántos navegadores miren | `select count(*) from msl.checks where checked_at > now() - interval '1 hour'` ≈ 50 × 120 |
| Disponibilidad del propio MSL | `/ready` 200 el 99 % del mes | MSL registrado en sí mismo + verificador externo (§16) |

---

## 2. Stack tecnológico

**Runtime track: ts-node.** Esta tabla nombra *decisiones*, no versiones. Cada versión vive en §11.

| Capa | Decisión | Por qué esta, y no la alternativa |
|---|---|---|
| Lenguaje / runtime | TypeScript sobre Node.js LTS (línea fijada en §11) | El equipo prefiere Node; la línea LTS fijada tiene soporte largo y su imagen slim está verificada. La siguiente LTS es la actualización planificada; no se fija porque su etiqueta slim no se verificó. |
| Framework | Hono sobre `@hono/node-server`, un solo proceso | Sirve API, SSE y la SPA estática con una dependencia ligera; se descartó Next.js porque no hay SSR que justificar y duplicaría servidores. |
| Tiempo real | Server-Sent Events (`GET /api/events`) | Flujo unidireccional servidor→navegador, HTTP normal con la misma cookie, reconexión nativa de `EventSource`, cero dependencias. WebSockets se evaluó y se descartó: añade un protocolo bidireccional que nadie usa y más configuración de proxy. |
| Sondeo | `undici` `request` + `Agent` por opción TLS, en el servidor | Desde el navegador CORS oculta los códigos, los hosts internos pueden no ser alcanzables, N espectadores multiplican la carga, no hay historia sin nadie mirando y hay contenido mixto. |
| Estilos | Tailwind CSS (tokens CSS-first) | Tokens semánticos en un archivo; el cambio claro/oscuro es solo de variables. |
| Componentes | Primitivas propias estilo shadcn (cva + tailwind-merge) sobre elementos nativos | El CLI de shadcn instala `radix-ui`/`@radix-ui/*` y `tw-animate-css`, que no están en la lista verificada; `<dialog>`, `<select>` y checkbox nativos cubren la necesidad con accesibilidad de serie. |
| Base de datos | PostgreSQL 18 en servidor aparte; base `msl`, esquema `msl` | Decidido por el usuario; aislamiento por esquema propio y rol propio. Local: contenedor Postgres con la etiqueta de §11. |
| ORM / acceso | Drizzle ORM + postgres.js + migraciones `drizzle-kit generate` | SQL tipado, migraciones SQL commiteadas y aplicadas con el migrador programático; la línea de postgres.js fijada en §11 es contra la que se construyó la versión fijada de drizzle-orm. |
| Auth | Usuario/contraseña (scrypt de `node:crypto`) + JWT HS256 (`jose`) en cookie httpOnly SameSite=Strict | Pedido por el usuario; sin proveedor externo, revocación por `token_version`. |
| Trabajo en segundo plano | Planificador en proceso (tick de 1 s, límite de concurrencia propio) + retención horaria | 50 sistemas no justifican una cola externa; la regla de instancia única lo hace seguro. |
| Pagos | NOT APPLICABLE — herramienta interna sin cobro | — |
| Almacenamiento de archivos | NOT APPLICABLE — no se suben ni generan archivos | — |
| Correo / notificaciones | NOT APPLICABLE en v1 — alertas son no-objetivo (§1) | — |
| Hosting | Un contenedor Docker en el Ubuntu existente, detrás de su Nginx; BD en otro servidor | Convive con otras apps (publica solo en `127.0.0.1`); un solo camino de despliegue, sin PM2. |
| Gestor de paquetes | pnpm (vía corepack, versión en §11) | Default del track; `node_modules` estricto detecta dependencias fantasma. |

### Verificación de compatibilidad

Comprobado contra `knowledge/stack-compatibility.md`. Ninguna fila aplica, salvo:

- **"In-memory realtime state + horizontally scaled host"** — resuelto con una **regla dura de
  instancia única**: un contenedor, un proceso, nunca cluster ni réplicas (`docker-compose.prod.yml`
  no tiene clave `replicas`; regla en `CLAUDE.md`). El bus se crea con `createEventBus()` en
  `index.ts`, sin colecciones mutables a nivel de módulo.
- **"A second HTTP framework inside a full-stack framework"** — no aplica: no hay Next.js; Hono es el
  único servidor y la SPA son archivos estáticos.
- **Biome + Tailwind v4:** `biome.json` lleva `"css": { "parser": { "tailwindDirectives": true } }`.

---

## 3. Estructura de directorios

```
msl/
  .claude/                      # §19 — configuración del agente (copiada desde workspace/)
    settings.json
    rules/{server,database,web,tests}.md
    skills/{add-migration,add-api-route,deploy-ubuntu}/SKILL.md
  blueprints/msl/               # este bundle (documentación commiteada; excluido de toda herramienta)
  deploy/nginx/msl.conf         # paso 18 — server block para el Nginx existente (SSE sin buffer)
  docker/initdb/01-create-test-db.sql   # §19.6 — crea msl_test en el primer arranque del volumen
  docs/
    db/provision.sql            # paso 18 — para el DBA: rol msl_app, base msl, esquema msl
    deploy.md                   # paso 18 — despliegue en Ubuntu paso a paso
  drizzle/                      # SQL generado por `pnpm db:generate` (nombres los elige drizzle-kit) + meta/
  e2e/
    fake-target.ts              # §19.6 — sistema monitoreado falso (puerto 3201), modos up/ready-down/down
    prepare.ts                  # §19.6 — reinicia msl_test y crea e2e-admin antes del servidor e2e
    admin.spec.ts               # paso 16 — login, alta/edición/pausa/borrado, detalle
    monitor.spec.ts             # paso 17 — UP → DEGRADED → DOWN → UP en vivo por SSE
    a11y.spec.ts                # paso 17 — axe en / y /systems/$systemId, temas claro y oscuro
  scripts/
    smoke-health.ts             # §19.6 — `pnpm smoke`: arranca dist/server/index.js y lo comprueba
    db-check.ts                 # §19.6 — `pnpm db:check`: tablas de §4 presentes en el esquema msl
  src/
    server/
      index.ts                  # punto de entrada: config, db, bus, planificador, retención, serve()
      app.ts                    # createApp(deps): /health, /ready, /api/*, estáticos + fallback SPA
      env.ts                    # loadConfig() con zod; rawEnv(); lee .env sin pisar process.env
      migrate.ts                # migrador programático (dev: tsx; prod: dist/server/migrate.js)
      logger.ts                 # paso 11 — logger JSON con redacción
      security.ts               # paso 3 — scrypt + AES-256-GCM
      audit.ts                  # paso 5 — writeAudit()
      probe.ts                  # paso 7 — undici, clasificación, códigos de error, dispatcher
      events.ts                 # paso 10 — createEventBus() + ruta SSE
      reports.ts                # paso 10 — summary, timeline, checks, incidents
      retention.ts              # paso 11 — borrado por lotes
      db/schema.ts              # §4 — esquema Drizzle (pgSchema "msl")
      db/client.ts              # createDb(url) → { sql, db }
      users/users.ts            # repositorio de usuarios + runUserCreate/runUserDisable
      cli/user-create.ts        # entrada CLI
      cli/user-disable.ts       # entrada CLI
      auth/session.ts           # JWT + cookie
      auth/middleware.ts        # requireSession, authorize, requireAction, csrfGuard, clientIp
      auth/routes.ts            # login, logout, me, limitador de intentos
      systems/repo.ts           # CRUD, toSystemSummary, cifrado del encabezado
      systems/routes.ts         # /api/systems/*
      monitor/state.ts          # nextState (pura)
      monitor/record.ts         # recordCheck (transacción)
      monitor/scheduler.ts      # createScheduler + limitador
    web/
      index.html                # entrada Vite; script inline data-msl-theme en <head>
      main.tsx                  # fuentes, CSS, QueryClient, RouterProvider
      router.tsx                # rutas code-based de TanStack Router
      styles/globals.css        # ÚNICO archivo con colores (tokens §7)
      lib/{theme,types,api,sse,dashboard}.ts
      components/{ui,status-pill,app-shell,system-card,system-form}.tsx
      pages/{login,dashboard,system-detail,admin-systems}.tsx
  tests/
    setup/global-setup.ts       # §19.6 — recrea el esquema msl de msl_test desde drizzle/
    helpers/db.ts               # §19.6 — TEST_DATABASE_URL, resetDb()
    fixtures/tls/{key,cert}.pem # paso 7 — certificado autofirmado de prueba (generado con openssl)
    server/*.test.ts            # pruebas del servidor (una por paso)
    web/*.test.ts               # lógica pura de la SPA (entorno node)
  dist/                         # salida de build (ignorado): dist/server/**, dist/public/**
  .env.example  .gitignore  .gitattributes  .dockerignore  .nvmrc  biome.json  package.json  pnpm-workspace.yaml
  tsconfig.json  tsconfig.web.json  tsconfig.build.json  vite.config.ts  vitest.config.ts
  playwright.config.ts  drizzle.config.ts  docker-compose.yml        # todos §19.6
  Dockerfile  docker-compose.prod.yml                                  # paso 18
  CLAUDE.md  AGENTS.md                                                 # §19.1, §19.2
```

**Reglas de frontera**
- `src/server/**` no importa nada fuera de `src/server/` (es el `rootDir` de `tsconfig.build.json`).
- `src/server/db/client.ts` es el único lugar que abre una conexión a Postgres en la aplicación.
- `src/web/**` no importa `src/server/**`; los tipos de la API se declaran en `src/web/lib/types.ts`.
- `e2e/**` no importa código del proyecto.
- Convención de resolución (importaciones relativas con extensión explícita, sin alias): definida
  una sola vez en la *matriz de convención de resolución* de §19.6.
- Rutas de salida: `dist/server/index.js`, `dist/server/migrate.js`, `dist/server/cli/*.js`,
  `dist/public/` — tomadas literalmente de la tabla de reconciliación de §19.6.

Cada archivo del árbol tiene un origen: un paso de §9 lo crea (aparece en su **Do** y en `files`
de `tasks.json`) o se emite en `workspace/` (§19). `drizzle/` y `dist/` los generan comandos.

---

## 4. Modelo de datos

Todas las tablas en el esquema `msl`. PK `uuid` con `gen_random_uuid()`. Fechas `timestamptz` (UTC).

### Entidades

**users** — cuenta de personal; se crea por CLI, nunca se borra (se desactiva).

| Campo | Tipo | Restricciones | Notas |
|---|---|---|---|
| id | uuid | PK, default `gen_random_uuid()` | |
| username | text | not null, unique, check `username = lower(username)` | 3–64 caracteres `[a-z0-9._-]` (validado en la app) |
| password_hash | text | not null | `scrypt$N$r$p$salt_b64$hash_b64` |
| role | text | not null, check in (`admin`,`viewer`) | |
| token_version | integer | not null, default 0 | claim `tv`; incrementarlo revoca todas las sesiones |
| is_active | boolean | not null, default true | |
| last_login_at | timestamptz | null | |
| created_at / updated_at | timestamptz | not null, default `now()` | |

**systems** — sistema monitoreado; borrado lógico.

| Campo | Tipo | Restricciones | Notas |
|---|---|---|---|
| id | uuid | PK | |
| name | text | not null; único entre no borrados (índice parcial) | 1–100 caracteres |
| environment | text | not null, check in (`PROD`,`QA`,`DEV`) | |
| health_url | text | not null | http(s) |
| ready_url | text | null | ausente = se considera OK |
| interval_seconds | integer | not null, default 30, check 10..3600 | |
| timeout_ms | integer | not null, default 5000, check 500..30000 | |
| allow_self_signed | boolean | not null, default false | Agent undici con `rejectUnauthorized: false` |
| auth_header_name | text | null | default `Authorization` cuando hay valor |
| auth_header_value_enc | text | null | `v1:<iv_b64>:<tag_b64>:<ct_b64>` AES-256-GCM |
| is_paused | boolean | not null, default false | |
| current_status | text | not null, default `UNKNOWN`, check in (`UNKNOWN`,`UP`,`DEGRADED`,`DOWN`,`PAUSED`) | |
| consecutive_failures | integer | not null, default 0 | resultados no-UP seguidos |
| last_checked_at | timestamptz | null | |
| last_version / last_commit | text | null | del cuerpo de `/health` |
| last_error_code | text | null | null cuando UP |
| deleted_at | timestamptz | null | borrado lógico |
| created_at / updated_at | timestamptz | not null | |

**checks** — un sondeo (health + ready). Solo-inserción, por eso no tiene `updated_at`.

| Campo | Tipo | Restricciones | Notas |
|---|---|---|---|
| id | uuid | PK | |
| system_id | uuid | FK → systems.id ON DELETE CASCADE | |
| checked_at | timestamptz | not null | inicio del sondeo |
| raw_status | text | not null, check in (`UP`,`DEGRADED`,`DOWN`) | resultado sin umbral |
| health_http_status / ready_http_status | integer | null | null si no hubo respuesta |
| health_body_status / ready_body_status | text | null | valor recibido en `status` |
| health_latency_ms | integer | not null | |
| ready_latency_ms | integer | null | null sin `ready_url` |
| health_error_code / ready_error_code | text | null | §5 |
| health_body_excerpt / ready_body_excerpt | text | null | primeros 2048 caracteres |
| version / commit | text | null | del cuerpo de `/health` |

**incidents** — tramo continuo en DOWN o DEGRADED.

| Campo | Tipo | Restricciones | Notas |
|---|---|---|---|
| id | uuid | PK | |
| system_id | uuid | FK → systems.id ON DELETE CASCADE | |
| status | text | not null, check in (`DOWN`,`DEGRADED`) | |
| started_at | timestamptz | not null | |
| ended_at | timestamptz | null | null = abierto; máximo uno abierto por sistema (índice único parcial) |
| first_error_code / last_error_code | text | null | |
| created_at / updated_at | timestamptz | not null | |

**audit_events** — forma de `knowledge/capabilities/enterprise-readiness.md`. Solo-inserción.

| Campo | Tipo | Restricciones | Notas |
|---|---|---|---|
| id | uuid | PK | |
| actor_id | uuid | FK → users.id, null | null en `auth.login_failed` de usuario inexistente |
| actor_ip | text | null | |
| action | text | not null | `auth.login`, `auth.login_failed`, `auth.logout`, `system.create`, `system.update`, `system.delete`, `system.pause`, `system.resume`, `system.check_now` |
| target_type / target_id | text | null | `system` + id, `user` + id |
| occurred_at | timestamptz | not null, default `now()` | |
| metadata | jsonb | not null, default `{}` | before/after como resúmenes; **nunca** contraseñas ni el valor del encabezado |

### Relaciones
- `systems —(1:N)→ checks`, ON DELETE CASCADE (solo aplica a una purga manual; v1 borra lógicamente).
- `systems —(1:N)→ incidents`, ON DELETE CASCADE (ídem).
- `users —(1:N)→ audit_events` vía `actor_id`, sin cascada (los usuarios nunca se borran).

### Índices
| Tabla | Índice | Por qué |
|---|---|---|
| users | unique (username) | login |
| systems | unique (name) where `deleted_at is null` | nombres únicos reutilizables tras borrar |
| systems | (is_paused, last_checked_at) where `deleted_at is null` | selección de vencidos cada tick |
| checks | (system_id, checked_at desc) | detalle, sparkline, serie |
| checks | (checked_at) | disponibilidad 24 h, timeline, retención |
| incidents | (system_id, started_at desc) | historial |
| incidents | unique (system_id) where `ended_at is null` | como mucho un incidente abierto |
| audit_events | (occurred_at desc), (target_type, target_id) | consulta de auditoría |

### Esquema

```ts
// src/server/db/schema.ts — sin importaciones relativas (drizzle-kit lo carga solo)
import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgSchema,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

export const msl = pgSchema("msl");

const timestamps = {
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
};

export const users = msl.table(
  "users",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    username: text("username").notNull(),
    passwordHash: text("password_hash").notNull(),
    role: text("role").notNull(),
    tokenVersion: integer("token_version").notNull().default(0),
    isActive: boolean("is_active").notNull().default(true),
    lastLoginAt: timestamp("last_login_at", { withTimezone: true }),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("users_username_key").on(t.username),
    check("users_role_check", sql`role in ('admin', 'viewer')`),
    check("users_username_lower_check", sql`username = lower(username)`),
  ],
);

export const systems = msl.table(
  "systems",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    environment: text("environment").notNull(),
    healthUrl: text("health_url").notNull(),
    readyUrl: text("ready_url"),
    intervalSeconds: integer("interval_seconds").notNull().default(30),
    timeoutMs: integer("timeout_ms").notNull().default(5000),
    allowSelfSigned: boolean("allow_self_signed").notNull().default(false),
    authHeaderName: text("auth_header_name"),
    authHeaderValueEnc: text("auth_header_value_enc"),
    isPaused: boolean("is_paused").notNull().default(false),
    currentStatus: text("current_status").notNull().default("UNKNOWN"),
    consecutiveFailures: integer("consecutive_failures").notNull().default(0),
    lastCheckedAt: timestamp("last_checked_at", { withTimezone: true }),
    lastVersion: text("last_version"),
    lastCommit: text("last_commit"),
    lastErrorCode: text("last_error_code"),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("systems_name_active_key").on(t.name).where(sql`deleted_at is null`),
    index("systems_due_idx").on(t.isPaused, t.lastCheckedAt).where(sql`deleted_at is null`),
    check("systems_environment_check", sql`environment in ('PROD', 'QA', 'DEV')`),
    check("systems_interval_check", sql`interval_seconds between 10 and 3600`),
    check("systems_timeout_check", sql`timeout_ms between 500 and 30000`),
    check(
      "systems_status_check",
      sql`current_status in ('UNKNOWN', 'UP', 'DEGRADED', 'DOWN', 'PAUSED')`,
    ),
  ],
);

export const checks = msl.table(
  "checks",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    systemId: uuid("system_id")
      .notNull()
      .references(() => systems.id, { onDelete: "cascade" }),
    checkedAt: timestamp("checked_at", { withTimezone: true }).notNull(),
    rawStatus: text("raw_status").notNull(),
    healthHttpStatus: integer("health_http_status"),
    healthBodyStatus: text("health_body_status"),
    healthLatencyMs: integer("health_latency_ms").notNull(),
    healthErrorCode: text("health_error_code"),
    healthBodyExcerpt: text("health_body_excerpt"),
    readyHttpStatus: integer("ready_http_status"),
    readyBodyStatus: text("ready_body_status"),
    readyLatencyMs: integer("ready_latency_ms"),
    readyErrorCode: text("ready_error_code"),
    readyBodyExcerpt: text("ready_body_excerpt"),
    version: text("version"),
    commit: text("commit"),
  },
  (t) => [
    index("checks_system_checked_idx").on(t.systemId, t.checkedAt.desc()),
    index("checks_checked_idx").on(t.checkedAt),
    check("checks_raw_status_check", sql`raw_status in ('UP', 'DEGRADED', 'DOWN')`),
  ],
);

export const incidents = msl.table(
  "incidents",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    systemId: uuid("system_id")
      .notNull()
      .references(() => systems.id, { onDelete: "cascade" }),
    status: text("status").notNull(),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull(),
    endedAt: timestamp("ended_at", { withTimezone: true }),
    firstErrorCode: text("first_error_code"),
    lastErrorCode: text("last_error_code"),
    ...timestamps,
  },
  (t) => [
    index("incidents_system_started_idx").on(t.systemId, t.startedAt.desc()),
    uniqueIndex("incidents_one_open_key").on(t.systemId).where(sql`ended_at is null`),
    check("incidents_status_check", sql`status in ('DOWN', 'DEGRADED')`),
  ],
);

export const auditEvents = msl.table(
  "audit_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    actorId: uuid("actor_id").references(() => users.id),
    actorIp: text("actor_ip"),
    action: text("action").notNull(),
    targetType: text("target_type"),
    targetId: text("target_id"),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull().defaultNow(),
    metadata: jsonb("metadata").notNull().default(sql`'{}'::jsonb`),
  },
  (t) => [
    index("audit_events_occurred_idx").on(t.occurredAt.desc()),
    index("audit_events_target_idx").on(t.targetType, t.targetId),
  ],
);
```

### Migraciones

- Herramienta: `drizzle-kit generate` (lee `drizzle.config.ts`: `schemaFilter: ["msl"]`,
  `migrations: { schema: "msl", table: "__drizzle_migrations" }`). Los archivos SQL y `drizzle/meta/`
  se commitean; el nombre de cada archivo lo elige drizzle-kit — se refiere a ellos como "la migración
  que emite `pnpm db:generate`", nunca por nombre.
- Aplicación: `src/server/migrate.ts` llama `migrate(db, { migrationsFolder: "drizzle",
  migrationsSchema: "msl", migrationsTable: "__drizzle_migrations" })` de
  `drizzle-orm/postgres-js/migrator`. Dev: `pnpm db:migrate` (tsx). Producción:
  `node dist/server/migrate.js` dentro del contenedor (§12). **Nunca al arrancar la app.**
- Excepción única de edición manual: en el paso 2, antes del primer `db:migrate`, el comando `sed`
  convierte `CREATE SCHEMA "msl";` en `CREATE SCHEMA IF NOT EXISTS "msl";` (el migrador crea el
  esquema de su tabla antes, y en producción el DBA ya lo creó con `docs/db/provision.sql`).
- Regla de producción: expandir y luego contraer; nunca una migración destructiva en el mismo
  despliegue que el código que la necesita.

### Datos iniciales

Sin seed automático. Para usar el MSL en local tras el paso 16:

```bash
MSL_NEW_USER_PASSWORD='Cambiar-Esto-123' pnpm user:create --username admin --role admin
```

y dar de alta el propio MSL como primer sistema (`http://127.0.0.1:3000/health`,
`http://127.0.0.1:3000/ready`, entorno `DEV`) desde `/admin/systems`.

---

## 5. Diseño de la API

### Convenciones
- Base: `/api` (JSON). Endpoints propios del MSL fuera de `/api`: `GET /health`, `GET /ready`.
- Éxito: el recurso JSON directo (`{ "user": … }`, un resumen de sistema, o `{ "items": [...] }`).
- Error, una sola forma: `{ "error": { "code": "<CODE>", "message": "<texto>" } }`.
- Códigos: `VALIDATION_FAILED` 400 · `UNAUTHENTICATED` 401 · `INVALID_CREDENTIALS` 401 ·
  `FORBIDDEN` 403 · `CSRF_REJECTED` 403 · `NOT_FOUND` 404 · `CONFLICT` 409 ·
  `UNSUPPORTED_MEDIA_TYPE` 415 · `RATE_LIMITED` 429 · `INTERNAL` 500.
- Validación: zod 4 con `zValidator` de `@hono/zod-validator`, esquemas junto a cada ruta; el hook de
  error devuelve el envoltorio con `VALIDATION_FAILED`.
- Paginación: no hay listas grandes (≤ 50 sistemas). Series acotadas: `checks` máx. 2000 filas,
  `incidents` máx. 100.
- Idempotencia: NOT APPLICABLE — no hay pagos ni webhooks; `check-now` repetido solo encola otro sondeo.
- Límite de tasa: login, 10 intentos por minuto por IP, en memoria (instancia única) → 429.
- Mutaciones (`POST`/`PATCH`/`DELETE` bajo `/api`): requieren `Content-Type: application/json`
  (415 si no) y, si hay cabecera `Origin`, su host debe ser igual al host de la petición (403
  `CSRF_REJECTED`). El cliente envía `{}` cuando no hay cuerpo.
- Fallback: cualquier `/api/*` sin ruta → 404 `NOT_FOUND`; cualquier otro `GET` → `dist/public/index.html`.

### Resumen de sistema (`SystemSummary`) — forma de todas las respuestas de sistemas y del SSE

```json
{
  "id": "uuid", "name": "Facturación", "environment": "PROD",
  "healthUrl": "https://fact.intra/health", "readyUrl": "https://fact.intra/ready",
  "intervalSeconds": 30, "timeoutMs": 5000, "allowSelfSigned": false,
  "authHeaderName": "Authorization", "hasAuthHeader": true, "isPaused": false,
  "status": "DOWN", "consecutiveFailures": 4, "lastCheckedAt": "2026-12-17T10:00:00.000Z",
  "lastVersion": "1.4.2", "lastCommit": "a1b2c3d", "lastErrorCode": "HTTP_503",
  "createdAt": "…", "updatedAt": "…"
}
```

### Rutas

| Método | Ruta | Descripción | Auth | Límite |
|---|---|---|---|---|
| GET | `/health` | Vida del proceso, sin BD | pública | — |
| GET | `/ready` | BD `select 1` + latido del planificador < 90 s | pública | — |
| POST | `/api/auth/login` | Inicia sesión, fija cookie | pública | 10/min/IP |
| POST | `/api/auth/logout` | Borra cookie (204) | sesión | — |
| GET | `/api/auth/me` | Usuario actual | sesión | — |
| GET | `/api/summary` | Conteos por estado + `availability24h` | sesión | — |
| GET | `/api/timeline` | 48 tramos de 30 min por sistema + latencia de la última hora | sesión | — |
| GET | `/api/systems` | `{ items: SystemSummary[] }` | sesión | — |
| POST | `/api/systems` | Alta (201) | admin | — |
| GET | `/api/systems/:id` | Un sistema | sesión | — |
| PATCH | `/api/systems/:id` | Edición parcial | admin | — |
| DELETE | `/api/systems/:id` | Borrado lógico (204) | admin | — |
| POST | `/api/systems/:id/pause` | Pausa (200 + resumen) | admin | — |
| POST | `/api/systems/:id/resume` | Reanuda (200 + resumen) | admin | — |
| POST | `/api/systems/:id/check-now` | Sondeo inmediato (202 `{ "queued": true }`) | admin | — |
| GET | `/api/systems/:id/checks?hours=1..168` | Chequeos, más recientes primero (default 24) | sesión | — |
| GET | `/api/systems/:id/incidents` | Incidentes, más recientes primero | sesión | — |
| GET | `/api/events` | Flujo SSE | sesión | — |

Id desconocido o borrado → 404 `NOT_FOUND`. `viewer` en ruta de admin → 403 `FORBIDDEN`.

### Endpoints críticos — detalle

**`POST /api/auth/login`** — cuerpo `{ "username": string 1..64, "password": string 1..256 }`.
- 200 `{ "user": { "id", "username", "role" } }` + `Set-Cookie: msl_session=<jwt>; HttpOnly;
  SameSite=Strict; Path=/; Max-Age=<SESSION_TTL_HOURS*3600>` (+ `; Secure` si `COOKIE_SECURE=true`).
  Actualiza `last_login_at`; audita `auth.login`.
- 401 `INVALID_CREDENTIALS` si el usuario no existe, está inactivo o la contraseña no coincide (mismo
  mensaje en los tres casos; se ejecuta `verifyPassword` contra un hash ficticio si no existe, para
  igualar tiempos). Audita `auth.login_failed` con `metadata: { username }`.
- 429 `RATE_LIMITED` desde el intento 11 de la misma IP en 60 s (todos los intentos cuentan).
- IP: con `TRUST_PROXY=true`, la primera entrada de `X-Forwarded-For`; si no, la del socket
  (`getConnInfo` de `@hono/node-server/conninfo`, en try/catch; `"unknown"` en pruebas).

**JWT:** HS256 con `JWT_SECRET`; claims `sub` (user id), `role`, `tv` (token_version), `iat`, `exp`
(+8 h). En cada petición `requireSession` recarga el usuario y responde 401 `UNAUTHENTICATED` si no
existe, está inactivo o `tv` ≠ `token_version`.

**`POST /api/systems`** (admin) — cuerpo:

| Campo | Regla |
|---|---|
| `name` | string recortado 1..100, único entre no borrados (409 `CONFLICT`) |
| `environment` | `PROD` \| `QA` \| `DEV` |
| `healthUrl` | URL `http:`/`https:` |
| `readyUrl` | URL `http:`/`https:` o `null`/ausente |
| `intervalSeconds` | entero 10..3600, default 30 |
| `timeoutMs` | entero 500..30000, default 5000 |
| `allowSelfSigned` | boolean, default false |
| `authHeaderName` | string 1..100 `[A-Za-z0-9-]`, default `Authorization` |
| `authHeaderValue` | string 1..4096, opcional; se cifra y nunca se devuelve |

201 con `SystemSummary` (`status: "UNKNOWN"`); audita `system.create` con `metadata.after`
(resumen, solo `hasAuthHeader`); publica `system.updated`.

**`PATCH /api/systems/:id`** (admin) — mismos campos, todos opcionales. `authHeaderValue`: ausente =
conservar, `null` = eliminar (nombre y valor a null), string = reemplazar. Audita `system.update`
con `before`/`after` (resúmenes). 200 con resumen; publica `system.updated`.

**Pausa / reanudación / borrado:** `pause` → `is_paused=true`, `current_status='PAUSED'`, cierra el
incidente abierto; `resume` → `is_paused=false`, `current_status='UNKNOWN'`,
`consecutive_failures=0`; `DELETE` → `deleted_at=now()`, cierra el incidente abierto, publica
`system.deleted` con `{ id }`. Cada uno audita su acción.

**`POST /api/systems/:id/check-now`** (admin) — 202 `{ "queued": true }`; dispara
`scheduler.checkNow(id)` sin esperarlo. Sistema en pausa → 409 `CONFLICT`. Audita `system.check_now`.

**`GET /api/events`** (sesión) — `Content-Type: text/event-stream`. Eventos:
`event: system.updated` / `data: <SystemSummary>`; `event: system.deleted` / `data: {"id":"…"}`;
`event: summary.updated` / `data: <Summary>` (como máximo uno cada 5 s). Comentario de latido
`: heartbeat` cada 25 s; en cada latido se revalida la sesión y se cierra el flujo si ya no es válida.

**`GET /api/summary`** → `{ "total", "up", "degraded", "down", "paused", "unknown",
"availability24h": number | null }` — conteos sobre sistemas no borrados por `current_status`;
`availability24h = round(100 * UP / total, 1)` sobre los chequeos de las últimas 24 h de sistemas no
borrados; `null` sin chequeos.

**`GET /api/timeline`** → `{ "items": [{ "systemId", "buckets": string[48], "latency": [{ "t":
ISO, "ms": number }] }] }` — tramos de 30 min alineados con `date_bin('30 minutes', checked_at,
'2000-01-01')`, del más antiguo al más reciente, cada uno con el peor `raw_status` (DOWN > DEGRADED >
UP) o `NONE`; `latency` = `health_latency_ms` de la última hora.

**`GET /health`** → 200 `{"status":"ok","version":<version de package.json>,"commit":<GIT_COMMIT o
null>}`. **`GET /ready`** → 200 con la misma forma si `select 1` funciona y el latido del planificador
tiene menos de 90 s; si no, 503 `{"status":"error","version":…,"commit":…}`.

### Clasificación de un sondeo (contrato del motor)

Un endpoint está OK si y solo si: HTTP 2xx **y** el cuerpo es JSON **y** `body.status === "ok"`.

| Situación | `errorCode` |
|---|---|
| Sin respuesta en `timeoutMs` | `TIMEOUT` (también `UND_ERR_HEADERS_TIMEOUT`, `UND_ERR_BODY_TIMEOUT`, `UND_ERR_CONNECT_TIMEOUT`, `UND_ERR_ABORTED`, errores `TimeoutError`/`AbortError`) |
| Error de red | el `code` del error tal cual (`ECONNREFUSED`, `ENOTFOUND`, `ECONNRESET`, `EHOSTUNREACH`…); se lee `err.code ?? err.cause?.code` |
| Error TLS | el `code` tal cual (`DEPTH_ZERO_SELF_SIGNED_CERT`, `SELF_SIGNED_CERT_IN_CHAIN`, `CERT_HAS_EXPIRED`…) |
| Error sin código reconocible | `NETWORK_ERROR` |
| HTTP no 2xx (incluido 3xx: no se siguen redirecciones) | `HTTP_<código>` |
| 2xx y cuerpo no JSON | `INVALID_JSON` |
| 2xx, JSON, `status` distinto de `"ok"` | `STATUS_NOT_OK` (se guarda el valor recibido en `*_body_status`) |

Resultado bruto: health falla → `DOWN`; health OK y ready falla → `DEGRADED`; ambos OK (o sin
`readyUrl`) → `UP`. `version`/`commit` se toman del cuerpo de health (string o null). Extracto: los
primeros 2048 caracteres del cuerpo; se leen como máximo 1 MiB. Código de error del chequeo = el de
health si falló, si no el de ready.

### Máquina de estados (umbral `FAILURE_THRESHOLD`, default 3)

| Estado previo | Resultado bruto | Contador | Estado nuevo | Incidente |
|---|---|---|---|---|
| cualquiera | `UP` | 0 | `UP` | cierra el abierto (`ended_at = checked_at`) |
| `UNKNOWN`/`UP` | no-UP, contador < umbral | +1 | sin cambio | — |
| `UNKNOWN`/`UP` | no-UP, contador ≥ umbral | +1 | resultado bruto | abre uno con ese estado |
| `DEGRADED` | `DOWN` (contador ya ≥ umbral) | +1 | `DOWN` | cierra el DEGRADED, abre DOWN |
| `DOWN` | `DEGRADED` | +1 | `DEGRADED` | cierra el DOWN, abre DEGRADED |
| `DOWN`/`DEGRADED` | mismo estado | +1 | sin cambio | actualiza `last_error_code` |

`UNKNOWN` se muestra como "Verificando". Los sistemas en pausa no se sondean.

---

## 6. Arquitectura del frontend

### Rutas
| Ruta | Página | Fuente de datos | Auth |
|---|---|---|---|
| `/login` | `pages/login.tsx` | `POST /api/auth/login` | pública |
| `/` | `pages/dashboard.tsx` | `GET /api/summary`, `/api/systems`, `/api/timeline` + SSE | sesión |
| `/systems/$systemId` | `pages/system-detail.tsx` | `GET /api/systems/:id`, `/checks?hours=24`, `/incidents` + SSE | sesión |
| `/admin/systems` | `pages/admin-systems.tsx` | `GET /api/systems` + mutaciones | admin (UI); el servidor vuelve a validar |

### Estrategia de renderizado
SPA 100 % cliente, construida por Vite (`root: src/web`) en `dist/public` y servida por Hono con
fallback a `index.html`. Router **code-based** de TanStack Router (`createRootRoute`, `createRoute`,
`createRouter`, `RouterProvider`); **sin** `@tanstack/router-plugin`. Ruta layout autenticada con
`beforeLoad` que llama `queryClient.ensureQueryData(meQuery)` y lanza `redirect({ to: "/login" })`
ante 401; `/admin/systems` redirige a `/` si `role !== "admin"`. Sin caché HTTP de la API.

### Jerarquía de componentes
```
RootRoute (QueryClientProvider ya en main.tsx)
├── LoginPage                       pages/login.tsx — react-hook-form + zod
└── AuthedLayout (beforeLoad: me)   components/app-shell.tsx — cabecera, nav, selector de tema, salir
    ├── DashboardPage               pages/dashboard.tsx — useLiveUpdates()
    │   ├── KpiStrip                total · En línea · Degradado · Caído · Disponibilidad 24 h
    │   ├── Filters                 <select> entorno (all/PROD/QA/DEV) + estado (all/UP/…)
    │   └── SystemCard × N          components/system-card.tsx — data-testid="system-card", data-status
    │       ├── StatusPill          components/status-pill.tsx (icono + texto)
    │       ├── Sparkline           SVG propio (latencia última hora)
    │       └── StatusBar24h        48 segmentos
    ├── SystemDetailPage            pages/system-detail.tsx — LineChart de Recharts, incidentes, tabla
    └── AdminSystemsPage            pages/admin-systems.tsx — tabla + SystemForm en <dialog>
```

### Gestión de estado
- Estado del servidor: TanStack Query. Claves: `["me"]`, `["summary"]`, `["systems"]`,
  `["timeline"]` (`refetchInterval: 60_000`), `["system", id]`, `["checks", id, hours]`,
  `["incidents", id]`.
- Tiempo real: `src/web/lib/sse.ts` abre un `EventSource("/api/events")` mientras hay sesión.
  `system.updated` → `setQueryData(["systems"], applySystemUpdate)` y `["system", id]`;
  `system.deleted` → quita el elemento; `summary.updated` → `setQueryData(["summary"], data)`. En
  cada reconexión (`open` tras un `error`) invalida `["systems"]` y `["summary"]` una vez. Nunca
  refetch por evento.
- Formularios: react-hook-form + `@hookform/resolvers/zod`.
- Estado del cliente: tema en `localStorage["msl-theme"]`; filtros en estado local de la página. Nada más es global.
- Mutaciones de admin: no optimistas; al éxito invalidan `["systems"]` (el SSE también llega).

### Estados de carga, vacío y error
| Superficie | Cargando | Vacío | Error |
|---|---|---|---|
| Panel | 6 tarjetas esqueleto (`bg-surface-2`, `motion-safe:animate-pulse`) | "Aún no hay sistemas registrados" + enlace "Registrar sistema" (solo admin) | Banner `role="alert"` con el `message` del `ApiError` y botón "Reintentar" |
| Filtro sin coincidencias | — | "Ningún sistema coincide con los filtros" + botón "Limpiar filtros" | — |
| Detalle | esqueleto de gráfico y tabla | "Sin chequeos en el periodo" / "Sin incidentes" | banner + 404 → "Sistema no encontrado" con enlace al panel |
| Admin | filas esqueleto | "No hay sistemas" + botón "Nuevo sistema" | errores de validación por campo (texto, `aria-describedby`) |
| SSE desconectado | — | — | chip "Reconectando…" en la cabecera (`aria-live="polite"`) |

---

## 7. Sistema de diseño

Sin `ui-ux-pro-max` ni `emil-design-eng` instalados; valores de `knowledge/capabilities/styling.md`
y de la decisión del usuario. Todos son literales y viven solo en `src/web/styles/globals.css`.

### Colores
| Token | Claro | Oscuro | Uso |
|---|---|---|---|
| `--primary` | `#4f46e5` | `#818cf8` | botones primarios, enlaces, anillo de foco, sparkline |
| `--primary-foreground` | `#ffffff` | `#0b1120` | texto sobre primario |
| `--background` | `#f8fafc` | `#0b1120` | página |
| `--surface` | `#ffffff` | `#111827` | tarjetas, diálogos |
| `--surface-2` | `#f1f5f9` | `#1e293b` | barras, cabeceras de tabla, esqueletos |
| `--border` | `#e2e8f0` | `#334155` | bordes, inputs, tramo `NONE` |
| `--foreground` | `#0f172a` | `#e2e8f0` | texto |
| `--muted-foreground` | `#475569` | `#94a3b8` | texto secundario |
| `--status-up` / `--status-up-bg` | `#15803d` / `#dcfce7` | `#4ade80` / `#0f2a1c` | En línea |
| `--status-degraded` / `--status-degraded-bg` | `#b45309` / `#fef3c7` | `#fbbf24` / `#2a1f0a` | Degradado (ámbar) |
| `--status-down` / `--status-down-bg` | `#b91c1c` / `#fee2e2` | `#f87171` / `#2d1214` | Caído; también acción destructiva |
| `--status-paused` / `--status-paused-bg` | `#475569` / `#f1f5f9` | `#94a3b8` / `#1e293b` | En pausa, Verificando |

Equivalencias con la plantilla: `--fg` = `--foreground`, `--fg-muted` = `--muted-foreground`,
`--destructive` = `--status-down`, `--success` = `--status-up`.

**Contraste (WCAG 2.2 AA), los tres pares más ajustados, calculados:** `--status-degraded` sobre
`--status-degraded-bg` (claro) 4.51:1 · `--status-up` sobre `--status-up-bg` (claro) 4.57:1 ·
`--status-paused` sobre `--status-paused-bg` (claro) 6.9:1. **Corrección aplicada:** el valor
original `#64748B` para `--status-paused` claro daba 4.35:1 sobre `#F1F5F9` (falla 4.5:1); se fijó
`#475569`. El gate del paso 17 (axe `color-contrast` en ambos temas) es el árbitro final.

`globals.css` (contenido normativo; el paso 12 lo escribe así):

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

`source("../")` limita el escaneo de clases de Tailwind a `src/web` (excluye `blueprints/`).

### Tipografía
| Rol | Familia | Tamaño / interlineado | Peso | Tracking |
|---|---|---|---|---|
| Display (KPI) | Inter Variable | 30px / 36px, `tabular-nums` | 700 | -0.01em |
| Título | Inter Variable | 20px/28px (h1) · 16px/24px (h2, nombre de tarjeta) | 600 | -0.005em |
| Cuerpo | Inter Variable | 14px / 20px | 400 | 0 |
| Mono | JetBrains Mono Variable | 12px / 16px | 500 | 0 |

**Carga de fuentes:** auto-hospedadas con `@fontsource-variable/inter` y
`@fontsource-variable/jetbrains-mono` importadas en `main.tsx` (Vite las empaqueta en `dist/public`;
sin CDN). Los CSS de Fontsource declaran `font-display: swap`. Respaldo: `ui-sans-serif, system-ui` /
`ui-monospace, monospace`.

### Espaciado, radio, elevación
- Espaciado: escala de Tailwind, base 4px (1, 2, 3, 4, 6, 8, 12, 16 → 4–64 px). Tarjeta `p-4`, rejilla `gap-4`.
- Radio: botones e inputs `rounded-lg` (8px), tarjetas y diálogos `rounded-xl` (12px), pills `rounded-full`.
- Sombras: claro `shadow-sm` en tarjetas y `shadow-lg` en diálogos; oscuro sin sombra, solo `border-border`.
- Ancho máximo 1600px (`max-w-[1600px]`); breakpoints de Tailwind (sm 640, md 768, lg 1024, xl 1280, 2xl 1536).
  Rejilla del panel: 1 / 2 (sm) / 3 (lg) / 4 (2xl) columnas.

### Movimiento
- Hover/foco: 150ms `ease-out` en color y sombra.
- Tarjeta Caído: `motion-safe:animate-pulse-ring` (2s, infinito). Spinner de "Verificando":
  `motion-safe:animate-spin`. Esqueletos: `motion-safe:animate-pulse`.
- Con `prefers-reduced-motion: reduce` no hay ninguna animación (todas usan `motion-safe:`).

### Estilo de componentes
Panel de operaciones denso y legible: superficies planas con borde de 1px, un solo color de acento
(índigo) y el color reservado exclusivamente al estado. Cada estado combina icono + texto + color, de
modo que sigue siendo legible en escala de grises y en ambos temas. Si un componente nuevo necesita
un color que no es un token, no pertenece al sistema.

---

## 8. Autenticación y autorización

### Proveedor y justificación
Propio, según `knowledge/capabilities/auth.md` para herramienta interna sin IdP: contraseñas con
`scrypt` de `node:crypto` (N=16384, r=8, p=1, sal aleatoria de 16 bytes, clave de 64 bytes,
`timingSafeEqual`) y sesión JWT HS256 firmada con `jose`. El usuario pidió usuario/contraseña con JWT.

### Flujos
- **Alta de usuario:** solo por CLI (`pnpm user:create` en dev, `node dist/server/cli/user-create.js`
  en el contenedor). No existe ruta de registro. Contraseña ≥ 12 caracteres desde
  `MSL_NEW_USER_PASSWORD`; usuario se normaliza a minúsculas. Códigos de salida: 0 ok · 1 uso/validación
  · 2 usuario ya existe · 3 usuario no encontrado (disable).
- **Inicio de sesión:** `/login` → `POST /api/auth/login` → cookie → redirección a `/`. Error 401 →
  mensaje "Usuario o contraseña incorrectos"; 429 → "Demasiados intentos, espera un minuto".
- **Expiración:** a las 8 h la cookie caduca; la siguiente petición da 401 y el guardia redirige a `/login`.
- **Cierre de sesión:** `POST /api/auth/logout` → 204 con `Max-Age=0`; audita `auth.logout`.
- **Revocación / baja:** `user:disable` pone `is_active=false` e incrementa `token_version`; las
  peticiones siguientes de ese usuario dan 401 y su flujo SSE se cierra en el siguiente latido.
- **Recuperación de contraseña:** fuera de alcance; un admin crea un usuario nuevo y desactiva el viejo.

### Protección de rutas
| Superficie | Regla | Dónde se aplica |
|---|---|---|
| Cada ruta con sesión (`/api/auth/me`, `/api/auth/logout`, `/api/systems/*`, `/api/events`, reportes) | sesión válida | `requireSession` de `src/server/auth/middleware.ts`, montado en cada sub-router |
| Mutaciones de `/api/systems/*` | acción permitida al rol | `requireAction` en `src/server/systems/routes.ts` |
| `POST`/`PATCH`/`DELETE` en `/api/*` | `Content-Type` JSON + `Origin` mismo host | `csrfGuard` en `src/server/auth/middleware.ts` |
| `/`, `/systems/$systemId`, `/admin/systems` (UI) | redirección cosmética | `beforeLoad` en `src/web/router.tsx` |

**Regla de aplicación:** la autorización se verifica en el servidor en cada petición. Los guardias
del cliente son cosméticos.

**Montaje de `requireSession`:** por sub-router — `/api/auth/me`, `/api/auth/logout`,
`/api/systems/*`, `/api/events` y las rutas de reportes (`/api/summary`, `/api/timeline`,
`/api/systems/:id/checks`, `/api/systems/:id/incidents`). **Nunca en `/api/*`**: un `/api/*` sin
ruta debe seguir respondiendo 404 `NOT_FOUND`, no 401 (lo comprueba `pnpm smoke`). `csrfGuard` sí
va en `/api/*`, porque solo actúa sobre métodos mutantes.

### Roles y permisos
Acciones: `system.read`, `system.create`, `system.update`, `system.delete`, `system.pause`,
`system.check`. `authorize(actor, action)` es el único punto de decisión.

| Rol | Puede | No puede |
|---|---|---|
| `admin` | todas las acciones | gestionar usuarios desde la UI (no existe) |
| `viewer` | `system.read`: panel, detalle, historial, SSE | crear, editar, borrar, pausar, reanudar, forzar chequeo |

### Sesiones
JWT en cookie `msl_session`: `HttpOnly`, `SameSite=Strict`, `Path=/`, `Max-Age` = `SESSION_TTL_HOURS`
× 3600, `Secure` cuando `COOKIE_SECURE=true` (obligatorio en producción con TLS). Nunca en
`localStorage`. Sin refresh: al caducar se vuelve a iniciar sesión. CSRF: `SameSite=Strict` +
exigencia de `Content-Type: application/json` en mutaciones + comprobación de `Origin`.

### Multi-tenancy / aislamiento por filas
NOT APPLICABLE — una sola organización; todos los usuarios autenticados ven todos los sistemas.

---

## 9. ORDEN DE CONSTRUCCIÓN

Esta es la sección que el blueprint existe para producir. Un constructor que sigue §9 al pie de la
letra y se detiene cuando cada gate pasa a verde entrega el proyecto.

### Reglas de un paso

1. **Una sesión por paso:** máximo 5 archivos y 2–6 criterios de aceptación.
2. **Cuatro campos siempre:** `Do`, `Done when`, `Verify`, `Checkpoint`, en ese orden de ejecución.
3. **Done when** en forma EARS, observable y decidible por un comando en esta máquina.
4. Prohibido: *funciona*, *está implementado*, *se ve bien*.
5. **Verify** es shell literal; cada línea sale con 0 cuando el paso es correcto (también bajo
   `set -e`). Los casos que esperan un código distinto de 0 se envuelven:
   `status=0; cmd || status=$?; test "$status" -eq N` — nunca `! cmd` ni `test $? -ne 0`.
6. Un paso termina cuando pasan sus Verify **y** siguen pasando los de los pasos anteriores.
7. **Checkpoint:** `git add -A && git commit -m "step N: slug"` y `git tag step-NN-slug`. Si un paso
   sale mal: `git reset --hard <tag del paso anterior>` y reintentar.
8. **Nunca adelantarse:** si un paso se bloquea, detente e informa.
9. **Ningún paso rompe el gate de uno anterior.** Las variables de entorno se vuelven obligatorias
   solo en el paso que indica la columna "Requerida desde el paso" de §10; `loadConfig()` declara en
   cada paso solo las variables de ese paso y anteriores. Como `.env` (copiado de `.env.example`) ya
   trae todos los valores locales, ningún gate anterior se queda sin variable.
10. **Ningún número derivado sin contar:** los gates afirman propiedades (cada tabla de §4 existe,
    `exit 0, 0 failed`), no recuentos. Los números que aparecen (48 tramos, 90 s, 3 fallos) son
    invariantes del producto, no recuentos del blueprint.
11. **Ningún Verify depende de su propio Checkpoint:** ningún Verify consulta estado de git sobre
    archivos que el paso crea; esas comprobaciones viven en §20.1.
12. **Cada comprobación es observable en su medio:** las propiedades de tipos se comprueban con
    `pnpm typecheck`, el comportamiento con pruebas que ejecutan código, la presencia de texto con `grep`.
13. **El punto de entrada se ejecuta donde se crea:** el paso 1 construye **y arranca**
    `dist/server/index.js` (`pnpm smoke`), y cada paso posterior que toca el servidor vuelve a correr
    `pnpm smoke`.

Antes de cada paso con pruebas: la BD local debe estar arriba (`pnpm db:up`, idempotente, primera
línea de esos Verify). `pnpm test` ejecuta `tests/setup/global-setup.ts`, que recrea `msl_test`.

### Un paso, una unidad — regla de conteo

> **Un paso de §9 = una tarea de `tasks.json` = un bloque de tarea en un epic.**

Este blueprint tiene **18 pasos** agrupados en **3 epics** (6 + 5 + 7), dentro del rango legal
para 15–18 pasos (2 o 3 epics de 5–9 pasos):

| Epic | Archivo | Pasos |
|---|---|---|
| 01 Núcleo del servidor | `epics/01-nucleo-servidor.md` | 1–6 |
| 02 Motor de monitoreo | `epics/02-motor-monitoreo.md` | 7–11 |
| 03 Interfaz y despliegue | `epics/03-interfaz-despliegue.md` | 12–18 |

### Mapa de pasos

| # | Paso | Depende de | Archivos (Touches) | Gate |
|---|---|---|---|---|
| 1 | Andamiaje ejecutable | — | `src/server/env.ts`, `src/server/app.ts`, `src/server/index.ts`, `src/web/index.html`, `src/web/main.tsx` | `pnpm smoke` |
| 2 | Base de datos, esquema y primera migración | 1 | `src/server/db/schema.ts`, `src/server/db/client.ts`, `src/server/migrate.ts`, `src/server/env.ts`, `drizzle/**` | `pnpm db:check` |
| 3 | Seguridad y usuarios con CLI | 2 | `src/server/security.ts`, `src/server/users/users.ts`, `src/server/cli/user-create.ts`, `src/server/cli/user-disable.ts`, `tests/server/security-users.test.ts` | `pnpm test tests/server/security-users.test.ts` |
| 4 | Sesión JWT, autorización y CSRF | 3 | `src/server/auth/session.ts`, `src/server/auth/middleware.ts`, `src/server/env.ts`, `tests/server/session.test.ts` | `pnpm test tests/server/session.test.ts` |
| 5 | Login, logout y me con auditoría | 4 | `src/server/auth/routes.ts`, `src/server/audit.ts`, `src/server/app.ts`, `src/server/index.ts`, `tests/server/auth.test.ts` | `pnpm test tests/server/auth.test.ts` |
| 6 | API de sistemas | 5 | `src/server/systems/repo.ts`, `src/server/systems/routes.ts`, `src/server/app.ts`, `src/server/env.ts`, `tests/server/systems.test.ts` | `pnpm test tests/server/systems.test.ts` |
| 7 | Sondeo HTTP y clasificación | 2 | `src/server/probe.ts`, `tests/server/probe.test.ts`, `tests/fixtures/tls/key.pem`, `tests/fixtures/tls/cert.pem` | `pnpm test tests/server/probe.test.ts` |
| 8 | Máquina de estados e incidentes | 6, 7 | `src/server/monitor/state.ts`, `src/server/monitor/record.ts`, `src/server/env.ts`, `tests/server/monitor-state.test.ts` | `pnpm test tests/server/monitor-state.test.ts` |
| 9 | Planificador, check-now y /ready | 8 | `src/server/monitor/scheduler.ts`, `src/server/index.ts`, `src/server/app.ts`, `src/server/systems/routes.ts`, `tests/server/scheduler.test.ts` | `pnpm test tests/server/scheduler.test.ts` |
| 10 | SSE y reportes | 9 | `src/server/events.ts`, `src/server/reports.ts`, `src/server/app.ts`, `src/server/index.ts`, `tests/server/live.test.ts` | `pnpm test tests/server/live.test.ts` |
| 11 | Retención y logging estructurado | 10 | `src/server/retention.ts`, `src/server/logger.ts`, `src/server/env.ts`, `src/server/index.ts`, `tests/server/retention.test.ts` | `pnpm test tests/server/retention.test.ts` |
| 12 | Tokens de diseño y tema claro/oscuro | 1 | `src/web/styles/globals.css`, `src/web/index.html`, `src/web/main.tsx`, `src/web/lib/theme.ts`, `tests/web/theme.test.ts` | `pnpm test tests/web/theme.test.ts` |
| 13 | Primitivas UI, tipos y cliente API | 12 | `src/web/components/ui.tsx`, `src/web/components/status-pill.tsx`, `src/web/lib/types.ts`, `src/web/lib/api.ts`, `tests/web/api.test.ts` | `pnpm test tests/web/api.test.ts` |
| 14 | Router, login y shell | 13, 5 | `src/web/router.tsx`, `src/web/pages/login.tsx`, `src/web/pages/dashboard.tsx`, `src/web/components/app-shell.tsx`, `src/web/main.tsx` | `pnpm build && pnpm smoke` |
| 15 | Panel visual en vivo | 14, 10 | `src/web/pages/dashboard.tsx`, `src/web/components/system-card.tsx`, `src/web/lib/sse.ts`, `src/web/lib/dashboard.ts`, `tests/web/dashboard.test.ts` | `pnpm test tests/web/dashboard.test.ts` |
| 16 | Detalle y administración de sistemas | 15, 11 | `src/web/pages/system-detail.tsx`, `src/web/pages/admin-systems.tsx`, `src/web/components/system-form.tsx`, `src/web/router.tsx`, `e2e/admin.spec.ts` | `pnpm test:e2e e2e/admin.spec.ts` |
| 17 | E2E de monitoreo y contraste | 16 | `e2e/monitor.spec.ts`, `e2e/a11y.spec.ts` | `pnpm test:e2e` |
| 18 | Docker, Compose de producción, Nginx y documentación | 17 | `Dockerfile`, `docker-compose.prod.yml`, `deploy/nginx/msl.conf`, `docs/db/provision.sql`, `docs/deploy.md` | `docker build -t msl:local .` |

El orden sigue: andamiaje ejecutable → datos → auth → API → motor → tiempo real → UI → E2E → despliegue.
El contrato entre `tsconfig.build.json` (dónde cae la salida) y `package.json`/`scripts/smoke-health.ts`
(dónde se busca) se ejecuta en el paso 1, el primero donde ambos existen.

---

#### Step 1 — Andamiaje ejecutable: servidor Hono con /health y SPA mínima

**Do**
Primera acción del paso: `pnpm lint:fix` (reconcilia una vez el formato y el orden de importaciones
de los archivos copiados desde `workspace/`). Después crea:
- `src/server/env.ts` — `rawEnv()`: une `parseEnv(readFileSync(".env"))` (solo si `NODE_ENV !==
  "test"` y el archivo existe) con `process.env`, **ganando `process.env`**, y descarta valores
  vacíos. `loadConfig(source = rawEnv())`: esquema zod con `NODE_ENV` (`development|test|production`,
  default `development`), `HOST` (default `0.0.0.0`), `PORT` (1..65535, default 3000), `GIT_COMMIT`
  (opcional → `null`). Exporta `type AppConfig`. Importarlo no tiene efectos secundarios.
- `src/server/app.ts` — `createApp(deps: { config: AppConfig })`: middleware de cabeceras de
  seguridad (las de §14); `GET /health` → `{ status: "ok", version, commit: config.GIT_COMMIT }`, con
  `version` leída de `new URL("../../package.json", import.meta.url)`; `app.all("/api/*")` → 404
  `{ error: { code: "NOT_FOUND", message: "Not found" } }`; `serveStatic({ root: "./dist/public" })`
  de `@hono/node-server/serve-static`; fallback `GET *` que devuelve `dist/public/index.html` (404
  JSON si no existe).
- `src/server/index.ts` — `loadConfig()`, `createApp`, `serve({ fetch, port, hostname })` de
  `@hono/node-server`; log JSON `{"level":"info","msg":"msl listening","port":…}`; cierre limpio en
  `SIGTERM`/`SIGINT`.
- `src/web/index.html` — exactamente:
  ```html
  <!doctype html>
  <html lang="es">
    <head>
      <meta charset="UTF-8" />
      <meta name="viewport" content="width=device-width, initial-scale=1.0" />
      <title>MSL — Monitor de Sistemas en Línea</title>
    </head>
    <body>
      <div id="root"></div>
      <script type="module" src="./main.tsx"></script>
    </body>
  </html>
  ```
- `src/web/main.tsx` — monta `<StrictMode><main><h1>MSL — Monitor de Sistemas en Línea</h1></main></StrictMode>`
  con `createRoot(document.getElementById("root"))` (comprobando que no sea null).

Importaciones relativas con `.ts`/`.tsx` (matriz de §19.6).

**Done when**
- [ ] **WHEN** `pnpm build` runs **THE SYSTEM SHALL** exit 0 and produce `dist/server/index.js` and `dist/public/index.html`.
- [ ] **WHEN** `pnpm smoke` starts the built server on a free port **THE SYSTEM SHALL** answer `GET /health` with 200 and a JSON body whose `status` is `"ok"`, whose `version` equals the `version` in `package.json` and whose `commit` is `null` or a string.
- [ ] **WHEN** `pnpm smoke` requests `/` and `/login` **THE SYSTEM SHALL** answer 200 with `text/html` containing `<div id="root">`.
- [ ] **WHEN** `pnpm smoke` requests `GET /api/does-not-exist` **THE SYSTEM SHALL** answer 404 with a JSON body whose `error.code` is `NOT_FOUND` instead of the SPA page.
- [ ] **WHEN** `pnpm lint` and `pnpm typecheck` run **THE SYSTEM SHALL** exit 0 on the tree that includes every file copied from `workspace/`.

**Verify**
```bash
pnpm lint                      # expect: exit 0
pnpm typecheck                 # expect: exit 0 (tsconfig.json y tsconfig.web.json)
pnpm build                     # expect: exit 0
test -f dist/server/index.js   # expect: exit 0 — salida de tsconfig.build.json
test -f dist/public/index.html # expect: exit 0 — salida de vite.config.ts
pnpm smoke                     # expect: exit 0, "smoke: ok" — ARRANCA el entry point y comprueba /health, /, /login, /api/*
```

**Checkpoint**
```bash
git add -A && git commit -m "step 1: andamiaje ejecutable"
git tag step-01-andamiaje
```

---

#### Step 2 — Base de datos local, esquema msl y primera migración

**Do**
- `src/server/db/schema.ts` — el esquema completo de §4, tal cual.
- `src/server/db/client.ts` — `createDb(url)` → `{ sql, db }` con `postgres(url, { max: 10,
  idle_timeout: 20, connect_timeout: 10, onnotice: () => {} })` y `drizzle(sql, { schema })`;
  exporta `type Db`.
- `src/server/migrate.ts` — `loadConfig()`, `createDb(config.DATABASE_URL)`, `migrate(db, {
  migrationsFolder: "drizzle", migrationsSchema: "msl", migrationsTable: "__drizzle_migrations" })`,
  `sql.end()`; imprime `migrations applied`; exit 1 con el mensaje ante error.
- `src/server/env.ts` — añade `DATABASE_URL` (obligatoria, `^postgres(ql)?://`) y
  `DATABASE_URL_TEST` (opcional).
- `drizzle/**` — generado, no escrito a mano. Comandos, en orden:
  ```bash
  pnpm db:up
  pnpm db:generate
  sed -i 's/CREATE SCHEMA "msl";/CREATE SCHEMA IF NOT EXISTS "msl";/' drizzle/*.sql   # única edición manual permitida, antes de aplicar
  pnpm db:migrate
  ```
  `index.ts` todavía no abre conexión (llega en el paso 5).

**Done when**
- [ ] **WHEN** `pnpm db:up` runs **THE SYSTEM SHALL** exit 0 only after the `db` service healthcheck `pg_isready -h 127.0.0.1` passes, with Postgres published on `127.0.0.1:55432`.
- [ ] **WHEN** `pnpm db:migrate` runs against the `msl` database **THE SYSTEM SHALL** exit 0 and `pnpm db:check` SHALL report `msl.users`, `msl.systems`, `msl.checks`, `msl.incidents`, `msl.audit_events` and `msl.__drizzle_migrations` as present and `drizzle.__drizzle_migrations` and `public.__drizzle_migrations` as absent.
- [ ] **WHEN** `pnpm db:migrate` runs a second time **THE SYSTEM SHALL** exit 0 without applying any migration again.
- [ ] **WHEN** the SQL files in `drizzle/` are searched for the literal `CREATE SCHEMA "msl";` **THE SYSTEM SHALL** find no match, because the generated statement reads `CREATE SCHEMA IF NOT EXISTS "msl";`.
- [ ] **WHEN** `pnpm smoke` runs after this step **THE SYSTEM SHALL** still pass with `DATABASE_URL` now required by `loadConfig`.

**Verify**
```bash
pnpm db:up          # expect: exit 0 — compose espera al healthcheck
pnpm db:migrate     # expect: exit 0
pnpm db:migrate     # expect: exit 0 — segunda vez, nada que aplicar
pnpm db:check       # expect: exit 0 — todas "ok", ambas "absent"
status=0; grep -l 'CREATE SCHEMA "msl";' drizzle/*.sql || status=$?; test "$status" -eq 1
                    # expect: exit 0 — 1 = ninguna coincidencia · 2 = no hay .sql o error de grep, y eso falla
pnpm lint           # expect: exit 0
pnpm typecheck      # expect: exit 0
pnpm build          # expect: exit 0
node dist/server/migrate.js   # expect: exit 0, "migrations applied" — idempotente
pnpm smoke          # expect: exit 0
```

**Checkpoint**
```bash
git add -A && git commit -m "step 2: base de datos y esquema"
git tag step-02-base-datos
```

---

#### Step 3 — Seguridad (scrypt, AES-256-GCM) y usuarios con CLI

**Do**
- `src/server/security.ts` — `hashPassword(pw)` → `scrypt$16384$8$1$<salt_b64>$<hash_b64>` (sal 16
  bytes, clave 64 bytes, `crypto.scrypt` promisificado); `verifyPassword(pw, stored)` con
  `timingSafeEqual` (false ante formato inválido). `encryptSecret(plain, keyB64)` →
  `v1:<iv_b64>:<tag_b64>:<ct_b64>` (AES-256-GCM, IV 12 bytes); `decryptSecret(value, keyB64)` lanza
  si el formato, la clave (≠ 32 bytes) o la etiqueta no cuadran.
- `src/server/users/users.ts` — `createUser(db, { username, role, password })`,
  `findUserByUsername`, `findUserById`, `disableUser(db, username)` (pone `is_active=false`,
  `token_version = token_version + 1`). `runUserCreate(argv, { db, password, out })` y
  `runUserDisable(argv, { db, out })` parsean `--username` y `--role` y devuelven el código de salida
  (0 ok · 1 uso/validación, incluida contraseña ausente o < 12 · 2 ya existe · 3 no encontrado).
  `USER_CREATE_USAGE` / `USER_DISABLE_USAGE`.
- `src/server/cli/user-create.ts` y `src/server/cli/user-disable.ts` — si `argv` incluye `--help`,
  imprimen el uso y terminan con 0 **sin** llamar a `loadConfig()` ni abrir la BD. Si no:
  `loadConfig()`, `createDb`, `run…` con `password: rawEnv().MSL_NEW_USER_PASSWORD`,
  `process.exitCode = code`, `sql.end()`.
- `tests/server/security-users.test.ts` — cubre los seis criterios; usa `createDb(TEST_DATABASE_URL)`
  y `resetDb(sql)` de `tests/helpers/db.ts` en `beforeEach`.

**Done when**
- [ ] **WHEN** `hashPassword` hashes a password **THE SYSTEM SHALL** return a string of the form `scrypt$N$r$p$salt$hash`, and `verifyPassword` SHALL return true for that password and false for any other.
- [ ] **WHEN** `encryptSecret` encrypts a value with a 32-byte key **THE SYSTEM SHALL** return `v1:<iv_b64>:<tag_b64>:<ct_b64>`, `decryptSecret` SHALL return the original value, and decrypting an altered ciphertext SHALL throw.
- [ ] **WHEN** `runUserCreate` receives `--username Ana.Ops --role admin` with a password of 12 or more characters **THE SYSTEM SHALL** insert one `msl.users` row with username `ana.ops`, role `admin` and `token_version` 0, and return exit code 0.
- [ ] **WHEN** `runUserCreate` receives an existing username **THE SYSTEM SHALL** return exit code 2 and insert nothing, and WHEN the password is missing or shorter than 12 characters it SHALL return exit code 1.
- [ ] **WHEN** `runUserDisable` disables an active user **THE SYSTEM SHALL** set `is_active` to false, increment `token_version` by 1 and return 0, and for an unknown username it SHALL return exit code 3.
- [ ] **WHEN** `pnpm user:create --help` and `pnpm user:disable --help` run **THE SYSTEM SHALL** exit 0 and print usage without connecting to the database.

**Verify**
```bash
pnpm db:up                                          # expect: exit 0
pnpm test tests/server/security-users.test.ts      # expect: exit 0, 0 failed, 0 skipped
pnpm user:create --help                             # expect: exit 0, imprime el uso
pnpm user:disable --help                            # expect: exit 0, imprime el uso
status=0; grep -rnE '\.(skip|only)\(' tests || status=$?; test "$status" -eq 1
                                                    # expect: exit 0 — 1 = sin pruebas saltadas/enfocadas
pnpm lint                                           # expect: exit 0
pnpm typecheck                                      # expect: exit 0
```

**Checkpoint**
```bash
git add -A && git commit -m "step 3: seguridad y usuarios"
git tag step-03-seguridad-usuarios
```

---

#### Step 4 — Sesión JWT, autorización y guardia CSRF

**Do**
- `src/server/env.ts` — añade `JWT_SECRET` (≥ 32 caracteres, obligatoria), `SESSION_TTL_HOURS`
  (1..24, default 8), `COOKIE_SECURE` y `TRUST_PROXY` (`"true"|"false"` → boolean, default false).
- `src/server/auth/session.ts` — `createSessionToken(user, config)` (HS256, `sub`, `role`, `tv`,
  `exp` = ahora + TTL) y `verifySessionToken(token, config)` con `jose`; `SESSION_COOKIE =
  "msl_session"`; `setSessionCookie(c, token, config)` / `clearSessionCookie(c, config)` con
  `hono/cookie` (atributos de §8).
- `src/server/auth/middleware.ts` — `type Action`; `authorize(actor, action)`;
  `requireSession(deps)` (lee la cookie, verifica, recarga el usuario, compara `is_active` y `tv`,
  hace `c.set("user", { id, username, role })`); `requireAction(action)` → 403 `FORBIDDEN`;
  `csrfGuard()` → 415 `UNSUPPORTED_MEDIA_TYPE` / 403 `CSRF_REJECTED` en `POST|PUT|PATCH|DELETE`;
  `clientIp(c, config)`; `errorBody(code, message)`.
- `tests/server/session.test.ts` — monta una app Hono mínima de prueba con los middlewares y una
  ruta protegida; usuarios reales en `msl_test`.

**Done when**
- [ ] **WHEN** `createSessionToken` signs a user and `verifySessionToken` reads it with the same `JWT_SECRET` **THE SYSTEM SHALL** return the claims `sub`, `role` and `tv`, and SHALL reject a token signed with another secret or past its `exp`.
- [ ] **WHEN** a request without a valid `msl_session` cookie reaches a route guarded by `requireSession` **THE SYSTEM SHALL** answer 401 with `error.code` `UNAUTHENTICATED`.
- [ ] **WHEN** the token's `tv` differs from the user's `token_version`, or the user's `is_active` is false, **THE SYSTEM SHALL** answer 401 with `error.code` `UNAUTHENTICATED`.
- [ ] **WHEN** `authorize` is evaluated **THE SYSTEM SHALL** allow `viewer` only `system.read` and allow `admin` every action, and a route guarded by `requireAction` SHALL answer 403 with `error.code` `FORBIDDEN` for a denied action.
- [ ] **WHEN** a `POST` reaches the CSRF guard without `Content-Type: application/json` **THE SYSTEM SHALL** answer 415 with `error.code` `UNSUPPORTED_MEDIA_TYPE`, and WHEN its `Origin` host differs from the request host it SHALL answer 403 with `error.code` `CSRF_REJECTED`.

**Verify**
```bash
pnpm db:up                                   # expect: exit 0
pnpm test tests/server/session.test.ts      # expect: exit 0, 0 failed, 0 skipped
status=0; grep -rnE '\.(skip|only)\(' tests || status=$?; test "$status" -eq 1
                                             # expect: exit 0
pnpm lint                                    # expect: exit 0
pnpm typecheck                               # expect: exit 0
pnpm build                                   # expect: exit 0
node dist/server/cli/user-create.js --help   # expect: exit 0, imprime el uso
pnpm smoke                                   # expect: exit 0 — JWT_SECRET ya está en .env
```

**Checkpoint**
```bash
git add -A && git commit -m "step 4: sesion y autorizacion"
git tag step-04-sesion
```

---

#### Step 5 — Login, logout y me con auditoría

**Do**
- `src/server/audit.ts` — `writeAudit(dbOrTx, { actorId, actorIp, action, targetType, targetId,
  metadata })`; elimina de `metadata` toda clave que coincida con
  `/password|authorization|authheadervalue|token|secret|cookie/i` antes de insertar.
- `src/server/auth/routes.ts` — `createAuthRoutes(deps)`: `POST /login` (zod; limitador en memoria
  creado dentro de la fábrica: 10 intentos por IP por ventana de 60 s con reloj `deps.now`), `POST
  /logout` (204), `GET /me`. Contratos de §5.
- `src/server/app.ts` — `AppDeps` pasa a `{ config, db, now?: () => Date }`; monta
  `app.route("/api/auth", …)`; `csrfGuard` en `/api/*`. **`requireSession` se monta por
  sub-router** (`/api/auth/me` y `/api/auth/logout` aquí; `/api/systems/*`, `/api/events` y las
  rutas de reportes en sus pasos), **nunca en `/api/*`**, para que un `/api/*` sin ruta siga
  respondiendo 404 `NOT_FOUND` (lo comprueba `pnpm smoke`). El `app.all("/api/*")` 404 del
  paso 1 se registra **después** de todos los `app.route(...)` (Hono resuelve en orden de registro);
  lo mismo vale en los pasos 6 y 10.
- `src/server/index.ts` — crea `createDb(config.DATABASE_URL)` y la pasa a `createApp`; cierra `sql` al salir.
- `tests/server/auth.test.ts` — vía `createApp(deps).request(...)` contra `msl_test`.

**Done when**
- [ ] **WHEN** `POST /api/auth/login` receives valid credentials of an active user **THE SYSTEM SHALL** answer 200 with `{ user: { id, username, role } }`, set an `msl_session` cookie with `HttpOnly`, `SameSite=Strict` and `Path=/`, update `last_login_at` and write one `auth.login` row to `msl.audit_events`.
- [ ] **WHEN** the password is wrong or the user is disabled **THE SYSTEM SHALL** answer 401 with `error.code` `INVALID_CREDENTIALS`, set no cookie and write one `auth.login_failed` audit row whose `metadata` contains no password.
- [ ] **WHEN** one client IP sends an 11th login attempt within 60 seconds **THE SYSTEM SHALL** answer 429 with `error.code` `RATE_LIMITED`.
- [ ] **WHEN** `GET /api/auth/me` is called with the cookie from a successful login **THE SYSTEM SHALL** answer 200 with the same user, and `POST /api/auth/logout` SHALL answer 204 and expire the cookie with `Max-Age=0`.
- [ ] **WHEN** `COOKIE_SECURE` is `true` **THE SYSTEM SHALL** add the `Secure` attribute to the session cookie.

**Verify**
```bash
pnpm db:up                                # expect: exit 0
pnpm test tests/server/auth.test.ts      # expect: exit 0, 0 failed, 0 skipped
pnpm test                                 # expect: exit 0, 0 failed — regresión de pasos 3–4
status=0; grep -rnE '\.(skip|only)\(' tests || status=$?; test "$status" -eq 1
                                          # expect: exit 0
pnpm lint                                 # expect: exit 0
pnpm typecheck                            # expect: exit 0
pnpm build                                # expect: exit 0
pnpm smoke                                # expect: exit 0
```

**Checkpoint**
```bash
git add -A && git commit -m "step 5: login con auditoria"
git tag step-05-login
```

---

#### Step 6 — API de sistemas (CRUD, pausa, borrado lógico, encabezado cifrado)

**Do**
- `src/server/env.ts` — añade `MSL_ENCRYPTION_KEY` (obligatoria; base64 que decodifica a 32 bytes).
- `src/server/systems/repo.ts` — `type SystemSummary` (forma de §5), `toSystemSummary(row)` (nunca
  incluye el valor ni el texto cifrado), `listSystems`, `getSystem`, `createSystem`, `updateSystem`
  (semántica ausente/`null`/string), `pauseSystem`, `resumeSystem`, `softDeleteSystem` (los tres
  últimos cierran el incidente abierto), `getAuthHeader(row, key)` para el motor, y `type MslEvent =
  { type: "system.updated"; system: SystemSummary } | { type: "system.deleted"; id: string } | {
  type: "summary.updated"; summary: unknown }`.
- `src/server/systems/routes.ts` — `createSystemsRoutes(deps)` con las rutas de §5 salvo
  `check-now`, `checks` e `incidents`; auditoría en la misma transacción; tras cada mutación
  `deps.publish?.(evento)`.
- `src/server/app.ts` — `AppDeps` añade `publish?: (event: MslEvent) => void`; monta `/api/systems`.
- `tests/server/systems.test.ts` — admin y viewer reales; comprueba que ningún cuerpo de respuesta ni
  `audit_events.metadata` contiene el valor en claro del encabezado.

**Done when**
- [ ] **WHEN** an admin sends `POST /api/systems` with a valid body **THE SYSTEM SHALL** answer 201 with a system summary whose `status` is `UNKNOWN` and whose `hasAuthHeader` is true only if `authHeaderValue` was sent, and SHALL write one `system.create` audit row.
- [ ] **WHEN** a body has an invalid URL, an `intervalSeconds` outside 10–3600 or a `timeoutMs` outside 500–30000 **THE SYSTEM SHALL** answer 400 with `error.code` `VALIDATION_FAILED`, and a name already used by a non-deleted system SHALL answer 409 with `error.code` `CONFLICT`.
- [ ] **WHEN** system summaries are returned by `GET /api/systems` or `GET /api/systems/:id`, or audit metadata is written, **THE SYSTEM SHALL** NOT include the plaintext auth header value, and `msl.systems.auth_header_value_enc` SHALL start with `v1:`.
- [ ] **WHEN** `PATCH /api/systems/:id` omits `authHeaderValue` **THE SYSTEM SHALL** keep the stored value, WHEN it sends `null` it SHALL remove it, and WHEN it sends a string it SHALL replace it.
- [ ] **WHEN** a viewer calls `POST /api/systems`, `PATCH`, `DELETE`, `/pause` or `/resume` **THE SYSTEM SHALL** answer 403 with `error.code` `FORBIDDEN`, and an unknown or soft-deleted id SHALL answer 404 with `error.code` `NOT_FOUND`.
- [ ] **WHEN** an admin pauses, resumes and deletes a system **THE SYSTEM SHALL** report `status` `PAUSED`, then `UNKNOWN` with `consecutiveFailures` 0, then set `deleted_at` while keeping the row, writing `system.pause`, `system.resume` and `system.delete` audit rows.

**Verify**
```bash
pnpm db:up                                   # expect: exit 0
pnpm test tests/server/systems.test.ts      # expect: exit 0, 0 failed, 0 skipped
pnpm test                                    # expect: exit 0, 0 failed
status=0; grep -rnE '\.(skip|only)\(' tests || status=$?; test "$status" -eq 1
                                             # expect: exit 0
pnpm lint                                    # expect: exit 0
pnpm typecheck                               # expect: exit 0
pnpm build                                   # expect: exit 0
pnpm smoke                                   # expect: exit 0 — MSL_ENCRYPTION_KEY ya está en .env
```

**Checkpoint**
```bash
git add -A && git commit -m "step 6: api de sistemas"
git tag step-06-api-sistemas
```

---

#### Step 7 — Sondeo HTTP con undici y clasificación de resultados

**Do**
Genera primero el certificado de prueba (fixture commiteado, no es un secreto):
```bash
mkdir -p tests/fixtures/tls
MSYS_NO_PATHCONV=1 openssl req -x509 -newkey rsa:2048 -nodes -keyout tests/fixtures/tls/key.pem -out tests/fixtures/tls/cert.pem -days 3650 -subj "/CN=127.0.0.1"
# MSYS_NO_PATHCONV=1 evita que Git Bash en Windows convierta "/CN=…" en una ruta; en Ubuntu no tiene efecto.
```
Crea:
- `src/server/probe.ts` — con `request` y `Agent` importados de `undici`:
  - `type EndpointCheck = { ok; httpStatus; bodyStatus; latencyMs; errorCode; bodyExcerpt; version; commit }`.
  - `classifyResponse(httpStatus, bodyText)`, `errorCodeFrom(err)`, `rawStatus(health, ready | null)`
    con las reglas exactas de la tabla de clasificación de §5.
  - `dispatcherOptions(allowSelfSigned)` → `{ connect: { rejectUnauthorized: false } }` solo cuando
    es true; `getDispatcher(allowSelfSigned)` devuelve uno de dos `Agent` compartidos creados de forma
    perezosa dentro de una fábrica `createDispatchers()` (no a nivel de módulo).
  - `probeEndpoint({ url, timeoutMs, dispatcher, authHeader })`: `GET` con `signal:
    AbortSignal.timeout(timeoutMs)`, `headersTimeout`/`bodyTimeout` = `timeoutMs`, sin seguir
    redirecciones, lectura de cuerpo limitada a 1 MiB, extracto de 2048 caracteres, latencia con
    `performance.now()`.
  - `probeSystem(target, dispatchers)` → `{ raw, health, ready, errorCode, version, commit }`;
    `target` = `{ healthUrl, readyUrl, timeoutMs, allowSelfSigned, authHeader: { name, value } | null }`.
- `tests/server/probe.test.ts` — servidores `node:http` y `node:https` (con los PEM) en `127.0.0.1`
  puerto 0: 200 ok, 200 `{"status":"degraded"}`, 500, 302, texto no JSON, respuesta lenta (2000 ms
  con `timeoutMs` 500), puerto cerrado (abrir y cerrar un servidor para obtener un puerto libre), eco
  del encabezado de autorización, TLS autofirmado con y sin `allowSelfSigned`, y `rawStatus`.
  **Verifica aquí lo no verificado:** que `connect.rejectUnauthorized: false` en el `Agent` de undici
  deja pasar el certificado autofirmado.
- `tests/fixtures/tls/key.pem`, `tests/fixtures/tls/cert.pem` — generados por el comando de arriba.

**Done when**
- [ ] **WHEN** a target answers 200 with `{"status":"ok","version":"1.0.0","commit":null}` **THE SYSTEM SHALL** return `ok` true, `errorCode` null, `version` `1.0.0` and `commit` null.
- [ ] **WHEN** a target answers 200 with `{"status":"degraded"}`, 500, 302 or a non-JSON body **THE SYSTEM SHALL** return `errorCode` `STATUS_NOT_OK` with `bodyStatus` `degraded`, `HTTP_500`, `HTTP_302` and `INVALID_JSON` respectively, without following the redirect.
- [ ] **WHEN** a target does not answer within `timeoutMs` **THE SYSTEM SHALL** return `errorCode` `TIMEOUT`, and WHEN nothing listens on the port it SHALL return `errorCode` `ECONNREFUSED`.
- [ ] **WHEN** a system has an auth header configured **THE SYSTEM SHALL** send that header name and value on both the health and the ready request.
- [ ] **WHEN** a self-signed HTTPS target is probed **THE SYSTEM SHALL** return an `errorCode` containing `SELF_SIGNED` if `allowSelfSigned` is false and `ok` true if it is true, and `dispatcherOptions(true).connect.rejectUnauthorized` SHALL be `false` while `dispatcherOptions(false)` SHALL NOT set it to `false`.
- [ ] **WHEN** `rawStatus` combines the endpoint results **THE SYSTEM SHALL** return `DOWN` for a failed health check, `DEGRADED` for a passing health with a failing ready, and `UP` when both pass or when there is no `readyUrl`.

**Verify**
```bash
pnpm db:up                                 # expect: exit 0 (global-setup de Vitest)
pnpm test tests/server/probe.test.ts      # expect: exit 0, 0 failed, 0 skipped
pnpm test                                  # expect: exit 0, 0 failed
status=0; grep -rnE '\.(skip|only)\(' tests || status=$?; test "$status" -eq 1
                                           # expect: exit 0
pnpm lint                                  # expect: exit 0
pnpm typecheck                             # expect: exit 0
pnpm build                                 # expect: exit 0
```

**Checkpoint**
```bash
git add -A && git commit -m "step 7: sondeo http"
git tag step-07-sondeo
```

---

#### Step 8 — Máquina de estados, incidentes y escritura transaccional

**Do**
- `src/server/env.ts` — añade `PROBE_TICK_MS` (200..10000, default 1000), `PROBE_CONCURRENCY`
  (1..100, default 10), `FAILURE_THRESHOLD` (1..10, default 3).
- `src/server/monitor/state.ts` — función pura `nextState({ status, consecutiveFailures }, raw,
  threshold)` → `{ status, consecutiveFailures, incident: "none" | "open" | "close" | "switch" |
  "touch" }`, exactamente la tabla de la máquina de estados de §5.
- `src/server/monitor/record.ts` — `recordCheck(db, systemId, result, { threshold, checkedAt })`:
  en una transacción, `select … for update` del sistema; si está en pausa o borrado devuelve `null`
  sin escribir; si no, inserta en `checks`, actualiza `systems` (`current_status`,
  `consecutive_failures`, `last_checked_at = checkedAt`, `last_version`, `last_commit`,
  `last_error_code` null cuando UP) y aplica la acción de incidente; devuelve el `SystemSummary`.
- `tests/server/monitor-state.test.ts` — tabla de casos de `nextState` + `recordCheck` contra `msl_test`.

**Done when**
- [ ] **WHEN** `nextState` receives raw `UP` **THE SYSTEM SHALL** return status `UP` and `consecutiveFailures` 0 from any prior status.
- [ ] **WHEN** `nextState` receives consecutive non-UP results with a threshold of 3 **THE SYSTEM SHALL** keep the prior status on the first and second failure and switch to the latest raw result on the third.
- [ ] **WHEN** a system already `DEGRADED` receives a raw `DOWN` **THE SYSTEM SHALL** switch to `DOWN` on that check, closing the `DEGRADED` incident and opening a `DOWN` incident.
- [ ] **WHEN** `recordCheck` processes a result **THE SYSTEM SHALL**, in one transaction, insert one `msl.checks` row, update `current_status`, `consecutive_failures`, `last_checked_at`, `last_version`, `last_commit` and `last_error_code`, and open or close incidents.
- [ ] **WHEN** a system returns to `UP` **THE SYSTEM SHALL** set `ended_at` on its open incident, and no system SHALL ever have more than one incident with `ended_at` null.
- [ ] **WHEN** the system was paused or soft-deleted before `recordCheck` runs **THE SYSTEM SHALL** write no `msl.checks` row and return `null`.

**Verify**
```bash
pnpm db:up                                       # expect: exit 0
pnpm test tests/server/monitor-state.test.ts    # expect: exit 0, 0 failed, 0 skipped
pnpm test                                        # expect: exit 0, 0 failed
status=0; grep -rnE '\.(skip|only)\(' tests || status=$?; test "$status" -eq 1
                                                 # expect: exit 0
pnpm lint                                        # expect: exit 0
pnpm typecheck                                   # expect: exit 0
pnpm build                                       # expect: exit 0
pnpm smoke                                       # expect: exit 0
```

**Checkpoint**
```bash
git add -A && git commit -m "step 8: maquina de estados"
git tag step-08-estados
```

---

#### Step 9 — Planificador, check-now y /ready del MSL

**Do**
- `src/server/monitor/scheduler.ts` — `createScheduler({ db, config, now, probe = probeSystem,
  onChecked, onError })` → `{ start(), stop(), tick(), checkNow(id), idle(), lastHeartbeat() }`.
  `tick()` registra el latido (`now()`), selecciona sistemas no borrados, no pausados y vencidos
  (`last_checked_at` null o `now - last_checked_at >= interval_seconds`), salta los que ya están en
  vuelo (Set por instancia) y los ejecuta con un limitador propio de `PROBE_CONCURRENCY` (sin
  dependencias). Cada ejecución: descifra el encabezado (`getAuthHeader`), `probe`, `recordCheck`,
  `onChecked(summary)`. Errores → `onError(err)`, nunca tiran el proceso. `checkNow(id)` devuelve la
  promesa del sondeo; `idle()` resuelve cuando no queda nada en vuelo. `start()` usa `setInterval`
  con `PROBE_TICK_MS` y evita solapar selecciones.
- `src/server/app.ts` — `AppDeps` añade `scheduler?: { checkNow(id): Promise<unknown>;
  lastHeartbeat(): Date | null }`; `GET /ready` según §5 (BD `select 1` + latido < 90 000 ms con
  `deps.now`).
- `src/server/systems/routes.ts` — `POST /api/systems/:id/check-now` (admin; 409 si pausado; 202;
  audita `system.check_now`).
- `src/server/index.ts` — crea y arranca el planificador (`onError` → `console.error` en JSON hasta
  el paso 11); lo detiene al salir.
- `tests/server/scheduler.test.ts` — reloj inyectado y sondeo falso controlable.

**Done when**
- [ ] **WHEN** `tick` runs at an injected time **THE SYSTEM SHALL** probe exactly the non-paused, non-deleted systems whose `last_checked_at` is null or at least `interval_seconds` old.
- [ ] **WHEN** five systems are due with a concurrency limit of 2 **THE SYSTEM SHALL** never have more than 2 probes in flight, and a system whose probe is still running SHALL NOT be probed again by the next tick.
- [ ] **WHEN** an admin calls `POST /api/systems/:id/check-now` **THE SYSTEM SHALL** answer 202 and one new `msl.checks` row SHALL exist once the probe settles, a paused system SHALL answer 409 with `error.code` `CONFLICT`, and a viewer SHALL get 403.
- [ ] **WHEN** `GET /ready` runs with a reachable database and a scheduler heartbeat younger than 90 seconds **THE SYSTEM SHALL** answer 200 with `status` `"ok"`, `version` and `commit`, and with no heartbeat or one 91 seconds old it SHALL answer 503 with `status` `"error"`.
- [ ] **WHEN** `pnpm smoke` runs **THE SYSTEM SHALL** still answer `/health` with 200 while the scheduler is running.

**Verify**
```bash
pnpm db:up                                   # expect: exit 0 — el planificador del smoke usa la BD de dev
pnpm test tests/server/scheduler.test.ts    # expect: exit 0, 0 failed, 0 skipped
pnpm test                                    # expect: exit 0, 0 failed
status=0; grep -rnE '\.(skip|only)\(' tests || status=$?; test "$status" -eq 1
                                             # expect: exit 0
pnpm lint                                    # expect: exit 0
pnpm typecheck                               # expect: exit 0
pnpm build                                   # expect: exit 0
pnpm smoke                                   # expect: exit 0
```

**Checkpoint**
```bash
git add -A && git commit -m "step 9: planificador y ready"
git tag step-09-planificador
```

---

#### Step 10 — SSE en vivo y reportes (summary, timeline, checks, incidents)

**Do**
- `src/server/events.ts` — `createEventBus()` → `{ publish(event), subscribe(fn) → unsubscribe,
  size() }`; `createEventsRoutes(deps)` con `GET /` (montado en `/api/events`): `requireSession`,
  `streamSSE` de `hono/streaming`, `writeSSE({ event, data: JSON.stringify(…) })` por evento,
  comentario `: heartbeat` cada 25 s con revalidación de la sesión, `onAbort` → desuscribir.
- `src/server/reports.ts` — `createReportsRoutes(deps)`: `GET /summary`, `GET /timeline`, `GET
  /systems/:id/checks` (zod `hours` entero 1..168, default 24; máx. 2000 filas) y `GET
  /systems/:id/incidents` (máx. 100), con los contratos de §5; `computeSummary(db)`;
  `createSummaryPublisher({ db, publish, minIntervalMs: 5000, now })` que agrupa emisiones de
  `summary.updated`.
- `src/server/app.ts` — monta `/api/events` y las rutas de reportes bajo `/api`; `AppDeps` añade `bus?`.
- `src/server/index.ts` — crea el bus; `publish: bus.publish` en `createApp`; `onChecked` del
  planificador → `bus.publish({ type: "system.updated", system })` + publicador de resumen.
- `tests/server/live.test.ts` — lee el `ReadableStream` de `app.request("/api/events")` con cookie,
  dispara `scheduler.checkNow` con sondeo falso y espera el evento; inserta chequeos con
  `checked_at` controlado para summary/timeline/checks/incidents.

**Done when**
- [ ] **WHEN** `GET /api/events` is requested without a session **THE SYSTEM SHALL** answer 401, and with a session it SHALL answer 200 with `Content-Type` `text/event-stream`.
- [ ] **WHEN** a check is recorded while a client is connected to `/api/events` **THE SYSTEM SHALL** deliver an `event: system.updated` message whose data is that system's summary JSON.
- [ ] **WHEN** `GET /api/summary` runs over 3 `UP` and 1 `DOWN` checks from the last 24 hours **THE SYSTEM SHALL** return per-status counts of the current systems and `availability24h` 75.
- [ ] **WHEN** `GET /api/timeline` runs **THE SYSTEM SHALL** return, for every non-deleted system, 48 half-hour buckets ordered oldest first, each holding the worst raw status in that bucket or `NONE`.
- [ ] **WHEN** `GET /api/systems/:id/checks` receives `hours=0` or `hours=169` **THE SYSTEM SHALL** answer 400 with `error.code` `VALIDATION_FAILED`, with `hours=1` it SHALL return only the last hour's checks newest first, and for an unknown id it SHALL answer 404.
- [ ] **WHEN** `GET /api/systems/:id/incidents` runs **THE SYSTEM SHALL** return that system's incidents newest first.

**Verify**
```bash
pnpm db:up                              # expect: exit 0
pnpm test tests/server/live.test.ts    # expect: exit 0, 0 failed, 0 skipped
pnpm test                               # expect: exit 0, 0 failed
status=0; grep -rnE '\.(skip|only)\(' tests || status=$?; test "$status" -eq 1
                                        # expect: exit 0
pnpm lint                               # expect: exit 0
pnpm typecheck                          # expect: exit 0
pnpm build                              # expect: exit 0
pnpm smoke                              # expect: exit 0
```

**Checkpoint**
```bash
git add -A && git commit -m "step 10: sse y reportes"
git tag step-10-sse-reportes
```

---

#### Step 11 — Retención de datos y logging estructurado

**Do**
- `src/server/env.ts` — añade `CHECK_RETENTION_DAYS` (1..365, default 7), `INCIDENT_RETENTION_DAYS`
  (1..3650, default 90), `LOG_LEVEL` (`debug|info|warn|error`, default `info`).
- `src/server/retention.ts` — `runRetention({ db, now, checkDays, incidentDays, batchSize = 5000 })`:
  bucle `delete … where id in (select id … limit batchSize)` hasta 0 filas, para `checks` con
  `checked_at < now - checkDays` y para `incidents` con `ended_at is not null and ended_at < now -
  incidentDays`; devuelve `{ checksDeleted, incidentsDeleted }`.
- `src/server/logger.ts` — `createLogger({ level, write = (line) => process.stdout.write(line) })`
  → `debug|info|warn|error(msg, fields?)`; una línea JSON `{ ts, level, msg, …fields }`; redacta a
  `"[REDACTED]"` (en cualquier profundidad) las claves que coincidan con
  `/authorization|password|token|cookie|secret|authheadervalue/i`.
- `src/server/index.ts` — logger para arranque, errores del planificador y retención;
  `runRetention` 60 s tras arrancar y luego cada hora (`setInterval`, `unref()`).
- `tests/server/retention.test.ts` — retención contra `msl_test` y redacción del logger con `write` falso.

**Done when**
- [ ] **WHEN** `runRetention` runs with `checkDays` 7 **THE SYSTEM SHALL** delete checks older than 7 days and keep newer ones.
- [ ] **WHEN** `runRetention` runs with `incidentDays` 90 **THE SYSTEM SHALL** delete closed incidents whose `ended_at` is older than 90 days and keep open incidents of any age.
- [ ] **WHEN** more old rows exist than `batchSize` **THE SYSTEM SHALL** keep deleting in batches until none remain and return the total number deleted.
- [ ] **WHEN** the logger receives fields named `authorization`, `password`, `token`, `cookie` or `authHeaderValue` **THE SYSTEM SHALL** write one JSON line per entry with those values replaced by `[REDACTED]`.
- [ ] **WHEN** `pnpm smoke` runs **THE SYSTEM SHALL** still pass with the retention job and the logger wired into `src/server/index.ts`.

**Verify**
```bash
pnpm db:up                                   # expect: exit 0
pnpm test tests/server/retention.test.ts    # expect: exit 0, 0 failed, 0 skipped
pnpm test                                    # expect: exit 0, 0 failed
status=0; grep -rnE '\.(skip|only)\(' tests || status=$?; test "$status" -eq 1
                                             # expect: exit 0
pnpm lint                                    # expect: exit 0
pnpm typecheck                               # expect: exit 0
pnpm build                                   # expect: exit 0
pnpm smoke                                   # expect: exit 0
```

**Checkpoint**
```bash
git add -A && git commit -m "step 11: retencion y logging"
git tag step-11-retencion
```

---

#### Step 12 — Tokens de diseño y tema claro/oscuro sin parpadeo

**Do**
- `src/web/styles/globals.css` — exactamente el bloque de §7 (único archivo con colores).
- `src/web/index.html` — añade dentro de `<head>`, después de `<title>` y antes de cualquier otro
  script, exactamente:
  ```html
  <script data-msl-theme>
    (function () {
      try {
        var pref = localStorage.getItem("msl-theme");
        var dark = pref === "dark" || ((pref === null || pref === "system") && window.matchMedia("(prefers-color-scheme: dark)").matches);
        document.documentElement.classList.toggle("dark", dark);
      } catch (e) {}
    })();
  </script>
  ```
- `src/web/main.tsx` — importa `@fontsource-variable/inter`, `@fontsource-variable/jetbrains-mono`
  y `./styles/globals.css`; el `<h1>` usa `className="text-xl font-semibold text-foreground"`.
- `src/web/lib/theme.ts` — `type ThemePref = "light" | "dark" | "system"`, `THEME_STORAGE_KEY =
  "msl-theme"`, `resolveTheme(pref, prefersDark)` (pura), `readThemePref()`,
  `applyTheme(pref)` (escribe la clave, alterna `.dark`) y `watchSystemTheme(cb)` (`matchMedia`
  change); sin acceso a `document`/`window` a nivel de módulo.
- `tests/web/theme.test.ts` — lee `src/web/index.html` y `globals.css` con `node:fs`; prueba
  `resolveTheme`. Contiene la lista de los tokens de la tabla de §7 y comprueba cada uno en `:root`
  y en `.dark`.

**Done when**
- [ ] **WHEN** `src/web/index.html` is read **THE SYSTEM SHALL** contain the inline `<script data-msl-theme>` inside `<head>`, before the module entry script, so the `dark` class is set before first paint.
- [ ] **WHEN** `src/web/styles/globals.css` is read **THE SYSTEM SHALL** define every token of the design-token table in both the `:root` and the `.dark` block.
- [ ] **WHEN** `resolveTheme` receives `light`, `dark` or `system` with either OS preference **THE SYSTEM SHALL** return `dark` only for `dark`, or for `system` when the OS prefers dark.
- [ ] **WHEN** the hex-literal grep runs over the `.ts`, `.tsx` and `.html` files in `src/web` **THE SYSTEM SHALL** find no match.
- [ ] **WHEN** `pnpm build` runs **THE SYSTEM SHALL** exit 0 and `dist/public/index.html` SHALL contain `data-msl-theme`.

**Verify**
```bash
pnpm db:up                                 # expect: exit 0 (global-setup de Vitest)
pnpm test tests/web/theme.test.ts         # expect: exit 0, 0 failed, 0 skipped
status=0; grep -rnE '#[0-9A-Fa-f]{3}([0-9A-Fa-f]{3})?\b' src/web --include='*.ts' --include='*.tsx' --include='*.html' || status=$?; test "$status" -eq 1
                                           # expect: exit 0 — 1 = ningún hex fuera de globals.css
pnpm lint                                  # expect: exit 0 (Biome con tailwindDirectives)
pnpm typecheck                             # expect: exit 0
pnpm build                                 # expect: exit 0
grep -q 'data-msl-theme' dist/public/index.html   # expect: exit 0
pnpm smoke                                 # expect: exit 0
```

**Checkpoint**
```bash
git add -A && git commit -m "step 12: tokens y tema"
git tag step-12-tema
```

---

#### Step 13 — Primitivas UI, tipos compartidos y cliente API

**Do**
- `src/web/components/ui.tsx` — primitivas estilo shadcn sin CLI (cva + `twMerge(clsx(...))`):
  `cn()`, `Button` (variantes `primary|secondary|ghost|destructive`, tamaños `sm|md`), `Input`,
  `Label`, `Select` (nativo), `Switch` (checkbox nativo con `role="switch"`), `Card`, `Badge`,
  `Skeleton`, `Dialog` (envoltorio de `<dialog>` con `showModal()`/`close()`, título con
  `aria-labelledby`, cierre con Esc) y `Alert` (`role="alert"`). Solo clases de token (§7);
  anillo de foco `focus-visible:ring-2 ring-primary ring-offset-2 ring-offset-background`.
- `src/web/components/status-pill.tsx` — `StatusPill({ status })`: icono lucide (`CircleCheck` UP,
  `TriangleAlert` DEGRADED, `CircleX` DOWN, `CirclePause` PAUSED, `LoaderCircle` UNKNOWN con
  `motion-safe:animate-spin`) + texto de `STATUS_META`, colores `text-status-*`/`bg-status-*-bg`.
- `src/web/lib/types.ts` — `SystemStatus`, `SystemSummary`, `Summary`, `TimelineItem`, `Check`,
  `Incident`, `Me` (formas de §5) y `STATUS_META: Record<SystemStatus, { label, tone }>` con las
  etiquetas `UP` "En línea", `DEGRADED` "Degradado", `DOWN` "Caído", `PAUSED` "En pausa",
  `UNKNOWN` "Verificando".
- `src/web/lib/api.ts` — `class ApiError extends Error { status; code }`; `apiFetch<T>(path, init?)`
  con `credentials: "same-origin"`, `Content-Type: application/json` y cuerpo `{}` por defecto en
  `POST|PATCH|DELETE`, 204 → `undefined`, error → `ApiError` con `error.code`/`error.message` del
  cuerpo (o `INTERNAL`); `setUnauthorizedHandler(fn)` llamado ante 401; funciones tipadas `api.me`,
  `api.login`, `api.logout`, `api.summary`, `api.timeline`, `api.systems`, `api.system`,
  `api.createSystem`, `api.updateSystem`, `api.deleteSystem`, `api.pauseSystem`,
  `api.resumeSystem`, `api.checkNow`, `api.checks`, `api.incidents`.
- `tests/web/api.test.ts` — sustituye `globalThis.fetch` con `vi.fn()`; nada de DOM.

**Done when**
- [ ] **WHEN** `apiFetch` sends a `POST`, `PATCH` or `DELETE` without a body **THE SYSTEM SHALL** send `Content-Type: application/json`, the body `{}` and `credentials: "same-origin"`.
- [ ] **WHEN** the server answers with an error envelope **THE SYSTEM SHALL** reject with an `ApiError` carrying the HTTP status and `error.code`, and a 401 SHALL also call the registered unauthorized handler once.
- [ ] **WHEN** the server answers 204 **THE SYSTEM SHALL** resolve `apiFetch` with `undefined`.
- [ ] **WHEN** `STATUS_META` is read **THE SYSTEM SHALL** label `UP` "En línea", `DEGRADED` "Degradado", `DOWN` "Caído", `PAUSED` "En pausa" and `UNKNOWN` "Verificando".
- [ ] **WHEN** the hex-literal grep runs over the `.ts`, `.tsx` and `.html` files in `src/web` **THE SYSTEM SHALL** find no match.

**Verify**
```bash
pnpm db:up                             # expect: exit 0 (global-setup de Vitest)
pnpm test tests/web/api.test.ts       # expect: exit 0, 0 failed, 0 skipped
status=0; grep -rnE '#[0-9A-Fa-f]{3}([0-9A-Fa-f]{3})?\b' src/web --include='*.ts' --include='*.tsx' --include='*.html' || status=$?; test "$status" -eq 1
                                       # expect: exit 0
status=0; grep -rnE '\.(skip|only)\(' tests || status=$?; test "$status" -eq 1
                                       # expect: exit 0
pnpm lint                              # expect: exit 0
pnpm typecheck                         # expect: exit 0 — también decide los nombres de iconos de lucide
pnpm build                             # expect: exit 0
```

**Checkpoint**
```bash
git add -A && git commit -m "step 13: primitivas ui y cliente api"
git tag step-13-primitivas
```

---

#### Step 14 — Router code-based, login y shell autenticado

**Do**
- `src/web/router.tsx` — `createRootRoute` (renderiza `<Outlet />`), ruta `/login`, ruta layout sin
  path `id: "authed"` con `beforeLoad: async ({ context }) => { try { await
  context.queryClient.ensureQueryData(meQuery) } catch { throw redirect({ to: "/login" }) } }` y
  `component: AppShell`, ruta índice `/` → `DashboardPage`; `createRouter({ routeTree, context: {
  queryClient } })`; `declare module "@tanstack/react-router" { interface Register { router: typeof
  router } }`. `setUnauthorizedHandler` redirige a `/login` y limpia la caché.
- `src/web/pages/login.tsx` — formulario react-hook-form + zod (`username` y `password`
  obligatorios), `<Label htmlFor>` en cada campo, error de API en `Alert` con los textos de §8;
  al éxito `queryClient.setQueryData(["me"], user)` y navega a `/`. Tarjeta centrada con el nombre
  del producto.
- `src/web/pages/dashboard.tsx` — versión mínima: `useQuery(["systems"])` y una lista con el nombre
  y `<StatusPill>` de cada sistema (el paso 15 la reemplaza).
- `src/web/components/app-shell.tsx` — cabecera con "MSL", navegación (`Panel`, y `Sistemas` →
  `/admin/systems` solo para admin; el enlace se activa en el paso 16), selector de tema `Select`
  (Claro / Oscuro / Sistema) con `aria-label="Tema"` usando `applyTheme`, usuario y botón "Salir"
  (`api.logout`, limpia caché, navega a `/login`); `<main>` con `<Outlet />`.
- `src/web/main.tsx` — `QueryClient` (`retry: 1`, `refetchOnWindowFocus: false`),
  `QueryClientProvider` + `RouterProvider`; mantiene los imports de fuentes y CSS.

**Done when**
- [ ] **WHEN** `pnpm build` runs **THE SYSTEM SHALL** exit 0 with the code-based TanStack Router setup and no `@tanstack/router-plugin` referenced in `package.json`, `vite.config.ts` or `src/web`.
- [ ] **WHEN** `src/web/router.tsx` is read **THE SYSTEM SHALL** contain a `beforeLoad` guard on the authenticated layout route that redirects to `/login`.
- [ ] **WHEN** `pnpm smoke` requests `/login` from the built server **THE SYSTEM SHALL** answer 200 with the SPA entry containing `<div id="root">`.
- [ ] **WHEN** `pnpm lint` and `pnpm typecheck` run **THE SYSTEM SHALL** exit 0 with the router, login page, minimal dashboard and app shell in place.

**Verify**
```bash
status=0; grep -rn 'router-plugin' package.json vite.config.ts src/web || status=$?; test "$status" -eq 1
                                      # expect: exit 0 — 1 = sin plugin de router
grep -q 'beforeLoad' src/web/router.tsx   # expect: exit 0
status=0; grep -rnE '#[0-9A-Fa-f]{3}([0-9A-Fa-f]{3})?\b' src/web --include='*.ts' --include='*.tsx' --include='*.html' || status=$?; test "$status" -eq 1
                                      # expect: exit 0
pnpm lint                             # expect: exit 0
pnpm typecheck                        # expect: exit 0
pnpm build                            # expect: exit 0
pnpm smoke                            # expect: exit 0
```

**Checkpoint**
```bash
git add -A && git commit -m "step 14: router login y shell"
git tag step-14-router-login
```

---

#### Step 15 — Panel visual en vivo (KPIs, tarjetas, sparkline, barra 24 h, SSE)

**Do**
- `src/web/lib/dashboard.ts` — funciones puras: `STATUS_ORDER` (`DOWN`, `DEGRADED`, `UNKNOWN`,
  `UP`, `PAUSED`); `sortSystems(list)` (por ese orden y luego nombre con `localeCompare("es")`);
  `filterSystems(list, { environment, status })` (`"all"` = sin filtro); `isStale(lastCheckedAt,
  now)` (> 90 000 ms o null en sistema no pausado); `applySystemUpdate(list, summary)` (reemplaza por
  `id` o añade); `removeSystem(list, id)`; `sparklinePath(points, width, height)` → atributo `d` de
  un `<path>` SVG (cadena vacía con menos de 2 puntos).
- `src/web/lib/sse.ts` — hook `useLiveUpdates(queryClient)` según §6 (EventSource, `setQueryData`
  con `applySystemUpdate`/`removeSystem`, invalidación única en reconexión, estado `connected`
  expuesto para el chip "Reconectando…"); cierra el EventSource al desmontar.
- `src/web/components/system-card.tsx` — `<article data-testid="system-card"
  data-status={status} aria-label={name}>` con enlace del nombre a `/systems/$systemId`,
  `StatusPill`, entorno en `Badge`, código de error en mono (si hay), versión y commit (7 caracteres)
  en mono, "hace N s/min" del último chequeo, insignia "Sin datos recientes" si `isStale`,
  sparkline SVG (`stroke="currentColor"` + `text-primary`) y barra de 48 segmentos (`bg-status-*`,
  `bg-border` para `NONE`, `title` con la hora). Tarjeta `DOWN`: borde `border-status-down` y
  `motion-safe:animate-pulse-ring`.
- `src/web/pages/dashboard.tsx` — reemplaza la lista mínima: `KpiStrip` (Total, En línea,
  Degradado, Caído, Disponibilidad 24 h con `—` si es null), filtros de entorno y estado (`Select`
  con `Label`), rejilla 1/2/3/4 columnas, estados de carga/vacío/error de §6, `useLiveUpdates`.
- `tests/web/dashboard.test.ts` — pruebas de las funciones puras.

**Done when**
- [ ] **WHEN** `sortSystems` orders systems **THE SYSTEM SHALL** place `DOWN` first, then `DEGRADED`, `UNKNOWN`, `UP` and `PAUSED`, and order systems with the same status by name.
- [ ] **WHEN** `filterSystems` receives an environment or status filter **THE SYSTEM SHALL** return only matching systems, and the value `all` SHALL not filter.
- [ ] **WHEN** `applySystemUpdate` receives a summary whose id exists **THE SYSTEM SHALL** replace that item without duplicating it, and for a new id it SHALL append it, while `removeSystem` SHALL drop the item with the given id.
- [ ] **WHEN** `isStale` evaluates a non-paused system whose `lastCheckedAt` is more than 90 seconds old or null **THE SYSTEM SHALL** return true, and false for a check 30 seconds old.
- [ ] **WHEN** `sparklinePath` receives fewer than 2 points **THE SYSTEM SHALL** return an empty string, and for 2 or more points a path starting with `M`.
- [ ] **WHEN** `pnpm build` runs **THE SYSTEM SHALL** exit 0 and the hex-literal grep over `src/web` SHALL find no match.

**Verify**
```bash
pnpm db:up                                # expect: exit 0 (global-setup de Vitest)
pnpm test tests/web/dashboard.test.ts    # expect: exit 0, 0 failed, 0 skipped
pnpm test                                 # expect: exit 0, 0 failed
status=0; grep -rnE '#[0-9A-Fa-f]{3}([0-9A-Fa-f]{3})?\b' src/web --include='*.ts' --include='*.tsx' --include='*.html' || status=$?; test "$status" -eq 1
                                          # expect: exit 0
status=0; grep -rnE '\.(skip|only)\(' tests || status=$?; test "$status" -eq 1
                                          # expect: exit 0
pnpm lint                                 # expect: exit 0
pnpm typecheck                            # expect: exit 0
pnpm build                                # expect: exit 0
pnpm smoke                                # expect: exit 0
```

**Checkpoint**
```bash
git add -A && git commit -m "step 15: panel en vivo"
git tag step-15-panel
```

---

#### Step 16 — Detalle de sistema y administración (alta, edición, pausa, borrado)

**Do**
- `src/web/pages/system-detail.tsx` — cabecera con nombre, `StatusPill`, entorno, versión, commit,
  URLs y botón "Verificar ahora" (solo admin, `api.checkNow`); `LineChart` de Recharts
  (`ResponsiveContainer`, latencia de health de las últimas 24 h; trazo `var(--primary)`, ejes
  `var(--muted-foreground)`, rejilla `var(--border)`); lista de incidentes (estado, inicio, fin o
  "Abierto", duración, códigos); tabla de los últimos 50 chequeos (hora, estado bruto, HTTP health/
  ready, latencia, código de error, extracto en `<details>`). Se actualiza con el mismo SSE.
- `src/web/components/system-form.tsx` — react-hook-form + zod con los campos y límites de §5;
  `Switch` "Aceptar certificados autofirmados"; encabezado de autorización: nombre + valor tipo
  `password`; en edición, si `hasAuthHeader`, el valor queda vacío con el texto "Configurado —
  déjalo vacío para conservarlo" y un checkbox "Eliminar encabezado" (envía `null`). Cada campo con
  `Label` y error con `aria-describedby`.
- `src/web/pages/admin-systems.tsx` — tabla de sistemas (nombre, entorno, estado, intervalo,
  acciones con `aria-label`: Editar, Pausar/Reanudar, Eliminar), botón "Nuevo sistema" que abre
  `SystemForm` en `Dialog`, confirmación de borrado en `Dialog`; errores de API en `Alert`.
- `src/web/router.tsx` — rutas `/systems/$systemId` y `/admin/systems` (la segunda redirige a `/`
  si `role !== "admin"`); el enlace "Sistemas" del shell apunta a ella.
- `e2e/admin.spec.ts` — inicia sesión como `e2e-admin` / `E2e-Admin-Passw0rd!` (creado por
  `e2e/prepare.ts`); crea "Sistema E2E Admin" con health `http://127.0.0.1:9/health` (puerto
  cerrado: la tarjeta sigue en "Verificando" hasta el segundo fallo, 30 s después); comprueba la
  tarjeta; edita el nombre; pausa y reanuda; abre el detalle; elimina. Selectores por rol y etiqueta.

**Done when**
- [ ] **WHEN** an admin logs in at `/login` and creates a system from `/admin/systems` **THE SYSTEM SHALL** show a card for it on `/` with the label "Verificando".
- [ ] **WHEN** the admin edits that system's name **THE SYSTEM SHALL** show the new name in the admin table and on the dashboard.
- [ ] **WHEN** the admin pauses the system **THE SYSTEM SHALL** show "En pausa" on its card, and WHEN the admin resumes it the card SHALL no longer show "En pausa".
- [ ] **WHEN** the admin opens the system's detail page **THE SYSTEM SHALL** show its name, its health URL and the incidents section.
- [ ] **WHEN** the admin deletes the system and confirms **THE SYSTEM SHALL** remove its row from the admin table and its card from the dashboard.

**Verify**
```bash
pnpm db:up                           # expect: exit 0 — e2e/prepare.ts usa msl_test
pnpm lint                            # expect: exit 0
pnpm typecheck                       # expect: exit 0
pnpm build                           # expect: exit 0 — el webServer e2e arranca dist/server/index.js
pnpm test:e2e e2e/admin.spec.ts      # expect: exit 0, 0 failed
status=0; grep -rnE '#[0-9A-Fa-f]{3}([0-9A-Fa-f]{3})?\b' src/web --include='*.ts' --include='*.tsx' --include='*.html' || status=$?; test "$status" -eq 1
                                     # expect: exit 0
pnpm test                            # expect: exit 0, 0 failed
```

**Checkpoint**
```bash
git add -A && git commit -m "step 16: detalle y administracion"
git tag step-16-detalle-admin
```

---

#### Step 17 — E2E del ciclo de monitoreo y contraste en ambos temas

**Do**
- `e2e/monitor.spec.ts` — `POST http://127.0.0.1:3201/__control/up` (vía `request` de Playwright);
  inicia sesión; crea por la API (`page.request.post("/api/systems", { data })`) "Objetivo E2E" con
  health `http://127.0.0.1:3201/health`, ready `http://127.0.0.1:3201/ready` e `intervalSeconds` 10;
  en `/` localiza su tarjeta (`getByRole("article", { name: "Objetivo E2E" })`) y espera
  `data-status` `UP`; cambia a `ready-down` y espera `DEGRADED`; a `down` y espera `DOWN`; a `up` y
  espera `UP`. Cada espera: `expect(card).toHaveAttribute("data-status", X, { timeout: 60_000 })`,
  sin recargar la página (los cambios llegan por SSE). Comprueba también que la tarjeta muestra
  `9.9.9` y `e2e0001`.
- `e2e/a11y.spec.ts` — inicia sesión; crea un sistema por la API; para cada tema (`light`, `dark`)
  usa `page.addInitScript` para fijar `localStorage["msl-theme"]` antes de cargar, visita `/` y
  `/systems/<id>`, espera a que carguen las tarjetas/detalle y ejecuta `new AxeBuilder({ page
  }).withRules(["color-contrast", "button-name", "label", "link-name"]).analyze()`, esperando
  `violations` vacío; comprueba que `<html>` tiene la clase `dark` solo en el tema oscuro.

**Done when**
- [ ] **WHEN** the fake target serves `up` **THE SYSTEM SHALL** set that system's dashboard card `data-status` to `UP` within 60 seconds, showing version `9.9.9` and commit `e2e0001`.
- [ ] **WHEN** the fake target switches to `ready-down` **THE SYSTEM SHALL** change the card `data-status` to `DEGRADED` within 60 seconds without a page reload.
- [ ] **WHEN** the fake target switches to `down` **THE SYSTEM SHALL** change the card `data-status` to `DOWN` within 60 seconds, and back to `UP` within 60 seconds after it switches to `up`.
- [ ] **WHEN** axe runs the `color-contrast`, `button-name`, `label` and `link-name` rules on `/` and on a system detail page in the light and the dark theme **THE SYSTEM SHALL** report zero violations.
- [ ] **WHEN** the full Playwright suite runs **THE SYSTEM SHALL** exit 0 with `e2e/admin.spec.ts`, `e2e/monitor.spec.ts` and `e2e/a11y.spec.ts` passing.

**Verify**
```bash
pnpm db:up                             # expect: exit 0
pnpm build                             # expect: exit 0
pnpm test:e2e e2e/monitor.spec.ts      # expect: exit 0, 0 failed
pnpm test:e2e e2e/a11y.spec.ts         # expect: exit 0, 0 failed
pnpm test:e2e                          # expect: exit 0, 0 failed — suite completa
status=0; grep -rnE '\.(skip|only)\(' tests e2e || status=$?; test "$status" -eq 1
                                       # expect: exit 0
pnpm lint                              # expect: exit 0
pnpm typecheck                         # expect: exit 0
```

**Checkpoint**
```bash
git add -A && git commit -m "step 17: e2e monitoreo y contraste"
git tag step-17-e2e
```

---

#### Step 18 — Docker, Compose de producción, Nginx y documentación de despliegue

**Do**
- `Dockerfile` — multi-etapa:
  ```dockerfile
  FROM node:24.24.0-bookworm-slim AS build
  WORKDIR /app
  RUN corepack enable
  COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
  RUN pnpm install --frozen-lockfile
  COPY . .
  RUN pnpm build && pnpm prune --prod

  FROM node:24.24.0-bookworm-slim
  ENV NODE_ENV=production
  WORKDIR /app
  COPY --from=build --chown=node:node /app/package.json ./package.json
  COPY --from=build --chown=node:node /app/node_modules ./node_modules
  COPY --from=build --chown=node:node /app/dist ./dist
  COPY --from=build --chown=node:node /app/drizzle ./drizzle
  USER node
  EXPOSE 3000
  HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 CMD ["node", "-e", "fetch('http://127.0.0.1:3000/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
  CMD ["node", "dist/server/index.js"]
  ```
  (`pnpm prune --prod` deja solo las 8 dependencias de runtime; `drizzle/` va en la imagen para
  `node dist/server/migrate.js`.)
- `docker-compose.prod.yml`:
  ```yaml
  name: msl-prod
  services:
    msl:
      image: msl:${MSL_IMAGE_TAG:-local}
      build: .
      restart: unless-stopped
      env_file: .env
      environment:
        NODE_ENV: production
        HOST: 0.0.0.0
        PORT: "3000"
      ports:
        - "127.0.0.1:${MSL_HOST_PORT:-3000}:3000"
  ```
  Sin `replicas`, sin `deploy.mode`: instancia única por regla.
- `deploy/nginx/msl.conf` — `upstream msl { server 127.0.0.1:3000; }`; `server { listen 80;
  server_name msl.internal; … }` con `location /api/events { proxy_pass http://msl;
  proxy_http_version 1.1; proxy_set_header Connection ""; proxy_buffering off; proxy_cache off;
  proxy_read_timeout 1h; }` y `location / { proxy_pass http://msl; proxy_set_header Host $host;
  proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for; proxy_set_header X-Forwarded-Proto
  $scheme; }`; comentario con el bloque `listen 443 ssl` a completar con el certificado de la
  organización.
- `docs/db/provision.sql` — para el DBA del servidor Postgres 18 (ejecutar como superusuario,
  sustituyendo la contraseña literal `CAMBIAR_EN_EL_SERVIDOR`): `CREATE ROLE msl_app LOGIN PASSWORD
  'CAMBIAR_EN_EL_SERVIDOR';` `CREATE DATABASE msl OWNER msl_app;` `\connect msl` `CREATE SCHEMA IF
  NOT EXISTS msl AUTHORIZATION msl_app;` `ALTER ROLE msl_app IN DATABASE msl SET search_path = msl;`
  `REVOKE CREATE ON SCHEMA public FROM PUBLIC;`. No se necesita ninguna extensión: Postgres 18 trae
  `gen_random_uuid()` nativo.
- `docs/deploy.md` — en español: requisitos del servidor Ubuntu (Docker Engine + plugin compose,
  Nginx existente); aprovisionamiento con `docs/db/provision.sql`; `.env` de producción (valores de
  §10, `COOKIE_SECURE=true`, `TRUST_PROXY=true`, `NODE_ENV=production`, `GIT_COMMIT=$(git rev-parse
  --short HEAD)`); `docker compose -f docker-compose.prod.yml build`; **migración explícita**
  `docker compose -f docker-compose.prod.yml run --rm msl node dist/server/migrate.js`; `up -d`;
  primer admin `docker compose -f docker-compose.prod.yml run --rm -e MSL_NEW_USER_PASSWORD msl node
  dist/server/cli/user-create.js --username admin --role admin`; instalar `deploy/nginx/msl.conf`,
  `nginx -t`, `systemctl reload nginx`; comprobación con
  `(set -a; . ./.env; set +a; curl -s "http://127.0.0.1:${MSL_HOST_PORT:-3000}/ready")`; una nota explícita de que cambiar
  `MSL_HOST_PORT` obliga a editar el `upstream` de `deploy/nginx/msl.conf` al mismo puerto (Nginx no
  lee variables de entorno); actualización y rollback (etiqueta de imagen anterior);
  registrar el propio MSL como sistema y un verificador externo (§16).

**Done when**
- [ ] **WHEN** `docker build -t msl:local .` runs **THE SYSTEM SHALL** exit 0 and the image SHALL run as user `node`.
- [ ] **WHEN** the image runs with `-p 127.0.0.1:3300:3000` and the local `.env` **THE SYSTEM SHALL** pass `pnpm smoke --url http://127.0.0.1:3300`.
- [ ] **WHEN** `docker compose -f docker-compose.prod.yml config --quiet` runs **THE SYSTEM SHALL** exit 0.
- [ ] **WHEN** `deploy/nginx/msl.conf` is read **THE SYSTEM SHALL** contain `proxy_buffering off` for `/api/events`, and `docs/db/provision.sql` SHALL contain `CREATE SCHEMA IF NOT EXISTS msl`.
- [ ] **WHEN** `docs/deploy.md` is read **THE SYSTEM SHALL** contain the explicit migration command `node dist/server/migrate.js`.

**Verify**
```bash
docker build -t msl:local .                                                   # expect: exit 0
test "$(docker image inspect --format '{{.Config.User}}' msl:local)" = node  # expect: exit 0
status=0; docker rm -f msl-smoke >/dev/null 2>&1 || status=$?; test "$status" -le 1
                                    # expect: exit 0 — guardia: limpia un contenedor de un intento previo; 0 = borrado o inexistente · 1 = inexistente en CLIs antiguos
docker run -d --name msl-smoke -p 127.0.0.1:3300:3000 --env-file .env msl:local   # expect: exit 0
pnpm smoke --url http://127.0.0.1:3300                                        # expect: exit 0 — /health no necesita BD
docker rm -f msl-smoke                                                        # expect: exit 0
docker compose -f docker-compose.prod.yml config --quiet                      # expect: exit 0
grep -q 'proxy_buffering off' deploy/nginx/msl.conf                           # expect: exit 0
grep -q 'CREATE SCHEMA IF NOT EXISTS msl' docs/db/provision.sql               # expect: exit 0
grep -q 'node dist/server/migrate.js' docs/deploy.md                          # expect: exit 0
pnpm lint                                                                     # expect: exit 0
```

**Checkpoint**
```bash
git add -A && git commit -m "step 18: docker y despliegue"
git tag step-18-despliegue
```

### 9.1 Matriz de paridad de la migración

NOT APPLICABLE — proyecto nuevo, construido desde cero; no hay sistema previo que reemplazar.

---

## 10. Configuración del entorno

### Prerrequisitos
| Herramienta | Versión | Instalación |
|---|---|---|
| Node.js | 24.24.0 (`.nvmrc`) | `nvm install 24.24.0 && nvm use` (Windows: nvm-windows o el instalador oficial) |
| pnpm | 12.29.0 (`packageManager` en `package.json`) | `corepack enable` — corepack descarga la versión fijada. Si falla con `EACCES` (Node instalado como root en Ubuntu): `corepack enable --install-directory "$HOME/.local/bin"` y añade esa carpeta al PATH de forma permanente (`echo 'export PATH="$HOME/.local/bin:$PATH"' >> ~/.bashrc`, luego abre una shell nueva), o usa `sudo corepack enable`. El Bootstrap sigue exigiendo `pnpm --version` = 12.29.0 |
| Docker Engine + plugin compose | el instalado en la máquina | Docker Desktop (Windows) o `docker-ce` + `docker-compose-plugin` (Ubuntu) |
| git | el instalado | — |
| openssl | el instalado | incluido en Git Bash (Windows) y en Ubuntu; solo lo usa el paso 7 |
| rsync | NO se necesita | la copia de `workspace/` usa `find` + `cp` portables |
| Dependencias de sistema de Chromium (solo Ubuntu) | — | `sudo pnpm exec playwright install-deps chromium` una vez, tras el Bootstrap (requiere sudo; el constructor no lo ejecuta) |

Shell: bash (Git Bash en Windows, bash en Ubuntu). Todos los bloques de este documento son bash.

### Cuentas a crear primero

Ninguna para construir: no hay servicios de terceros. Para producción: acceso al servidor Ubuntu
con Docker, un DBA que ejecute `docs/db/provision.sql` en el servidor Postgres 18, y un nombre DNS
interno con certificado para el Nginx (paso 18 / §12).

### Variables de entorno

`.env.example` (emitido en `workspace/`) trae **todos** los valores locales; el Bootstrap lo copia
a `.env`. Las herramientas sin framework cargan `.env` así: la app y los scripts vía `rawEnv()` de
`src/server/env.ts` (`util.parseEnv`, `process.env` gana); `vitest.config.ts`,
`playwright.config.ts`, `drizzle.config.ts`, `scripts/db-check.ts`, `tests/setup/global-setup.ts` y
`e2e/prepare.ts` leen `.env` con `parseEnv` en su propio archivo (tabla de §19.6).

| Variable | Descripción | Dónde se obtiene | Requerida desde el paso | Requerida en |
|---|---|---|---|---|
| `NODE_ENV` | `development` · `test` · `production` | fijo | 1 (default `development`) | todos |
| `HOST` | interfaz de escucha | `0.0.0.0` local y contenedor | 1 (default `0.0.0.0`) | todos |
| `PORT` | puerto HTTP | `3000` | 1 (default `3000`) | todos |
| `GIT_COMMIT` | commit desplegado, sale en `/health` | `git rev-parse --short HEAD` en el despliegue; vacío local → `null` | 1 (opcional) | producción |
| `DATABASE_URL` | Postgres de la app | local: `postgres://msl:msl@127.0.0.1:55432/msl`; prod: el DBA (`docs/db/provision.sql`) | 2 | todos |
| `DATABASE_URL_TEST` | base de pruebas | local: `postgres://msl:msl@127.0.0.1:55432/msl_test` | 2 (opcional en `loadConfig`) | dev/CI |
| `MSL_NEW_USER_PASSWORD` | contraseña para `user:create` (≥ 12) | la elige el operador, solo en la línea de comando | 3 (solo CLI) | — |
| `JWT_SECRET` | firma HS256 (≥ 32 caracteres) | local: valor de `.env.example`; prod: `openssl rand -base64 48` | 4 | todos |
| `SESSION_TTL_HOURS` | duración de la sesión | `8` | 4 (default 8) | todos |
| `COOKIE_SECURE` | añade `Secure` a la cookie | `false` local, `true` en producción con TLS | 4 (default false) | producción |
| `TRUST_PROXY` | IP desde `X-Forwarded-For` | `false` local, `true` detrás de Nginx | 4 (default false) | producción |
| `MSL_ENCRYPTION_KEY` | AES-256-GCM, base64 de 32 bytes | local: valor de `.env.example`; prod: `openssl rand -base64 32` (rotarla invalida los encabezados guardados) | 6 | todos |
| `PROBE_TICK_MS` | tick del planificador | `1000` | 8 (default 1000) | todos |
| `PROBE_CONCURRENCY` | sondeos simultáneos | `10` | 8 (default 10) | todos |
| `FAILURE_THRESHOLD` | fallos seguidos para cambiar de estado | `3` (e2e usa `2`) | 8 (default 3) | todos |
| `CHECK_RETENTION_DAYS` | días de `checks` | `7` | 11 (default 7) | todos |
| `INCIDENT_RETENTION_DAYS` | días de incidentes cerrados | `90` | 11 (default 90) | todos |
| `LOG_LEVEL` | `debug` · `info` · `warn` · `error` | `info` | 11 (default info) | todos |
| `MSL_HOST_PORT` | puerto publicado en `127.0.0.1` del host | `3000` (cambiarlo si otra app lo usa) | 18 (solo `docker-compose.prod.yml`) | producción |
| `MSL_IMAGE_TAG` | etiqueta de la imagen que usa `docker-compose.prod.yml` | opcional; default `local` (`msl:local`); en producción la versión desplegada | 18 (opcional, solo compose) | producción |

**Degradación por paso:** `loadConfig()` declara en el paso N solo las variables de la columna
"Requerida desde el paso" ≤ N; las de pasos posteriores no existen todavía en el esquema. Las que
tienen default nunca bloquean un gate.

### Archivos que deben commitearse

`.gitignore` (emitido en `workspace/`, en disco antes del primer commit) contiene solo
`node_modules/`, `dist/`, `.env`, `.env.*.local`, `test-results/`, `playwright-report/` y `*.log`.

| Archivo que el blueprint llama commiteado | ¿Lo excluye algún patrón? | Línea de excepción |
|---|---|---|
| `.env.example` | no (`.env` es exacto; `.env.*.local` no coincide) | ninguna necesaria |
| `pnpm-lock.yaml` | no | ninguna necesaria |
| `.claude/**`, `CLAUDE.md`, `AGENTS.md` | no | ninguna necesaria |
| `.gitattributes` (`* text=auto eol=lf`; llega con la copia de `workspace/` antes del primer commit, así git en Windows no convierte a CRLF y el árbol coincide con el formato LF de Biome) | no | ninguna necesaria |
| configs de §19.6, `drizzle/**`, `tests/fixtures/tls/*.pem` | no | ninguna necesaria |
| `blueprints/msl/**` | no | ninguna necesaria |

### Bootstrap

Se ejecuta **una vez, antes del paso 1**, desde la raíz del proyecto, donde ya está
`blueprints/msl/`. Es seguro ejecutarlo de nuevo: cada línea es idempotente y sale con 0 en la
segunda pasada. No arranca Docker (la BD se levanta en el paso 2).

```bash
set -e
# El orden importa: copia de workspace/ (trae .gitignore, .gitattributes, configs, .env.example) → .env → repositorio
# git → instalación → formato de los archivos copiados → primer commit. Nada se escribe antes de que
# .gitignore esté en disco.

test -d blueprints/msl/workspace          # el bundle debe estar en el proyecto

# Copia NO destructiva de workspace/ a la raíz: solo copia archivos que aún no existen. Nunca pisa
# package.json, pnpm-lock.yaml ni nada que un paso haya editado. Sale con 0 aunque todo exista.
# (No se usa `cp -Rn`: en BSD/macOS sale con 1 al saltar archivos; tampoco se exige rsync.)
(cd blueprints/msl/workspace && find . -type f -print) | while IFS= read -r f; do
  dst="${f#./}"
  if [ ! -e "$dst" ]; then
    mkdir -p "$(dirname "$dst")"
    cp "blueprints/msl/workspace/$dst" "$dst"
  fi
done

command -v pnpm >/dev/null 2>&1 || corepack enable   # si da EACCES (Node instalado como root): ver Prerrequisitos
case "$(node --version)" in v24.*) ;; *) echo "Se requiere Node 24 (.nvmrc: 24.24.0)"; exit 1 ;; esac
test "$(pnpm --version)" = "12.29.0"

[ -e .env ] || cp .env.example .env       # nunca pisa un .env existente

git rev-parse --git-dir >/dev/null 2>&1 || git init -b main
git config user.name >/dev/null 2>&1 || git config user.name "MSL Builder"
git config user.email >/dev/null 2>&1 || git config user.email "builder@localhost"

# pnpm 12 bloquea scripts de build no aprobados; pnpm-workspace.yaml ya aprueba esbuild. Si pidiera
# aprobación de otro paquete, se aprueba y se reintenta.
pnpm install --no-frozen-lockfile || { pnpm approve-builds --all && pnpm install --no-frozen-lockfile; }
pnpm exec playwright install chromium     # binario del navegador para los pasos 16-17
pnpm format                               # normaliza los archivos copiados al estilo de biome.json

git rev-parse --verify -q HEAD >/dev/null || { git add -A && git commit -m "chore: bootstrap MSL workspace"; }
```

Notas:
- El bucle de copia usa una variable, así que no cabe en una regla exacta de `permissions.allow`:
  lo ejecuta una persona o el orquestador, no el constructor desatendido. Las demás líneas sí están
  en `.claude/settings.json`.
- En Ubuntu, ejecuta además una vez `sudo pnpm exec playwright install-deps chromium`.
- Recuperación: re-ejecutar el bloque completo es seguro. Para volver a un paso: `git reset --hard step-NN-slug`.

---

## 11. Dependencias

**Procedencia:** versiones verificadas el **2026-12-17** contra
`https://registry.npmjs.org/-/package/<nombre>/dist-tags` (etiqueta `latest`), en el informe de
`stack-researcher` de esta sesión. Imágenes Docker verificadas el mismo día en Docker Hub. Todas
están escritas literalmente en `workspace/package.json` (versiones exactas), así que **todas las
instala la línea `pnpm install --no-frozen-lockfile` del Bootstrap de §10**; ningún paso añade
paquetes.

### Runtime y herramientas
| Paquete | Versión | Propósito | Instalado por | Source | Checked |
|---|---|---|---|---|---|
| Node.js | 24.24.0 | runtime (LTS) | §10 Prerrequisitos (desarrollador) · imagen `node:24.24.0-bookworm-slim` en `Dockerfile` (paso 18) | `https://nodejs.org/dist/index.json` | 2026-12-17 |
| node (imagen) | `node:24.24.0-bookworm-slim` | base de la imagen | `Dockerfile` (paso 18) | `https://hub.docker.com/v2/repositories/library/node/tags?name=24` | 2026-12-17 |
| pnpm | 12.29.0 | gestor de paquetes | §10 Bootstrap — `corepack enable` + `packageManager` | `https://registry.npmjs.org/-/package/pnpm/dist-tags` | 2026-12-17 |
| typescript | 6.0.3 | tipos y build del servidor | §10 Bootstrap — `pnpm install` | https://registry.npmjs.org/typescript | 2026-12-17 |
| @types/node | 24.19.5 | tipos de Node 24 | §10 Bootstrap — `pnpm install` | https://registry.npmjs.org/@types%2fnode | 2026-12-17 |
| tsx | 4.23.16 | ejecuta TS en dev, scripts y CLI | §10 Bootstrap — `pnpm install` | `https://registry.npmjs.org/-/package/tsx/dist-tags` | 2026-12-17 |
| @biomejs/biome | 2.6.11 | lint + formato | §10 Bootstrap — `pnpm install` | `https://registry.npmjs.org/-/package/@biomejs%2fbiome/dist-tags` | 2026-12-17 |
| vitest | 5.1.2 | pruebas unitarias/integración | §10 Bootstrap — `pnpm install` | `https://registry.npmjs.org/-/package/vitest/dist-tags` | 2026-12-17 |
| @playwright/test | 1.66.1 | E2E | §10 Bootstrap — `pnpm install` (+ `pnpm exec playwright install chromium`) | `https://registry.npmjs.org/-/package/@playwright%2ftest/dist-tags` | 2026-12-17 |
| @axe-core/playwright | 4.14.1 | accesibilidad en E2E | §10 Bootstrap — `pnpm install` | `https://registry.npmjs.org/-/package/@axe-core%2fplaywright/dist-tags` | 2026-12-17 |
| concurrently | 10.1.0 | `pnpm dev` (servidor + Vite) | §10 Bootstrap — `pnpm install` | `https://registry.npmjs.org/-/package/concurrently/dist-tags` | 2026-12-17 |
| drizzle-kit | 0.31.11 | generación de migraciones | §10 Bootstrap — `pnpm install` | `https://registry.npmjs.org/-/package/drizzle-kit/dist-tags` | 2026-12-17 |
| postgres (imagen) | `postgres:18.7` | BD local | `docker-compose.yml` (§19.6) | `https://hub.docker.com/v2/repositories/library/postgres/tags?name=18` | 2026-12-17 |

### Servidor (dependencias de runtime)
| Paquete | Versión | Propósito | Instalado por | Source | Checked |
|---|---|---|---|---|---|
| hono | 5.0.3 | API, SSE, estáticos | §10 Bootstrap — `pnpm install` | `https://registry.npmjs.org/-/package/hono/dist-tags` | 2026-12-17 |
| @hono/node-server | 2.1.13 | adaptador Node, `serveStatic`, `getConnInfo` | §10 Bootstrap — `pnpm install` | `https://registry.npmjs.org/-/package/@hono%2fnode-server/dist-tags` | 2026-12-17 |
| @hono/zod-validator | 0.9.1 | validación en el borde | §10 Bootstrap — `pnpm install` | `https://registry.npmjs.org/-/package/@hono%2fzod-validator/dist-tags` | 2026-12-17 |
| zod | 4.6.7 | esquemas (servidor y formularios) | §10 Bootstrap — `pnpm install` | `https://registry.npmjs.org/-/package/zod/dist-tags` | 2026-12-17 |
| jose | 6.3.1 | JWT HS256 | §10 Bootstrap — `pnpm install` | `https://registry.npmjs.org/-/package/jose/dist-tags` | 2026-12-17 |
| undici | 8.14.1 | sondeos HTTP con `Agent` por TLS | §10 Bootstrap — `pnpm install` | `https://registry.npmjs.org/-/package/undici/dist-tags` | 2026-12-17 |
| drizzle-orm | 0.45.4 | ORM + migrador | §10 Bootstrap — `pnpm install` | `https://registry.npmjs.org/-/package/drizzle-orm/dist-tags` | 2026-12-17 |
| postgres | 3.4.11 | driver postgres.js | §10 Bootstrap — `pnpm install` | https://registry.npmjs.org/postgres | 2026-12-17 |

### Frontend (devDependencies: se empaquetan en `dist/public`)
| Paquete | Versión | Propósito | Instalado por | Source | Checked |
|---|---|---|---|---|---|
| vite | 8.4.4 | build y dev server de la SPA | §10 Bootstrap — `pnpm install` | `https://registry.npmjs.org/-/package/vite/dist-tags` | 2026-12-17 |
| @vitejs/plugin-react | 6.3.1 | JSX/React en Vite | §10 Bootstrap — `pnpm install` | `https://registry.npmjs.org/-/package/@vitejs%2fplugin-react/dist-tags` | 2026-12-17 |
| react | 19.3.1 | UI | §10 Bootstrap — `pnpm install` | `https://registry.npmjs.org/-/package/react/dist-tags` | 2026-12-17 |
| react-dom | 19.3.1 | UI | §10 Bootstrap — `pnpm install` | `https://registry.npmjs.org/-/package/react-dom/dist-tags` | 2026-12-17 |
| @types/react | 19.3.4 | tipos | §10 Bootstrap — `pnpm install` | `https://registry.npmjs.org/-/package/@types%2freact/dist-tags` | 2026-12-17 |
| @types/react-dom | 19.3.0 | tipos | §10 Bootstrap — `pnpm install` | `https://registry.npmjs.org/-/package/@types%2freact-dom/dist-tags` | 2026-12-17 |
| tailwindcss | 4.3.5 | estilos y tokens | §10 Bootstrap — `pnpm install` | `https://registry.npmjs.org/-/package/tailwindcss/dist-tags` | 2026-12-17 |
| @tailwindcss/vite | 4.3.5 | plugin de Vite | §10 Bootstrap — `pnpm install` | `https://registry.npmjs.org/-/package/@tailwindcss%2fvite/dist-tags` | 2026-12-17 |
| @tanstack/react-query | 5.108.8 | estado del servidor | §10 Bootstrap — `pnpm install` | `https://registry.npmjs.org/-/package/@tanstack%2freact-query/dist-tags` | 2026-12-17 |
| @tanstack/react-router | 1.171.0 | rutas code-based | §10 Bootstrap — `pnpm install` | `https://registry.npmjs.org/-/package/@tanstack%2freact-router/dist-tags` | 2026-12-17 |
| recharts | 3.11.3 | gráfico de latencia del detalle | §10 Bootstrap — `pnpm install` | `https://registry.npmjs.org/-/package/recharts/dist-tags` | 2026-12-17 |
| react-is | resuelto por pnpm | peer transitivo de recharts 3; se documenta, no se fija | instalado automáticamente como peer por `pnpm install` | n/a — peer resuelto por pnpm | n/a |
| lucide-react | 1.94.0 | iconos de estado | §10 Bootstrap — `pnpm install` | `https://registry.npmjs.org/-/package/lucide-react/dist-tags` | 2026-12-17 |
| react-hook-form | 7.93.0 | formularios | §10 Bootstrap — `pnpm install` | `https://registry.npmjs.org/-/package/react-hook-form/dist-tags` | 2026-12-17 |
| @hookform/resolvers | 7.0.22 | puente zod ↔ react-hook-form | §10 Bootstrap — `pnpm install` | `https://registry.npmjs.org/-/package/@hookform%2fresolvers/dist-tags` | 2026-12-17 |
| @fontsource-variable/inter | 5.3.2 | fuente de interfaz auto-hospedada | §10 Bootstrap — `pnpm install` | `https://registry.npmjs.org/-/package/@fontsource-variable%2finter/dist-tags` | 2026-12-17 |
| @fontsource-variable/jetbrains-mono | 5.3.1 | fuente mono auto-hospedada | §10 Bootstrap — `pnpm install` | `https://registry.npmjs.org/-/package/@fontsource-variable%2fjetbrains-mono/dist-tags` | 2026-12-17 |
| clsx | 2.1.1 | utilidad de clases | §10 Bootstrap — `pnpm install` | `https://registry.npmjs.org/-/package/clsx/dist-tags` | 2026-12-17 |
| tailwind-merge | 3.7.3 | utilidad de clases | §10 Bootstrap — `pnpm install` | `https://registry.npmjs.org/-/package/tailwind-merge/dist-tags` | 2026-12-17 |
| class-variance-authority | 0.7.1 | variantes de las primitivas | §10 Bootstrap — `pnpm install` | `https://registry.npmjs.org/-/package/class-variance-authority/dist-tags` | 2026-12-17 |

### Deliberadamente no usados
| Paquete | Por qué no |
|---|---|
| shadcn (CLI) 4.24.1 | su `init`/`add` instala `radix-ui`/`@radix-ui/*` y `tw-animate-css`, fuera de la lista verificada; primitivas propias en `ui.tsx` |
| @tanstack/router-plugin | rutas code-based: sin generación de archivos ni plugin |
| ws / socket.io | SSE cubre el flujo unidireccional (§2) |
| pm2 | un solo camino de despliegue: Docker |
| dotenv | `util.parseEnv` de Node 24 ya lee `.env` |
| bcrypt / argon2 | binarios nativos; `scrypt` de `node:crypto` basta |

### Advertencias sin verificar (se arrastran tal cual)
- `connect.rejectUnauthorized` en el `Agent` de undici 8: lo decide la prueba TLS real del paso 7.
- Rutas code-based de TanStack Router 1.171: lo decide `pnpm build` del paso 14.
- `migrations.schema` de drizzle-kit 0.31 con `pgSchema`: lo decide `pnpm db:check` del paso 2.
- Rutas de los helpers de Hono 5 (`hono/cookie`, `hono/streaming`) y nombres de iconos de lucide 1.x:
  los decide `pnpm typecheck`.
- `pnpm prune --prod` en pnpm 12 dentro del `Dockerfile`: lo decide `docker build` del paso 18.
- Node 26 es la siguiente LTS; no se fija porque su etiqueta slim no se verificó.

---

## 12. Despliegue

### Entornos
| Entorno | URL | Rama | Base de datos |
|---|---|---|---|
| Local | http://localhost:5173 (dev) · http://localhost:3000 (build) | cualquiera | contenedor `postgres:18.7` en `127.0.0.1:55432`, bases `msl` y `msl_test` |
| Producción | `https://msl.internal` (nombre asumido; se cambia en `deploy/nginx/msl.conf`) | etiqueta de versión en `main` | Postgres 18 en servidor aparte, base `msl`, esquema `msl`, rol `msl_app` |

No hay staging en v1 (herramienta interna; la imagen probada en local es la misma que se despliega).

### Hosting
Un contenedor (`docker-compose.prod.yml`, proyecto `msl-prod`) en el servidor Ubuntu compartido,
publicado solo en `127.0.0.1:${MSL_HOST_PORT:-3000}`; el Nginx existente termina TLS y hace proxy.
`/api/events` sin buffer y con `proxy_read_timeout 1h`. Convive con otras apps: no usa puertos
públicos propios ni redes del host. Los sistemas monitoreados pueden estar en cualquier servidor
alcanzable desde ese host.

### Pipeline
Sin CI en v1 (no se pidió plataforma). Antes de cada despliegue se ejecuta en local el gate de
§20.1. Despliegue (procedimiento en `docs/deploy.md`, skill `deploy-ubuntu`):
1. En el servidor: checkout de la etiqueta; `GIT_COMMIT` en `.env`.
2. `docker compose -f docker-compose.prod.yml build`
3. `docker compose -f docker-compose.prod.yml run --rm msl node dist/server/migrate.js` — **migración explícita**.
4. `docker compose -f docker-compose.prod.yml up -d`
5. `(set -a; . ./.env; set +a; curl -s "http://127.0.0.1:${MSL_HOST_PORT:-3000}/ready")` → `"status":"ok"`.

`MSL_HOST_PORT` (default 3000) elige el puerto del host; si otra app ya usa 3000, cámbialo en el
`.env` de producción **y** edita el `upstream` de `deploy/nginx/msl.conf` al mismo valor (Nginx no
lee variables de entorno), luego `nginx -t` y `systemctl reload nginx`.

### Rollback
Volver a la etiqueta anterior, `build` y `up -d`. Las migraciones siguen expandir/contraer, así que
el código anterior funciona sobre el esquema nuevo; nunca se revierte una migración aplicada.

### Dominio y SSL
DNS interno de la organización apunta `msl.internal` (o el nombre elegido) al servidor Ubuntu; el
certificado lo pone la organización en el bloque `listen 443 ssl` de `deploy/nginx/msl.conf`.
Con TLS activo: `COOKIE_SECURE=true`, `TRUST_PROXY=true`.

---

## 13. Estrategia de pruebas

### Qué se prueba
| Capa | Herramienta | Alcance | Ubicación |
|---|---|---|---|
| Unidad (pura) | Vitest | `nextState`, `classifyResponse`/`rawStatus`, `resolveTheme`, funciones de `dashboard.ts`, `apiFetch` con fetch falso | `tests/server/*.test.ts`, `tests/web/*.test.ts` |
| Integración | Vitest + `msl_test` real | rutas Hono vía `createApp(deps).request`, `recordCheck`, retención, CLI, SSE | `tests/server/*.test.ts` |
| Sondeo real | Vitest + servidores `node:http`/`node:https` locales | timeouts, códigos, redirecciones, TLS autofirmado | `tests/server/probe.test.ts` |
| Humo del build | `scripts/smoke-health.ts` | arranca `dist/server/index.js` y lo consulta | `pnpm smoke` |
| E2E | Playwright + `e2e/fake-target.ts` | admin, ciclo UP→DEGRADED→DOWN→UP por SSE | `e2e/*.spec.ts` |
| Accesibilidad | `@axe-core/playwright` | contraste y nombres accesibles, ambos temas | `e2e/a11y.spec.ts` |

### Rutas críticas — deben tener cobertura
- [ ] Login correcto/incorrecto/limitado y revocación por `token_version` — pasos 4 y 5.
- [ ] Viewer no puede mutar (403) — paso 6.
- [ ] El valor del encabezado nunca sale en respuestas ni auditoría — paso 6.
- [ ] Clasificación completa de §5 incluido TLS autofirmado — paso 7.
- [ ] Umbral de 3 fallos e incidentes únicos — paso 8.
- [ ] Un cambio de estado llega al navegador sin recargar — paso 17.
- [ ] Contraste AA en claro y oscuro — paso 17.

### Datos de prueba
`tests/setup/global-setup.ts` recrea el esquema `msl` en `msl_test` desde `drizzle/` una vez por
ejecución; cada archivo con filas llama `resetDb(sql)` en `beforeEach`. Los usuarios y sistemas de
prueba se crean dentro de cada prueba. E2E: `e2e/prepare.ts` reinicia `msl_test` y crea `e2e-admin`.

### Ejecución
`pnpm test` (requiere `pnpm db:up`) · `pnpm test tests/server/probe.test.ts` · `pnpm build && pnpm test:e2e`.
Rápido: todo `pnpm test` en menos de 1 minuto en un portátil; E2E unos 3 minutos.

### Lo que deliberadamente no se prueba
- Componentes React con DOM (sin jsdom): su comportamiento lo cubren los E2E de los pasos 16–17.
- La regresión visual pixel a pixel: el contraste lo decide axe y el resto es revisión humana.
- El Nginx real y el Postgres de producción: se comprueban en los gates manuales de §20.1.

---

## 14. Seguridad

### Matriz de amenazas
| Amenaza | Superficie | Mitigación | Dónde |
|---|---|---|---|
| Fuerza bruta de contraseñas | `POST /api/auth/login` | 10 intentos/min/IP, scrypt, mismo mensaje para usuario inexistente | `src/server/auth/routes.ts`, `security.ts` |
| Robo de sesión por XSS | cookie | `HttpOnly`, CSP estricta, React escapa por defecto | `auth/session.ts`, `app.ts` |
| CSRF | mutaciones de `/api` | `SameSite=Strict` + `Content-Type: application/json` obligatorio + `Origin` = host | `auth/middleware.ts` |
| Escalada de privilegios | rutas de admin | `authorize()` en el servidor en cada petición | `auth/middleware.ts`, `systems/routes.ts` |
| Fuga del token de un sistema monitoreado | API, logs, auditoría, BD | cifrado AES-256-GCM en reposo, solo escritura, redacción en logger y auditoría | `security.ts`, `systems/repo.ts`, `logger.ts`, `audit.ts` |
| SSRF desde el sondeo | URLs registradas | solo admins registran URLs; sin redirecciones; cuerpo limitado a 1 MiB; el MSL no devuelve el cuerpo completo | `probe.ts` |
| MITM al aceptar autofirmados | sistemas con `allowSelfSigned` | opción explícita por sistema, nunca global | `probe.ts` |
| Inyección SQL | todas las consultas | Drizzle parametrizado; sin SQL concatenado | `src/server/**` |
| Sesión de un usuario dado de baja | JWT vigente | recarga del usuario en cada petición + `token_version`; SSE revalida cada 25 s | `auth/middleware.ts`, `events.ts` |
| Exposición en servidor compartido | puertos | contenedor publicado solo en `127.0.0.1`; usuario `node`; Postgres con rol propio sin `CREATE` en `public` | `docker-compose.prod.yml`, `Dockerfile`, `docs/db/provision.sql` |

### Gestión de secretos
`JWT_SECRET`, `MSL_ENCRYPTION_KEY` y `DATABASE_URL` viven solo en `.env` (local) o en el `.env` de
producción del servidor (permisos 600, fuera de git). `.env` está en `.gitignore` y en
`.dockerignore`, y `Read(./.env)` está denegado en `.claude/settings.json`. Ningún secreto en el
cliente: la SPA no recibe variables de entorno.

### Validación de entrada
Toda entrada de la API pasa por zod en el borde (`zValidator`); límites de §5. URLs solo `http:` y
`https:`.

### Cabeceras
Fijadas por el middleware de `src/server/app.ts` en todas las respuestas:
`Content-Security-Policy: default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self'
'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; frame-ancestors 'none';
base-uri 'self'; form-action 'self'` (`'unsafe-inline'` en scripts solo por el script inline del
tema), `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `X-Frame-Options: DENY`.
HSTS lo pone Nginx con el certificado.

### Dependencias
`pnpm audit --prod` antes de cada versión; el lockfile se commitea; `pnpm install --frozen-lockfile`
en la imagen.

### Datos personales
Solo nombres de usuario de personal interno y sus IPs en `audit_events`. Sin datos de clientes.

---

## 15. Accesibilidad

Objetivo: **WCAG 2.2 AA**.

| Requisito | Cómo se cumple | Cómo se verifica |
|---|---|---|
| Contraste ≥ 4.5:1 texto, ≥ 3:1 componentes | tokens de §7 calculados; `--status-paused` claro corregido a `#475569` | axe `color-contrast` en ambos temas (paso 17) |
| Estado no solo por color | icono + texto en `StatusPill` | revisión de `status-pill.tsx`; texto visible usado por los selectores E2E |
| Navegación por teclado | elementos nativos (`button`, `a`, `select`, `dialog`) | Tab llega a filtros, tarjetas, acciones; Esc cierra diálogos |
| Foco visible | `focus-visible:ring-2 ring-primary` | revisión de `ui.tsx` |
| Nombres accesibles | `Label` en cada campo, `aria-label` en botones de icono, `<article aria-label>` en tarjetas | axe `label`, `button-name`, `link-name` (paso 17) |
| Lectores de pantalla | chip "Reconectando…" y avisos con `aria-live="polite"`, errores con `role="alert"` | revisión |
| Movimiento reducido | toda animación con `motion-safe:` | revisión de clases |
| Idioma | `<html lang="es">` | `src/web/index.html` |

### Añadidos de WCAG 2.2 que más se olvidan
| Criterio | Cómo se cumple |
|---|---|
| 2.4.11 Foco no oculto | la cabecera no es `sticky` sobre el contenido enfocado; los diálogos son modales nativos |
| 2.5.8 Tamaño del objetivo (24×24 px) | botones `sm` con altura mínima 32 px; acciones de tabla con `p-2` sobre icono de 16 px |
| 3.3.7 Entrada redundante | el formulario de edición precarga todos los campos salvo el secreto |
| 3.3.8 Autenticación accesible | el login permite pegar y autocompletar (`autocomplete="username"` / `"current-password"`) |

---

## 16. Observabilidad y coste

### Logging
`src/server/logger.ts`: una línea JSON por evento a stdout (`{ ts, level, msg, … }`), nivel por
`LOG_LEVEL`, redacción de `authorization|password|token|cookie|secret|authHeaderValue`. Docker
recoge stdout (`docker compose -f docker-compose.prod.yml logs -f msl`). Se registran arranque,
errores del planificador y de sondeo inesperados, y resultados de retención; no se registra cada
sondeo (ya está en `checks`).

### Seguimiento de errores
Sin servicio externo en v1. Los errores van al log JSON con `level: "error"`.

### Analítica
NOT APPLICABLE — herramienta interna; no se mide comportamiento de usuarios.

### Uptime
El MSL expone `/health` y `/ready` con el mismo formato que los sistemas que vigila. Se registra a
sí mismo como sistema (dato inicial de §4) y, para detectar la caída del propio MSL, se agrega a un
verificador externo que ya use la organización o, como mínimo, la `HEALTHCHECK` del contenedor con
`restart: unless-stopped`.

### Coste mensual estimado
| Partida | Con ~20 sistemas | Con 50 sistemas | Disparador de escala |
|---|---|---|---|
| Servidor Ubuntu (compartido) | 0 adicional | 0 adicional (~100 MB RAM, CPU mínima) | > 500 sistemas o intervalos < 10 s |
| Postgres 18 (servidor existente) | ~60 MB (`checks` 7 días: ~400 000 filas) | ~150 MB (~1 000 000 filas) | retención > 30 días |
| Licencias / SaaS | 0 | 0 | — |

---

## 17. Enrutamiento de modelos

NOT APPLICABLE — el MSL no usa LLM en runtime. (Para el agente constructor: pasos mecánicos de UI y
configuración con un modelo rápido; pasos 7–10 —sondeo, máquina de estados, planificador, SSE— con
el modelo más capaz disponible.)

---

## 18. Skills recomendados para la construcción

| Skill | Cuándo | Instalación | Si falta |
|---|---|---|---|
| `frontend-design` (se activa solo, sin `/`) | pasos 13–16, al componer tarjetas, KPIs y formularios | `/plugin marketplace add anthropics/skills` y luego `/plugin install example-skills@anthropic-agent-skills` | seguir §7 al pie de la letra |
| `playwright-cli` (se activa solo, sin `/`) | pasos 16–17, para depurar un spec E2E en rojo | `npm install -g @playwright/cli@latest` y luego `playwright-cli install --skills` | `pnpm test:e2e --debug` y el `trace` de `playwright-report/` |

Skills propios del proyecto (en `.claude/skills/`, emitidos en §19.4): `add-migration`,
`add-api-route`, `deploy-ubuntu`.

---

## 19. Espacio de trabajo del agente

**El constructor copia el CONTENIDO de `blueprints/msl/workspace/` en la raíz del proyecto** con la
copia no destructiva del Bootstrap de §10 (solo archivos que faltan; nunca pisa `package.json`,
`pnpm-lock.yaml` ni un archivo que un paso haya editado). Un solo directorio, no archivos sueltos.
Los archivos de `workspace/` son idénticos byte a byte a los bloques de esta sección (§19.1–§19.5)
y a los listados en §19.6. **No se emite `.claude/commands/`**: el constructor es autónomo.

**Estilo de los archivos emitidos:** gobierna el `biome.json` emitido (opción 1 del orden de
precedencia): espacios, ancho 2, `lineWidth` 100, comillas dobles, punto y coma, comas finales.
Todos los `.ts`/`.json` de `workspace/` están escritos así, y además el Bootstrap ejecuta
`pnpm format` y el paso 1 `pnpm lint:fix` antes de su primer gate. Los `.md`, `.yml`, `.sql` y
`.html` no los procesa Biome.

### 19.1 `CLAUDE.md`

````markdown
# MSL — Monitor de Sistemas en Línea

Herramienta interna del equipo de TI/operaciones: registra sistemas, sondea sus `/health` y `/ready`
cada 30 s desde el servidor y muestra un panel visual en vivo (En línea / Degradado / Caído).

## Comandos

| Tarea | Comando |
|---|---|
| Instalar | `pnpm install` |
| BD local arriba / abajo | `pnpm db:up` · `pnpm db:down` (Postgres 18.7 en `127.0.0.1:55432`) |
| Dev (API + SPA) | `pnpm dev` — API http://localhost:3000 · SPA http://localhost:5173 |
| Build | `pnpm build` (Vite → `dist/public`, tsc → `dist/server`) |
| Arrancar build | `pnpm start` |
| Typecheck | `pnpm typecheck` |
| Lint / formato | `pnpm lint` · `pnpm lint:fix` · `pnpm format` |
| Pruebas | `pnpm test` · un archivo: `pnpm test tests/server/auth.test.ts` (requiere `pnpm db:up`) |
| E2E | `pnpm build && pnpm test:e2e` |
| Humo | `pnpm smoke` · contra un servidor corriendo: `pnpm smoke --url http://127.0.0.1:3300` |
| Migración nueva | `pnpm db:generate` → revisar el SQL nuevo en `drizzle/` |
| Aplicar / verificar | `pnpm db:migrate` · `pnpm db:check` |
| Crear usuario | `MSL_NEW_USER_PASSWORD='...' pnpm user:create --username ana --role admin` |
| Desactivar usuario | `pnpm user:disable --username ana` |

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

| Capa | Puede importar | Nunca |
|---|---|---|
| `src/server/**` | otros módulos de `src/server/` | nada fuera de `src/server/` (rootDir del build), React |
| `src/server/db/schema.ts` | `drizzle-orm` | importaciones relativas |
| `src/web/**` | otros módulos de `src/web/` | `src/server/**` (tipos se duplican en `lib/types.ts`) |
| `tests/**` | `src/**`, `tests/helpers/**` | la BD de dev (`vitest.config.ts` fuerza `msl_test`) |
| `e2e/**` | paquetes | código del proyecto |

**Dónde vive cada cosa.**

| Tema | Fuente única |
|---|---|
| Esquema de BD | `src/server/db/schema.ts` (esquema `msl`) → `pnpm db:generate` |
| Variables de entorno | `src/server/env.ts` — `loadConfig()`; solo `index.ts`, `migrate.ts`, `cli/*` la llaman |
| Reglas de estado | `src/server/monitor/state.ts` — `nextState` (función pura) |
| Clasificación de respuestas | `src/server/probe.ts` — `classifyResponse`, `errorCodeFrom`, `rawStatus` |
| Autorización | `src/server/auth/middleware.ts` — `authorize(actor, action)` |
| Tokens de diseño | `src/web/styles/globals.css` |
| Etiquetas de estado | `src/web/lib/types.ts` — `STATUS_META` |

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

| Token | Claro | Oscuro | Uso |
|---|---|---|---|
| `--background` | `#f8fafc` | `#0b1120` | Página |
| `--surface` | `#ffffff` | `#111827` | Tarjetas, diálogos |
| `--surface-2` | `#f1f5f9` | `#1e293b` | Barras, celdas alternas |
| `--border` | `#e2e8f0` | `#334155` | Bordes, separadores |
| `--foreground` | `#0f172a` | `#e2e8f0` | Texto |
| `--muted-foreground` | `#475569` | `#94a3b8` | Texto secundario |
| `--primary` / `--primary-foreground` | `#4f46e5` / `#ffffff` | `#818cf8` / `#0b1120` | Botones, foco, enlaces |
| `--status-up` / `-bg` | `#15803d` / `#dcfce7` | `#4ade80` / `#0f2a1c` | En línea |
| `--status-degraded` / `-bg` | `#b45309` / `#fef3c7` | `#fbbf24` / `#2a1f0a` | Degradado (ámbar) |
| `--status-down` / `-bg` | `#b91c1c` / `#fee2e2` | `#f87171` / `#2d1214` | Caído (rojo) |
| `--status-paused` / `-bg` | `#475569` / `#f1f5f9` | `#94a3b8` / `#1e293b` | En pausa / Verificando |

- **Tipografía:** Inter Variable (cuerpo 14px/20px, títulos 600); JetBrains Mono Variable para
  códigos de error, versión y commit (12px). KPI 30px/36px 700 `tabular-nums`. Auto-hospedadas.
- **Espaciado:** escala de Tailwind (base 4px). **Radio:** 8px botones/inputs, 12px tarjetas, pill completo.
- **Elevación:** claro `shadow-sm` en tarjetas; oscuro solo bordes.
- **Movimiento:** 150ms `ease-out` en hover/foco; anillo pulsante 2s en tarjetas caídas, solo con `motion-safe:`.
- **Layout:** ancho máximo 1600px; rejilla 1/2/3/4 columnas en <640 / sm / lg / 2xl.
- **Tema:** selector Claro / Oscuro / Sistema guardado en `localStorage["msl-theme"]`; clase `.dark` en `<html>` aplicada por el script inline `data-msl-theme` antes del primer pintado.

## Entorno

| Variable | Requerida desde paso | Usada por | Origen |
|---|---|---|---|
| `NODE_ENV`, `HOST`, `PORT`, `GIT_COMMIT` | 1 | `env.ts`, `/health` | `.env` |
| `DATABASE_URL` | 2 | servidor, migrador, CLI, drizzle-kit | `.env` (local) / DBA (prod) |
| `DATABASE_URL_TEST` | 2 | Vitest, Playwright | `.env` |
| `MSL_NEW_USER_PASSWORD` | 3 | `user:create` (solo en la línea de comando) | operador |
| `JWT_SECRET`, `SESSION_TTL_HOURS`, `COOKIE_SECURE`, `TRUST_PROXY` | 4 | `auth/*` | `openssl rand -base64 48` |
| `MSL_ENCRYPTION_KEY` | 6 | cifrado AES-256-GCM | `openssl rand -base64 32` |
| `PROBE_TICK_MS`, `PROBE_CONCURRENCY`, `FAILURE_THRESHOLD` | 8 | planificador | `.env` |
| `CHECK_RETENTION_DAYS`, `INCIDENT_RETENTION_DAYS`, `LOG_LEVEL` | 11 | retención, logger | `.env` |
| `MSL_HOST_PORT` | 18 | `docker-compose.prod.yml` | `.env` de producción |

`.env.example` está commiteado y sincronizado. `.env` nunca se commitea.

## Reglas por área

Lee el archivo correspondiente antes de editar esa zona:

| Archivo | Aplica a |
|---|---|
| `.claude/rules/server.md` | `src/server/**` |
| `.claude/rules/database.md` | `src/server/db/**`, `src/server/migrate.ts`, `drizzle/**` |
| `.claude/rules/web.md` | `src/web/**` |
| `.claude/rules/tests.md` | `tests/**`, `e2e/**` |

Skills del proyecto: `add-migration`, `add-api-route`, `deploy-ubuntu` (en `.claude/skills/`).

## No negociable

1. Los sondeos corren en el servidor; el navegador solo recibe resultados por REST y SSE.
2. Una sola instancia del proceso: nunca réplicas, cluster ni PM2 (SSE y planificador en memoria).
3. El valor del encabezado de autorización de un sistema nunca se devuelve, registra ni audita.
4. TLS autofirmado solo por sistema (`allowSelfSigned` → Agent de undici); nunca `NODE_TLS_REJECT_UNAUTHORIZED`.
5. Nunca commitear secretos, `.env` ni `dist/`.
6. Nunca editar a mano migraciones aplicadas; migrar es un paso de despliegue, no del arranque.
7. Nunca marcar una tarea como hecha con un gate en rojo.
````

### 19.2 `AGENTS.md`

````markdown
# MSL — instrucciones para agentes

MSL (Monitor de Sistemas en Línea): herramienta interna que sondea `/health` y `/ready` de otros
sistemas cada 30 s desde el servidor y muestra un panel en vivo (verde/ámbar/rojo) vía SSE.

## Comandos

| Tarea | Comando |
|---|---|
| Instalar | `pnpm install` |
| BD local (Docker, puerto 55432) | `pnpm db:up` · `pnpm db:down` |
| Dev | `pnpm dev` — API http://localhost:3000 · SPA http://localhost:5173 |
| Build | `pnpm build` |
| Typecheck / Lint | `pnpm typecheck` · `pnpm lint` |
| Pruebas | `pnpm test` (requiere `pnpm db:up`) · `pnpm test:e2e` (tras `pnpm build`) |
| Humo del build | `pnpm smoke` |
| Migraciones | `pnpm db:generate` · `pnpm db:migrate` · `pnpm db:check` |

**Gate:** `pnpm typecheck && pnpm lint && pnpm test` antes de dar por terminada una tarea.

## No negociable

1. Los sondeos corren en el servidor, nunca en el navegador.
2. Una sola instancia del proceso (sin réplicas, cluster ni PM2): el SSE y el planificador están en memoria.
3. El valor del encabezado de autorización de un sistema nunca se devuelve, registra ni audita.
4. Importaciones relativas con extensión `.ts`/`.tsx`; sin alias.
5. Cero colores literales fuera de `src/web/styles/globals.css`.
6. Nunca editar a mano una migración aplicada; migraciones como paso de despliegue, no al arrancar.
7. Nunca commitear `.env` ni secretos.

Arquitectura completa, límites y tokens: `CLAUDE.md` en este directorio. Plan de construcción:
`blueprints/msl/tasks.json` y `blueprints/msl/epics/`.
````

### 19.3 `.claude/settings.json`

Cada comando de los `Verify` de §9 y de §20.1, partido por `&&`, `||`, `;` y `|`, tiene su entrada
exacta (o está cubierto por un prefijo acotado como `pnpm test:*`, `test:*`, `git tag step-:*`).
`grep`, `ls`, `cat` y `git` de solo lectura son comandos de lectura incorporados; las asignaciones
`status=0` no son comandos. Ningún intérprete suelto, herramienta de red ni comodín de ejecutor.

```json
{
  "permissions": {
    "allow": [
      "Bash(pnpm install --frozen-lockfile)",
      "Bash(pnpm install --no-frozen-lockfile)",
      "Bash(pnpm approve-builds --all)",
      "Bash(pnpm format)",
      "Bash(pnpm lint)",
      "Bash(pnpm lint:fix)",
      "Bash(pnpm typecheck)",
      "Bash(pnpm build)",
      "Bash(pnpm test:*)",
      "Bash(pnpm smoke)",
      "Bash(pnpm smoke --url http://127.0.0.1:3300)",
      "Bash(pnpm db:up)",
      "Bash(pnpm db:down)",
      "Bash(pnpm db:generate)",
      "Bash(pnpm db:migrate)",
      "Bash(pnpm db:check)",
      "Bash(pnpm user:create --help)",
      "Bash(pnpm user:disable --help)",
      "Bash(pnpm exec playwright install chromium)",
      "Bash(node dist/server/migrate.js)",
      "Bash(node dist/server/cli/user-create.js --help)",
      "Bash(test:*)",
      "Bash(mkdir -p tests/fixtures/tls)",
      "Bash(MSYS_NO_PATHCONV=1 openssl req -x509:*)",
      "Bash(openssl req -x509:*)",
      "Bash(sed -i 's/CREATE SCHEMA \"msl\";/CREATE SCHEMA IF NOT EXISTS \"msl\";/' drizzle/*.sql)",
      "Bash(docker build -t msl:local .)",
      "Bash(docker image inspect --format:*)",
      "Bash(docker run -d --name msl-smoke -p 127.0.0.1:3300:3000 --env-file .env msl:local)",
      "Bash(docker rm -f msl-smoke)",
      "Bash(docker compose -f docker-compose.prod.yml config --quiet)",
      "Bash(node --version)",
      "Bash(pnpm --version)",
      "Bash(corepack enable)",
      "Bash(cp .env.example .env)",
      "Bash(git init -b main)",
      "Bash(git config user.name:*)",
      "Bash(git config user.email:*)",
      "Bash(git add -A)",
      "Bash(git commit -m:*)",
      "Bash(git tag step-:*)",
      "Bash(git tag -l:*)",
      "Bash(git status:*)",
      "Bash(git log:*)",
      "Bash(git ls-files:*)",
      "Bash(git check-ignore -q:*)",
      "Bash(git rev-list:*)",
      "Bash(git rev-parse:*)",
      "Bash(git show --stat:*)",
      "Bash(git reset --hard step-:*)"
    ],
    "deny": [
      "Read(./.env)",
      "Bash(git push:*)",
      "Bash(pnpm db:reset)",
      "Bash(docker compose down -v:*)",
      "Bash(docker volume rm:*)"
    ]
  }
}
```

### 19.4 Skills del proyecto

`.claude/skills/add-migration/SKILL.md`

````markdown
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
````

`.claude/skills/add-api-route/SKILL.md`

````markdown
---
name: add-api-route
description: Agregar o cambiar un endpoint REST bajo /api en el servidor Hono del MSL. Úsalo cuando pidan "nuevo endpoint", "agregar ruta", "exponer en la API" o "cambiar la respuesta de la API".
---

# Agregar una ruta de API

## Cuándo usarlo
- Endpoint nuevo o cambio de contrato bajo `/api`.

## Pasos
1. Define el esquema zod del cuerpo/query junto a la ruta y valida con `zValidator`.
2. Encadena `requireSession` y, si muta, `requireAction("<acción>")`; las mutaciones pasan además por el guardia CSRF.
3. Escribe la auditoría (`writeAudit`) en la misma transacción que la mutación, sin secretos en `metadata`.
4. Responde con el recurso JSON o con el envoltorio `{ "error": { "code", "message" } }`.
5. Si cambia el estado de un sistema, llama `deps.publish({ type: "system.updated", system })`.
6. Agrega la prueba en `tests/server/` con `createApp(deps).request(...)`: caso feliz, 400, 401/403 y 404.

## Verify
```bash
pnpm db:up
pnpm test      # expect: exit 0, 0 failed
pnpm typecheck # expect: exit 0
pnpm lint      # expect: exit 0
```

## Do not
- No confíes en ocultar un botón en la UI: la autorización se valida en el servidor.
- No devuelvas jamás `auth_header_value_enc` ni su valor descifrado.
````

`.claude/skills/deploy-ubuntu/SKILL.md`

````markdown
---
name: deploy-ubuntu
description: Desplegar o actualizar el MSL en el servidor Ubuntu con Docker y Nginx. Úsalo cuando pidan "desplegar", "publicar versión", "actualizar producción" o "crear el primer admin en producción".
---

# Desplegar en Ubuntu

## Cuándo usarlo
- Primer despliegue o actualización de versión. Procedimiento completo: `docs/deploy.md`.

## Pasos
1. En el servidor: `git pull` del tag a desplegar.
2. `GIT_COMMIT=$(git rev-parse --short HEAD)` en `.env` de producción.
3. `docker compose -f docker-compose.prod.yml build`
4. `docker compose -f docker-compose.prod.yml run --rm msl node dist/server/migrate.js`
5. `docker compose -f docker-compose.prod.yml up -d`
6. `(set -a; . ./.env; set +a; curl -s "http://127.0.0.1:${MSL_HOST_PORT:-3000}/ready")` debe responder `"status":"ok"`.
7. Si cambias `MSL_HOST_PORT`, edita también el `upstream` de `deploy/nginx/msl.conf` al mismo puerto, `nginx -t` y `systemctl reload nginx`.

## Verify
```bash
docker compose -f docker-compose.prod.yml config --quiet   # expect: exit 0
```

## Do not
- No escales a más de una instancia ni uses PM2: el planificador y el SSE viven en memoria.
- No corras migraciones destructivas en el mismo despliegue que el código.
````

### 19.5 Reglas por ruta

`.claude/rules/server.md`

````markdown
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
````

`.claude/rules/database.md`

````markdown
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
````

`.claude/rules/web.md`

````markdown
---
description: SPA React, tokens de diseño y accesibilidad
paths:
  - "src/web/**"
---

# Interfaz web

- Importaciones relativas con extensión explícita (`./ui.tsx`, `../lib/api.ts`). Sin alias.
- Cero colores literales fuera de `src/web/styles/globals.css`. Usa clases de token (`bg-surface`, `text-status-down`, `bg-status-up-bg`). El grep de hex del paso 12 lo vigila.
- Solo cambian los tokens semánticos entre `:root` y `.dark`; ningún componente usa `dark:` con colores propios.
- Estado nunca solo por color: icono + texto (`En línea`, `Degradado`, `Caído`, `En pausa`, `Verificando`).
- Animaciones solo con la variante `motion-safe:`; respetar `prefers-reduced-motion`.
- Datos del servidor solo con TanStack Query; el SSE actualiza la caché con `setQueryData`, nunca dispara refetch en cada evento.
- Todo `<button>` lleva `type`. Todo input tiene `<label>`. Diálogos con `<dialog>` nativo y foco devuelto al disparador.
- El campo del encabezado de autorización es de solo escritura: nunca se rellena con datos del servidor.
- No se usa el CLI de shadcn ni paquetes Radix: las primitivas viven en `src/web/components/ui.tsx` (cva + tailwind-merge).
- Componente > 300 líneas = dividirlo.
````

`.claude/rules/tests.md`

````markdown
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
````

### 19.6 Configuración crítica para los Verify

Todos estos archivos se emiten **con contenido completo** en `blueprints/msl/workspace/`, en la
ruta que ocupan en el proyecto, y llegan al proyecto con la copia del Bootstrap (antes del paso 1).
El contenido normativo es el del archivo en `workspace/`; esta tabla dice qué lleva cada uno.

| Archivo | Lo necesita | Exclusión del bundle | Carga de `.env` | Resolución especial |
|---|---|---|---|---|
| `package.json` | todos los comandos `pnpm` | n/a — no recorre el árbol | — | `"type": "module"`, versiones exactas, `packageManager: pnpm@12.29.0` |
| `pnpm-workspace.yaml` | `pnpm install` | sin `packages:` → solo la raíz; `blueprints/` nunca es un proyecto | — | `allowBuilds: esbuild: true` (tsx) |
| `.nvmrc` | §10 | n/a — no recorre el árbol | — | `24.24.0` |
| `.gitignore` | primer commit (§10) | `blueprints/` se commitea a propósito | — | no ignora nada que se llame commiteado (§10) |
| `.gitattributes` | primer commit (§10) y cada checkout | `blueprints/` se commitea a propósito; la regla también lo normaliza | — | `* text=auto eol=lf`: finales LF en Windows y Ubuntu, iguales a los que escribe Biome |
| `.dockerignore` | `docker build` (paso 18) | línea `blueprints` | excluye `.env` y `.env.*` | — |
| `.env.example` | Bootstrap → `.env` | n/a — no recorre el árbol | es la fuente | valores locales de §10 |
| `biome.json` | `pnpm lint`, `pnpm format` | `files.includes` con `"!blueprints"` (sin `/**`: el escáner no entra y no ve el `biome.json` anidado) | — | `css.parser.tailwindDirectives: true`; excluye `dist`, `drizzle`, `**/*.html` |
| `tsconfig.json` | `pnpm typecheck` (servidor, scripts, pruebas, configs) | `"exclude": ["blueprints", "dist", "node_modules"]` | — | `module`/`moduleResolution` `nodenext`, `allowImportingTsExtensions`, `rewriteRelativeImportExtensions`, `noEmit` |
| `tsconfig.web.json` | `pnpm typecheck` (SPA) | `include` solo `src/web/**` | — | `moduleResolution: bundler`, `jsx: react-jsx`, `types: ["vite/client"]`, `allowImportingTsExtensions` |
| `tsconfig.build.json` | `pnpm build` | `include` solo `src/server/**/*.ts` | — | `rootDir: src/server`, `outDir: dist/server`, `noEmit: false` (reescribe `.ts` → `.js`) |
| `vite.config.ts` | `pnpm build`, `pnpm dev` | `root: src/web`; Tailwind `source("../")` en `globals.css` | — | `outDir: ../../dist/public`; proxy `/api`, `/health`, `/ready` → `127.0.0.1:3000` con `changeOrigin: false` |
| `vitest.config.ts` | `pnpm test` | `exclude: ["blueprints/**", "e2e/**", "node_modules/**", "dist/**"]` | `parseEnv(.env)` en el propio archivo; fuerza `NODE_ENV=test` y `DATABASE_URL` = `DATABASE_URL_TEST` | `environment: node`, `globalSetup: ./tests/setup/global-setup.ts`, `fileParallelism: false` |
| `tests/setup/global-setup.ts` | `pnpm test` | n/a — no recorre el árbol | recibe el env de `vitest.config.ts` | solo importa paquetes; aborta si la URL no contiene `msl_test` |
| `tests/helpers/db.ts` | pruebas de BD | n/a — no recorre el árbol | ídem | `TEST_DATABASE_URL`, `createTestSql()`, `resetDb()` |
| `playwright.config.ts` | `pnpm test:e2e` | `testIgnore` de `blueprints` | `parseEnv(.env)` en el propio archivo; `env` explícito para el servidor e2e | `webServer`: `tsx e2e/fake-target.ts` (3201) y `tsx e2e/prepare.ts && node dist/server/index.js` (3100) |
| `e2e/fake-target.ts` | paso 17 | n/a — no recorre el árbol | — | `node:http` en el puerto fijo 3201, `POST /__control/<up|ready-down|down>` |
| `e2e/prepare.ts` | pasos 16–17 | n/a — no recorre el árbol | recibe `env` del webServer | reinicia `msl_test`, ejecuta `dist/server/cli/user-create.js` |
| `drizzle.config.ts` | `pnpm db:generate` | `schema` explícito `./src/server/db/schema.ts` | `parseEnv(.env)` en el propio archivo | `schemaFilter: ["msl"]`, `migrations: { schema: "msl", table: "__drizzle_migrations" }` |
| `docker-compose.yml` | `pnpm db:up` (pasos 2–17) | n/a — no recorre el árbol | — | `postgres:18.7`, `127.0.0.1:55432:5432`, healthcheck `pg_isready -h 127.0.0.1 -p 5432 -U msl -d msl` |
| `docker/initdb/01-create-test-db.sql` | `msl_test` | n/a — no recorre el árbol | — | `CREATE DATABASE msl_test OWNER msl;` en el primer arranque del volumen |
| `scripts/smoke-health.ts` | `pnpm smoke` | n/a — no recorre el árbol | no lee `.env`: el hijo `dist/server/index.js` lo carga con su propio `loadConfig()`/`rawEnv()`; el script solo fija `HOST=127.0.0.1` y `PORT` | arranca `dist/server/index.js` en puerto libre o comprueba `--url` |
| `scripts/db-check.ts` | `pnpm db:check` | n/a — no recorre el árbol | `parseEnv(.env)` en el propio archivo | `to_regclass` sobre las tablas de §4 |

**Servicio local, regla de cuatro partes:** (1) `docker-compose.yml` con imagen fijada
`postgres:18.7` y healthcheck; (2) `DATABASE_URL`/`DATABASE_URL_TEST` en §10 con su valor literal;
(3) `pnpm db:up` / `pnpm db:down` en §19.1 y como primera línea de cada Verify con BD;
(4) `Bash(pnpm db:up)` y `Bash(pnpm db:down)` en §19.3. `pnpm db:reset` (`down -v`) está denegado.

#### Matriz de convención de resolución

Convención: **importaciones relativas con extensión explícita `.ts`/`.tsx`, sin alias de ruta, ESM.**

| Contexto | Resuelto por | Comando literal | Ajuste que lo hace funcionar |
|---|---|---|---|
| Servidor en dev | tsx (esbuild) | `pnpm dev` → `tsx watch src/server/index.ts` | tsx acepta `.ts` en especificadores |
| Typecheck del servidor, scripts, pruebas, configs | tsc | `pnpm typecheck` (`tsc --noEmit -p tsconfig.json`) | `nodenext` + `allowImportingTsExtensions` (permitido con `noEmit`) |
| SPA | Vite (bundler) | `pnpm build` (`vite build`), `pnpm dev` | Vite resuelve `.ts`/`.tsx` literales; `tsconfig.web.json` con `moduleResolution: bundler` + `allowImportingTsExtensions` |
| Typecheck de la SPA | tsc | `tsc --noEmit -p tsconfig.web.json` | ídem |
| Pruebas | Vitest (Vite) | `pnpm test` | resolución de Vite, sin alias |
| Scripts y CLI en dev | tsx | `pnpm smoke`, `pnpm db:check`, `pnpm db:migrate`, `pnpm user:create` | tsx |
| Build del servidor | tsc emitiendo | `tsc -p tsconfig.build.json` | `rewriteRelativeImportExtensions: true` reescribe `./app.ts` → `./app.js` (permite `allowImportingTsExtensions` con emisión) |
| Servidor construido | Node 24 puro | `node dist/server/index.js`, `node dist/server/migrate.js`, `node dist/server/cli/user-create.js` | especificadores ya reescritos a `.js`; `"type": "module"` |
| drizzle-kit | su cargador propio | `pnpm db:generate` | `schema.ts` sin importaciones relativas |
| Playwright | su cargador TS | `pnpm test:e2e` | specs y `e2e/*.ts` solo importan paquetes |
| Docker | Node 24 en la imagen | `docker build`, `CMD node dist/server/index.js` | la misma salida reescrita |

#### Reconciliación de valores entre artefactos

| Valor | Fuente única (literal) | Otras apariciones | Comparado |
|---|---|---|---|
| Salida del servidor | `tsconfig.build.json` `outDir: "dist/server"` + `rootDir: "src/server"` | `package.json` `start` (`dist/server/index.js`), `scripts/smoke-health.ts`, `playwright.config.ts`, `e2e/prepare.ts` (`dist/server/cli/user-create.js`), `Dockerfile` `CMD`, `docs/deploy.md`, §3, §9 pasos 1 y 18 | sí |
| Migrador construido | `src/server/migrate.ts` → `dist/server/migrate.js` | `docs/deploy.md`, skill `deploy-ubuntu`, `.claude/rules/database.md`, §12, paso 18 | sí |
| Salida de la SPA | `vite.config.ts` `outDir: "../../dist/public"` (root `src/web`) | `src/server/app.ts` `serveStatic({ root: "./dist/public" })`, paso 1, §3 | sí |
| Puerto de la app (dentro del proceso/contenedor) | `.env.example` `PORT=3000` | `vite.config.ts` proxy `127.0.0.1:3000`, `Dockerfile` `EXPOSE 3000` y `HEALTHCHECK`, `docker-compose.prod.yml` `PORT: "3000"` y el lado contenedor `:3000` | sí |
| Puerto publicado en el host | `.env.example` `MSL_HOST_PORT=3000` → `docker-compose.prod.yml` `127.0.0.1:${MSL_HOST_PORT:-3000}` | `deploy/nginx/msl.conf` `upstream msl { server 127.0.0.1:3000; }`, curl de `docs/deploy.md`, §12 y la skill `deploy-ubuntu` (`(set -a; . ./.env; set +a; curl -s "http://127.0.0.1:${MSL_HOST_PORT:-3000}/ready")`). **Cambiar `MSL_HOST_PORT` obliga a editar el `upstream` de `deploy/nginx/msl.conf`** (Nginx no lee variables de entorno) | sí |
| Puerto e2e | `playwright.config.ts` `PORT: "3100"` / `baseURL http://127.0.0.1:3100` | ídem archivo (`url :3100/health`) | sí |
| Puerto del objetivo falso | `e2e/fake-target.ts` 3201 | `playwright.config.ts` `url :3201/health`, `e2e/monitor.spec.ts` | sí |
| Puerto del smoke de Docker | paso 18 `127.0.0.1:3300:3000` | `pnpm smoke --url http://127.0.0.1:3300`, §19.3 | sí |
| Postgres local | `docker-compose.yml` `127.0.0.1:55432:5432`, usuario/clave/BD `msl` | `.env.example`, `drizzle.config.ts` (fallback), §10 | sí |
| Base de pruebas | `docker/initdb/01-create-test-db.sql` `msl_test` | `.env.example` `DATABASE_URL_TEST`, guardas de `global-setup.ts` y `e2e/prepare.ts`, `tests/helpers/db.ts` | sí |
| Esquema y tabla de migraciones | `drizzle.config.ts` `schema: "msl"`, `table: "__drizzle_migrations"` | `src/server/migrate.ts`, `tests/setup/global-setup.ts`, `e2e/prepare.ts`, `scripts/db-check.ts` | sí |
| Cookie de sesión | `src/server/auth/session.ts` `msl_session` | §5, §8 | sí |
| Clave de tema | `src/web/lib/theme.ts` `msl-theme` | script `data-msl-theme` de `index.html`, `e2e/a11y.spec.ts`, §7 | sí |
| Etiqueta de imagen | paso 18 `msl:local` | `docker-compose.prod.yml` `msl:${MSL_IMAGE_TAG:-local}`, §19.3 | sí |
| Node / pnpm | `.nvmrc` `24.24.0` / `packageManager` `pnpm@12.29.0` | `engines`, `Dockerfile` `node:24.24.0-bookworm-slim`, §10 Bootstrap | sí |
| Credenciales e2e | `e2e/prepare.ts` `e2e-admin` / `E2e-Admin-Passw0rd!` | `e2e/*.spec.ts`, `.claude/rules/tests.md` | sí |
| Proyectos compose | `docker-compose.yml` `name: msl-dev` / `docker-compose.prod.yml` `name: msl-prod` | — (distintos a propósito) | sí |
| Ruta del bundle | `blueprints/msl/` | `.dockerignore`, `biome.json`, `tsconfig.json`, `vitest.config.ts`, `playwright.config.ts`, Bootstrap | sí |

Cada contrato se ejecuta en el primer paso donde existen ambos lados: salida del servidor y de la
SPA en el paso 1 (`pnpm smoke`), migrador construido y esquema en el paso 2 (`node dist/server/migrate.js`, `pnpm db:check`),
CLI construida en el paso 4 (`node dist/server/cli/user-create.js --help`), puertos e2e en el paso 16, imagen en el paso 18.

#### Reconciliación de artefactos byte-exactos

Este blueprint **no** emite archivos golden ni instantáneas. Los únicos literales producidos por el
runtime que una prueba compara son:

| Artefacto byte-exacto | Autor | Primera comparación | Reglas del blueprint que lo restringen | Llamada en el runtime fijado | Ambas confirmadas |
|---|---|---|---|---|---|
| `errorCode` `ECONNREFUSED` | `probe.ts` | paso 7 | tabla de clasificación de §5 (código de red tal cual) | `node --input-type=module -e "import {request} from 'undici'; request('http://127.0.0.1:1').catch(e=>console.log(e.code, e.cause?.code))"` → ejecutado el 2026-12-17 con undici 8.14.1 en Node 24.22.3 (máquina de generación): imprimió `ECONNREFUSED undefined` — el código está en `err.code` de primer nivel | sí — reglas leídas y runtime ejecutado |
| `errorCode` de TLS autofirmado | `probe.ts` | paso 7 | §5 (código TLS tal cual) | se afirma con `/SELF_SIGNED/` (propiedad, no literal), porque Node emite `DEPTH_ZERO_SELF_SIGNED_CERT` o `SELF_SIGNED_CERT_IN_CHAIN` según la cadena | sí (propiedad) |
| `TIMEOUT` | `probe.ts` | paso 7 | §5 mapea varios códigos de undici y `TimeoutError`/`AbortError` a `TIMEOUT` | la prueba afirma el código normalizado, no el texto de undici | sí |
| Cuerpos del objetivo falso (`9.9.9`, `e2e0001`) | `e2e/fake-target.ts` | paso 17 | formato de `/health` del usuario | sin runtime: literales propios | sí |

---

## 20. Gate de aceptación, riesgos y registro de decisiones

### 20.1 Gate de aceptación

Se ejecuta tras el paso 18, desde la raíz, con un checkout limpio:

```bash
test -e .env || cp .env.example .env           # expect: exit 0 — un checkout limpio no trae .env
pnpm install --frozen-lockfile                 # expect: exit 0
pnpm db:up                                     # expect: exit 0
pnpm lint                                      # expect: exit 0
pnpm typecheck                                 # expect: exit 0
pnpm build                                     # expect: exit 0
pnpm test                                      # expect: exit 0, 0 failed, 0 skipped
pnpm smoke                                     # expect: exit 0
pnpm db:migrate                                # expect: exit 0
pnpm db:check                                  # expect: exit 0
pnpm test:e2e                                  # expect: exit 0, 0 failed
docker build -t msl:local .                    # expect: exit 0
docker compose -f docker-compose.prod.yml config --quiet   # expect: exit 0
status=0; grep -rnE '\.(skip|only)\(' tests e2e || status=$?; test "$status" -eq 1
                                               # expect: exit 0
```

**Gates manuales (post-construcción, una vez antes del lanzamiento):**
- [ ] `git tag -l 'step-*'` lista las 18 etiquetas de §9 (`step-01-andamiaje` … `step-18-despliegue`).
- [ ] Todo lo que se llama commiteado está en git — una invocación por ruta, cada una sale con 0:
  `git ls-files --error-unmatch .env.example` · `git ls-files --error-unmatch pnpm-lock.yaml` ·
  `git ls-files --error-unmatch .gitattributes` · `git ls-files --error-unmatch CLAUDE.md` ·
  `git ls-files --error-unmatch AGENTS.md` · `git ls-files --error-unmatch .claude/settings.json` ·
  `git ls-files --error-unmatch biome.json` · `git ls-files --error-unmatch vitest.config.ts` ·
  `git ls-files --error-unmatch playwright.config.ts` · `git ls-files --error-unmatch docker-compose.yml`.
- [ ] `status=0; git check-ignore -q .env.example || status=$?; test "$status" -eq 1` sale con 0 (1 = no ignorado · 128 = uso, y eso falla); y `git ls-files --error-unmatch .env` sale con 1 vía `status=0; git ls-files --error-unmatch .env >/dev/null 2>&1 || status=$?; test "$status" -eq 1`.
- [ ] `git show --stat $(git rev-list --max-parents=0 HEAD)` incluye `.gitignore` y no incluye nada de `node_modules/` ni `dist/`.
- [ ] Re-ejecutar el bloque Bootstrap completo de §10 sobre el árbol terminado **sale con 0** y `git status --porcelain` queda vacío (no revierte `package.json` ni el lockfile).
- [ ] En el servidor Ubuntu: `docs/db/provision.sql` aplicado por el DBA, `nginx -t` sale con 0 con `deploy/nginx/msl.conf`, y `curl -s https://msl.internal/ready` responde `"status":"ok"`.
- [ ] Un sistema real con HTTPS autofirmado y otro con token se registran y aparecen En línea.
- [ ] Con el navegador abierto en el panel, detener un sistema de prueba lo muestra Caído (rojo) en ≤ 2 minutos sin recargar.
- [ ] Todas las filas de la tabla *Reconciliación de artefactos byte-exactos* de §19.6 dicen `sí` en "Ambas confirmadas".
- [ ] Todas las filas de la tabla *Reconciliación de valores entre artefactos* de §19.6 dicen `sí` en "Comparado" (Compared: yes), revisadas contra el árbol final.
- [ ] Ningún no-objetivo de la tabla de §1 está construido (sin alertas, SSO, gestión de usuarios por UI, página pública, monitores TCP, multi-instancia, PM2, multi-tenant ni métricas Prometheus).
- [ ] Todas las variables de producción de §10 están definidas en el `.env` del servidor (permisos 600) y ningún valor de producción aparece en el repositorio (`git log -p` no contiene `JWT_SECRET` ni `MSL_ENCRYPTION_KEY` distintos de los valores locales de `.env.example`).

### 20.2 Registro de riesgos

| Riesgo | Probabilidad | Impacto | Mitigación |
|---|---|---|---|
| `connect.rejectUnauthorized` no se respeta en el `Agent` de undici 8 | media | alto (sistemas autofirmados siempre rojos) | el paso 7 lo prueba contra un servidor HTTPS real; si falla, el constructor se detiene e informa |
| Alguien escala a 2 instancias o usa PM2 cluster | media | alto (sondeos duplicados, SSE incompleto) | regla dura en CLAUDE.md, AGENTS.md, skill `deploy-ubuntu` y §1 |
| El Nginx compartido bufferiza el SSE | media | medio (panel con retraso) | `proxy_buffering off` en `location /api/events`, verificado por grep en el paso 18 |
| Rotar `MSL_ENCRYPTION_KEY` deja encabezados ilegibles | baja | medio (sondeos 401 en sistemas con token) | documentado en §10 y `docs/deploy.md`: rotar = volver a guardar cada encabezado |
| Crecimiento de `checks` | baja | bajo | retención horaria de 7 días con borrado por lotes (paso 11) |
| Rutas de helpers de Hono 5 o API code-based de TanStack Router distintas a lo descrito | media | medio | `pnpm typecheck`/`pnpm build` lo detectan en los pasos 4, 10 y 14; el constructor se detiene e informa |
| Flakiness del E2E de tiempos (umbral × intervalo) | media | bajo | e2e con `FAILURE_THRESHOLD=2`, intervalo 10 s, esperas de 60 s por transición |
| Un sistema monitoreado lento ocupa la concurrencia | baja | bajo | `timeoutMs` ≤ 30 s por sistema y `PROBE_CONCURRENCY` 10 |
| El servidor MSL no alcanza sistemas de otras redes | media | medio | requisito de red documentado en `docs/deploy.md`; el error de red aparece en la tarjeta |

### 20.3 Registro de decisiones

| Decisión | Alternativas consideradas | Por qué esta |
|---|---|---|
| Sondeo en el servidor + SSE | sondeo desde el navegador; WebSockets | CORS, alcance de red, carga por espectador e historia sin espectadores descartan el navegador; SSE es unidireccional y nativo |
| Hono + SPA estática en un proceso | Next.js; Express | sin SSR que justificar; un proceso, una dependencia ligera |
| Postgres 18 en servidor aparte, esquema `msl`, migraciones drizzle-kit | SQLite local; migraciones al arrancar | decidido por el usuario; migración explícita evita carreras y es auditable |
| Ruta del migrador `src/server/migrate.ts` | `src/server/db/migrate.ts` | el build emite a `dist/server/migrate.js`, una ruta corta y estable para el despliegue |
| JWT en cookie httpOnly + `token_version` | JWT en `localStorage`; sesiones en BD | sin XSS sobre el token; revocación sin tabla de sesiones |
| Ámbar para `/ready` caído | rojo para todo | confirmado por el usuario: distingue "vivo pero no listo" |
| Umbral de 3 fallos | cambio inmediato | evita parpadeo por un timeout aislado |
| Primitivas propias en lugar del CLI de shadcn | shadcn + Radix | Radix y `tw-animate-css` no están verificados; elementos nativos bastan |
| `--status-paused` claro `#475569` | `#64748b` | `#64748b` sobre `#f1f5f9` da 4.35:1 y falla AA |
| Docker como único camino | PM2 | un solo camino que probar; Docker aísla en un servidor compartido |
| Endpoint `GET /api/timeline` | calcular la barra 24 h en el cliente con N peticiones | una petición para todo el panel |

### 20.4 Qué construir después (v2)

1. Alertas por correo o Teams al abrir/cerrar un incidente (la tabla `incidents` ya es el disparador).
2. Gestión de usuarios desde la UI (alta, baja, cambio de rol) con auditoría.
3. Página de estado de solo lectura para otras áreas, con su propio modelo de acceso.
4. SSO con el directorio de la organización cuando crezca el número de usuarios.
5. Migrar a Node 26 LTS tras verificar su imagen slim.


