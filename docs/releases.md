# Versiones e instalación de Kioku

Cada cambio de producto tiene una plataforma y una versión objetivo. Apunta la novedad en
[`CHANGELOG.md`](../CHANGELOG.md) bajo **Sin publicar** en la misma tarea. Varias tareas pueden compartir una versión;
una entrega del iPhone puede salir sin otra de escritorio y viceversa.

| A quién va | Cómo se identifica | De dónde se instala y actualiza |
|---|---|---|
| Mac, Linux, servidor y web local | `0.9.0`, etiqueta Git `v0.9.0` | GitHub Releases. El canal estable consulta la última release normal; `main` es desarrollo. La web que sirve el daemon se actualiza con él. |
| iPhone | `0.1.1 (2)`, etiqueta Git `ios/v0.1.1-build.2` | TestFlight. El número entre paréntesis identifica la build. |

Son ejemplos de formato. Para ver los números del código que tienes delante: `npm run release:check`.
Para instalar, empieza por el [README](../README.md#instalación).

## Al empezar un cambio

1. Asigna plataforma y versión objetivo en la tarea: por ejemplo, «Escritorio `0.9.1` · iPhone sin cambios».
2. Usa el último número para correcciones, el del medio para funciones compatibles y el primero para cambios
   incompatibles. En iOS, aumenta el número de build **en cada subida**, aunque repitas la versión visible.
3. Si toca la comunicación entre el iPhone y el servidor, indica en ambas notas qué versión del otro dispositivo
   necesita y en qué orden actualizar. Prueba también el iPhone nuevo con el servidor anterior: lo que aún sea
   compatible debe seguir funcionando; si la novedad requiere el servidor nuevo, debe quedar claro.

## Escritorio: GitHub Releases

1. Decide la versión y ejecuta `npm version X.Y.Z --no-git-tag-version --ignore-scripts` para cambiar el manifiesto y
   el lockfile juntos. Mueve las novedades que entrega el escritorio a `## [X.Y.Z] — AAAA-MM-DD`; deja las del iPhone
   que aún no salgan en **Sin publicar**.
2. Ejecuta `npm run release:check -- vX.Y.Z`, `npm run typecheck`, `npm run build:web` y `npm test`.
3. Con la autorización de publicación, identifica el commit comprobado con la etiqueta `vX.Y.Z`. Construye desde
   ese commit, en Apple Silicon con un Node oficial. Usa `KIOKU_BUILD_REF=@stable` al generar la app para que solo
   consulte releases. Empaqueta el DMG con `scripts/build-macos-dmg.mjs`:

   ```bash
   KIOKU_BUILD_REF=@stable scripts/build-macos-native.sh \
     --node "$NODE_OFICIAL" --license "$LICENCIA_NODE" --output "$DESTINO/Kioku.app"
   node scripts/build-macos-dmg.mjs "$DESTINO/Kioku.app" "$DESTINO/Kioku-X.Y.Z-macos-arm64.dmg"
   ```

4. Comprueba en una bóveda temporal que la app arranca, que muestra **Canal estable** y que `build-info.json` en
   `Kioku.app/Contents/Resources/app/` apunta al commit de la etiqueta. En Linux prueba una instalación limpia y
   una actualización conservando la bóveda y la copia anterior. Para probar el aviso en una copia estable anterior,
   usa una release temporal separada del repositorio de distribución o un feed simulado; no marques un borrador como
   última versión pública para hacer la prueba.
5. Publica el DMG y las novedades juntos en una release normal de GitHub, marcada como **Latest**. Incluye este
   comando para Linux y macOS Intel, sustituyendo `vX.Y.Z` en ambos sitios por la etiqueta:

   ```bash
   curl -fsSL https://raw.githubusercontent.com/EzequielMenor/kioku/refs/tags/vX.Y.Z/scripts/install.sh \
     | env KIOKU_REF=refs/tags/vX.Y.Z KIOKU_TRACK_REF=@stable bash
   ```

Las versiones instaladas que ya seguían `main` seguirán haciéndolo hasta instalar una versión con canal estable.
Para recuperar un servicio Linux administrado a mano, consulta [Actualizar y volver atrás](upgrade-and-recovery.md).

## iPhone: TestFlight

1. Comprueba cuál fue la última build realmente subida. Cambia `MARKETING_VERSION` y
   `CURRENT_PROJECT_VERSION` en [`ios/Version.xcconfig`](../ios/Version.xcconfig); usa un número de build superior
   al último de TestFlight. Si reintentas subir la misma versión visible, vuelve a subir el número de build.
2. Mueve las novedades de esta build a una sección `## [iOS X.Y.Z (N)] — AAAA-MM-DD`. Ejecuta
   `npm run release:check -- ios/vX.Y.Z-build.N` y las [pruebas del simulador](../ios/README.md#probar-en-el-simulador).
3. Con autorización, archiva ese commit en Xcode con el esquema **Kioku**. Confirma la versión y build en Organizer;
   conserva esos números al distribuir para que coincidan con el archivo y la etiqueta `ios/vX.Y.Z-build.N`.
   Usa la etiqueta para identificar el código en Git. La distribución del iPhone sale por TestFlight.
4. Añade a **Qué probar** tres cosas: qué cambió, si hace falta una versión mínima de Kioku en el Mac y qué recorrido
   comprobar en un iPhone real. Instala la build procesada desde TestFlight y verifica ese recorrido con una bóveda
   de prueba antes de ampliar el grupo de testers.

### Enlace público de TestFlight en la portada

Los testers **internos** se invitan por correo y no tienen Public Link. Para que la portada ofrezca un botón de
instalación abierto:

1. En App Store Connect → **TestFlight → Grupos**, crea un grupo de testers **externos**, añade la build y envíala a
   **Beta App Review**.
2. Cuando Apple la apruebe, activa **Public Link** en ese grupo y copia su URL
   (`https://testflight.apple.com/join/…`).
3. Pega la URL en `TESTFLIGHT_URL` de [`web/src/landing-links.ts`](../web/src/landing-links.ts). La portada solo
   muestra el botón si cumple el formato público; con el valor vacío indica que la beta va por invitación.
4. Ejecuta `npm run build:web`, `npm run typecheck` y `npm test` (incluye `test/landing-iphone.test.ts` y
   `test/demo-publication.test.ts`). Publica la portada con el despliegue habitual.

Mantén al menos una build activa: TestFlight caduca las builds a los 90 días. El enlace público sigue en el grupo,
pero la instalación necesita una build vigente.

### Lista de espera de la beta en la portada

Si el enlace público no admite testers nuevos, la portada puede ofrecer un botón a una lista de espera en Brevo:

1. Crea el formulario en Brevo con el campo de correo, la pregunta opcional «¿Qué te interesa más?», el
   consentimiento, la doble confirmación y la baja.
2. Prueba el alta, la confirmación y la baja con un correo de prueba.
3. Actualiza [`docs/privacy-policy.md`](privacy-policy.md) con el proveedor, los datos que recoge y cómo darse de baja.
4. Pega la misma URL en `WAITLIST_URL` de [`web/src/landing-links.ts`](../web/src/landing-links.ts) y en
   `WaitlistLink.raw` de `ios/Kioku/Views/QuickTutorialView.swift`.

Con el valor vacío no se muestra ningún botón. La portada solo lo muestra si la URL empieza por
`https://` y pertenece a `sibforms.com/serve/`.

Una entrega solo consta como publicada cuando su artefacto está disponible en su canal. Si falla, documenta el
problema y prepara un número de versión o de build nuevo; no reutilices una etiqueta ni reemplaces su artefacto.
