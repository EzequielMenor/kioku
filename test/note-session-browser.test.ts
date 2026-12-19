// Navegador real: al salir de una nota en edición se recuerda, y al volver sigue en edición con su texto y cursor (JARV-3).
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Kioku } from "../src/core/kioku.ts";
import { startServer } from "../src/server/server.ts";
import { loadOrCreateMobileKey } from "../src/server/key.ts";
import { WEB, browserSkip, launch, sleep, until } from "./cdp.ts";
import { tmpVault } from "./helpers.ts";

const KEY = "e".repeat(64);
const noteText = (root: string, rel: string) => readFileSync(path.join(root, rel), "utf8");
const noteUrl = (rel: string) => rel.split("/").map(encodeURIComponent).join("/");

async function clickLineEnd(p: Awaited<ReturnType<typeof launch>>, text: string) {
  const r = await p.ev<{ x: number; y: number }>(`(() => {
    const line = [...document.querySelectorAll(".cm-line")].find((x) => (x.textContent ?? "").includes(${JSON.stringify(text)}));
    if (!line) throw new Error("no está la línea");
    const b = line.getBoundingClientRect();
    return { x: b.right - 2, y: b.top + b.height / 2 };
  })()`);
  await p.send("Input.dispatchMouseEvent", { type: "mousePressed", x: r.x, y: r.y, button: "left", clickCount: 1 });
  await p.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: r.x, y: r.y, button: "left", clickCount: 1 });
  await until(() => p.ev<boolean>(`document.activeElement?.classList.contains("cm-content")`), "foco en el editor");
}

test("navegador · escritorio: escribir, salir a otra sección y volver por atrás o desde Notas sigue en edición, en la misma nota y sin perder texto", { skip: browserSkip, timeout: 90_000 }, async () => {
  const { root, cleanup } = tmpVault();
  const j = await Kioku.open({ root });
  await j.createNote({ title: "Plan", body: "Primera linea\n\nUltima linea\n" });
  await j.createNote({ title: "Otra", body: "Otra nota\n" });
  const srv = await startServer(j, { port: 0, webDir: WEB, key: KEY });
  const p = await launch(mkdtempSync(path.join(tmpdir(), "kioku-sesion-d-")));
  try {
    await p.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 840, deviceScaleFactor: 1, mobile: false });
    await p.send("Page.navigate", { url: `${srv.url}/?k=${KEY}#/notas` });
    await until(() => p.ev<boolean>(`!![...document.querySelectorAll(".rows a")].find((a) => a.textContent === "Plan")`), "lista de notas");
    await p.ev(`[...document.querySelectorAll(".rows a")].find((a) => a.textContent === "Plan").click()`);
    await until(() => p.ev<boolean>(`!!document.querySelector(".note-reading") && document.querySelector(".note-edit")?.textContent === "Editar"`), "Plan en lectura");
    await p.ev(`document.querySelector(".note-edit").click()`);
    await until(() => p.ev<boolean>(`!document.querySelector(".editor").hidden && document.activeElement?.classList.contains("cm-content")`), "editor de Plan");
    await clickLineEnd(p, "Primera linea");
    await p.send("Input.insertText", { text: " A" });
    await until(() => p.ev<boolean>(`(document.querySelector(".cm-content")?.textContent ?? "").includes("Primera linea A")`), "texto escrito");

    // Salir a otra sección y volver con el historial del navegador (⌘[/atrás): mismo editor, mismo cursor.
    await p.ev(`document.querySelector('.sidebar a[href="#/hoy"]').click()`);
    await until(() => p.ev<boolean>(`location.hash === "#/hoy" && !!document.querySelector(".today")`), "sección Hoy");
    await p.ev(`history.back()`);
    await until(() => p.ev<boolean>(`decodeURIComponent(location.hash).endsWith("/nota/Notas/Plan.md") && !document.querySelector(".editor")?.hidden && document.querySelector(".note-edit")?.textContent === "Ver nota"`), "Plan sigue en edición al volver atrás");
    await until(() => p.ev<boolean>(`document.activeElement?.classList.contains("cm-content")`), "foco recuperado");
    await p.send("Input.insertText", { text: "!" });
    await until(() => p.ev<boolean>(`(document.querySelector(".cm-content")?.textContent ?? "").includes("Primera linea A!")`), "sigue escribiendo en el cursor restaurado");

    // Salir con «‹ Notas» y volver desde Notas: sigue en edición; otra nota distinta se abre en lectura.
    await p.ev(`document.querySelector(".note-back").click()`);
    await until(() => p.ev<boolean>(`location.hash === "#/notas" && !!document.querySelector(".rows")`), "vuelta a Notas");
    await until(() => p.ev<boolean>(`!![...document.querySelectorAll(".rows a")].find((a) => a.textContent === "Otra")`), "lista con Otra");
    await p.ev(`[...document.querySelectorAll(".rows a")].find((a) => a.textContent === "Otra").click()`);
    await until(() => p.ev<boolean>(`decodeURIComponent(location.hash).endsWith("/nota/Notas/Otra.md") && !!document.querySelector(".note-reading") && document.querySelector(".note-edit")?.textContent === "Editar"`), "Otra se abre en lectura");
    await p.ev(`document.querySelector('.sidebar a[href="#/notas"]').click()`);
    await until(() => p.ev<boolean>(`location.hash === "#/notas"`), "Notas otra vez");
    await until(() => p.ev<boolean>(`!![...document.querySelectorAll(".rows a")].find((a) => a.textContent === "Plan")`), "lista con Plan");
    await p.ev(`[...document.querySelectorAll(".rows a")].find((a) => a.textContent === "Plan").click()`);
    await until(() => p.ev<boolean>(`decodeURIComponent(location.hash).endsWith("/nota/Notas/Plan.md") && !document.querySelector(".editor")?.hidden && document.querySelector(".note-edit")?.textContent === "Ver nota"`), "Plan sigue en edición desde Notas");
    await until(() => p.ev<boolean>(`document.activeElement?.classList.contains("cm-content")`), "foco de Plan desde Notas");
    await p.send("Input.insertText", { text: "2" });
    await until(() => p.ev<boolean>(`(document.querySelector(".cm-content")?.textContent ?? "").includes("Primera linea A!2")`), "cursor restaurado desde Notas");
    await until(() => existsSync(path.join(root, "Notas/Plan.md")) && noteText(root, "Notas/Plan.md").includes("Primera linea A!2"), "texto guardado en disco");
    assert.equal(noteText(root, "Notas/Otra.md").includes("Primera linea"), false, "no se acabó editando otra nota");

    // Pasar a lectura olvida la sesión: al volver se abre en lectura.
    await p.ev(`document.querySelector(".note-edit").click()`);
    await until(() => p.ev<boolean>(`!!document.querySelector(".note-reading") && document.querySelector(".note-edit")?.textContent === "Editar"`), "Plan en lectura");
    await p.ev(`document.querySelector('.sidebar a[href="#/hoy"]').click()`);
    await until(() => p.ev<boolean>(`location.hash === "#/hoy"`), "Hoy de nuevo");
    await p.ev(`history.back()`);
    await until(() => p.ev<boolean>(`decodeURIComponent(location.hash).endsWith("/nota/Notas/Plan.md") && !!document.querySelector(".note-reading") && document.querySelector(".note-edit")?.textContent === "Editar"`), "Plan vuelve en lectura tras pasar a lectura");
    await sleep(50);
  } finally {
    await p.close(); await srv.close(); j.close(); cleanup();
  }
});

test("navegador · móvil: escribir, ir a otra sección y volver por atrás o desde Notas sigue en edición en la misma nota", { skip: browserSkip, timeout: 90_000 }, async () => {
  const { root, cleanup } = tmpVault();
  const j = await Kioku.open({ root });
  await j.createNote({ title: "Guía de pintura", type: "note", body: "**Colores** y rodillos\n\nSegunda linea\n" });
  await j.createNote({ title: "Otra móvil", type: "note", body: "Otra nota móvil\n" });
  const srv = await startServer(j, { port: 0, webDir: WEB, key: KEY });
  const p = await launch(mkdtempSync(path.join(tmpdir(), "kioku-sesion-m-")));
  try {
    await p.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 780, deviceScaleFactor: 2, mobile: true });
    await p.send("Emulation.setTouchEmulationEnabled", { enabled: true });
    await p.send("Page.navigate", { url: `${srv.url}/?k=${loadOrCreateMobileKey(root)}#/nota/${noteUrl("Notas/Guía de pintura.md")}` });
    await until(() => p.ev<boolean>(`!!document.querySelector(".note-reading strong") && document.querySelector(".note-actions .note-edit")?.textContent === "Editar"`), "Guía en lectura móvil");
    await p.ev(`document.querySelector(".note-actions .note-edit").click()`);
    await until(() => p.ev<boolean>(`!document.querySelector(".editor").hidden && document.activeElement?.classList.contains("cm-content")`), "editor móvil");
    await clickLineEnd(p, "Colores");
    await p.send("Input.insertText", { text: " vivos" });
    await until(() => p.ev<boolean>(`(document.querySelector(".cm-content")?.textContent ?? "").includes("rodillos vivos")`), "texto escrito en móvil");

    // Ir a Tareas y volver atrás (historial): sigue en edición y en el cursor.
    await p.ev(`location.hash = "/tareas"`);
    await until(() => p.ev<boolean>(`location.hash === "#/tareas" && !!document.querySelector(".tasks-section")`), "Tareas en móvil");
    await p.ev(`history.back()`);
    await until(() => p.ev<boolean>(`decodeURIComponent(location.hash).endsWith("/nota/Notas/Guía de pintura.md") && !document.querySelector(".editor")?.hidden && document.querySelector(".note-actions .note-edit")?.textContent === "Ver nota"`), "nota móvil sigue en edición al volver atrás");
    await until(() => p.ev<boolean>(`document.activeElement?.classList.contains("cm-content")`), "foco móvil recuperado");
    await p.send("Input.insertText", { text: "!" });
    await until(() => p.ev<boolean>(`(document.querySelector(".cm-content")?.textContent ?? "").includes("rodillos vivos!")`), "continuar escribiendo en móvil");

    // Ir a Notas, abrir otra (lectura) y volver a la primera desde Notas (edición y cursor).
    await p.ev(`location.hash = "/notas"`);
    await until(() => p.ev<boolean>(`!![...document.querySelectorAll(".rows a")].find((a) => a.textContent === "Otra móvil")`), "Notas móvil");
    await p.ev(`[...document.querySelectorAll(".rows a")].find((a) => a.textContent === "Otra móvil").click()`);
    await until(() => p.ev<boolean>(`decodeURIComponent(location.hash).endsWith("/nota/Notas/Otra móvil.md") && !!document.querySelector(".note-reading") && document.querySelector(".note-actions .note-edit")?.textContent === "Editar"`), "Otra móvil en lectura");
    await p.ev(`location.hash = "/notas"`);
    await until(() => p.ev<boolean>(`!![...document.querySelectorAll(".rows a")].find((a) => a.textContent === "Guía de pintura")`), "volver a la lista móvil");
    await p.ev(`[...document.querySelectorAll(".rows a")].find((a) => a.textContent === "Guía de pintura").click()`);
    await until(() => p.ev<boolean>(`decodeURIComponent(location.hash).endsWith("/nota/Notas/Guía de pintura.md") && !document.querySelector(".editor")?.hidden`), "Guía sigue en edición desde Notas");
    await until(() => p.ev<boolean>(`document.activeElement?.classList.contains("cm-content")`), "foco móvil desde Notas");
    await p.send("Input.insertText", { text: "2" });
    await until(() => p.ev<boolean>(`(document.querySelector(".cm-content")?.textContent ?? "").includes("rodillos vivos!2")`), "cursor móvil restaurado desde Notas");
    await until(() => noteText(root, "Notas/Guía de pintura.md").includes("rodillos vivos!2"), "texto móvil guardado");
    assert.equal(noteText(root, "Notas/Otra móvil.md").includes("rodillos vivos"), false, "no se editó la otra nota");
  } finally {
    await p.close(); await srv.close(); j.close(); cleanup();
  }
});
