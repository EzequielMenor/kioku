# Imágenes y PDF dentro de las notas (JARV-49)

Decisión **D-28** de `02-TRD-architecture.md`. Esta entrega cubre servidor, web y app de Mac; la interfaz nativa del iPhone irá después y reutilizará este contrato.

## Qué se guarda y cómo se enlaza

- Los adjuntos de notas viven en **`Adjuntos/`** en la raíz de la bóveda, con nombre legible y único (`foto.png`, `foto-2.png`…). La extensión la decide el contenido, no el nombre original.
- Los adjuntos que se pasan a Kio siguen en `.kioku/attachments/`, con su caducidad de 30 días: son otra cosa y no cambian.
- En la nota se escribe Markdown estándar con ruta relativa a la carpeta de la nota:
  `![Captura de pantalla](../Adjuntos/Captura%20de%20pantalla.png)`. Los espacios, paréntesis y caracteres reservados del destino se codifican para que lo entienda Obsidian y cualquier lector Markdown.
- También se leen:
  - rutas **desde la raíz** de la bóveda como `![](Adjuntos/x.png)` en `Notas/a.md` (se intenta primero la relativa a la nota y después la raíz, también al servir la vista previa);
  - incrustaciones de Obsidian `![[archivo.png]]`, `![[carpeta/archivo.pdf|alias]]` (se resuelven por ruta o por nombre, prefiriendo `Adjuntos/`).
- Las referencias se guardan en el índice **aunque el archivo no exista todavía** y se resuelven al comprobar (búsqueda, visibilidad, servido), así un adjunto que llega después por Obsidian o sincronización se registra sin reindexar la nota.
- Al mover una nota de carpeta se reescriben **solo los destinos relativos que existen**; las rutas desde la raíz, los destinos inexistentes y los `![[...]]` quedan byte a byte. Renombrar el archivo en la misma carpeta no cambia la ruta relativa.

## Subida y servido

- `POST /api/attachment` (cuerpo `application/octet-stream`, nombre en `x-file-name` codificado): admite **PNG, JPEG, GIF, WebP, BMP y PDF** comprobando la cabecera real del contenido. SVG, HTML y texto se rechazan con un mensaje claro; el límite es 20 MB (413 si se pasa).
- Valida la ruta: escritura atómica y exclusiva, dentro de la bóveda, sin `..`, sin segmentos ocultos y sin seguir enlaces simbólicos en `Adjuntos/` ni en sus padres. Usa un enlace duro para publicar sin pisar; si el sistema no lo admite (exFAT, algunas unidades de red) crea el archivo con apertura exclusiva (`wx`) y tampoco sobrescribe. Si el nombre está ocupado añade `-2`, `-3`…
- `GET /api/attachment?path=…` (o `?name=…` para `![[...]]`; con `&note=…` resuelve una ruta Markdown relativa o desde la raíz) exige la misma sesión y permisos que las notas. El tipo se decide por el contenido servido, con `X-Content-Type-Options: nosniff`, `Content-Security-Policy: default-src 'none'` (las imágenes llevan además `sandbox`; los PDF no, porque Chrome no los pinta en un marco aislado así), `Content-Disposition: inline` con nombre seguro y `Cache-Control: private, no-store`. Cualquier archivo que no sea una imagen admitida o PDF no se sirve (404).
- En el rol **móvil**, un adjunto solo se sirve si existe al menos una nota no privada que lo enlaza y la propia ruta del adjunto no cae en una carpeta privada de `.kioku/mobile.json`, o si lo acaba de subir ese mismo móvil (vista previa inmediata antes de guardar la nota; recuerdo de 10 minutos por credencial). Con `?name=`, la resolución se hace solo entre los adjuntos visibles para ese móvil. El service worker no guarda respuestas de `/api/attachment`.

## Papelera y huérfanos

- Al borrar una nota, se miran los adjuntos que enlaza (Markdown relativo o desde la raíz, `![[]]`) y solo se envían a la papelera los que están en `Adjuntos/` y cuyo **nombre, tal cual o codificado, no aparece en ninguna otra nota `.md` ni archivo `.canvas`** de la bóveda. Esa comprobación conservadora cubre bloques de código, `<img src>`, referencias `[id]: ruta`, `cover:` del frontmatter y canvas de Obsidian: un falso huérfano no se lleva la imagen de otra nota. Si otra nota no se puede leer, no se mueve ningún adjunto.
- La entrada de papelera de la nota guarda qué adjuntos se llevó. Restaurar **cualquier** nota (API, móvil, Papelera o «Deshacer») recupera también de la papelera los adjuntos que enlaza y faltan, aunque se los hubiera llevado otra nota distinta (caso A/B que comparten X); nunca pisa un archivo existente.
- Las entradas de adjuntos de la papelera no aparecen como entradas sueltas en la lista pública (que es solo de notas): se recuperan con su nota.
- Un adjunto fuera de `Adjuntos/` (p. ej. una imagen de una carpeta de recursos de Obsidian) nunca se mueve al borrar la nota.

## Búsqueda

- `src/core/attachment-indexer.ts` reutiliza el extractor de PDF/OCR de la app de Mac (`appExtractor`, `--extract-text`) en segundo plano y en serie, sin bloquear el arranque ni el indexado de notas. `Kioku.open` lanza la revisión en segundo plano y cede el bucle entre adjuntos; un cambio externo revisa solo las notas cambiadas.
- El resultado se cachea por **SHA-256 del contenido** en `.kioku/attachment-texts/<sha256>.txt` (también los vacíos si la extracción terminó bien), así el mismo contenido no se extrae dos veces aunque tenga otro nombre o se reinicie el índice. Si el extractor **falla** (tiempo agotado, app actualizándose), no se guarda como vacío para siempre: se reintenta en otros arranques con un límite de 3 intentos.
- El texto extraído vive en su propio FTS (`attachment_fts`), **separado del cuerpo de las notas**; se guarda una fila por adjunto con el hash actual y se resuelve al buscar qué notas lo enlazan. El extracto de un resultado que viene de un adjunto empieza por **«Adjunto:»**.
- Toda búsqueda del móvil (`/api/search`, `/api/search/filtered` y la herramienta `search` de Kio desde el móvil) filtra los adjuntos por la privacidad vigente: solo aportan texto los adjuntos que ese móvil podría abrir (ruta no privada y nota visible que los enlaza). Las sugerencias de enlaces no usan texto extraído.
- `index.db` creado por versiones anteriores se migra sin borrar el índice: se crean las tablas nuevas y se rellenan las referencias de las notas existentes al actualizar.
- Sin app de Mac o sin OCR (Linux) no hay error: el adjunto simplemente no aporta texto y la nota sigue siendo buscable por su título y cuerpo.

## Interfaz

- En el editor (web, app de Mac y PWA móvil) se puede **pegar** o **arrastrar** una imagen o PDF: se muestra «Subiendo…», al terminar se inserta el Markdown en la posición del cursor/zona de soltado y se guarda la nota. Si la persona sigue escribiendo mientras sube, la posición se sigue a través de los cambios; si movió el cursor a otro sitio, no se le mueve. Si el portapapeles trae **texto** además de imagen (Excel, Word, web), se pega el texto como siempre. Si falla la subida se muestra un error claro sin tocar lo escrito; sin conexión se avisa y no se inserta enlace roto. Si se cambia de nota durante la subida, se avisa en qué ruta de `Adjuntos/` quedó el archivo.
- La vista de lectura muestra imágenes con su texto alternativo y un bloque con visor para PDF (el iframe usa la respuesta sin `sandbox` y se comprueba con captura real). El editor muestra vista previa del widget cuando el cursor no está en esa línea; para PDF es una ficha con nombre y enlace, sin visor incrustado.
- Todo se sirve por la API con la sesión actual, también en el navegador móvil; la vista previa del adjunto recién subido en móvil se ve antes y después de guardar la nota.

## Rutas de notas que pasan por este código

- **Borrar**: `Kioku.deleteNote` (API `/api/note/delete`, `MobileOperations` borrado móvil, aplicaciones de propuestas `trash`, calendario y series de tareas) usa `trashNoteWithOrphans`; `restoreSnapshot` al deshacer una nota creada también. Los adjuntos huérfanos van con la nota y se recuperan al restaurar.
- **Mover o renombrar**: `Kioku.renameNote` (API `/api/note/rename`, `move_note` y `move_notes` de Kio, `applyMove`), `runOp("move")` de propuestas y `convertCapture`/`planCaptureConversion` (organizador y Kio convierten capturas) reescriben solo rutas relativas existentes con el resolvedor de la bóveda.
- **Restaurar**: `Kioku.restoreNote` (API, papelera del móvil, Papelera) y `restoreSnapshot` (Deshacer de propuestas/Kio) recuperan adjuntos enlazados que falten de la papelera, además de las dependencias guardadas al borrar.
- **Carpetas**: no hay una operación propia de renombrar carpetas en Kioku; mover una carpeta desde Finder/Obsidian no pasa por esta reescritura (Obsidian actualiza sus enlaces al mover dentro de la app).

## Límites y pendientes

- El iPhone nativo (app iOS) no se tocó en esta entrega; la PWA web ya funciona en móvil.
- No se aceptan SVG (ni se ejecuta nunca), HEIC/AVIF ni HTML. Se admiten PNG, JPEG, GIF, WebP, BMP y PDF.
- El visor de PDF dentro de la nota depende del visor nativo del navegador; siempre queda el enlace directo al archivo servido.
- Los adjuntos no se descargan para lectura sin conexión; sin red la imagen no se muestra, aunque el texto de la nota esté en la réplica.
- Renombrar una carpeta entera fuera de Kioku (Finder/Obsidian) no pasa por la reescritura de este código; Obsidian actualiza sus enlaces al mover dentro de la app.
