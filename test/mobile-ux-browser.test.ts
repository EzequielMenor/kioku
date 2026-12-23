// Experiencia móvil en un Chromium real (390 px, rol móvil): lo que un usuario nota al usar la app con el pulgar.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Kioku } from "../src/core/kioku.ts";
import { loadOrCreateMobileKey } from "../src/server/key.ts";
import { startServer } from "../src/server/server.ts";
import { WEB, browserSkip, launch, sleep, until } from "./cdp.ts";
import { tmpVault } from "./helpers.ts";

const KEY = "d".repeat(64);

async function openMobile(route: string) {
  const { root, cleanup } = tmpVault();
  const j = await Kioku.open({ root });
  const today = new Date().toLocaleDateString("sv");
  const proj = await j.createProject("Reforma del piso");
  await j.createNote({ title: "Guía de pintura", type: "note", body: "**Colores** y rodillos\n" });
  for (let i = 1; i <= 24; i++) await j.createNote({ title: `Relleno ${i}`, type: "note", body: `Nota de relleno ${i}\n` });
  await j.createTask({ title: "Llamar al fontanero", due: today, projectPath: proj.path });
  await j.calendar.create({ id: "evento-ux-0001", title: "Tutoría con Marta", kind: "event", start: `${today}T10:00`, end: `${today}T11:00` });
  const srv = await startServer(j, { port: 0, webDir: WEB, key: KEY });
  const p = await launch(mkdtempSync(path.join(tmpdir(), "kioku-ux-")));
  await p.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 780, deviceScaleFactor: 2, mobile: true });
  await p.send("Emulation.setTouchEmulationEnabled", { enabled: true });
  await p.send("Page.navigate", { url: `${srv.url}/?k=${loadOrCreateMobileKey(root)}#${route}` });
  return { p, done: async () => { await p.close(); await srv.close(); j.close(); cleanup(); } };
}

test("móvil · calendario: la cabecera es compacta y no tapa el contenido al desplazarse", { skip: browserSkip, timeout: 60_000 }, async () => {
  const t = await openMobile("/calendario");
  try {
    await until(() => t.p.ev<boolean>(`!!document.querySelector(".cal-gbody")`), "cuadrícula");
    const r = await t.p.ev<{ position: string; headH: number }>(`(() => { const h = document.querySelector(".cal .page-head"); return { position: getComputedStyle(h).position, headH: Math.round(h.getBoundingClientRect().height) }; })()`);
    assert.ok(r.position !== "sticky" && r.position !== "fixed", `la cabecera no se queda pegada (${r.position})`);
    assert.ok(r.headH <= 110, `cabecera compacta (${r.headH}px)`);
  } finally { await t.done(); }
});

test("móvil · Notas lista solo notas de conocimiento (excluye tareas, proyectos y calendario)", { skip: browserSkip, timeout: 60_000 }, async () => {
  const t = await openMobile("/notas");
  try {
    await until(() => t.p.ev<boolean>(`!![...document.querySelectorAll(".rows a")].find((a) => /Guía de pintura/.test(a.textContent))`), "lista de notas");
    const titles = await t.p.ev<string[]>(`[...document.querySelectorAll(".rows a")].map((a) => a.textContent ?? "")`);
    assert.ok(!titles.some((s) => /fontanero|Reforma|Tutoría/.test(s)), `no debe mezclar tareas/proyectos/calendario: ${titles.join(", ")}`);
  } finally { await t.done(); }
});

test("móvil · Hoy muestra la agenda y las tareas solo se marcan como hechas", { skip: browserSkip, timeout: 60_000 }, async () => {
  const t = await openMobile("/hoy");
  try {
    await until(() => t.p.ev<boolean>(`!![...document.querySelectorAll(".agenda a")].find((a) => /Tutoría/.test(a.textContent))`), "agenda de hoy");
    await t.p.ev(`location.hash = "/tareas"`);
    await until(() => t.p.ev<boolean>(`document.querySelector("main h1")?.textContent === "Tareas" && !!document.querySelector(".task input[type=checkbox]")`), "tareas");
    assert.equal(await t.p.ev(`document.querySelectorAll(".task :is(input:not([type=checkbox]), select)").length`), 0);
    await t.p.ev(`document.querySelector(".task input[type=checkbox]").click()`);
    await until(() => t.p.ev<boolean>(`/Hecha: Llamar al fontanero/.test(document.querySelector(".toast")?.textContent ?? "")`), "aviso");
    await t.p.ev(`document.querySelector(".toast button").click()`);
    await until(() => t.p.ev<boolean>(`!!document.querySelector(".task input[type=checkbox]:not(:checked)")`), "tarea de nuevo pendiente");
    await t.p.ev(`document.querySelector(".task .ttitle").click()`);
    await until(() => t.p.ev<boolean>(`location.hash.startsWith("#/nota/Tareas/") && !!document.querySelector(".note-reading")`), "la tarea se abre para leer");
    assert.equal(await t.p.ev(`[...document.querySelectorAll(".note-head button")].some((b) => /Editar|Renombrar|Borrar/.test(b.textContent))`), false);
  } finally { await t.done(); }
});

test("móvil · proyecto: la nota embebida no trae «Atrás» y las fechas de sus tareas son relativas", { skip: browserSkip, timeout: 60_000 }, async () => {
  const t = await openMobile("/proyectos");
  try {
    await until(() => t.p.ev<boolean>(`(() => { const b = [...document.querySelectorAll("a,button")].find((x) => /Reforma del piso/.test(x.textContent)); if (b) b.click(); return !!document.querySelector(".embedded .note-layout"); })()`), "proyecto");
    await until(() => t.p.ev<boolean>(`!!document.querySelector(".tasks .task")`), "tareas del proyecto");
    assert.equal(await t.p.ev<boolean>(`!!document.querySelector(".embedded .back")`), false, "sin «Atrás» dentro de la página del proyecto");
    assert.equal(await t.p.ev<boolean>(`!/\\d{4}-\\d{2}-\\d{2}/.test(document.querySelector(".tasks .task").textContent)`), true, "sin fecha ISO cruda");
  } finally { await t.done(); }
});

test("móvil · una nota se abre renderizada y permite volver a la lectura tras editar", { skip: browserSkip, timeout: 60_000 }, async () => {
  const t = await openMobile("/nota/Notas/Gu%C3%ADa%20de%20pintura.md");
  try {
    await until(() => t.p.ev<boolean>(`!!document.querySelector(".note-head .back") && document.querySelector(".note-reading strong")?.textContent === "Colores"`), "lectura móvil");
    assert.equal(await t.p.ev<boolean>(`document.querySelector(".editor").hidden && document.querySelector(".note-side").hidden`), true);
    await t.p.ev(`document.querySelector(".note-actions button[aria-expanded=false]").click()`);
    await until(() => t.p.ev<boolean>(`!document.querySelector(".note-side").hidden`), "panel móvil");
    await t.p.ev(`document.querySelector(".note-actions button[aria-expanded=true]").click()`);
    await t.p.ev(`document.querySelector(".note-actions .primary").click()`);
    await until(() => t.p.ev<boolean>(`document.activeElement?.classList.contains("cm-content")`), "editor móvil");
    await t.p.send("Input.insertText", { text: "## Materiales\n\n" });
    await t.p.ev(`document.querySelector(".note-actions button").click()`);
    await until(() => t.p.ev<boolean>(`document.querySelector(".note-reading h2")?.textContent.trim() === "Materiales"`), "lectura con borrador actualizado");
  } finally { await t.done(); }
});

test("móvil · Buscar no muestra atajos de teclado", { skip: browserSkip, timeout: 60_000 }, async () => {
  const t = await openMobile("/hoy");
  try {
    await until(() => t.p.ev<boolean>(`!!document.querySelector(".bottomnav")`), "barra");
    await t.p.ev(`[...document.querySelectorAll(".bottomnav button")].pop().click()`);
    await until(() => t.p.ev<boolean>(`(() => { const b = document.querySelector(".sheet-list button"); if (b) b.click(); return !!document.querySelector(".palette"); })()`), "paleta");
    assert.equal(await t.p.ev<boolean>(`/\\bg [a-z]\\b/.test(document.querySelector(".palette").textContent)`), false);
  } finally { await t.done(); }
});


test("móvil · al cambiar de sección la pantalla nueva empieza arriba, y al volver atrás recupera su sitio", { skip: browserSkip, timeout: 60_000 }, async () => {
  const t = await openMobile("/notas");
  try {
    await until(() => t.p.ev<boolean>(`!!document.querySelector(".notes-section .rows") && document.querySelector("main").scrollHeight > innerHeight + 400`), "lista larga de notas");
    await t.p.ev(`document.querySelector("main").scrollTop = 500`);
    const moved = await t.p.ev<boolean>(`document.querySelector("main").scrollTop > 400`);
    assert.ok(moved, "se desplazó la lista");
    // El navegador avisa del scroll en el fotograma siguiente; nadie pulsa antes de eso.
    await t.p.ev(`new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))`);
    await t.p.ev(`[...document.querySelectorAll(".bottomnav a, .bottomnav button")].find((x) => /Tareas/.test(x.textContent)).click()`);
    await until(() => t.p.ev<boolean>(`!!document.querySelector(".tasks-section")`), "sección Tareas");
    assert.equal(await t.p.ev<number>(`document.querySelector("main").scrollTop`), 0, "Tareas empieza arriba");
    await t.p.ev(`history.back()`);
    await until(() => t.p.ev<boolean>(`!!document.querySelector(".notes-section")`), "volver a Notas con atrás");
    await until(() => t.p.ev<boolean>(`document.querySelector("main").scrollTop === 500`), "al volver atrás, la lista sigue donde estaba");
  } finally { await t.done(); }
});

test("móvil · Ordenar con Kio no se ofrece en rol móvil y Proyectos y Bases se consultan", { skip: browserSkip, timeout: 60_000 }, async () => {
  const t = await openMobile("/bandeja");
  try {
    await until(() => t.p.ev<boolean>(`!!document.querySelector(".page")`), "Sin organizar");
    assert.equal(await t.p.ev<boolean>(`[...document.querySelectorAll("button")].some((b) => b.textContent.trim() === "Ordenar con Kio")`), false, "no ofrece una acción que el servidor rechazará");
    await t.p.ev(`location.hash = "/proyectos"`);
    await until(() => t.p.ev<boolean>(`document.querySelector(".page h1")?.textContent === "Proyectos" && !!document.querySelector(".tile")`), "Proyectos");
    assert.equal(await t.p.ev(`document.querySelectorAll(".page button:not(.tile)").length`), 0, "Proyectos se consulta");
    await t.p.ev(`location.hash = "/bases"`);
    await until(() => t.p.ev<boolean>(`document.querySelector(".page h1")?.textContent === "Bases"`), "Bases");
    assert.match(await t.p.ev<string>(`document.querySelector(".page").textContent`), /Captura rápida/);
  } finally { await t.done(); }
});

test("móvil · los controles frecuentes tienen 44 px de alto", { skip: browserSkip, timeout: 60_000 }, async () => {
  const t = await openMobile("/notas");
  const minHeight = (selector: string) => t.p.ev<number[]>(`[...document.querySelectorAll(${JSON.stringify(selector)})].filter((e) => e.getBoundingClientRect().width > 0).map((e) => Math.round(e.getBoundingClientRect().height))`);
  try {
    await until(() => t.p.ev<boolean>(`!!document.querySelector(".notes-section .rows li")`), "Notas");
    assert.ok((await minHeight(".notes-section button, .notes-section .rows .row-more, .section-tabs a")).every((h) => h >= 44), "botones y pestañas de Notas");
    await t.p.ev(`location.hash = "/tareas"`);
    await until(() => t.p.ev<boolean>(`!!document.querySelector(".tasks-section .task")`), "Tareas");
    assert.ok((await minHeight(".tasks-section .page-head :is(input, button), .tasks-section .row-more, .capture-fab")).every((h) => h >= 44), "filtro, menú ⋯ y captura");
    await t.p.ev(`location.hash = "/calendario"`);
    await until(() => t.p.ev<boolean>(`!!document.querySelector(".cal-gbody")`), "Calendario");
    const cal = await minHeight(".cal .page-head button");
    assert.ok(cal.length > 0 && cal.every((h) => h >= 44), `controles del calendario: ${cal}`);
    await t.p.ev(`location.hash = "/nota/Notas/Gu%C3%ADa%20de%20pintura.md"`);
    await until(() => t.p.ev<boolean>(`!!document.querySelector(".note-head .back")`), "nota móvil");
    const note = await minHeight(".note-head button");
    assert.ok(note.length > 0 && note.every((h) => h >= 44), `cabecera de nota: ${note}`);
  } finally { await t.done(); }
});
