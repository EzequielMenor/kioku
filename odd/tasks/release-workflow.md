# Versiones, instalación y actualizaciones

- **Objetivo:** preparar el escritorio para la siguiente entrega numerada (propuesta: `0.9.0`); centralizar la versión de
  iOS sin cambiar sus números hasta confirmar la build subida a TestFlight.
- **Seguimiento local:** `next_work` con `project: JARV` respondió «Proyecto JARV no encontrado».
- **Entregado localmente:** guía de instalación y publicación, regla de versionado por tarea, comprobación local de
  etiquetas y notas, versión iOS en un solo archivo y canal estable de escritorio que instala el SHA anunciado.
- **Verificación local:** `npm test` (1115 aprobadas, 53 omitidas), `npm run typecheck`, `npm run build:web` y la
  app iOS sin firma en simulador (Info.plist `0.1.0`, build `1`). No se ha consultado GitHub ni TestFlight.
- **Pendiente de distribución:** publicar la primera release de escritorio configurada como estable y confirmar el número
  de build de TestFlight antes de preparar la siguiente. No se ha asignado una etiqueta a una versión sin publicar.

## TestFlight interno · iPhone `0.2.0`

- **Subida:** `0.2.0 (1)` firmada con el equipo `7GJ4K4V62G`, subida a App Store Connect el 18 dic 2026 y en estado `VALID` en TestFlight, asignada al grupo **Kioku interno**. La versión visible y el contador están en `ios/Version.xcconfig`. No se ha concedido etiqueta porque el código de esta entrega aún no tiene commit de entrega.
- **Qué probar:** mira la actividad y el tiempo de respuesta de Kio; guarda una captura con el Mac desconectado y
  comprueba que llega una sola vez al volver; abre el grafo desde Notas → Explorar; combina una carpeta, una etiqueta y
  una búsqueda en Notas. Usa una bóveda de prueba. Para comprobar todas las mejoras, actualiza primero el Mac a
  `0.9.0`. El grafo puede probarse con un Mac anterior que ya tenga el endpoint del grafo.
- **Skill del proyecto:** `kioku-releases` se activa desde `AGENTS.md` al cerrar cambios de producto y preparar
  entregas. Reutiliza el comprobador y la guía de publicación, y distingue un push a `main` de una entrega publicada.
