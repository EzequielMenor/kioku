// Escritorio rediseñado con las ideas del iPhone: grupos por fecha, ficha lateral, menú «⋯» y una capa de estilo que no toca el móvil.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { groupOpenTasks, filterTasks } from "../web/src/task-groups.ts";
import { previewText } from "../web/src/item-preview.ts";
import { draftAbout, takeDraft } from "../web/src/kio-draft.ts";
import { handleDemoApi, onDemoChange } from "../web/src/demo/engine.ts";
import type { TaskRow } from "../web/src/types.ts";

const src = (f: string) => readFileSync(new URL(`../web/src/${f}`, import.meta.url), "utf8");
const task = (title: string, o: Partial<TaskRow> = {}) => ({ path: `Tareas/${title}.md`, title, status: "todo", due: null, priority: null, projectPath: null, projectTitle: null, doneAt: null, ...o }) as TaskRow;

test("grupos de tareas: en curso, vencidas, hoy, próximas y sin fecha; sin vacíos y cada uno por fecha y prioridad", () => {
  const list = [
    task("sin"), task("luego", { due: "2026-12-20" }), task("pronto", { due: "2026-12-17" }), task("hoy-baja", { due: "2026-12-16", priority: 3 }),
    task("hoy-alta", { due: "2026-12-16", priority: 1 }), task("tarde", { due: "2026-12-01" }), task("ya", { status: "doing", due: "2026-12-01" }),
    task("hecha", { status: "done", due: "2026-12-16" }), task("fuera", { status: "dropped" }),
  ];
  assert.deepEqual(groupOpenTasks(list, "2026-12-16").map((g) => [g.id, g.tasks.map((t) => t.title)]), [
    ["doing", ["ya"]], ["overdue", ["tarde"]], ["today", ["hoy-alta", "hoy-baja"]], ["upcoming", ["pronto", "luego"]], ["undated", ["sin"]],
  ]);
  assert.deepEqual(groupOpenTasks([task("sin")], "2026-12-16").map((g) => g.id), ["undated"]);
  // Antes de saber qué día es, ninguna tarea abierta se pierde.
  assert.equal(groupOpenTasks(list).flatMap((g) => g.tasks).length, 7);
});

test("filtro de tareas: ignora acentos, mayúsculas y espacios alrededor en título y proyecto", () => {
  const list = [
    task("Redactar guía"),
    task("Grabar vídeo", { projectTitle: "Lanzamiento Ñandú" }),
    task("Otra cosa"),
  ];
  assert.deepEqual(filterTasks(list, "  GUIA  ").map((t) => t.title), ["Redactar guía"]);
  assert.deepEqual(filterTasks(list, "video").map((t) => t.title), ["Grabar vídeo"]);
  assert.deepEqual(filterTasks(list, "nandu").map((t) => t.title), ["Grabar vídeo"]);
  assert.equal(filterTasks(list, "   ").length, 3, "un filtro de solo espacios no oculta nada");
  assert.equal(filterTasks(list, "zzz").length, 0);
});

test("vista previa de la ficha: sin el título repetido, con casillas legibles y recortada", () => {
  assert.equal(previewText("# Comprar pan\n\n- [ ] barra\n- [x] harina\n", "Comprar pan"), "- ☐ barra\n- ☑ harina");
  assert.equal(previewText("# Otro título\ntexto", "Comprar pan"), "# Otro título\ntexto", "un encabezado distinto se conserva");
  assert.equal(previewText("# Solo título", "Solo título"), "");
  const long = previewText("línea de texto\n".repeat(200), "x");
  assert.ok(long.length < 1000 && long.endsWith("…"));
});

test("«Preguntar a Kio»: deja el borrador con la ruta, se entrega una sola vez y nunca envía", () => {
  draftAbout("Notas/Idea.md");
  assert.equal(takeDraft(), "Sobre la nota «Notas/Idea.md»: ");
  assert.equal(takeDraft(), "");
  assert.doesNotMatch(src("kio-draft.ts"), /api|send/);
});

test("la ficha guarda solo el campo cambiado sobre la versión reciente, y lo borrado pasa por la papelera con confirmación", () => {
  const panel = src("item-panel.tsx");
  assert.match(panel, /hash: fresh\.hash, \.\.\.patch/);
  assert.match(panel, /queue\.current = queue\.current\.then/, "de uno en uno");
  assert.match(panel, /trashNote\(/);
  assert.doesNotMatch(panel, /\/api\/note\/delete/);
});

test("las filas no repiten «Borrar»: lo secundario vive en el menú «⋯»", () => {
  for (const f of ["app.tsx", "task-views.tsx", "db-views.tsx"]) {
    assert.doesNotMatch(src(f), />Borrar<\/button>/, f);
    assert.match(src(f), /<RowMenu/, f);
  }
  const board = src("task-views.tsx");
  assert.match(board, /Mover a «\$\{s\.label\}»/, "el tablero se maneja también sin arrastrar");
});

test("desktop.css solo cambia el aspecto en pantallas anchas: fuera del corte no hay reglas de piezas que ya existían", () => {
  const css = src("desktop.css").replace(/\/\*[\s\S]*?\*\//g, "");
  let depth = 0, outside = "";
  for (const c of css) { if (c === "{") depth++; if (depth === 0) outside += c; if (c === "}") { depth--; if (depth === 0) outside += "\n"; } }
  const own = /^(?:\.sr-only|\.ico|\.row-more|\.row-menu|td\.col-more|\.side-list|@media|:root\[data-shell="macos"\] \.item-panel)/;
  for (const selector of outside.split("\n").map((x) => x.trim()).filter(Boolean)) assert.match(selector, own, selector);
  assert.match(src("app.tsx"), /import "\.\/desktop\.css";/);
});

test("demo: Kio tiene estado y conversación (sin ellos el escritorio se rompía) y lo preguntado aparece respondido", async () => {
  const state = await handleDemoApi<{ agent: { busy: boolean }; companion: { conversation: string } }>("GET", "/api/assistant/state");
  assert.equal(state.agent.busy, false);
  const seen: string[] = [];
  const off = onDemoChange((e) => { if (e.kind === "assistant.message") seen.push((e as unknown as { message: { role: string } }).message.role); });
  await handleDemoApi("POST", "/api/assistant/ask", { message: "¿Qué hago hoy?", surface: "web" });
  off();
  assert.deepEqual(seen, ["user", "assistant"]);
  const c = await handleDemoApi<{ id: string; messages: { text: string }[] }>("GET", "/api/assistant/conversation");
  assert.equal(c.id, state.companion.conversation);
  assert.equal(c.messages.length, 2);
});
