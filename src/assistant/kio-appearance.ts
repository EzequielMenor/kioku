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
  behind?: KioDecal[];
  details?: KioDecal[];
  signals?: KioDecal[];
}

export const KIO_DESIGNS = designs as Record<KioAppearance, KioDesign>;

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
