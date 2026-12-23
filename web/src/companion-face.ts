// Kio, el personaje del compañero: pinta el icono ilustrado de cada apariencia (`web/icons/kio/<id>.png`) con
// animaciones originales para cada diseño al escribir, pensar, responder, en reposo y tras un rato sin actividad.
// Si el PNG aún no ha cargado (o falla), recurre al dibujo vectorial de `companion/character.json`.
import spec from "../../companion/character.json" with { type: "json" };
import {
  DEFAULT_KIO_APPEARANCE,
  isKioAppearance,
  KIO_DESIGNS,
  kioIconUrl,
  type KioAppearance,
  type KioDecal,
  type KioEffect,
  type KioIdleStyle,
} from "../../src/assistant/kio-appearance.ts";
import type { FurBot } from "./bot-fury.ts";

export type FaceState = keyof typeof spec.states;
export type Palette = { accent: string; ink: string; good: string; bad: string; warn: string; muted: string; paper: string };
type StateSpec = { open: number; arc: number; tilt: number; raise: number; look: number[]; motion: string; badge: string | null; tone: string; body: string; blink: boolean };

const STATES = spec.states as Record<string, StateSpec>;
/** Variantes de «pensando» según la actividad, y «doze» (dormido). */
const GESTURES = spec.gestures as Record<string, StateSpec>;
export const FACE_STATES = Object.keys(STATES) as FaceState[];
export const CHARACTER_NAME = spec.name;

/** Parámetros numéricos que se interpolan entre estados (lo demás cambia de golpe). */
interface Pose { open: number; arc: number; tilt: number; raise: number; lookX: number; lookY: number; mix: number[] }

const hex = (c: string): number[] => {
  const h = c.replace("#", "");
  const v = h.length === 3 ? h.split("").map((x) => x + x).join("") : h;
  return [0, 2, 4].map((i) => parseInt(v.slice(i, i + 2), 16));
};
const rgb = (c: number[], a = 1) => `rgba(${c.map((x) => Math.round(x)).join(",")},${a})`;

export interface Face {
  /** `activity`: a qué se dedica mientras piensa (search, web, read, write), o «doze» en reposo. */
  set(state: FaceState, activity?: string | null): void;
  /** Adónde mirar (-1…1) cuando está libre, o null. `interest` 0…1: el ratón encima o un archivo acercándose. */
  look(gaze: [number, number] | null, interest?: number): void;
  /** Dibuja un fotograma en el instante `t` (segundos). Sin `t` usa el reloj propio. */
  draw(t?: number): void;
  start(): void;
  stop(): void;
  /** Pide el bot 3D si se difirió su descarga (ver `deferFur` en `createFace`). Sin efecto si no usa `fur`. */
  startFur(): void;
}

export function poseTarget(state: FaceState, palette: Palette): Pose {
  return poseOf(STATES[state], palette);
}
function poseOf(s: StateSpec, palette: Palette): Pose {
  return { open: s.open, arc: s.arc, tilt: s.tilt, raise: s.raise, lookX: s.look[0], lookY: s.look[1], mix: hex(palette[s.body as keyof Palette]) };
}

/** Transformación del cuerpo según el movimiento del estado: [dx, dy, escalaX, escalaY] en fracciones del lado. */
export function motion(name: string, t: number, since: number): number[] {
  const tau = t - since;
  switch (name) {
    case "breathe": return [0, 0, 1, 1 + 0.014 * Math.sin(t * 1.7)];
    case "lean": return [0, -0.02, 1.03, 1.03 + 0.008 * Math.sin(t * 3)];
    case "orbit": return [0, 0.006 * Math.sin(t * 2.4), 1, 1];
    case "scribble": return [0.008 * Math.sin(t * 11), 0.006 * Math.sin(t * 5), 1, 1];
    case "doze": return [0, 0, 1 + 0.012 * Math.sin(t * 0.9), 1 - 0.03 + 0.022 * Math.sin(t * 0.9)];
    case "talk": return [0, -0.012 * Math.abs(Math.sin(t * 7)), 1, 1];
    case "nudge": { const p = (tau % 2.6) / 0.36; return [0, p < 1 ? -0.06 * Math.sin(p * Math.PI) : 0, 1, 1]; }
    case "bounce": return [0, -0.13 * Math.abs(Math.sin(tau * 8)) * Math.exp(-tau * 2.6), 1, 1];
    case "shake": return [0.06 * Math.sin(tau * 38) * Math.exp(-tau * 4.5), 0, 1, 1];
    default: return [0, 0, 1, 1];
  }
}

/** Hacia dónde miran los ojos en los movimientos que los mueven; null si el movimiento no los mueve. */
export function eyeMotion(name: string, t: number, look: [number, number]): [number, number] | null {
  switch (name) {
    case "orbit": return [Math.cos(t * 2.4) * 0.6, -0.55 + Math.sin(t * 2.4) * 0.3];
    case "scan": return [0.85 * Math.sin(t * 2.2), look[1]];
    // Recorre un renglón y vuelve rápido al principio del siguiente.
    case "lines": { const p = (t * 0.8) % 1; return [p < 0.82 ? -0.7 + (1.4 * p) / 0.82 : 0.7 - (1.4 * (p - 0.82)) / 0.18, look[1]]; }
    case "scribble": return [look[0] + 0.25 * Math.sin(t * 5), look[1]];
    default: return null;
  }
}

/** Destello de atención de los iconos 2D hacia donde miran. El bot 3D no lo lleva: ya gira la cabeza y en su cuerpo se veía como un punto suelto. */
export function attentionSparkle(state: FaceState, gesture: string | null, reducedMotion: boolean, live: boolean, lookX: number, lookY: number): boolean {
  return !reducedMotion && !gesture && !live && (state === "idle" || state === "listening") && Math.hypot(lookX, lookY) > 0.12;
}

/** Envolvente suave (0…1) de la animación periódica de reposo cada ~5,6 s (activa ~2,2 s). */
export function idleBurstEnvelope(t: number): { env: number; phase: number; cycle: number } {
  const period = 5.6;
  const start = 3.2;
  const duration = 2.2;
  const cycle = Math.floor(t / period);
  const local = ((t % period) + period) % period;
  if (local < start || local > start + duration) return { env: 0, phase: 0, cycle };
  const phase = (local - start) / duration;
  return { env: Math.sin(phase * Math.PI), phase, cycle };
}

export interface IconMotionFrame {
  dx: number;
  dy: number;
  sx: number;
  sy: number;
  rot: number;
  idleBurst: number;
  idlePhase: number;
  cadence: number;
}

/** Transformación viva para los iconos ilustrados según estado, gesto y estilo de reposo. */
export function iconMotion(
  state: FaceState,
  motionName: string,
  idleStyle: KioIdleStyle,
  t: number,
  since: number,
): IconMotionFrame {
  const tau = Math.max(0, t - since);
  let dx = 0, dy = 0, sx = 1, sy = 1, rot = 0, idleBurst = 0, idlePhase = 0, cadence = 0;

  if (state === "quiet" || motionName === "none") {
    return { dx, dy, sx, sy, rot, idleBurst, idlePhase, cadence };
  }

  switch (motionName) {
    case "lean": {
      const pulse = Math.abs(Math.sin(t * 3.8));
      dy = -0.028 - 0.015 * pulse;
      sx = 1.03 - 0.018 * Math.sin(t * 3.8);
      sy = 1.03 + 0.022 * Math.sin(t * 3.8);
      rot = -0.05 + 0.032 * Math.sin(t * 3.8);
      break;
    }
    case "orbit": {
      dx = 0.024 * Math.sin(t * 2.2);
      dy = -0.035 + 0.028 * Math.sin(t * 4.4);
      sx = 1 + 0.02 * Math.sin(t * 2.2);
      sy = 1 + 0.02 * Math.cos(t * 2.2);
      rot = 0.075 * Math.sin(t * 2.2);
      break;
    }
    case "scan": {
      dx = 0.038 * Math.sin(t * 2.6);
      dy = -0.022 + 0.01 * Math.cos(t * 5.2);
      sx = 1.01;
      sy = 1.01;
      rot = 0.09 * Math.sin(t * 2.6);
      break;
    }
    case "lines": {
      const p = (t * 0.8) % 1;
      const sweep = p < 0.82 ? -1 + (2 * p) / 0.82 : 1 - (2 * (p - 0.82)) / 0.18;
      dx = 0.026 * sweep;
      dy = 0.01 * Math.sin(t * 4.2);
      rot = 0.045 * sweep;
      break;
    }
    case "scribble": {
      dx = 0.018 * Math.sin(t * 12);
      dy = 0.012 * Math.cos(t * 9);
      sx = 1.015;
      sy = 0.99;
      rot = -0.06 + 0.045 * Math.sin(t * 12);
      break;
    }
    case "talk": {
      cadence = 0.55 * Math.abs(Math.sin(t * 7.2)) + 0.45 * Math.abs(Math.sin(t * 11.4 + 0.8));
      dy = -0.045 * cadence;
      sx = 1.02 - 0.035 * cadence;
      sy = 0.985 + 0.055 * cadence;
      rot = 0.055 * Math.sin(t * 4.6);
      break;
    }
    case "doze": {
      const s = Math.sin(t * 1.1);
      dy = 0.035 - 0.008 * s;
      sx = 1.04 - 0.02 * s;
      sy = 0.94 + 0.03 * s;
      rot = 0.08 + 0.055 * s;
      break;
    }
    case "nudge": {
      const p = (tau % 2.4) / 0.42;
      const hop = p < 1 ? Math.sin(p * Math.PI) : 0;
      dy = -0.065 * hop;
      sx = 1 - 0.03 * hop;
      sy = 1 + 0.045 * hop;
      rot = 0.07 * hop * Math.sin(p * Math.PI * 2);
      break;
    }
    case "bounce": {
      const decay = Math.exp(-tau * 2.5);
      const hop = Math.abs(Math.sin(tau * 8.2)) * decay;
      dy = -0.11 * hop;
      sx = 1 - 0.04 * hop;
      sy = 1 + 0.07 * hop;
      rot = 0.08 * Math.sin(tau * 9) * decay;
      break;
    }
    case "shake": {
      const decay = Math.exp(-tau * 4.2);
      dx = 0.06 * Math.sin(tau * 36) * decay;
      rot = 0.1 * Math.sin(tau * 36) * decay;
      break;
    }
    case "breathe":
    default: {
      const b = Math.sin(t * 1.8);
      dy = -0.012 * b;
      sx = 1 - 0.008 * b;
      sy = 1 + 0.014 * b;
      const burst = idleBurstEnvelope(t);
      idleBurst = burst.env;
      idlePhase = burst.phase;
      if (idleBurst > 0) {
        const w = idleBurst;
        switch (idleStyle) {
          case "bounce": {
            const hop = Math.abs(Math.sin(idlePhase * Math.PI * 2)) * w;
            dy -= 0.055 * hop;
            sx += 0.035 * (1 - hop) * w - 0.025 * hop;
            sy += 0.045 * hop - 0.02 * (1 - hop) * w;
            rot += 0.06 * Math.sin(idlePhase * Math.PI * 2) * w;
            break;
          }
          case "float": {
            dy -= 0.045 * w;
            dx += 0.022 * Math.sin(idlePhase * Math.PI * 2) * w;
            rot += 0.065 * Math.sin(idlePhase * Math.PI * 2) * w;
            sx += 0.02 * w;
            sy += 0.02 * w;
            break;
          }
          case "glint": {
            rot += 0.11 * Math.sin(idlePhase * Math.PI * 2) * w;
            dy -= 0.018 * w;
            sx += 0.02 * w;
            sy += 0.02 * w;
            break;
          }
          case "twinkle": {
            rot += 0.095 * Math.sin(idlePhase * Math.PI * 3) * w;
            dy -= 0.028 * Math.abs(Math.sin(idlePhase * Math.PI * 2)) * w;
            sx += 0.025 * w;
            sy += 0.025 * w;
            break;
          }
          case "glow": {
            dy -= 0.032 * w;
            sx += 0.045 * w;
            sy += 0.045 * w;
            rot += 0.04 * Math.sin(idlePhase * Math.PI * 2) * w;
            break;
          }
          case "wiggle": {
            rot += 0.14 * Math.sin(idlePhase * Math.PI * 4) * w;
            dy -= 0.025 * Math.abs(Math.sin(idlePhase * Math.PI * 2)) * w;
            sx += 0.02 * w;
            sy += 0.02 * w;
            break;
          }
        }
      }
      break;
    }
  }
  return { dx, dy, sx, sy, rot, idleBurst, idlePhase, cadence };
}

const EXPANSION: Partial<Record<FaceState, number>> = { listening: 1.03, thinking: 1.12, responding: 1.06, quiet: 0.79 };
const SIGNAL_SPEED: Partial<Record<FaceState, number>> = { listening: 4, thinking: 7, responding: 13 };

interface IconEntry {
  img: HTMLImageElement;
  ready: boolean;
  failed: boolean;
  listeners: Set<() => void>;
}

const ICON_CACHE = new Map<string, IconEntry>();

function getIcon(id: KioAppearance, onReady: () => void): IconEntry | null {
  if (typeof Image === "undefined") return null;
  let entry = ICON_CACHE.get(id);
  if (!entry) {
    const img = new Image();
    entry = { img, ready: false, failed: false, listeners: new Set() };
    ICON_CACHE.set(id, entry);
    img.onload = () => {
      entry!.ready = img.naturalWidth > 0;
      for (const cb of entry!.listeners) cb();
      entry!.listeners.clear();
    };
    img.onerror = () => {
      entry!.failed = true;
      entry!.listeners.clear();
    };
    img.src = kioIconUrl(id);
  }
  if (!entry.ready && !entry.failed) entry.listeners.add(onReady);
  return entry;
}

// Las apariencias con `fur` (el Clásico) se pintan en vivo con el bot 3D de pelo. Lleva three.js, así que es un
// fichero aparte (`dist/web/bot-fury.js`, ver scripts/build-web.mjs) que solo se pide la primera vez que hace falta.
let furModule: Promise<typeof import("./bot-fury.ts")> | null = null;
/** Formas ya preparadas (cuerpo, WebGL y shader): un Kio nuevo del mismo cuerpo (al cambiar de pestaña) arranca ya en 3D. */
const furWarm = new Map<string, typeof import("./bot-fury.ts")>();
function loadFur(): Promise<typeof import("./bot-fury.ts")> {
  furModule ??= import("./bot-fury.ts").catch((e: unknown) => { furModule = null; throw e; });
  return furModule;
}

/** ¿Hay bot 3D en este navegador? (WebGL por GPU y el fichero cargable). Para decidir si se ofrecen sus formas y colores. */
export function furSupported(): Promise<boolean> {
  if (typeof document === "undefined") return Promise.resolve(false);
  return loadFur().then((m) => m.warmFur(), () => false);
}

/** `fur`: forma y color elegidos para el bot de pelo; solo cuentan en los diseños que lo usan (el Clásico). */
export function createFace(canvas: HTMLCanvasElement, o: { palette(): Palette; reducedMotion?: boolean; appearance?: KioAppearance; preview?: boolean; deferFur?: boolean; fur?: { shape?: string; color?: string } }): Face {
  const ctx = canvas.getContext("2d")!;
  const appearanceId: KioAppearance = isKioAppearance(o.appearance) ? o.appearance : DEFAULT_KIO_APPEARANCE;
  const design = KIO_DESIGNS[appearanceId];
  const furConfig = design.fur ? { ...design.fur, ...(o.fur?.shape ? { shape: o.fur.shape } : {}), ...(o.fur?.color ? { color: o.fur.color } : {}) } : undefined;
  let state: FaceState = "idle";
  let gesture: string | null = null;
  let gaze: [number, number] | null = null;
  let interest = 0;
  let settled = true;
  const current = () => GESTURES[gesture ?? ""] ?? STATES[state];
  let since = 0;
  let pose: Pose | null = null;
  let last = 0;
  let raf = 0;
  let nextBlink = 2 + Math.random() * 2;
  let blinkAt = -1;
  let spread = 1;
  let disposed = false;
  let lastBurstActive = false;
  const now = () => performance.now() / 1000;

  // Precarga del icono PNG; si llega con animaciones desactivadas, repinta un fotograma único al instante.
  const iconEntry = getIcon(appearanceId, () => {
    if (!disposed) draw();
  });

  // Bot 3D en vivo (si la apariencia lo pide y hay WebGL). Hasta que llega, o si falla, se usa el PNG. No se mira
  // `disposed` al crearlo: `stop()` también se llama al ocultar la pestaña y el mismo Face sigue vivo al volver.
  let bot: FurBot | null = null;
  let frameDt = 0;
  let furPending = !!furConfig && typeof document !== "undefined";
  let furStarted = false;
  const giveUp = () => { if (furPending && !bot) { furPending = false; if (!disposed) draw(); } };
  // Si ya se preparó antes (otra pestaña, otro Kio de la página) se crea al momento, sin pasar ni un fotograma en blanco.
  const warm = furConfig ? furWarm.get(furConfig.shape ?? "sphere") : undefined;
  if (warm && furConfig) { bot = warm.createFurBot({ ...furConfig, still: !!o.reducedMotion }); if (bot) furPending = false; }
  // `data-render` dice cómo se está pintando: «png» (carga o sin WebGL) o «fur» (el bot 3D en vivo).
  if (furConfig) canvas.dataset.render = "png"; else delete canvas.dataset.render;
  /** Pide el fichero del bot 3D (si `deferFur`, se llama tras `load` y en un hueco libre; ver `KioFace`). */
  function startFur(): void {
    if (!furConfig || bot || furStarted || typeof document === "undefined") return;
    furStarted = true;
    // Mientras llega el 3D no se pinta el PNG de respaldo: es la esfera azul y, si se eligió otra forma o color, se vería
    // un Kio que no es el tuyo un momento antes del bueno. Si no llega (sin GPU, sin fichero, o tarda), se pinta el PNG.
    window.setTimeout(giveUp, 4000);
    void loadFur().then(async (m) => {
      if (!(await m.warmFur(furConfig.shape))) return giveUp(); // sin GPU de verdad: se queda con el PNG
      furWarm.set(furConfig.shape ?? "sphere", m);
      bot = m.createFurBot({ ...furConfig, still: !!o.reducedMotion });
      if (!bot) return giveUp();
      furPending = false;
      if (!disposed) draw();
    }).catch(giveUp); // sin el fichero o sin WebGL se queda con el PNG
  }
  if (furConfig && !bot && !o.deferFur) startFur();

  /** Un fotograma del bot 3D con la mirada y los ojos que pide el estado; null si no hay bot o ya no hay WebGL. */
  function furFrame(S: number, t: number, sp: StateSpec, curPose: Pose): CanvasImageSource | null {
    if (!bot) return null;
    // Sin el vistazo lento de reposo del dibujo vectorial: mantendría la cabeza en movimiento continuo y obligaría a
    // repintar la escena 3D todo el rato. En reposo solo se repinta cuando parpadea o cuando algo la mueve.
    let lx = curPose.lookX, ly = curPose.lookY;
    if (!o.reducedMotion) [lx, ly] = eyeMotion(sp.motion, t, [lx, ly]) ?? [lx, ly];
    // Los ojos están pintados en el pelo: no pueden ser un arco, así que «contento» (arc) se queda en ojos entornados.
    bot.pose({ x: lx, y: ly, open: curPose.arc > 0.5 ? 0.3 : curPose.open, blinks: sp.blink });
    bot.tick(o.reducedMotion ? 10 : frameDt); // quieto: los muelles saltan ya a su sitio
    return bot.frame(S * 0.94);
  }

  function roundRect(x: number, y: number, w: number, h: number, r: number): void {
    const rr = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + rr, y);
    ctx.arc(x + w - rr, y + rr, rr, -Math.PI / 2, 0);
    ctx.arc(x + w - rr, y + h - rr, rr, 0, Math.PI / 2);
    ctx.arc(x + rr, y + h - rr, rr, Math.PI / 2, Math.PI);
    ctx.arc(x + rr, y + rr, rr, Math.PI, Math.PI * 1.5);
    ctx.closePath();
  }

  function decal({ kind, color, shade, stroke, p }: KioDecal, size: number, bodyColor?: string): void {
    const [x, y, w, h, extra] = p.map((n) => n * size);
    const fill = bodyColor ?? color;
    ctx.beginPath();
    switch (kind) {
      case "ellipse": case "ring":
        ctx.ellipse(x + w / 2, y + h / 2, w / 2, h / 2, 0, 0, 2 * Math.PI);
        if (kind === "ring") {
          ctx.strokeStyle = fill;
          ctx.lineWidth = extra;
          ctx.stroke();
          return;
        }
        break;
      case "roundRect": roundRect(x, y, w, h, extra); break;
      case "polygon":
        ctx.moveTo(x, y);
        for (let i = 2; i < p.length; i += 2) ctx.lineTo(p[i] * size, p[i + 1] * size);
        ctx.closePath();
        break;
      case "curve":
        ctx.moveTo(x, y);
        for (let i = 2; i + 5 < p.length; i += 6) {
          ctx.bezierCurveTo(p[i] * size, p[i + 1] * size, p[i + 2] * size, p[i + 3] * size, p[i + 4] * size, p[i + 5] * size);
        }
        if (stroke) {
          ctx.strokeStyle = fill;
          ctx.lineWidth = stroke * size;
          ctx.lineCap = "round";
          ctx.lineJoin = "round";
          ctx.stroke();
          return;
        }
        ctx.closePath();
        break;
    }
    if (shade) {
      const vertical = kind === "ellipse" || kind === "roundRect" ? [y, y + h] : p.filter((_, i) => i % 2).map((n) => n * size);
      const gradient = ctx.createLinearGradient(0, Math.min(...vertical), 0, Math.max(...vertical));
      gradient.addColorStop(0, fill);
      gradient.addColorStop(1, shade);
      ctx.fillStyle = gradient;
    } else {
      ctx.fillStyle = fill;
    }
    ctx.fill();
  }

  function sparkle(cx: number, cy: number, r: number, color: string, alpha: number): void {
    if (alpha <= 0.02 || r <= 0.4) return;
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(cx, cy - r);
    ctx.quadraticCurveTo(cx, cy, cx + r, cy);
    ctx.quadraticCurveTo(cx, cy, cx, cy + r);
    ctx.quadraticCurveTo(cx, cy, cx - r, cy);
    ctx.quadraticCurveTo(cx, cy, cx, cy - r);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  function drawHeart(cx: number, cy: number, r: number, color: string, alpha: number): void {
    if (alpha <= 0.02 || r <= 0.5) return;
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.fillStyle = color;
    ctx.translate(cx, cy);
    ctx.beginPath();
    ctx.moveTo(0, r * 0.42);
    ctx.bezierCurveTo(-r * 1.15, -r * 0.28, -r * 0.65, -r * 1.1, 0, -r * 0.35);
    ctx.bezierCurveTo(r * 0.65, -r * 1.1, r * 1.15, -r * 0.28, 0, r * 0.42);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  function drawAura(cx: number, cy: number, radius: number, colorRgb: number[], alpha: number): void {
    if (alpha <= 0.01) return;
    const g = ctx.createRadialGradient(cx, cy, radius * 0.12, cx, cy, radius);
    g.addColorStop(0, rgb(colorRgb, alpha));
    g.addColorStop(0.55, rgb(colorRgb, alpha * 0.42));
    g.addColorStop(1, rgb(colorRgb, 0));
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, Math.PI * 2);
    ctx.fill();
  }

  function drawZzz(S: number, t: number, pal: Palette): void {
    const letters = ["z", "z", "Z"];
    ctx.save();
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    for (let i = 0; i < 3; i++) {
      const p = ((t * 0.34) + i * 0.333) % 1;
      const alpha = Math.sin(p * Math.PI) * 0.92;
      if (alpha <= 0.03) continue;
      const x = S * (0.71 + 0.17 * p + 0.035 * Math.sin(p * Math.PI * 2 + i));
      const y = S * (0.31 - 0.25 * p);
      const fontSize = Math.max(8, S * (0.11 + 0.06 * p));
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.font = `700 ${fontSize}px system-ui, -apple-system, sans-serif`;
      ctx.lineJoin = "round";
      ctx.lineWidth = Math.max(2, S * 0.025);
      ctx.strokeStyle = pal.ink;
      ctx.strokeText(letters[i], x, y);
      ctx.fillStyle = pal.paper;
      ctx.fillText(letters[i], x, y);
      ctx.restore();
    }
    ctx.restore();
  }

  /** Animación propia de cada personaje (lluvia en Nube, micro en Agente, expansión en Núcleo, fuego en Dragón…). */
  function drawCharacterEffect(
    effect: KioEffect | undefined,
    layer: "behind" | "front",
    S: number,
    cx: number,
    cy: number,
    t: number,
    fx: number,
    glowHex: string,
    pal: Palette,
  ): void {
    if (!effect || fx <= 0.02) return;
    ctx.save();
    switch (effect) {
      case "rain": {
        if (layer !== "front") break;
        // Gotas de lluvia cayendo bajo la nube.
        for (let i = 0; i < 5; i++) {
          const p = (t * 1.35 + i * 0.21) % 1;
          const x = cx + (i - 2) * S * 0.11 + S * 0.015 * Math.sin(t * 3 + i);
          const y = cy + S * (0.16 + 0.27 * p);
          const a = Math.sin(p * Math.PI) * fx * 0.92;
          ctx.globalAlpha = a;
          ctx.fillStyle = i % 2 === 0 ? "#8EE4FF" : glowHex;
          ctx.beginPath();
          ctx.moveTo(x, y - S * 0.045);
          ctx.quadraticCurveTo(x + S * 0.028, y + S * 0.01, x, y + S * 0.045);
          ctx.quadraticCurveTo(x - S * 0.028, y + S * 0.01, x, y - S * 0.045);
          ctx.fill();
        }
        break;
      }
      case "mic": {
        if (layer !== "front") break;
        // El espía saca un micrófono oculto con ondas verdes.
        const pop = Math.min(1, fx * 1.15);
        const mx = cx + S * (0.24 + 0.1 * pop);
        const my = cy + S * (0.12 - 0.08 * pop);
        ctx.translate(mx, my);
        ctx.rotate(-0.42 + 0.12 * Math.sin(t * 5));
        ctx.globalAlpha = pop;
        ctx.strokeStyle = "#2A343E";
        ctx.lineWidth = Math.max(2, S * 0.036);
        ctx.lineCap = "round";
        ctx.beginPath();
        ctx.moveTo(0, S * 0.12);
        ctx.lineTo(0, -S * 0.04);
        ctx.stroke();
        ctx.fillStyle = "#5C6B78";
        ctx.beginPath();
        ctx.arc(0, -S * 0.065, S * 0.045, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = "#5CE67A";
        ctx.beginPath();
        ctx.arc(0, -S * 0.065, S * 0.02, 0, Math.PI * 2);
        ctx.fill();
        for (let i = 0; i < 2; i++) {
          const wp = (t * 2.1 + i * 0.5) % 1;
          ctx.strokeStyle = "#5CE67A";
          ctx.globalAlpha = (1 - wp) * pop * 0.85;
          ctx.lineWidth = Math.max(1.2, S * 0.022);
          ctx.beginPath();
          ctx.arc(0, -S * 0.065, S * (0.065 + 0.075 * wp), -1.2, 0.2);
          ctx.stroke();
        }
        break;
      }
      case "pulse_rings": {
        if (layer !== "behind") break;
        // Núcleo: anillos concéntricos que se expanden y contraen.
        const expand = 1 + 0.18 * Math.sin(t * 3.1) * fx;
        for (let i = 0; i < 2; i++) {
          const r = S * (0.31 + i * 0.08) * expand;
          ctx.strokeStyle = i === 0 ? glowHex : "#9CF6FF";
          ctx.globalAlpha = (0.48 - i * 0.15) * fx;
          ctx.lineWidth = Math.max(1.2, S * 0.022);
          ctx.beginPath();
          ctx.ellipse(cx, cy, r, r * (i === 0 ? 0.52 : 0.78), i === 0 ? -0.35 + t * 0.5 : 0.4 - t * 0.35, 0, Math.PI * 2);
          ctx.stroke();
        }
        break;
      }
      case "network": {
        if (layer !== "behind") break;
        const r = S * (0.35 + 0.06 * Math.sin(t * 3.2) * fx);
        ctx.strokeStyle = glowHex;
        ctx.globalAlpha = 0.36 * fx;
        ctx.lineWidth = Math.max(1, S * 0.018);
        ctx.beginPath();
        ctx.arc(cx, cy, r, 0, Math.PI * 2);
        ctx.stroke();
        for (let i = 0; i < 4; i++) {
          const ang = t * 1.4 + i * (Math.PI / 2);
          const nx = cx + Math.cos(ang) * r;
          const ny = cy + Math.sin(ang) * r;
          ctx.fillStyle = i % 2 === 0 ? glowHex : "#A8FFF0";
          ctx.globalAlpha = (0.55 + 0.4 * Math.sin(t * 4 + i)) * fx;
          ctx.beginPath();
          ctx.arc(nx, ny, S * 0.028, 0, Math.PI * 2);
          ctx.fill();
        }
        break;
      }
      case "runes": {
        if (layer !== "behind") break;
        const r = S * (0.39 + 0.05 * Math.sin(t * 2.8) * fx);
        for (let i = 0; i < 4; i++) {
          const ang = t * 1.1 + i * (Math.PI / 2);
          const rx = cx + Math.cos(ang) * r;
          const ry = cy + Math.sin(ang) * r;
          ctx.save();
          ctx.translate(rx, ry);
          ctx.rotate(ang + Math.PI / 4);
          ctx.globalAlpha = (0.55 + 0.35 * Math.sin(t * 4 + i)) * fx;
          ctx.fillStyle = i % 2 === 0 ? "#FFE28A" : glowHex;
          const d = S * 0.036;
          ctx.beginPath();
          ctx.moveTo(0, -d); ctx.lineTo(d, 0); ctx.lineTo(0, d); ctx.lineTo(-d, 0);
          ctx.closePath();
          ctx.fill();
          ctx.restore();
        }
        break;
      }
      case "rays": {
        if (layer !== "behind") break;
        const count = 8;
        const pulse = 0.88 + 0.22 * Math.sin(t * 3.4);
        ctx.strokeStyle = glowHex;
        ctx.lineCap = "round";
        for (let i = 0; i < count; i++) {
          const ang = t * 0.45 + (i * Math.PI * 2) / count;
          const r1 = S * 0.33;
          const r2 = S * (0.43 + 0.04 * Math.sin(t * 5 + i)) * pulse;
          ctx.globalAlpha = (0.35 + 0.35 * Math.max(0, Math.sin(t * 4 + i))) * fx;
          ctx.lineWidth = Math.max(1.2, S * 0.024);
          ctx.beginPath();
          ctx.moveTo(cx + Math.cos(ang) * r1, cy + Math.sin(ang) * r1);
          ctx.lineTo(cx + Math.cos(ang) * r2, cy + Math.sin(ang) * r2);
          ctx.stroke();
        }
        break;
      }
      case "radar": {
        if (layer !== "front") break;
        for (let i = 0; i < 2; i++) {
          const p = (t * 1.9 + i * 0.5) % 1;
          ctx.strokeStyle = glowHex;
          ctx.globalAlpha = (1 - p) * fx * 0.85;
          ctx.lineWidth = Math.max(1.2, S * 0.024);
          ctx.lineCap = "round";
          ctx.beginPath();
          ctx.arc(cx, cy - S * 0.38, S * (0.06 + 0.12 * p), -Math.PI * 0.82, -Math.PI * 0.18);
          ctx.stroke();
        }
        break;
      }
      case "satellite": {
        const ang = t * 2.4;
        const front = Math.sin(ang) >= 0;
        if ((layer === "front") !== front) break;
        const sx = cx + Math.cos(ang) * S * 0.42;
        const sy = cy - S * 0.08 + Math.sin(ang) * S * 0.16;
        ctx.globalAlpha = fx * (front ? 0.95 : 0.6);
        ctx.fillStyle = "#FF8B7B";
        ctx.beginPath();
        ctx.arc(sx, sy, S * (front ? 0.038 : 0.026), 0, Math.PI * 2);
        ctx.fill();
        break;
      }
      case "anime": {
        if (layer !== "front") break;
        const p = (t * 1.2) % 1;
        drawHeart(cx + S * 0.35, cy - S * (0.18 + 0.16 * p), S * 0.048, "#FF7EB6", Math.sin(p * Math.PI) * fx);
        sparkle(cx - S * 0.36, cy - S * 0.25, S * 0.055 * (0.6 + 0.4 * Math.sin(t * 6)), "#FFE680", fx);
        break;
      }
      case "spring": {
        if (layer !== "front") break;
        sparkle(cx + S * 0.22, cy - S * (0.34 + 0.04 * Math.sin(t * 7)), S * 0.05, glowHex, fx * 0.9);
        break;
      }
      case "feathers": {
        if (layer !== "front") break;
        for (let i = 0; i < 2; i++) {
          const p = (t * 0.65 + i * 0.5) % 1;
          const x = cx + (i === 0 ? -1 : 1) * S * 0.34 + S * 0.04 * Math.sin(p * Math.PI * 2);
          const y = cy - S * 0.15 + S * 0.38 * p;
          ctx.save();
          ctx.translate(x, y);
          ctx.rotate(0.5 * Math.sin(p * Math.PI * 2));
          ctx.globalAlpha = Math.sin(p * Math.PI) * fx * 0.9;
          ctx.fillStyle = i === 0 ? "#F4B860" : "#FFE0A3";
          ctx.beginPath();
          ctx.ellipse(0, 0, S * 0.036, S * 0.016, 0, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
        }
        break;
      }
      case "wink": {
        if (layer !== "front") break;
        sparkle(cx + S * 0.33, cy - S * 0.27, S * 0.056 * (0.65 + 0.35 * Math.sin(t * 5)), "#FFF2A6", fx * 0.9);
        break;
      }
      case "stars": {
        if (layer !== "behind") break;
        for (let i = 0; i < 4; i++) {
          const ang = i * 1.6 + 0.4;
          const r = S * 0.41;
          const pulse = 0.5 + 0.5 * Math.sin(t * 4.5 + i * 1.4);
          sparkle(cx + Math.cos(ang) * r, cy + Math.sin(ang) * r, S * 0.045 * pulse, i % 2 === 0 ? "#FFFFFF" : glowHex, pulse * fx);
        }
        break;
      }
      case "heart": {
        if (layer !== "front") break;
        for (let i = 0; i < 2; i++) {
          const p = (t * 0.78 + i * 0.5) % 1;
          const hx = cx + S * (0.31 + 0.04 * Math.sin(p * Math.PI * 2)) * (i === 0 ? 1 : -1);
          const hy = cy - S * (0.14 + 0.24 * p);
          drawHeart(hx, hy, S * 0.052, "#FF7BA9", Math.sin(p * Math.PI) * fx * 0.92);
        }
        break;
      }
      case "wisps": {
        if (layer !== "behind") break;
        for (let i = 0; i < 3; i++) {
          const p = (t * 0.7 + i * 0.33) % 1;
          const wx = cx + (i - 1) * S * 0.25 + S * 0.04 * Math.sin(p * Math.PI * 2 + i);
          const wy = cy + S * (0.26 - 0.5 * p);
          ctx.globalAlpha = Math.sin(p * Math.PI) * fx * 0.78;
          ctx.fillStyle = i % 2 === 0 ? glowHex : "#E6D8FF";
          ctx.beginPath();
          ctx.arc(wx, wy, S * (0.04 * (1 - p * 0.4)), 0, Math.PI * 2);
          ctx.fill();
        }
        break;
      }
      case "leaves": {
        if (layer !== "front") break;
        for (let i = 0; i < 3; i++) {
          const p = (t * 0.65 + i * 0.33) % 1;
          const lx = cx + (i - 1) * S * 0.26 + S * 0.05 * Math.sin(p * Math.PI * 2 + i);
          const ly = cy - S * 0.2 + S * 0.42 * p;
          ctx.save();
          ctx.translate(lx, ly);
          ctx.rotate(p * 3 + i);
          ctx.globalAlpha = Math.sin(p * Math.PI) * fx * 0.9;
          ctx.fillStyle = glowHex;
          ctx.beginPath();
          ctx.ellipse(0, 0, S * 0.036, S * 0.017, 0, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
        }
        break;
      }
      case "pixels": {
        if (layer !== "front") break;
        const colors = ["#8EF59D", "#FF6B7B", "#6BB8FF", "#FFE26A"];
        for (let i = 0; i < 4; i++) {
          const p = (t * 1.15 + i * 0.25) % 1;
          const px = cx + (i - 1.5) * S * 0.21;
          const py = cy - S * (0.25 + 0.2 * p);
          const sz = Math.max(2.5, S * 0.048 * (1 - 0.35 * p));
          ctx.globalAlpha = Math.sin(p * Math.PI) * fx * 0.95;
          ctx.fillStyle = colors[i];
          ctx.fillRect(px - sz / 2, py - sz / 2, sz, sz);
        }
        break;
      }
      case "beam": {
        if (layer !== "behind") break;
        // Rayo abductor bajo el platillo volante.
        const pulse = 0.72 + 0.28 * Math.sin(t * 5);
        const topY = cy + S * 0.14;
        const botY = cy + S * 0.48;
        const grad = ctx.createLinearGradient(0, topY, 0, botY);
        grad.addColorStop(0, `rgba(107, 245, 168, ${0.52 * fx * pulse})`);
        grad.addColorStop(1, "rgba(107, 245, 168, 0)");
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.moveTo(cx - S * 0.14, topY);
        ctx.lineTo(cx + S * 0.14, topY);
        ctx.lineTo(cx + S * 0.3, botY);
        ctx.lineTo(cx - S * 0.3, botY);
        ctx.closePath();
        ctx.fill();
        break;
      }
      case "fire": {
        if (layer !== "front") break;
        // Llamaradas y chispas saliendo de la boca del dragón.
        for (let i = 0; i < 4; i++) {
          const p = (t * 2.2 + i * 0.25) % 1;
          const fx0 = cx - S * (0.14 + 0.26 * p);
          const fy0 = cy + S * (0.04 + 0.05 * Math.sin(t * 9 + i) - 0.06 * p);
          ctx.globalAlpha = (1 - p) * fx * 0.95;
          ctx.fillStyle = p < 0.35 ? "#FFF18A" : p < 0.7 ? "#FF9B3D" : "#FF5A36";
          ctx.beginPath();
          ctx.arc(fx0, fy0, S * (0.052 * (1 - p * 0.55)), 0, Math.PI * 2);
          ctx.fill();
        }
        break;
      }
      case "bubbles": {
        if (layer !== "front") break;
        for (let i = 0; i < 4; i++) {
          const p = (t * 0.8 + i * 0.26) % 1;
          const bx = cx + (i % 2 === 0 ? -1 : 1) * S * (0.28 + 0.05 * i) + S * 0.03 * Math.sin(p * Math.PI * 2 + i);
          const by = cy + S * (0.24 - 0.54 * p);
          const br = S * (0.028 + 0.012 * (i % 2));
          ctx.globalAlpha = Math.sin(p * Math.PI) * fx * 0.88;
          ctx.strokeStyle = glowHex;
          ctx.lineWidth = Math.max(1, S * 0.018);
          ctx.beginPath();
          ctx.arc(bx, by, br, 0, Math.PI * 2);
          ctx.stroke();
          ctx.fillStyle = "#FFFFFF";
          ctx.beginPath();
          ctx.arc(bx - br * 0.32, by - br * 0.32, br * 0.26, 0, Math.PI * 2);
          ctx.fill();
        }
        break;
      }
      case "music": {
        if (layer !== "front") break;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        const notes = ["♪", "♫"];
        for (let i = 0; i < 2; i++) {
          const p = (t * 0.85 + i * 0.5) % 1;
          const nx = cx + (i === 0 ? -1 : 1) * S * (0.31 + 0.05 * p);
          const ny = cy - S * (0.14 + 0.26 * p);
          ctx.globalAlpha = Math.sin(p * Math.PI) * fx * 0.95;
          ctx.font = `700 ${Math.max(9, S * 0.14)}px system-ui, -apple-system, sans-serif`;
          ctx.lineWidth = Math.max(1.8, S * 0.022);
          ctx.strokeStyle = pal.ink;
          ctx.strokeText(notes[i], nx, ny);
          ctx.fillStyle = glowHex;
          ctx.fillText(notes[i], nx, ny);
        }
        break;
      }
      case "toast": {
        if (layer !== "front") break;
        // Vapor cálido subiendo sobre la tostadora.
        ctx.strokeStyle = "#FFF7DC";
        ctx.lineCap = "round";
        ctx.lineWidth = Math.max(1.2, S * 0.022);
        for (let i = 0; i < 2; i++) {
          const p = (t * 0.95 + i * 0.5) % 1;
          const sx = cx + (i === 0 ? -0.1 : 0.1) * S;
          const sy = cy - S * (0.28 + 0.16 * p);
          ctx.globalAlpha = Math.sin(p * Math.PI) * fx * 0.82;
          ctx.beginPath();
          ctx.moveTo(sx, sy);
          ctx.quadraticCurveTo(sx + S * 0.04 * Math.sin(t * 5 + i), sy - S * 0.06, sx, sy - S * 0.11);
          ctx.stroke();
        }
        break;
      }
      case "spores": {
        if (layer !== "front") break;
        // Brillo cálido en el farolillo y esporas doradas flotando.
        drawAura(cx - S * 0.23, cy + S * 0.09, S * 0.17, hex("#FFD86B"), (0.45 + 0.35 * Math.sin(t * 5)) * fx);
        for (let i = 0; i < 4; i++) {
          const p = (t * 0.65 + i * 0.25) % 1;
          const x = cx + (i - 1.5) * S * 0.2 + S * 0.04 * Math.sin(p * Math.PI * 2 + i);
          const y = cy + S * (0.22 - 0.48 * p);
          ctx.globalAlpha = Math.sin(p * Math.PI) * fx * 0.92;
          ctx.fillStyle = i % 2 === 0 ? "#FFE27A" : "#B8FF9E";
          ctx.beginPath();
          ctx.arc(x, y, S * 0.024, 0, Math.PI * 2);
          ctx.fill();
        }
        break;
      }
      case "visor": {
        if (layer !== "front") break;
        const p = (t * 0.9) % 1;
        if (p < 0.55) {
          const u = p / 0.55;
          const gx = cx + S * (-0.28 + 0.56 * u);
          sparkle(gx, cy - S * 0.08, S * 0.055 * Math.sin(u * Math.PI), "#FFFFFF", Math.sin(u * Math.PI) * fx);
        }
        break;
      }
      case "slime": {
        if (layer !== "front") break;
        const colors = ["#7CF5C8", "#A7B8FF", "#FFE09E"];
        for (let i = 0; i < 3; i++) {
          const p = (t * 0.95 + i * 0.33) % 1;
          const bx = cx + (i - 1) * S * 0.26;
          const by = cy + S * (0.2 - 0.46 * p);
          ctx.globalAlpha = Math.sin(p * Math.PI) * fx * 0.9;
          ctx.fillStyle = colors[i];
          ctx.beginPath();
          ctx.arc(bx, by, S * 0.032, 0, Math.PI * 2);
          ctx.fill();
        }
        break;
      }
      case "thruster": {
        if (layer !== "behind") break;
        // Chorro propulsor hacia abajo-izquierda del cohete inclinado.
        for (let i = 0; i < 4; i++) {
          const p = (t * 2.6 + i * 0.25) % 1;
          const tx = cx - S * (0.22 + 0.2 * p) + S * 0.025 * Math.sin(t * 14 + i);
          const ty = cy + S * (0.22 + 0.2 * p) + S * 0.025 * Math.cos(t * 14 + i);
          ctx.globalAlpha = (1 - p) * fx * 0.95;
          ctx.fillStyle = p < 0.35 ? "#FFF4A3" : p < 0.7 ? "#FF9A3D" : "#FF5533";
          ctx.beginPath();
          ctx.arc(tx, ty, S * (0.068 * (1 - p * 0.65)), 0, Math.PI * 2);
          ctx.fill();
        }
        break;
      }
    }
    ctx.restore();
  }

  function badge(kind: string, S: number, t: number, tone: string, ink: string): void {
    if (kind === "wave") {
      // Dos arcos a la derecha: está escuchando.
      ctx.strokeStyle = tone;
      ctx.lineCap = "round";
      for (let i = 0; i < 2; i++) {
        const phase = (t * 1.6 + i * 0.5) % 1;
        ctx.globalAlpha = 0.25 + 0.75 * (1 - phase);
        ctx.lineWidth = S * 0.035;
        ctx.beginPath();
        ctx.arc(S * 0.9, S * 0.5, S * (0.08 + 0.07 * i + 0.03 * phase), -0.7, 0.7);
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
      return;
    }
    const cx = S * 0.83, cy = S * 0.17, r = S * 0.155;
    const pulse = kind === "question" ? 1 + 0.07 * Math.sin(t * 4) : 1;
    ctx.fillStyle = tone;
    ctx.beginPath();
    ctx.arc(cx, cy, r * pulse, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = ink;
    ctx.fillStyle = ink;
    ctx.lineWidth = S * 0.04;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    if (kind === "dots") {
      for (let i = 0; i < 3; i++) {
        const a = 0.35 + 0.65 * Math.max(0, Math.sin(t * 5 - i * 0.9));
        ctx.globalAlpha = a;
        ctx.beginPath();
        ctx.arc(cx + (i - 1) * r * 0.5, cy, r * 0.15, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = 1;
    } else if (kind === "check") {
      ctx.beginPath();
      ctx.moveTo(cx - r * 0.45, cy + r * 0.02);
      ctx.lineTo(cx - r * 0.1, cy + r * 0.36);
      ctx.lineTo(cx + r * 0.48, cy - r * 0.32);
      ctx.stroke();
    } else if (kind === "alert") {
      ctx.beginPath();
      ctx.moveTo(cx, cy - r * 0.5);
      ctx.lineTo(cx, cy + r * 0.1);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(cx, cy + r * 0.46, r * 0.09, 0, Math.PI * 2);
      ctx.fill();
    } else if (kind === "question") {
      ctx.beginPath();
      ctx.arc(cx, cy - r * 0.2, r * 0.28, Math.PI * 1.05, Math.PI * 2.45);
      ctx.lineTo(cx, cy + r * 0.2);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(cx, cy + r * 0.5, r * 0.09, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  /** `live`: `img` es el bot 3D en vivo, que ya vuelve la cabeza hacia donde mira (no hace falta ladear toda la imagen). */
  function drawIllustrated(S: number, t: number, pal: Palette, sp: StateSpec, curPose: Pose, img: CanvasImageSource, live = false): void {
    const glowHex = design.glow ?? design.accent ?? pal.accent;
    const glowRgb = hex(glowHex);
    const idleStyle: KioIdleStyle = design.idleStyle ?? "bounce";
    const reduced = !!o.reducedMotion;
    const im = reduced ? { dx: 0, dy: 0, sx: 1, sy: 1, rot: 0, idleBurst: 0, idlePhase: 0, cadence: 0 }
      : iconMotion(state, sp.motion, idleStyle, t, since);
    lastBurstActive = im.idleBurst > 0;

    // Intensidad de los efectos propios del personaje según estado.
    const fx = reduced || state === "quiet" || gesture === "doze" ? 0
      : state === "thinking" || state === "responding" ? 1
      : state === "listening" ? 0.8
      : state === "idle" ? im.idleBurst
      : 0.4;

    // Los diseños con `expand: true` (Núcleo, Red, Estrella, Bombilla, Glifo, Medusa) se expanden y contraen.
    let expandScale = 1;
    if (!reduced && design.expand && state !== "quiet" && gesture !== "doze") {
      expandScale = state === "idle" ? 1 + 0.05 * im.idleBurst : 1 + 0.055 * Math.sin(t * 3.1);
    }
    // Slime añade un bamboleo gelatinoso extra.
    const slimeWobble = !reduced && design.effect === "slime" && state !== "quiet" && gesture !== "doze"
      ? 0.035 * Math.sin(t * 5.2) : 0;

    // Reactividad al cursor/escritura cuando está libre.
    let gazeDx = 0, gazeDy = 0, gazeRot = 0, perk = 1;
    if (!reduced && !gesture && (state === "idle" || state === "listening" || state === "awaiting_confirmation")) {
      if (!live) {
        gazeDx = curPose.lookX * 0.034;
        gazeDy = curPose.lookY * 0.024;
        gazeRot = curPose.lookX * 0.075;
      }
      if (state === "idle") perk = 1 + 0.04 * interest;
    }

    const cx = S / 2 + (im.dx + gazeDx) * S;
    const cy = S / 2 + (im.dy + gazeDy) * S;
    const iconBox = S * 0.94;

    ctx.save();
    if (state === "quiet") ctx.globalAlpha = 0.55;

    // 1. Aura de fondo según estado.
    if (!reduced && state !== "quiet") {
      if (state === "thinking") {
        drawAura(cx, cy, S * 0.48, glowRgb, 0.24 + 0.14 * Math.sin(t * 3.6));
      } else if (state === "listening") {
        drawAura(cx, cy, S * 0.46, glowRgb, 0.18 + 0.1 * Math.sin(t * 4.2));
      } else if (state === "responding") {
        const ringP = (t * 1.9) % 1;
        drawAura(cx, cy, S * (0.42 + 0.08 * im.cadence), glowRgb, 0.2 + 0.16 * im.cadence);
        ctx.save();
        ctx.strokeStyle = glowHex;
        ctx.globalAlpha = (1 - ringP) * (0.28 + 0.25 * im.cadence);
        ctx.lineWidth = Math.max(1.2, S * 0.024);
        ctx.beginPath();
        ctx.arc(cx, cy, S * (0.28 + 0.19 * ringP), 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      } else if (state === "awaiting_confirmation") {
        drawAura(cx, cy, S * 0.45, hex(pal.warn), 0.16 + 0.1 * Math.sin(t * 3.5));
      } else if (state === "error") {
        drawAura(cx, cy, S * 0.45, hex(pal.bad), 0.26 * Math.exp(-Math.max(0, t - since) * 1.2));
      } else if (state === "success") {
        drawAura(cx, cy, S * 0.47, hex(pal.good), 0.24 * Math.exp(-Math.max(0, t - since) * 1.1));
      } else if (gesture !== "doze" && im.idleBurst > 0) {
        drawAura(cx, cy, S * 0.46, glowRgb, (idleStyle === "glow" ? 0.34 : 0.18) * im.idleBurst);
      }
    }

    // 2. Efecto trasero propio del personaje + motas orbitales al pensar.
    drawCharacterEffect(design.effect, "behind", S, cx, cy, t, fx, glowHex, pal);

    const orbitMotes = !reduced && state === "thinking" ? [0, 1, 2].map((i) => {
      const ang = t * 2.5 + i * ((Math.PI * 2) / 3);
      return {
        x: cx + Math.cos(ang) * S * 0.38,
        y: cy + Math.sin(ang) * S * 0.15 - S * 0.04 * Math.cos(ang * 0.5),
        r: S * (0.032 + 0.012 * Math.sin(ang)),
        front: Math.sin(ang) >= 0,
        alpha: 0.48 + 0.45 * (0.5 + 0.5 * Math.sin(ang)),
      };
    }) : [];
    for (const m of orbitMotes) {
      if (!m.front) sparkle(m.x, m.y, m.r * 1.5, glowHex, m.alpha * 0.75);
    }

    // 3. Icono ilustrado transformado desde el centro.
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(im.rot + gazeRot);
    ctx.scale((im.sx + slimeWobble) * perk * expandScale, (im.sy - slimeWobble) * perk * expandScale);
    if (live) ctx.imageSmoothingQuality = "high"; // el fotograma 3D se reduce desde 64–256 px
    ctx.drawImage(img, -iconBox / 2, -iconBox / 2, iconBox, iconBox);

    // Reflejo diagonal suave en reposo para estilos "glint".
    if (!reduced && state === "idle" && gesture !== "doze" && idleStyle === "glint" && im.idleBurst > 0) {
      ctx.save();
      ctx.beginPath();
      ctx.arc(0, 0, iconBox * 0.43, 0, Math.PI * 2);
      ctx.clip();
      const sweep = -0.65 + im.idlePhase * 1.3;
      const sx0 = sweep * iconBox;
      const sheen = ctx.createLinearGradient(sx0 - iconBox * 0.16, -iconBox * 0.4, sx0 + iconBox * 0.16, iconBox * 0.4);
      sheen.addColorStop(0, "rgba(255,255,255,0)");
      sheen.addColorStop(0.5, `rgba(255,255,255,${0.32 * im.idleBurst})`);
      sheen.addColorStop(1, "rgba(255,255,255,0)");
      ctx.fillStyle = sheen;
      ctx.fillRect(-iconBox / 2, -iconBox / 2, iconBox, iconBox);
      ctx.restore();
    }
    ctx.restore();

    // 4. Efecto frontal propio del personaje + destellos de estado + «z Z».
    drawCharacterEffect(design.effect, "front", S, cx, cy, t, fx, glowHex, pal);

    for (const m of orbitMotes) {
      if (m.front) sparkle(m.x, m.y, m.r * 1.7, glowHex, m.alpha);
    }

    if (!reduced && state === "responding") {
      sparkle(cx + S * 0.34, cy - S * 0.24 - S * 0.04 * im.cadence, S * (0.04 + 0.03 * im.cadence), glowHex, 0.45 + 0.5 * im.cadence);
      sparkle(cx - S * 0.33, cy - S * 0.18 + S * 0.03 * im.cadence, S * (0.03 + 0.02 * im.cadence), pal.paper, 0.35 + 0.4 * im.cadence);
    } else if (!reduced && state === "success") {
      const decay = Math.exp(-Math.max(0, t - since) * 1.5);
      if (decay > 0.05) {
        sparkle(cx - S * 0.34, cy - S * 0.25, S * 0.065 * decay, pal.good, decay);
        sparkle(cx + S * 0.35, cy + S * 0.22, S * 0.055 * decay, glowHex, decay);
      }
    } else if (attentionSparkle(state, gesture, reduced, live, curPose.lookX, curPose.lookY)) {
      // Pequeño destello de atención hacia donde mira cuando sigue el cursor o lo que escribes.
      sparkle(cx + curPose.lookX * S * 0.28, cy + curPose.lookY * S * 0.22, S * 0.026, glowHex, 0.55);
    }

    if (!reduced && gesture === "doze" && state === "idle") {
      drawZzz(S, t, pal);
    }

    ctx.restore();
    if (sp.badge) badge(sp.badge, S, reduced ? 0.3 : t, pal[sp.tone as keyof Palette], pal.ink);
  }

  function drawVector(S: number, t: number, pal: Palette, sp: StateSpec, curPose: Pose): void {
    // Parpadeo.
    let lid = 1;
    if (sp.blink && !o.reducedMotion) {
      if (blinkAt < 0 && t > nextBlink) blinkAt = t;
      if (blinkAt >= 0) {
        const p = (t - blinkAt) / spec.blink.duration;
        if (p >= 1) { blinkAt = -1; nextBlink = t + spec.blink.every + (Math.random() - 0.5) * spec.blink.jitter; }
        else lid = 0.12 + 0.88 * Math.abs(Math.cos(p * Math.PI));
      }
    } else blinkAt = -1;

    const [dx, dy, sx, sy] = o.reducedMotion ? [0, 0, 1, 1] : motion(sp.motion, t, since);
    let lookX = curPose.lookX, lookY = curPose.lookY, open = curPose.open;
    if (!o.reducedMotion) {
      const eyes = eyeMotion(sp.motion, t, [lookX, lookY]);
      if (eyes) [lookX, lookY] = eyes;
      if (sp.motion === "talk") open *= 1 + 0.1 * Math.sin(t * 9);
      if (sp.motion === "breathe" && !gaze) lookX += 0.35 * Math.sin(t * 0.37) * Math.max(0, Math.sin(t * 0.11));
    }

    ctx.save();
    const inset = S * (design.inset ?? spec.body.inset);
    const side = S - inset * 2;
    ctx.translate(S / 2 + dx * S, S - inset + dy * S);
    ctx.scale(sx, sy);
    ctx.translate(-S / 2, -(S - inset));
    ctx.save();
    ctx.translate(S / 2, S / 2);
    ctx.scale(spread, spread);
    ctx.translate(-S / 2, -S / 2);
    ctx.globalAlpha = state === "quiet" ? 0.45 : 1;
    for (const shape of design.behind ?? []) decal(shape, S);
    ctx.restore();
    const bodyColor = rgb(curPose.mix);
    if (design.shell) {
      const shell = sp.body === "accent" ? design.shell : { ...design.shell, shade: undefined };
      decal(shell, S, bodyColor);
    } else if (!design.hideBody) {
      ctx.fillStyle = bodyColor;
      roundRect(inset, inset, side, side, side * (design.radius ?? spec.body.radius));
      ctx.fill();
    }
    ctx.globalAlpha = state === "quiet" ? 0.45 : 1;
    for (const shape of design.details ?? []) decal(shape, S);
    const speed = SIGNAL_SPEED[state];
    if (speed) {
      (design.signals ?? []).forEach((shape, i) => {
        ctx.globalAlpha = o.reducedMotion ? 0.75 : 0.28 + 0.72 * Math.max(0, Math.sin(t * speed - i * 1.35));
        decal(shape, S);
      });
    }
    ctx.globalAlpha = 1;

    const e = { ...spec.eyes, ...design.eyes };
    const ink = design.ink ?? pal.ink;
    const ew = S * e.w;
    const eh = Math.max(S * 0.03, S * e.h * open * lid);
    const cy = S * e.y + lookY * S * e.travel;
    for (const side2 of [-1, 1]) {
      const cx = S / 2 + side2 * (S * e.gap) / 2 + lookX * S * e.travel;
      const ey = cy - (side2 === 1 ? curPose.raise * S : 0);
      ctx.save();
      ctx.translate(cx, ey);
      ctx.rotate(side2 * curPose.tilt);
      if (e.brow) {
        ctx.strokeStyle = e.brow;
        ctx.lineWidth = S * 0.024;
        ctx.lineCap = "round";
        const by = -eh / 2 - S * 0.046;
        ctx.beginPath();
        ctx.moveTo(-ew * 0.56, by + S * 0.013);
        ctx.quadraticCurveTo(0, by - S * 0.031, ew * 0.56, by + S * 0.013);
        ctx.stroke();
      }
      if (curPose.arc > 0.5) {
        ctx.strokeStyle = ink;
        ctx.lineWidth = S * 0.055;
        ctx.lineCap = "round";
        ctx.beginPath();
        ctx.arc(0, S * 0.045, ew * 0.62, Math.PI * 1.12, Math.PI * 1.88);
        ctx.stroke();
      } else if (e.art?.length) {
        ctx.translate(-ew / 2, -eh / 2);
        ctx.scale(ew, eh);
        for (const shape of e.art) decal(shape, 1);
        ctx.translate(lookX * 0.1, lookY * 0.08);
        for (const shape of e.iris ?? []) decal(shape, 1);
      } else {
        ctx.fillStyle = ink;
        roundRect(-ew / 2, -eh / 2, ew, eh, ew / 2);
        ctx.fill();
      }
      ctx.restore();
    }
    ctx.restore();
    if (sp.badge) badge(sp.badge, S, o.reducedMotion ? 0.3 : t, pal[sp.tone as keyof Palette], pal.ink);
  }

  function draw(tIn?: number): void {
    const t = tIn ?? now();
    const dpr = Math.max(1, window.devicePixelRatio || 1);
    const css = canvas.clientWidth || canvas.width / dpr || 64;
    if (canvas.width !== Math.round(css * dpr)) { canvas.width = canvas.height = Math.round(css * dpr); }
    const S = canvas.width;
    const pal = o.palette();
    const sp = current();
    const target = poseOf(sp, pal);
    if (sp.body === "accent" && design.accent) target.mix = hex(design.accent);
    // Solo mira a su alrededor cuando no está ocupado en otra cosa.
    if (!gesture && !o.reducedMotion && (state === "idle" || state === "listening" || state === "awaiting_confirmation")) {
      if (gaze) [target.lookX, target.lookY] = gaze;
      target.open += 0.16 * interest;
    }
    const dt = last ? Math.min(0.1, Math.max(0, t - last)) : 0;
    last = t;
    frameDt = dt;
    const targetSpread = design.expand ? EXPANSION[state] ?? 0.9 : 1;
    spread = !pose || o.reducedMotion ? targetSpread : spread + (targetSpread - spread) * (1 - Math.exp(-spec.ease * dt));
    if (!pose || o.reducedMotion) pose = target;
    else {
      const k = 1 - Math.exp(-spec.ease * dt);
      const mixTo = (a: number, b: number) => a + (b - a) * k;
      pose = {
        open: mixTo(pose.open, target.open), arc: mixTo(pose.arc, target.arc), tilt: mixTo(pose.tilt, target.tilt), raise: mixTo(pose.raise, target.raise),
        lookX: mixTo(pose.lookX, target.lookX), lookY: mixTo(pose.lookY, target.lookY), mix: pose.mix.map((c, i) => mixTo(c, target.mix[i])),
      };
    }
    settled = Math.abs(pose.lookX - target.lookX) + Math.abs(pose.lookY - target.lookY) + Math.abs(pose.open - target.open) < 0.02;

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, S, S);
    const live = furFrame(S, t, sp, pose);
    if (furPending && !live) return; // el 3D está de camino: nada antes que el bueno
    if (furConfig) { const how = live ? "fur" : "png"; if (canvas.dataset.render !== how) canvas.dataset.render = how; }
    if (live) drawIllustrated(S, t, pal, sp, pose, live, true);
    else if (iconEntry?.ready) drawIllustrated(S, t, pal, sp, pose, iconEntry.img);
    else drawVector(S, t, pal, sp, pose);
  }

  // Cadencia: estados activos fluidos; dormido o ráfaga de reposo a ~30fps; reposo calmo a ~18fps; concentración quieto.
  let running = false;
  let wait = 0;
  const idleGap = () => {
    if (state === "quiet") return 400;
    if (!settled || blinkAt >= 0 || bot?.busy) return 0;
    if (gesture === "doze" || lastBurstActive) return 33;
    if (state === "idle") return 55;
    return 0;
  };
  const schedule = () => {
    if (!running) return;
    const gap = Math.max(idleGap(), o.preview ? 33 : 0);
    if (gap) wait = window.setTimeout(() => { raf = requestAnimationFrame(loop); }, gap);
    else raf = requestAnimationFrame(loop);
  };
  const loop = () => { if (!running) return; draw(); schedule(); };
  const cancel = () => { cancelAnimationFrame(raf); clearTimeout(wait); raf = 0; wait = 0; };
  return {
    set(next, activity) {
      if (!STATES[next]) return;
      const g = activity && GESTURES[activity] && (activity === "doze" ? next === "idle" : next === "thinking") ? activity : null;
      if (next === state && g === gesture) return;
      gesture = g;
      state = next;
      since = now();
      if (o.reducedMotion || !running) { draw(); return; }
      cancel(); // el cambio de estado se ve al momento, sin esperar al siguiente latido del reposo
      raf = requestAnimationFrame(loop);
    },
    look(next, keen = 0) {
      const moved = (next === null) !== (gaze === null) || keen !== interest || (!!next && !!gaze && Math.hypot(next[0] - gaze[0], next[1] - gaze[1]) > 0.04);
      if (!moved) return;
      gaze = next;
      interest = keen;
      if (running && wait && !o.reducedMotion) { cancel(); raf = requestAnimationFrame(loop); }
    },
    draw,
    start() { if (o.reducedMotion) { draw(); return; } if (!running) { running = true; raf = requestAnimationFrame(loop); } },
    stop() { disposed = true; running = false; cancel(); },
    startFur,
  };
}

/** Paleta del personaje según el tema activo de Kioku. */
export function themePalette(): Palette {
  const theme = document.documentElement.dataset.theme ?? "dark";
  const light = theme === "light" || (theme === "auto" && matchMedia("(prefers-color-scheme: light)").matches);
  return (light ? spec.palette.light : spec.palette.dark) as Palette;
}
