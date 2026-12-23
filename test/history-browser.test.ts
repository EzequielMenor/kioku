// Navegador real: historial en la nota (escritorio y ancho móvil), carga diferida, diferencia, copiar, restaurar con Deshacer,
// teclado y Ajustes → Historial.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Kioku } from "../src/core/kioku.ts";
import { startServer } from "../src/server/server.ts";
import { loadOrCreateMobileKey } from "../src/server/key.ts";
import { WEB, browserSkip, launch, sleep, until } from "./cdp.ts";
import { tmpVault } from "./helpers.ts";

const KEY = "f".repeat(64);
const noteUrl = (rel: string) => rel.split("/").map(encodeURIComponent).join("/");

async function seedNote(j: Kioku) {
  const note = await j.createNote({ title: "Con historial", type: "note", body: "linea vieja\n" });
  const cur = await j.readNote(note.path);
  await j.saveNote(note.path, cur.text.replace("linea vieja", "linea nueva"), cur.hash);
  await j.waitForHistory();
  return note;
}

test("navegador · escritorio: Historial en el panel, lista por día/hora, diferencia con signos, copiar, restaurar y Deshacer", { skip: browserSkip, timeout: 90_000 }, async () => {
  const { root, cleanup } = tmpVault();
  const j = await Kioku.open({ root });
  const note = await seedNote(j);
  const srv = await startServer(j, { port: 0, webDir: WEB, key: KEY });
  const p = await launch(mkdtempSync(path.join(tmpdir(), "kioku-history-d-")));
  const file = path.join(root, note.path);
  const requests: string[] = [];
  try {
    await p.send("Network.enable");
    p.on("Network.requestWillBeSent", (params: { request?: { url?: string } }) => { if (params.request?.url) requests.push(new URL(params.request.url).pathname); });
    await p.send("Emulation.setDeviceMetricsOverride", { width: 1360, height: 900, deviceScaleFactor: 1, mobile: false });
    await p.send("Page.navigate", { url: `${srv.url}/?k=${KEY}#/nota/${noteUrl(note.path)}` });
    await until(() => p.ev<boolean>(`!!document.querySelector(".note-reading") && !!document.querySelector(".note-panel-toggle")`), "nota en lectura");
    assert.equal(requests.some((r) => r.startsWith("/api/note/history")), false, "la primera carga no pide historial");
    assert.equal(requests.some((r) => r.includes("history-panel")), false, "la primera carga no baja el fragmento del historial");

    await p.ev(`document.querySelector(".note-panel-toggle").click()`);
    await until(() => p.ev<boolean>(`!![...document.querySelectorAll(".note-side button")].find((b) => b.textContent.trim() === "Ver historial")`), "sección Historial en el panel");
    await p.ev(`[...document.querySelectorAll(".note-side button")].find((b) => b.textContent.trim() === "Ver historial").click()`);
    await until(() => p.ev<boolean>(`!!document.querySelector(".history-modal") && document.querySelectorAll(".history-row").length >= 2`), "modal con versiones");
    await until(() => requests.includes("/api/note/history"), "lista pedida al abrir");
    assert.ok(requests.some((r) => r.includes("history-panel")), "fragmento diferido cargado al abrir");
    const days = await p.ev<string[]>(`[...document.querySelectorAll(".history-day-label")].map((x) => x.textContent)`);
    assert.ok(days.length >= 1, "agrupado por día");
    const times = await p.ev<string[]>(`[...document.querySelectorAll(".history-time")].map((x) => x.textContent)`);
    assert.ok(times.every((t) => /\d{1,2}:\d{2}/.test(t)), "cada versión con su hora");

    // Elegir la versión antigua: diferencias legibles con signo y texto, no solo color.
    await p.ev(`[...document.querySelectorAll(".history-row")].at(-1).click()`);
    await until(() => p.ev<boolean>(`[...document.querySelectorAll(".hdiff-add")].some((x) => x.textContent.includes("linea vieja"))`), "línea añadida vieja");
    assert.ok(await p.ev<boolean>(`[...document.querySelectorAll(".hdiff-del")].some((x) => x.textContent.includes("linea nueva"))`), "línea quitada nueva");
    assert.ok(await p.ev<boolean>(`[...document.querySelectorAll(".hdiff-sign")].some((x) => x.textContent === "+") && [...document.querySelectorAll(".hdiff-sign")].some((x) => x.textContent === "−")`), "signos visibles + y −");
    assert.ok(await p.ev<boolean>(`[...document.querySelectorAll(".history-diff .sr-only")].some((x) => x.textContent.includes("Línea que se añade"))`), "texto accesible además del color");

    await p.ev(`Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (t) => { window.__copied = t; } } })`);
    await p.ev(`[...document.querySelectorAll(".history-modal button")].find((b) => b.textContent.trim() === "Copiar texto").click()`);
    await until(() => p.ev<boolean>(`(window.__copied ?? "").includes("linea vieja")`), "texto de la versión copiado");

    await p.ev(`[...document.querySelectorAll(".history-modal button")].find((b) => b.textContent.trim() === "Restaurar esta versión").click()`);
    await until(() => existsSync(file) && readFileSync(file, "utf8").includes("linea vieja"), "versión restaurada en disco");
    await until(() => p.ev<boolean>(`![...document.querySelectorAll(".history-modal")].length && document.body.textContent.includes("Versión restaurada")`), "aviso de restauración");
    await until(() => p.ev<boolean>(`!![...document.querySelectorAll(".toast button")].find((b) => b.textContent.trim() === "Deshacer")`), "Deshacer disponible");
    await p.ev(`[...document.querySelectorAll(".toast button")].find((b) => b.textContent.trim() === "Deshacer").click()`);
    await until(() => readFileSync(file, "utf8").includes("linea nueva"), "Deshacer vuelve a la versión actual");

    // Teclado: Esc cierra y devuelve el foco al botón que lo abrió.
    await until(() => p.ev<boolean>(`!![...document.querySelectorAll(".note-side button")].find((b) => b.textContent.trim() === "Ver historial")`), "panel sigue abierto");
    await p.ev(`(() => { const b = [...document.querySelectorAll(".note-side button")].find((b) => b.textContent.trim() === "Ver historial"); b.focus(); b.click(); })()`);
    await until(() => p.ev<boolean>(`!!document.querySelector(".history-modal")`), "modal reabierto");
    await sleep(50);
    await p.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await p.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await until(() => p.ev<boolean>(`!document.querySelector(".history-modal")`), "Esc cierra el historial");
    await until(() => p.ev<boolean>(`document.activeElement?.textContent?.trim() === "Ver historial"`), "el foco vuelve a Ver historial");

    // Ajustes → Historial: ocupa, límite y borrar con confirmación.
    await p.ev(`location.hash = "/ajustes/historial"`);
    await until(() => p.ev<boolean>(`!!document.querySelector(".history-settings") && document.body.textContent.includes("Ocupa")`), "Ajustes Historial");
    assert.ok(await p.ev<boolean>(`!![...document.querySelectorAll(".history-settings button")].find((b) => b.textContent.includes("Guardar límite")) && !!document.querySelector('.history-settings input[type="number"]')`), "límite editable");
    await p.ev(`[...document.querySelectorAll(".history-settings button")].find((b) => b.textContent.includes("Borrar historial")).click()`);
    await until(() => p.ev<boolean>(`!!document.querySelector("dialog[open]") && document.body.textContent.includes("¿Borrar todo el historial?")`), "confirmación de borrar historial");
    await p.ev(`[...document.querySelectorAll("dialog[open] button")].find((b) => b.textContent.trim() === "Cancelar").click()`);
    await sleep(50);
  } finally {
    await p.close(); await srv.close(); j.close(); cleanup();
  }
});

test("navegador · ancho móvil: Historial en el panel de la nota, sin desbordar y restaurar desde el móvil", { skip: browserSkip, timeout: 90_000 }, async () => {
  const { root, cleanup } = tmpVault();
  const j = await Kioku.open({ root });
  const note = await seedNote(j);
  const srv = await startServer(j, { port: 0, webDir: WEB, key: KEY });
  const p = await launch(mkdtempSync(path.join(tmpdir(), "kioku-history-m-")));
  const file = path.join(root, note.path);
  try {
    await p.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await p.send("Emulation.setTouchEmulationEnabled", { enabled: true });
    await p.send("Page.navigate", { url: `${srv.url}/?k=${loadOrCreateMobileKey(root)}#/nota/${noteUrl(note.path)}` });
    await until(() => p.ev<boolean>(`!!document.querySelector(".note-reading") && !!document.querySelector(".note-panel-toggle")`), "nota en móvil");
    await p.ev(`document.querySelector(".note-panel-toggle").click()`);
    await until(() => p.ev<boolean>(`!document.querySelector(".note-side").hidden && !!document.querySelector(".note-side button")`), "panel móvil abierto");
    await p.ev(`[...document.querySelectorAll(".note-side button")].find((b) => b.textContent.trim() === "Ver historial").click()`);
    await until(() => p.ev<boolean>(`!!document.querySelector(".history-modal") && document.querySelectorAll(".history-row").length >= 2`), "historial en móvil");
    assert.ok(await p.ev<boolean>(`document.documentElement.scrollWidth <= window.innerWidth + 1`), "sin desbordar a 390 px");
    await p.ev(`[...document.querySelectorAll(".history-row")].at(-1).click()`);
    await until(() => p.ev<boolean>(`[...document.querySelectorAll(".hdiff-add")].some((x) => x.textContent.includes("linea vieja"))`), "diferencia en móvil");
    await p.ev(`[...document.querySelectorAll(".history-modal button")].find((b) => b.textContent.trim() === "Restaurar esta versión").click()`);
    await until(() => readFileSync(file, "utf8").includes("linea vieja"), "restaurada desde el móvil");
  } finally {
    await p.close(); await srv.close(); j.close(); cleanup();
  }
});

test("navegador · escritorio: escribir y abrir Historial al instante guarda antes; si hay conflicto no abre y explica por qué", { skip: browserSkip, timeout: 90_000 }, async () => {
  const { root, cleanup } = tmpVault();
  const j = await Kioku.open({ root });
  const note = await seedNote(j);
  const srv = await startServer(j, { port: 0, webDir: WEB, key: KEY });
  const p = await launch(mkdtempSync(path.join(tmpdir(), "kioku-history-save-")));
  const file = path.join(root, note.path);
  try {
    await p.send("Emulation.setDeviceMetricsOverride", { width: 1360, height: 900, deviceScaleFactor: 1, mobile: false });
    await p.send("Page.navigate", { url: `${srv.url}/?k=${KEY}#/nota/${noteUrl(note.path)}` });
    await until(() => p.ev<boolean>(`!!document.querySelector(".note-reading") && document.querySelector(".note-edit")?.textContent === "Editar"`), "nota en lectura");
    await p.ev(`document.querySelector(".note-edit").click()`);
    await until(() => p.ev<boolean>(`!document.querySelector(".editor").hidden && document.activeElement?.classList.contains("cm-content")`), "editor enfocado");
    await p.send("Input.insertText", { text: "cambio inmediato" });
    await until(() => p.ev<boolean>(`(document.querySelector(".cm-content")?.textContent ?? "").includes("cambio inmediato")`), "texto escrito");
    // Sin esperar al autoguardado de 800 ms: abrir el panel y el historial debe guardar primero.
    await p.ev(`document.querySelector(".note-panel-toggle").click()`);
    await until(() => p.ev<boolean>(`!![...document.querySelectorAll(".note-side button")].find((b) => b.textContent.trim() === "Ver historial")`), "botón historial");
    await p.ev(`[...document.querySelectorAll(".note-side button")].find((b) => b.textContent.trim() === "Ver historial").click()`);
    await until(() => p.ev<boolean>(`!!document.querySelector(".history-modal")`), "historial abierto tras guardar");
    assert.match(readFileSync(file, "utf8"), /cambio inmediato/);
    await until(() => p.ev<boolean>(`document.querySelectorAll(".history-kind").length >= 3`), "versiones cargadas tras guardar");
    const list = await p.ev<string[]>(`[...document.querySelectorAll(".history-kind")].map((x) => x.textContent)`);
    assert.ok(list.length >= 3, `la nueva versión está en la lista: ${JSON.stringify(list)}`);
    await p.ev(`document.querySelector('.history-modal button[aria-label="Cerrar el historial"]').click()`);
    await until(() => p.ev<boolean>(`!document.querySelector(".history-modal")`), "historial cerrado");

    // Conflicto: la nota cambia en disco mientras editamos; abrir Historial intenta guardar, falla y no deja restaurar.
    await p.send("Input.insertText", { text: " otro" });
    await until(() => p.ev<boolean>(`(document.querySelector(".cm-content")?.textContent ?? "").includes("otro")`), "segundo texto");
    writeFileSync(file, readFileSync(file, "utf8") + "externo\n");
    await p.ev(`[...document.querySelectorAll(".note-side button")].find((b) => b.textContent.trim() === "Ver historial").click()`);
    await until(() => p.ev<boolean>(`document.body.textContent.includes("No se puede abrir el historial")`), "motivo visible al no poder guardar", 6000);
    assert.equal(await p.ev<boolean>(`!!document.querySelector(".history-modal")`), false, "no se permite restaurar con conflicto");
    assert.match(await p.ev<string>(`document.querySelector(".banner.warn")?.textContent ?? document.body.textContent`), /cambió fuera de Kioku|No se puede abrir el historial/);
  } finally { await p.close(); await srv.close(); j.close(); cleanup(); }
});

test("navegador · móvil: escribir y abrir Historial al instante guarda la edición antes de abrir", { skip: browserSkip, timeout: 90_000 }, async () => {
  const { root, cleanup } = tmpVault();
  const j = await Kioku.open({ root });
  const note = await seedNote(j);
  const srv = await startServer(j, { port: 0, webDir: WEB, key: KEY });
  const p = await launch(mkdtempSync(path.join(tmpdir(), "kioku-history-save-m-")));
  const file = path.join(root, note.path);
  try {
    await p.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await p.send("Emulation.setTouchEmulationEnabled", { enabled: true });
    await p.send("Page.navigate", { url: `${srv.url}/?k=${loadOrCreateMobileKey(root)}#/nota/${noteUrl(note.path)}` });
    await until(() => p.ev<boolean>(`!!document.querySelector(".note-reading") && document.querySelector(".note-actions .note-edit")?.textContent === "Editar"`), "nota móvil en lectura");
    await p.ev(`document.querySelector(".note-actions .note-edit").click()`);
    await until(() => p.ev<boolean>(`!document.querySelector(".editor").hidden && document.activeElement?.classList.contains("cm-content")`), "editor móvil enfocado");
    await p.send("Input.insertText", { text: "movil al instante" });
    await until(() => p.ev<boolean>(`(document.querySelector(".cm-content")?.textContent ?? "").includes("movil al instante")`), "texto móvil escrito");
    await p.ev(`document.querySelector(".note-panel-toggle").click()`);
    await until(() => p.ev<boolean>(`!document.querySelector(".note-side").hidden && !!document.querySelector(".note-side button")`), "panel móvil");
    await p.ev(`[...document.querySelectorAll(".note-side button")].find((b) => b.textContent.trim() === "Ver historial").click()`);
    await until(() => p.ev<boolean>(`!!document.querySelector(".history-modal")`), "historial móvil abierto tras guardar");
    assert.match(readFileSync(file, "utf8"), /movil al instante/);
    await until(() => p.ev<boolean>(`document.querySelectorAll(".history-kind").length >= 3`), "versiones cargadas en móvil");
    const kinds = await p.ev<string[]>(`[...document.querySelectorAll(".history-kind")].map((x) => x.textContent)`);
    assert.ok(kinds.length >= 3, `version guardada en móvil: ${JSON.stringify(kinds)}`);
  } finally { await p.close(); await srv.close(); j.close(); cleanup(); }
});
