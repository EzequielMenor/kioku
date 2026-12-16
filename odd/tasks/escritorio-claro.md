# Escritorio claro, con las ideas del iPhone

ProjectOS respondió «Proyecto JARV no encontrado» en esta sesión. Avance registrado en el repositorio.

- Objetivo: que el escritorio (web y ventana de la app de Mac) sea tan intuitivo como el iPhone, más completo y sin ruido.
- Piezas nuevas en `web/src`: `desktop.css` (solo ≥ 721 px), `item-panel.tsx` (ficha lateral), `row-menu.tsx` (menú «⋯»), `task-groups.ts`, `item-preview.ts`, `kio-draft.ts`, `icons.tsx`.
- La ficha relee la nota antes de cada guardado y envía solo el campo cambiado, de uno en uno.
- `openItem` es `undefined` en el móvil y en ventanas de menos de 721 px: allí se conservan el formulario y el enlace a la nota.
- `container-type` se aplica a la página de Hoy y no a `main`: en WebKit podría atrapar a los diálogos `position: fixed`.
- Pruebas: `test/desktop-ui.test.ts`; actualizadas `task-form.test.ts` y `priority-ui.test.ts`.
- Instalado en `/Applications/Kioku.app` desde el commit 3b97fb6 (construcción local con `scripts/build-macos-native.sh`): daemon en marcha y `app.js`/`app.css` servidos idénticos a los del repo. Sin push.
