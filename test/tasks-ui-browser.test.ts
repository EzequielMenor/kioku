// Tareas en un Chromium real: filtro sin tildes, reabrir en curso, confirmación sobre el formulario, aviso con Deshacer, «Ver N más» y móvil.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Kioku } from "../src/core/kioku.ts";
import { startServer } from "../src/server/server.ts";
import { WEB, browserSkip, launch, sleep, until } from "./cdp.ts";
import { tmpVault } from "./helpers.ts";

const KEY = "e".repeat(64);
const q = (sel: string) => `document.querySelector(${JSON.stringify(sel)})`;
const clickText = (p: Awaited<ReturnType<typeof launch>>, sel: string, text: string) =>
  p.ev(`(() => { const el = [...document.querySelectorAll(${JSON.stringify(sel)})].find((e) => e.textContent.trim() === ${JSON.stringify(text)}); el.focus(); el.click(); })()`);
const key = (p: Awaited<ReturnType<typeof launch>>, k: string) => Promise.all(["keyDown", "keyUp"].map((type) => p.send("Input.dispatchKeyEvent", { type, key: k, code: k, windowsVirtualKeyCode: 27 })));

test("tareas en navegador real: filtro, reabrir, confirmar sobre el diálogo, deshacer, Ver N más y móvil", { skip: browserSkip, timeout: 120_000 }, async () => {
  const { root, cleanup } = tmpVault();
  const j = await Kioku.open({ root });
  const project = await j.createProject("Casa");
  const longTitle = "Tarea móvil de prueba con título bastante largo para ver si se corta en la lista de tareas y sigue siendo legible";
  const guide = await j.createTask({ title: "Guía de tareas" });
  const reopen = await j.createTask({ title: "En curso a reabrir" });
  await j.setTaskStatus(reopen.path, "doing");
  await j.createTask({ title: longTitle, due: "2026-12-17", priority: 1, projectPath: project.path });
  for (let i = 0; i < 62; i++) await j.createTask({ title: `Pendiente extra ${i + 1}` });
  const srv = await startServer(j, { port: 0, webDir: WEB, key: KEY });
  const profile = mkdtempSync(path.join(tmpdir(), "kioku-tasks-"));
  let page: Awaited<ReturnType<typeof launch>> | null = null;
  try {
    page = await launch(profile);
    const p = page;
    await p.send("Page.navigate", { url: `${srv.url}/?k=${KEY}#/tareas` });
    await until(() => p.ev<boolean>(`[...document.querySelectorAll("a.ttitle")].some((a) => a.textContent === "Guía de tareas")`), "lista de tareas");

    // Filtro: espacios alrededor, mayúsculas y acentos; un filtro vacío no oculta nada.
    const setSearch = (value: string) => p.ev(`(() => { const i = ${q(".page-head .search")}; i.value = ${JSON.stringify(value)}; i.dispatchEvent(new Event("input", { bubbles: true })); })()`);
    await setSearch("  GUIA  ");
    await until(() => p.ev<boolean>(`document.querySelectorAll(".task").length === 1 && ${q(".task .ttitle")}.textContent === "Guía de tareas"`), "filtro sin tilde");
    await setSearch("   ");
    await until(() => p.ev<boolean>(`document.querySelectorAll(".task").length > 50 && !${q(".empty")}`), "filtro vacío muestra todas");
    await setSearch("");
    await until(() => p.ev<boolean>(`document.querySelectorAll(".task").length > 50`), "filtro limpio");

    // Reabrir: completar una tarea «En curso», recargar y desmarcarla vuelve a «En curso».
    await p.ev(`(() => { const li = [...document.querySelectorAll(".task")].find((x) => x.querySelector(".ttitle").textContent === "En curso a reabrir"); li.querySelector("input[type=checkbox]").click(); })()`);
    await until(() => p.ev<boolean>(`document.querySelector(".toast")?.textContent.includes("Hecha: En curso a reabrir")`), "aviso al completar");
    await until(() => /status: done/.test(readFileSync(path.join(root, reopen.path), "utf8")), "fichero completado");
    await p.ev("location.reload()");
    await until(() => p.ev<boolean>(`[...document.querySelectorAll("button")].some((b) => b.textContent === "Mostrar completadas")`), "app recargada");
    await clickText(p, "button", "Mostrar completadas");
    await until(() => p.ev<boolean>(`(() => { const li = [...document.querySelectorAll(".task")].find((x) => x.querySelector(".ttitle").textContent === "En curso a reabrir"); return !!li?.querySelector("input[type=checkbox]:checked"); })()`), "completada visible");
    await p.ev(`(() => { const li = [...document.querySelectorAll(".task")].find((x) => x.querySelector(".ttitle").textContent === "En curso a reabrir"); li.querySelector("input[type=checkbox]").click(); })()`);
    await until(() => /status: doing/.test(readFileSync(path.join(root, reopen.path), "utf8")) && !/done_at/.test(readFileSync(path.join(root, reopen.path), "utf8")), "reabierta en curso");

    // Ventana estrecha: el formulario es una hoja y la confirmación queda encima (top layer), recibe el foco y Esc no lo cierra.
    await p.send("Emulation.setDeviceMetricsOverride", { width: 375, height: 749, deviceScaleFactor: 2, mobile: true });
    await until(() => p.ev<boolean>(`[...document.querySelectorAll("a.ttitle")].some((a) => a.textContent === "Guía de tareas") && innerWidth === 375`), "ventana estrecha");
    await sleep(200); // la interfaz reacciona al cambio de ancho en el siguiente pintado
    await clickText(p, "a.ttitle", "Guía de tareas");
    await until(() => p.ev<boolean>(`!!${q("dialog.task-dialog[open] form")}`), "formulario de edición");
    await clickText(p, "dialog.task-dialog button", "Mover a la papelera");
    await until(() => p.ev<boolean>(`!!${q("[role=alertdialog]")}`), "confirmación abierta");
    assert.equal(await p.ev(`!!${q("[role=alertdialog]")}.closest("dialog") && ${q("[role=alertdialog]")}.closest("dialog").matches(":modal")`), true, "la confirmación es un diálogo modal en top layer");
    assert.equal(await p.ev(`(() => { const d = ${q("[role=alertdialog]")}; const r = [...d.querySelectorAll("button")].find((b) => b.textContent.trim() === "Mover a la papelera").getBoundingClientRect(); return !!document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)?.closest("[role=alertdialog] button"); })()`), true, "el botón de confirmar recibe el clic por encima del formulario");
    assert.equal(await p.ev(`(() => { const d = ${q("[role=alertdialog]")}; return d.contains(document.activeElement) || d === document.activeElement; })()`), true, "el foco entra en la confirmación");
    await key(p, "Escape");
    await until(() => p.ev<boolean>(`!${q("[role=alertdialog]")}`), "Esc cierra la confirmación");
    assert.equal(await p.ev<boolean>(`!!${q("dialog.task-dialog[open]")}`), true, "Esc no cierra el formulario");
    assert.equal(await p.ev<string>(`document.activeElement.textContent?.trim()`), "Mover a la papelera", "el foco vuelve al botón del formulario");

    // Borrar desde el formulario: confirmación accesible y aviso con Deshacer como en la lista.
    await clickText(p, "dialog.task-dialog button", "Mover a la papelera");
    await until(() => p.ev<boolean>(`!!${q("[role=alertdialog]")}`), "segunda confirmación");
    await clickText(p, "[role=alertdialog] button", "Mover a la papelera");
    await until(() => p.ev<boolean>(`!${q("dialog.task-dialog[open]")} && document.querySelector(".toast")?.textContent.includes("Movida a la papelera.")`), "aviso tras borrar");
    assert.equal(await p.ev<boolean>(`[...document.querySelectorAll(".toast button")].some((b) => b.textContent === "Deshacer")`), true, "Deshacer en el aviso");
    assert.equal(existsSync(path.join(root, guide.path)), false, "la tarea sale de Tareas");
    await clickText(p, ".toast button", "Deshacer");
    await until(() => existsSync(path.join(root, guide.path)) && /status: todo/.test(readFileSync(path.join(root, guide.path), "utf8")), "Deshacer restaura la tarea");

    // Filas y acciones del formulario en móvil: el título largo usa el ancho y los cuatro botones no se deforman.
    await until(() => p.ev<boolean>(`[...document.querySelectorAll("a.ttitle")].some((a) => a.textContent === ${JSON.stringify(longTitle)})`), "tarea larga visible");
    const row = await p.ev<{ width: number; height: number }>(`(() => { const a = [...document.querySelectorAll("a.ttitle")].find((x) => x.textContent === ${JSON.stringify(longTitle)}); const r = a.getBoundingClientRect(); return { width: r.width, height: r.height }; })()`);
    assert.ok(row.width >= 250, `el título largo usa el ancho (${JSON.stringify(row)})`);
    assert.ok(row.height <= 100, `el título no se estruja en muchas líneas (${JSON.stringify(row)})`);
    await p.ev(`(() => { const a = [...document.querySelectorAll("a.ttitle")].find((x) => x.textContent === ${JSON.stringify(longTitle)}); a.click(); })()`);
    await until(() => p.ev<boolean>(`!!${q("dialog.task-dialog[open] form")}`), "formulario de la tarea larga");
    const actions = await p.ev<{ text: string; width: number; height: number }[]>(`[...document.querySelectorAll("dialog.task-dialog .task-form-fields > .row.end > *")].map((el) => { const r = el.getBoundingClientRect(); return { text: el.textContent.trim(), width: Math.round(r.width), height: Math.round(r.height) }; })`);
    assert.deepEqual(actions.map((a) => a.text), ["Abrir nota", "Mover a la papelera", "Cancelar", "Guardar cambios"]);
    for (const a of actions) assert.ok(a.height <= 48 && a.width >= 120, `acción legible sin deformar: ${JSON.stringify(a)}`);
    await clickText(p, "dialog.task-dialog button", "Cancelar");
    await until(() => p.ev<boolean>(`!${q("dialog.task-dialog[open]")}`), "formulario cerrado");

    // Tablero: 60 tarjetas por columna como máximo inicial y «Ver N más» para el resto.
    await clickText(p, "button[role=tab]", "Tablero");
    await until(() => p.ev<boolean>(`!!${q(".board .col")}`), "tablero");
    const before = await p.ev<{ count: number; cards: number; more: string }>(`(() => {
      const col = [...document.querySelectorAll(".board .col")].find((c) => c.querySelector(".sec").textContent.trim().startsWith("Pendiente"));
      const sec = col.querySelector(".sec").textContent.trim();
      return { count: Number(sec.match(/\\d+/)[0]), cards: col.querySelectorAll(".kcard").length, more: col.querySelector("button.board-more")?.textContent ?? "" };
    })()`);
    assert.ok(before.count > 60, `hay más de 60 pendientes (${before.count})`);
    assert.equal(before.cards, 60);
    assert.equal(before.more, `Ver ${before.count - 60} más`);
    await p.ev(`(() => { const col = [...document.querySelectorAll(".board .col")].find((c) => c.querySelector(".sec").textContent.trim().startsWith("Pendiente")); col.querySelector("button.board-more").click(); })()`);
    await until(() => p.ev<boolean>(`(() => { const col = [...document.querySelectorAll(".board .col")].find((c) => c.querySelector(".sec").textContent.trim().startsWith("Pendiente")); return col.querySelectorAll(".kcard").length === ${before.count} && !col.querySelector("button.board-more"); })()`), "todas las tarjetas tras Ver N más");
  } finally {
    await page?.close();
    await srv.close();
    j.close();
    cleanup();
    rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    await sleep(50);
  }
});
