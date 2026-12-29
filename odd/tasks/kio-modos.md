# Modos de permiso de Kio

- **Objetivo:** que el usuario elija cuánto pregunta Kio antes de cambiar algo (comentario de TestFlight del 2026-12-29).
- **Estado:** hecho y probado el 2026-12-29 (servidor, web y iOS). Falta ver el selector de iOS en pantalla, el commit y la entrega.
- **Versión objetivo:** escritorio `0.16.0`, iOS `0.8.0` (primero el Mac).

## Modos
| Modo | Lo que le pides | Si no está claro | Borrar |
|---|---|---|---|
| Preguntar | Siempre enseña un borrador | Pregunta | Pide permiso |
| Auto (por defecto) | Lo hace, también si son varios cambios | Pregunta una vez | Pide permiso |
| Permisos completos | Lo hace | Decide él y lo cuenta | A la papelera, con Deshacer |

En todos: Deshacer; una pregunta no cambia nada; las carpetas privadas siguen cerradas al móvil; lo que venga de una web o un adjunto pide permiso.

## Tareas
1. **Servidor:** guardar el modo, aplicarlo en `conversationWriteMode` (`src/server/server.ts`) y en `writeDef` y el borrado (`src/assistant/tools.ts`). El modo lo impone el servidor; las instrucciones de `engine.ts` solo lo acompañan. Comprobar: pruebas por modo en escritorio y móvil, incluidas privacidad y contenido externo.
2. **Web y Mac:** selector junto al cuadro del chat. Comprobar: `build:web`, tipos y verlo en pantalla.
3. **iPhone y iPad:** el mismo selector; con un Mac antiguo no aparece. Comprobar: pruebas en ambos simuladores y verlo en pantalla.

## Decidido por el usuario
- «Permisos completos» manda notas a la papelera sin preguntar, con Deshacer.
- El modo inicial es Auto. Cada dispositivo guarda el suyo.
- El chat flotante nativo del Mac no tiene selector: usa el modo del ordenador.
