# Kioku para iPhone

App SwiftUI (iOS 17+) que conecta el iPhone con el Mac donde corre Kioku, por Tailscale HTTPS (`https://<equipo>.<tailnet>.ts.net`). La app es de **solo lectura**: se conecta de forma segura y permite leer Hoy, Tareas, Buscar y las notas. Crear o cambiar cosas se hace desde el Mac.

## Cómo se conecta el usuario

1. Tailscale activo en el Mac y en el iPhone, con la misma cuenta.
2. En el Mac: Conexiones y sincronización → Añadir dispositivo (aparece un QR que dura 5 minutos).
3. En el iPhone: «Escanear código QR» (o «Pegar enlace»), poner nombre y «Conectar este iPhone».

## Qué se puede hacer (solo lectura)

Cuatro pestañas, en español y con Dynamic Type, VoiceOver y modo oscuro:

- **Hoy** (`GET /api/today`): siguiente paso con sus razones, otras opciones, tareas vencidas, capturas sin organizar y proyectos para retomar.
- **Tareas** (`GET /api/tasks`): agrupadas como en la web móvil (En curso, Vencidas, Hoy, Próximas, Sin fecha; Completadas bajo demanda), con prioridad y vencimiento, y filtro local.
- **Buscar** (`GET /api/search`): con espera de 300 ms entre pulsaciones y cancelación de la búsqueda anterior.
- **Ajustes**: estado de la conexión y «Desconectar este iPhone».
- **Leer una nota** (`GET /api/note`, y `GET /api/resolve` para los `[[wikilinks]]` que la nota no traiga ya resueltos): Markdown nativo con encabezados, listas, casillas, citas, avisos `> [!nota]`, código, tablas y énfasis. El frontmatter no se muestra como texto: se resume en «Propiedades».

Pull-to-refresh en todas las pantallas. Un 403 se muestra como «Eso se hace desde el Mac.»; un 401 olvida la credencial y vuelve a la bienvenida.

**Enlaces e imágenes en las notas.** Los enlaces externos solo se abren si son `http` o `https` (sin usuario ni contraseña en la URL); cualquier otro esquema (`javascript:`, `file:`, `data:`, `tel:`, `mailto:`, esquemas de otras apps…) se descarta y solo queda el texto. Los `[[wikilinks]]` y los enlaces relativos a un `.md` abren la nota enlazada dentro de la app. No se carga ninguna imagen ni recurso remoto: una imagen aparece como «[Imagen: texto alternativo]». Las notas solo viven en memoria: no hay caché en disco.

## Seguridad

- Enlace de alta `https://<host>.ts.net/#/vincular/<token>` validado con las mismas reglas que la web (https, sin puerto/usuario/query, host `*.ts.net`, token de 64 hex en minúsculas). El token solo vive en memoria; no se guarda ni se registra.
- `POST /api/devices/redeem` devuelve la credencial en `Set-Cookie: kioku_key=…`. Se extrae, se valida (64 hex) y se guarda en el **Keychain** (`kSecClassGenericPassword`, `WhenUnlockedThisDeviceOnly`, no sincronizable). No se usa `UserDefaults`.
- La credencial solo viaja en la cabecera `x-kioku-key` (nunca en URL, query ni mensajes). La sesión es `URLSession` efímera, sin cookies ni caché, y **bloquea todas las redirecciones**.
- Las lecturas (`KiokuClient.get`) solo existen para las rutas de `KiokuEndpoint`, que valida los parámetros antes de enviar nada (ruta de nota `.md` sin `..` ni segmentos ocultos, búsqueda de 1 a 200 caracteres, sin caracteres de control) y codifica los valores de la query con el conjunto estricto de caracteres no reservados (un `+` o un `&` en una ruta no se confunden con espacios ni separadores). Las respuestas de más de 8 MB se rechazan.
- `GET /api/session` debe devolver `{"role":"mobile"}`; un 401 borra la credencial local y vuelve a la bienvenida.
- La app tapa su contenido cuando la escena no está activa (selector de apps). Sin excepciones ATS. `PrivacyInfo.xcprivacy` declara sin tracking, sin datos recopilados y sin APIs de motivo obligatorio.
- La cámara (`NSCameraUsageDescription`) solo sirve para leer el QR.

## Estructura

- `Kioku/Connection/`: `EnrollmentLink` (parser), `KiokuClient` (cliente y transporte), `KiokuEndpoint` (lecturas permitidas y validación), `CredentialStore` (Keychain y versión en memoria), `ConnectionModel` (estado y lectura autenticada), `KiokuError` (mensajes en español).
- `Kioku/Models/`: tipos `Decodable` de las respuestas (tolerantes a campos que falten o sobren), fechas y agrupación de tareas.
- `Kioku/Markdown/`: analizador de Markdown (bloques y texto en línea), política de enlaces y conversión a `AttributedString`.
- `Kioku/Reading/`: modelos de Hoy, Tareas, Buscar y Nota.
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

Fuera de esta fase (siguientes): escrituras (completar tareas, capturar, editar), caché sin conexión, calendario y asistente.

El alcance de la primera versión está en [el plan de iOS y Mac](../odd/tasks/kioku-native-apple.md).
