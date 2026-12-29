# Kioku para iPhone y iPad

App nativa SwiftUI (iOS 17+), la misma para iPhone e iPad; lo que aquí se dice del iPhone vale también para el iPad. Instálala y actualízala desde **TestFlight** con tu invitación. El Mac ejecuta Kioku y guarda la bóveda; el iPhone se conecta por HTTPS a través de Tailscale con permisos de móvil. **Sin conexión** puedes capturar ideas, consultar y editar notas ya abiertas con copia local. Los cambios se envían cuando vuelve la conexión.

La versión y el número de build se leen de [`Version.xcconfig`](Version.xcconfig). Consulta la [guía de entregas](../docs/releases.md#iphone-testflight) para preparar otra build.

## Cómo se conecta el usuario

1. Tailscale activo en el Mac y en el iPhone, con la misma cuenta.
2. En el Mac: Conexiones y sincronización → Añadir dispositivo (aparece un QR que dura 5 minutos).
3. En el iPhone: «Escanear código QR» (o «Pegar enlace»), poner nombre y «Conectar este dispositivo».

## Qué se puede hacer

**Tutorial rápido.** La bienvenida ofrece una tarjeta para probar Kioku con ejemplos si no hay avisos y aún no se ha decidido. El tutorial recorre captura, Bandeja, tareas y una propuesta simulada de Kio; todo vive en memoria, no se guarda ni se envía, y se borra al salir. Se puede repetir desde la bienvenida o desde **Ajustes → Ayuda → Tutorial rápido**.

Con ancho compacto (iPhone, o una ventana estrecha en el iPad) hay pestañas. Con ancho regular (un iPad a pantalla completa o amplia, y los iPhone grandes en horizontal) las mismas secciones van en una barra lateral, con **Captura rápida**, **Nueva nota**, **Ajustes y conexión** y el estado de la cola. Con teclado, ⌘1 a ⌘5 cambian de sección. Se decide solo por la clase de tamaño horizontal (`Views/WorkspaceShell.swift`). Pasar de una disposición a otra conserva la sección, lo abierto en cada una, la nota en edición, el día de Agenda y la conversación de Kio; sí vuelven al principio el desplazamiento de las listas, los filtros del grafo y las hojas abiertas desde una fila o desde Kio. Con barra lateral, Inicio no repite captura, Kio ni Ajustes, y si hay sitio reparte su contenido en dos columnas.

En ancho regular, **Notas** va en columnas (lista, con búsqueda, filtros y Explorar, y a su lado la nota): elegir una fila cambia la nota abierta, los enlaces y «atrás» navegan dentro de la columna de la nota, y la nota se **edita en esa columna**, sin hoja. Cambiar de nota no cierra la edición: al volver siguen el texto y el cursor. Al estrechar la ventana, la misma edición pasa a la hoja de siempre, y vuelve a la columna al ensanchar.

En ancho regular, **Kio puede ir al lado** de cualquier sección. «Preguntar a Kio» desde una nota (también mientras la editas) abre el panel con esa nota de referencia y el cursor en la pregunta, sin cerrar la nota; la barra lateral lo muestra y oculta (⌘⇧K) y ⌘↩ envía. El panel tiene su propia navegación, la misma que la sección y la pestaña de Kio: las fuentes se abren dentro de él. Una nota se edita en un solo sitio; si está abierta en la zona principal, la edición va allí. Con pestañas, Kio sigue en la suya.

Cada pestaña (o sección de la barra lateral) conserva su navegación:

- **Inicio** (`GET /api/today?home=1`, Mac `0.15.0` o posterior): tu día y un adelanto de mañana, lo que tengas fijado, lo que pide atención y el estado de cada sección. Fijar y quitar se hace en el ordenador. Con un Mac anterior muestra solo lo que pide atención y pide actualizarlo. Los textos se calculan en la app (`Models/HomeSummary.swift`) para que una copia de ayer hable de hoy. La rueda de ajustes muestra la conexión, los cambios pendientes y la opción de desconectar el dispositivo.
- **Notas**: abre en **Tus notas**, ordenadas por la última modificación. Con Kioku actualizado en el Mac, la lista y la búsqueda dejan fuera el diario de Kio, los documentos que exceden el límite de lectura y las filas de bases con carpeta propia. En **Explorar** están **Bandeja**, **Proyectos**, **Bases**, **En este dispositivo** y **Grafo**. Las vistas de Bases se consultan al elegir una base. El buscador consulta el Mac tras 300 ms sin escribir; en **En este dispositivo** filtra las copias disponibles por ruta, título o texto local.
- **Kio**: conversa, abre las fuentes de una respuesta y revisa o deshaz acciones móviles en Actividad. Si una respuesta hizo dos o más cambios, o uno solo que tocó varias notas, **Deshacer todo** los deshace de una vez (ver [Restaurar y deshacer](#restaurar-y-deshacer)). Cada conversación del iPhone se guarda en el Mac (con su rol y su huella de privacidad) y se puede volver a abrir desde **Conversaciones**; las del escritorio no aparecen en el iPhone. «Nueva conversación» empieza otro hilo.
- **Tareas** (`GET /api/tasks`): agrupadas como en la web móvil (En curso, Vencidas, Hoy, Próximas, Sin fecha), con prioridad, vencimiento y filtro local. En el menú `…` puedes mostrar las completadas. Con el botón `+` creas una tarea (título, vencimiento, prioridad y proyecto) y desde la ficha de cada una editas esos campos o cambias su estado entre **Por hacer**, **En curso**, **Hecha** y **Descartada**. Crear y editar necesitan conexión; los estados funcionan también sin conexión. El foco sigue solo en el Mac: esta app no permite iniciarlo ni terminarlo.
- **Agenda**: elige un día para consultar eventos, bloques y tareas con vencimiento ese día.
- **Ficha de un elemento**: tocar una fila de cualquier lista (tarea, evento, bloque, proyecto, nota, entrada de una base…) no abre la nota de golpe: abre su ficha, que dice qué es y ofrece lo que se puede hacer con ello —abrir la nota, preguntar a Kio o moverla a la papelera—.

### Restaurar y deshacer

Los permisos los decide el Mac en cada petición, con la privacidad de ese momento; la app solo enseña lo que recibe. Ambas acciones piden confirmación, necesitan conexión y no pasan por la cola.

**Papelera** (Ajustes → Papelera, `GET /api/trash`) lista lo borrado en Kioku, desde cualquier dispositivo, que este puede ver. Lo privado no aparece ni se cuenta: carpetas privadas, rutas que pasaron a serlo, actividades que cuelgan de algo privado y copias antiguas sin metadatos de su ruta original. No se guarda en la réplica.

- **Restaurar** devuelve la copia elegida a su ruta original (`POST /api/note/restore` con `id` y `hash`).
- **Destino ocupado:** no se pisa ni se renombra nada; la copia sigue en la papelera y se explica qué hacer.
- **Respuesta perdida:** repetirlo es seguro; si esa copia ya está en su sitio y sin cambios, el Mac la da por restaurada.

**Deshacer todo** (`POST /api/assistant/undo-job`) solo aparece cuando el Mac lo permite (`jobUndo`): todas las acciones del turno nacieron en una consulta de **este** dispositivo y siguen visibles. Un borrador cuenta como del dispositivo que lo confirma en el chat; lo aplicado desde Propuestas o desde el escritorio queda fuera. Nunca alcanza cambios del escritorio, de otro móvil, del ordenado automático, con recuerdos o anteriores a esta versión del Mac. Si alguna nota cambió después, o Kio sigue respondiendo, no se deshace ninguna. Repetirlo tras perder la respuesta no vuelve a tocar nada. Si vuelves a vincular el dispositivo, los turnos anteriores solo se deshacen acción por acción.

Con un Mac anterior, la papelera avisa de que hay que actualizarlo y **Deshacer todo** no aparece.

### Desde una nota

El lector muestra Markdown nativo y resume el frontmatter en «Propiedades». Usa el lápiz para editar el cuerpo. Si tienes cambios pendientes, verás la versión local con un aviso.

El editor lleva al pie, pegada al teclado, una barra de atajos: título (cicla `#`, `##`, `###`), negrita, cursiva, código, lista, casilla, cita y enlace `[[…]]`. Actúan sobre la selección y se pueden volver a pulsar para quitar la marca; con el cursor sin selección dejan las dos marcas y el cursor en medio.

**Preguntar a Kio** abre el chat con la referencia a la nota. Puedes quitarla o editar la pregunta antes de enviar. Al enviar se añade la ruta al mensaje; Kio consulta la versión del Mac, que puede diferir de una edición aún pendiente.

**Grafo** (Notas → Explorar): dibuja hasta 120 notas y recursos visibles para el iPhone, con prioridad para los que más enlaces tienen. Toca un punto para resaltar sus conexiones y abrir la nota. Puedes arrastrar, pellizcar para acercar o usar los botones de zoom. En el menú puedes incluir notas sin enlaces, incluir filas de bases con carpeta propia o cambiar a una lista; con VoiceOver se usa la lista. Las filas siguen en Bases. El filtro y el control de filas necesitan el Mac actualizado; con un servidor anterior no tienen efecto. Lee `/api/graph` del Mac emparejado y necesita conexión; el grafo no se guarda en la réplica.

**Carpetas y etiquetas** (Notas): puedes elegir una carpeta y sus subcarpetas, una etiqueta o ambas, y buscar dentro de esa selección. El Mac aplica los filtros sobre las notas visibles antes de limitar los resultados, por lo que también puedes encontrar notas antiguas. Los filtros son de consulta: no mueven archivos ni modifican etiquetas. Necesitan Kioku `0.9.0` en el Mac y conexión; las copias del iPhone conservan su buscador local.

### Conversar con Kio

- Al enviar, el texto pasa a la conversación. Puedes preparar otro mensaje mientras Kio responde. Si el Mac no está disponible antes del envío, el borrador se queda en el campo. Si falla después, **Recuperar texto** lo vuelve a poner en el campo siempre que esté vacío.
- Con el servidor actualizado, el chat muestra qué está haciendo Kio. Si el motor emite texto incremental, se ve como **respuesta en curso**. Las fuentes y las acciones aparecen con la respuesta final. Hermes sigue entregando el texto completo al terminar; las versiones anteriores del servidor también responden al final.
- Con un proveedor externo identificado, puedes permitir el envío una vez o guardar el permiso para el chat y el ordenado de tus capturas. También puedes concederlo o retirarlo en **Ajustes → Kio y Captura rápida**. El permiso guardado no se aplica a otro modelo ni proveedor. En un Mac anterior, el chat sigue ofreciendo el permiso para la sesión.
- El chat necesita que Kioku y Tailscale estén disponibles en el Mac. «Comprobar conexión» verifica el estado sin reenviar mensajes. Mientras Kio responde puedes salir de la app: el Mac termina y guarda la respuesta, y la app la recoge de la conversación (`GET /api/assistant/conversation`, por el `turn` que puso en la consulta) al volver o al recuperar la red, también si iOS la cerró. Solo lee, no reenvía. Necesita el Mac actualizado; con una versión anterior, la consulta se cancela al cortarse.
- Pegar texto en el chat le da contexto al hilo. Con Kioku `0.11.0` en el Mac, la app `0.2.0 (1)` ya puede pedir a Kio que recuerde, consulte, corrija u olvide **preferencias compartidas** entre el Mac y el iPhone, y buscar en Internet, abrir páginas públicas y citar fuentes, usando los ajustes y controles de Internet del Mac. La memoria privada, la pantalla para revisar o retirar lo compartido y la nota de memoria de versiones anteriores siguen en el Mac.

**Enlaces e imágenes en las notas.** Los enlaces externos solo se abren si son `http` o `https` (sin usuario ni contraseña en la URL); cualquier otro esquema (`javascript:`, `file:`, `data:`, `tel:`, `mailto:`, esquemas de otras apps…) se descarta y solo queda el texto. Los `[[wikilinks]]` y los enlaces relativos a un `.md` abren la nota enlazada dentro de la app. No se carga ninguna imagen ni recurso remoto: una imagen aparece como «[Imagen: texto alternativo]».

**El Kio de las pantallas (única excepción).** Kio se ve como lo elegiste en el escritorio (diseño, y forma y color del Clásico, en 3D y algo animado): la app lee `GET /api/kio-look` (solo lectura) y pinta la página estática `https://<tu Mac>.ts.net/kio-float.html` en un `WKWebView` transparente. Es lo único remoto que carga la app: solo esa página del Mac emparejado (cualquier otra navegación se cancela), sin credencial ni cookies (almacén no persistente), sin toques y solo mientras la app está activa. Los valores que llegan se validan antes de pasarlos a la página. Si no hay conexión o no carga, se ve el sello de siempre.

## Guardar y sincronizar

- **Varias ventanas en el iPad.** Todas comparten los datos de la vinculación (`Connection/SessionRegistry.swift`): una sola réplica, un solo almacén de borradores, una sola cola de envío y un solo Kio, así que la conversación y el borrador de Kio son los mismos en todas. Cada ventana guarda solo su navegación y sus listas. Cerrar una ventana no corta las demás ni el envío en marcha; desconectar o recibir un 401 retira el acceso una vez y en todas. Dos ventanas editando **la misma nota** comparten su borrador: se conserva lo último que se escribió en cualquiera de las dos.
- **Lectura sin conexión.** Cada lectura en vivo de Inicio, Tareas y las notas guarda la última respuesta (hasta 30 notas abiertas). Si el Mac no responde, se muestra esa copia con su hora. La búsqueda global, la resolución de enlaces sin destino conocido, Agenda y Bases requieren conexión.
- **Captura rápida** (en Inicio y en Tareas) se abre como hoja. **Guardar** escribe primero en el iPhone y cierra la hoja. Puedes ver lo pendiente en **Notas → Explorar → Bandeja** también sin conexión. La cola usa `POST /api/mobile/quick-capture` con `x-kioku-op` para guardar el texto una sola vez en el Mac. Kio lo organiza después, si hay un modelo local o uno externo autorizado. Si el modelo no está disponible, falla o no tiene permiso, el texto permanece en Bandeja. Si el Mac es anterior a `0.9.0`, conserva la captura en el iPhone y pulsa **Reintentar** después de actualizarlo. Las capturas que ya estaban en la cola conservan su ruta de envío anterior.
- **Nueva nota**, al pie de Notas, es un alta manual de notas. Solo necesita un título; el texto es opcional. **Nueva tarea**, en Tareas (o en la lista vacía), crea una tarea con vencimiento, prioridad y proyecto opcionales; desde la ficha de una tarea se editan su título, vencimiento, prioridad y proyecto. También se editan a mano los recursos y el diario; proyectos y citas se consultan.
- **Crear una nota o una tarea** requiere conexión. Si el Mac no confirma el resultado, comprueba si ya existe antes de reintentar. No pasa por la cola. En concreto, **crear o editar una tarea** usa `POST /api/task/create` o `POST /api/task/update` con el `hash` de la versión leída; si la tarea cambió en el Mac (409) nunca se sobrescribe y se pide recargarla. Si se pierde la confirmación, el formulario pide comprobar la lista o la tarea antes de permitir otro intento: no se reintenta a ciegas para no duplicar el alta ni pisar cambios. El formulario avisa de que necesita conexión y el botón de guardar queda desactivado sin ella.
- **Cambiar el estado de una tarea.** La casilla de las filas de Tareas marca «hecha» o «por hacer», y la ficha de una tarea permite elegir **por hacer**, **en curso**, **hecha** o **descartada**, también sin conexión. El cambio se ve al instante; si el Mac lo rechaza o hay conflicto, vuelve a lo que dice el Mac y se avisa. Usa `POST /api/mobile/operation` con `kind: "task"` y la cola offline existente (`TaskMaterializer`/`ChangeQueue`) con sus mismas garantías.
- **Cola de cambios** (`Offline/ChangeQueue.swift`, un `actor`): un único envío a la vez. El cambio de una tarea se materializa **al encolar**, sobre la copia de la nota que veía el usuario (la de la réplica; sin copia y con conexión se lee del Mac en ese momento; sin copia y sin conexión no se encola y se explica por qué, igual que la web) y guarda el texto y el `hash` de partida: la nota no se vuelve a leer al enviar. Cada cambio se escribe en disco **antes** de enviarse con un `opId` estable, y el cuerpo exacto (`attempted`) se escribe también antes de la primera llamada al Mac: si esa escritura falla no se envía nada, y un reintento, también tras reiniciar, manda los mismos bytes con el mismo id. Los cambios de una nota se encadenan: el siguiente parte del `hash` que devolvió el Mac (y adopta su `done_at`); si el recibo no trae el texto, se pide la nota y solo se continúa si su `hash` es justo el devuelto (si no, el cambio queda como «No se envió: la nota cambió en el Mac. Vuelve a marcarla.» —un estado propio, distinto del conflicto, que cuenta como sin enviar, se puede descartar y para la cadena como un error; «conflicto» queda reservado para el 409 del Mac, que sí guarda una copia). Un conflicto o un rechazo detiene la cadena de esa nota (el Mac guarda tu versión como copia de conflicto); desde cualquiera de sus cambios, Ajustes ofrece «Descartar los N cambios de esta nota», y un cambio nuevo no se encadena detrás de una cadena parada. Un fallo de red deja el cambio pendiente (reintento con espera creciente por envío real, al volver a primer plano y al recuperar la red, `NWPathMonitor`); un rechazo definitivo (4xx salvo 401 y 409) queda como error con Reintentar y Descartar; un 401 retira el acceso. Antes de cada llamada al Mac se comprueba que la sesión sigue vigente: tras borrar los datos locales no sale ninguna petición, ni siquiera de cambios ya congelados, y lo que esté en vuelo se cancela. La sesión tiene un token (`SessionToken`) compartido entre la cola, su transporte y el modelo de conexión: `stop()` y la retirada del acceso lo invalidan de forma síncrona, antes de cualquier `await`, y el transporte lo comprueba justo antes de crear la tarea de red, bajo el mismo bloqueo. Al pulsar la casilla de una fila, la base del cambio es la copia de la nota con la que se pintó esa fila; si la copia cambió desde entonces, no se encola: se refresca la fila y se pide repetir la acción.
- **Texto de la tarea** (`Offline/TaskMaterializer.swift`): tocar solo `status` (y quitar `done_at` si deja de estar hecha), igual que `materializeTask` de la web; acepta comentarios (también indentados o precedidos de tabulador) y rechaza lo que no puede editar con seguridad línea a línea. Es el texto que **envía** el iPhone: el servidor valida el cambio y vuelve a escribir el frontmatter, así que no se promete que en el Mac se conserven BOM, saltos de línea CRLF ni el formato exacto del frontmatter.
- **Editar una nota** (`enqueueEdit`, `kind: "edit"`): al abrir se fija la versión de partida y, si existe, el identificador de la edición pendiente. Se conserva el frontmatter al reconstruir el Markdown. Si el Mac confirma esa edición mientras escribes, se usa su recibo para el siguiente guardado. Si hay otro cambio pendiente distinto, el borrador sigue abierto y se avisa.
- **Almacén local** (`Offline/SecureFiles.swift`): `Application Support/Kioku/Local/<id>`, con `FileProtectionType.complete` (ilegible con el iPhone bloqueado), excluido de la copia de seguridad y escrito de forma atómica. Cada vinculación usa su propio directorio: `<id>` es un identificador aleatorio (32 hexadecimales) que se guarda junto a la conexión en el llavero, y al arrancar se borran los directorios que no correspondan a la conexión actual, así que una vinculación nueva nunca lee archivos de otra. Réplica (`replica.json`) y cola (`queue.json`) son archivos separados. Un archivo que no se puede decodificar **no se sobrescribe**: se aparta como `…corrupto-<marca>` (se conservan los 3 últimos) y se avisa en Ajustes; un archivo que no se puede *leer* (iPhone bloqueado) no se trata como corrupto.
- **Notas que dejan de estar disponibles.** Si una nota devuelve 404 (borrada o pasada a privada) o una respuesta de más de 8 MB, deja de mostrarse en pantalla y se quita de la réplica de forma persistente; si no se puede reescribir `replica.json`, se borra la réplica entera. Si tampoco se puede borrar, o si `remove` se llama con una réplica que no se pudo cargar, la réplica de esa vinculación queda marcada como no fiable (archivo `.no-fiable-<id>` junto a las carpetas de vinculación): no se sirve ni se escribe nada hasta haberla borrado del todo, y al abrirla de nuevo se intenta borrar. Si la versión nueva de una nota supera el límite de tamaño, la antigua tampoco se conserva.
- **Desconexión y revocación.** Desconectar con cambios sin enviar pide confirmación y dice cuántos se pierden (los pendientes, rechazados o no enviados; un conflicto no cuenta porque su copia ya está en el Mac). Al desconectar o recibir un 401 el orden es: invalidar la sesión (síncrono), **guardar que la retirada ha empezado** (un campo del elemento de conexión del llavero y, si el llavero no deja, un archivo `Application Support/Kioku/retirando` fuera de cualquier vinculación), parar los envíos y cancelar lo que esté en vuelo, borrar los datos locales (la cuenta sale de las colas guardadas en disco, dentro del mismo bloqueo que el borrado; un fallo al enumerar los archivos cuenta como fallo) y, por último, borrar la credencial. El borrado local se hace aunque el llavero falle y los errores no se silencian. Si algo falla, o si la app se cierra a medias, no se anuncia la desconexión: la app queda en la fase «retirando», donde `RootView` desmonta la vista conectada y solo se ve la pantalla «Falta terminar de desconectar» con **Reintentar**; al arrancar, si existe la marca, la retirada se termina antes de mostrar nada, sin cargar la réplica ni usar la credencial. Si el borrado se reintenta y la cola sobrevivió, el recuento de cambios perdidos es el de un intento, no la suma. Una sesión retirada ya no puede volver a escribir en disco.

## Seguridad

- Enlace de alta `https://<host>.ts.net/#/vincular/<token>` validado con las mismas reglas que la web (https, sin puerto/usuario/query, host `*.ts.net`, token de 64 hex en minúsculas). El token solo vive en memoria; no se guarda ni se registra.
- `POST /api/devices/redeem` devuelve la credencial en `Set-Cookie: kioku_key=…`. Se extrae, se valida (64 hex) y se guarda en el **Keychain** (`kSecClassGenericPassword`, `WhenUnlockedThisDeviceOnly`, no sincronizable). No se usa `UserDefaults`.
- La credencial solo viaja en la cabecera `x-kioku-key` (nunca en URL, query ni mensajes; las escrituras también la llevan solo ahí). La sesión es `URLSession` efímera, sin cookies ni caché, y **bloquea todas las redirecciones**.
- Las lecturas (`KiokuClient.get`) solo existen para las rutas de `KiokuEndpoint`, que valida los parámetros antes de enviar nada (ruta de nota `.md` sin `..` ni segmentos ocultos, búsqueda de 1 a 200 caracteres, sin caracteres de control) y codifica los valores de la query con el conjunto estricto de caracteres no reservados (un `+` o un `&` en una ruta no se confunden con espacios ni separadores). Las respuestas de más de 8 MB se rechazan.
- `GET /api/session` debe devolver `{"role":"mobile"}`; un 401 borra la credencial local y vuelve a la bienvenida.
- La app tapa su contenido cuando la escena no está activa (selector de apps). Sin excepciones ATS. `PrivacyInfo.xcprivacy` declara sin tracking, sin datos recopilados y solo `UserDefaults` con motivo `CA92.1` (caché local de la apariencia de Kio). `ITSAppUsesNonExemptEncryption` es `NO` porque solo usa HTTPS/TLS del sistema.
- La cámara (`NSCameraUsageDescription`) solo sirve para leer el QR.

## Limitaciones conocidas

Estos casos dependen de que fallen a la vez varias escrituras del sistema de archivos y del llavero. Se aceptan y quedan documentados:

- **Foco fuera del móvil.** La app no llama a `focus/start` ni a `focus/end`: el foco se inicia y se termina en el Mac. El servidor sigue sin abrir esas rutas al rol `mobile`.
- **Altas y ediciones de tareas en línea.** No pasan por la cola ni se reintentan solas. Sin conexión no se pueden guardar y se explica en pantalla; si se pierde una confirmación, hay que comprobar el resultado antes de repetir.
- **Retirada interrumpida.** Si no se pueden guardar ni la marca de retirada en el llavero ni el archivo `retirando`, y la app se cierra antes de terminar, el siguiente arranque recupera la conexión sin saber que se estaba retirando.
- **Réplica.** Si fallan la reescritura, el borrado y la marca en disco, y el llavero tampoco deja guardar ni consultar el respaldo, una instancia nueva puede servir la copia anterior mientras siga legible.
- **Respaldo huérfano.** Si se borra el disco pero falla la limpieza del respaldo en el llavero, puede quedar una marca «no fiable» sin uso. No expone datos.
- **Misma ruta, otra tarea.** La casilla compara el estado que se ve en la fila con el de la copia de la nota. Si en la misma ruta aparece otra tarea con el mismo estado, no se distingue.
- **Petición en vuelo.** Una petición que ya salió a la red no se puede retirar. La deduplicación por `opId` se aplica a la cola de ideas, ediciones y casillas.

## Estructura

- `Kioku/Connection/`: `EnrollmentLink` (parser), `KiokuClient` (cliente y transporte), `KiokuEndpoint` (lecturas permitidas y validación), `RecoveryClient` (restaurar y deshacer un turno), `CredentialStore` (Keychain y versión en memoria), `ConnectionModel` (estado y lectura autenticada), `SessionRegistry` (servicios compartidos entre ventanas), `KiokuError` (mensajes en español).
- `Kioku/Models/`: tipos `Decodable` de las respuestas (tolerantes a campos que falten o sobren), fechas y agrupación de tareas.
- `Kioku/Markdown/`: analizador de Markdown (bloques y texto en línea), política de enlaces y conversión a `AttributedString`.
- `Kioku/Reading/`: modelos de las pestañas, el lector de notas, las bases, la papelera y el formulario de tareas (`TaskFormModel`).
- `Kioku/Offline/`: almacén seguro, réplica, cola de cambios, materialización de tareas, lector con copia, monitor de red y modelo de la cola para la interfaz.
- `Kioku/Views/`: bienvenida, tutorial rápido (`QuickTutorialView`), vinculación, pestañas y barra lateral, lector, editor, captura, ajustes, formulario de tareas (`TaskFormSheet`) y protector de privacidad.
- `KiokuTests/`: pruebas unitarias con `URLProtocol` simulado; no usan la red ni el Keychain reales.

## Probar en el simulador

1. Abre `ios/Kioku.xcodeproj` en Xcode 15 o posterior.
2. Selecciona el esquema **Kioku** y un simulador de iPhone o iPad con iOS 17 o posterior.
3. Pulsa **Run** (⌘R). El simulador no tiene cámara: usa «Pegar enlace».

Desde la raíz del repositorio:

```sh
bash ios/check-app.sh   # compila para el simulador, sin firma
xcodebuild test -project ios/Kioku.xcodeproj -scheme Kioku \
  -destination 'platform=iOS Simulator,name=iPhone 17' \
  -derivedDataPath ios/.build CODE_SIGNING_ALLOWED=NO
```

Repite las pruebas con un iPad como destino (por ejemplo `name=iPad Pro 11-inch (M5)`). Sin firma, la app no puede usar el llavero del simulador y la bienvenida avisa de que no pudo leer el acceso guardado.

## Validar en un iPhone

Con un Mac y una bóveda de prueba, comprueba el QR, la reapertura con el llavero y la revocación. Abre una nota, corta la conexión, edítala y guarda una idea. Al reconectar, comprueba que la idea aparece una vez y que el texto llega al Mac. Repite con una edición simultánea en el Mac para verificar la copia de conflicto. Por último, abre Kio desde la nota y comprueba la referencia, las fuentes y el deshacer de una acción de prueba.

El alcance de la primera versión está en [el plan de iOS y Mac](../odd/tasks/kioku-native-apple.md).
