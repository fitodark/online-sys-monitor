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
