// Simulación de fuerzas del grafo, aislada para ejecutarse en un Web Worker (y en el hilo principal como respaldo
// o con «reducir movimiento»). Mismas ecuaciones que la versión anterior: pares exactos con corte 600, resortes de
// enlaces, gravedad central, amortiguación y parada al estabilizarse.

export interface SimNode { x: number; y: number; vx: number; vy: number; pinned: boolean }
export interface SimState { nodes: SimNode[]; edges: readonly (readonly [number, number])[]; alpha: number; still: number }

export const ALPHA_STEP = 0.015;
export const ALPHA_FIT = 0.03;
const STILL_DISPLACEMENT2 = 0.0025; // media de desplazamiento² por nodo y fotograma
const STILL_FRAMES = 16;

/** Un paso de simulación. Modifica `nodes` y `alpha`/`still` en el estado. */
export function stepSim(state: SimState): void {
  const N = state.nodes;
  if (!N.length) { state.alpha = 0; state.still = 0; return; }
  if (state.alpha <= ALPHA_STEP) return;
  const a = state.alpha;
  for (let i = 0; i < N.length; i++) {
    for (let j = i + 1; j < N.length; j++) {
      let dx = N[j].x - N[i].x, dy = N[j].y - N[i].y;
      let d2 = dx * dx + dy * dy;
      if (d2 > 360000) continue;
      if (d2 < 1) { dx = Math.random() - 0.5; dy = Math.random() - 0.5; d2 = 1; }
      const f = (6500 * a) / d2, d = Math.sqrt(d2);
      const fx = (dx / d) * f, fy = (dy / d) * f;
      N[i].vx -= fx; N[i].vy -= fy;
      N[j].vx += fx; N[j].vy += fy;
    }
  }
  for (const [x, y] of state.edges) {
    const A = N[x], B = N[y];
    const dx = B.x - A.x, dy = B.y - A.y, d = Math.sqrt(dx * dx + dy * dy) || 1;
    const f = (d - 100) * 0.03 * a;
    const fx = (dx / d) * f, fy = (dy / d) * f;
    A.vx += fx; A.vy += fy; B.vx -= fx; B.vy -= fy;
  }
  let moved = 0;
  for (const n of N) {
    n.vx -= n.x * 0.0022 * a; n.vy -= n.y * 0.0022 * a;
    if (n.pinned) { n.vx = 0; n.vy = 0; continue; }
    n.vx *= 0.82; n.vy *= 0.82;
    const dx = n.vx, dy = n.vy;
    n.x += dx; n.y += dy;
    moved += dx * dx + dy * dy;
  }
  state.alpha *= 0.988;
  if (state.alpha <= ALPHA_STEP) { state.alpha = 0; state.still = 0; return; }
  // Estabilizada: el desplazamiento medio por nodo es imperceptible durante varios fotogramas seguidos.
  if (moved / N.length < STILL_DISPLACEMENT2) state.still++; else state.still = 0;
  if (state.still >= STILL_FRAMES) { state.alpha = 0; state.still = 0; }
}

/** Simula hasta estabilizar sin animar (para «reducir movimiento» o como respaldo). */
export function settleSim(state: SimState, maxSteps = 500): void {
  for (let i = 0; i < maxSteps && state.alpha > ALPHA_STEP; i++) stepSim(state);
  state.alpha = 0;
  state.still = 0;
}
