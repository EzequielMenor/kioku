// Guion de la conversación de la portada: Kio explica e instala Kioku y el visitante solo pulsa respuestas.
import { GITHUB_RELEASES_URL, TESTFLIGHT_APP_STORE_URL } from "./landing-links.ts";

export type ChatNodeId = "start" | "how" | "more" | "data" | "demo" | "install" | "mac" | "iphone" | "linux";

export type ChatLink =
  | { kind: "url"; href: string; label: string; primary?: boolean }
  | { kind: "demo"; label: string };

export interface ChatMessage {
  text: string;
  /** Pasos numerados bajo el texto. */
  steps?: string[];
  /** Aclaración breve en gris. */
  note?: string;
  link?: ChatLink;
}

export type ChatDevice = "mac" | "iphone" | "linux";

export interface ChatReply {
  label: string;
  to: ChatNodeId;
  /** Se dibuja como tarjeta de dispositivo en lugar de como píldora. */
  device?: ChatDevice;
  hint?: string;
}

export interface ChatNode {
  kio: ChatMessage[];
  replies: ChatReply[];
}

export type ChatScript = Record<ChatNodeId, ChatNode>;

export const CHAT_START: ChatNodeId = "start";

const BACK: ChatReply = { label: "Volver al principio", to: "start" };
const INSTALL: ChatReply = { label: "Quiero instalarlo", to: "install" };

// ── Estado de la conversación: una función pura, para que los temporizadores y los saltos no se pisen ──

export type ChatEntry = { id: number; who: "kio"; msg: ChatMessage } | { id: number; who: "user"; text: string };

export interface ChatState {
  entries: ChatEntry[];
  /** Mensajes de Kio que aún «está escribiendo». */
  queue: ChatMessage[];
  node: ChatNodeId;
  started: boolean;
  nextId: number;
}

export type ChatAction =
  | { type: "start" }
  | { type: "reveal" }
  | { type: "reply"; to: ChatNodeId; label: string }
  /** Desde fuera de la conversación (p. ej. «Instalar gratis»): completa el saludo si hacía falta. */
  | { type: "jump"; to: ChatNodeId; label: string }
  | { type: "restart" };

export const INITIAL_CHAT: ChatState = { entries: [], queue: [], node: CHAT_START, started: false, nextId: 0 };

export function chatStep(script: ChatScript, state: ChatState, action: ChatAction): ChatState {
  switch (action.type) {
    case "start":
      return state.started ? state : { ...state, started: true, node: CHAT_START, queue: [...script[CHAT_START].kio] };
    case "reveal": {
      if (!state.queue.length) return state;
      const [msg, ...rest] = state.queue;
      return { ...state, entries: [...state.entries, { id: state.nextId, who: "kio", msg }], queue: rest, nextId: state.nextId + 1 };
    }
    case "reply": {
      const user: ChatEntry = { id: state.nextId, who: "user", text: action.label };
      return { entries: [...state.entries, user], queue: [...script[action.to].kio], node: action.to, started: true, nextId: state.nextId + 1 };
    }
    case "jump": {
      let s = state;
      if (!s.started || s.node === CHAT_START) {
        const shown = new Set(s.entries.flatMap((e) => (e.who === "kio" ? [e.msg] : [])));
        let nextId = s.nextId;
        const missing = script[CHAT_START].kio.filter((m) => !shown.has(m)).map((msg): ChatEntry => ({ id: nextId++, who: "kio", msg }));
        s = { ...s, entries: [...s.entries, ...missing], queue: [], nextId };
      }
      return chatStep(script, s, { type: "reply", to: action.to, label: action.label });
    }
    case "restart":
      return chatStep(script, { ...INITIAL_CHAT, nextId: state.nextId }, { type: "start" });
  }
}

/** `testFlightUrl` y `waitlistUrl` son enlaces públicos ya validados (o null). */
export function buildLandingChat(testFlightUrl: string | null, waitlistUrl: string | null): ChatScript {
  const iphoneLink: ChatMessage = testFlightUrl
    ? { text: "¿Te apuntas?", link: { kind: "url", href: testFlightUrl, label: "Unirme a la beta en TestFlight", primary: true } }
    : waitlistUrl
      ? {
          text: "La beta para iPhone y iPad todavía no está abierta. Apúntate y te avisamos cuando haya plazas.",
          link: { kind: "url", href: waitlistUrl, label: "Apuntarme a la beta", primary: true },
        }
      : {
          text: "La beta para iPhone y iPad va por invitación y ahora no admite gente nueva.",
          link: { kind: "url", href: TESTFLIGHT_APP_STORE_URL, label: "Ver TestFlight en la App Store" },
        };
  const iphoneFirstStep = testFlightUrl
    ? "Instala TestFlight y, desde la beta, Kioku (iOS 17 o posterior)."
    : "Cuando tengas acceso a la beta, instala TestFlight y Kioku (iOS 17 o posterior).";

  return {
    start: {
      kio: [
        { text: "¡Hola! Soy Kio 👋" },
        { text: "Kioku guarda tus notas, tareas y agenda en tu ordenador. Tú escribes como hablas y yo lo ordeno." },
      ],
      replies: [{ label: "¿Cómo funciona?", to: "how" }, INSTALL, { label: "¿Y mis datos?", to: "data" }],
    },
    how: {
      kio: [
        { text: "Me escribes algo como «dentista el viernes a las 10» y lo convierto en una cita en tu agenda. Igual con tareas e ideas." },
        { text: "Si un cambio es importante, te lo propongo y decides tú. Y todo se puede deshacer." },
      ],
      replies: [{ label: "¿Qué más hace?", to: "more" }, { label: "Probarlo ya", to: "demo" }, INSTALL],
    },
    more: {
      kio: [
        {
          text: "Además de notas, tareas y agenda:",
          steps: ["Tablas y tableros sobre tus propias notas.", "Un grafo que enseña cómo se conectan tus ideas.", "Apps para Mac e iPhone, y también funciona sin conexión."],
        },
      ],
      replies: [{ label: "Probarlo ya", to: "demo" }, INSTALL, { label: "¿Y mis datos?", to: "data" }],
    },
    data: {
      kio: [
        { text: "Se quedan en tu ordenador, como archivos Markdown normales que puedes abrir con cualquier app." },
        { text: "Sin cuentas, sin nube y sin publicidad. Es gratis y de código abierto." },
      ],
      replies: [{ label: "Genial, a instalarlo", to: "install" }, { label: "Probar antes", to: "demo" }],
    },
    demo: {
      kio: [
        {
          text: "Puedes probar Kioku ahora mismo en el navegador, con datos de ejemplo que solo se guardan ahí.",
          note: "Para que yo organice lo que escribes, necesitas tu propia instalación.",
          link: { kind: "demo", label: "Abrir la demo" },
        },
      ],
      replies: [INSTALL, BACK],
    },
    install: {
      kio: [{ text: "¡Bien! ¿Dónde me quieres?" }],
      replies: [
        { label: "Mac", to: "mac", device: "mac", hint: "macOS 13+" },
        { label: "iPhone", to: "iphone", device: "iphone", hint: "Beta" },
        { label: "Linux", to: "linux", device: "linux", hint: "Un comando" },
      ],
    },
    mac: {
      kio: [
        {
          text: "Para un Mac con Apple Silicon y macOS 13 o posterior:",
          steps: [
            "Descarga el archivo .dmg de la última versión.",
            "Arrastra Kioku a Aplicaciones. La primera vez, ábrelo con clic derecho → Abrir.",
            "Pulsa ⌥⌘K y aparezco yo.",
          ],
          link: { kind: "url", href: GITHUB_RELEASES_URL, label: "Descargar para Mac", primary: true },
        },
      ],
      replies: [{ label: "¿Y en el iPhone?", to: "iphone" }, { label: "Mi Mac es Intel", to: "linux" }, BACK],
    },
    iphone: {
      kio: [
        { text: "El iPhone se conecta a Kioku en tu Mac, así que primero necesitas tenerlo allí.", note: "Para todas las funciones, Kioku 0.9.0 o posterior en el Mac." },
        {
          text: "Después:",
          steps: [
            iphoneFirstStep,
            "Instala Tailscale en el Mac y en el iPhone, con la misma cuenta.",
            "En el Mac: Ajustes → Conexiones y sincronización → Activar acceso privado → Añadir dispositivo.",
            "Escanea el código QR con el iPhone. Funciona incluso sin red.",
          ],
        },
        iphoneLink,
      ],
      replies: [{ label: "Instalar en el Mac", to: "mac" }, BACK],
    },
    linux: {
      kio: [
        {
          text: "En Linux (y en Mac con Intel) se instala con un comando:",
          steps: [
            "Copia el comando de instalación de la última versión.",
            "Pégalo en una terminal. Se instala en tu carpeta de usuario y prepara lo que falte.",
            "Si quieres, arranco solo al iniciar sesión.",
          ],
          link: { kind: "url", href: GITHUB_RELEASES_URL, label: "Ver la última versión", primary: true },
        },
      ],
      replies: [{ label: "¿Y en el iPhone?", to: "iphone" }, BACK],
    },
  };
}
