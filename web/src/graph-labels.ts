// Colocación de etiquetas del grafo: rejilla espacial con el MISMO resultado que la comparación contra todas las
// etiquetas ya colocadas (mismo orden de prioridad, mismo criterio de solape y de borde). Pura para poder compararla.

export interface LabelBox { x0: number; y0: number; x1: number; y1: number }
export interface LabelInput {
  x: number; y: number; w: number; h: number; priority: number;
  text: string; textColor: string; dim: boolean;
}
export interface Viewport { w: number; h: number; k: number; tx: number; ty: number }
export interface PlacedLabel<T extends LabelInput> { item: T; box: LabelBox }

/** Coloca las etiquetas que caben y no pisan a otra ya colocada (en orden de prioridad estable). */
export function placeLabels<T extends LabelInput>(items: readonly T[], view: Viewport, margin: number): PlacedLabel<T>[] {
  const x0 = -view.tx / view.k + margin, x1 = (view.w - view.tx) / view.k - margin;
  const y0 = -view.ty / view.k + margin, y1 = (view.h - view.ty) / view.k - margin;
  // Orden estable por prioridad, igual que el sort anterior (mismo orden dentro de la misma prioridad).
  const sorted = [...items].sort((a, b) => b.priority - a.priority);
  let maxW = 1, maxH = 1;
  for (const item of sorted) { if (item.w > maxW) maxW = item.w; if (item.h > maxH) maxH = item.h; }
  const padded = margin * 2;
  const cell = Math.max(1, maxW + padded, maxH + padded);
  const buckets = new Map<string, LabelBox[]>();
  const out: PlacedLabel<T>[] = [];
  const key = (cx: number, cy: number) => `${cx},${cy}`;
  const forCells = (box: LabelBox, pad: number, fn: (cx: number, cy: number) => void) => {
    const cx0 = Math.floor((box.x0 - pad) / cell), cx1 = Math.floor((box.x1 + pad) / cell);
    const cy0 = Math.floor((box.y0 - pad) / cell), cy1 = Math.floor((box.y1 + pad) / cell);
    for (let cy = cy0; cy <= cy1; cy++) for (let cx = cx0; cx <= cx1; cx++) fn(cx, cy);
  };
  for (const item of sorted) {
    const box: LabelBox = { x0: item.x - item.w / 2, y0: item.y - item.h / 2, x1: item.x + item.w / 2, y1: item.y + item.h / 2 };
    if (box.x0 < x0 || box.x1 > x1 || box.y0 < y0 || box.y1 > y1) continue;
    // Solo hace falta mirar las celdas que pisa la caja; cada etiqueta ya colocada está en las celdas de su caja
    // ampliada por `margin`, así que cualquier solape real comparte al menos una celda.
    let hit = false;
    const seen = new Set<LabelBox>();
    forCells(box, 0, (cx, cy) => {
      if (hit) return;
      const bucket = buckets.get(key(cx, cy));
      if (!bucket) return;
      for (const other of bucket) {
        if (seen.has(other)) continue;
        seen.add(other);
        if (box.x0 < other.x1 + margin && box.x1 > other.x0 - margin && box.y0 < other.y1 + margin && box.y1 > other.y0 - margin) { hit = true; return; }
      }
    });
    if (hit) continue;
    forCells(box, margin, (cx, cy) => {
      const k = key(cx, cy);
      let bucket = buckets.get(k);
      if (!bucket) buckets.set(k, (bucket = []));
      bucket.push(box);
    });
    out.push({ item, box });
  }
  return out;
}
