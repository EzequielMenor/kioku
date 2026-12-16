// Tareas: se crean con un diálogo; en el escritorio se editan en la ficha lateral y en el móvil con el mismo diálogo.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";

const src = (f: string) => readFileSync(path.join(import.meta.dirname, "..", "web", "src", f), "utf8");
const between = (text: string, from: string, to: string) => text.slice(text.indexOf(from), text.indexOf(to, text.indexOf(from)));

test("Tareas: «Añadir tarea» abre el formulario y sustituye a la barra de captura", () => {
  const app = src("app.tsx");
  const view = between(app, "function TasksView(", "// ───────────────────────────── Notas");
  assert.match(app, /import \{ TaskForm \} from "\.\/task-form\.tsx"/);
  assert.match(view, /Añadir tarea/);
  assert.match(view, /<TaskForm path=\{form\.path\} onClose=\{[^}]+\} onSaved=\{[^}]+\}/);
  assert.doesNotMatch(view, /<form|\/api\/capture/, "ya no se crea tarea con la sintaxis de captura desde Tareas");
  assert.match(view, /reload\(\)/, "tras guardar se recarga la lista de forma explícita");
});

test("Tareas: el título abre la ficha (o el formulario en el móvil) en lista, tabla y tablero; también en Hoy y Proyecto", () => {
  const app = src("app.tsx");
  const views = src("task-views.tsx");
  const line = between(app, "function TaskLine(", "function TodayScreen(");
  assert.match(line, /onEdit/);
  assert.match(line, /href=\{`#\/nota\/\$\{enc\(t\.path\)\}`\}/, "el enlace a la nota sigue siendo el destino sin JavaScript");
  const tasks = between(app, "function TasksView(", "// ───────────────────────────── Notas");
  assert.match(tasks, /<TaskLine[^>]*onEdit=/);
  assert.match(tasks, /<TaskTable[^>]*onEdit=/);
  assert.match(tasks, /<TaskBoard[^>]*onEdit=/);
  assert.equal((views.match(/editClick\(onEdit, t\.path\)/g) ?? []).length, 2, "tabla y tablero");
  const rest = app.replace(tasks, "");
  const elsewhere = rest.match(/<TaskLine[^>]*onEdit=\{[^}]*\}/g) ?? [];
  assert.equal(elsewhere.length, 2, "Hoy y Proyecto");
  for (const line of elsewhere) assert.match(line, /onEdit=\{openItem\}/, "abren la ficha");
  assert.match(app, /const openItem = mobile \|\| !wide \? undefined : setItem;/, "el móvil no tiene ficha lateral: sigue con el enlace a la nota");
  assert.match(tasks, /const edit = openItem \?\? \(\(path: string\) => setForm\(\{ path \}\)\);/, "y en Tareas, con su formulario");
});

test("formulario: diálogo nativo modal, solo lo cambiado, sin cola sin conexión", () => {
  const form = src("task-form.tsx");
  assert.match(form, /showModal\(\)/);
  assert.match(form, /onCancel=/);
  assert.match(form, /\/api\/task\/create/);
  assert.match(form, /\/api\/task\/update/);
  assert.doesNotMatch(form, /offline|setTaskStatus|\/api\/capture/);
  assert.match(form, /import "\.\/task-form\.css"/);
});
