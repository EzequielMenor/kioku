# Apariencias de Kio: cómo crear un icono nuevo

Guía para cualquier persona o agente (Claude Code, Codex, Antigravity, Command Code, Pi, OpenCode…) que añada o cambie un diseño de Kio. Las apariencias se eligen en **Ajustes → Kio** y se ven en la web, en la ventana de Kioku, en Kio flotante del Mac y en el compañero de Linux.

## Idea clave

Un diseño de Kio son **dos piezas con el mismo identificador** (`owl`, `robot`…):

1. **Un PNG ilustrado y estático**: `web/icons/kio/<id>.png`. Es lo que se ve.
2. **Una entrada en `src/assistant/kio-appearances.json`**: nombre visible, color del brillo, estilo de animación y unas formas vectoriales de respaldo.

**La animación no está en el PNG.** El código la genera en cada fotograma: mueve, escala y gira el PNG, y le añade aura, destellos y anillos según el estado del asistente (reposo, escuchando, pensando, respondiendo…). No hay GIF, ni sprites, ni fotogramas que dibujar.

## Dónde está cada cosa

| Qué | Fichero |
|---|---|
| Iconos PNG (uno por diseño) | `web/icons/kio/<id>.png` |
| Catálogo de diseños (nombre, brillo, estilo y formas de respaldo) | `src/assistant/kio-appearances.json` |
| Tipos, `isKioAppearance()`, `KIO_SIZES` y `kioIconUrl()` | `src/assistant/kio-appearance.ts` |
| Dibujo y animación en la web: `createFace()`, `drawIllustrated()` e `iconMotion()` (escala de icono `0.94`) | `web/src/companion-face.ts` |
| Lo mismo en Kio flotante del Mac (CoreGraphics) | `macos/Sources/Kioku/KioWindow.swift` y `macos/Sources/KiokuKit/Face.swift` |
| Lo mismo en el compañero de Linux (Cairo) | `companion/overlay/face.py` |
| Galería y tamaño configurable (`small`, `medium`, `large`, `xlarge`) en Ajustes → Kio | `web/src/kio-appearance-settings.tsx` |
| Pruebas | `test/kio-icons.test.ts` y `test/kio-appearance-browser.test.ts` |

Las tres plataformas leen **el mismo JSON y los mismos PNG**. No copies los diseños a otro sitio.

## Pasos para añadir un diseño

1. **Elige un identificador**: en inglés, minúsculas, sin espacios ni guiones (por ejemplo `fox`). Será la clave del JSON y el nombre del PNG.
2. **Crea el PNG** en `web/icons/kio/<id>.png` con estas condiciones:
   - PNG válido de **256 × 256 px** exactos (la prueba lo comprueba).
   - **Fondo transparente**. El personaje va centrado y ocupa el lienzo con unos 10–15 px de margen, porque el código lo escala y lo mueve.
   - Personaje **de frente**, con la cara o los ojos legibles, y en **pose neutra**: el movimiento lo pone el código.
   - Estilo coherente con la galería: formas redondeadas, sombreado suave y contorno discreto. Comprueba que se lee bien a 32 px, sobre fondo claro y sobre oscuro.
   - **Diseño original**. No imites personajes, mascotas ni logotipos existentes de otras marcas o productos.
3. **Añade la entrada** en `src/assistant/kio-appearances.json`:

   ```json
   "fox": {
     "label": "Zorro",
     "glow": "#FF9B5A",
     "idleStyle": "wiggle"
   }
   ```

   - `label` (obligatorio): nombre visible en español.
   - `glow` (obligatorio): color `#RRGGBB` del aura y los destellos. Elige el color dominante del personaje.
   - `idleStyle` (obligatorio): cómo se mueve en reposo. Ver la tabla de abajo.
   - `effect` (opcional): efecto propio del personaje en movimiento (`rain`, `mic`, `pulse_rings`, `network`, `runes`, `rays`, `radar`, `satellite`, `anime`, `spring`, `feathers`, `wink`, `stars`, `heart`, `wisps`, `leaves`, `pixels`, `beam`, `fire`, `bubbles`, `music`, `toast`, `spores`, `visor`, `slime`, `thruster`).
   - Opcionales: `accent` e `ink` (colores del dibujo vectorial) y las formas de respaldo (`behind`, `details`, `signals`, `eyes`, `shell`, `hideBody`, `inset`, `radius`, `expand`). Ver más abajo.
4. **Actualiza el recuento** en `test/kio-icons.test.ts`, que hoy espera `31` diseños.
5. **Comprueba** con `npm run build:web`, que copia los PNG a `dist/web/icons/kio/` y los precachea en el service worker. Después ejecuta `npm test` y `npm run typecheck`. Para verlo en movimiento: `npm run preview:demo` y abre `#/demo`, luego Ajustes → Kio, y revisa cada estado de la vista previa.
6. **Mac y Linux**: no hay que tocar Swift ni Python. Leen el JSON y el PNG del mismo directorio. Si cambias la lógica de animación, cámbiala en las tres implementaciones.

## Estilos de reposo (`idleStyle`)

Cada pocos segundos, en reposo, Kio hace un pequeño gesto según su estilo:

| Estilo | Movimiento | Encaja con |
|---|---|---|
| `bounce` | Salto con aplastamiento y estiramiento, y un destello | Personajes blandos o redondos (Clásico) |
| `float` | Sube y se balancea de lado a lado | Cosas que flotan (Nube, Órbita) |
| `glint` | Ladea la cabeza y le cruza un brillo | Superficies metálicas o de cristal (Robot) |
| `twinkle` | Gira rápido con dos destellos | Estrellas y cosas mágicas |
| `glow` | Se hincha y el aura se intensifica | Fuentes de luz (Bombilla, Núcleo) |
| `wiggle` | Se menea de lado a lado | Personajes juguetones o con orejas (Búho) |

Los estados del asistente (pensando, respondiendo, esperando confirmación…) añaden su propio movimiento y su aura encima, igual para todos los diseños. Con «reducir movimiento» activado en el sistema, Kio se dibuja quieto.

## Formas vectoriales de respaldo

Si el PNG no carga, Kio se dibuja con las formas del JSON. Los diseños antiguos las tienen completas; uno nuevo puede quedarse solo con `label`, `glow` e `idleStyle`, y entonces el respaldo es el cuerpo clásico con sus ojos.

Si quieres un respaldo propio, cada forma es un objeto `{ "kind", "color", "p", "shade"?, "stroke"? }`, con coordenadas de **0 a 1 relativas al lado del icono**:

| `kind` | `p` |
|---|---|
| `ellipse` | `[x, y, ancho, alto]` |
| `ring` | `[x, y, ancho, alto, grosor]` |
| `roundRect` | `[x, y, ancho, alto, radio]` |
| `polygon` | `[x1, y1, x2, y2, …]` |
| `curve` | `[x0, y0, c1x, c1y, c2x, c2y, x, y, …]`: tramos Bézier cúbicos; con `stroke` es una línea de ese grosor |

`shade` añade un degradado vertical desde `color` hasta `shade`. Las capas se pintan en este orden: `behind`, después el cuerpo (`shell`, o el cuadrado redondeado definido por `inset` y `radius`, salvo con `hideBody`), después `details`, los ojos (`eyes`) y las `signals`. Las `signals` parpadean más rápido cuanto más ocupado está Kio. `expand: true` hace que las formas exteriores se abran al pensar y se cierren en silencio.

## Comprobar antes de entregar

- [ ] `web/icons/kio/<id>.png`: 256 × 256, fondo transparente y diseño original.
- [ ] La entrada del JSON tiene `label`, `glow` (`#RRGGBB`), `idleStyle` válido y, si aporta una acción propia, `effect`.
- [ ] El recuento de `test/kio-icons.test.ts` está actualizado.
- [ ] `npm run build:web`, `npm test` y `npm run typecheck` en verde.
- [ ] Revisado en Ajustes → Kio, en tema claro y oscuro, en todos los estados de la vista previa.
