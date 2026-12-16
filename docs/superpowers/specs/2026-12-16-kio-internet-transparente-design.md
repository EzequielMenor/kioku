# Kio: internet, transparencia y carácter (diseño)

Estado: aprobado por el usuario (2026-12-16).

## Context

Kio ya trabaja de forma autónoma dentro de Kioku, pero el chat rápido del Mac se quedó atrás: no tiene internet, no admite archivos, enseña una sola línea de estado, no deja cambiar de modelo y el personaje apenas reacciona. Las referencias son Dots (OpenAI) y Muse (Meta). Se toma de ellas el agente que busca, trabaja y enseña lo que hace, no el control total del ordenador.

**Decidido por el usuario**
- Alcance: Kioku + internet. No controla el Mac ni lee carpetas.
- Buscador sin clave de serie; clave propia opcional (Tavily o Brave).
- Se le puede pasar: texto y PDF, imágenes y capturas, texto seleccionado en otra app.
- Carácter: vivo pero discreto.

**Sería un fracaso si** añade ruido, si inventa datos de uso o si una web o nota hostil consigue sacar contenido de las notas.

## Cómo quedará el chat

```
┌────────────────────────────────────────┐
│ (• •) Kio  · Buscando en internet…  + ⋯ ✕│
├────────────────────────────────────────┤
│                 ¿Qué novedades trae X? │
│ ▾ Trabajando · 6 s                     │
│    ✓ Buscó «novedades X»               │
│    ✓ Leyó ejemplo.com                  │
│    ● Escribiendo Notas/X.md            │
│    ▸ Razonamiento                      │
│ Respuesta con formato y enlaces        │
│ Fuentes: ejemplo.com · otro.org        │
│ Creó «Notas/X.md»            Deshacer  │
├────────────────────────────────────────┤
│ [informe.pdf ×] [Selección de Safari ×]│
│ Escribe a Kio…                         │
│ +   deepseek-v4.1-flash ▾   ◔ 18 %   ↑ │
└────────────────────────────────────────┘
```

- Al terminar, los pasos se pliegan en una línea: «3 pasos · 12 s · 8,2k tokens».
- La cabecera pasa de cinco iconos a tres. Concentración, abrir en Kioku y ocultar van al menú `⋯`.
- El modelo baja al pie. «Remoto» pasa de alarma roja a una marca discreta con explicación.
- El cuadro de texto empieza en una línea y crece (hoy ocupa todo el alto disponible).
- Vacío: tres sugerencias que se pueden pulsar.

## Fases

Cada fase acaba con sus pruebas en verde. TDD en la lógica.

### 1. Transparencia y modelo (daemon)
- **Pasos reales.** Hoy `assistant.tool` se emite cuando la herramienta ya ha terminado. `AssistantTools.callNow` (`src/assistant/tools.ts`) avisará al empezar y al acabar, con texto legible, resultado y duración. `CompanionHub.begin` (`src/server/companion.ts`) los reúne y emite `assistant.step`.
- **Razonamiento.** `readCompletionStream` y `readOllamaStream` (`native-engine.ts`) emiten el que envíe el proveedor (`reasoning_content`, `reasoning`, `thinking`, `<think>`). Plegado por defecto; se guarda recortado.
- **Uso y contexto.** Tokens del proveedor (`stream_options.include_usage`; `prompt_eval_count` en Ollama). Si un servidor rechaza esa opción, se repite sin ella. El porcentaje solo aparece si se conoce la ventana del modelo (catálogo o `num_ctx`); si no, solo los tokens.
- `StoredMessage` gana `steps`, `thinking`, `usage`, `model` y `sources`, todos opcionales: las conversaciones antiguas siguen abriendo.
- **Cambiar de modelo desde el chat.** Rutas nuevas `GET /api/assistant/model/options` y `POST /api/assistant/model/select`, apoyadas en `ModelManagement.save`. La credencial del compañero solo podrá elegir entre proveedores ya configurados: ni claves ni direcciones nuevas. Recientes arriba y búsqueda. Pasar de local a remoto pide confirmación. Se aplica al siguiente mensaje.
- Con el motor Hermes habrá pasos, pero no razonamiento ni tokens: no los entrega.

### 2. Internet (daemon, `src/assistant/web.ts` nuevo)
- **`web_search`**: Tavily sin clave (`X-Tavily-Access-Mode: keyless`) y Firecrawl sin clave como reserva. Con clave propia, Tavily o Brave. Ninguno de los dos publica su límite diario sin clave, así que lo primero es probarlos de verdad. Al agotarse, Kio lo dice y sugiere poner una clave.
- **`read_web_page`**: descarga propia y conversión a texto, sin dependencias nuevas. Las páginas que exigen JavaScript o iniciar sesión darán un aviso claro.
- **Protección**
  - Solo http(s) públicos: nada de localhost, red privada ni Tailscale, comprobado también en cada redirección y contra la IP a la que se conecta. Con límite de tamaño y tiempo.
  - Solo abre direcciones que hayan aparecido tal cual en tu mensaje, en resultados, en páginas leídas o en notas no modificadas en esa petición. Así el modelo no puede fabricar una URL con contenido de tus notas.
  - Lo leído se marca como dato, no instrucción. Tras leer una web, esa petición no puede crear ni cambiar rutinas.
  - **Límite que queda:** las palabras de búsqueda las elige el modelo y salen de tu Mac. Se limitan en longitud y siempre se ven en los pasos.
- Las rutinas pueden usar internet. El móvil no, en esta entrega.
- Ajustes: interruptor «Kio puede usar internet» (activado) y clave opcional en el `credentials.env` existente, fuera de la bóveda.
- Actualizar `soulText` (`engine.ts`), que hoy le dice que no tiene navegador: cuándo buscar y citar fuentes.

### 3. Chat nuevo (Mac y web)
- Mac: `ConversationView.swift` se divide en cabecera, mensajes, pasos y cuadro de texto. Respuestas con formato y enlaces (hoy sale texto plano) y «Deshacer todo», que solo existe en la web. Estado en `KiokuKit/Store.swift`.
- Web: los mismos pasos, selector y contexto en `companion.tsx` y `assistant.tsx`, con componentes compartidos. Importa porque, con Kioku delante, el Kio que ves es el de la web.

### 4. Pasarle información
- `POST /api/assistant/attachments` recibe el archivo (máx. 20 MB); `ask` lleva solo sus identificadores.
- Extracción local única: el daemon llama al binario de la app con `--extract-text` (PDFKit y Vision para OCR), igual que ya existe `--render-iconset`. Sin la app de Mac, solo archivos de texto.
- Si consta que el modelo ve imágenes, recibe la imagen; si no, el texto del OCR.
- Al modelo va el principio del documento; el resto lo pide con `read_attachment`.
- Entrada: botón `+`, pegar, y arrastrar al chat o encima de Kio. Se guardan en `.kioku/attachments/`, 30 días (24 h si no se envían).
- **Texto seleccionado:** al pulsar ⌥⌘K aparece como etiqueta que puedes quitar; no se envía hasta que envías tú. Se ignoran los campos de contraseña. El permiso se pide la primera vez.
- La app va firmada sin certificado, así que macOS puede volver a pedir ese permiso tras cada actualización. Por eso se añade también «Preguntar a Kio» en el menú Servicios, que no lo necesita.

### 5. Kio más vivo
- Mantiene su diseño. `character.json` sigue siendo la única fuente; se actualizan `Face.swift` y `companion-face.ts`.
- Mira el cursor cuando está cerca y el cuadro de texto mientras escribes.
- Gestos distintos al buscar, leer y escribir, desde un campo `activity` nuevo en `AgentSnapshot`.
- Reacciona al pasar el ratón, al arrastrarlo (se estira y aterriza) y al acercarle un archivo.
- Se duerme tras 10 minutos sin uso y repinta menos que ahora.
- Respeta «reducir movimiento» y el modo concentración. Linux conserva los gestos actuales.

## Fuera de este trabajo
Correo, compras, controlar el Mac, leer carpetas, voz, varios agentes y coste en dinero.

## Cuidado con
- Hay cambios sin commit del progreso de actualización (`updates.ts`, `updates.test.ts`, `app.css`, `update-panel.tsx`). No se tocan; los estilos nuevos van en `companion.css`.
- Al empezar, guardar este diseño en `docs/superpowers/specs/`, registrar las tareas en `odd/tasks/` y actualizar `07-assistant-spec.md`. Usar `next_work` de JARV si ProjectOS responde.
- Sin commits, push ni instalación en `/Applications` hasta que lo pidas.

## Verificación
1. `npm test`, `npm run typecheck`, `npm run build:web` y `swift test --package-path macos`.
2. Pruebas propias: direcciones privadas y redirecciones, URL fabricada, rutina tras leer una web, lista blanca del compañero, servidor sin datos de uso, conversación antigua, adjunto ilegible o demasiado grande.
3. Revisión independiente de las fases 2 y 4 (seguridad y persistencia).
4. App real con bóveda y `KIOKU_HOME` temporales, con `SmokeDriver` para las capturas en claro y oscuro: buscar y crear una nota con fuentes, pasar un PDF y una captura, usar una selección, cambiar de modelo, detener y «Deshacer todo».
5. Un encargo con DeepSeek y otro con Ollama, y el consumo de CPU de Kio en reposo antes y después.
