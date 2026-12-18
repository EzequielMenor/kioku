// Portada de presentación, novedades, guía de instalación (Mac/Linux/iPhone) y nota sobre Kioku Cloud.
import { useLayoutEffect, useRef, useState } from "preact/hooks";
import { SEAL_PATH } from "./seal.ts";
import { landingThemeLabel, nextLandingTheme } from "./landing-theme.ts";
import {
  GITHUB_RELEASES_URL,
  TESTFLIGHT_APP_STORE_URL,
  TESTFLIGHT_URL,
  publicTestFlightUrl,
} from "./landing-links.ts";

const Seal = () => (
  <svg class="seal" viewBox="12 12 76 76" aria-hidden="true">
    <rect x="12" y="12" width="76" height="76" rx="9" />
    <path d={SEAL_PATH} />
  </svg>
);

const DEMO_TOUR: { title: string; badge: string; desc: string; route: string }[] = [
  {
    title: "Hoy y sesiones de Foco",
    badge: "Priorización explicable",
    desc: "Sugiere el siguiente paso explicando el porqué (fecha límite, prioridad, proyecto activo) y guarda checkpoints para retomar donde lo dejaste.",
    route: "/hoy",
  },
  {
    title: "Proyectos con contexto vivo",
    badge: "Decisiones + Bitácora",
    desc: "Cada proyecto reúne su objetivo, decisiones tomadas, último checkpoint, tareas abiertas y el payload exacto que vería una IA.",
    route: "/proyecto/Proyectos/Lanzamiento de Kioku Cloud.md",
  },
  {
    title: "Calendario de bloques y huecos",
    badge: "Día y Semana",
    desc: "Consulta las citas y los bloques de trabajo que organiza Kio. Mira qué tienes hoy y dónde te queda tiempo libre.",
    route: "/calendario",
  },
  {
    title: "Bases de datos sobre Markdown",
    badge: "Tabla · Tablero · Lista",
    desc: "Vistas tipo Notion calculadas al vuelo sobre el frontmatter YAML de tus notas, sin bases de datos propietarias.",
    route: "/bases/Bases/Biblioteca técnica.md",
  },
  {
    title: "Grafo interactivo de notas",
    badge: "Enlaces [[wikilink]]",
    desc: "Visualiza cómo se conectan tus ideas, proyectos y lecturas en un motor de fuerzas propio sobre canvas.",
    route: "/grafo",
  },
  {
    title: "Kio y sus propuestas",
    badge: "Cambios reversibles",
    desc: "Cuéntale a Kio lo que necesitas en Captura rápida. Puedes deshacer sus cambios y revisar las propuestas de borrado.",
    route: "/propuestas",
  },
];

const FEATURES: { badge: string; title: string; desc: string }[] = [
  {
    badge: "31 diseños · WebGL",
    title: "Kio Clásico, ahora un bot de pelo en 3D",
    desc: "El diseño por defecto elige entre 10 formas 3D y 6 colores más color libre; los otros 30 diseños se conservan. Gira la cabeza hacia lo que escribes, parpadea, se duerme y respeta «reducir movimiento». Se ve en 3D en la web, el Mac y el iPhone; en Linux se usa un fotograma exacto del nuevo Clásico.",
  },
  {
    badge: "iOS 17+ · TestFlight",
    title: "App nativa para iPhone, también sin conexión",
    desc: "Hoy, Notas, Kio, Tareas y Agenda con navegación propia. Captura ideas, edita notas con barra de formato, conversa con Kio viendo su progreso, explora el grafo y filtra tus notas por carpeta y etiqueta. Lee y escribe sin red y envía lo pendiente al volver.",
  },
  {
    badge: "SwiftUI + Kio flotante",
    title: "Kioku.app para macOS",
    desc: "Kio flota sobre tus ventanas y en todos los escritorios, responde con ⌥⌘K y nunca roba el foco. Kioku.app abre la interfaz completa en una ventana nativa, vive en la barra de menús y arranca con launchd usando el mismo daemon que Linux y la web.",
  },
  {
    badge: "Lenguaje natural",
    title: "Una sola Captura rápida con Kio",
    desc: "Cuéntale lo que quieres guardar o cambiar y Kio crea o ajusta tareas, citas, notas y filas de bases. Si no está disponible, el texto queda a salvo en Sin organizar. Lo reversible trae Deshacer y lo crítico pasa por Propuestas para que lo apruebes tú.",
  },
  {
    badge: "Captura, notas y tareas en cola",
    title: "Sin conexión de verdad en el iPhone",
    desc: "Consulta y edita notas ya abiertas, guarda capturas y marca tareas aunque no haya red. La cola reintenta al volver la conexión y no duplica envíos; si una nota cambió en el Mac, conserva el original y crea una copia de conflicto. En la web instalada (PWA) también recibes avisos push cifrados.",
  },
  {
    badge: "Editor sin símbolos",
    title: "Notas con formato a la vista",
    desc: "Títulos, negritas, listas y casillas se ven ya formateados; las marcas solo asoman en gris en la línea que escribes. Barra con nombres (Título, Negrita, Lista, Casilla…), Intro que sigue listas y casillas, Deshacer y Rehacer, modo Sin distracciones, buscador y papelera con Restaurar.",
  },
  {
    badge: "Ollama · OpenAI-compatible · Hermes",
    title: "Kio con modelo local o remoto",
    desc: "Habla directo con Ollama (qwen3.5:9b) o cualquier endpoint compatible con OpenAI, o usa Hermes con Codex u otros proveedores. Su memoria es visible y editable, los permisos de herramientas los impone el servidor y, si quieres, Kio puede escribirte primero con rutinas de agenda, recuerdos e intereses.",
  },
  {
    badge: "Tabla · Tablero · Lista · Grafo",
    title: "Bases, calendario, grafo y búsqueda",
    desc: "Bases calculadas sobre frontmatter YAML, calendario Día y Semana con bloques y citas, grafo interactivo de enlaces, tareas agrupadas por cuándo tocan y búsqueda que encuentra notas aunque no escribas todas las palabras. Todo derivado de tus archivos Markdown.",
  },
  {
    badge: "127.0.0.1 · clave · móvil revocable",
    title: "Privacidad local-first, sin cuentas ni telemetría",
    desc: "Tus datos son archivos .md y un índice SQLite reconstruible. La API local exige una clave, cada dispositivo móvil recibe un permiso limitado y revocable al instante, las carpetas privadas nunca salen del Mac y el móvil se conecta por HTTPS privado con Tailscale, sin abrir puertos públicos.",
  },
];

const IPHONE_STEPS: { step: string; title: string; desc: string }[] = [
  {
    step: "01",
    title: "Instala TestFlight en el iPhone",
    desc: "Descárgalo gratis desde la App Store. La beta de Kioku se instala y actualiza desde ahí con su invitación o enlace público.",
  },
  {
    step: "02",
    title: "Prepara el Mac y Tailscale",
    desc: "Kioku y Tailscale en el Mac y el iPhone con la misma cuenta. En Kioku del Mac abre Ajustes → Conexiones y sincronización → Activar acceso privado.",
  },
  {
    step: "03",
    title: "Empareja el iPhone con el QR",
    desc: "En esa misma pantalla pulsa Añadir dispositivo, abre Kioku en el iPhone y escanea el código QR (también puedes pegar el enlace de un solo uso). El código dura 5 minutos.",
  },
  {
    step: "04",
    title: "Úsalo con o sin red",
    desc: "La app lee y escribe en el Mac cuando hay conexión; sin red conserva notas abiertas, capturas y cambios de tareas y los envía cuando vuelve.",
  },
];

const INSTALL_STEPS: { step: string; title: string; desc: string; cmd: string }[] = [
  {
    step: "01",
    title: "Clona el repositorio y construye la interfaz",
    desc: "Requiere Node.js 24+ (ejecuta TypeScript nativo en el daemon sin pasos de compilación pesados).",
    cmd: "git clone https://github.com/EzequielMenor/kioku.git\ncd kioku\nnpm install && npm run build:web",
  },
  {
    step: "02",
    title: "Abre el espacio de trabajo o captura desde la terminal",
    desc: "El daemon arranca en 127.0.0.1 y crea tu bóveda de archivos Markdown en ~/Documents/Kioku (configurable con KIOKU_HOME).",
    cmd: "./bin/kioku open\n./bin/kioku add \"t Revisar arquitectura !mañana @Kioku p1\"",
  },
  {
    step: "03",
    title: "Opcional: servicio automático y móvil con Tailscale",
    desc: "Activa el arranque con tu sesión de usuario (systemd en Linux o launchd en macOS) o genera un código QR con credencial limitada y revocable para tu iPhone, iPad u otro equipo.",
    cmd: "./bin/kioku service install\n./bin/kioku pair",
  },
  {
    step: "04",
    title: "Opcional: importa tus notas desde Obsidian",
    desc: "Copia de solo lectura a Notas/Importado/ con informe de enlaces rotos. Tu bóveda original de Obsidian no se modifica nunca.",
    cmd: "./bin/kioku import-obsidian ~/Documentos/MiVaultObsidian --yes",
  },
];

function CopyCode({ code }: { code: string }) {
  const [copied, setCopied] = useState(false);
  const copy = () => {
    void navigator.clipboard?.writeText(code);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 2000);
  };
  return (
    <div class="landing-code">
      <pre><code>{code}</code></pre>
      <button type="button" class="mini copy-btn" onClick={copy}>{copied ? "✓ Copiado" : "Copiar"}</button>
    </div>
  );
}

export function DemoBar({ onReset, onLanding, onExit }: { onReset(): void; onLanding(): void; onExit?(): void }) {
  return (
    <div class="demobar" role="region" aria-label="Modo demostración">
      <span class="demobar-badge">Modo demo</span>
      <span class="demobar-text">Estás probando Kioku en vivo con datos de ejemplo guardados solo en tu navegador.</span>
      <div class="demobar-actions">
        {onExit && <button type="button" class="mini" onClick={onExit}>Salir de la demo</button>}
        <button type="button" class="mini" onClick={onReset}>Restaurar datos de prueba</button>
        <button type="button" class="mini accent-btn" onClick={onLanding}>Cómo instalar →</button>
      </div>
    </div>
  );
}

export function LandingView({
  theme,
  setTheme,
  onStartDemo,
}: {
  theme: string;
  setTheme(t: string): void;
  onStartDemo(route?: string): void;
}) {
  const [cloudModal, setCloudModal] = useState(false);
  const cloudBox = useRef<HTMLDivElement>(null);
  const cloudReturn = useRef<HTMLElement | null>(null);
  const testFlightUrl = publicTestFlightUrl(TESTFLIGHT_URL);

  useLayoutEffect(() => {
    if (!cloudModal) return;
    const first = cloudBox.current?.querySelector<HTMLElement>("button");
    first?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.preventDefault(); setCloudModal(false); return; }
      if (e.key !== "Tab" || !cloudBox.current) return;
      const els = [...cloudBox.current.querySelectorAll<HTMLElement>("button, a[href]")].filter((x) => !x.hasAttribute("disabled"));
      if (!els.length) return;
      const head = els[0], tail = els[els.length - 1];
      if (e.shiftKey && document.activeElement === head) { e.preventDefault(); tail.focus(); }
      else if (!e.shiftKey && document.activeElement === tail) { e.preventDefault(); head.focus(); }
    };
    addEventListener("keydown", onKey);
    return () => {
      removeEventListener("keydown", onKey);
      if (cloudReturn.current?.isConnected) cloudReturn.current.focus();
    };
  }, [cloudModal]);

  const scrollTo = (id: string) => {
    document.getElementById(id)?.scrollIntoView({ behavior: "smooth" });
  };

  return (
    <div class="landing">
      <header class="landing-nav">
        <div class="landing-nav-inner">
          <a href="#/inicio" class="brand landing-brand"><Seal />Kioku</a>
          <nav class="landing-links" aria-label="Secciones de la portada">
            <button type="button" class="link" onClick={() => scrollTo("novedades")}>Novedades</button>
            <button type="button" class="link" onClick={() => scrollTo("explorar")}>Explorar demo</button>
            <button type="button" class="link" onClick={() => scrollTo("iphone")}>iPhone</button>
            <button type="button" class="link" onClick={() => scrollTo("instalar")}>Instalar</button>
            <button type="button" class="link" onClick={() => scrollTo("cloud")}>Kioku Cloud</button>
          </nav>
          <div class="landing-cta-group">
            <button
              type="button"
              class="mini"
              onClick={() => setTheme(nextLandingTheme(theme, matchMedia("(prefers-color-scheme: dark)").matches))}
              aria-label="Cambiar tema visual"
            >
              Tema: {landingThemeLabel(theme)}
            </button>
            <button type="button" class="primary" onClick={() => onStartDemo("/hoy")}>
              Probar demo en vivo →
            </button>
          </div>
        </div>
      </header>

      <main class="landing-main">
        {/* ── Hero ── */}
        <section class="landing-hero">
          <div class="eyebrow">Segundo cerebro local-first · Markdown + SQLite FTS5 + IA con aprobación</div>
          <h1 class="landing-title">Tus ideas, proyectos y calendario en archivos Markdown que te pertenecen.</h1>
          <p class="landing-lead">
            <strong>Kioku (記)</strong> reúne captura rápida en lenguaje natural, notas con un editor limpio, bases de datos,
            calendario de bloques, grafo de enlaces y un asistente, <strong>Kio</strong>, que propone y tú apruebas. Vive en tu equipo
            con apps nativas para <strong>Mac</strong> e <strong>iPhone (TestFlight)</strong>, interfaz web y acceso privado por Tailscale.
            Pruébalo ahora mismo en el navegador con datos de ejemplo o instálalo gratis; un servicio alojado, <strong>Kioku Cloud</strong>,
            es solo una idea planificada: hoy no existe ningún servicio alojado.
          </p>
          <div class="landing-hero-btns">
            <button type="button" class="primary btn-lg" onClick={() => onStartDemo("/hoy")}>
              Probar demo interactiva (con datos de prueba) →
            </button>
            <button type="button" class="btn-lg" onClick={() => scrollTo("instalar")}>
              Instalar gratis en mi equipo
            </button>
            <button type="button" class="btn-lg" onClick={() => scrollTo("iphone")}>
              Kioku en iPhone (TestFlight)
            </button>
          </div>
          <div class="landing-QuickPills">
            <span class="muted small">Saltar directo a una vista de la demo:</span>
            <button type="button" class="pill accent" onClick={() => onStartDemo("/hoy")}>Hoy y Foco</button>
            <button type="button" class="pill" onClick={() => onStartDemo("/calendario")}>Calendario</button>
            <button type="button" class="pill" onClick={() => onStartDemo("/bases/Bases/Biblioteca técnica.md")}>Bases (Tabla / Kanban)</button>
            <button type="button" class="pill" onClick={() => onStartDemo("/grafo")}>Grafo de notas</button>
            <button type="button" class="pill" onClick={() => onStartDemo("/asistente")}>Kio · Asistente IA</button>
            <button type="button" class="pill" onClick={() => onStartDemo("/propuestas")}>Propuestas</button>
          </div>
        </section>

        {/* ── Novedades ── */}
        <section id="novedades" class="landing-section">
          <div class="eyebrow">Todo lo nuevo · Web, Mac, Linux e iPhone</div>
          <h2>Lo que ya puedes hacer con Kioku</h2>
          <p class="muted">
            Un mismo espacio local-first en todas tus pantallas. Kio es el punto de entrada para capturar y organizar; las apps
            nativas de Mac e iPhone llevan Kio, tus notas y tu agenda contigo, también cuando se cae la red.
          </p>
          <div class="landing-grid">
            {FEATURES.map((item) => (
              <article key={item.title} class="card landing-card landing-feature">
                <span class="chip accent">{item.badge}</span>
                <h3>{item.title}</h3>
                <p class="muted">{item.desc}</p>
              </article>
            ))}
          </div>
        </section>

        {/* ── Explorar vistas de la Demo ── */}
        <section id="explorar" class="landing-section">
          <div class="eyebrow">Demo 100 % funcional en el navegador</div>
          <h2>Haz clic en cualquier módulo para probarlo con datos de ejemplo</h2>
          <p class="muted">
            En la demo puedes escribir notas, probar la captura rápida y explorar el calendario, las tareas y los proyectos.
            Los datos de prueba se guardan en tu navegador. Para que Kio los organice necesitas configurar un modelo en tu instalación.
          </p>
          <div class="landing-grid">
            {DEMO_TOUR.map((item) => (
              <article key={item.route} class="card landing-card" onClick={() => onStartDemo(item.route)}>
                <div class="row" style="margin-top:0;justify-content:space-between">
                  <span class="chip accent">{item.badge}</span>
                  <span class="muted small">Abrir en demo →</span>
                </div>
                <h3>{item.title}</h3>
                <p class="muted">{item.desc}</p>
              </article>
            ))}
          </div>
        </section>

        {/* ── iPhone (TestFlight) ── */}
        <section id="iphone" class="landing-section">
          <div class="eyebrow">App nativa · iOS 17+ · Beta por TestFlight</div>
          <h2>Kioku también vive en tu iPhone</h2>
          <p class="muted">
            La app nativa se distribuye por <strong>TestFlight</strong> y trabaja con el Mac como servidor privado: tu bóveda sigue
            siendo una carpeta de Markdown en tu ordenador. El iPhone se empareja por HTTPS a través de Tailscale y guarda una
            copia local para consultar, capturar y editar sin conexión.
          </p>
          <div class="landing-split">
            <article class="card landing-card landing-feature landing-phone-card">
              <div class="row" style="margin-top:0;justify-content:space-between">
                <span class="chip accent">{testFlightUrl ? "Beta pública · TestFlight" : "Beta por invitación · TestFlight"}</span>
                <span class="muted small">iOS 17 o posterior</span>
              </div>
              <h3>Kioku para iPhone</h3>
              <p class="muted">
                Captura rápida en una hoja compacta, notas con editor y barra de formato, chat con Kio y su progreso, grafo de
                enlaces, filtros por carpeta y etiqueta, tareas, agenda y una bandeja que espera a que vuelva la conexión.
              </p>
              {testFlightUrl ? (
                <a class="btn-primary" href={testFlightUrl} target="_blank" rel="noopener noreferrer">
                  Instalar Kioku en el iPhone (TestFlight) ↗
                </a>
              ) : (
                <div class="landing-phone-pending" role="status">
                  <strong>El enlace público de TestFlight está en preparación.</strong>
                  <span>Mientras tanto, la beta se instala desde una invitación de TestFlight.</span>
                </div>
              )}
              <div class="row" style="margin-top:0">
                <a class="btn-secondary btn-sm" href={TESTFLIGHT_APP_STORE_URL} target="_blank" rel="noopener noreferrer">
                  Abrir TestFlight en la App Store ↗
                </a>
              </div>
              <p class="muted small">
                Empieza instalando TestFlight en el iPhone. Para las funciones más nuevas del iPhone —captura directa, filtros y
                progreso de Kio— necesitas Kioku 0.9.0 en el Mac; el grafo, las notas sin conexión y el resto siguen funcionando con
                un Mac anterior.
              </p>
            </article>

            <ol class="landing-phone-steps">
              {IPHONE_STEPS.map((s) => (
                <li key={s.step} class="landing-phone-step">
                  <span class="step-num">{s.step}</span>
                  <div>
                    <h3>{s.title}</h3>
                    <p>{s.desc}</p>
                  </div>
                </li>
              ))}
            </ol>
          </div>
        </section>

        {/* ── Instalación local ── */}
        <section id="instalar" class="landing-section">
          <div class="eyebrow">Open Source · Licencia MIT · 100 % Local</div>
          <h2>Instala Kioku en tu equipo</h2>
          <p class="muted">
            Elige la versión que quieras usar. En Mac y Linux, Kioku avisa cuando sale una versión nueva y la instala desde
            Ajustes → Actualizaciones sin tocar tus notas, tus claves, tus conversaciones ni tus dispositivos emparejados.
          </p>

          <div class="landing-grid">
            <article class="card landing-card landing-feature landing-channel">
              <div class="row" style="margin-top:0;justify-content:space-between">
                <span class="chip accent">macOS 13+ · Apple Silicon</span>
                <span class="muted small">app nativa</span>
              </div>
              <h3>Kioku.app para Mac</h3>
              <p class="muted">
                Descarga el DMG de la última versión publicada, arrastra Kioku.app a Aplicaciones y ábrelo la primera vez con
                clic derecho → Abrir (firma local sin notarizar). Incluye Kio flotante, ventana nativa y arranque con launchd.
              </p>
              <a class="btn-primary btn-sm" href={GITHUB_RELEASES_URL} target="_blank" rel="noopener noreferrer">
                Descargar la última versión ↗
              </a>
            </article>

            <article class="card landing-card landing-feature landing-channel">
              <div class="row" style="margin-top:0;justify-content:space-between">
                <span class="chip">Linux · macOS Intel</span>
                <span class="muted small">instalador</span>
              </div>
              <h3>Linux y macOS Intel</h3>
              <p class="muted">
                Usa el comando de instalación de la última versión publicada: instala en tu carpeta de usuario, prepara Node si
                hace falta, añade el servicio de usuario y, si hay herramientas de Xcode, compila también Kioku.app con Kio.
              </p>
              <a class="btn-secondary btn-sm" href={GITHUB_RELEASES_URL} target="_blank" rel="noopener noreferrer">
                Ver la última versión publicada ↗
              </a>
            </article>

            <article class="card landing-card landing-feature landing-channel">
              <div class="row" style="margin-top:0;justify-content:space-between">
                <span class="chip">Node 24+ · MIT</span>
                <span class="muted small">código abierto</span>
              </div>
              <h3>Desde el código fuente</h3>
              <p class="muted">
                Clona el repositorio, construye la interfaz y ejecuta el daemon local. Tus notas quedan en ~/Documents/Kioku o en
                la carpeta que elijas; si ya usas Obsidian, puedes importar una copia sin modificarla.
              </p>
              <button type="button" class="btn-sm" onClick={() => scrollTo("instalar-pasos")}>
                Ver los pasos desde código ↓
              </button>
            </article>
          </div>

          <div id="instalar-pasos" class="landing-steps">
            {INSTALL_STEPS.map((s) => (
              <div key={s.step} class="card landing-step">
                <div class="landing-step-head">
                  <span class="step-num">{s.step}</span>
                  <div>
                    <h3>{s.title}</h3>
                    <p class="muted small">{s.desc}</p>
                  </div>
                </div>
                <CopyCode code={s.cmd} />
              </div>
            ))}
          </div>
        </section>

        {/* ── Kioku Cloud (planificado) ── */}
        <section id="cloud" class="landing-section">
          <div class="eyebrow">Planificado · aún no disponible</div>
          <h2>Kioku Cloud: una idea, no un servicio</h2>
          <p class="muted">
            Hoy Kioku solo se usa en tu propio equipo, en tu iPhone emparejado con tu Mac o en esta demo del navegador. No existe
            ningún servicio alojado, ni cuentas, ni planes de pago. Si algún día existe, tu bóveda seguirá siendo una carpeta de
            archivos Markdown estándar.
          </p>

          <div class="pricing-grid">
            <div class="card pricing-card">
              <div class="eyebrow">Disponible hoy</div>
              <h3>Kioku en tu equipo</h3>
              <div class="price-tag">Gratis <span class="muted small">· código abierto (MIT)</span></div>
              <p class="muted small">Ideal si usas macOS o Linux y quieres ejecutar el daemon en tu propio portátil, servidor casero o Mac.</p>
              <ul class="pricing-list">
                <li>✓ Archivos <code>.md</code> con frontmatter YAML e índice SQLite FTS5 en tu disco</li>
                <li>✓ Web, app nativa de macOS y app de iPhone por TestFlight</li>
                <li>✓ Captura rápida con Kio, sesiones de foco, propuestas y Deshacer</li>
                <li>✓ Bases, calendario, grafo, tareas, papelera y búsqueda</li>
                <li>✓ Kio con Ollama local u otro proveedor remoto configurable</li>
                <li>✓ Acceso privado desde el móvil con Tailscale, sin abrir puertos</li>
              </ul>
              <div class="row">
                <button type="button" onClick={() => scrollTo("instalar")}>Ver formas de instalar</button>
                <button type="button" class="subtle" onClick={() => onStartDemo("/hoy")}>Probar demo</button>
              </div>
            </div>

            <div class="card pricing-card featured">
              <div class="row" style="margin-top:0;justify-content:space-between">
                <div class="eyebrow" style="color:var(--accent);margin:0">Servidor alojado · sin instalar nada</div>
                <span class="chip accent">Planificado</span>
              </div>
              <h3>Kioku Cloud</h3>
              <p class="muted small">
                Idea en estudio: un servidor alojado por terceros para entrar desde cualquier dispositivo sin instalar nada. Sin fecha, sin precio y sin
                lista de espera.
              </p>
              <ul class="pricing-list">
                <li>· No hay servicio alojado disponible</li>
                <li>· No hay cuentas, planes ni cobros</li>
                <li>· Esta página no recoge correos ni ningún otro dato tuyo</li>
              </ul>
              <div class="row">
                <button type="button" onClick={(e) => { cloudReturn.current = e.currentTarget; setCloudModal(true); }}>Más información</button>
                <button type="button" class="primary" onClick={() => onStartDemo("/hoy")}>Probar la demo</button>
              </div>
            </div>
          </div>
        </section>
      </main>

      <footer class="landing-footer">
        <div class="landing-nav-inner">
          <div class="muted small">
            <strong>Kioku (記)</strong> — Segundo cerebro local-first en Markdown · Diseño «Tinta y Papel»
          </div>
          <div class="row" style="margin:0">
            <button type="button" class="link small" onClick={() => onStartDemo("/hoy")}>Abrir demo interactiva</button>
            <span class="muted">·</span>
            <button type="button" class="link small" onClick={() => scrollTo("iphone")}>iPhone (TestFlight)</button>
            <span class="muted">·</span>
            <button type="button" class="link small" onClick={() => scrollTo("instalar")}>Instalar</button>
            <span class="muted">·</span>
            <button type="button" class="link small" onClick={() => scrollTo("cloud")}>Kioku Cloud</button>
          </div>
        </div>
      </footer>

      {cloudModal && (
        <div class="scrim" onMouseDown={(e) => { if (e.target === e.currentTarget) setCloudModal(false); }}>
          <div class="modal" role="dialog" aria-modal="true" aria-label="Sobre Kioku Cloud" ref={cloudBox}>
            <h2>Kioku Cloud está planificado</h2>
            <p>Todavía no existe ningún servicio alojado: no hay cuentas, planes ni cobros que contratar.</p>
            <p class="muted small">
              Esta página no recoge tu correo ni ningún otro dato tuyo, y no hay lista de espera. Mientras tanto puedes probar todas
              las funciones en el modo demo (los datos se quedan en tu navegador) o instalar Kioku en tu equipo.
            </p>
            <div class="row end">
              <button type="button" onClick={() => setCloudModal(false)}>Cerrar</button>
              <button type="button" class="primary" onClick={() => { setCloudModal(false); onStartDemo("/hoy"); }}>Ir a la demo interactiva →</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
