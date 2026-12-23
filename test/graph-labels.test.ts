import { test } from "node:test";
import assert from "node:assert/strict";
import { placeLabels, type LabelBox, type LabelInput, type Viewport } from "../web/src/graph-labels.ts";

/** La versión anterior, contra todas las etiquetas ya colocadas: referencia de equivalencia. */
function reference(items: readonly LabelInput[], view: Viewport, margin: number) {
  const x0 = -view.tx / view.k + margin, x1 = (view.w - view.tx) / view.k - margin;
  const y0 = -view.ty / view.k + margin, y1 = (view.h - view.ty) / view.k - margin;
  const placed: LabelBox[] = [];
  const sorted = [...items].sort((a, b) => b.priority - a.priority);
  const out: { item: LabelInput; box: LabelBox }[] = [];
  for (const item of sorted) {
    const box = { x0: item.x - item.w / 2, y0: item.y - item.h / 2, x1: item.x + item.w / 2, y1: item.y + item.h / 2 };
    if (box.x0 < x0 || box.x1 > x1 || box.y0 < y0 || box.y1 > y1) continue;
    if (placed.some((other) => box.x0 < other.x1 + margin && box.x1 > other.x0 - margin && box.y0 < other.y1 + margin && box.y1 > other.y0 - margin)) continue;
    placed.push(box);
    out.push({ item, box });
  }
  return out;
}

function random(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test("etiquetas: la rejilla espacial coloca exactamente las mismas que la comparación con todas", () => {
  const rnd = random(42);
  for (let round = 0; round < 120; round++) {
    const view: Viewport = {
      w: 700 + rnd() * 700, h: 420 + rnd() * 480,
      k: 0.2 + rnd() * 2.6, tx: (rnd() - 0.5) * 1200, ty: (rnd() - 0.5) * 900,
    };
    const margin = 2 / view.k;
    const count = 1 + Math.floor(rnd() * (round < 80 ? 160 : 500));
    const items: LabelInput[] = [];
    for (let i = 0; i < count; i++) {
      items.push({
        x: (rnd() - 0.5) * 1200, y: (rnd() - 0.5) * 900,
        w: 18 + rnd() * 220, h: 13 + rnd() * 18,
        priority: Math.floor(rnd() * 5),
        text: `Etiqueta ${i}`, textColor: "#fff", dim: rnd() < 0.2,
      });
    }
    // Muchas posiciones repetidas (peor caso para la rejilla) y etiquetas justo en los bordes.
    for (let i = 0; i < Math.min(30, items.length); i++) items[(i * 7) % items.length].x = items[0].x;
    const got = placeLabels(items, view, margin);
    const want = reference(items, view, margin);
    assert.deepEqual(
      got.map((p) => [p.item.text, p.item.x, p.item.y, p.box.x0, p.box.y0, p.box.x1, p.box.y1]),
      want.map((p) => [p.item.text, p.item.x, p.item.y, p.box.x0, p.box.y0, p.box.x1, p.box.y1]),
      `ronda ${round} (${count} etiquetas)`,
    );
  }
});
