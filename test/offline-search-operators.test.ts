// JARV-52: la búsqueda sin conexión comparte el análisis de operadores y mantiene la privacidad de la réplica.
import { test } from "node:test";
import assert from "node:assert/strict";
import { searchNotes, facetsNotes } from "../web/src/offline/search.ts";
import type { StoredNote } from "../web/src/offline/store.ts";

const FM = (extra: string) => `---\nid: X\ntype: note\n${extra}---\n`;
const notes: StoredNote[] = [
  { path: "Recursos/Lectura Noviembre.md", mtime: Date.parse("2026-11-10T10:00:00"), hash: "1", text: FM("tags: [lectura]\ncreated: 2026-11-10T09:00:00.000Z\n") + "# Lectura Noviembre\nUn capítulo sobre el huerto.\n" },
  { path: "Recursos/Lectura Octubre.md", mtime: Date.parse("2026-12-20T10:00:00"), hash: "2", text: FM("tags: [lectura]\ncreated: 2026-10-10T09:00:00.000Z\n") + "# Lectura Octubre\ncapítulo antiguo.\n" },
  { path: "Recursos/Sin etiqueta.md", mtime: Date.parse("2026-11-15T10:00:00"), hash: "3", text: FM("created: 2026-11-15T09:00:00.000Z\n") + "# Sin etiqueta\ncapítulo sin etiqueta.\n" },
  { path: "Tareas/Leer capítulo.md", mtime: Date.parse("2026-11-06T10:00:00"), hash: "4", text: `---\ntype: task\nstatus: todo\ntags: [lectura]\ncreated: 2026-11-06T09:00:00.000Z\n---\n# Leer capítulo\ncapítulo pendiente.\n` },
  { path: "Notas/Url.md", mtime: Date.parse("2026-11-13T10:00:00"), hash: "5", text: FM("created: 2026-11-13T09:00:00.000Z\n") + "# Url\nhttps://ejemplo.com/ruta a las 10:30\n" },
];

test("offline: tag:, después:, path:, is:tarea y frase exacta", () => {
  const paths = (q: string) => searchNotes(notes, q, 20).map((h) => h.path).sort();
  assert.deepEqual(paths('tag:lectura después:2026-11 "capítulo"'), [
    "Recursos/Lectura Noviembre.md", "Tareas/Leer capítulo.md",
  ]);
  assert.deepEqual(paths("tag:lectura antes:2026-11"), ["Recursos/Lectura Octubre.md"]);
  assert.deepEqual(paths("tag:lectura despues:2026-11"), ["Recursos/Lectura Noviembre.md", "Tareas/Leer capítulo.md"]);
  assert.deepEqual(paths("is:tarea"), ["Tareas/Leer capítulo.md"]);
  assert.deepEqual(paths('path:Recursos "capítulo antiguo"'), ["Recursos/Lectura Octubre.md"]);
  assert.deepEqual(paths('"capítulo sobre el huerto"'), ["Recursos/Lectura Noviembre.md"]);
  assert.deepEqual(paths("https://ejemplo.com/ruta"), ["Notas/Url.md"]);
  assert.deepEqual(paths("10:30"), ["Notas/Url.md"]);
  assert.doesNotThrow(() => searchNotes(notes, "tag:", 10));
  assert.ok(searchNotes(notes, "tag: capítulo", 20).some((h) => h.path === "Recursos/Sin etiqueta.md"));
});

test("offline: facets de la réplica visible", () => {
  const f = facetsNotes(notes);
  assert.equal(f.tags.find((t) => t.value === "lectura")?.count, 3);
  assert.equal(f.folders.find((x) => x.value === "Recursos")?.count, 3);
  assert.equal(f.folders.find((x) => x.value === "Tareas")?.count, 1);
});
