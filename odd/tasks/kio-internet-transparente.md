# Kio: internet, transparencia y carácter
Rama `main` (sin commit). Diseño: `docs/superpowers/specs/2026-12-16-kio-internet-transparente-design.md`. ProjectOS no está disponible en la sesión: sin clave de issue.

## Tasks
T1 | done | Daemon: pasos reales, razonamiento, uso y contexto, cambio de modelo desde el chat.
T2 | done | Internet: web_search y read_web_page con protecciones, ajustes y clave opcional.
T3 | done | Chat nuevo en Mac y web.
T4 | done | Adjuntos (texto, PDF, imágenes con OCR) y texto seleccionado.
T5 | done | Kio más vivo (mirada, gestos por actividad, reacciones, sueño).
T6 | done | Revisión independiente (T2, T4) y validación en la app real.

## Evidence
- `npm test`, `npm run typecheck`, `npm run build:web` y `swift test --package-path macos` en verde (2026-12-16).
- App compilada en carpeta temporal, con bóveda temporal: DeepSeek y Ollama buscan, crean nota con fuentes, leen un PDF y «Deshacer todo» funciona; también selección, detener y confirmar el paso de local a remoto.
- Revisión independiente: rodeos para abrir direcciones compuestas (memoria, notas, propuestas, rutinas, mayúsculas) y bloqueo del daemon con HTML hostil. Reproducidos con pruebas y corregidos.
- Instalado en el Mac del usuario el 2026-12-16 (sin la memoria de abajo). Pendiente: prueba a mano del permiso de Accesibilidad (⌥⌘K con selección) y del servicio «Preguntar a Kio».
- Memoria (paso intermedio): `remember` corrige con `replaces`, existe `forget` y hay pantalla «Lo que sabe de ti», todo sobre `Kio/Memoria.md`. Con pruebas, pero sin comprobar con modelos reales si la usa por iniciativa propia.
- Decisión del usuario (2026-12-16): la memoria no debe ser un `.md` que viaje entero en cada mensaje. Siguiente trabajo: memoria pequeña en SQLite dentro de Kioku, sin dependencias externas.
