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
// Tocar a Kio (iPhone): la cabeza sigue al dedo y, al soltar, reacciona un momento (salto contento o duda). Mientras
// reacciona, `state` sigue siendo el que manda Swift y se restaura después.
const REACTIONS: FaceState[] = ["success", "awaiting_confirmation", "success"];
let reaction: FaceState | null = null;
let reactionTimer = 0;
let taps = 0;
let touching = false;

const shown = (): [FaceState, string | null] => reaction ? [reaction, null] : [state, activity];
const refresh = () => { const [s, a] = shown(); face?.set(s, a); };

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
  refresh();
  face.look(gaze, interest);
  if (paused) face.draw(); else face.start();
}

// «fur» o «png» según cómo se pinte; Swift dibuja el PNG por su cuenta si no hay 3D.
new MutationObserver(() => post({ render: canvas.dataset.render ?? "" })).observe(canvas, { attributes: true, attributeFilter: ["data-render"] });

/** El dedo (o el puntero) sobre Kio: gira la cabeza hacia él. */
function aim(e: PointerEvent) {
  const r = canvas.getBoundingClientRect();
  const x = Math.max(-1, Math.min(1, ((e.clientX - r.left) / r.width) * 2 - 1));
  const y = Math.max(-1, Math.min(1, ((e.clientY - r.top) / r.height) * 2 - 1));
  face?.look([x, y], 0.6);
}

function react() {
  reaction = REACTIONS[taps++ % REACTIONS.length];
  canvas.dataset.reaction = reaction;
  refresh();
  post({ tap: true });
  clearTimeout(reactionTimer);
  reactionTimer = window.setTimeout(() => {
    reaction = null;
    delete canvas.dataset.reaction;
    refresh();
    face?.look(gaze, interest);
  }, 1500);
}

canvas.addEventListener("pointerdown", (e) => { touching = true; canvas.setPointerCapture?.(e.pointerId); aim(e); });
canvas.addEventListener("pointermove", (e) => { if (touching) aim(e); });
const release = () => { if (!touching) return; touching = false; face?.look(gaze, interest); };
canvas.addEventListener("pointerup", () => { release(); react(); });
canvas.addEventListener("pointercancel", release);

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
    refresh();
  },
  look(x, y, keen) {
    gaze = x === null ? null : [x, y];
    interest = keen;
    if (!touching) face?.look(gaze, interest);
  },
  pause(on) {
    if (on === paused) return;
    paused = on;
    if (on) face?.stop(); else { face?.start(); face?.draw(); }
  },
};
post({ ready: true });
