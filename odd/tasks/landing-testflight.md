# Portada actualizada con iPhone y TestFlight

- **Objetivo:** actualizar la landing con las novedades (Kio Clásico 3D, apps nativas de Mac e iPhone, Captura rápida,
  sin conexión, editor de notas, bases/calendario/grafo, privacidad) y añadir un bloque de iPhone con TestFlight.
- **Seguimiento:** `next_work` con `project: JARV` sigue respondiendo «Proyecto JARV no encontrado».
- **Hecho:** `web/src/landing.tsx`, `web/src/landing-links.ts`, `web/src/app.css`, `test/landing-iphone.test.ts`,
  `test/landing-browser.test.ts`, `CHANGELOG.md` y `docs/releases.md`.
- **Enlace TestFlight:** `TESTFLIGHT_URL` en `web/src/landing-links.ts` está vacío hasta que App Store Connect
  ofrezca un Public Link de un grupo de testers externos. La portada valida el formato y, sin enlace, muestra
  «beta por invitación» sin botón roto.
- **Verificación:** `npm run typecheck`, `npm run build:web` y pruebas de portada; `npm test` completo.
- **Objetivo de versión:** cambio de web/portada incluido en la próxima entrega de escritorio `0.9.0`; iPhone no cambia.
