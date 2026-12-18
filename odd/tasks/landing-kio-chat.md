# Portada nueva: grafo vivo + conversación con Kio

- **Objetivo:** sustituir la portada larga por algo claro y animado: cabecera con grafo interactivo y Kio, y una
  conversación con Kio (solo botones de respuesta) que explica e instala en Mac, iPhone y Linux.
- **Seguimiento:** `next_work` con `project: JARV` responde «Proyecto JARV no encontrado»; sin clave de issue.
- **Hecho:** `web/src/landing.tsx`, `web/src/landing-chat.ts` (guion y estado puro `chatStep`), `web/src/landing.css`
  (estilos de la portada fuera de `app.css`), pruebas en `test/landing-chat.test.ts`, `test/landing-iphone.test.ts`,
  `test/demo-publication.test.ts` y `test/landing-browser.test.ts`; `CHANGELOG.md`.
- **Fuera de la portada:** novedades largas, Kioku Cloud e instalación desde código (siguen en el README).
- **Ojo:** la clase `.kio` es el compañero flotante (`companion.css`, `position: fixed`); la portada usa prefijo `lp-`.
- **Verificación:** `npm run typecheck`, `npm run build:web`, `npm test` (1125 ok, 0 fallos, 53 omitidas) y revisión
  manual en el panel del navegador (escritorio y móvil, claro y oscuro). `landing-browser.test.ts` se omite en
  este Mac por no haber Chromium.
- **Versión objetivo:** web/escritorio dentro de la entrega `0.9.0` en preparación; iPhone no cambia.
