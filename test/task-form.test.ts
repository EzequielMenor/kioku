// Las vistas web consultan tareas; las peticiones de cambio se hacen a Kio.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";

const src = (f: string) => readFileSync(path.join(import.meta.dirname, "..", "web", "src", f), "utf8");
const between = (text: string, from: string, to: string) => text.slice(text.indexOf(from), text.indexOf(to, text.indexOf(from)));

test("Hoy, Tareas y Proyectos comparten una sola captura rápida, sin formularios de tarea", () => {
  const app = src("app.tsx");
  assert.equal(app.match(/aria-label="Captura rápida"/g)?.length, 1);
  assert.equal(app.match(/<CaptureOverlay\b/g)?.length, 1);
  assert.doesNotMatch(app, /TaskForm|Añadir tarea|Nuevo proyecto|capture-task|initialKind|<KioBox/);
  assert.match(app, /e.key === "c".*setOverlay\("capture"\)/);
  assert.doesNotMatch(between(app, "function ProjectView(", "function TasksView("), /<form|<input/);
});

test("Tareas: lista, tabla y tablero mantienen el enlace a la nota además de la ficha", () => {
  const app = src("app.tsx");
  const views = src("task-views.tsx");
  const line = between(app, "function TaskLine(", "function TodayScreen(");
  assert.match(line, /href=\{`#\/nota\/\$\{enc\(t\.path\)\}`\}/, "el enlace a la nota sigue siendo el destino sin JavaScript");
  assert.equal((views.match(/href=\{`#\/nota\/\$\{enc\(t\.path\)\}`\}/g) ?? []).length, 2);
  assert.match(app, /const openItem = mobile \|\| !wide \? undefined : setItem;/);
});

test("ni las vistas ni la ruta de nota escriben cambios de tarea, proyecto o bandeja", () => {
  // Única excepción: la casilla de «hecha», que pasa por la cola sin conexión.
  assert.doesNotMatch(src("app.tsx"), /\/api\/(?:task\/|project\/|capture\/convert|note\/props)|\/task-form\.tsx/);
  for (const file of ["task-views.tsx", "note-view.tsx", "item-panel.tsx"]) {
    assert.doesNotMatch(src(file), /setTaskStatus|kioku-task-status|\/api\/(?:task\/|project\/|capture\/convert|note\/props)|\/task-form\.tsx/, file);
  }
});
