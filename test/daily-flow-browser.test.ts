// Recorre la interfaz contra el servidor real, sin motor de IA ni datos del usuario.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Kioku } from "../src/core/kioku.ts";
import { startServer } from "../src/server/server.ts";
import { loadOrCreateMobileKey } from "../src/server/key.ts";
import { browserSkip, launch, until, WEB } from "./cdp.ts";
import { tmpVault } from "./helpers.ts";

async function fixture(mobile = false) {
  const vault = tmpVault(), profile = tmpVault();
  const j = await Kioku.open({ root: vault.root });
  const key = "c".repeat(64);
  const srv = await startServer(j, { port: 0, webDir: WEB, key });
  const p = await launch(profile.root);
  if (mobile) await p.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await p.send("Page.navigate", { url: srv.url + "/?k=" + (mobile ? loadOrCreateMobileKey(vault.root) : key) + "#/hoy" });
  await until(() => p.ev<boolean>(`!!document.querySelector("main .card.welcome")`), "Hoy sin Kio");
  const click = (selector: string, label: string) => p.ev(`[...document.querySelectorAll(${JSON.stringify(selector)})].find(el => el.textContent.trim() === ${JSON.stringify(label)}).click()`);
  const fill = (selector: string, text: string) => p.ev(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); el.value = ${JSON.stringify(text)}; el.dispatchEvent(new Event("input", { bubbles: true })); })()`);
  const done = async () => { await p.close(); await srv.close(); j.close(); vault.cleanup(); profile.cleanup(); };
  return { p, j, click, fill, done };
}

test("Captura rápida sin modelo guarda el texto literal en Sin organizar, sin interpretar prefijos", { skip: browserSkip }, async () => {
  const f = await fixture();
  try {
    await f.p.ev(`document.querySelector(".side-new").click()`);
    await until(() => f.p.ev<boolean>(`!!document.querySelector(".capture-dialog[open]")`), "captura");
    assert.equal(await f.p.ev(`document.querySelectorAll(".capture-dialog :is(select, input, [aria-pressed])").length`), 0, "un solo campo de texto");
    assert.equal(await f.p.ev(`document.querySelector(".capture-dialog [type=submit]").disabled`), true);
    await f.fill(".capture-dialog textarea", "t Preparar el semillero !mañana p1");
    // Sin saber dónde corre el modelo se pide consentimiento antes de enviar nada.
    const saved = () => f.j.inbox().length === 1;
    await until(async () => {
      if (saved()) return true;
      await f.p.ev(`(() => { const d = document.querySelector(".capture-dialog"); (d?.querySelector(".capture-privacy button") ?? d?.querySelector("[type=submit]"))?.click(); })()`);
      return saved();
    }, "captura persistida");
    await until(() => f.p.ev<boolean>(`!document.querySelector(".capture-dialog[open]")`), "captura cerrada");
    assert.equal(f.j.index.tasks().length, 0);
    assert.equal(f.j.inbox()[0].title, "t Preparar el semillero !mañana p1");
  } finally { await f.done(); }
});

test("el móvil captura sin red desde el botón flotante y lo sincroniza una sola vez", { skip: browserSkip }, async () => {
  const f = await fixture(true);
  try {
    await until(() => f.p.ev<boolean>(`localStorage.getItem("role") === "mobile"`), "sesión móvil");
    const fab = await f.p.ev<{ bottom: number; nav: number; height: number }>(`(() => { const b = document.querySelector(".capture-fab").getBoundingClientRect(); return { bottom: b.bottom, height: b.height, nav: document.querySelector(".bottomnav").getBoundingClientRect().top }; })()`);
    assert.ok(fab.height >= 44 && fab.bottom <= fab.nav, `sin tapar la barra: ${JSON.stringify(fab)}`);
    await f.p.ev(`document.querySelector(".capture-fab").click()`);
    await until(() => f.p.ev<boolean>(`!!document.querySelector(".capture-dialog[open]")`), "captura móvil");
    const network = (offline: boolean) => f.p.send("Network.emulateNetworkConditions", {
      offline, latency: 0, downloadThroughput: -1, uploadThroughput: -1,
    });
    await f.p.send("Network.enable");
    // La emulación de red por CDP afecta a la página, no al proceso del service worker.
    await f.p.send("Network.setBypassServiceWorker", { bypass: true });
    await network(true);
    await until(() => f.p.ev<boolean>(`!navigator.onLine`), "sin red");
    await f.fill(".capture-dialog textarea", "n Huerto de invierno");
    await f.click(".capture-dialog button", "Guardar");
    await until(() => f.p.ev<boolean>(`document.querySelector(".toast")?.textContent.includes("Guardada sin conexión")`), "aviso de cola");
    assert.equal(f.j.inbox().length, 0);
    await network(false);
    await until(() => f.j.inbox().length, "sincronización de la captura");
    assert.equal(f.j.inbox().length, 1);
    assert.equal(f.j.inbox()[0].title, "n Huerto de invierno");
  } finally { await f.done(); }
});

test("la app de Mac abre la captura por ruta o sin sacarte de la página", { skip: browserSkip }, async () => {
  const f = await fixture();
  const open = () => f.p.ev<boolean>(`!!document.querySelector(".capture-dialog[open]")`);
  try {
    await f.p.ev(`location.hash = "#/captura"`);
    await until(open, "captura por ruta");
    assert.equal(await f.p.ev(`location.hash`), "#/hoy");
    await f.click(".capture-dialog button", "Cancelar");
    await f.p.ev(`location.hash = "#/tareas"`);
    await until(async () => !(await open()) && f.p.ev<boolean>(`!!document.querySelector(".tasks-section")`), "Tareas");
    await f.p.ev(`dispatchEvent(new Event("kioku:capture"))`);
    await until(open, "captura por evento");
    assert.equal(await f.p.ev(`location.hash`), "#/tareas");
  } finally { await f.done(); }
});

test("buscar descarta resultados anteriores durante la consulta y permite reintentar un fallo", { skip: browserSkip }, async () => {
  const f = await fixture();
  try {
    await f.j.createNote({ title: "Huerto de invierno", type: "note" });
    await f.p.ev(`document.querySelector(".side-search").click()`);
    await f.fill(".palette input", "Huerto");
    await until(() => f.p.ev<boolean>(`document.querySelector(".plist")?.textContent.includes("Huerto de invierno")`), "resultado");
    await f.p.ev(`(() => { const orig = window.fetch; window.fetch = (...args) => {
      if (String(args[0]).includes("/api/search?")) { window.fetch = orig; return Promise.resolve(new Response("{}", {status:503})); }
      return orig(...args); }; })()`);
    await f.fill(".palette input", "mandarina");
    assert.equal(await f.p.ev(`document.querySelector(".plist").textContent.includes("Huerto de invierno")`), false);
    await until(() => f.p.ev<boolean>(`document.querySelector(".palette")?.textContent.includes("Reintentar")`), "opción de reintento");
    await f.click(".palette button", "Reintentar");
    await until(() => f.p.ev<boolean>(`document.querySelector(".palette")?.textContent.includes("Sin resultados")`), "resultado vacío");
  } finally { await f.done(); }
});
