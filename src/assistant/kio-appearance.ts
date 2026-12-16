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

export function isKioAppearance(value: unknown): value is KioAppearance {
  return typeof value === "string" && Object.hasOwn(KIO_DESIGNS, value);
}

export function kioIconUrl(id: KioAppearance): string {
  return `/icons/kio/${id}.png`;
}
