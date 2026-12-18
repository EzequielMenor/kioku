# Progreso de Kio en el iPhone

- **Objetivo:** iPhone `0.2.0` y Mac/servidor `0.9.0` (versiones previstas). Actualizar primero el Mac para ver la última actividad sin que se pierda al volver al modelo. El iPhone nuevo sigue funcionando con un servidor anterior y muestra el tiempo de espera.
- **Seguimiento local:** `next_work` con `project: JARV` respondió «Proyecto JARV no encontrado».
- **Entregado localmente:** fase real y último paso de Kio en el chat, con tiempo transcurrido; Hermes distingue cola, arranque y espera. La recepción de una fase nueva no borra el último paso aunque los dos eventos lleguen juntos.
- **Verificación:** iOS, 391 pruebas en simulador; Node, 1115 aprobadas y 53 omitidas; `npm run typecheck`, `npm run build:web` y `npm run release:check` correctos.
- **Pendiente de probar en un iPhone real:** pedir a Kio que busque una nota con una bóveda de prueba y comprobar el paso visible mientras llega la respuesta.
- **TestFlight:** disponible en iPhone `0.2.0 (1)` (estado `VALID`, grupo **Kioku interno**).

## Mejoras siguientes, una a una

1. [**Captura rápida**](iphone-quick-capture.md): implementada en local.
2. [**Grafo de notas en el iPhone**](iphone-note-graph.md).
3. [**Organización de notas en el iPhone**](iphone-note-filters.md): carpetas y etiquetas combinables en «Tus notas».
