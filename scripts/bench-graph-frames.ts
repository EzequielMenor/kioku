// Mide el tiempo de CPU por fotograma del grafo en Chromium (sin pantalla: no mide fps reales).
// Uso: KIOKU_CHROMIUM="…" node scripts/bench-graph-frames.ts [--nodes 400,1000,2000] [--frames 60] [--json salida.json]
// Sirve la app real en una bóveda temporal y sustituye /api/graph por un grafo sintético del tamaño pedido.
// El tiempo medido es el del callback de requestAnimationFrame mientras el lienzo del grafo está montado
// (simulación + dibujo, sin el tiempo de espera entre fotogramas); la mediana < 16 ms es la meta de 60 fps.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { Kioku } from "../src/core/kioku.ts";
import { startServer } from "../src/server/server.ts";
import { CHROMIUM, WEB, browserSkip, launch, sleep, until } from "../test/cdp.ts";
import { tmpVault } from "../test/helpers.ts";

const { values: args } = parseArgs({
  options: { nodes: { type: "string" }, frames: { type: "string" }, json: { type: "string" } },
});
const NODES = (args.nodes ?? "400,1000,2000").split(",").map(Number).filter((n) => n > 0);
const FRAMES = Number(args.frames ?? 60);
if (browserSkip) {
  process.stderr.write(`No se puede medir: ${browserSkip} (Chromium ${CHROMIUM}, web ${WEB})\n`);
  process.exit(1);
}

/** Genera en la página un grafo con grado medio 4 (todas las etiquetas se muestran) y lo devuelve en /api/graph. */
const pageSetup = (n: number) => `
(() => {
  const N = ${n};
  const nodes = [];
  for (let i = 0; i < N; i++) {
    const type = i % 10 === 0 ? "resource" : "note";
    nodes.push({ path: "Notas/Carpeta " + (i % 12) + "/Nodo " + i + ".md", title: "Nodo " + i, type, degree: 4, ...(type === "resource" ? { icon: "◆" } : {}) });
  }
  const edges = [];
  const seen = new Set();
  const add = (a, b) => {
    if (a === b) return;
    const key = a < b ? a + ":" + b : b + ":" + a;
    if (seen.has(key)) return;
    seen.add(key); edges.push([a, b]);
  };
  const step = Math.max(2, Math.round(Math.sqrt(N)));
  for (let i = 0; i < N; i++) {
    add(i, (i + 1) % N);
    add(i, (i + step) % N);
  }
  window.__benchGraph = { nodes, edges, total: N, isolated: 0 };
  const realFetch = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input.url;
    if (url.includes("/api/graph")) return new Response(JSON.stringify(window.__benchGraph), { status: 200, headers: { "content-type": "application/json" } });
    return realFetch(input, init);
  };
  window.__frameTimes = [];
  window.__frameStart = 0;
  // Distingue los fotogramas del grafo de los de Kio (que también usa rAF/canvas): el grafo siempre empieza por clearRect en su lienzo.
  const origClear = CanvasRenderingContext2D.prototype.clearRect;
  CanvasRenderingContext2D.prototype.clearRect = function (...args) {
    if (this.canvas && this.canvas.closest && this.canvas.closest(".graph-wrap")) window.__pendingGraph = true;
    return origClear.apply(this, args);
  };
  const raf = window.requestAnimationFrame.bind(window);
  window.requestAnimationFrame = (cb) => raf((t) => {
    window.__pendingGraph = false;
    const t0 = performance.now();
    try { return cb(t); } finally {
      const t1 = performance.now();
      if (window.__pendingGraph) {
        if (!window.__frameStart) window.__frameStart = t0;
        if (window.__frameTimes.length < ${FRAMES}) window.__frameTimes.push(t1 - t0);
        window.__lastFrameAt = t1;
      }
    }
  });
})();
`;

const KEY = "e".repeat(64);
interface Result { nodes: number; frames: number; median: number; p95: number; max: number; totalMs: number }

async function measure(n: number): Promise<Result> {
  const { root, cleanup } = tmpVault();
  const j = await Kioku.open({ root });
  await j.createNote({ title: "Una nota", body: "hola [[Otra]]" });
  await j.createNote({ title: "Otra", body: "hola" });
  const srv = await startServer(j, { port: 0, webDir: WEB, key: KEY });
  const profile = mkdtempSync(path.join(os.tmpdir(), "kioku-bench-graph-"));
  const p = await launch(profile);
  try {
    await p.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 840, deviceScaleFactor: 1, mobile: false });
    await p.send("Page.addScriptToEvaluateOnNewDocument", { source: pageSetup(n) });
    await p.send("Page.navigate", { url: `${srv.url}/?k=${KEY}#/grafo` });
    await until(() => p.ev<boolean>(`!!document.querySelector(".graph-wrap canvas")`), "canvas del grafo", 30_000);
    await until(async () => {
      const st = await p.ev<{ n: number; idle: number }>(`({ n: window.__frameTimes?.length ?? 0, idle: performance.now() - (window.__lastFrameAt ?? performance.now()) })`);
      return st.n >= FRAMES || (st.n >= 10 && st.idle > 500);
    }, `${FRAMES} fotogramas (o simulación estabilizada)`, 180_000);
    const raw = await p.ev<{ frames: number[]; start: number; last: number }>(`({ frames: window.__frameTimes, start: window.__frameStart, last: window.__lastFrameAt })`);
    const sorted = [...raw.frames].sort((a, b) => a - b);
    const at = (q: number) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1))];
    const round = (v: number) => Math.round(v * 100) / 100;
    return {
      nodes: n, frames: sorted.length, median: round(at(0.5)), p95: round(at(0.95)), max: round(at(1)),
      totalMs: round(raw.last - raw.start),
    };
  } finally {
    await p.close();
    await srv.close();
    j.close();
    cleanup();
    rmSync(profile, { recursive: true, force: true });
  }
}

const results: Result[] = [];
for (const n of NODES) {
  const r = await measure(n);
  results.push(r);
  process.stdout.write(`${String(r.nodes).padStart(5)} nodos · ${r.frames} fotogramas · mediana ${String(r.median).padStart(7)} ms · p95 ${String(r.p95).padStart(7)} ms · máx ${String(r.max).padStart(7)} ms · total ${String(r.totalMs).padStart(8)} ms\n`);
}
if (args.json) writeFileSync(args.json, JSON.stringify({ date: new Date().toISOString(), cpu: os.cpus()[0]?.model, headless: true, results }, null, 2) + "\n");
