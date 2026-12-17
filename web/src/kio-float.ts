// Kio flotante de la app de Mac con el bot 3D: una página mínima y transparente que el panel nativo aloja en un
// WKWebView (`macos/Sources/Kioku/KioFur.swift`). No habla con el daemon ni guarda nada: Swift le dice qué pintar
// (diseño, forma, color, tema) y en qué estado está Kio (estado, mirada, interés) con `window.kioFloat`, y ella
// pinta con el mismo `createFace()` que la web, así que el aspecto y los movimientos son idénticos. Los clics, el
// arrastre y los archivos soltados los sigue gestionando la vista nativa.
//
// Avisa a Swift de cómo se está pintando (`render`: «fur» = bot 3D en vivo, «png» = respaldo) para que dibuje él
// mismo el PNG si no hay GPU.
import { DEFAULT_KIO_APPEARANCE, isKioAppearance } from "../../src/assistant/kio-appearance.ts";
import { createFace, FACE_STATES, themePalette, type Face, type FaceState } from "./companion-face.ts";

interface Config { appearance?: string; animation?: boolean; shape?: string; color?: string; theme?: string }

declare global {
  interface Window {
    kioFloat: {
      configure(c: Config): void;
      set(state: string, activity: string | null): void;
      look(x: number | null, y: number, interest: number): void;
      pause(on: boolean): void;
    };
    webkit?: { messageHandlers?: { kioFloat?: { postMessage(m: unknown): void } } };
  }
}

const canvas = document.getElementById("kio") as HTMLCanvasElement;
const post = (m: Record<string, unknown>) => window.webkit?.messageHandlers?.kioFloat?.postMessage(m);

let face: Face | null = null;
let config: Config = {};
let state: FaceState = "idle";
let activity: string | null = null;
let gaze: [number, number] | null = null;
let interest = 0;
let paused = false;

function build() {
  face?.stop();
  document.documentElement.dataset.theme = config.theme === "light" ? "light" : "dark";
  const preference = matchMedia("(prefers-reduced-motion: reduce)");
  face = createFace(canvas, {
    palette: themePalette,
    reducedMotion: config.animation === false || preference.matches,
    appearance: isKioAppearance(config.appearance) ? config.appearance : DEFAULT_KIO_APPEARANCE,
    fur: { shape: config.shape, color: config.color },
  });
  face.set(state, activity);
  face.look(gaze, interest);
  if (paused) face.draw(); else face.start();
}

// «fur» o «png» según cómo se pinte; Swift dibuja el PNG por su cuenta si no hay 3D.
new MutationObserver(() => post({ render: canvas.dataset.render ?? "" })).observe(canvas, { attributes: true, attributeFilter: ["data-render"] });

window.kioFloat = {
  configure(c) {
    const changed = ["appearance", "animation", "shape", "color", "theme"].some((k) => config[k as keyof Config] !== c[k as keyof Config]);
    config = { ...c };
    if (changed || !face) build();
  },
  set(next, act) {
    if (!(FACE_STATES as string[]).includes(next)) return;
    state = next as FaceState;
    activity = act;
    face?.set(state, activity);
  },
  look(x, y, keen) {
    gaze = x === null ? null : [x, y];
    interest = keen;
    face?.look(gaze, interest);
  },
  pause(on) {
    if (on === paused) return;
    paused = on;
    if (on) face?.stop(); else { face?.start(); face?.draw(); }
  },
};
post({ ready: true });
