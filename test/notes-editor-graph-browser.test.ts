// Flujos E2E en Chromium real para personalización/renombrado de notas, menú `/` en editor, /notas separado y /grafo de conocimiento.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Kioku } from "../src/core/kioku.ts";
import { startServer } from "../src/server/server.ts";
import { WEB, browserSkip, launch, until } from "./cdp.ts";
import { tmpVault } from "./helpers.ts";

const KEY = "e".repeat(64);

async function openDesktop(route: string) {
  const { root, cleanup } = tmpVault();
  const j = await Kioku.open({ root });
  const today = new Date().toISOString().slice(0, 10);
  await j.createNote({ title: "Nota Origen", type: "note", body: [
    "## Lectura", "", "Ver [[Recurso Enlazado|Recurso]] y **texto importante**.", "",
    "> Una cita", "", "- [x] Hecho", "", "| Clave | Valor |", "| --- | --- |", "| Uno | Dos |", "",
    "[Web](https://example.com) [Inseguro](javascript:alert)", "", "<script>document.body.dataset.noteScript = 1</script>", "",
  ].join("\n") });
  await j.createNote({ title: "Recurso Enlazado", type: "resource", body: "Refiere a [[Nota Origen]]\n" });
  await j.createNote({ title: "Subnota", type: "note", folder: "Notas/Temas", fm: { tags: ["arquitectura"] }, body: "En subcarpeta\n" });
  const proj = await j.createProject("Proyecto oculto en notas");
  await j.createTask({ title: "Tarea oculta en notas", due: today, projectPath: proj.path });
  await j.capture("Captura oculta en notas");
  await j.calendar.create({ id: "evento-neg-0001", title: "Evento oculto en notas", kind: "event", start: `${today}T09:00`, end: `${today}T10:00` });

  const srv = await startServer(j, { port: 0, webDir: WEB, key: KEY });
  const p = await launch(mkdtempSync(path.join(tmpdir(), "kioku-neg-")));
  await p.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 840, deviceScaleFactor: 1, mobile: false });
  await p.send("Page.navigate", { url: `${srv.url}/?k=${KEY}#${route}` });
  return { root, p, j, done: async () => { await p.close(); await srv.close(); j.close(); cleanup(); } };
}

test("navegador · /notas separa notas de conocimiento, filtra por carpeta y agrupa Sin organizar y Grafo", { skip: browserSkip, timeout: 60_000 }, async () => {
  const t = await openDesktop("/notas");
  try {
    await until(() => t.p.ev<boolean>(`document.querySelectorAll(".rows li").length >= 3`), "lista de notas");
    const titles = await t.p.ev<string[]>(`[...document.querySelectorAll(".rows a")].map((a) => a.textContent ?? "")`);
    assert.ok(titles.includes("Nota Origen"));
    assert.ok(titles.includes("Recurso Enlazado"));
    assert.ok(titles.includes("Subnota"));
    assert.ok(!titles.some((s) => /oculta|oculto/.test(s)), `no debe listar tareas/proyectos/capturas/eventos: ${titles.join(", ")}`);

    // Árbol de carpetas a la izquierda: «Notas» contiene la subcarpeta «Temas»
    const pick = (name: string) => t.p.ev(`(() => { const b = [...document.querySelectorAll(".notes-folders .folder-name")].find((x) => x.querySelector("span")?.textContent === ${JSON.stringify(name)}); b.click(); })()`);
    await pick("Notas");
    await until(() => t.p.ev<boolean>(`[...document.querySelectorAll(".notes-folders .folder-name span")].some((s) => s.textContent === "Temas")`), "la carpeta se despliega");
    assert.ok(await t.p.ev<boolean>(`[...document.querySelectorAll(".rows .folder-open")].some((b) => b.textContent === "Temas")`), "la subcarpeta se ve dentro de su carpeta");
    await pick("Temas");
    await until(() => t.p.ev<boolean>(`document.querySelectorAll(".rows li").length === 1`), "contenido de la subcarpeta");
    assert.equal(await t.p.ev<string>(`document.querySelector(".rows a")?.textContent`), "Subnota");
    assert.equal(await t.p.ev<string>(`document.querySelector(".notes-crumbs b")?.textContent`), "Temas");

    // Vuelve a todas: el recurso se distingue por su etiqueta
    await t.p.ev(`(() => { const b = [...document.querySelectorAll(".notes-folders .folder-name")].find((x) => x.textContent.startsWith("Todas las notas")); b.click(); })()`);
    await until(() => t.p.ev<boolean>(`document.querySelectorAll(".rows li").length >= 3`), "todas las carpetas");
    const chips = await t.p.ev<string[]>(`[...document.querySelectorAll(".rows li")].filter((li) => li.querySelector("a")?.textContent === "Recurso Enlazado").map((li) => li.textContent ?? "")`);
    assert.match(chips[0] ?? "", /Recursos/);
    assert.ok(await t.p.ev<boolean>(`[...document.querySelectorAll(".page-head button")].some((b) => b.textContent === "Diario de hoy")`), "el diario vive en Notas");
    assert.ok(await t.p.ev<boolean>(`[...document.querySelectorAll(".section-tabs a")].map((a) => a.textContent).join("|").match(/^Notas\|Reuniones\|Sin organizar( · \d+)?\|Grafo$/) !== null`), "Notas · Reuniones · Sin organizar · Grafo");
    const bounds = (selector: string) => t.p.ev<number[]>(`(() => {
      const { left, width } = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
      return [left, width];
    })()`);
    // Notas ocupa todo el ancho de la zona de contenido, y todas sus pestañas comparten ese ancho: al cambiar nada se mueve.
    const notes = await bounds("main > .page");
    const main = await bounds("main");
    assert.ok(notes[1]! >= main[1]! - 20, `Notas a todo el ancho: ${notes[1]} de ${main[1]}`);
    const tabs = await bounds(".section-tabs");
    assert.deepEqual(tabs, notes);
    for (const [route, selector] of [["reuniones", "main > .page"], ["bandeja", "main > .page"], ["grafo", ".graph-page"], ["papelera", "main > .page"]]) {
      await t.p.ev(`document.querySelector('.section-tabs a[href="#/${route}"]').click()`);
      await until(() => t.p.ev(`document.querySelector('.section-tabs a[href="#/${route}"]').getAttribute('aria-current') === 'page'`), route);
      assert.deepEqual(await bounds(selector), notes, `${route} con el mismo ancho que Notas`);
      assert.deepEqual(await bounds(".section-tabs"), tabs, `pestañas quietas en ${route}`);
    }

    await t.p.ev(`document.querySelector('.sidebar a[href="#/proyectos"]').click()`);
    await until(() => t.p.ev(`document.querySelector("main h1")?.textContent === "Proyectos"`), "acceso directo a Proyectos");
    assert.equal(await t.p.ev(`document.querySelector(".sidebar a.active")?.getAttribute("href")`), "#/proyectos");

    await t.p.ev(`document.querySelector('.sidebar a[href="#/tareas"]').click()`);
    await until(() => t.p.ev(`document.querySelector("main h1")?.textContent === "Tareas"`), "vista Tareas");
    const tasks = await bounds("main > .page");
    for (const mode of ["Tabla", "Tablero", "Lista"]) {
      await t.p.ev(`[...document.querySelectorAll('main [role=tab]')].find(b => b.textContent === "${mode}").click()`);
      await until(() => t.p.ev(`document.querySelector('main [aria-selected=true]')?.textContent === "${mode}"`), mode);
      assert.deepEqual(await bounds("main > .page"), tasks);
    }
  } finally { await t.done(); }
});

test("navegador · nota: renombrar título, .md y carpeta, personalizar propiedades y usar menú / en CM6", { skip: browserSkip, timeout: 60_000 }, async () => {
  const t = await openDesktop("/nota/Notas/Nota%20Origen.md");
  try {
    await until(() => t.p.ev<boolean>(`!!document.querySelector(".note-reading h2")`), "nota en lectura");
    assert.equal(await t.p.ev<string>(`document.querySelector(".note-reading h2").textContent.trim()`), "Lectura");
    assert.equal(await t.p.ev<string>(`document.querySelector(".note-reading strong").textContent`), "texto importante");
    assert.equal(await t.p.ev<string>(`document.querySelector(".note-reading blockquote").textContent.trim()`), "Una cita");
    assert.equal(await t.p.ev<boolean>(`!!document.querySelector(".note-reading input:checked:disabled")`), true);
    assert.equal(await t.p.ev<string>(`document.querySelector(".note-reading td").textContent`), "Uno");
    assert.equal(await t.p.ev<boolean>(`!!document.querySelector(".note-reading script, .note-reading a[href^='javascript:'], .editor:not([hidden]), .note-side:not([hidden])")`), false);
    assert.deepEqual(await t.p.ev<string[]>(`[...document.querySelectorAll(".note-reading a")].map((a) => a.textContent)`), ["Recurso", "Web"]);
    await t.p.ev(`document.querySelector(".note-reading a").click()`);
    await until(() => t.p.ev<boolean>(`!!document.querySelector(".note-reading") && decodeURIComponent(location.hash).endsWith("Recurso Enlazado.md")`), "enlace a otra nota");
    await t.p.ev(`location.hash = "/nota/Notas/Nota%20Origen.md"`);
    await until(() => t.p.ev<boolean>(`!!document.querySelector(".note-reading h2")`), "regreso a lectura");

    // Agrega un icono y una etiqueta desde el panel lateral de la nota
    await t.p.ev(`document.querySelector(".icon-pick")?.click()`);
    await until(() => t.p.ev<boolean>(`!!document.querySelector(".icon-opt")`), "selector de iconos abierto");
    await t.p.ev(`(() => { const b = [...document.querySelectorAll(".icon-opt")].find((x) => x.textContent.trim() === "🧠"); if (b) b.click(); })()`);
    await until(() => t.p.ev<boolean>(`document.querySelector(".icon-pick.set")?.textContent.trim() === "🧠"`), "icono aplicado");

    // Escribe /h1 en el editor CM6 y acepta con Enter
    await t.p.ev(`document.querySelector(".note-actions .primary").click()`);
    await until(() => t.p.ev<boolean>(`document.activeElement?.classList.contains("cm-content")`), "editor visible y enfocado");
    await t.p.send("Input.dispatchKeyEvent", { type: "keyDown", key: "End", code: "End", windowsVirtualKeyCode: 35, modifiers: 2 });
    await t.p.send("Input.dispatchKeyEvent", { type: "keyUp", key: "End", code: "End", windowsVirtualKeyCode: 35, modifiers: 2 });
    await t.p.send("Input.insertText", { text: "\n" });
    await t.p.send("Input.insertText", { text: "/h1" });
    await until(() => t.p.ev<boolean>(`!!document.querySelector(".cm-tooltip-autocomplete")`), "menú slash visible");
    const tipText = await t.p.ev<string>(`document.querySelector(".cm-tooltip-autocomplete")?.textContent ?? ""`);
    assert.match(tipText, /Título 1/);
    await t.p.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
    await t.p.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
    await t.p.send("Input.insertText", { text: "Sección\n\n" });
    const bodyNow = await t.p.ev<string>(`document.querySelector(".cm-content")?.textContent ?? ""`);
    assert.match(bodyNow, /# Sección/, `contenido real en CM6 (tip="${tipText}"): ${JSON.stringify(bodyNow)}`);
    await t.p.ev(`document.querySelector(".note-actions button").click()`);
    await until(() => t.p.ev<boolean>(`document.querySelector(".note-reading h1")?.textContent.trim() === "Sección"`), "vista de lectura actualizada al salir del editor");

    // Espera autoguardado para tener hash limpio antes de renombrar
    await until(() => t.p.ev<boolean>(`!/Guardando|Sin guardar/.test(document.body.textContent ?? "")`), "guardado inicial");

    // Renombra título, nombre de archivo .md y carpeta
    await t.p.ev(`document.querySelector(".rename-btn").click()`);
    await until(() => t.p.ev<boolean>(`!!document.querySelector('form[aria-label="Renombrar o mover nota"]')`), "diálogo renombrar");
    await t.p.ev(`(() => {
      const dlg = document.querySelector('form[aria-label="Renombrar o mover nota"]');
      const inputs = [...dlg.querySelectorAll("input")];
      const set = (el, val) => { el.value = val; el.dispatchEvent(new Event("input", { bubbles: true })); };
      set(inputs[0], "Nota Maestra");
      const sync = inputs.find((i) => i.type === "checkbox");
      if (sync && sync.checked) sync.click();
      set(inputs[1], "nota-maestra");
      set(inputs[3], "Notas/Guias");
    })()`);
    await t.p.ev(`document.querySelector('form[aria-label="Renombrar o mover nota"] button[type="submit"]').click()`);

    await until(() => t.p.ev<boolean>(`decodeURIComponent(location.hash).includes("Notas/Guias/nota-maestra.md")`), "navegación tras renombrar");
    assert.equal(existsSync(path.join(t.root, "Notas/Guias/nota-maestra.md")), true);

    // Verifica que la nota que enlazaba recibió el wikilink actualizado en disco
    const refAfter = readFileSync(path.join(t.root, "Recursos/Recurso Enlazado.md"), "utf8");
    assert.match(refAfter, /\[\[nota-maestra\]\]|\[\[Notas\/Guias\/nota-maestra\]\]/);
  } finally { await t.done(); }
});

test("navegador · /grafo muestra solo notas de conocimiento y controles visuales", { skip: browserSkip, timeout: 60_000 }, async () => {
  const t = await openDesktop("/grafo");
  try {
    await until(() => t.p.ev<boolean>(`!!document.querySelector(".graph-wrap canvas")`), "canvas del grafo");
    const chips = await t.p.ev<string[]>(`[...document.querySelectorAll(".graph-types button")].map((b) => b.textContent ?? "")`);
    assert.ok(chips.some((c) => /Notas/.test(c)));
    assert.ok(chips.some((c) => /Recursos/.test(c)));
    assert.ok(!chips.some((c) => /Tareas|Proyectos|Capturas|Diario/.test(c)), `solo tipos de conocimiento: ${chips.join(", ")}`);
    assert.equal(await t.p.ev<boolean>(`!!document.querySelector(".graph-legend")`), true);
    assert.equal(await t.p.ev<boolean>(`!!document.querySelector(".graph-check input[type=checkbox]")`), true);
  } finally { await t.done(); }
});

test("navegador · la nota ofrece acciones de Kio y notas relacionadas sin enlazar", { skip: browserSkip, timeout: 60_000 }, async () => {
  const t = await openDesktop("/notas");
  try {
    await t.j.createNote({ title: "Kombucha casera", body: "Fermentación con bacterias y levaduras del scoby.\n\n".repeat(36) });
    await t.j.createNote({ title: "Kéfir de agua", body: "Otra fermentación con bacterias y levaduras.\n" });
    await t.p.ev(`location.hash = "#/nota/Notas/Kombucha casera.md"`);
    await until(() => t.p.ev<boolean>(`!!document.querySelector(".note-actions button[aria-expanded=false]")`), "botón del panel");
    const panelToggle = (attribute: string) => t.p.ev<string>(`document.querySelector(".note-panel-toggle").getAttribute(${JSON.stringify(attribute)})`);
    const panelIcon = () => t.p.ev<string>(`document.querySelector(".note-panel-toggle svg path:last-child").getAttribute("d")`);
    const closedIcon = await panelIcon();
    assert.equal(await panelToggle("aria-label"), "Mostrar panel");
    await t.p.ev(`document.querySelector(".note-actions button[aria-expanded=false]").click()`);
    await until(() => t.p.ev<boolean>(`document.querySelectorAll(".note-side:not([hidden]) .kio-note-actions button").length === 4`), "panel de nota abierto");
    assert.equal(await panelToggle("aria-label"), "Ocultar panel");
    assert.notEqual(await panelIcon(), closedIcon);
    for (const width of [1680, 900]) {
      await t.p.send("Emulation.setDeviceMetricsOverride", { width, height: 840, deviceScaleFactor: 1, mobile: false });
      // Dentro de Notas, el panel llega al borde derecho y arranca a la altura del árbol (bajo pestañas y cabecera, que no se mueven).
      assert.deepEqual(await t.p.ev<number[]>(`(() => {
        const area = document.querySelector("main").getBoundingClientRect();
        const browser = document.querySelector(".notes-browser").getBoundingClientRect();
        const panel = document.querySelector(".note-side").getBoundingClientRect();
        const gutter = document.querySelector("main").offsetWidth - document.querySelector("main").clientWidth; // hueco de la barra (0 con barras superpuestas, como en macOS)
        return [Math.round(panel.top - browser.top), Math.round(area.right - panel.right - gutter), Math.round(area.bottom - panel.bottom)];
      })()`), [0, 0, 0], `panel pegado al borde a ${width} px`);
    }
    assert.equal(await t.p.ev<boolean>(`(() => {
      const body = document.querySelector(".note-main");
      const panel = document.querySelector(".note-side");
      const top = panel.getBoundingClientRect().top;
      body.scrollTop = 160;
      const docked = body.scrollTop > 0 && panel.getBoundingClientRect().top === top;
      body.scrollTop = 0;
      return docked;
    })()`), true, "el panel se mantiene arriba al desplazar la nota");
    const labels = await t.p.ev<string[]>(`[...document.querySelectorAll(".kio-note-actions .kio-act-label")].map((b) => b.textContent ?? "")`);
    assert.deepEqual(labels, ["Resumir", "Mejorar redacción", "Continuar escribiendo", "Sugerir conexiones"]);
    await until(() => t.p.ev<boolean>(`[...document.querySelectorAll(".note-side h3")].some((h) => h.textContent === "Relacionadas sin enlazar")`), "relacionadas");
    assert.ok(await t.p.ev<boolean>(`[...document.querySelectorAll(".note-side a")].some((a) => a.textContent === "Kéfir de agua")`));
    await t.p.ev(`document.querySelector(".note-actions button[aria-expanded=true]").click()`);
    assert.equal(await t.p.ev<boolean>(`document.querySelector(".note-side").hidden`), true);
    assert.equal(await panelIcon(), closedIcon);
    await t.p.ev(`document.querySelector(".note-actions button[aria-expanded=false]").click()`);
    await t.p.ev(`document.querySelector(".kio-note-actions button").click()`);
    await until(() => t.p.ev<boolean>(`location.hash === "#/asistente"`), "abre la conversación con Kio");
  } finally { await t.done(); }
});

test("navegador · Reuniones: crear una con fecha, hora y participantes y filtrar por participante", { skip: browserSkip, timeout: 60_000 }, async () => {
  const t = await openDesktop("/reuniones");
  try {
    await t.j.createMeeting({ title: "Retro", date: "2026-01-10", time: "11:00", participants: ["Ana", "Luis"] });
    await t.j.createMeeting({ title: "Planificación", date: "2026-01-12", time: "09:00", participants: ["Luis"] });
    await until(() => t.p.ev<boolean>(`document.querySelectorAll(".meeting-row").length === 2`), "reuniones listadas");
    assert.equal(await t.p.ev<string>(`document.querySelector('.section-tabs a[aria-current="page"]')?.textContent`), "Reuniones");
    await t.p.ev(`[...document.querySelectorAll(".meeting-filter .chip")].find((b) => b.textContent.startsWith("@Ana")).click()`);
    await until(() => t.p.ev<boolean>(`document.querySelectorAll(".meeting-row").length === 1`), "filtro por participante");
    assert.equal(await t.p.ev<string>(`document.querySelector(".meeting-row .meeting-title")?.textContent`), "Retro");

    await t.p.ev(`[...document.querySelectorAll(".page-head button")].find((b) => b.textContent === "Nueva reunión").click()`);
    await until(() => t.p.ev<boolean>(`!!document.querySelector(".meeting-form")`), "formulario");
    const set = (sel: string, v: string) => t.p.ev(`(() => { const i = document.querySelector(${JSON.stringify(sel)}); i.value = ${JSON.stringify(v)}; i.dispatchEvent(new Event("input", { bubbles: true })); })()`);
    await set('.meeting-form input[maxlength="120"]', "Demo cliente");
    await set('.meeting-form input[type="date"]', "2026-02-03");
    await set('.meeting-form input[type="time"]', "16:15");
    await set(".people-input input", "Marta, ");
    await until(() => t.p.ev<boolean>(`[...document.querySelectorAll(".people-input .chip")].some((c) => c.textContent.startsWith("@Marta"))`), "participante añadido");
    await set(".people-input input", "@Pepe");
    await t.p.ev(`document.querySelector(".meeting-form button[type=submit]").click()`);
    await until(() => t.p.ev<boolean>(`location.hash.startsWith("#/nota/Meetings/")`), "abre la reunión creada");
    const m = t.j.index.listNotes({ prefix: "Meetings/" }).find((n) => n.title === "Demo cliente")!;
    const fm = t.j.index.getNote(m.path)!.fm;
    assert.deepEqual([fm.date, fm.time, fm.participants], ["2026-02-03", "16:15", ["Marta", "Pepe"]]);
  } finally { await t.done(); }
});

test("navegador · Kio → Decisiones: lista las de proyectos y las generales, filtra y vuelve a la conversación", { skip: browserSkip, timeout: 60_000 }, async () => {
  const t = await openDesktop("/asistente/decisiones");
  try {
    const proj = await t.j.createProject("Alfa");
    await t.j.addDecision(proj.path, "Lanzar en enero");
    await t.j.addGeneralDecision("Revisar gastos cada viernes", { sessionId: "sesion-inexistente" });
    await t.p.ev(`location.reload()`);
    await until(() => t.p.ev<boolean>(`document.querySelectorAll(".decision").length === 2`), "decisiones listadas");
    assert.equal(await t.p.ev<string>(`document.querySelector('.section-tabs a[aria-current="page"]')?.textContent`), "Decisiones");
    assert.deepEqual(await t.p.ev<string[]>(`[...document.querySelectorAll(".decision-text")].map((p) => p.textContent)`), ["Revisar gastos cada viernes", "Lanzar en enero"]);
    assert.equal(await t.p.ev<string>(`document.querySelector(".decisions-page h2.sec")?.textContent`), "Hoy");
    await t.p.ev(`[...document.querySelectorAll(".decision-filter .chip")].find((b) => b.textContent === "Alfa").click()`);
    await until(() => t.p.ev<boolean>(`document.querySelectorAll(".decision").length === 1`), "filtro por proyecto");
    assert.equal(await t.p.ev<string>(`document.querySelector(".decision-meta a")?.getAttribute("href")`), "#/proyecto/Proyectos/Alfa.md");
  } finally { await t.done(); }
});

test("navegador · una nota se abre con el árbol de carpetas a la izquierda, su carpeta desplegada y la nota resaltada", { skip: browserSkip, timeout: 60_000 }, async () => {
  const t = await openDesktop("/notas");
  try {
    await until(() => t.p.ev<boolean>(`document.querySelectorAll(".notes-folders .folder-name").length >= 3`), "árbol de Notas");
    await t.p.ev(`[...document.querySelectorAll(".notes-folders .folder-name")].find((b) => b.querySelector("span")?.textContent === "Notas").click()`);
    await until(() => t.p.ev<boolean>(`location.hash === "#/notas/Notas"`), "la carpeta va en la ruta");
    const frame = () => t.p.ev<number[]>(`[".section-tabs", ".page-head h1", ".notes-folders"].flatMap((sel) => { const r = document.querySelector(sel).getBoundingClientRect(); return [r.left, r.top, r.width]; })`);
    const before = await frame();
    await t.p.ev(`[...document.querySelectorAll(".rows a")].find((a) => a.textContent === "Nota Origen").click()`);
    await until(() => t.p.ev<boolean>(`!!document.querySelector(".notes-browser .notes-open .note-reading") && !!document.querySelector(".notes-folders .folder-file.on")`), "nota abierta dentro de Notas");
    assert.deepEqual(await frame(), before, "abrir una nota no mueve pestañas, cabecera ni árbol");
    // La nota se lee como un A4: 210 mm (≈794 px) de ancho, centrada en el espacio de la derecha.
    await t.p.send("Emulation.setDeviceMetricsOverride", { width: 1680, height: 840, deviceScaleFactor: 1, mobile: false });
    const sheet = await t.p.ev<number[]>(`(() => {
      const pane = document.querySelector(".note-inline .note-main").getBoundingClientRect();
      const style = getComputedStyle(document.querySelector(".note-inline .note-main"));
      const inner = { left: pane.left + parseFloat(style.paddingLeft), right: pane.right - parseFloat(style.paddingRight) };
      const r = document.querySelector(".note-inline .note-reading").getBoundingClientRect();
      return [Math.round(r.width), Math.round((r.left - inner.left) - (inner.right - r.right))];
    })()`);
    assert.equal(sheet[0], 794, `ancho de A4: ${sheet[0]}`);
    assert.ok(Math.abs(sheet[1]!) <= 1, `centrada: ${sheet[1]}`);
    await t.p.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 840, deviceScaleFactor: 1, mobile: false });
    assert.equal(await t.p.ev<string>(`document.querySelector('.section-tabs a[aria-current="page"]')?.textContent`), "Notas");
    assert.equal(await t.p.ev<string>(`document.querySelector(".notes-folders .folder-item.on .folder-name span")?.textContent`), "Notas");
    assert.equal(await t.p.ev<string>(`document.querySelector(".notes-folders .folder-file.on span:last-child")?.textContent`), "Nota Origen");
    await t.p.ev(`window.history.back()`);
    await until(() => t.p.ev<boolean>(`location.hash === "#/notas/Notas" && document.querySelector(".notes-folders .folder-item.on .folder-name span")?.textContent === "Notas"`), "al volver sigue en la carpeta");
    await t.p.ev(`location.hash = "#/nota/Notas/Nota%20Origen.md"`);
    await until(() => t.p.ev<boolean>(`!!document.querySelector(".notes-open .note-reading")`), "nota");
    await t.p.ev(`[...document.querySelectorAll(".notes-folders .folder-name")].find((b) => b.querySelector("span")?.textContent === "Temas").click()`);
    await until(() => t.p.ev<boolean>(`location.hash === "#/notas/Notas/Temas"`), "desde la nota se salta a otra carpeta");
  } finally { await t.done(); }
});
