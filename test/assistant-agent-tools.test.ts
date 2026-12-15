import { test } from "node:test";
import assert from "node:assert/strict";
import { Kioku } from "../src/core/kioku.ts";
import { AssistantTools } from "../src/assistant/tools.ts";
import { SessionRegistry } from "../src/assistant/session.ts";
import { UndoStore } from "../src/assistant/undo.ts";
import { tmpVault } from "./helpers.ts";

async function setup() {
  const { root, cleanup } = tmpVault();
  const j = await Kioku.open({ root });
  const undo = new UndoStore(j);
  const tools = new AssistantTools(j, undo);
  const s = new SessionRegistry().open();
  const call = async (name: string, args: unknown = {}) => {
    const r = await tools.call(s, name, args);
    return { ...r, json: r.isError ? null : JSON.parse(r.text) };
  };
  return { j, undo, s, call, done: () => { j.close(); cleanup(); } };
}

test("agente: create_database con la plantilla biblia deja la base con sus 66 libros en una llamada, y se deshace entera", async () => {
  const t = await setup();
  try {
    const r = await t.call("create_database", { name: "Lectura de la Biblia", template: "biblia" });
    assert.ok(r.json.undoId, r.text);
    assert.equal(r.json.rows, 66);
    assert.equal((await t.j.proposals.list("pending")).length, 0);
    await t.undo.undoSession(t.s.id);
    assert.equal(t.j.index.listNotes({ prefix: "Biblia/", limit: 5 }).length, 0);
    assert.equal(t.j.index.getNote(r.json.path), null);
  } finally { t.done(); }
});

test("agente: create_database propia con propiedades, tablero y filas", async () => {
  const t = await setup();
  try {
    const r = await t.call("create_database", {
      name: "Películas", folder: "Cine",
      properties: { Estado: { type: "select", options: ["Pendiente", "Vista"] }, Año: "number" },
      board_by: "Estado",
      rows: [{ title: "Dune", props: { Estado: "Vista", Año: 2021 } }, { title: "Alien", props: { Estado: "Pendiente", Año: 1979 } }],
    });
    assert.ok(r.json.undoId, r.text);
    assert.deepEqual(r.json.warnings, []);
    const q = t.j.queryDatabase(r.json.path);
    assert.equal(q.rows.length, 2);
    assert.ok(t.j.vault.exists("Cine/Dune.md"));
    assert.ok(q.database.views.some((v) => v.kind === "board" && v.group === "Estado"));
    const bad = await t.call("create_database", { name: "X", properties: { Estado: { type: "raro" } } });
    assert.equal(bad.isError, true);
  } finally { t.done(); }
});

test("agente: create_rows y update_notes trabajan en bloque con un solo Deshacer", async () => {
  const t = await setup();
  try {
    const db = await t.j.createDatabase({ name: "Libros", template: "libros" });
    const rows = Array.from({ length: 30 }, (_, i) => ({ title: `Libro ${i}`, props: { Estado: "Quiero leer" } }));
    const r = await t.call("create_rows", { database: db.path, rows });
    assert.equal(r.json.created, 30, r.text);
    const paths = t.j.queryDatabase(db.path).rows.map((x) => x.path);
    const u = await t.call("update_notes", { changes: paths.map((path) => ({ path, props: { Estado: "Leído" } })) });
    assert.equal(u.json.updated, 30, u.text);
    assert.ok(t.j.queryDatabase(db.path).rows.every((x) => x.cells.Estado === "Leído"));
    assert.equal((await t.undo.list(10)).filter((a) => a.sessionId === t.s.id).length, 2, "dos acciones: una por llamada");
    await t.undo.undoSession(t.s.id);
    assert.equal(t.j.queryDatabase(db.path).rows.length, 0);
    const big = await t.call("create_rows", { database: db.path, rows: Array.from({ length: 201 }, (_, i) => ({ title: `B${i}` })) });
    assert.equal(big.isError, true);
  } finally { t.done(); }
});

test("agente: edit_note reescribe el cuerpo conservando las propiedades; replace_in_note cambia un fragmento exacto", async () => {
  const t = await setup();
  try {
    const n = await t.j.createNote({ title: "Plan", body: "uno\ndos\ndos\n", fm: { tags: ["x"] } });
    const e = await t.call("edit_note", { path: n.path, body: "# Plan\n\nlimpio\n" });
    assert.ok(e.json.undoId, e.text);
    let text = (await t.j.readNote(n.path)).text;
    assert.match(text, /tags:/);
    assert.match(text, /limpio/);
    assert.doesNotMatch(text, /dos/);
    const miss = await t.call("replace_in_note", { path: n.path, find: "no está", replace: "x" });
    assert.equal(miss.isError, true);
    const ok = await t.call("replace_in_note", { path: n.path, find: "limpio", replace: "ordenado" });
    assert.ok(ok.json.undoId, ok.text);
    text = (await t.j.readNote(n.path)).text;
    assert.match(text, /ordenado/);
    await t.undo.undoSession(t.s.id);
    assert.match((await t.j.readNote(n.path)).text, /dos\ndos/);
  } finally { t.done(); }
});

test("agente: move_note renombra y mueve actualizando enlaces; Deshacer lo devuelve todo", async () => {
  const t = await setup();
  try {
    const a = await t.j.createNote({ title: "Recetas" , body: "x\n" });
    const b = await t.j.createNote({ title: "Índice", body: "ver [[Recetas]]\n" });
    const r = await t.call("move_note", { path: a.path, title: "Cocina", folder: "Hogar" });
    assert.equal(r.json.path, "Hogar/Cocina.md", r.text);
    assert.match((await t.j.readNote(b.path)).text, /\[\[Cocina\]\]/);
    await t.undo.undoSession(t.s.id);
    assert.ok(t.j.vault.exists(a.path));
    assert.ok(!t.j.vault.exists("Hogar/Cocina.md"));
    assert.match((await t.j.readNote(b.path)).text, /\[\[Recetas\]\]/);
  } finally { t.done(); }
});

test("agente: create_project crea el proyecto con su objetivo", async () => {
  const t = await setup();
  try {
    const r = await t.call("create_project", { title: "Mudanza", goal: "Cambiar de piso antes de junio." });
    assert.ok(r.json.undoId, r.text);
    const n = t.j.index.getNote(r.json.path)!;
    assert.equal(n.type, "project");
    assert.match((await t.j.readNote(r.json.path)).text, /## Objetivo\nCambiar de piso/);
  } finally { t.done(); }
});

test("agente: delete_notes nunca borra, solo propone", async () => {
  const t = await setup();
  try {
    const n = await t.j.createNote({ title: "Vieja", body: "x\n" });
    const r = await t.call("delete_notes", { paths: [n.path], reason: "duplicada" });
    assert.equal(r.json.status, "pending", r.text);
    assert.ok(t.j.vault.exists(n.path));
    const p = await t.j.proposals.list("pending");
    assert.equal(p[0].ops[0].op, "trash");
  } finally { t.done(); }
});

test("agente: deshacer un trabajo no pisa nada si el usuario editó una nota después", async () => {
  const t = await setup();
  try {
    const n = await t.j.createNote({ title: "Mía", body: "x\n" });
    await t.call("append_to_note", { path: n.path, text: "de Kio" });
    await t.call("create_note", { title: "Otra" });
    const cur = await t.j.vault.read(n.path);
    await t.j.saveNote(n.path, cur.text + "\nmío\n", cur.hash);
    await assert.rejects(() => t.undo.undoSession(t.s.id), /cambió/);
    assert.ok(t.j.vault.exists("Notas/Otra.md"), "no se deshizo nada a medias");
  } finally { t.done(); }
});

async function setupExcluded(exclude: string[]) {
  const { root, cleanup } = tmpVault();
  const j = await Kioku.open({ root });
  const tools = new AssistantTools(j, new UndoStore(j), { exclude });
  const s = new SessionRegistry().open();
  const call = async (name: string, args: unknown = {}) => { const r = await tools.call(s, name, args); return { ...r, json: r.isError ? null : JSON.parse(r.text) }; };
  return { j, call, done: () => { j.close(); cleanup(); } };
}

test("revisión: create_database no escribe en carpetas excluidas (ni la base propia ni las plantillas)", async () => {
  const t = await setupExcluded(["Privado/", "Biblia/"]);
  try {
    assert.equal((await t.call("create_database", { name: "Privado" })).isError, true);
    assert.equal((await t.call("create_database", { name: "Otra", folder: "Privado/Cosas" })).isError, true);
    assert.equal((await t.call("create_database", { name: "Lectura", template: "biblia" })).isError, true);
    assert.equal(t.j.index.listNotes({ prefix: "Biblia/", limit: 1 }).length, 0);
    assert.equal(t.j.index.listNotes({ prefix: "Privado/", limit: 1 }).length, 0);
  } finally { t.done(); }
});

test("revisión: move_note no reescribe enlaces de notas en carpetas excluidas; edit_note sin body no vacía la nota", async () => {
  const t = await setupExcluded(["Privado/"]);
  try {
    const a = await t.j.createNote({ title: "Recetas", body: "x\n" });
    await t.j.createNote({ title: "Diario", folder: "Privado", body: "ver [[Recetas]]\n" });
    assert.equal((await t.call("move_note", { path: a.path, title: "Cocina" })).isError, true);
    assert.match((await t.j.readNote("Privado/Diario.md")).text, /\[\[Recetas\]\]/);
    assert.equal((await t.call("edit_note", { path: a.path })).isError, true);
    assert.match((await t.j.readNote(a.path)).text, /x/);
    assert.ok(!(await t.call("remember", { text: "algo" })).isError, "Kio/ no está excluida");
  } finally { t.done(); }
});

test("prueba real: convert_capture puede meter la tarea en un proyecto", async () => {
  const t = await setup();
  try {
    await t.j.createProject("Mudanza");
    const cap = await t.j.capture("Llamar al casero");
    const r = await t.call("convert_capture", { path: cap.path, kind: "task", title: "Llamar al casero", project: "Mudanza" });
    assert.ok(r.json.undoId, r.text);
    assert.equal(t.j.index.getNote(r.json.path)!.fm.project, "[[Mudanza]]");
  } finally { t.done(); }
});

test("mayúsculas: renombrar solo la caja funciona y Deshacer todo recupera la nota con su nombre y texto", async () => {
  const t = await setup();
  try {
    const a = await t.j.createNote({ title: "GÉNESIS", folder: "Biblia", body: "apuntes míos\n" });
    const r = await t.call("move_note", { path: a.path, title: "Génesis" });
    assert.equal(r.json?.path, "Biblia/Génesis.md", r.text);
    assert.deepEqual((await t.j.vault.listMarkdown()).map((f) => f.path.normalize("NFC")), ["Biblia/Génesis.md"]);
    assert.equal(t.j.index.listNotes({ prefix: "Biblia/", limit: 9 }).length, 1);
    await t.undo.undoSession(t.s.id);
    assert.deepEqual((await t.j.vault.listMarkdown()).map((f) => f.path.normalize("NFC")), ["Biblia/GÉNESIS.md"]);
    assert.match((await t.j.readNote(a.path)).text, /apuntes míos/);
    assert.deepEqual(t.j.index.listNotes({ prefix: "Biblia/", limit: 9 }).map((n) => n.path), [a.path]);
  } finally { t.done(); }
});

test("move_notes: muchas a la vez, con un solo Deshacer; un choque no pisa nada y se informa", async () => {
  const t = await setup();
  try {
    const a = await t.j.createNote({ title: "libro éxodo", folder: "Biblia", body: "uno, ver [[RUT]]\n" });
    const b = await t.j.createNote({ title: "RUT", folder: "Biblia", body: "dos, ver [[libro éxodo]]\n" });
    const d = await t.j.createNote({ title: "Job (biblia)", folder: "Biblia", body: "tres\n" });
    await t.j.createNote({ title: "Job", folder: "Biblia", body: "ya estaba\n" });
    const r = await t.call("move_notes", { moves: [{ path: a.path, title: "Éxodo" }, { path: b.path, title: "Rut" }, { path: d.path, title: "Job" }] });
    assert.equal(r.json?.moved, 2, r.text);
    assert.equal(r.json.failed.length, 1);
    assert.equal(r.json.failed[0].path, d.path);
    assert.match((await t.j.readNote("Biblia/Job.md")).text, /ya estaba/);
    assert.match((await t.j.readNote("Biblia/Éxodo.md")).text, /\[\[Rut\]\]/);
    assert.match((await t.j.readNote("Biblia/Rut.md")).text, /\[\[Éxodo\]\]/);
    assert.equal((await t.undo.list()).length, 1);
    await t.undo.undoSession(t.s.id);
    assert.match((await t.j.readNote(a.path)).text, /uno, ver \[\[RUT\]\]/);
    assert.match((await t.j.readNote(b.path)).text, /dos, ver \[\[libro éxodo\]\]/);
    assert.equal(t.j.index.listNotes({ prefix: "Biblia/", limit: 9 }).length, 4);
  } finally { t.done(); }
});

test("edit_database: añade una columna y ordena la vista sin pedir permiso, y se deshace", async () => {
  const t = await setup();
  try {
    const db = await t.call("create_database", { name: "Biblia", folder: "Libros", properties: { Testamento: "text" }, rows: [{ title: "Éxodo", props: { Testamento: "AT" } }, { title: "Génesis", props: { Testamento: "AT" } }] });
    await t.call("update_notes", { changes: [{ path: "Libros/Éxodo.md", props: { Orden: 2 } }, { path: "Libros/Génesis.md", props: { Orden: 1 } }] });
    const before = (await t.j.readNote(db.json.path)).text;
    const r = await t.call("edit_database", { database: db.json.path, properties: { Orden: "number" }, view: { name: "Tabla", sort: [{ prop: "Orden", dir: "asc" }] } });
    assert.ok(r.json?.undoId, r.text);
    assert.equal((await t.j.proposals.list("pending")).length, 0);
    const q = t.j.queryDatabase(db.json.path);
    assert.deepEqual(q.rows.map((x) => x.title), ["Génesis", "Éxodo"]);
    assert.deepEqual(q.database.views[0].columns, ["title", "Testamento"], "conserva las columnas que ya tenía la vista");
    assert.equal((await t.call("edit_database", { database: db.json.path, view: { name: "Tabla", sort: [{ prop: "Orden", dir: "raro" }] } })).isError, true);
    assert.equal((await t.call("edit_database", { database: db.json.path })).isError, true);
    assert.equal((await t.call("edit_database", { database: "Libros/Éxodo.md", properties: { X: "text" } })).isError, true);
    await t.undo.undo(r.json.undoId);
    assert.equal((await t.j.readNote(db.json.path)).text, before);
  } finally { t.done(); }
});
