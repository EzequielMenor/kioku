# Kioku para iPhone

App SwiftUI (iOS 17+) que conecta el iPhone con el Mac donde corre Kioku, por Tailscale HTTPS (`https://<equipo>.<tailnet>.ts.net`). La app se conecta de forma segura, lee Hoy, Tareas, Buscar y las notas, y funciona **sin conexión**: muestra la última copia y deja capturar ideas y marcar tareas como hechas, que se envían solas al Mac cuando vuelve la conexión. Editar el texto de las notas se hace en el Mac (por ahora).

## Cómo se conecta el usuario

1. Tailscale activo en el Mac y en el iPhone, con la misma cuenta.
2. En el Mac: Conexiones y sincronización → Añadir dispositivo (aparece un QR que dura 5 minutos).
3. En el iPhone: «Escanear código QR» (o «Pegar enlace»), poner nombre y «Conectar este iPhone».

## Qué se puede hacer

Cuatro pestañas, en español y con Dynamic Type, VoiceOver y modo oscuro:

- **Hoy** (`GET /api/today`): siguiente paso con sus razones, otras opciones, tareas vencidas, capturas sin organizar y proyectos para retomar.
- **Tareas** (`GET /api/tasks`): agrupadas como en la web móvil (En curso, Vencidas, Hoy, Próximas, Sin fecha; Completadas bajo demanda), con prioridad y vencimiento, y filtro local.
- **Buscar** (`GET /api/search`): con espera de 300 ms entre pulsaciones y cancelación de la búsqueda anterior.
- **Ajustes**: estado de la conexión, «Cambios pendientes» (con Reintentar y Descartar) y «Desconectar este iPhone».
- **Leer una nota** (`GET /api/note`, y `GET /api/resolve` para los `[[wikilinks]]` que la nota no traiga ya resueltos): Markdown nativo con encabezados, listas, casillas, citas, avisos `> [!nota]`, código, tablas y énfasis. El frontmatter no se muestra como texto: se resume en «Propiedades».

Pull-to-refresh en todas las pantallas. Un 403 se muestra como «Eso se hace desde el Mac.»; un 401 olvida la credencial y vuelve a la bienvenida.

**Enlaces e imágenes en las notas.** Los enlaces externos solo se abren si son `http` o `https` (sin usuario ni contraseña en la URL); cualquier otro esquema (`javascript:`, `file:`, `data:`, `tel:`, `mailto:`, esquemas de otras apps…) se descarta y solo queda el texto. Los `[[wikilinks]]` y los enlaces relativos a un `.md` abren la nota enlazada dentro de la app. No se carga ninguna imagen ni recurso remoto: una imagen aparece como «[Imagen: texto alternativo]».

## Sin conexión, captura y tareas (fase 3a)

- **Lectura sin conexión.** Cada lectura en vivo de Hoy, Tareas y las notas guarda la última respuesta (la réplica; hasta 30 notas, las últimas abiertas). Si el Mac no responde (sin red, Tailscale apagado, Mac dormido) se muestra esa copia con el aviso «Sin conexión · copia de las HH:MM». La búsqueda y la resolución de enlaces siempre van en vivo.
- **Captura rápida.** El botón «+» (en Hoy, Tareas y Buscar) abre una hoja con el teclado activo. Guardar la deja en el iPhone al instante (con vibración y confirmación) y se envía sola; mientras tanto aparece en Hoy como «Pendientes de enviar». Usa `POST /api/capture` con `x-kioku-op`: reenviar no duplica.
- **Completar tareas.** La casilla de las filas de Tareas y de la sugerencia de Hoy marca «hecha» o «por hacer». El cambio se ve al instante; si el Mac lo rechaza o hay conflicto, vuelve a lo que dice el Mac y se avisa. Usa `POST /api/mobile/operation` con `kind: "task"`.
- **Cola de cambios** (`Offline/ChangeQueue.swift`, un `actor`): un único envío a la vez. El cambio de una tarea se materializa **al encolar**, sobre la copia de la nota que veía el usuario (la de la réplica; sin copia y con conexión se lee del Mac en ese momento; sin copia y sin conexión no se encola y se explica por qué, igual que la web) y guarda el texto y el `hash` de partida: la nota no se vuelve a leer al enviar. Cada cambio se escribe en disco **antes** de enviarse con un `opId` estable, y el cuerpo exacto (`attempted`) se escribe también antes de la primera llamada al Mac: si esa escritura falla no se envía nada, y un reintento, también tras reiniciar, manda los mismos bytes con el mismo id. Los cambios de una nota se encadenan: el siguiente parte del `hash` que devolvió el Mac (y adopta su `done_at`); si el recibo no trae el texto, se pide la nota y solo se continúa si su `hash` es justo el devuelto (si no, el cambio queda como «No se envió: la nota cambió en el Mac. Vuelve a marcarla.» —un estado propio, distinto del conflicto, que cuenta como sin enviar, se puede descartar y para la cadena como un error; «conflicto» queda reservado para el 409 del Mac, que sí guarda una copia). Un conflicto o un rechazo detiene la cadena de esa nota (el Mac guarda tu versión como copia de conflicto); desde cualquiera de sus cambios, Ajustes ofrece «Descartar los N cambios de esta nota», y un cambio nuevo no se encadena detrás de una cadena parada. Un fallo de red deja el cambio pendiente (reintento con espera creciente por envío real, al volver a primer plano y al recuperar la red, `NWPathMonitor`); un rechazo definitivo (4xx salvo 401 y 409) queda como error con Reintentar y Descartar; un 401 retira el acceso. Antes de cada llamada al Mac se comprueba que la sesión sigue vigente: tras borrar los datos locales no sale ninguna petición, ni siquiera de cambios ya congelados, y lo que esté en vuelo se cancela. La sesión tiene un token (`SessionToken`) compartido entre la cola, su transporte y el modelo de conexión: `stop()` y la retirada del acceso lo invalidan de forma síncrona, antes de cualquier `await`, y el transporte lo comprueba justo antes de crear la tarea de red, bajo el mismo bloqueo. Al pulsar la casilla de una fila, la base del cambio es la copia de la nota con la que se pintó esa fila; si la copia cambió desde entonces, no se encola: se refresca la fila y se pide repetir la acción.
- **Texto de la tarea** (`Offline/TaskMaterializer.swift`): tocar solo `status` (y quitar `done_at` si deja de estar hecha), igual que `materializeTask` de la web; acepta comentarios (también indentados o precedidos de tabulador) y rechaza lo que no puede editar con seguridad línea a línea. Es el texto que **envía** el iPhone: el servidor valida el cambio y vuelve a escribir el frontmatter, así que no se promete que en el Mac se conserven BOM, saltos de línea CRLF ni el formato exacto del frontmatter.
- **Motor listo para editar** (`enqueueEdit`, `kind: "edit"`): la fase 3b solo tiene que añadir el editor.
- **Almacén local** (`Offline/SecureFiles.swift`): `Application Support/Kioku/Local/<id>`, con `FileProtectionType.complete` (ilegible con el iPhone bloqueado), excluido de la copia de seguridad y escrito de forma atómica. Cada vinculación usa su propio directorio: `<id>` es un identificador aleatorio (32 hexadecimales) que se guarda junto a la conexión en el llavero, y al arrancar se borran los directorios que no correspondan a la conexión actual, así que una vinculación nueva nunca lee archivos de otra. Réplica (`replica.json`) y cola (`queue.json`) son archivos separados. Un archivo que no se puede decodificar **no se sobrescribe**: se aparta como `…corrupto-<marca>` (se conservan los 3 últimos) y se avisa en Ajustes; un archivo que no se puede *leer* (iPhone bloqueado) no se trata como corrupto.
- **Notas que dejan de estar disponibles.** Si una nota devuelve 404 (borrada o pasada a privada) o una respuesta de más de 8 MB, deja de mostrarse en pantalla y se quita de la réplica de forma persistente; si no se puede reescribir `replica.json`, se borra la réplica entera. Si tampoco se puede borrar, o si `remove` se llama con una réplica que no se pudo cargar, la réplica de esa vinculación queda marcada como no fiable (archivo `.no-fiable-<id>` junto a las carpetas de vinculación): no se sirve ni se escribe nada hasta haberla borrado del todo, y al abrirla de nuevo se intenta borrar. Si la versión nueva de una nota supera el límite de tamaño, la antigua tampoco se conserva.
- **Desconexión y revocación.** Desconectar con cambios sin enviar pide confirmación y dice cuántos se pierden (los pendientes, rechazados o no enviados; un conflicto no cuenta porque su copia ya está en el Mac). Al desconectar o recibir un 401 el orden es: invalidar la sesión (síncrono), **guardar que la retirada ha empezado** (un campo del elemento de conexión del llavero y, si el llavero no deja, un archivo `Application Support/Kioku/retirando` fuera de cualquier vinculación), parar los envíos y cancelar lo que esté en vuelo, borrar los datos locales (la cuenta sale de las colas guardadas en disco, dentro del mismo bloqueo que el borrado; un fallo al enumerar los archivos cuenta como fallo) y, por último, borrar la credencial. El borrado local se hace aunque el llavero falle y los errores no se silencian. Si algo falla, o si la app se cierra a medias, no se anuncia la desconexión: la app queda en la fase «retirando», donde `RootView` desmonta la vista conectada y solo se ve la pantalla «Falta terminar de desconectar» con **Reintentar**; al arrancar, si existe la marca, la retirada se termina antes de mostrar nada, sin cargar la réplica ni usar la credencial. Si el borrado se reintenta y la cola sobrevivió, el recuento de cambios perdidos es el de un intento, no la suma. Una sesión retirada ya no puede volver a escribir en disco.
## Seguridad

- Enlace de alta `https://<host>.ts.net/#/vincular/<token>` validado con las mismas reglas que la web (https, sin puerto/usuario/query, host `*.ts.net`, token de 64 hex en minúsculas). El token solo vive en memoria; no se guarda ni se registra.
- `POST /api/devices/redeem` devuelve la credencial en `Set-Cookie: kioku_key=…`. Se extrae, se valida (64 hex) y se guarda en el **Keychain** (`kSecClassGenericPassword`, `WhenUnlockedThisDeviceOnly`, no sincronizable). No se usa `UserDefaults`.
- La credencial solo viaja en la cabecera `x-kioku-key` (nunca en URL, query ni mensajes; las escrituras también la llevan solo ahí). La sesión es `URLSession` efímera, sin cookies ni caché, y **bloquea todas las redirecciones**.
- Las lecturas (`KiokuClient.get`) solo existen para las rutas de `KiokuEndpoint`, que valida los parámetros antes de enviar nada (ruta de nota `.md` sin `..` ni segmentos ocultos, búsqueda de 1 a 200 caracteres, sin caracteres de control) y codifica los valores de la query con el conjunto estricto de caracteres no reservados (un `+` o un `&` en una ruta no se confunden con espacios ni separadores). Las respuestas de más de 8 MB se rechazan.
- `GET /api/session` debe devolver `{"role":"mobile"}`; un 401 borra la credencial local y vuelve a la bienvenida.
- La app tapa su contenido cuando la escena no está activa (selector de apps). Sin excepciones ATS. `PrivacyInfo.xcprivacy` declara sin tracking, sin datos recopilados y sin APIs de motivo obligatorio.
- La cámara (`NSCameraUsageDescription`) solo sirve para leer el QR.

## Limitaciones conocidas

Estos casos dependen de que fallen a la vez varias escrituras del sistema de archivos y del llavero. Se aceptan y quedan documentados:

- **Retirada interrumpida.** Si no se pueden guardar ni la marca de retirada en el llavero ni el archivo `retirando`, y la app se cierra antes de terminar, el siguiente arranque recupera la conexión sin saber que se estaba retirando.
- **Réplica.** Si fallan la reescritura, el borrado y la marca en disco, y el llavero tampoco deja guardar ni consultar el respaldo, una instancia nueva puede servir la copia anterior mientras siga legible.
- **Respaldo huérfano.** Si se borra el disco pero falla la limpieza del respaldo en el llavero, puede quedar una marca «no fiable» sin uso. No expone datos.
- **Misma ruta, otra tarea.** La casilla compara el estado que se ve en la fila con el de la copia de la nota. Si en la misma ruta aparece otra tarea con el mismo estado, no se distingue.
- **Petición en vuelo.** Una petición que ya salió a la red no se puede retirar. El servidor la deduplica por `opId`.

## Estructura

- `Kioku/Connection/`: `EnrollmentLink` (parser), `KiokuClient` (cliente y transporte), `KiokuEndpoint` (lecturas permitidas y validación), `CredentialStore` (Keychain y versión en memoria), `ConnectionModel` (estado y lectura autenticada), `KiokuError` (mensajes en español).
- `Kioku/Models/`: tipos `Decodable` de las respuestas (tolerantes a campos que falten o sobren), fechas y agrupación de tareas.
- `Kioku/Markdown/`: analizador de Markdown (bloques y texto en línea), política de enlaces y conversión a `AttributedString`.
- `Kioku/Reading/`: modelos de Hoy, Tareas, Buscar y Nota.
- `Kioku/Offline/`: almacén seguro, réplica, cola de cambios, materialización de tareas, lector con copia, monitor de red y modelo de la cola para la interfaz.
- `Kioku/Views/`: bienvenida, escáner QR, nombre del dispositivo, pestañas (Hoy, Tareas, Buscar, Ajustes), lector de notas y protector de privacidad.
- `KiokuTests/`: pruebas unitarias con `URLProtocol` simulado; no usan la red ni el Keychain reales.

## Probar en el simulador

1. Abre `ios/Kioku.xcodeproj` en Xcode 15 o posterior.
2. Selecciona el esquema **Kioku** y un simulador de iPhone con iOS 17 o posterior.
3. Pulsa **Run** (⌘R). El simulador no tiene cámara: usa «Pegar enlace».

Desde la raíz del repositorio:

```sh
bash ios/check-app.sh   # compila para el simulador, sin firma
xcodebuild test -project ios/Kioku.xcodeproj -scheme Kioku \
  -destination 'platform=iOS Simulator,name=iPhone 17' \
  -derivedDataPath ios/.build CODE_SIGNING_ALLOWED=NO
```

Fuera de esta fase (siguientes): editar el texto de las notas (3b), calendario y asistente.

El alcance de la primera versión está en [el plan de iOS y Mac](../odd/tasks/kioku-native-apple.md).
