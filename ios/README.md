# Kioku para iPhone

App SwiftUI (iOS 17+) que conecta el iPhone con el Mac donde corre Kioku, por Tailscale HTTPS (`https://<equipo>.<tailnet>.ts.net`). En esta fase solo hace la **conexión segura**: no lee la bóveda ni muestra notas todavía.

## Cómo se conecta el usuario

1. Tailscale activo en el Mac y en el iPhone, con la misma cuenta.
2. En el Mac: Conexiones y sincronización → Añadir dispositivo (aparece un QR que dura 5 minutos).
3. En el iPhone: «Escanear código QR» (o «Pegar enlace»), poner nombre y «Conectar este iPhone».

## Seguridad

- Enlace de alta `https://<host>.ts.net/#/vincular/<token>` validado con las mismas reglas que la web (https, sin puerto/usuario/query, host `*.ts.net`, token de 64 hex en minúsculas). El token solo vive en memoria; no se guarda ni se registra.
- `POST /api/devices/redeem` devuelve la credencial en `Set-Cookie: kioku_key=…`. Se extrae, se valida (64 hex) y se guarda en el **Keychain** (`kSecClassGenericPassword`, `WhenUnlockedThisDeviceOnly`, no sincronizable). No se usa `UserDefaults`.
- La credencial solo viaja en la cabecera `x-kioku-key` (nunca en URL, query ni mensajes). La sesión es `URLSession` efímera, sin cookies ni caché, y **bloquea todas las redirecciones**.
- `GET /api/session` debe devolver `{"role":"mobile"}`; un 401 borra la credencial local y vuelve a la bienvenida.
- La app tapa su contenido cuando la escena no está activa (selector de apps). Sin excepciones ATS. `PrivacyInfo.xcprivacy` declara sin tracking, sin datos recopilados y sin APIs de motivo obligatorio.
- La cámara (`NSCameraUsageDescription`) solo sirve para leer el QR.

## Estructura

- `Kioku/Connection/`: `EnrollmentLink` (parser), `KiokuClient` (cliente y transporte), `CredentialStore` (Keychain y versión en memoria), `ConnectionModel` (estado), `KiokuError` (mensajes en español).
- `Kioku/Views/`: bienvenida, escáner QR, nombre del dispositivo, pantalla conectada y protector de privacidad.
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

El alcance de la primera versión está en [el plan de iOS y Mac](../odd/tasks/kioku-native-apple.md).
