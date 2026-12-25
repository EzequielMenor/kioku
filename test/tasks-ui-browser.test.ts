// Tareas en un Chromium real: filtro sin tildes, ficha de consulta, papelera con Deshacer, «Ver N más» y móvil.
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

test("tareas en navegador real: filtro, ficha de consulta, deshacer, Ver N más y móvil", { skip: browserSkip, timeout: 120_000 }, async () => {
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
    const setSearch = (value: string) => p.ev(`(() => { const i = ${q(".task-filters .search")}; i.value = ${JSON.stringify(value)}; i.dispatchEvent(new Event("input", { bubbles: true })); })()`);
    await setSearch("  GUIA  ");
    await until(() => p.ev<boolean>(`document.querySelectorAll(".task").length === 1 && ${q(".task .ttitle")}.textContent === "Guía de tareas"`), "filtro sin tilde");
    await setSearch("   ");
    await until(() => p.ev<boolean>(`document.querySelectorAll(".task").length > 50 && !${q(".empty")}`), "filtro vacío muestra todas");
    await setSearch("");
    await until(() => p.ev<boolean>(`document.querySelectorAll(".task").length > 50`), "filtro limpio");

    // Escritorio: la ficha solo consulta, sin controles que cambien la tarea.
    await clickText(p, "a.ttitle", "Guía de tareas");
    await until(() => p.ev<boolean>(`${q(".item-panel .ip-title")}?.textContent === "Guía de tareas"`), "ficha lateral");
    assert.equal(await p.ev(`document.querySelectorAll(".item-panel :is(input, select, textarea), .task :is(input:not([type=checkbox]), select), main form").length`), 0);
    assert.equal(await p.ev(`document.querySelectorAll(".item-panel .ip-actions button").length`), 3);

    // La casilla completa la tarea y, al desmarcarla tras recargar, vuelve a «En curso».
    const box = `[...document.querySelectorAll(".task")].find((x) => x.querySelector(".ttitle").textContent === "En curso a reabrir")?.querySelector("input[type=checkbox]")`;
    const file = () => readFileSync(path.join(root, reopen.path), "utf8");
    await p.ev(`${box}.click()`);
    await until(() => p.ev<boolean>(`document.querySelector(".toast")?.textContent.includes("Hecha: En curso a reabrir")`), "aviso al completar");
    await until(() => /status: done/.test(file()), "fichero completado");
    await p.ev("location.reload()");
    await until(() => p.ev<boolean>(`[...document.querySelectorAll("button")].some((b) => b.textContent === "Mostrar completadas")`), "app recargada");
    await clickText(p, "button", "Mostrar completadas");
    await until(() => p.ev<boolean>(`!!${box}?.checked`), "completada visible");
    await p.ev(`${box}.click()`);
    await until(() => /status: doing/.test(file()) && !/done_at/.test(file()), "reabierta en curso");

    // La papelera sigue en el menú de la fila, con confirmación y Deshacer.
    const openRowMenu = () => p.ev(`[...document.querySelectorAll(".task")].find((x) => x.querySelector(".ttitle").textContent === "Guía de tareas").querySelector(".row-more").click()`);
    await openRowMenu();
    await until(() => p.ev<boolean>(`!!${q(".pop-list button")}`), "menú de la fila");
    await clickText(p, ".pop-list button", "Mover a la papelera");
    await until(() => p.ev<boolean>(`!!${q("[role=alertdialog]")}`), "confirmación");
    await clickText(p, "[role=alertdialog] button", "Mover a la papelera");
    await until(() => !existsSync(path.join(root, guide.path)), "tarea en la papelera");
    await until(() => p.ev<boolean>(`[...document.querySelectorAll(".toast button")].some((b) => b.textContent === "Deshacer")`), "aviso con Deshacer");
    await clickText(p, ".toast button", "Deshacer");
    await until(() => existsSync(path.join(root, guide.path)), "Deshacer restaura la tarea");

    // Ventana estrecha: el título largo usa el ancho.
    await p.send("Emulation.setDeviceMetricsOverride", { width: 375, height: 749, deviceScaleFactor: 2, mobile: true });
    await until(() => p.ev<boolean>(`innerWidth === 375 && !!${q(".capture-fab")}`), "ventana estrecha");
    const row = await p.ev<{ width: number; height: number }>(`(() => { const a = [...document.querySelectorAll("a.ttitle")].find((x) => x.textContent === ${JSON.stringify(longTitle)}); const r = a.getBoundingClientRect(); return { width: r.width, height: r.height }; })()`);
    assert.ok(row.width >= 250 && row.height <= 100, `el título largo se lee bien (${JSON.stringify(row)})`);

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
