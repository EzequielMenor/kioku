import { test } from "node:test";
import assert from "node:assert/strict";
import { settleSim, stepSim, type SimNode, type SimState } from "../web/src/graph-sim.ts";

/** Un paso exactamente como el bucle anterior de graph.tsx (sin la parada por estabilización). */
function legacyStep(state: SimState): void {
  const N = state.nodes, a = state.alpha;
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
  for (const n of N) {
    n.vx -= n.x * 0.0022 * a; n.vy -= n.y * 0.0022 * a;
    if (n.pinned) { n.vx = 0; n.vy = 0; continue; }
    n.vx *= 0.82; n.vy *= 0.82;
    n.x += n.vx; n.y += n.vy;
  }
  state.alpha *= 0.988;
}

function makeState(n: number, seed = 7): SimState {
  let a = seed >>> 0;
  const rnd = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const nodes: SimNode[] = [];
  for (let i = 0; i < n; i++) {
    const ang = i * 2.399963, rad = 28 * Math.sqrt(i + 1) + rnd() * 30;
    nodes.push({ x: Math.cos(ang) * rad + rnd() * 25, y: Math.sin(ang) * rad + rnd() * 25, vx: 0, vy: 0, pinned: i % 17 === 0 });
  }
  const edges: [number, number][] = [];
  for (let i = 0; i + 1 < n; i++) edges.push([i, (i + 1) % n]);
  for (let i = 0; i + 5 < n; i += 3) edges.push([i, i + 5]);
  return { nodes, edges, alpha: 0.9, still: 0 };
}

test("simulación: un paso reproduce las mismas ecuaciones que el bucle anterior (incluidos enlaces y fijados)", () => {
  const a = makeState(120), b = makeState(120);
  for (let k = 0; k < 6; k++) {
    legacyStep(a);
    stepSim(b);
    assert.ok(Math.abs(a.alpha - b.alpha) < 1e-12, `alpha paso ${k}`);
    for (let i = 0; i < a.nodes.length; i++) {
      assert.ok(Math.abs(a.nodes[i].x - b.nodes[i].x) < 1e-9, `x ${i} paso ${k}`);
      assert.ok(Math.abs(a.nodes[i].y - b.nodes[i].y) < 1e-9, `y ${i} paso ${k}`);
      assert.ok(Math.abs(a.nodes[i].vx - b.nodes[i].vx) < 1e-9, `vx ${i} paso ${k}`);
      assert.ok(Math.abs(a.nodes[i].vy - b.nodes[i].vy) < 1e-9, `vy ${i} paso ${k}`);
    }
  }
});

test("simulación: se detiene al estabilizarse y después no mueve ni un nodo", () => {
  // Un enlace con dos nodos casi en su longitud de reposo: el desplazamiento se vuelve imperceptible pronto.
  const state: SimState = {
    nodes: [{ x: -50, y: 0, vx: 0, vy: 0, pinned: false }, { x: 50, y: 0, vx: 0, vy: 0, pinned: false }],
    edges: [[0, 1]], alpha: 1, still: 0,
  };
  let steps = 0;
  while (state.alpha > 0 && steps < 500) { stepSim(state); steps++; }
  assert.equal(state.alpha, 0, "alpha llega a 0");
  assert.ok(steps < 400, `se para antes del decaimiento completo (${steps} pasos)`);
  const before = state.nodes.map((n) => ({ x: n.x, y: n.y, vx: n.vx, vy: n.vy }));
  for (let i = 0; i < 20; i++) stepSim(state);
  assert.deepEqual(state.nodes.map((n) => ({ x: n.x, y: n.y, vx: n.vx, vy: n.vy })), before);
});

test("simulación: settleSim deja el estado parado sin necesitar animación", () => {
  const state = makeState(60);
  settleSim(state, 2);
  assert.equal(state.alpha, 0);
  assert.equal(state.still, 0);
  const before = state.nodes.map((n) => [n.x, n.y]);
  settleSim(state, 20);
  assert.deepEqual(state.nodes.map((n) => [n.x, n.y]), before);
});

test("simulación: 2000 nodos dan valores finitos y conservan nodos fijados", () => {
  const state = makeState(2000);
  stepSim(state);
  for (const n of state.nodes) assert.ok(Number.isFinite(n.x) && Number.isFinite(n.y) && Number.isFinite(n.vx));
  const pinned = state.nodes.filter((n) => n.pinned);
  assert.ok(pinned.length > 0);
  for (const n of pinned) assert.equal(n.vx, 0);
});
