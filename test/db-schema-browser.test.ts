// Bases: los filtros se consultan en el servidor, pero ninguna interacción guarda la vista ni cambia las filas.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Kioku } from "../src/core/kioku.ts";
import { loadOrCreateMobileKey } from "../src/server/key.ts";
import { startServer } from "../src/server/server.ts";
import { WEB, browserSkip, launch, until } from "./cdp.ts";
import { tmpVault } from "./helpers.ts";

test("bases: las vistas, celdas y seguimientos solo acceden al listado y a la consulta", () => {
  const ui = ["databases", "db-cells", "db-views", "db-panel", "db-trackers"]
    .map((name) => readFileSync(new URL(`../web/src/${name}.tsx`, import.meta.url), "utf8")).join("\n");
  const paths = [...ui.matchAll(/["'`](\/api\/[^"'`?$]+)/g)].map((m) => m[1]);
  assert.deepEqual([...new Set(paths)].sort(), ["/api/database/query", "/api/databases"]);
  assert.doesNotMatch(ui, /trashNote|editSchema|HeaderMenu|AddPropertyButton|CustomizePanel|onDrag|onDrop|draggable=|onKeyDown|setCell/);
  assert.match(ui, /Captura rápida/);
});

const KEY = "e".repeat(64);
const DB = `---
type: database
source:
  folder: Libros/
properties:
  Autor: {type: text}
  Estado:
    type: select
    options: [Leyendo, {name: Leído, color: green}, Pendiente]
  Género: {type: multi}
  Favorito: {type: checkbox}
  Páginas: {type: number}
views:
  - name: Libros
    kind: table
  - name: Semana
    kind: habits
    columns: [title, Hechos]
  - name: Lectura
    kind: progress
    columns: [title, Leídos, Capítulos]
    group: Estado
---
# Libros
`;
const book = (fields: string) => `---\n${fields}\nCapítulos: 10\n---\n`;
type Page = Awaited<ReturnType<typeof launch>>;
const click = (p: Page, selector: string, text: string) => p.ev(`(() => {
  const b = [...document.querySelectorAll(${JSON.stringify(selector)})].find(el => el.textContent.trim() === ${JSON.stringify(text)});
  b.focus(); b.click();
})()`);
const select = (p: Page, name: string, value: string) => p.ev(`(() => {
  const s = document.querySelector(${JSON.stringify(`main select[aria-label="${name}"]`)});
  s.value = ${JSON.stringify(value)};
  s.dispatchEvent(new Event("change", { bubbles: true }));
})()`);
const waitFor = (p: Page, selector: string) => until(() => p.ev<boolean>(`!!document.querySelector(${JSON.stringify(selector)})`), selector);

async function withBase(mobile: boolean, fn: (p: Page) => Promise<void>) {
  const today = new Date().toLocaleDateString("sv");
  const { root, cleanup } = tmpVault({
    "Bases/Libros.md": DB,
    "Libros/Dune.md": book(`Autor: Herbert\nEstado: Leído\nGénero: [Ciencia, Aventura]\nFavorito: true\nPáginas: 412\nHechos: ["${today}"]\nLeídos: 10`),
    "Libros/Hyperion.md": book("Autor: Simmons\nEstado: Leyendo\nFavorito: false\nPáginas: 300 aprox.\nLeídos: 3"),
  });
  const files = () => ["Bases", "Libros"].flatMap((dir) => readdirSync(path.join(root, dir)).sort()
    .map((file) => [file, readFileSync(path.join(root, dir, file), "utf8")]));
  const j = await Kioku.open({ root });
  const srv = await startServer(j, { port: 0, webDir: WEB, key: KEY });
  const profile = mkdtempSync(path.join(tmpdir(), "kioku-db-"));
  let page: Page | undefined;
  try {
    const before = files();
    const p = page = await launch(profile);
    await p.send("Emulation.setDeviceMetricsOverride", { width: mobile ? 390 : 1100, height: 760, deviceScaleFactor: 1, mobile });
    await p.send("Page.navigate", { url: `${srv.url}/?k=${mobile ? loadOrCreateMobileKey(root) : KEY}#/bases` });
    await waitFor(p, 'a.dbcard[href="#/bases/Bases/Libros.md"]');
    assert.equal(await p.ev(`!!document.querySelector("main .addbar, main form")`), false);
    assert.match(await p.ev<string>(`document.querySelector("main").textContent`), /Captura rápida/);
    await p.ev(`document.querySelector("a.dbcard").click()`);
    await waitFor(p, ".dbtable tbody td a");
    await fn(p);
    assert.deepEqual(files(), before, "ni las vistas ni las notas se modifican");
  } finally {
    await page?.close();
    await srv.close();
    j.close();
    cleanup();
    rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

for (const mobile of [false, true]) {
  test(`bases (${mobile ? "móvil" : "escritorio"}): valores, avisos, orden, filtros y navegación sin edición`, { skip: browserSkip, timeout: 60_000 }, async () => {
    await withBase(mobile, async (p) => {
      const titles = () => p.ev<string[]>(`[...document.querySelectorAll(".dbtable tbody td a")].map(a => a.textContent)`);
      assert.equal(await p.ev(`!!document.querySelector("main :is(input,textarea,select,form,[contenteditable=true]), .dbtable th [aria-haspopup], .dbbar .row-more, .dbtable tfoot")`), false);
      assert.doesNotMatch(await p.ev<string>(`document.querySelector(".dbbar").textContent`), /Columna|\+ Vista|Personalizar/);
      assert.equal(await p.ev(`document.querySelector("td .opt-green").textContent`), "Leído");
      const table = await p.ev<string>(`document.querySelector(".dbtable tbody").textContent`);
      for (const value of ["Herbert", "Simmons", "Ciencia", "Aventura", "Sí", "No", "412", "300 aprox."]) assert.ok(table.includes(value), value);
      assert.equal(await p.ev(`document.querySelector('td [title="No es un número"]').tagName`), "SPAN");
      await p.ev(`document.querySelector('td [title="No es un número"]').click()`);
      assert.equal(await p.ev(`!!document.querySelector(".dbtable :is(input,textarea,select,form)")`), false);

      await click(p, ".dbtable th button", "Autor");
      await waitFor(p, ".dbtable th[aria-sort=ascending]");
      await until(async () => (await titles()).join() === "Dune,Hyperion", "orden ascendente");
      await p.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" });
      await p.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
      await until(async () => (await titles()).join() === "Hyperion,Dune", "orden descendente con Enter");
      assert.equal(await p.ev(`!!document.querySelector("[role=dialog]")`), false);
      await p.ev(`document.querySelector(".dbbar button[aria-expanded]").click()`);
      await waitFor(p, ".dbpanel");
      await click(p, ".dbpanel button", "+ Filtro");
      await waitFor(p, '.dbpanel [aria-label="Propiedad"]');
      await select(p, "Propiedad", "Estado");
      await waitFor(p, '.dbpanel select[aria-label="Valor"]');
      await select(p, "Valor", "Leyendo");
      await until(async () => (await titles()).join() === "Hyperion", "filtro activo");
      await click(p, ".dbbar button", "Restablecer vista");
      await until(async () => (await titles()).length === 2, "sin filtro");
      await p.ev(`document.querySelector(".dbtable .row-more").click()`);
      await waitFor(p, ".row-menu");
      assert.deepEqual(await p.ev(`[...document.querySelectorAll(".row-menu button")].map(b => b.textContent.trim())`), ["Abrir nota", "Preguntar a Kio"]);
      await click(p, ".row-menu button", "Abrir nota");
      await until(() => p.ev<boolean>(`location.hash.startsWith("#/nota/Libros/")`), "abre la nota");
    });
  });
}

test("bases: tablero agrupado y lista sin alta, arrastre ni edición; rachas y progreso de consulta", { skip: browserSkip, timeout: 60_000 }, async () => {
  await withBase(false, async (p) => {
    await click(p, ".dbbar [role=tab]", "Tablero");
    await waitFor(p, 'select[aria-label="Agrupar por"]');
    await select(p, "Agrupar por", "Estado");
    await waitFor(p, '.col[aria-label="Leído"] .kcard a[href="#/nota/Libros/Dune.md"]');
    await waitFor(p, '.col[aria-label="Pendiente"] .kempty');
    assert.equal(await p.ev(`!!document.querySelector('.board :is(form,input,select,.inline-row-btn,[draggable=true],.col-new)')`), false);
    await p.ev(`(() => {
      const dt = new DataTransfer();
      dt.setData("text/plain", "Libros/Dune.md");
      document.querySelector('.col[aria-label="Pendiente"]').dispatchEvent(new DragEvent("drop", { bubbles: true, dataTransfer: dt }));
    })()`);
    await click(p, ".dbbar [role=tab]", "Lista");
    await waitFor(p, ".dblist .grouprow");
    assert.equal(await p.ev(`document.querySelectorAll(".dblist > li > a").length`), 2);
    assert.equal(await p.ev(`!!document.querySelector(".dblist :is(form,input,select,.inline-row-btn,button.opt-chip)")`), false);
    await click(p, ".db-views [role=tab]", "Semana");
    await waitFor(p, ".habits .habit-day.on.is-today");
    assert.equal(await p.ev(`document.querySelectorAll(".habit-day").length`), 14);
    assert.match(await p.ev<string>(`document.querySelector(".habits").textContent`), /1 d/);
    assert.equal(await p.ev(`!!document.querySelector(".habits :is(button,input,form)")`), false);
    await click(p, ".db-views [role=tab]", "Lectura");
    await until(() => p.ev<boolean>(`document.querySelector(".reading-total b")?.textContent === "65%"`), "13 capítulos de 20");
    assert.equal(await p.ev(`document.querySelector(".book.done a").textContent`), "Dune");
    assert.equal(await p.ev(`document.querySelector(".book.started .book-ctl").textContent`), "3/10");
    assert.equal(await p.ev(`!!document.querySelector(".reading :is(button,input,form)")`), false);
  });
});
