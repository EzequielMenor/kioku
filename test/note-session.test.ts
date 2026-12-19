import { test } from "node:test";
import assert from "node:assert/strict";
import { EMPTY_SESSION, clampCursor, forget, move, recall, remember } from "../web/src/note-session.ts";

test("nota en edición: al salir se recuerda con su cursor y al volver sigue en edición", () => {
  let s = remember(EMPTY_SESSION, "Notas/Plan.md", { anchor: 120, head: 120 });
  assert.deepEqual(recall(s, "Notas/Plan.md"), { anchor: 120, head: 120 });
  assert.equal(recall(s, "Notas/Otra.md"), null, "otra nota abre en lectura, como siempre");
  s = forget(s, "Notas/Plan.md");
  assert.equal(recall(s, "Notas/Plan.md"), null, "pasar a lectura la olvida");
});

test("nota en edición: sigue al renombrarla y la lista no crece sin límite", () => {
  let s = remember(EMPTY_SESSION, "Notas/Sin título.md", { anchor: 3, head: 9 });
  s = move(s, "Notas/Sin título.md", "Notas/Plan.md");
  assert.equal(recall(s, "Notas/Sin título.md"), null);
  assert.deepEqual(recall(s, "Notas/Plan.md"), { anchor: 3, head: 9 });
  for (let i = 0; i < 40; i++) s = remember(s, `Notas/n${i}.md`, { anchor: 0, head: 0 });
  assert.equal(recall(s, "Notas/Plan.md"), null, "las más antiguas se olvidan");
  assert.ok(recall(s, "Notas/n39.md"));
  assert.ok(Object.keys(s).length <= 20);
});

test("cursor: si el texto cambió por fuera y es más corto, el cursor se ajusta en vez de romper", () => {
  assert.deepEqual(clampCursor({ anchor: 500, head: 480 }, 100), { anchor: 100, head: 100 });
  assert.deepEqual(clampCursor({ anchor: 5, head: 9 }, 100), { anchor: 5, head: 9 });
  assert.deepEqual(clampCursor({ anchor: -3, head: Number.NaN }, 100), { anchor: 0, head: 0 });
});
