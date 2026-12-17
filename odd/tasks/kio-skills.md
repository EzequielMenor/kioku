# Skills de Kio

Solicitud: dar skills al agente para que haga mejor las cosas. `next_work` devolvió «Proyecto JARV no encontrado». Trabajo local sobre `main`, sin tocar código.

- Diseño escrito el 2026-12-17 en `docs/superpowers/specs/2026-12-17-kio-skills-design.md`: skills como ficheros Markdown en `.kioku/skills/`, índice de una línea en el prompt, una herramienta `skill_view`, sin escritura por parte de Kio.
- Medido ese día: prompt fijo de Kio ≈ 2.200 tokens + catálogo de 48 herramientas ≈ 4.400 tokens en cada vuelta. El motor nativo no tiene skills; Hermes solo trae las suyas genéricas.
- Pendiente: recorrer el anexo entero puntuando cómo lo hace Kio hoy (bien / a medias / mal / no puede), decidir las cuatro preguntas abiertas y autorizar el modelo para la evaluación con bóveda temporal.
- El motivo del usuario no es corregir fallos (Kio no se ha probado a fondo) sino asegurar cobertura: una skill por cada área en la que actúa, con el detalle que haga falta, y una lista que además sirve al cambiar de modelo.
- Evaluación corrida el 2026-12-17 con `scripts/eval-kio.mjs` (bóveda temporal, 28 encargos) y `deepseek/deepseek-v4.1-flash` por `commandcode`: 9 encargos antes del 429, 19 restantes tras reiniciar cuota. 28/28 medidos. Prompt fijo real: 8.370 tokens en el primer turno; ~1,15 M tokens de entrada en total. Tabla por grupo y palancas de contexto en el diseño.
- Se vio bien en todos los grupos (agenda, bases, bandeja, notas, proyectos, memoria, rutinas, límites, hilo, captura, ordenado). El gasto se concentra en tareas de varios pasos: revisión del espacio (173k tok), ordenado de 4 capturas (146–186k), crear proyecto (137k), captura corta (69,5k).
- Limitación: todos los casos web compartieron la conversación por defecto; para comparar antes/después conviene conversación propia por caso salvo el grupo hilo.
- Fase 2 hecha el 2026-12-17: 28 encargos comparados. Total entrada 1.146.300 → 825.0k (−28%), salida 25.812 → 17.076 (−34%), tiempo 775 → 562 s (−27%), vueltas 106 → 91. Mejoran bandeja (−42%), proyectos (−51%), ordenado (−59%), límites (−37%), memoria (−30% tras ajustar el prompt), captura (−10%), rutinas (−10%), base (−3%), hilo; agenda y bases suben algo por las comprobaciones extra.
- Decisiones: skills solo en ficheros de la bóveda (sin pantalla por ahora); se apagó el toolset `skills` de Hermes (`["clarify","memory"]`); Kio no propone ni escribe skills; evaluación con deepseek/deepseek-v4.1-flash por commandcode. Prompt añade que no cree notas para lo que solo se contesta en el chat.
