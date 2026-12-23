// Panel flotante de Kio: al abrirlo con «.» el foco entra en el panel, Esc lo cierra desde el primer uso y el foco vuelve.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Kioku } from "../src/core/kioku.ts";
import { startServer } from "../src/server/server.ts";
import { FakeEngine } from "../src/assistant/fake-engine.ts";
import { WEB, browserSkip, launch, sleep, until } from "./cdp.ts";
import { tmpVault } from "./helpers.ts";

const KEY = "b".repeat(64);
const press = async (p: Awaited<ReturnType<typeof launch>>, key: string, code: string, vk: number) => {
  await p.send("Input.dispatchKeyEvent", { type: "keyDown", key, code, windowsVirtualKeyCode: vk });
  await p.send("Input.dispatchKeyEvent", { type: "keyUp", key, code, windowsVirtualKeyCode: vk });
};

async function openKioTest(route = "/hoy") {
  const { root, cleanup } = tmpVault();
  const j = await Kioku.open({ root });
  await j.createNote({ title: "Plan foco", type: "note", body: "Texto inicial\n" });
  const srv = await startServer(j, { port: 0, webDir: WEB, key: KEY, assistant: { engine: new FakeEngine() } });
  const p = await launch(mkdtempSync(path.join(tmpdir(), "kioku-panel-kio-")));
  await p.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await p.send("Page.navigate", { url: `${srv.url}/?k=${KEY}#${route}` });
  return { p, done: async () => { await p.close(); await srv.close(); j.close(); cleanup(); } };
}

test("navegador · panel de Kio: «.» enfoca dentro, Esc cierra en primer uso y devuelve el foco a donde estaba", { skip: browserSkip, timeout: 60_000 }, async () => {
  const { root, cleanup } = tmpVault();
  const j = await Kioku.open({ root });
  const srv = await startServer(j, { port: 0, webDir: WEB, key: KEY, assistant: { engine: new FakeEngine() } });
  const p = await launch(mkdtempSync(path.join(tmpdir(), "kioku-panel-kio-")));
  try {
    await p.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    await p.send("Page.navigate", { url: `${srv.url}/?k=${KEY}#/hoy` });
    await until(() => p.ev<boolean>(`!!document.querySelector('.sidebar a[href="#/notas"]')`), "barra lateral");
    await p.ev(`document.querySelector('.sidebar a[href="#/notas"]').focus()`);
    await press(p, ".", "Period", 190);
    await until(() => p.ev<boolean>(`!!document.querySelector(".kio-panel")`), "panel abierto");
    await until(() => p.ev<boolean>(`document.querySelector(".kio-panel")?.contains(document.activeElement)`), "el foco entra en el panel");
    assert.match(await p.ev<string>(`document.activeElement?.textContent ?? ""`), /Entendido/, "primer control enfocado (aviso de privacidad)");
    await press(p, "Escape", "Escape", 27);
    await until(() => p.ev<boolean>(`!document.querySelector(".kio-panel")`), "Esc cierra el panel en primer uso");
    await until(() => p.ev<boolean>(`document.activeElement === document.querySelector('.sidebar a[href="#/notas"]')`), "el foco vuelve a la barra lateral");
    // Con el aviso ya aceptado, el panel enfoca el cuadro de escritura y Esc también cierra devolviendo el foco.
    await press(p, ".", "Period", 190);
    await until(() => p.ev<boolean>(`!!document.querySelector(".kio-panel")`), "panel abierto otra vez");
    await p.ev(`document.querySelector(".kio-panel .kio-ack button")?.click()`);
    await until(() => p.ev<boolean>(`document.activeElement?.matches(".kio-panel textarea")`), "foco en el cuadro de escritura");
    await sleep(50);
    await press(p, "Escape", "Escape", 27);
    await until(() => p.ev<boolean>(`!document.querySelector(".kio-panel")`), "Esc cierra el panel con foco dentro");
    await until(() => p.ev<boolean>(`document.activeElement === document.querySelector('.sidebar a[href="#/notas"]')`), "foco devuelto otra vez");
  } finally {
    await p.close(); await srv.close(); j.close(); cleanup();
  }
});

test("navegador · panel de Kio: recordado abierto no roba el foco al cargar ni al volver de /asistente y el editor lo conserva", { skip: browserSkip, timeout: 60_000 }, async () => {
  const t = await openKioTest("/hoy");
  try {
    await until(() => t.p.ev<boolean>(`!!document.querySelector(".kio-button")`), "Kio listo");
    await t.p.ev(`document.querySelector(".kio-button").click()`);
    await until(() => t.p.ev<boolean>(`!!document.querySelector(".kio-panel") && document.activeElement?.closest(".kio-panel")`), "panel abierto a mano");
    await t.p.ev(`location.reload()`);
    await until(() => t.p.ev<boolean>(`!!document.querySelector(".kio-panel") && !!document.querySelector(".sidebar")`), "panel recordado tras recarga");
    await sleep(200);
    assert.equal(await t.p.ev<boolean>(`document.querySelector(".kio-panel").contains(document.activeElement)`), false, "al cargar con panel abierto no roba el foco");
    await t.p.ev(`location.hash = "#/nota/Notas/Plan%20foco.md"`);
    await until(() => t.p.ev<boolean>(`!!document.querySelector(".note-reading") && document.querySelector(".note-edit")?.textContent === "Editar"`), "nota lectura");
    await t.p.ev(`document.querySelector(".note-edit").click()`);
    await until(() => t.p.ev<boolean>(`document.activeElement?.classList.contains("cm-content")`), "editor enfocado");
    await t.p.ev(`location.hash = "/asistente"`);
    await until(() => t.p.ev<boolean>(`location.hash === "#/asistente" && !!document.querySelector(".assistant-page")`), "asistente");
    await t.p.ev(`window.__focusPanel = []; document.addEventListener("focusin", (e) => { if (e.target?.closest?.(".kio-panel")) window.__focusPanel.push(e.target.className || e.target.tagName); })`);
    await t.p.ev(`history.back()`);
    await until(() => t.p.ev<boolean>(`decodeURIComponent(location.hash).endsWith("/nota/Notas/Plan foco.md") && !!document.querySelector(".note-layout") && !!document.querySelector(".kio-panel")`), "vuelta a la nota con panel");
    await until(() => t.p.ev<boolean>(`document.activeElement?.classList.contains("cm-content") || document.activeElement?.closest(".kio-panel")`), "foco tras volver");
    await sleep(250);
    assert.deepEqual(await t.p.ev<string[]>(`window.__focusPanel`), [], "el panel no recibió el foco al remontarse");
    assert.equal(await t.p.ev<boolean>(`document.activeElement?.classList.contains("cm-content")`), true, "el editor conserva el foco");
  } finally { await t.done(); }
});

test("navegador · panel de Kio: Escape con el foco en un buscador no cierra el panel; en body sí", { skip: browserSkip, timeout: 60_000 }, async () => {
  const t = await openKioTest("/notas");
  try {
    await until(() => t.p.ev<boolean>(`!!document.querySelector(".notes-section .page-head .search")`), "Notas");
    await t.p.ev(`document.querySelector(".kio-button").click()`);
    await until(() => t.p.ev<boolean>(`!!document.querySelector(".kio-panel")`), "panel abierto");
    await t.p.ev(`document.querySelector(".notes-section .page-head .search").focus()`);
    await press(t.p, "Escape", "Escape", 27);
    await sleep(200);
    assert.equal(await t.p.ev<boolean>(`!!document.querySelector(".kio-panel")`), true, "Esc en un buscador no cierra el panel");
    await t.p.ev(`document.activeElement?.blur()`);
    await press(t.p, "Escape", "Escape", 27);
    await until(() => t.p.ev<boolean>(`!document.querySelector(".kio-panel")`), "Esc con foco en body sí cierra el panel");
  } finally { await t.done(); }
});
