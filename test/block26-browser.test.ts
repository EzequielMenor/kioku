// Comprobaciones de interfaz en Chromium real para el bloque 26: agrupación en Lista, tablero móvil, filtro vacío,
// detalle de actividad en rol móvil, duración que cruza medianoche y salto de fecha con el año.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Kioku } from "../src/core/kioku.ts";
import { addDays, localDate } from "../src/core/dates.ts";
import { loadOrCreateMobileKey } from "../src/server/key.ts";
import { startServer } from "../src/server/server.ts";
import { WEB, browserSkip, launch, sleep, until } from "./cdp.ts";
import { tmpVault } from "./helpers.ts";

const KEY = "f".repeat(64);
const FM = (extra: string) => `---\nid: 01HX${Math.random().toString(36).slice(2, 8).toUpperCase().padEnd(22, "0")}\ncreated: 2026-10-27T00:00:00.000Z\n${extra}---\n`;
const DB = (name: string, kind: "list" | "board" | "table", group: string | null) => `---\ntype: database\nsource:\n  folder: Libros/\nproperties:\n  Estado:\n    type: select\n    options:\n      - Quiero leer\n      - Leído\nviews:\n  - name: Vista\n    kind: ${kind}\n    columns: [title, Estado]\n    filter: []\n    sort: []\n    group: ${group ?? "null"}\n---\n\n# ${name}\n`;

async function openPage(files: Record<string, string>, route: string, mobile = false, mobileRole = false) {
  const { root, cleanup } = tmpVault(files);
  const j = await Kioku.open({ root });
  const srv = await startServer(j, { port: 0, webDir: WEB, key: KEY });
  const p = await launch(mkdtempSync(path.join(tmpdir(), "kioku-26-")));
  if (mobile) {
    await p.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await p.send("Emulation.setTouchEmulationEnabled", { enabled: true });
  }
  const key = mobileRole ? loadOrCreateMobileKey(root) : KEY;
  await p.send("Page.navigate", { url: `${srv.url}/?k=${key}#${route}` });
  return { p, root, srv, j, done: async () => { await p.close(); await srv.close(); j.close(); cleanup(); } };
}

const books = () => ({
  "Bases/Lista.md": DB("Lista", "list", "Estado"),
  "Bases/Tablero.md": DB("Tablero", "board", "Estado"),
  "Bases/Filtro.md": DB("Filtro", "table", null),
  "Libros/A.md": FM("Estado: Leído\n") + "A\n",
  "Libros/B.md": FM("Estado: Quiero leer\n") + "B\n",
  "Libros/C.md": FM("Estado: Leído\n") + "C\n",
});

test("bases (desktop): Lista agrupa por Estado y un filtro recién añadido sin valor no vacía la tabla", { skip: browserSkip, timeout: 60_000 }, async () => {
  const t = await openPage(books(), "/bases/Bases/Lista.md");
  try {
    await until(() => t.p.ev<boolean>(`document.querySelectorAll(".dblist li.grouprow").length === 2`), "grupos en Lista");
    const groups = await t.p.ev<{ headers: string[]; titles: string[] }>(`(() => ({
      headers: [...document.querySelectorAll(".dblist li.grouprow")].map((li) => li.childNodes[0].textContent.trim()),
      titles: [...document.querySelectorAll(".dblist li:not(.grouprow):not(.dblist-add) > a")].map((a) => a.textContent.trim()),
    }))()`);
    assert.deepEqual(groups.headers, ["Quiero leer", "Leído"]);
    assert.deepEqual(groups.titles, ["B", "A", "C"], "las filas aparecen bajo su grupo");

    await t.p.ev(`location.hash = "/bases/Bases/Filtro.md"`);
    await until(() => t.p.ev<boolean>(`document.querySelectorAll(".dbtable tbody tr").length === 3`), "tabla con las 3 filas");
    await t.p.ev(`[...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "Filtrar y ordenar").click()`);
    await until(() => t.p.ev<boolean>(`!!document.querySelector(".dbpanel")`), "panel de filtros");
    await t.p.ev(`[...document.querySelectorAll(".dbpanel button")].find((b) => b.textContent.trim() === "+ Filtro").click()`);
    await sleep(250);
    assert.equal(await t.p.ev<number>(`document.querySelectorAll(".dbtable tbody tr").length`), 3, "el filtro vacío no oculta filas");
  } finally { await t.done(); }
});

test("bases (móvil 390 px): el tablero queda en una columna y no desborda la página", { skip: browserSkip, timeout: 60_000 }, async () => {
  const t = await openPage(books(), "/bases/Bases/Tablero.md", true);
  try {
    await until(() => t.p.ev<boolean>(`document.querySelectorAll(".board > .col").length >= 2`), "columnas del tablero");
    await sleep(150);
    const m = await t.p.ev<{ xs: number[]; widths: number[]; boardW: number; mainOverflow: number; docOverflow: number }>(`(() => {
      const cols = [...document.querySelectorAll(".board > .col")].map((c) => c.getBoundingClientRect());
      const board = document.querySelector(".board").getBoundingClientRect();
      const main = document.querySelector("main");
      return { xs: cols.map((r) => Math.round(r.x)), widths: cols.map((r) => Math.round(r.width)), boardW: Math.round(board.width),
        mainOverflow: main.scrollWidth - main.clientWidth, docOverflow: document.documentElement.scrollWidth - innerWidth };
    })()`);
    assert.equal(new Set(m.xs).size, 1, "todas las columnas apiladas en la misma x");
    assert.ok(m.widths.every((w) => w <= m.boardW), JSON.stringify(m));
    assert.ok(m.mainOverflow <= 1, `sin scroll horizontal en main (${m.mainOverflow})`);
    assert.ok(m.docOverflow <= 1, `sin desborde del documento (${m.docOverflow})`);
  } finally { await t.done(); }
});

test("calendario (móvil): detalle de consulta, filtro de área, año al cruzar de año y fecha nativa", { skip: browserSkip, timeout: 60_000 }, async () => {
  const today = localDate(new Date());
  const tomorrow = addDays(today, 1);
  const files = {
    "Areas/Estudio.md": FM('type: area\ntitle: Estudio\ncolor: "#112233"\n') + "# Estudio\n",
    [`Calendario/bloque.md`]: FM(`type: block\ntitle: Bloque de prueba\nkind: block\nstart: ${today}T09:30\nend: ${today}T10:45\n`) + "# Bloque de prueba\n",
    [`Calendario/medianoche.md`]: FM(`type: block\ntitle: Medianoche\nkind: block\nstart: ${today}T23:59\nend: ${tomorrow}T00:58\n`) + "# Medianoche\n",
  };
  const t = await openPage(files, "/calendario", true, true);
  try {
    await until(() => t.p.ev<boolean>(`!!document.querySelector(".cal-ev")`), "rejilla del día");
    const caption = await t.p.ev<string>(`[...document.querySelectorAll(".cal-ev")].find((b) => /Medianoche/.test(b.textContent))?.querySelector("small")?.textContent ?? ""`);
    assert.match(caption, /23:59–00:58 · 59 min/);
    assert.equal(await t.p.ev<boolean>(`!!document.querySelector('input[type=date][aria-label="Ir a una fecha"]')`), true, "control nativo de fecha");
    await t.p.ev(`(() => { const i = document.querySelector('input[aria-label="Ir a una fecha"]'); i.value = "2028-02-29"; i.dispatchEvent(new Event("input", { bubbles: true })); })()`);
    await until(() => t.p.ev<boolean>(`/martes 29 de febrero de 2028/.test(document.querySelector(".cal .page-head .muted").textContent)`), "título con año al saltar de año");
    await t.p.ev(`(() => { const i = document.querySelector('input[aria-label="Ir a una fecha"]'); i.value = ${JSON.stringify(today)}; i.dispatchEvent(new Event("input", { bubbles: true })); })()`);
    await until(() => t.p.ev<boolean>(`!![...document.querySelectorAll(".cal-ev")].find((b) => /Bloque de prueba/.test(b.textContent))`), "vuelve el bloque de hoy");
    await t.p.ev(`[...document.querySelectorAll(".cal-ev")].find((b) => /Bloque de prueba/.test(b.textContent)).click()`);
    await until(() => t.p.ev<boolean>(`!!document.querySelector(".cal-sheet")`), "hoja de detalle");
    const d = await t.p.ev<{ text: string; controls: string[] }>(`(() => {
      const sheet = document.querySelector(".cal-sheet");
      return { text: sheet.textContent, controls: [...sheet.querySelectorAll("button,input,select,textarea,form")].map((b) => b.textContent.trim()) };
    })()`);
    assert.deepEqual(d.controls, ["Cerrar"]);
    assert.match(d.text, /Sin área/);
    assert.match(d.text, /09:30–10:45 · 1 h 15 min/);
    assert.match(d.text, /Captura rápida/);
    await t.p.ev(`document.querySelector(".cal-sheet button").click()`);
    await t.p.ev(`[...document.querySelectorAll('[aria-label="Filtrar por área"] button')].find(b => b.textContent.includes("Estudio")).click()`);
    await until(() => t.p.ev<boolean>(`!document.querySelector(".cal-ev")`), "sin actividades del área Estudio");
    await t.p.ev(`document.querySelector('[aria-label="Filtrar por área"] button').click()`);
    await until(() => t.p.ev<boolean>(`document.querySelectorAll(".cal-ev").length === 2`), "vuelven las dos actividades");
  } finally { await t.done(); }
});
