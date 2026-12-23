import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { Kioku } from "../src/core/kioku.ts";
import { startServer } from "../src/server/server.ts";
import { browserSkip, launch, sleep, until, WEB } from "./cdp.ts";
import { tmpVault } from "./helpers.ts";

const dist = (f: string) => path.join(WEB, f);

test("el build deja el bot 3D en su propio fichero, fuera del precache, y un fragmento lo pide bajo demanda", { skip: !existsSync(dist("app.js")) && "falta npm run build:web" }, () => {
  const app = readFileSync(dist("app.js"), "utf8");
  const jsFiles = readdirSync(WEB).filter((f) => f.endsWith(".js") && f !== "bot-fury.js");
  assert.ok(jsFiles.some((f) => readFileSync(dist(f), "utf8").includes('import("/bot-fury.js")')), "un fragmento pide el bot con import()");
  assert.ok(!app.includes("WebGLRenderer"), "three.js no va dentro de app.js");
  assert.ok(readFileSync(dist("bot-fury.js"), "utf8").includes("WebGLRenderer"), "bot-fury.js lleva three.js");
  const sw = readFileSync(dist("sw.js"), "utf8");
  assert.ok(!sw.includes("/bot-fury.js"), "sw.js no precachea bot-fury.js");
  for (const core of ["/app.js", "/app.css", "/index.html"]) assert.ok(sw.includes(core), `sw.js precachea ${core}`);
  // La página del Kio flotante de la app de Mac (WKWebView) y su script salen del mismo build.
  assert.match(readFileSync(dist("kio-float.html"), "utf8"), /src="\/kio-float\.js"/);
  assert.ok(readFileSync(dist("kio-float.js"), "utf8").includes("kioFloat"), "kio-float.js expone window.kioFloat");
});

/** Abre Ajustes → Kio y devuelve la página; `gpu` deja a Chromium usar la GPU. */
async function openGallery(url: string, key: string, gpu: boolean) {
  const profile = mkdtempSync(path.join(tmpdir(), "kioku-fur-"));
  const page = await launch(profile, { gpu });
  await page.send("Page.navigate", { url: `${url}/?k=${key}#/ajustes/kio` });
  await until(() => page.ev<boolean>(`!!document.querySelector('.kio-design canvas[data-appearance="classic"]')`), "ficha del Clásico");
  const tile = `document.querySelector('.kio-design canvas[data-appearance="classic"]')`;
  return {
    page, tile,
    painted: () => page.ev<boolean>(`(() => { const c = ${tile}, blank = document.createElement("canvas"); blank.width = c.width; blank.height = c.height; return c.toDataURL() !== blank.toDataURL(); })()`),
    close: async () => { await page.close(); rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); },
  };
}

test("Kio Clásico: PNG sin GPU y bot 3D de pelo con ella, siguiendo al puntero", { skip: browserSkip, timeout: 90_000 }, async (t) => {
  const { root, cleanup } = tmpVault();
  const j = await Kioku.open({ root });
  const key = "a".repeat(64);
  const server = await startServer(j, { port: 0, webDir: WEB, key });
  try {
    // Sin GPU (lo habitual en CI): no hay WebGL acelerado y el Kio se queda con su PNG, bien pintado.
    const soft = await openGallery(server.url, key, false);
    try {
      await until(() => soft.page.ev<boolean>(`performance.getEntriesByType("resource").some((r) => r.name.endsWith("/bot-fury.js"))`), "se pide bot-fury.js");
      await sleep(600); // tiempo de sobra para que la preparación falle y se quede con el PNG
      assert.equal(await soft.page.ev<string>(`${soft.tile}.dataset.render`), "png");
      await until(() => soft.painted(), "el PNG se pinta");
    } finally { await soft.close(); }

    // Con GPU: el bot se pinta en vivo y la cabeza gira hacia el puntero.
    const live = await openGallery(server.url, key, true);
    try {
      const hasGpu = await live.page.ev<boolean>(`!!document.createElement("canvas").getContext("webgl2", { failIfMajorPerformanceCaveat: true })`);
      if (!hasGpu) { t.diagnostic("este Chromium no tiene WebGL por GPU: se omite la parte 3D"); return; }
      await until(() => live.page.ev<boolean>(`${live.tile}.dataset.render === "fur"`), "el bot 3D está en vivo", 20_000);
      await until(() => live.painted(), "el bot se pinta");
      const centre = await live.page.ev<[number, number]>(`(() => { const r = ${live.tile}.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`);
      await live.page.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: centre[0] - 300, y: centre[1] });
      await sleep(700);
      const left = await live.page.ev<string>(`${live.tile}.toDataURL()`);
      await live.page.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: centre[0] + 300, y: centre[1] });
      await sleep(700);
      assert.notEqual(await live.page.ev<string>(`${live.tile}.toDataURL()`), left, "la cabeza gira al cambiar de lado el puntero");

      // Formas y colores del Clásico: se ven todas en 3D, se guardan en el daemon y el Kio flotante las usa.
      await until(() => live.page.ev<boolean>(`document.querySelectorAll('.kio-fur-shapes canvas[data-render="fur"]').length === 10`), "las 10 formas en 3D", 25_000);
      assert.equal(await live.page.ev<number>(`document.querySelectorAll('.kio-fur-colors input[type="radio"]').length`), 6, "seis colores y un selector libre");
      await live.page.ev(`document.querySelector('.kio-fur-shapes input[value="clover"]').click()`);
      await until(() => live.page.ev<boolean>(`fetch("/api/assistant/companion").then((r) => r.json()).then((c) => c.furShape === "clover") && !document.querySelector(".kio-fur-shapes").disabled`), "forma guardada y formulario libre");
      await live.page.ev(`document.querySelector('.kio-fur-colors input[value="#FF329E"]').click()`);
      await until(() => live.page.ev<boolean>(`fetch("/api/assistant/companion").then((r) => r.json()).then((c) => c.furShape === "clover" && c.furColor === "#FF329E")`), "forma y color guardados");

      // Cambiar de diseño y volver: `data-render` solo existe en el que se pinta en 3D.
      await live.page.ev(`document.querySelector('.kio-design input[value="star"]').click()`);
      await until(() => live.page.ev<boolean>(`!!document.querySelector('.kio-button canvas[data-appearance="star"]') && !document.querySelector('.kio-button canvas').dataset.render`), "Kio usa el diseño elegido sin 3D");
      assert.equal(await live.page.ev<number>(`document.querySelectorAll(".kio-fur").length`), 0, "las formas y colores solo salen con el Clásico elegido");
      await live.page.ev(`document.querySelector('.kio-design input[value="classic"]').click()`);
      await until(() => live.page.ev<boolean>(`document.querySelector('.kio-button canvas[data-appearance="classic"]')?.dataset.render === "fur"`), "el Clásico vuelve a pintarse en 3D", 20_000);
    } finally { await live.close(); }
  } finally {
    await server.close();
    j.close();
    cleanup();
  }
});

test("Kio Clásico: con forma y color propios no se pinta el PNG azul de respaldo antes de que llegue el 3D", { skip: browserSkip, timeout: 60_000 }, async (t) => {
  const { root, cleanup } = tmpVault();
  const j = await Kioku.open({ root });
  const key = "b".repeat(64);
  const server = await startServer(j, { port: 0, webDir: WEB, key });
  const profile = mkdtempSync(path.join(tmpdir(), "kioku-fur-wait-"));
  let page: Awaited<ReturnType<typeof launch>> | undefined;
  try {
    const saved = await fetch(`${server.url}/api/assistant/companion`, {
      method: "POST",
      headers: { "x-kioku-key": key, "content-type": "application/json" },
      body: JSON.stringify({ furShape: "clover", furColor: "#FF329E" }),
    });
    assert.equal(saved.status, 200);
    page = await launch(profile, { gpu: true });
    const hasGpu = await page.ev<boolean>(`!!document.createElement("canvas").getContext("webgl2", { failIfMajorPerformanceCaveat: true })`);
    if (!hasGpu) { t.diagnostic("este Chromium no tiene WebGL por GPU: se omite la prueba de espera del 3D"); return; }

    const paused: string[] = [];
    page.on("Fetch.requestPaused", (p: { requestId: string; request: { url: string } }) => {
      if (p.request.url.endsWith("/bot-fury.js")) paused.push(p.requestId);
      else void page!.send("Fetch.continueRequest", { requestId: p.requestId });
    });
    await page.send("Fetch.enable", { patterns: [{ urlPattern: "*bot-fury.js*", requestStage: "Request" }] });
    await page.send("Page.navigate", { url: `${server.url}/?k=${key}#/hoy` });
    await until(() => page!.ev<boolean>(`!!document.querySelector('.kio-button canvas[data-appearance="classic"]')`), "Kio en Hoy", 10_000);
    await until(() => paused.length > 0, "bot-fury.js pedido tras load", 10_000);

    const tile = `document.querySelector('.kio-button canvas[data-appearance="classic"]')`;
    const isBlank = () => page!.ev<boolean>(`(() => { const c = ${tile}, b = document.createElement("canvas"); b.width = c.width; b.height = c.height; return c.toDataURL() === b.toDataURL(); })()`);
    await sleep(600); // menos que los 4 s de margen desde que se pidió el 3D
    assert.equal(await isBlank(), true, "antes de que llegue el 3D no se pinta el PNG azul de respaldo");

    for (const requestId of paused) await page.send("Fetch.continueRequest", { requestId });
    await until(() => page!.ev<boolean>(`${tile}.dataset.render === "fur"`), "el bot 3D con la forma y color elegidos está en vivo", 20_000);
    await until(async () => !(await isBlank()), "el bot 3D se pinta", 10_000);
  } finally {
    await page?.close();
    await server.close();
    j.close();
    cleanup();
    rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});

test("el móvil muestra el Kio que se eligió en el escritorio, y con el interruptor apagado el suyo", { skip: browserSkip, timeout: 60_000 }, async () => {
  const { root, cleanup } = tmpVault();
  const j = await Kioku.open({ root });
  const key = "a".repeat(64);
  const server = await startServer(j, { port: 0, webDir: WEB, key });
  const profile = mkdtempSync(path.join(tmpdir(), "kioku-look-"));
  let page: Awaited<ReturnType<typeof launch>> | undefined;
  try {
    // El móvil entra con su propia credencial (rol «mobile»): no puede cambiar los ajustes del escritorio, solo verlos.
    const { loadOrCreateMobileKey } = await import("../src/server/key.ts");
    const mobileKey = loadOrCreateMobileKey(root);
    page = await launch(profile);
    const p = page;
    await p.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await p.send("Page.navigate", { url: `${server.url}/?k=${mobileKey}#/hoy` });
    await until(() => p.ev<boolean>(`!!document.querySelector(".nav-kio canvas")`), "Kio en la barra inferior");
    assert.equal(await p.ev<string>(`document.querySelector(".nav-kio canvas").dataset.appearance`), "classic");
    // El escritorio elige la estrella; el móvil, que arranca con el Clásico por defecto, la adopta al consultar el servidor.
    const set = await fetch(`${server.url}/api/assistant/companion`, { method: "POST", headers: { "x-kioku-key": key, "content-type": "application/json" }, body: JSON.stringify({ appearance: "star" }) });
    assert.equal(set.status, 200);
    await p.send("Page.reload");
    await until(() => p.ev<boolean>(`document.querySelector(".nav-kio canvas")?.dataset.appearance === "star"`), "el móvil usa la estrella del escritorio");
    // En Ajustes → Kio: el interruptor está activo y la galería, bloqueada; apagarlo devuelve el Kio propio.
    await p.send("Page.navigate", { url: `${server.url}/#/ajustes/kio` });
    await until(() => p.ev<boolean>(`!!document.querySelector(".kio-follow input")`), "interruptor de seguir al escritorio");
    assert.equal(await p.ev<boolean>(`document.querySelector(".kio-follow input").checked && document.querySelector("fieldset.kio-designs").disabled`), true);
    await p.ev(`document.querySelector(".kio-follow input").click()`);
    await until(() => p.ev<boolean>(`document.querySelector(".nav-kio canvas")?.dataset.appearance === "classic" && !document.querySelector("fieldset.kio-designs").disabled`), "vuelve el Kio propio del móvil");
  } finally {
    await page?.close();
    await server.close();
    j.close();
    cleanup();
    rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});

test("kio-float (WebView del Mac y del iPhone): tocar a Kio le hace reaccionar un momento y vuelve a su estado", { skip: browserSkip, timeout: 60_000 }, async () => {
  const { root, cleanup } = tmpVault();
  const j = await Kioku.open({ root });
  const key = "a".repeat(64);
  const server = await startServer(j, { port: 0, webDir: WEB, key });
  const profile = mkdtempSync(path.join(tmpdir(), "kioku-float-"));
  let page: Awaited<ReturnType<typeof launch>> | undefined;
  try {
    page = await launch(profile);
    const p = page;
    await p.send("Emulation.setDeviceMetricsOverride", { width: 200, height: 200, deviceScaleFactor: 2, mobile: false });
    await p.send("Page.navigate", { url: `${server.url}/kio-float.html` });
    await until(() => p.ev<boolean>(`!!window.kioFloat`), "página de Kio");
    await p.ev(`window.kioFloat.configure({ appearance: "star", animation: true, theme: "dark" }); window.kioFloat.set("idle", null)`);
    await sleep(300);
    assert.equal(await p.ev<string | undefined>(`document.getElementById("kio").dataset.reaction`), undefined);
    for (const type of ["mousePressed", "mouseReleased"]) await p.send("Input.dispatchMouseEvent", { type, x: 140, y: 60, button: "left", clickCount: 1 });
    assert.equal(await p.ev<string>(`document.getElementById("kio").dataset.reaction`), "success", "reacciona al soltar");
    // Una orden de Swift mientras reacciona no la pisa: el estado nuevo se aplica al terminar.
    await p.ev(`window.kioFloat.set("thinking", null)`);
    await until(() => p.ev<boolean>(`document.getElementById("kio").dataset.reaction === undefined`), "vuelve a su estado", 4000);
    for (const type of ["mousePressed", "mouseReleased"]) await p.send("Input.dispatchMouseEvent", { type, x: 60, y: 140, button: "left", clickCount: 1 });
    assert.equal(await p.ev<string>(`document.getElementById("kio").dataset.reaction`), "awaiting_confirmation", "la segunda vez, otra reacción");
  } finally {
    await page?.close();
    await server.close();
    j.close();
    cleanup();
    rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});
