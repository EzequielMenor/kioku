# Kio como punto de entrada

Solicitud: simplificar la creación y edición del contenido en Kioku. `next_work` devolvió «Proyecto JARV no encontrado». Trabajo local sobre `main`, base `b1ecc4a`.

- Una entrada en lenguaje natural desde el espacio de trabajo y Quick. La ausencia del modelo antes del turno permite guardar el original en «Sin organizar» sin interpretarlo como un comando.
- Tareas, proyectos, calendario y bases se consultan. Las notas mantienen su editor manual. La CLI conserva la sintaxis de automatización.
- Kio puede mover y renombrar citas o terminar bloques con la versión leída y Deshacer.
- Sugerencias opcionales en Kio → Rutinas: agenda, memoria e intereses recientes. Conversación propia, aviso genérico de escritorio, horarios y límites persistentes, sin herramientas de escritura.

Pruebas con bóvedas temporales: `test/kio-first.test.ts`, `test/assistant-calendar-tools.test.ts`, `test/native-engine.test.ts` y `test/initiative-browser.test.ts`.

- La casilla de «hecha» se mantiene en Tareas, Hoy y Proyectos (web e iPhone). La app de Mac añade «Captura rápida» (⌘N) a sus menús.

Verificado el 2026-12-17: `npm run typecheck`, `npm run build:web`, `npm test` (1127 pruebas: 1121 correctas, 6 omitidas, con Chromium 112), iOS (310 pruebas en simulador), `swift test` de macOS (50) y la app de Mac compilada contra una bóveda temporal. Sin probar: modelo real, avisos de escritorio reales e iPhone físico. Sin commit ni instalación de la app de Mac.
