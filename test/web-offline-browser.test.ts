// Carga perezosa por rutas y uso sin conexión del móvil en un Chromium real.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Kioku } from "../src/core/kioku.ts";
import { startServer } from "../src/server/server.ts";
import { loadOrCreateMobileKey } from "../src/server/key.ts";
import { WEB, browserSkip, launch, sleep, until } from "./cdp.ts";
import { tmpVault } from "./helpers.ts";

const KEY = "7".repeat(64);

test("escritorio: el JS pedido hasta load cabe en 350 KB y bot-fury.js se pide después de load", { skip: browserSkip, timeout: 60_000 }, async () => {
  const v = tmpVault();
  const j = await Kioku.open({ root: v.root });
  const srv = await startServer(j, { port: 0, webDir: WEB, key: KEY });
  const profile = mkdtempSync(path.join(tmpdir(), "kioku-first-load-"));
  let page: Awaited<ReturnType<typeof launch>> | undefined;
  try {
    page = await launch(profile);
    await page.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
    await page.send("Page.navigate", { url: `${srv.url}/?k=${KEY}#/hoy` });
    await until(() => page!.ev<boolean>(`document.readyState === "complete" && (performance.getEntriesByType("navigation")[0]?.loadEventStart ?? 0) > 0`), "evento load");
    const js = await page.ev<{ path: string; bytes: number; start: number }[]>(`(() => {
      const nav = performance.getEntriesByType("navigation")[0];
      return performance.getEntriesByType("resource").filter((r) => new URL(r.name).pathname.endsWith(".js") && r.startTime <= nav.loadEventStart).map((r) => ({ path: new URL(r.name).pathname, bytes: r.decodedBodySize || r.encodedBodySize, start: r.startTime }));
    })()`);
    assert.ok(!js.some((r) => r.path === "/bot-fury.js"), `hasta load no se pide bot-fury.js: ${js.map((r) => r.path).join(", ")}`);
    const total = js.reduce((n, r) => n + r.bytes, 0);
    assert.ok(total > 0, "se midió el JS inicial");
    assert.ok(total < 350 * 1024, `JS hasta load: ${(total / 1024).toFixed(1)} KB`);
    await until(() => page!.ev<boolean>(`(() => { const nav = performance.getEntriesByType("navigation")[0]; return performance.getEntriesByType("resource").some((r) => new URL(r.name).pathname === "/bot-fury.js" && r.startTime >= nav.loadEventStart); })()`), "bot-fury.js se pide después de load", 15_000);
  } finally {
    await page?.close();
    await srv.close();
    j.close();
    v.cleanup();
    rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});

test("móvil: una vista visitada carga sin conexión y una no visitada avisa sin pantalla en blanco", { skip: browserSkip, timeout: 90_000 }, async () => {
  const v = tmpVault();
  const j = await Kioku.open({ root: v.root });
  await j.createNote({ title: "Nota sin red", type: "note", body: "Contenido de ejemplo.\n" });
  const mobileKey = loadOrCreateMobileKey(v.root);
  const srv = await startServer(j, { port: 0, webDir: WEB, key: KEY });
  let serverClosed = false;
  const profile = mkdtempSync(path.join(tmpdir(), "kioku-split-offline-"));
  let page: Awaited<ReturnType<typeof launch>> | undefined;
  try {
    page = await launch(profile);
    await page.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await page.send("Emulation.setTouchEmulationEnabled", { enabled: true });
    await page.send("Page.navigate", { url: `${srv.url}/?k=${mobileKey}#/hoy` });
    await until(() => page!.ev<boolean>(`!!document.querySelector(".bottomnav")`), "Hoy móvil");
    await until(() => page!.ev<boolean>(`!!navigator.serviceWorker.controller`), "service worker controlando", 15_000);

    const visited: [string, string][] = [
      ["/calendario", ".cal"],
      ["/bases", ".page h1"],
      ["/grafo", ".graph-page"],
      ["/ajustes", ".settings"],
      ["/asistente", ".assistant-page"],
      ["/nota/Notas/Nota%20sin%20red.md", ".note-head"],
    ];
    for (const [route, selector] of visited) {
      await page.ev(`location.hash = ${JSON.stringify(route)}`);
      await until(() => page!.ev<boolean>(`!!document.querySelector(${JSON.stringify(selector)})`), `vista en línea ${route}`, 10_000);
      await sleep(300);
    }
    assert.ok(await page.ev<boolean>(`caches.keys().then(async (ks) => (await caches.open(ks.find((k) => k.startsWith("kioku-shell-")))).keys()).then((rs) => rs.some((r) => /\\/(calendar|graph|settings-view)-[^/]+\\.js$/.test(new URL(r.url).pathname)))`), "los fragmentos visitados quedaron en la caché del shell");

    // Sin servidor (y sin red): solo lo que está en la caché del service worker puede cargar.
    await srv.close();
    serverClosed = true;
    await page.ev(`location.hash = "/hoy"`);
    await page.send("Page.reload");
    await until(() => page!.ev<boolean>(`!!document.querySelector(".bottomnav")`), "Hoy sin conexión", 10_000);
    for (const [route, selector] of visited) {
      await page.ev(`location.hash = ${JSON.stringify(route)}`);
      await until(() => page!.ev<boolean>(`!!document.querySelector(${JSON.stringify(selector)})`), `vista sin conexión ${route}`, 10_000);
    }

    await page.ev(`location.hash = "/reuniones"`);
    await until(() => page!.ev<boolean>(`!!document.querySelector('[role="alert"]') && document.body.textContent.includes("No se pudo cargar esta sección")`), "aviso de fragmento no visitado", 10_000);
    assert.equal(await page.ev<string>(`document.querySelector('[role="alert"] button')?.textContent`), "Recargar página");
  } finally {
    await page?.close();
    if (!serverClosed) await srv.close();
    j.close();
    v.cleanup();
    rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});
