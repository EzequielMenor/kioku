// Carga perezosa por rutas y uso sin conexión del móvil en un Chromium real.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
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
    assert.ok(total < 270 * 1024, `JS hasta load: ${(total / 1024).toFixed(1)} KB (tope 350 KB, criterio JARV-87 < 270 KB)`);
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

test("móvil: tras instalar, el primer arranque sin red marca una tarea y edita una nota con el mismo YAML (JARV-87)", { skip: browserSkip, timeout: 120_000 }, async () => {
  const taskPath = "Tareas/Tarea sin red.md";
  const taskText = "---\nid: 01J00000000000000000000000\ntype: task\nstatus: todo\ntitle: \"Tarea sin red\"\ntags: [uno, \"dos\"]\ncustom: \"valor: con comillas\"\n# comentario\n---\nCuerpo de la tarea\n";
  const expectedTask = "---\nid: 01J00000000000000000000000\ntype: task\nstatus: done\ntitle: \"Tarea sin red\"\ntags: [ uno, \"dos\" ]\ncustom: \"valor: con comillas\"\n\n# comentario\n---\nCuerpo de la tarea\n";
  const notePath = "Notas/Nota sin red.md";
  const noteFm = "---\nid: 01J00000000000000000000001\ntype: note\ntitle: \"Nota sin red\"\ncustom: \"valor: con comillas\"\n# comentario\n---\n";
  const noteText = noteFm + "Texto original\n";
  const v = tmpVault({ [taskPath]: taskText, [notePath]: noteText });
  const j = await Kioku.open({ root: v.root });
  const mobileKey = loadOrCreateMobileKey(v.root);
  const srv = await startServer(j, { port: 0, webDir: WEB, key: KEY });
  let serverClosed = false;
  const profile = mkdtempSync(path.join(tmpdir(), "kioku-offline-yaml-"));
  let page: Awaited<ReturnType<typeof launch>> | undefined;
  const idbAll = (store: string) => page!.ev<unknown[]>(`new Promise((resolve, reject) => {
    const req = indexedDB.open("kioku-offline", 2);
    req.onerror = () => reject(req.error);
    req.onsuccess = () => {
      const db = req.result;
      const g = db.transaction(${JSON.stringify(store)}, "readonly").objectStore(${JSON.stringify(store)}).getAll();
      g.onerror = () => reject(g.error);
      g.onsuccess = () => resolve(g.result);
    };
  })`);
  const yamlChunks = readdirSync(WEB).filter((f) => f.endsWith(".js") && readFileSync(path.join(WEB, f), "utf8").includes("parseDocument"));
  assert.ok(yamlChunks.length > 0, "el analizador YAML va en su propio fragmento");
  try {
    page = await launch(profile);
    await page.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await page.send("Emulation.setTouchEmulationEnabled", { enabled: true });
    await page.send("Page.navigate", { url: `${srv.url}/?k=${mobileKey}#/hoy` });
    await until(() => page!.ev<boolean>(`!!document.querySelector(".bottomnav")`), "Hoy móvil");
    await until(() => page!.ev<boolean>(`!!navigator.serviceWorker.controller`), "service worker controlando", 15_000);

    // En línea solo se visitan las vistas (sus fragmentos quedan guardados); no se marca ni edita nada.
    await page.ev(`location.hash = "/tareas"`);
    await until(() => page!.ev<boolean>(`[...document.querySelectorAll(".task .ttitle")].some((a) => a.textContent === "Tarea sin red")`), "tarea en línea", 10_000);
    const routeNote = `/nota/${notePath.split("/").map(encodeURIComponent).join("/")}`;
    await page.ev(`location.hash = ${JSON.stringify(routeNote)}`);
    await until(() => page!.ev<boolean>(`!!document.querySelector(".note-reading") && /Texto original/.test(document.querySelector(".note-reading").textContent)`), "nota en línea", 10_000);
    await page.ev(`location.hash = "/hoy"`);
    await sleep(400);
    const loadedOnline = await page.ev<string[]>(`performance.getEntriesByType("resource").map((r) => new URL(r.name).pathname)`);
    for (const f of yamlChunks) assert.ok(!loadedOnline.includes(`/${f}`), `${f} no se pidió en línea antes de tiempo`);
    const precached = await page.ev<string[]>(`caches.keys().then((ks) => caches.open(ks.find((k) => k.startsWith("kioku-shell-")))).then((c) => c.keys()).then((rs) => rs.map((r) => new URL(r.url).pathname))`);
    for (const f of yamlChunks) assert.ok(precached.includes(`/${f}`), `el service worker precachea /${f}`);

    // Primer arranque sin red: solo la caché del service worker y el almacén local pueden responder.
    await srv.close();
    serverClosed = true;
    await page.send("Page.reload");
    await until(() => page!.ev<boolean>(`!!document.querySelector(".bottomnav")`), "Hoy sin conexión", 10_000);

    // Marcar una tarea sin conexión: el analizador YAML se carga bajo demanda desde el precache.
    await page.ev(`location.hash = "/tareas"`);
    await until(() => page!.ev<boolean>(`[...document.querySelectorAll(".task .ttitle")].some((a) => a.textContent === "Tarea sin red")`), "tarea sin conexión", 10_000);
    await page.ev(`(() => { const row = [...document.querySelectorAll(".task")].find((x) => x.querySelector(".ttitle")?.textContent === "Tarea sin red"); row.querySelector("input[type=checkbox]").click(); })()`);
    await until(() => page!.ev<boolean>(`/Hecha: Tarea sin red/.test(document.querySelector(".toast")?.textContent ?? "")`), "aviso de tarea hecha sin conexión", 15_000);
    const mutations = await idbAll("mutations") as { body: { kind: string; path: string; text?: string } }[];
    const taskOp = mutations.find((o) => o.body.path === taskPath && o.body.kind === "task");
    assert.ok(taskOp, "la tarea quedó en la cola local");
    assert.equal(taskOp.body.text, expectedTask, "el snapshot de la tarea conserva el frontmatter byte a byte");

    // Editar una nota sin conexión y volver a la lectura.
    await page.ev(`location.hash = ${JSON.stringify(routeNote)}`);
    await until(() => page!.ev<boolean>(`!!document.querySelector(".note-reading") && /Texto original/.test(document.querySelector(".note-reading").textContent)`), "nota sin conexión", 10_000);
    await page.ev(`document.querySelector(".note-actions .primary").click()`);
    await until(() => page!.ev<boolean>(`document.activeElement?.classList.contains("cm-content")`), "editor móvil sin conexión", 10_000);
    await page.send("Input.insertText", { text: "Añadido sin red\n\n" });
    await page.ev(`document.querySelector(".note-actions button").click()`);
    await until(() => page!.ev<boolean>(`/Añadido sin red/.test(document.querySelector(".note-reading")?.textContent ?? "")`), "lectura con el texto nuevo sin conexión", 10_000);
    const drafts = await idbAll("drafts") as { path: string; text: string }[];
    const draft = drafts.find((d) => d.path === notePath);
    assert.ok(draft, "la edición quedó en el borrador local");
    assert.ok(draft.text.startsWith(noteFm), "el frontmatter de la nota se conserva byte a byte");
    assert.match(draft.text, /Añadido sin red[\s\S]*Texto original/);
    await until(() => page!.ev<boolean>(`!!document.querySelector(".save") && /Pendiente de sincronizar/.test(document.querySelector(".save").textContent ?? "")`), "estado pendiente de sincronizar", 10_000);
  } finally {
    await page?.close();
    if (!serverClosed) await srv.close();
    j.close();
    v.cleanup();
    rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});
