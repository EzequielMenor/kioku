# Skills de Kio

Solicitud: dar skills al agente para que haga mejor las cosas. `next_work` devolvió «Proyecto JARV no encontrado». Trabajo local sobre `main`, sin tocar código.

- Diseño escrito el 2026-12-17 en `docs/superpowers/specs/2026-12-17-kio-skills-design.md`: skills como ficheros Markdown en `.kioku/skills/`, índice de una línea en el prompt, una herramienta `skill_view`, sin escritura por parte de Kio.
- Medido ese día: prompt fijo de Kio ≈ 2.200 tokens + catálogo de 48 herramientas ≈ 4.400 tokens en cada vuelta. El motor nativo no tiene skills; Hermes solo trae las suyas genéricas.
- Pendiente: recorrer el anexo entero puntuando cómo lo hace Kio hoy (bien / a medias / mal / no puede), decidir las cuatro preguntas abiertas y autorizar el modelo para la evaluación con bóveda temporal.
- El motivo del usuario no es corregir fallos (Kio no se ha probado a fondo) sino asegurar cobertura: una skill por cada área en la que actúa, con el detalle que haga falta, y una lista que además sirve al cambiar de modelo.
- Evaluación preparada y corrida en parte el 2026-12-17 con `scripts/eval-kio.mjs` (bóveda temporal, 28 encargos) y `deepseek/deepseek-v4.1-flash` por `commandcode`. 9 encargos completos; el resto devolvió 429 al agotarse la cuota de 5 h del plan. Prompt fijo real: 8.370 tokens en el primer turno. Resultados y palancas de contexto en el diseño.
- Sin medir todavía: bandeja, notas, proyectos, memoria, rutinas, límites, hilo, captura rápida y calidad del ordenado de capturas.
- Se probó y se revirtió (para no dejar pruebas en rojo): separar `organize` de `routine` en `SessionOrigin`, dar al ordenado solo sus 8 herramientas y no arrastrar historial en encargos automáticos. Queda como propuesta de la fase 1, no como cambio hecho.
