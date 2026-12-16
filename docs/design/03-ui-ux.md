# UI/UX

## Principios visuales
- Minimalista, denso en información útil, silencioso. Una sola acción primaria por pantalla.
- Tema oscuro por defecto con soporte claro (`prefers-color-scheme`); tokens en `:root`. Sin animaciones decorativas (solo transiciones ≤120 ms de estado).
- **Sistema visual «tinta y papel» (0.5.1, D-20):** tinta cálida (oscuro) y papel crema (claro), un solo acento índigo (藍), esquinas de 4–8 px, líneas finas y espacio generoso. Una sola familia sans del sistema para títulos, texto y código (`web/src/typography.css`; sustituye a la serif Shippori Mincho). Marca: sello 記 (hanko). Sin decoración «de postal»: lo japonés se nota en el vacío y el ritmo, no en adornos. Contraste mínimo 4.5:1 en texto.
- Mouse opcional: todo es alcanzable por teclado y se anuncia en un pie de atajos contextual.

## Estructura del escritorio
Las mismas ideas que el iPhone (una acción clara, listas agrupadas, lo secundario guardado) con sitio para ver más a la vez.
```
┌────────────┬──────────────────────────────────┬──────────────┐
│ 記 Kioku   │  (vista principal)               │ Ficha        │
│ [ Anotar ] │                                  │  qué es      │
│ [ Buscar ] │                                  │  campos      │
│ Hoy        │                                  │  vista previa│
│ Notas    2 │                                  │  acciones    │
│ Kio      1 │                                  │              │
│ Tareas     │                                  │              │
│ Calendario │                                  │              │
│ Organizar  │                                  │              │
│  Proyectos │                                  │              │
│  Bases     │                                  │              │
│ Ajustes  ⛓ │                                  │              │
└────────────┴──────────────────────────────────┴──────────────┘
```
- **Ficha lateral:** se abre al pulsar una tarea o algo sin organizar; no tapa la lista. Cada cambio se guarda solo. Esc la cierra. Por debajo de 1100 px se superpone; por debajo de 721 px no existe y se usa el formulario.
- **Menú «⋯»:** toda acción secundaria de una fila, tarjeta o cabecera vive ahí. Ninguna fila lleva un botón destructivo a la vista.
- **Estilo:** `web/src/desktop.css`, todo dentro de `min-width: 721px`; el móvil no depende de él.
- La franja de foco solo existe durante una sesión.

## Pantalla "Hoy"
1. **Título:** la fecha de hoy.
2. **Columna principal:** caja de Kio, siguiente paso (con sus razones en una línea y «Otras opciones»), Retomar y lo último de Kio.
3. **Columna lateral:** agenda de hoy, pendiente (vencidas y propuestas), sin organizar y hábitos.

## Quick (ventana flotante)
- 640×(auto) px, centrada, sin decoración, esquinas redondeadas, un `input` de 18 px y una lista de resultados/ayuda debajo. Fondo opaco (sin blur: rendimiento en WebKit/Chromium sobre Intel iGPU).
- Pista inferior cambia según el prefijo (`t` tarea · `d` decisión · `/` buscar).
- Esc cierra; el texto no enviado se conserva 60 s.

## Teclado (v1)
| Tecla | Acción |
|---|---|
| `Ctrl+K` | Paleta: buscar + comandos |
| `g h` / `g b` / `g p` / `g t` / `g n` / `g d` | Ir a Hoy / Bandeja / Proyectos / Tareas / Notas / Diario |
| `c` | Captura (abre Quick embebido) |
| `f` | Empezar/terminar foco |
| `j`/`k`, `Enter`, `x`, `e` | Moverse, abrir, descartar/hecho, editar en listas |
| `Ctrl+S` | Guardar (también autoguardado a 800 ms) |
| `[[` | Autocompletar enlace en el editor |
| `Ctrl+\` | Mostrar/ocultar panel de contexto |
| `?` | Ayuda de atajos |

## Editor
CodeMirror 6 en modo Markdown: resaltado de sintaxis, `[[` con autocompletado y clic/`Ctrl+Enter` para seguir enlaces, listas y casillas `- [ ]`, plegado por encabezado. Edita **el archivo real**; no hay "vista previa" separada en v1 (la decoración en línea de títulos/énfasis hace de preview ligero). Frontmatter se edita en un panel de propiedades tipado, no a mano (aunque el texto puro sigue accesible).

## Accesibilidad
Contraste AA en ambos temas, foco visible siempre, roles ARIA en lista/diálogo, respeta `prefers-reduced-motion`.

## Contenido y tono (UX copy)
Español, directo, sin exclamaciones ni mascota. Verbos en infinitivo en botones ("Empezar foco"). Errores dicen qué pasó y qué hacer ("No se pudo guardar: el archivo cambió fuera de Kioku. Ver diferencias").
