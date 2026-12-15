# Kio, agente personal autónomo
Rama `main` (sin commit). Diseño: `docs/superpowers/specs/2026-12-14-kio-agente-autonomo-design.md`. ProjectOS no estaba disponible en la sesión: sin clave de issue.
Comprobaciones: vaults temporales; `npm test`, `npm run typecheck`, `npm run build:web`. Sin probar con un modelo real ni en la app de Mac.

## Specs
S1. Agente libre y autónomo: pedirle cualquier cosa sobre el espacio, que cree y organice sin frenos (caso real: base de la Biblia que falló por el límite de 5 notas y las 12 vueltas).
S2. Decisión del usuario: solo borrar pide permiso; todo lo demás directo con Deshacer.
S3. Las cuatro fases completas: actuar sin frenos, trabajos largos, iniciativa (rutinas), memoria propia visible.

## Tasks
T1 | S1-S2 | done | Sin límite de notas ni escalada de Importado; contenido que se carga solo (imágenes/HTML) sigue en propuesta; herramientas create_database, create_rows, update_notes, edit_note, replace_in_note, move_note, create_project, delete_notes; Deshacer por trabajo (`undoSession`, `POST /api/assistant/undo-job`).
T2 | S3 | done | Motor nativo 60 vueltas / 20 min con recorte de resultados antiguos; Hermes 60 turnos / 1200 s; prompt resolutivo con encargos grandes en bloque y comprobación final.
T3 | S3 | done | Rutinas en `.kioku/routines.json`, planificador por minuto (una a la vez, espera si Kio está ocupado, salta las perdidas hace > 12 h), herramientas de rutinas con guardas (no desde una rutina ni desde el móvil; Kio no quita las del usuario), API y pantalla «Rutinas».
T4 | S3 | done | Memoria visible `Kio/Memoria.md` (herramienta `remember` del daemon, inyectada en el motor nativo) y diario `Kio/Diario/AAAA-MM-DD.md` por trabajo con cambios.
T5 | — | done | Prueba real en vault temporal (2026-12-14). DeepSeek v4.1 Flash (Command Code, autorizado por el usuario): base Biblia 66 filas en 12 s; Mudanza = proyecto + 5 tareas (8 cambios) y «Deshacer todo» revierte los 8; rutina «lunes 09:00» creada; memoria en Kio/Memoria.md. qwen3.5:9b local: base y rutina bien, pero paró tras crear el proyecto y afirmó haber guardado sin llamar a remember → corregido (convert_capture con project; detector de afirmaciones en pretérito).
T7 | S2 | done | Caso real del usuario (2026-12-15): ordenar una base de la Biblia ya desordenada. Nuevas `move_notes` y `edit_database` (columnas, vistas y orden sin propuesta); renombrar solo mayúsculas funciona en discos que no las distinguen y Deshacer no pierde la nota. DeepSeek v4.1 Flash: 66 filas en orden, 6 acciones, 0 propuestas, 209 s; «Deshacer todo» recupera las 66.
T6 | — | pending | Instalar en /Applications (la 0.8.0 instalada es be53d66, sin estos cambios). Validar en la app de Mac. Búsqueda web fuera de alcance.
