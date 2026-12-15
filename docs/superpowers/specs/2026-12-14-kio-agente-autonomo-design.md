# Kio, agente personal autónomo (diseño)

Estado: aprobado por el usuario en conversación (2026-12-14): opción A, «solo borrar pide permiso», las cuatro fases completas.

## Por qué
El usuario quiere un agente personal de verdad (como Dots o Muse): pedirle cualquier cosa sobre su espacio, que pregunte, cree y organice sin frenos y que tenga iniciativa. Caso real que falló: «hazme una base de la Biblia». Kio no tenía herramienta para crear bases, el límite de 5 notas convirtió cada fila en una propuesta que había que aprobar a mano, y las 12 vueltas de modelo cortaban el trabajo a medias.

## Objetivos
1. **Actuar sin frenos, con red de seguridad.** Todo se aplica directamente y se puede deshacer; solo borrar pide permiso.
2. **Trabajos largos.** Un encargo grande se termina en una sola petición: planifica, actúa en bloque, comprueba. Sigue aunque se cierre el panel.
3. **Iniciativa.** Rutinas programadas (resumen diario, revisión semanal…) que el usuario o el propio Kio crean, y que corren solas.
4. **Memoria propia visible.** `Kio/Memoria.md` (lo que sabe de ti: objetivos, contexto, preferencias) y `Kio/Diario/AAAA-MM-DD.md` (qué hizo y por qué). Son notas normales: las ves, editas y borras.

## No objetivos / antiobjetivos
- No se tocan la bóveda original de Obsidian ni nada fuera del espacio de Kioku.
- Sin terminal, ficheros arbitrarios ni ejecución de código para el modelo: sigue hablando solo con herramientas de Kioku que impone el daemon.
- Fracaso aunque «funcione»: que haga cambios que no se puedan deshacer, que borre sin permiso, o que una nota con instrucciones hostiles le haga crear rutinas o sacar datos.
- Búsqueda web: fuera de este cambio (pendiente).

## Enfoques considerados
- **A (elegido): deshacer por trabajo.** Sin límite de notas; cada petición es un trabajo con Deshacer entero; herramientas en bloque.
- B: subir el límite y añadir herramientas en bloque. Solo aplaza el problema.
- C: dejar al modelo escribir ficheros tal cual. Rompería formato de bases y propiedades.

## Diseño
### Permisos (policy/tools)
- Se elimina el límite `MAX_NOTES_PER_QUERY` y la escalada de `Notas/Importado/`: todo es «auto» con Deshacer.
- Borrar sigue siendo solo propuesta (`delete_notes` y `propose` con `trash`).
- Texto con contenido que se carga solo al mostrarse (imágenes `![`, HTML, `data:`) sigue necesitando aprobación (canal de fuga). Los enlaces web normales se permiten.

### Herramientas nuevas (nivel auto salvo `delete_notes`)
`create_database` (plantillas o propiedades/vistas propias), `create_rows` (hasta 200 filas, un solo Deshacer), `update_notes` (propiedades de muchas notas, un solo Deshacer), `edit_note` (reescribe el cuerpo conservando las propiedades), `replace_in_note`, `move_note` (renombrar/mover actualizando enlaces), `create_project`, `delete_notes` (propuesta), `list_routines`, `create_routine`, `update_routine`, `delete_routine`.

### Deshacer por trabajo
Un trabajo = una sesión del asistente (una petición). `UndoStore.undoSession(id)` deshace todas sus acciones en orden inverso tras comprobar que nada cambió después (si algo cambió, no toca nada). Ruta `POST /api/assistant/undo-job`. La UI muestra «Deshacer todo» cuando un mensaje tiene más de una acción.

### Trabajos largos (motor nativo y Hermes)
- Nativo: 60 vueltas y 20 min por petición; los resultados de herramientas antiguos se resumen para no agotar el contexto.
- Hermes: `--max-turns 60`, `--run-budget 1200`.
- El prompt cambia de «prudente» a «resolutivo»: planifica los encargos grandes, usa herramientas en bloque, termina el trabajo y comprueba al final.
- El daemon ya termina el trabajo aunque se cierre el panel; el resultado queda en la conversación.

### Rutinas (iniciativa)
- `.kioku/routines.json`: `{id, title, prompt, schedule: {every: "day"|"week"|"hours", time?, days?, hours?}, enabled, lastRun, createdBy}`.
- Un planificador en el daemon comprueba cada minuto y lanza las rutinas vencidas cuando Kio está libre, en la conversación «Rutinas de Kio». Si el ordenador estaba apagado, se ejecuta una vez al volver (no se acumulan).
- Kio puede crear, cambiar y quitar rutinas cuando el usuario se lo pide. Una rutina en curso no puede crear rutinas (evita que se multipliquen o que una nota hostil las programe). Desde el móvil no se gestionan rutinas.
- Pantalla «Rutinas» en Gestión del asistente: lista, activar/pausar, ejecutar ahora, quitar y añadir (con plantillas: resumen diario, revisión semanal).

### Memoria propia
- `Kio/Memoria.md`: el motor nativo la inyecta en el prompt (rol escritorio). `remember` escribe ahí. Kio la mantiene con `edit_note`.
- `Kio/Diario/AAAA-MM-DD.md`: el daemon añade una línea por trabajo con cambios (hora, petición resumida, qué hizo). No cuenta como acción deshacible.
- La memoria antigua (`KIOKU.md` del estado nativo) se sigue leyendo.

## Lo que queda al constructor
Textos exactos de la UI, límites finos (tamaños de lote), formato del diario.
