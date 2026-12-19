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
