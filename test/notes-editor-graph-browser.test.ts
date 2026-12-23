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
  const today = new Date().toLocaleDateString("sv");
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

    // Filtra por subcarpeta
    await t.p.ev(`(() => { const b = [...document.querySelectorAll(".folder-chip")].find((x) => x.textContent.includes("Notas/Temas")); b.click(); })()`);
    await until(() => t.p.ev<boolean>(`document.querySelectorAll(".rows li").length === 1`), "filtro por subcarpeta");
    assert.equal(await t.p.ev<string>(`document.querySelector(".rows a")?.textContent`), "Subnota");

    // Vuelve a todas: sin filtro de subtipo (simplificación), el recurso se distingue por su etiqueta
    await t.p.ev(`(() => { const b = [...document.querySelectorAll(".notes-filters button")].find((x) => x.textContent.startsWith("Todas las carpetas")); b.click(); })()`);
    await until(() => t.p.ev<boolean>(`document.querySelectorAll(".rows li").length >= 3`), "todas las carpetas");
    const chips = await t.p.ev<string[]>(`[...document.querySelectorAll(".rows li")].filter((li) => li.querySelector("a")?.textContent === "Recurso Enlazado").map((li) => li.textContent ?? "")`);
    assert.match(chips[0] ?? "", /Recursos/);
    assert.ok(await t.p.ev<boolean>(`[...document.querySelectorAll(".page-head button")].some((b) => b.textContent === "Diario de hoy")`), "el diario vive en Notas");
    assert.ok(await t.p.ev<boolean>(`[...document.querySelectorAll(".section-tabs a")].map((a) => a.textContent).join("|").match(/^Notas\|Reuniones\|Sin organizar( · \d+)?\|Grafo$/) !== null`), "Notas · Reuniones · Sin organizar · Grafo");
    const bounds = (selector: string) => t.p.ev<number[]>(`(() => {
      const { left, width } = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
      return [left, width];
    })()`);
    const notes = await bounds("main > .page");
    const tabs = await bounds(".section-tabs");
    for (const [route, selector] of [["bandeja", "main > .page"], ["grafo", ".graph-page"]]) {
      await t.p.ev(`document.querySelector('.section-tabs a[href="#/${route}"]').click()`);
      await until(() => t.p.ev(`document.querySelector('.section-tabs a[href="#/${route}"]').getAttribute('aria-current') === 'page'`), route);
      await until(() => t.p.ev<boolean>(`!!document.querySelector(${JSON.stringify(selector)})`), `vista ${route} cargada`);
      assert.deepEqual(await bounds(selector), notes);
      assert.deepEqual(await bounds(".section-tabs"), tabs);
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

test("navegador · nota: renombrar título, .md y carpeta, escribir sin distracciones y usar menú / en CM6", { skip: browserSkip, timeout: 60_000 }, async () => {
  const t = await openDesktop("/nota/Notas/Nota%20Origen.md");
  try {
    await until(() => t.p.ev<boolean>(`!!document.querySelector(".note-reading h2")`), "nota en lectura");
    assert.equal(await t.p.ev<string>(`document.querySelector(".note-reading h2").textContent.trim()`), "Lectura");
    assert.equal(await t.p.ev<string>(`document.querySelector(".note-reading strong").textContent`), "texto importante");
    assert.equal(await t.p.ev<string>(`document.querySelector(".note-reading blockquote").textContent.trim()`), "Una cita");
    assert.equal(await t.p.ev<boolean>(`!!document.querySelector(".note-reading input:checked:not(:disabled)")`), true);
    assert.equal(await t.p.ev<string>(`document.querySelector(".note-reading td").textContent`), "Uno");
    assert.equal(await t.p.ev<boolean>(`!!document.querySelector(".note-reading script, .note-reading a[href^='javascript:'], .editor:not([hidden]), .note-side:not([hidden])")`), false);
    assert.deepEqual(await t.p.ev<string[]>(`[...document.querySelectorAll(".note-reading a")].map((a) => a.textContent)`), ["Recurso", "Web"]);
    await t.p.ev(`document.querySelector(".note-reading a").click()`);
    await until(() => t.p.ev<boolean>(`!!document.querySelector(".note-reading") && decodeURIComponent(location.hash).endsWith("Recurso Enlazado.md")`), "enlace a otra nota");
    await t.p.ev(`location.hash = "/nota/Notas/Nota%20Origen.md"`);
    await until(() => t.p.ev<boolean>(`!!document.querySelector(".note-reading h2")`), "regreso a lectura");

    // Escribe /h1 en el editor CM6 y acepta con Enter
    await t.p.ev(`document.querySelector(".note-actions .primary").click()`);
    await until(() => t.p.ev<boolean>(`document.activeElement?.classList.contains("cm-content")`), "editor visible y enfocado");
    const visible = (sel: string) => t.p.ev<boolean>(`!!document.querySelector(${JSON.stringify(sel)})?.getBoundingClientRect().width`);
    assert.equal(await visible(".sidebar"), true);
    await t.p.ev(`document.querySelector(".clean-toggle").click()`);
    await until(async () => !(await visible(".sidebar")) && !(await visible(".note-panel-toggle")), "sin distracciones");
    assert.equal(await visible(".cm-content"), true);
    await t.p.ev(`document.querySelector(".clean-toggle").click()`);
    await until(() => visible(".sidebar"), "menús de vuelta");
    await t.p.ev(`document.querySelector(".cm-content").focus()`);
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
    assert.match(bodyNow, /Sección/, `contenido visible en CM6 sin marcas (tip="${tipText}"): ${JSON.stringify(bodyNow)}`);
    assert.equal(await t.p.ev<string>(`document.querySelector(".cm-content .tok-h1")?.textContent ?? ""`), "Sección", "título aplicado en el editor");
    await t.p.ev(`document.querySelector(".note-actions button").click()`);
    await until(() => t.p.ev<boolean>(`document.querySelector(".note-reading h1")?.textContent.trim() === "Sección"`), "vista de lectura actualizada al salir del editor");

    // Espera autoguardado para tener hash limpio antes de renombrar
    await until(() => t.p.ev<boolean>(`!/Guardando|Sin guardar/.test(document.body.textContent ?? "")`), "guardado inicial");

    // Renombra título, nombre de archivo .md y carpeta
    await t.p.ev(`document.querySelector('.note-head button.row-more[aria-label="Opciones de la nota"]').click()`);
    await until(() => t.p.ev<boolean>(`[...document.querySelectorAll(".pop-list button")].some((b) => b.textContent.includes("Renombrar o mover"))`), "menú de la nota");
    await t.p.ev(`[...document.querySelectorAll(".pop-list button")].find((b) => b.textContent.includes("Renombrar o mover")).click()`);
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

test("navegador · escribir notas sin símbolos: barra de formato, casillas al leer y nombre estable", { skip: browserSkip, timeout: 60_000 }, async () => {
  const t = await openDesktop("/notas");
  try {
    await t.j.createNote({ title: "Receta de tortilla", body: "# Ingredientes\n\n- [ ] Leche\n**Huevos**\n" });
    await t.j.createNote({ title: "Nota sin simbolos", body: "Hola mundo\n" });
    await t.p.ev(`location.hash = "#/nota/Notas/Receta%20de%20tortilla.md"`);
    await until(() => t.p.ev<boolean>(`!!document.querySelector(".note-reading")`), "nota en lectura");
    // El nombre de la nota no cambia aunque dentro empiece por otro H1
    assert.equal(await t.p.ev<string>(`document.querySelector(".note-title")?.textContent ?? ""`), "Receta de tortilla");
    assert.equal(await t.p.ev<boolean>(`!!document.querySelector(".note-reading input[type=checkbox]:not(:disabled)")`), true, "casilla de lectura pulsable");

    // Marcar una casilla desde la lectura se guarda
    await t.p.ev(`document.querySelector(".note-reading input[type=checkbox]").click()`);
    await until(() => readFileSync(path.join(t.root, "Notas/Receta de tortilla.md"), "utf8").includes("- [x] Leche"), "casilla marcada y guardada al leer");
    assert.equal(await t.p.ev<boolean>(`document.querySelector(".note-reading input[type=checkbox]").checked`), true);

    // Editar: barra visible, opción sin símbolos y atajos del sistema
    await t.p.ev(`document.querySelector(".note-actions .primary").click()`);
    await until(() => t.p.ev<boolean>(`!!document.querySelector(".format-bar") && !!document.querySelector(".cm-content")`), "barra de formato al editar");
    const labels = await t.p.ev<string[]>(`[...document.querySelectorAll(".format-bar button")].map((b) => b.textContent ?? "")`);
    for (const nombre of ["Título", "Negrita", "Cursiva", "Lista", "Casilla", "Cita", "Enlace", "Deshacer", "Rehacer"]) {
      assert.ok(labels.some((l) => l.includes(nombre)), `botón ${nombre} en la barra: ${labels.join(" | ")}`);
    }
    const mac = await t.p.ev<boolean>(`/Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent)`);
    const boldTitle = await t.p.ev<string>(`[...document.querySelectorAll(".format-bar button")].find((b) => b.textContent.includes("Negrita")).title`);
    assert.match(boldTitle, mac ? /⌘B/ : /Ctrl\+B/);
    await t.p.ev(`[...document.querySelectorAll(".format-bar button")].find((b) => b.textContent.includes("Título")).click()`);
    await until(() => t.p.ev<boolean>(`[...document.querySelectorAll(".format-menu button")].length === 4`), "menú de títulos");
    assert.deepEqual(await t.p.ev<string[]>(`[...document.querySelectorAll(".format-menu button")].map((b) => b.textContent)`), ["Título", "Subtítulo", "Apartado", "Texto normal"]);
    await t.p.ev(`document.querySelector(".format-menu button").click()`);

    // Fuera de la línea del cursor las marcas están ocultas; la casilla es una casilla y la negrita se ve aplicada
    const texts = await t.p.ev<string[]>(`[...document.querySelectorAll(".cm-content .cm-line")].map((l) => l.textContent ?? "")`);
    assert.ok(!texts.some((l) => l.includes("**") || l.includes("[ ]")), `sin marcas visibles: ${JSON.stringify(texts)}`);
    assert.equal(await t.p.ev<number>(`document.querySelectorAll(".cm-content .cm-task-box").length`), 1);
    const boldWeight = await t.p.ev<number>(`(() => {
      const els = [...document.querySelectorAll(".cm-content span, .cm-content div")];
      const s = els.find((el) => el.textContent === "Huevos" && Number(getComputedStyle(el).fontWeight) >= 600);
      return s ? Number(getComputedStyle(s).fontWeight) : 0;
    })()`);
    assert.ok(boldWeight >= 600, `negrita aplicada en el editor (${boldWeight})`);

    // Un clic en la casilla del editor la desmarca y se guarda
    await t.p.ev(`document.querySelector(".cm-content .cm-task-box").click()`);
    const recetaRaw = () => readFileSync(path.join(t.root, "Notas/Receta de tortilla.md"), "utf8");
    await until(() => recetaRaw().includes("- [ ] Leche") && !recetaRaw().includes("- [x] Leche"), "casilla desmarcada desde el editor");
    await t.p.ev(`document.querySelector(".note-actions button").click()`);

    // Nota nueva para probar Casilla, Intro que continúa y sale, y Lista sobre una casilla
    await t.p.ev(`location.hash = "#/nota/Notas/Nota%20sin%20simbolos.md"`);
    await until(() => t.p.ev<boolean>(`!!document.querySelector(".note-reading") && document.querySelector(".note-reading")?.textContent.includes("Hola mundo")`), "segunda nota en lectura");
    await t.p.ev(`document.querySelector(".note-actions .primary").click()`);
    await until(() => t.p.ev<boolean>(`document.activeElement?.classList.contains("cm-content")`), "editor enfocado");
    await t.p.ev(`[...document.querySelectorAll(".format-bar button")].find((b) => b.textContent.includes("Casilla")).click()`);
    await until(() => t.p.ev<boolean>(`document.querySelector(".cm-content")?.textContent.includes("Hola mundo")`), "texto tras aplicar casilla");
    const key = async (name: string, windowsVirtualKeyCode: number, code = name) => {
      await t.p.send("Input.dispatchKeyEvent", { type: "keyDown", key: name, code, windowsVirtualKeyCode });
      await t.p.send("Input.dispatchKeyEvent", { type: "keyUp", key: name, code, windowsVirtualKeyCode });
    };
    await key("End", 35);
    await key("Enter", 13);
    await t.p.send("Input.insertText", { text: "Pan" });
    await key("Enter", 13);
    await key("Enter", 13);
    await until(() => {
      const raw = readFileSync(path.join(t.root, "Notas/Nota sin simbolos.md"), "utf8");
      return raw.includes("- [ ] Hola mundo") && raw.includes("- [ ] Pan");
    }, "casillas continuadas con Intro y salida en vacío");
    // Subir a la casilla de Pan y pulsar Lista: queda una viñeta limpia, sin [ ]
    await key("ArrowUp", 38);
    await t.p.ev(`[...document.querySelectorAll(".format-bar button")].find((b) => b.textContent.includes("Lista") && !b.textContent.includes("Cursiva")).click()`);
    await until(() => readFileSync(path.join(t.root, "Notas/Nota sin simbolos.md"), "utf8").includes("- Pan"), "Lista sobre casilla deja viñeta limpia");
    const finalRaw = readFileSync(path.join(t.root, "Notas/Nota sin simbolos.md"), "utf8");
    assert.equal(finalRaw.includes("[ ] Pan"), false, finalRaw);

    // Volver a la lista de notas: el nombre es el elegido, sin marcas
    await t.p.ev(`document.querySelector(".note-actions button").click()`);
    await until(() => t.p.ev<boolean>(`!!document.querySelector(".note-reading")`), "lectura de vuelta");
    await t.p.ev(`location.hash = "#/notas"`);
    await until(() => t.p.ev<boolean>(`[...document.querySelectorAll(".rows a")].some((a) => a.textContent === "Receta de tortilla")`), "lista con el nombre original");
    const rowText = await t.p.ev<string>(`[...document.querySelectorAll(".rows li")].find((li) => li.textContent.includes("Receta de tortilla"))?.textContent ?? ""`);
    assert.equal(/[#*]|\[\[|\]\]|- \[[ xX]\]/.test(rowText), false, `fila sin marcas: ${rowText}`);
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
      assert.deepEqual(await t.p.ev<number[]>(`(() => {
        const area = document.querySelector("main").getBoundingClientRect();
        const panel = document.querySelector(".note-side").getBoundingClientRect();
        return [panel.top - area.top, area.right - panel.right];
      })()`), [0, 0], `panel pegado al borde a ${width} px`);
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
