// Kio, el personaje del compañero: pinta en un canvas lo que dice `companion/character.json`.
// El mismo algoritmo (mismos parámetros, mismos tiempos) está portado a Cairo en `companion/overlay/face.py`
// para el escritorio: si cambias uno, cambia el otro. Solo usa primitivas que existen en ambos (arcos, líneas, rellenos).
import spec from "../../companion/character.json" with { type: "json" };
import { DEFAULT_KIO_APPEARANCE, isKioAppearance, KIO_DESIGNS, type KioAppearance, type KioDecal } from "../../src/assistant/kio-appearance.ts";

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

const EXPANSION: Partial<Record<FaceState, number>> = { listening: 1.03, thinking: 1.12, responding: 1.06, quiet: 0.79 };
const SIGNAL_SPEED: Partial<Record<FaceState, number>> = { listening: 4, thinking: 7, responding: 13 };

export function createFace(canvas: HTMLCanvasElement, o: { palette(): Palette; reducedMotion?: boolean; appearance?: KioAppearance; preview?: boolean }): Face {
  const ctx = canvas.getContext("2d")!;
  const design = KIO_DESIGNS[isKioAppearance(o.appearance) ? o.appearance : DEFAULT_KIO_APPEARANCE];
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
  const now = () => performance.now() / 1000;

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
    let lookX = pose.lookX, lookY = pose.lookY, open = pose.open;
    if (!o.reducedMotion) {
      const eyes = eyeMotion(sp.motion, t, [lookX, lookY]);
      if (eyes) [lookX, lookY] = eyes;
      if (sp.motion === "talk") open *= 1 + 0.1 * Math.sin(t * 9);
      if (sp.motion === "breathe" && !gaze) lookX += 0.35 * Math.sin(t * 0.37) * Math.max(0, Math.sin(t * 0.11));
    }

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, S, S);
    ctx.save();
    // Cuerpo: el sello (cuadrado redondeado), apoyado en su base al respirar.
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
    const bodyColor = rgb(pose.mix);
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

    // Ojos.
    const e = { ...spec.eyes, ...design.eyes };
    const ink = design.ink ?? pal.ink;
    const ew = S * e.w;
    const eh = Math.max(S * 0.03, S * e.h * open * lid);
    const cy = S * e.y + lookY * S * e.travel;
    for (const side2 of [-1, 1]) {
      const cx = S / 2 + side2 * (S * e.gap) / 2 + lookX * S * e.travel;
      const ey = cy - (side2 === 1 ? pose.raise * S : 0);
      ctx.save();
      ctx.translate(cx, ey);
      ctx.rotate(side2 * pose.tilt);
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
      if (pose.arc > 0.5) {
        // Ojos sonrientes: un arco hacia arriba.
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

  // Cadencia: los estados activos van fluidos (cada fotograma); el reposo respira a ~12 fps y la concentración no se anima.
  // Un bucle continuo a 60 fps en una pestaña siempre abierta gastaría batería sin aportar nada.
  let running = false;
  let wait = 0;
  const idleGap = () => (state === "quiet" ? 400 : !settled || blinkAt >= 0 ? 0 : gesture === "doze" ? 250 : state === "idle" ? 100 : 0);
  const schedule = () => {
    if (!running) return;
    const gap = Math.max(idleGap(), o.preview ? 42 : 0);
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
    stop() { running = false; cancel(); },
  };
}

/** Paleta del personaje según el tema activo de Kioku. */
export function themePalette(): Palette {
  const theme = document.documentElement.dataset.theme ?? "dark";
  const light = theme === "light" || (theme === "auto" && matchMedia("(prefers-color-scheme: light)").matches);
  return (light ? spec.palette.light : spec.palette.dark) as Palette;
}
