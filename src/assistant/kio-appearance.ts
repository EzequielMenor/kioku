import designs from "./kio-appearances.json" with { type: "json" };

export type KioAppearance = keyof typeof designs;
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
