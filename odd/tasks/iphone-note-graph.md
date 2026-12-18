# Grafo de notas en el iPhone

- **Objetivo:** iPhone `0.2.0` (previsto). El grafo es una función nueva en la misma entrega que las correcciones de chat y captura. Reutiliza el grafo móvil del Mac; este cambio no requiere actualizar el servidor.
- **Seguimiento local:** `next_work` con `project: JARV` respondió «Proyecto JARV no encontrado».
- **Entregado localmente:** Notas → Explorar → Grafo, con encuadre, zoom, selección y apertura de notas. Alternativa en lista para VoiceOver y opción de incluir notas sin enlaces. El grafo lee hasta 120 notas y recursos visibles para el iPhone y no se conserva sin conexión.
- **Verificación:** 384 pruebas de iOS en simulador y 1116 de Node aprobadas (53 omitidas), `npm run typecheck`, `npm run release:check` y `git diff --check`. Las pruebas cubren la URL autenticada sin caché, los enlaces que sobreviven al filtrado, la privacidad del grafo servido al iPhone y volver al grafo desde una nota.
- **Vista en simulador:** grafo de doce notas y recursos ficticios, con círculos, rombos, etiquetas y controles de zoom. Se revisó sin conectar la app al Mac.
- **Validación final:** abrir el grafo en un iPhone con una bóveda temporal, pellizcar y desplazar, abrir una nota y regresar al mismo encuadre. Confirmar que la lista con VoiceOver y el error sin conexión funcionan.
- **TestFlight:** disponible en iPhone `0.2.0 (1)` (estado `VALID`, grupo **Kioku interno**).
