# App Flow

Flujos principales, con el resultado observable que verificamos en pruebas.

## F1 — Captura rápida (resuelve fricción de captura y P2)
1. Pulsa **Captura rápida**, `c` en el espacio de trabajo o abre `kioku quick`.
2. Escribe «Tengo dentista el jueves de 17 a 18» o «Pasa la cita del jueves al viernes». Kio recibe el texto tal cual en un turno de captura y consulta el contexto antes de crear o cambiar datos.
3. La respuesta indica el resultado. Si falta información, continúa la conversación. Puedes revisar y deshacer los cambios en Actividad.
4. Si el asistente no puede empezar, se guarda una captura literal en **Sin organizar**. Durante el foco queda aparcada. Sin red en el móvil, la cola conserva la intención y el identificador de operación. Un fallo después de empezar no reenvía automáticamente la petición.
5. Para escribir una nota directamente: **Notas → Nueva nota**. El texto se autoguarda sin pasar por Kio. Las vistas de tareas, proyectos, calendario y bases son de consulta.

## F2 — Empezar el día (P1)
1. Abrir Kioku → **Hoy**.
2. Arriba: *"Empieza por: «Tarea» — vence hoy · en curso"* (+ botón **Empezar foco**). Debajo, 2 alternativas, colapsadas por defecto.
3. Debajo: tarjetas "Retomar" de proyectos activos (máx. 3, por impulso).
4. Lateral: Bandeja (n sin procesar) y Propuestas pendientes.
5. `Enter` sobre la sugerencia → F3.

## F3 — Sesión de foco (P2)
1. `Empezar foco` (o `>foco <tarea>`) registra `focus.start`. Aparece una **barra de foco** persistente: tarea, proyecto, cronómetro.
2. Mientras dure: Quick sigue capturando (F1, parking lot). Abrir notas ajenas al proyecto en foco muestra un aviso discreto (una línea, descartable, sin sonido).
3. `Terminar foco`: pregunta una línea opcional **"¿Dónde lo dejas?"** → se añade a `## Bitácora` del proyecto y evento `checkpoint`. Ofrece marcar la tarea como hecha / seguir.
4. Las capturas del parking lot pasan a la Bandeja visible.

## F4 — Retomar (P3)
1. Abrir un proyecto (o ver su tarjeta en Hoy) → **ResumeCard**:
   *"Hace 3 días. Lo dejaste en: «falta cablear el watcher». Decisiones: …. Falta: 3 tareas. Tocaste: nota A, nota B."*
2. Cada elemento es un enlace. Botón **Continuar** inicia foco en la primera tarea abierta.
3. Es 100 % determinista (ver `05-data-model.md §Retomar`). Un proveedor de IA puede ofrecer reescritura en prosa como *propuesta de texto*, nunca reemplaza los datos.

## F5 — Buscar y navegar
- `Ctrl+K` en Workspace / modo búsqueda de Quick. Resultados mezclados: título (difuso, prioridad) y contenido (FTS5 con fragmento resaltado). `Enter` abre; `Ctrl+Enter` abre en panel lateral (v2).
- En una nota: panel **Backlinks** (menciones enlazadas) y *menciones sin enlazar* (búsqueda FTS del título).

## F6 — Procesar la Bandeja (la organización no debe ser trabajo)
1. El organizador espera a que Kio esté libre y la captura haya reposado.
2. Kio clasifica el contenido y conserva el original. Si no puede procesarlo, sigue visible en **Sin organizar**.
3. Los cambios se revisan desde **Actividad** y se pueden deshacer.

## F7 — Propuestas de IA
Los borrados y el contenido de carga automática requieren una propuesta. Revisa las operaciones y decide si aplicarlas o rechazarlas.

## F8 — Importar / Exportar
- `kioku import-obsidian <ruta>`: **solo lectura** del origen; copia `.md` y adjuntos a `Notas/Importado/`, informa de enlaces rotos. Dry-run por defecto; requiere `--yes`.
- `kioku export <destino.zip>` y `kioku restore <zip>` (restaura a carpeta vacía; nunca sobrescribe).

## Estados de error relevantes
| Situación | Comportamiento |
|---|---|
| Archivo cambiado fuera de Kioku durante edición | Conflicto: se muestra diff y se elige; no se sobrescribe |
| Frontmatter YAML inválido | La nota se indexa como texto, se marca `⚠`, no se reescribe el frontmatter |
| Índice corrupto/ausente | Reconstrucción automática en segundo plano; la app sigue funcionando leyendo disco |
| Puerto ocupado | Siguiente puerto libre; se escribe en `.kioku/runtime.json` |
| IA no disponible | Todo lo demás funciona; se omite la sugerencia en prosa |
