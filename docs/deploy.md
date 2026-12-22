# Despliegue del MSL en Ubuntu

Guía para instalar y actualizar el MSL (Monitor de Sistemas en Línea) en el servidor Ubuntu de la
organización. El MSL corre como **un solo contenedor** detrás del Nginx existente y usa un
PostgreSQL 18 en un servidor aparte.

> Regla fija: una sola instancia. Nunca réplicas, cluster ni PM2: el planificador de sondeos y el
> canal de eventos en vivo (SSE) viven en la memoria del proceso.

## 1. Requisitos del servidor

- Ubuntu con **Docker Engine** y el **plugin de Compose** (`docker compose version` responde).
- **Nginx** ya instalado (el que usa la organización como proxy).
- Acceso de red desde el servidor al PostgreSQL 18 y a los sistemas que se van a vigilar.
- El repositorio clonado en el servidor, por ejemplo en `/opt/msl`, en el tag a desplegar.

## 2. Base de datos (una sola vez, la ejecuta el DBA)

1. Abrir `docs/db/provision.sql` y sustituir la contraseña literal `CAMBIAR_EN_EL_SERVIDOR` por
   una contraseña fuerte. No commitear el archivo con la contraseña real.
2. Ejecutarlo como superusuario en el servidor de PostgreSQL:

   ```bash
   psql -U postgres -f docs/db/provision.sql
   ```

   Crea el rol `msl_app`, la base `msl` y el esquema `msl`, y fija el `search_path`. No hace falta
   ninguna extensión: PostgreSQL 18 trae `gen_random_uuid()`.

## 3. Archivo `.env` de producción

En la raíz del repositorio del servidor, crear `.env` a partir de `.env.example` con valores de
producción. **`.env` nunca se commitea.**

| Variable                                                  | Valor en producción                                               |
| --------------------------------------------------------- | ----------------------------------------------------------------- |
| `NODE_ENV`                                                | `production`                                                      |
| `HOST` / `PORT`                                           | `0.0.0.0` / `3000` (Compose los fija igual dentro del contenedor) |
| `GIT_COMMIT`                                              | `$(git rev-parse --short HEAD)` del tag desplegado                |
| `DATABASE_URL`                                            | `postgres://msl_app:<contraseña>@<servidor-postgres>:5432/msl`    |
| `JWT_SECRET`                                              | salida de `openssl rand -base64 48`                               |
| `SESSION_TTL_HOURS`                                       | `12` (o lo que decida el equipo)                                  |
| `COOKIE_SECURE`                                           | `true` (detrás de HTTPS)                                          |
| `TRUST_PROXY`                                             | `true` (Nginx agrega `X-Forwarded-For`)                           |
| `MSL_ENCRYPTION_KEY`                                      | salida de `openssl rand -base64 32` (respaldarla, ver abajo)      |
| `PROBE_TICK_MS`, `PROBE_CONCURRENCY`, `FAILURE_THRESHOLD` | `1000`, `10`, `3`                                                 |
| `CHECK_RETENTION_DAYS`, `INCIDENT_RETENTION_DAYS`         | `7`, `90`                                                         |
| `LOG_LEVEL`                                               | `info`                                                            |
| `MSL_HOST_PORT`                                           | `3000` (puerto de loopback del host; ver la nota de Nginx)        |

`DATABASE_URL_TEST` y `MSL_NEW_USER_PASSWORD` no van en el `.env` de producción.

Respalda `MSL_ENCRYPTION_KEY` fuera del servidor: sin ella no se pueden leer los encabezados de
autorización ya guardados y habría que volver a capturarlos en cada sistema.

Para fijar el commit:

```bash
sed -i "s/^GIT_COMMIT=.*/GIT_COMMIT=$(git rev-parse --short HEAD)/" .env
```

## 4. Primer despliegue

```bash
cd /opt/msl

# 1. Construir la imagen.
docker compose -f docker-compose.prod.yml build

# 2. Migrar la base de datos. Es un paso explícito: el servidor NO migra al arrancar.
docker compose -f docker-compose.prod.yml run --rm msl node dist/server/migrate.js

# 3. Arrancar el servicio.
docker compose -f docker-compose.prod.yml up -d

# 4. Crear el primer administrador (la contraseña solo vive en la línea de comando).
MSL_NEW_USER_PASSWORD='<contraseña-fuerte>' \
  docker compose -f docker-compose.prod.yml run --rm -e MSL_NEW_USER_PASSWORD \
  msl node dist/server/cli/user-create.js --username admin --role admin
```

Usuarios adicionales: el mismo comando con `--role viewer` para solo lectura. Para desactivar uno:
`docker compose -f docker-compose.prod.yml run --rm msl node dist/server/cli/user-disable.js --username <nombre>`.

## 5. Nginx

1. Copiar la configuración y activarla:

   ```bash
   sudo cp deploy/nginx/msl.conf /etc/nginx/sites-available/msl.conf
   sudo ln -s /etc/nginx/sites-available/msl.conf /etc/nginx/sites-enabled/msl.conf
   sudo nginx -t
   sudo systemctl reload nginx
   ```

2. Completar el bloque `listen 443 ssl` comentado en `msl.conf` con el certificado de la
   organización. `COOKIE_SECURE=true` exige servir el MSL por HTTPS.

> **Nota sobre `MSL_HOST_PORT`:** Nginx no lee variables de entorno. Si cambias `MSL_HOST_PORT`
> en `.env`, edita también el `upstream msl` de `deploy/nginx/msl.conf` al mismo puerto
> (`server 127.0.0.1:<puerto>;`), luego `nginx -t` y `systemctl reload nginx`.

La ruta `/api/events` (SSE) ya va sin buffer y con `proxy_read_timeout 1h`; no quitar esas líneas
o el panel dejará de actualizarse en vivo.

## 6. Comprobación

```bash
(set -a; . ./.env; set +a; curl -s "http://127.0.0.1:${MSL_HOST_PORT:-3000}/ready")
```

Debe responder con `"status":"ok"`. `/health` responde aunque la base no esté disponible; `/ready`
comprueba la base y el planificador. Después, entrar a `https://msl.internal` con el admin.

Logs (una línea JSON por evento, sin secretos):

```bash
docker compose -f docker-compose.prod.yml logs -f msl
```

## 7. Vigilar al propio MSL

- Registrar el propio MSL como sistema desde la administración (health
  `http://127.0.0.1:3000/health`, ready `http://127.0.0.1:3000/ready`).
- Para detectar la caída del MSL mismo, agregar `https://msl.internal/health` al verificador externo
  que ya use la organización. Como mínimo, la `HEALTHCHECK` de la imagen y
  `restart: unless-stopped` reinician el contenedor si deja de responder.

## 8. Actualización

```bash
cd /opt/msl
git fetch --tags && git checkout <nuevo-tag>
sed -i "s/^GIT_COMMIT=.*/GIT_COMMIT=$(git rev-parse --short HEAD)/" .env

# Construir con la etiqueta del tag para poder volver atrás.
MSL_IMAGE_TAG=<nuevo-tag> docker compose -f docker-compose.prod.yml build
MSL_IMAGE_TAG=<nuevo-tag> docker compose -f docker-compose.prod.yml run --rm msl node dist/server/migrate.js
MSL_IMAGE_TAG=<nuevo-tag> docker compose -f docker-compose.prod.yml up -d
(set -a; . ./.env; set +a; curl -s "http://127.0.0.1:${MSL_HOST_PORT:-3000}/ready")
```

No combines una migración destructiva con el código que deja de usar esa columna en el mismo
despliegue: primero el código, después la migración.

## 9. Rollback

Las imágenes anteriores quedan con su etiqueta (`docker image ls msl`). Para volver a la anterior:

```bash
git checkout <tag-anterior>
sed -i "s/^GIT_COMMIT=.*/GIT_COMMIT=$(git rev-parse --short HEAD)/" .env
MSL_IMAGE_TAG=<tag-anterior> docker compose -f docker-compose.prod.yml up -d
(set -a; . ./.env; set +a; curl -s "http://127.0.0.1:${MSL_HOST_PORT:-3000}/ready")
```

Las migraciones solo avanzan: el rollback vuelve el código, no el esquema. Por eso cada migración
debe ser compatible con la versión anterior del código.
