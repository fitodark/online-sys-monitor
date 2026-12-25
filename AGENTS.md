# MSL — instrucciones para agentes

MSL (Monitor de Sistemas en Línea): herramienta interna que sondea `/health` y `/ready` de otros
sistemas cada 30 s desde el servidor y muestra un panel en vivo (verde/ámbar/rojo) vía SSE.

## Comandos

| Tarea                           | Comando                                                                  |
| ------------------------------- | ------------------------------------------------------------------------ |
| Instalar                        | `pnpm install`                                                           |
| BD local (Docker, puerto 55432) | `pnpm db:up` · `pnpm db:down`                                            |
| Dev                             | `pnpm dev` — API http://localhost:3000 · SPA http://localhost:5173       |
| Build                           | `pnpm build`                                                             |
| Typecheck / Lint                | `pnpm typecheck` · `pnpm lint`                                           |
| Pruebas                         | `pnpm test` (requiere la BD local) · `pnpm test:e2e` (tras `pnpm build`) |
| Humo del build                  | `pnpm smoke`                                                             |
| Migraciones                     | `pnpm db:generate` · `pnpm db:migrate` · `pnpm db:check`                 |

**BD local, dos opciones** (usa una; `DATABASE_URL` y `DATABASE_URL_TEST` de `.env` deciden cuál):

- **Docker:** `pnpm db:up`, puerto 55432, los valores de `.env.example`.
- **PostgreSQL 18 instalado en el equipo** (p. ej. Windows, puerto 5433): sin `pnpm db:up`. Crear una vez el
  rol `msl` y las bases `msl` y `msl_test` con ese rol como dueño, apuntar ambas URLs a ese puerto y correr
  `pnpm db:migrate`. Donde se pida `pnpm db:up`, basta con que ese servicio esté corriendo.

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
