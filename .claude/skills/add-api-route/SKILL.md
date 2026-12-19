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
