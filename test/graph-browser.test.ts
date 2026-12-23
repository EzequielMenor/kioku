import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Kioku } from "../src/core/kioku.ts";
import { startServer } from "../src/server/server.ts";
import { WEB, browserSkip, launch, sleep, until } from "./cdp.ts";
import { tmpVault } from "./helpers.ts";

const KEY = "e".repeat(64);

const SPY = `(() => {
  window.__gframes = [];
  const origClear = CanvasRenderingContext2D.prototype.clearRect;
  CanvasRenderingContext2D.prototype.clearRect = function (...args) {
    if (this.canvas && this.canvas.closest && this.canvas.closest(".graph-wrap")) window.__pendingGraph = true;
    return origClear.apply(this, args);
  };
  const raf = window.requestAnimationFrame.bind(window);
  window.requestAnimationFrame = (cb) => raf((t) => {
    window.__pendingGraph = false;
    try { return cb(t); } finally { if (window.__pendingGraph) window.__gframes.push(performance.now()); }
  });
  const desc = Object.getOwnPropertyDescriptor(Document.prototype, "hidden");
  window.__forceHidden = false;
  if (desc && desc.get) Object.defineProperty(document, "hidden", { configurable: true, get() { return window.__forceHidden || desc.get.call(document); } });
})();`;

async function open(notes: [string, string][], opts: { reduced?: boolean } = {}) {
  const { root, cleanup } = tmpVault();
  const j = await Kioku.open({ root });
  for (const [title, body] of notes) await j.createNote({ title, body });
  const srv = await startServer(j, { port: 0, webDir: WEB, key: KEY });
  const profile = mkdtempSync(path.join(tmpdir(), "kioku-graph-browser-"));
  const p = await launch(profile);
  await p.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 840, deviceScaleFactor: 1, mobile: false });
  if (opts.reduced) await p.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
  await p.send("Page.addScriptToEvaluateOnNewDocument", { source: SPY });
  await p.send("Page.navigate", { url: `${srv.url}/?k=${KEY}#/grafo` });
  const count = () => p.ev<number>(`window.__gframes?.length ?? 0`);
  return { p, count, done: async () => { await p.close(); await srv.close(); j.close(); cleanup(); } };
}

test("navegador · grafo: la simulación se para al estabilizarse y se pausa con la pestaña oculta", { skip: browserSkip, timeout: 60_000 }, async () => {
  const t = await open([["Alfa", "Enlaza [[Beta]]"], ["Beta", "Enlaza [[Alfa]]"]]);
  try {
    await until(() => t.p.ev<boolean>(`!!document.querySelector(".graph-wrap canvas")`), "canvas del grafo");
    await until(async () => (await t.count()) >= 3, "primeros fotogramas del grafo");
    // Ocultar la pestaña durante la animación: no debe llegar ni un fotograma más.
    await t.p.ev(`(() => { window.__forceHidden = true; document.dispatchEvent(new Event("visibilitychange")); })()`);
    await sleep(200);
    const paused = await t.count();
    await sleep(500);
    assert.equal(await t.count(), paused, "sin fotogramas con la pestaña oculta");
    // Al volver, se reanuda y termina parándose sola al estabilizarse.
    await t.p.ev(`(() => { window.__forceHidden = false; document.dispatchEvent(new Event("visibilitychange")); })()`);
    await until(async () => (await t.count()) > paused, "reanuda al volver a la pestaña");
    let last = -1, stable = 0;
    for (let i = 0; i < 200; i++) {
      const n = await t.count();
      if (n === last) stable++; else { last = n; stable = 0; }
      if (stable >= 8) break;
      await sleep(100);
    }
    assert.ok(stable >= 8, "la simulación deja de pedir fotogramas al estabilizarse");
    const settled = await t.count();
    await sleep(500);
    assert.equal(await t.count(), settled, "seguía parada");
  } finally { await t.done(); }
});

test("navegador · grafo con «reducir movimiento»: se pinta una vez sin bucle de animación", { skip: browserSkip, timeout: 60_000 }, async () => {
  const t = await open([["Alfa", "Enlaza [[Beta]]"], ["Beta", "Enlaza [[Alfa]]"]], { reduced: true });
  try {
    await until(() => t.p.ev<boolean>(`!!document.querySelector(".graph-wrap canvas")`), "canvas del grafo");
    await sleep(350);
    assert.equal(await t.count(), 0, "sin fotogramas animados con reducir movimiento");
    const painted = await t.p.ev<boolean>(`(() => {
      const c = document.querySelector(".graph-wrap canvas");
      if (!c || !c.width) return false;
      const d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
      for (let i = 3; i < d.length; i += 4) if (d[i]) return true;
      return false;
    })()`);
    assert.equal(painted, true, "el grafo quedó dibujado");
    const count = await t.count();
    await sleep(400);
    assert.equal(await t.count(), count, "sigue sin animación");
  } finally { await t.done(); }
});

test("navegador · grafo grande con «reducir movimiento»: se coloca sin congelar la ventana", { skip: browserSkip, timeout: 90_000 }, async () => {
  const notes = Array.from({ length: 900 }, (_, i): [string, string] => [`N${i}`, `[[N${(i * 7 + 1) % 900}]] [[N${(i * 13 + 5) % 900}]]`]);
  const t = await open(notes, { reduced: true });
  try {
    await t.p.ev(`(() => { window.__gap = 0; let last = performance.now(); setInterval(() => { const n = performance.now(); window.__gap = Math.max(window.__gap, n - last); last = n; }, 10); })()`);
    await until(() => t.p.ev<boolean>(`(() => {
      const c = document.querySelector(".graph-wrap canvas");
      if (!c || !c.width) return false;
      const d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
      for (let i = 3; i < d.length; i += 4) if (d[i]) return true;
      return false;
    })()`), "grafo dibujado", 60_000);
    await sleep(1500);
    assert.equal(await t.count(), 0, "sin animación");
    const gap = await t.p.ev<number>(`window.__gap`);
    assert.ok(gap < 400, `la ventana estuvo ocupada ${Math.round(gap)} ms seguidos`);
  } finally { await t.done(); }
});
