# Epic 02: Motor de monitoreo

> Al terminar, el servidor sondea cada sistema registrado desde el propio servidor, aplica el umbral
> de fallos, abre y cierra incidentes, empuja cada cambio por SSE, expone los reportes del panel,
> purga datos viejos y registra en JSON con redacción.

| | |
|---|---|
| **Epic id** | `02-motor-monitoreo` |
| **Tasks** | `E2-T1` … `E2-T5` |
| **Depends on** | `01-nucleo-servidor` |
| **Unlocks** | `03-interfaz-despliegue` (pasos 15 en adelante) |
| **Parallel with** | `03-interfaz-despliegue` tareas `E3-T1`–`E3-T3` (no comparten archivos) |

No necesitas ningún otro archivo para completar este epic. Todo lo de abajo se repite a propósito.

---

## Stack

Hono 5 sobre Node 24 · TypeScript 6 · PostgreSQL 18 (esquema `msl`) · Drizzle ORM + postgres.js ·
undici 8 para los sondeos · SSE con `streamSSE` de `hono/streaming` · Docker.
Gestor de paquetes: `pnpm`. Runtime fijado en `.nvmrc` (24.24.0). Las versiones de dependencias
están en `package.json` y el lockfile — léelas, nunca las adivines. **No instales paquetes nuevos.**

| Tarea | Comando |
|---|---|
| Dev | `pnpm dev` |
| Typecheck | `pnpm typecheck` |
| Lint | `pnpm lint` |
| Prueba (un archivo) | `pnpm test tests/server/<archivo>.test.ts` |
| Build + humo | `pnpm build` · `pnpm smoke` |
| Servicio local (Postgres 18.7, `127.0.0.1:55432`) | `pnpm db:up` / `pnpm db:down` |
| Certificado de prueba (solo `E2-T1`) | `MSYS_NO_PATHCONV=1 openssl req -x509 …` (comando completo en la tarea) |

**Gate:** `pnpm typecheck && pnpm lint && pnpm test` pasa antes de marcar cualquier tarea como hecha.

Las tareas que prueban contra la base de datos arrancan Postgres primero con `pnpm db:up`. El
`docker-compose.yml` llegó desde `workspace/` y ya está en la raíz; nunca sustituyes la BD real.

## Directory subtree

```
src/server/
  probe.ts               # NUEVO (T1): undici, clasificación, códigos de error, dispatchers
  monitor/state.ts       # NUEVO (T2): nextState (pura)
  monitor/record.ts      # NUEVO (T2): recordCheck (transacción)
  monitor/scheduler.ts   # NUEVO (T3): createScheduler + limitador de concurrencia
  events.ts              # NUEVO (T4): createEventBus + ruta SSE
  reports.ts             # NUEVO (T4): summary, timeline, checks, incidents, publicador de resumen
  retention.ts           # NUEVO (T5): borrado por lotes
  logger.ts              # NUEVO (T5): logger JSON con redacción
  env.ts                 # existe — edit en T2 y T5
  app.ts                 # existe — edit en T3 (/ready) y T4 (monta SSE y reportes)
  index.ts               # existe — edit en T3, T4, T5 (cablea planificador, bus, retención, logger)
  systems/routes.ts      # existe — edit en T3 (check-now)
  systems/repo.ts        # existe, solo lectura: SystemSummary, toSystemSummary, getAuthHeader, MslEvent
  auth/middleware.ts     # existe, solo lectura
tests/server/
  probe.test.ts          # T1
  monitor-state.test.ts  # T2
  scheduler.test.ts      # T3
  live.test.ts           # T4
  retention.test.ts      # T5
tests/fixtures/tls/
  key.pem  cert.pem      # T1 — generados con openssl, commiteados (no son secretos)
```

Todo lo que está fuera de este subárbol queda fuera de alcance. Si una tarea parece requerir
editar un archivo no listado, detente e informa.

## Data model touched here

| Entidad | Campos que este epic escribe o lee | Notas |
|---|---|---|
| `checks` | `system_id`, `checked_at`, `raw_status` (`UP`/`DEGRADED`/`DOWN`), `health_http_status`, `health_body_status`, `health_latency_ms`, `health_error_code`, `health_body_excerpt`, `ready_*` (mismos, `ready_latency_ms` null sin ready), `version`, `commit` | solo-inserción; índices `(system_id, checked_at desc)` y `(checked_at)` |
| `systems` | `current_status`, `consecutive_failures`, `last_checked_at`, `last_version`, `last_commit`, `last_error_code`, `is_paused`, `deleted_at`, `interval_seconds`, `timeout_ms`, `allow_self_signed`, `auth_header_*` | `last_error_code` null cuando UP |
| `incidents` | `status`, `started_at`, `ended_at`, `first_error_code`, `last_error_code` | índice único parcial: máx. uno con `ended_at` null por sistema |
| `audit_events` | `system.check_now` | T3 |

## Contracts

**Consumed** — ya existe, no lo reconstruyas:

| De | Interfaz | Garantía |
|---|---|---|
| `01` | `createApp(deps)` con `AppDeps = { config, db, now?, publish? }` | monta auth y sistemas |
| `01` | `requireSession`, `requireAction`, `errorBody` | middlewares de Hono |
| `01` | `toSystemSummary(row)`, `getAuthHeader(row, key)`, tipo `MslEvent` | el resumen nunca incluye el secreto |
| `01` | `writeAudit(dbOrTx, entry)` | elimina claves sensibles de `metadata` |
| `01` | `loadConfig()`, `createDb(url)` | — |
| `workspace/` | `tests/helpers/db.ts` → `createTestSql()`, `resetDb(sql)`, `TEST_DATABASE_URL` | — |

**Produced** — los epics siguientes dependen de estas firmas:

| Export | Firma | Usado por |
|---|---|---|
| `src/server/probe.ts` → `probeSystem` | `(target, dispatchers) => Promise<{ raw, health, ready, errorCode, version, commit }>` | T3 |
| `src/server/monitor/state.ts` → `nextState` | `({ status, consecutiveFailures }, raw, threshold) => { status, consecutiveFailures, incident }` | T2 |
| `src/server/monitor/record.ts` → `recordCheck` | `(db, systemId, result, { threshold, checkedAt }) => Promise<SystemSummary \| null>` | T3 |
| `src/server/monitor/scheduler.ts` → `createScheduler` | `(deps) => { start, stop, tick, checkNow, idle, lastHeartbeat }` | T4, T5 |
| `GET /api/events` | SSE: `system.updated` (SystemSummary), `system.deleted` (`{ id }`), `summary.updated` (Summary, ≤ 1 cada 5 s), `: heartbeat` cada 25 s | 03 |
| `GET /api/summary` | `{ total, up, degraded, down, paused, unknown, availability24h: number \| null }` | 03 |
| `GET /api/timeline` | `{ items: [{ systemId, buckets: string[48], latency: [{ t, ms }] }] }` | 03 |
| `GET /api/systems/:id/checks?hours=1..168` y `/incidents` | listas, más recientes primero (checks ≤ 2000, incidents ≤ 100) | 03 |
| `POST /api/systems/:id/check-now` | 202 `{ "queued": true }`; 409 si pausado | 03 |
| `GET /ready` | 200 `{status:"ok",version,commit}` si BD + latido < 90 s; si no 503 `{status:"error",…}` | 03 (Docker HEALTHCHECK usa `/health`) |

**Clasificación (contrato del motor).** Un endpoint está OK si y solo si HTTP 2xx **y** cuerpo JSON
**y** `body.status === "ok"`.

| Situación | `errorCode` |
|---|---|
| Sin respuesta en `timeoutMs` | `TIMEOUT` (también `UND_ERR_HEADERS_TIMEOUT`, `UND_ERR_BODY_TIMEOUT`, `UND_ERR_CONNECT_TIMEOUT`, `UND_ERR_ABORTED`, `TimeoutError`, `AbortError`) |
| Red / TLS | `err.code ?? err.cause?.code` tal cual (`ECONNREFUSED`, `ENOTFOUND`, `DEPTH_ZERO_SELF_SIGNED_CERT`, …) |
| Sin código reconocible | `NETWORK_ERROR` |
| HTTP no 2xx (3xx incluido, sin seguir redirecciones) | `HTTP_<código>` |
| 2xx no JSON | `INVALID_JSON` |
| 2xx JSON con `status` ≠ `"ok"` | `STATUS_NOT_OK` |

Resultado bruto: health falla → `DOWN`; health OK y ready falla → `DEGRADED`; ambos OK o sin
`readyUrl` → `UP`. Extracto 2048 caracteres, lectura máx. 1 MiB. Código del chequeo = el de health
si falló, si no el de ready.

**Máquina de estados (umbral `FAILURE_THRESHOLD`, def. 3).**

| Previo | Bruto | Contador | Nuevo | Incidente |
|---|---|---|---|---|
| cualquiera | `UP` | 0 | `UP` | cierra el abierto |
| `UNKNOWN`/`UP` | no-UP, contador < umbral | +1 | sin cambio | — |
| `UNKNOWN`/`UP` | no-UP, contador ≥ umbral | +1 | bruto | abre |
| `DEGRADED` | `DOWN` | +1 | `DOWN` | cierra DEGRADED, abre DOWN |
| `DOWN` | `DEGRADED` | +1 | `DEGRADED` | cierra DOWN, abre DEGRADED |
| `DOWN`/`DEGRADED` | mismo | +1 | sin cambio | actualiza `last_error_code` |

## Conventions that bite in this area

- `request` y `Agent` de `undici`. Nunca `NODE_TLS_REJECT_UNAUTHORIZED`, nunca un Agent en el `fetch` global. Los dos `Agent` se crean de forma perezosa dentro de `createDispatchers()`.
- Instancia única: el bus y el planificador viven en memoria. `createEventBus()` se llama en `index.ts`; ningún módulo tiene colecciones mutables a nivel de módulo.
- Reloj inyectable (`now`) en planificador, reportes, publicador de resumen y retención; las pruebas no esperan con `setTimeout` reales cuando hay reloj.
- Errores del planificador → `onError` (logger desde T5); nunca tiran el proceso.
- Variables: T2 añade `PROBE_TICK_MS`, `PROBE_CONCURRENCY`, `FAILURE_THRESHOLD`; T5 añade `CHECK_RETENTION_DAYS`, `INCIDENT_RETENTION_DAYS`, `LOG_LEVEL`. `.env` ya las trae.
- Importaciones relativas con `.ts`; sin alias.

Reglas completas: `CLAUDE.md`. Reglas por área: `.claude/rules/server.md`,
`.claude/rules/database.md`, `.claude/rules/tests.md`.

---

## Tasks

Mismo orden que `tasks.json`. De arriba abajo.

### `E2-T1` — Sondeo HTTP con undici y clasificación de resultados

**Depends on:** `E1-T2` · **Priority:** p0

Genera primero el certificado: `mkdir -p tests/fixtures/tls` y
`MSYS_NO_PATHCONV=1 openssl req -x509 -newkey rsa:2048 -nodes -keyout tests/fixtures/tls/key.pem -out tests/fixtures/tls/cert.pem -days 3650 -subj "/CN=127.0.0.1"`
(`MSYS_NO_PATHCONV=1` evita que Git Bash convierta `/CN=…` en ruta). `probe.ts` exporta
`classifyResponse`, `errorCodeFrom`, `rawStatus`, `dispatcherOptions(allowSelfSigned)` (solo con
true devuelve `{ connect: { rejectUnauthorized: false } }`), `createDispatchers()`,
`probeEndpoint` y `probeSystem`. `GET` con `AbortSignal.timeout(timeoutMs)`, `headersTimeout` y
`bodyTimeout` = `timeoutMs`, latencia con `performance.now()`. La prueba usa servidores
`node:http`/`node:https` en `127.0.0.1` puerto 0 y **decide aquí** si `rejectUnauthorized: false`
funciona en undici 8; si no, detente e informa.

**Files**
- `src/server/probe.ts` — nuevo
- `tests/server/probe.test.ts` — nuevo
- `tests/fixtures/tls/key.pem` — generado por openssl
- `tests/fixtures/tls/cert.pem` — generado por openssl

**Acceptance**

1. **WHEN** a target answers 200 with `{"status":"ok","version":"1.0.0","commit":null}` **THE SYSTEM SHALL** return `ok` true, `errorCode` null, `version` `1.0.0` and `commit` null.
2. **WHEN** a target answers 200 with `{"status":"degraded"}`, 500, 302 or a non-JSON body **THE SYSTEM SHALL** return `errorCode` `STATUS_NOT_OK` with `bodyStatus` `degraded`, `HTTP_500`, `HTTP_302` and `INVALID_JSON` respectively, without following the redirect.
3. **WHEN** a target does not answer within `timeoutMs` **THE SYSTEM SHALL** return `errorCode` `TIMEOUT`, and WHEN nothing listens on the port it SHALL return `errorCode` `ECONNREFUSED`.
4. **WHEN** a system has an auth header configured **THE SYSTEM SHALL** send that header name and value on both the health and the ready request.
5. **WHEN** a self-signed HTTPS target is probed **THE SYSTEM SHALL** return an `errorCode` containing `SELF_SIGNED` if `allowSelfSigned` is false and `ok` true if it is true, and `dispatcherOptions(true).connect.rejectUnauthorized` SHALL be `false` while `dispatcherOptions(false)` SHALL NOT set it to `false`.
6. **WHEN** `rawStatus` combines the endpoint results **THE SYSTEM SHALL** return `DOWN` for a failed health check, `DEGRADED` for a passing health with a failing ready, and `UP` when both pass or when there is no `readyUrl`.

**Verify**

```bash
pnpm db:up
pnpm test tests/server/probe.test.ts
pnpm test
status=0; grep -rnE '\.(skip|only)\(' tests || status=$?; test "$status" -eq 1
pnpm lint
pnpm typecheck
pnpm build
```

**Checkpoint**

```bash
git add -A && git commit -m "step 7: sondeo http"
git tag step-07-sondeo
```

### `E2-T2` — Máquina de estados, incidentes y escritura transaccional

**Depends on:** `E1-T6`, `E2-T1` · **Priority:** p0

`nextState` es pura y sigue exactamente la tabla de arriba; devuelve
`incident: "none" | "open" | "close" | "switch" | "touch"`. `recordCheck` abre una transacción,
hace `select … for update` del sistema, devuelve `null` sin escribir si está pausado o borrado, y si
no inserta en `checks`, actualiza `systems` y aplica la acción de incidente; devuelve el
`SystemSummary` actualizado.

**Files**
- `src/server/monitor/state.ts` — nuevo
- `src/server/monitor/record.ts` — nuevo
- `src/server/env.ts` — edit: `PROBE_TICK_MS` (200..10000, def. 1000), `PROBE_CONCURRENCY` (1..100, def. 10), `FAILURE_THRESHOLD` (1..10, def. 3)
- `tests/server/monitor-state.test.ts` — nuevo

**Acceptance**

1. **WHEN** `nextState` receives raw `UP` **THE SYSTEM SHALL** return status `UP` and `consecutiveFailures` 0 from any prior status.
2. **WHEN** `nextState` receives consecutive non-UP results with a threshold of 3 **THE SYSTEM SHALL** keep the prior status on the first and second failure and switch to the latest raw result on the third.
3. **WHEN** a system already `DEGRADED` receives a raw `DOWN` **THE SYSTEM SHALL** switch to `DOWN` on that check, closing the `DEGRADED` incident and opening a `DOWN` incident.
4. **WHEN** `recordCheck` processes a result **THE SYSTEM SHALL**, in one transaction, insert one `msl.checks` row, update `current_status`, `consecutive_failures`, `last_checked_at`, `last_version`, `last_commit` and `last_error_code`, and open or close incidents.
5. **WHEN** a system returns to `UP` **THE SYSTEM SHALL** set `ended_at` on its open incident, and no system SHALL ever have more than one incident with `ended_at` null.
6. **WHEN** the system was paused or soft-deleted before `recordCheck` runs **THE SYSTEM SHALL** write no `msl.checks` row and return `null`.

**Verify**

```bash
pnpm db:up
pnpm test tests/server/monitor-state.test.ts
pnpm test
status=0; grep -rnE '\.(skip|only)\(' tests || status=$?; test "$status" -eq 1
pnpm lint
pnpm typecheck
pnpm build
pnpm smoke
```

**Checkpoint**

```bash
git add -A && git commit -m "step 8: maquina de estados"
git tag step-08-estados
```

### `E2-T3` — Planificador, check-now y /ready del MSL

**Depends on:** `E2-T2` · **Priority:** p0

`createScheduler({ db, config, now, probe = probeSystem, onChecked, onError })`: `tick()` registra
el latido, selecciona sistemas no borrados, no pausados y vencidos (`last_checked_at` null o
`now - last_checked_at >= interval_seconds`), salta los que están en vuelo (Set por instancia) y los
ejecuta con un limitador propio de `PROBE_CONCURRENCY`, sin dependencias. Cada ejecución descifra
el encabezado, sondea, llama `recordCheck` y `onChecked(summary)`. `start()` usa `setInterval` con
`PROBE_TICK_MS` sin solapar selecciones. `/ready` usa `select 1` + `lastHeartbeat()` < 90 000 ms
con `deps.now`. `check-now`: admin, 409 si pausado, 202, audita `system.check_now`.

**Files**
- `src/server/monitor/scheduler.ts` — nuevo
- `src/server/index.ts` — edit: crea, arranca y detiene el planificador
- `src/server/app.ts` — edit: `GET /ready`, `scheduler?` en `AppDeps`
- `src/server/systems/routes.ts` — edit: `POST /api/systems/:id/check-now`
- `tests/server/scheduler.test.ts` — nuevo

**Acceptance**

1. **WHEN** `tick` runs at an injected time **THE SYSTEM SHALL** probe exactly the non-paused, non-deleted systems whose `last_checked_at` is null or at least `interval_seconds` old.
2. **WHEN** five systems are due with a concurrency limit of 2 **THE SYSTEM SHALL** never have more than 2 probes in flight, and a system whose probe is still running SHALL NOT be probed again by the next tick.
3. **WHEN** an admin calls `POST /api/systems/:id/check-now` **THE SYSTEM SHALL** answer 202 and one new `msl.checks` row SHALL exist once the probe settles, a paused system SHALL answer 409 with `error.code` `CONFLICT`, and a viewer SHALL get 403.
4. **WHEN** `GET /ready` runs with a reachable database and a scheduler heartbeat younger than 90 seconds **THE SYSTEM SHALL** answer 200 with `status` `"ok"`, `version` and `commit`, and with no heartbeat or one 91 seconds old it SHALL answer 503 with `status` `"error"`.
5. **WHEN** `pnpm smoke` runs **THE SYSTEM SHALL** still answer `/health` with 200 while the scheduler is running.

**Verify**

```bash
pnpm db:up
pnpm test tests/server/scheduler.test.ts
pnpm test
status=0; grep -rnE '\.(skip|only)\(' tests || status=$?; test "$status" -eq 1
pnpm lint
pnpm typecheck
pnpm build
pnpm smoke
```

**Checkpoint**

```bash
git add -A && git commit -m "step 9: planificador y ready"
git tag step-09-planificador
```

### `E2-T4` — SSE en vivo y reportes (summary, timeline, checks, incidents)

**Depends on:** `E2-T3` · **Priority:** p0

`createEventBus()` → `{ publish, subscribe, size }`. Ruta SSE en `/api/events`: `requireSession`,
`streamSSE`, `writeSSE({ event, data: JSON.stringify(…) })`, comentario `: heartbeat` cada 25 s con
revalidación de sesión, desuscribir en `onAbort`. `reports.ts`: `computeSummary(db)`
(`availability24h = round(100 * UP / total, 1)` sobre chequeos de 24 h; null sin chequeos), timeline
con `date_bin('30 minutes', checked_at, '2000-01-01')`, 48 tramos del más antiguo al más reciente,
peor estado DOWN > DEGRADED > UP o `NONE`; `createSummaryPublisher({ db, publish, minIntervalMs:
5000, now })`. `index.ts`: `onChecked` → `bus.publish({ type: "system.updated", system })` + publicador.
La prueba lee el `ReadableStream` de `app.request("/api/events")` con cookie.

**Files**
- `src/server/events.ts` — nuevo
- `src/server/reports.ts` — nuevo
- `src/server/app.ts` — edit: monta `/api/events` y reportes; `bus?` en `AppDeps`
- `src/server/index.ts` — edit: crea el bus y cablea `publish`/`onChecked`
- `tests/server/live.test.ts` — nuevo

**Acceptance**

1. **WHEN** `GET /api/events` is requested without a session **THE SYSTEM SHALL** answer 401, and with a session it SHALL answer 200 with `Content-Type` `text/event-stream`.
2. **WHEN** a check is recorded while a client is connected to `/api/events` **THE SYSTEM SHALL** deliver an `event: system.updated` message whose data is that system's summary JSON.
3. **WHEN** `GET /api/summary` runs over 3 `UP` and 1 `DOWN` checks from the last 24 hours **THE SYSTEM SHALL** return per-status counts of the current systems and `availability24h` 75.
4. **WHEN** `GET /api/timeline` runs **THE SYSTEM SHALL** return, for every non-deleted system, 48 half-hour buckets ordered oldest first, each holding the worst raw status in that bucket or `NONE`.
5. **WHEN** `GET /api/systems/:id/checks` receives `hours=0` or `hours=169` **THE SYSTEM SHALL** answer 400 with `error.code` `VALIDATION_FAILED`, with `hours=1` it SHALL return only the last hour's checks newest first, and for an unknown id it SHALL answer 404.
6. **WHEN** `GET /api/systems/:id/incidents` runs **THE SYSTEM SHALL** return that system's incidents newest first.

**Verify**

```bash
pnpm db:up
pnpm test tests/server/live.test.ts
pnpm test
status=0; grep -rnE '\.(skip|only)\(' tests || status=$?; test "$status" -eq 1
pnpm lint
pnpm typecheck
pnpm build
pnpm smoke
```

**Checkpoint**

```bash
git add -A && git commit -m "step 10: sse y reportes"
git tag step-10-sse-reportes
```

### `E2-T5` — Retención de datos y logging estructurado

**Depends on:** `E2-T4` · **Priority:** p1

`runRetention({ db, now, checkDays, incidentDays, batchSize = 5000 })` borra en bucle
`delete … where id in (select id … limit batchSize)` hasta 0 filas: `checks` con
`checked_at < now - checkDays`, `incidents` con `ended_at is not null and ended_at < now -
incidentDays`; devuelve `{ checksDeleted, incidentsDeleted }`. `createLogger({ level, write })`
escribe una línea JSON `{ ts, level, msg, …fields }` y redacta a `"[REDACTED]"` (a cualquier
profundidad) las claves `/authorization|password|token|cookie|secret|authheadervalue/i`.
`index.ts`: logger para arranque, errores del planificador y retención; retención 60 s tras arrancar
y cada hora con `unref()`.

**Files**
- `src/server/retention.ts` — nuevo
- `src/server/logger.ts` — nuevo
- `src/server/env.ts` — edit: `CHECK_RETENTION_DAYS` (1..365, def. 7), `INCIDENT_RETENTION_DAYS` (1..3650, def. 90), `LOG_LEVEL`
- `src/server/index.ts` — edit: logger y retención
- `tests/server/retention.test.ts` — nuevo

**Acceptance**

1. **WHEN** `runRetention` runs with `checkDays` 7 **THE SYSTEM SHALL** delete checks older than 7 days and keep newer ones.
2. **WHEN** `runRetention` runs with `incidentDays` 90 **THE SYSTEM SHALL** delete closed incidents whose `ended_at` is older than 90 days and keep open incidents of any age.
3. **WHEN** more old rows exist than `batchSize` **THE SYSTEM SHALL** keep deleting in batches until none remain and return the total number deleted.
4. **WHEN** the logger receives fields named `authorization`, `password`, `token`, `cookie` or `authHeaderValue` **THE SYSTEM SHALL** write one JSON line per entry with those values replaced by `[REDACTED]`.
5. **WHEN** `pnpm smoke` runs **THE SYSTEM SHALL** still pass with the retention job and the logger wired into `src/server/index.ts`.

**Verify**

```bash
pnpm db:up
pnpm test tests/server/retention.test.ts
pnpm test
status=0; grep -rnE '\.(skip|only)\(' tests || status=$?; test "$status" -eq 1
pnpm lint
pnpm typecheck
pnpm build
pnpm smoke
```

**Checkpoint**

```bash
git add -A && git commit -m "step 11: retencion y logging"
git tag step-11-retencion
```

---

## Epic acceptance

El epic está terminado cuando todas sus tareas están `done` **y**:

1. **WHEN** the full Vitest suite runs against `msl_test` **THE SYSTEM SHALL** exit 0 with the probe, state, scheduler, live and retention tests passing.
2. **WHEN** `pnpm smoke` starts the built server with the scheduler, event bus, retention job and logger wired in **THE SYSTEM SHALL** answer `GET /health` with 200.

```bash
pnpm db:up
pnpm typecheck && pnpm lint && pnpm test
pnpm build && pnpm smoke
```

## Pitfalls

- **Seguir redirecciones** — un 302 es `HTTP_302`; undici `request` no las sigue por defecto, no añadas un interceptor.
- **Agent global o variable de entorno TLS** — rompe el aislamiento por sistema; un Agent por opción.
- **Leer el cuerpo entero** — limita a 1 MiB; un sistema roto puede devolver megas.
- **Dos incidentes abiertos** — el índice único parcial falla la transacción; cierra antes de abrir en `switch`.
- **Refetch por cada evento SSE en pruebas** — la prueba lee el stream; no hace polling.
- **Timers sin `unref()`** — mantienen vivo el proceso de prueba y el smoke.

## Before moving on

- [ ] Todas las tareas del epic están `done` en `tasks.json` — ninguna `in_progress`.
- [ ] Pasaron todos los comandos `verify` de cada tarea, no solo el primero.
- [ ] Ningún comando `verify` se editó ni se saltó.
- [ ] **Cada tarea tiene su etiqueta `checkpoint`** — `git tag -l 'step-*'` lista `step-07-sondeo` … `step-11-retencion`.
- [ ] El gate pasa limpio desde la raíz del proyecto.
- [ ] Cada contrato "Produced" existe con la firma indicada.
- [ ] Ningún archivo fuera del subárbol fue modificado.
- [ ] `.env.example` no cambia: ya trae todas las variables de este epic.
- [ ] Un commit por tarea con el mensaje `step N: …` de su Checkpoint, seguido de su etiqueta.
