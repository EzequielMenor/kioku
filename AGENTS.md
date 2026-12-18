# Kioku — notas para agentes

## Gestión de tareas

Este repositorio se gestiona en ProjectOS (servidor MCP `projectos`), proyecto **JARV**.
Antes de empezar trabajo nuevo, usa `next_work` con `project: "JARV"`. Referencia los issues por clave (JARV-12) en
commits y registra los commits como evidencia con `log_progress` / `complete_issue`.

## Reglas del proyecto

- Los datos del usuario (su bóveda de Obsidian, `~/.hermes`, `~/.config`) no se tocan: las pruebas usan vaults y `KIOKU_HOME` temporales.
- Sin instalar software global ni operaciones destructivas sin preguntar.
- TDD: `npm test` y `npm run typecheck` en verde antes de dar algo por hecho. Web: `npm run build:web`.
- Versionado: carga [kioku-releases](.agents/skills/kioku-releases/SKILL.md) al terminar un cambio de producto o preparar una entrega. Indica plataforma y versión objetivo, registra lo que llega a usuarios en `CHANGELOG.md` y prepara los números antes de distribuir.
- Diseño: `docs/design/` (spec del asistente en `07-assistant-spec.md`, decisiones D-xx en `02-TRD-architecture.md`); validación en `docs/validation.md`.
- Apariencias de Kio (iconos animados): antes de crear o cambiar una, sigue `docs/kio-appearances.md`. Cada diseño es un PNG de 256 × 256 en `web/icons/kio/<id>.png` más su entrada en `src/assistant/kio-appearances.json`. La animación la genera el código; no se dibujan fotogramas.
- Si el MCP projectos no está disponible, se puede empezar trabajo local sin next_work. Registra el avance en odd/tasks/ y no inventes claves de issues ni registros de ProjectOS.

<!-- agentes-dev: inicio -->
Trabaja en el worktree de la tarea y conserva los cambios que ya encuentres.
Resuelve directamente las tareas pequeñas. Delega solo una parte independiente cuando el contexto o el tiempo lo justifiquen.
Antes de terminar, revisa el diff y ejecuta las comprobaciones del proyecto que correspondan. Al entregar, indica el resultado real y lo pendiente.
Solicita autorización antes de publicar, destruir datos o ampliar el ámbito de trabajo. Mantén las credenciales fuera del código, los logs y la memoria.

Cualquier agente (Claude Code, Codex, Antigravity, Command Code, Pi u OpenCode) puede trabajar aquí según la tarea y sus capacidades. Puedes cambiar de agente sin cambiar el worktree ni las reglas del proyecto.

Si una decisión previa es relevante, usa el servidor local `engram-compartido`. Confirma el proyecto con `mem_current_project` y busca con su ID explícito. Abre únicamente las observaciones que necesites.
Guarda solo decisiones duraderas, causas confirmadas y descubrimientos con evidencia. Reutiliza una clave temática estable. Si un proyecto nuevo aún no tiene recuerdos y Engram rechaza su nombre explícito, confirma primero el ID devuelto, omite `project` y `session_id` en la primera escritura y verifica después por el ID explícito.
<!-- agentes-dev: fin -->
