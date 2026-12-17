import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const src = (name: string) => readFileSync(new URL(`../web/src/${name}`, import.meta.url), "utf8");

test("prioridades existentes se muestran con nombres en lista, tabla y tablero", async () => {
  const { priorityLabel } = await import("../web/src/priority.ts");
  assert.deepEqual([1, 2, 3, null].map(priorityLabel), ["Alta", "Media", "Baja", ""]);
  for (const file of ["app.tsx", "task-views.tsx"]) {
    const text = src(file);
    assert.match(text, /priorityLabel\(t\.priority\)/);
    assert.doesNotMatch(text, /p\{t\.priority\}|`p\$\{t\.priority\}`/);
  }
});

test("la prioridad se consulta por nombre, sin selector de edición", () => {
  const views = src("note-view.tsx") + src("item-panel.tsx");
  assert.match(views, /priorityLabel\(/);
  assert.doesNotMatch(views, /<PrioritySelector|setProp\(\{ priority:/);
});

test("el orden de tareas conserva la prioridad numérica", () => {
  assert.match(src("task-groups.ts"), /\(a\.priority \?\? 9\) - \(b\.priority \?\? 9\)/);
  assert.match(src("task-views.tsx"), /\(a\.priority \?\? 9\) - \(b\.priority \?\? 9\)/);
});
