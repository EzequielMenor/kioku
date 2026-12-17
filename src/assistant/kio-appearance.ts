import designs from "./kio-appearances.json" with { type: "json" };

export type KioAppearance = keyof typeof designs;
export type KioIdleStyle = "bounce" | "float" | "glint" | "twinkle" | "glow" | "wiggle";
export type KioEffect =
  | "wink" | "radar" | "mic" | "anime" | "runes" | "satellite"
  | "pulse_rings" | "network" | "rays" | "spring" | "rain" | "feathers"
  | "stars" | "heart" | "wisps" | "leaves" | "pixels" | "beam"
  | "fire" | "bubbles" | "music" | "toast" | "spores" | "visor"
  | "slime" | "thruster";
export const DEFAULT_KIO_APPEARANCE: KioAppearance = "classic";

export interface KioDecal {
  kind: "ellipse" | "roundRect" | "polygon" | "ring" | "curve";
  color: string;
  shade?: string;
  stroke?: number;
  p: number[];
}

export interface KioDesign {
  label: string;
  accent?: string;
  ink?: string;
  glow?: string;
  idleStyle?: KioIdleStyle;
  effect?: KioEffect;
  inset?: number;
  radius?: number;
  shell?: KioDecal;
  hideBody?: boolean;
  eyes?: { w?: number; h?: number; y?: number; gap?: number; brow?: string; art?: KioDecal[]; iris?: KioDecal[] };
  expand?: boolean;
  /**
   * Solo web: en vez del PNG, se pinta en vivo el bot 3D de pelo (`web/src/bot-fury.ts`). `shape` es una de las formas
   * de `FURY_SHAPES` y `color` cualquier color CSS. El PNG sigue haciendo falta: es lo que se ve mientras carga o sin
   * WebGL, y lo único que usan el Mac y Linux.
   */
  fur?: { shape?: string; color?: string };
  behind?: KioDecal[];
  details?: KioDecal[];
  signals?: KioDecal[];
}

export const KIO_DESIGNS = designs as Record<KioAppearance, KioDesign>;

// ── El bot de pelo (Clásico): formas y colores que se pueden elegir ───────────────────────────────────────────────
// Viven aquí y no en `web/src/bot-fury.ts` para que el daemon valide la elección sin cargar three.js.
export const FURY_SHAPES = ["sphere", "dodeca", "icosa", "squircle", "pill", "arch", "drop", "triangle", "cloud", "clover"] as const;
export type FuryShape = (typeof FURY_SHAPES)[number];
export const FURY_SHAPE_LABELS: Record<FuryShape, string> = {
  sphere: "Esfera", dodeca: "Dodecaedro", icosa: "Icosaedro", squircle: "Cojín", pill: "Píldora",
  arch: "Arco", drop: "Gota", triangle: "Triángulo", cloud: "Nube", clover: "Trébol",
};
/** Gris de gato y luego la paleta de StackD. */
export const FURY_COLORS = ["#A9AEB6", "#04CA73", "#1183FF", "#FE9903", "#01BCA7", "#FF329E"] as const;
export const FURY_COLOR_LABELS: Record<(typeof FURY_COLORS)[number], string> = {
  "#A9AEB6": "Gris", "#04CA73": "Verde", "#1183FF": "Azul", "#FE9903": "Naranja", "#01BCA7": "Turquesa", "#FF329E": "Rosa",
};
export const DEFAULT_FURY_SHAPE: FuryShape = "sphere";
export const DEFAULT_FURY_COLOR = "#1183FF";
export const isFuryShape = (v: unknown): v is FuryShape => typeof v === "string" && (FURY_SHAPES as readonly string[]).includes(v);
/** Color elegido: `#RRGGBB` (el selector de color del navegador lo da así). */
export const isFuryColor = (v: unknown): v is string => typeof v === "string" && /^#[0-9a-fA-F]{6}$/.test(v);

export type KioSize = "small" | "medium" | "large" | "xlarge";
export const DEFAULT_KIO_SIZE: KioSize = "medium";
export const KIO_SIZES: readonly { id: KioSize; label: string }[] = [
  { id: "small", label: "Pequeño" },
  { id: "medium", label: "Mediano" },
  { id: "large", label: "Grande" },
  { id: "xlarge", label: "Extra grande" },
];
export const KIO_SIZE_PX: Record<KioSize, {
  floating: number; floatingOpen: number; floatingQuiet: number;
  header: number; headerMobile: number; gallery: number;
  desktop: number; desktopQuiet: number;
}> = {
  small: { floating: 46, floatingOpen: 54, floatingQuiet: 36, header: 40, headerMobile: 34, gallery: 78, desktop: 60, desktopQuiet: 40 },
  medium: { floating: 64, floatingOpen: 74, floatingQuiet: 44, header: 52, headerMobile: 42, gallery: 96, desktop: 80, desktopQuiet: 48 },
  large: { floating: 84, floatingOpen: 96, floatingQuiet: 52, header: 64, headerMobile: 48, gallery: 112, desktop: 104, desktopQuiet: 58 },
  xlarge: { floating: 108, floatingOpen: 120, floatingQuiet: 62, header: 76, headerMobile: 54, gallery: 128, desktop: 128, desktopQuiet: 68 },
};

export function isKioSize(value: unknown): value is KioSize {
  return typeof value === "string" && Object.hasOwn(KIO_SIZE_PX, value);
}

export function kioSizePx(value: unknown) {
  return KIO_SIZE_PX[isKioSize(value) ? value : DEFAULT_KIO_SIZE];
}

export function isKioAppearance(value: unknown): value is KioAppearance {
  return typeof value === "string" && Object.hasOwn(KIO_DESIGNS, value);
}

export function kioIconUrl(id: KioAppearance): string {
  return `/icons/kio/${id}.png`;
}
