import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Kioku } from "../src/core/kioku.ts";
import { startServer } from "../src/server/server.ts";
import { loadOrCreateMobileKey } from "../src/server/key.ts";
import { AssistantTools } from "../src/assistant/tools.ts";
import { SessionRegistry } from "../src/assistant/session.ts";
import { UndoStore } from "../src/assistant/undo.ts";
import { HermesEngine, soulText } from "../src/assistant/engine.ts";
import { NativeEngine } from "../src/assistant/native-engine.ts";
import { classifyWriteRequest, confirmationIntent, confirmationRest, describeOps, extractChoices, isConcreteSmallOrder, looksLikeChoiceOrRevision, planDeadlines, stagedPreviewText } from "../src/assistant/confirmation.ts";
import type { AssistantEngine } from "../src/assistant/engine.ts";
import { tmpVault } from "./helpers.ts";

/* ───────── reglas puras ───────── */

test("puerta de escritura: exploratorio, lote, varias secciones, preguntas y encargos no reconocidos piden confirmación; orden pequeña y captura no", () => {
  for (const m of [
    "ayúdame a organizar la lectura de la Biblia, la preparación de la reunión, la Atalaya y el estudio personal",
    "ordéname todas estas notas",
    "organiza mis notas y tareas para la semana que viene",
    "deja todo listo para la semana que viene",
    "arregla lo que se quedó pendiente en las notas, la agenda y las tareas",
    "prepara un horario para estudiar",
    "prepara la mudanza en tareas",
    "crea siete notas",
    "no sé cuándo, organízalo por mí",
    // Preguntas de acción: nunca escritura directa, pero pueden acabar en borrador.
    "¿Puedes crear una tarea para llamar al dentista mañana?",
    "¿Me ayudas a organizar mis tareas?",
    // Peticiones que no coinciden con ninguna frase prevista: confirmación por defecto.
    "mejora la redacción de mis apuntes",
    "borra todo",
    "haz algo",
    "otra",
    "martes y jueves de 19 a 20:30",
    "ayúdame a organizar mis tareas",
  ]) assert.equal(classifyWriteRequest(m).mode, "confirm", m);
  for (const m of [
    "¿Qué tareas tengo pendientes?",
    "¿Qué hice hoy?",
    "qué tengo mañana",
    "¿Cuántas notas tengo?",
    "¿Puedes buscar notas sobre el pan?",
    "cuéntame algo",
  ]) assert.equal(classifyWriteRequest(m).mode, "readonly", m);
  for (const m of [
    "crea una tarea para llamar al dentista mañana",
    "apunta cita con el dentista el viernes a las 10",
    "añade al final de la nota del pan que hay que comprar sal",
    "mueve la revisión del coche a las 12",
    "cancela la reunión de vecinos",
    "renombra la nota Receta de la abuela a Arroz con leche",
    "he leído Juan 3",
    "hoy he hecho ejercicio y he meditado",
    "organiza la bandeja",
    "ordena la vista de la base de libros por autor",
    "créame una base para gastos del mes con columnas concepto, importe y categoría",
    "Corrige la preferencia compartida: prefiere el té rojo",
    "Olvida la preferencia compartida de respuestas breves",
  ]) assert.equal(classifyWriteRequest(m).mode, "direct", m);
  assert.equal(classifyWriteRequest("cuéntame algo", { capture: true }).mode, "direct");
  assert.equal(classifyWriteRequest("¿Qué tareas tengo pendientes?", { capture: true }).mode, "direct", "la captura rápida sigue directa");
  assert.equal(isConcreteSmallOrder("crea una tarea para llamar al dentista mañana"), true);
  assert.equal(isConcreteSmallOrder("martes y jueves de 19 a 20:30"), false);
  assert.equal(isConcreteSmallOrder("haz algo"), false);
  assert.equal(isConcreteSmallOrder("¿Puedes crear una tarea?"), false);
  assert.equal(isConcreteSmallOrder("¿Qué tareas tengo pendientes?"), false);
});

test("confirmación: distinguir aplicar, descartar, elegir una opción y ajustar", () => {
  for (const m of ["aplícalo", "sí, aplícalo", "Aplica estos cambios", "Aplicar estos cambios", "adelante", "hazlo", "confirmo", "aplícalo por favor"]) {
    assert.equal(confirmationIntent(m), "apply", m);
  }
  for (const m of ["descartarlo", "no", "cancela el borrador", "recházalo"]) assert.equal(confirmationIntent(m), "reject", m);
  for (const m of ["Opción B", "2", "Opción 2: Noche", "mejor por la tarde", "cambia la hora a las 20:00", "¿por qué esa opción?"]) {
    assert.equal(confirmationIntent(m), null, m);
    assert.equal(looksLikeChoiceOrRevision(m), m === "¿por qué esa opción?" ? false : true, m);
  }
});

test("confirmación: un «sí» a secas solo aplica si lo último que dijo Kio era el borrador", () => {
  const draft = stagedPreviewText([{ op: "create", path: "Notas/X.md", text: "x" }]);
  for (const m of ["sí", "Si", "vale", "ok, perfecto", "sí, por favor"]) {
    assert.equal(confirmationIntent(m, draft), "apply", m);
    assert.equal(confirmationIntent(m, "¿Quieres que te lo explique?"), null, m);
  }
  assert.equal(confirmationIntent("sí, pero a las ocho", draft), null);
});

test("confirmación con algo más: separa el resto y no aplica si corrige el borrador", () => {
  for (const [m, rest] of [
    ["Si aplícalo y no hoy no tengo nada solo quiero si las perlas lo de nuestra vida Cristiana y el libro", "no hoy no tengo nada solo quiero si las perlas lo de nuestra vida Cristiana y el libro"],
    ["Sí, aplícalo. ¿Qué tengo mañana?", "¿Qué tengo mañana?"],
    ["adelante, y crea una tarea para llamar al dentista mañana", "crea una tarea para llamar al dentista mañana"],
  ]) assert.equal(confirmationRest(m), rest, m);
  for (const m of [
    "aplícalo", "sí", "no, aplícalo mañana", "¿lo aplico y ya?",
    "aplícalo, pero cambia la hora a las 20:00", "aplícalo y quita el del domingo", "aplícalo, solo el martes", "hazlo, a las 8",
    "aplícalo y el del domingo no", "hazlo con menos horas", "aplícalo, mejor por la tarde", "aplícalo. No, espera", "guárdalo en Proyectos",
  ]) assert.equal(confirmationRest(m), null, m);
});

test("opciones: extrae 2–3 alternativas numeradas de la lista «Opciones:» y conserva el texto original", () => {
  const text = "Elige cómo estudiarlo:\n\nOpciones:\n1. **Mañana** — 30 min al empezar el día.\n2. **Noche** — 45 min antes de dormir.\n3. **Fin de semana** — dos sesiones largas.\n\nPuedes responder con el número o con tus palabras.";
  const choices = extractChoices(text);
  assert.deepEqual(choices, [
    { number: 1, label: "Mañana — 30 min al empezar el día." },
    { number: 2, label: "Noche — 45 min antes de dormir." },
    { number: 3, label: "Fin de semana — dos sesiones largas." },
  ]);
  assert.match(text, /1\. \*\*Mañana\*\*/u, "el texto original sigue siendo legible sin botones");
  assert.deepEqual(extractChoices("Solo una lista:\n\n1. uno\n2. dos"), [], "sin la línea Opciones: no inventa botones");
  assert.deepEqual(extractChoices("Opciones:\n1. solo una"), []);
});

test("meta a varios meses: crear un plan o enunciar una meta pide confirmación; la pregunta por la meta sigue siendo solo lectura", () => {
  for (const m of [
    "Crea un plan a seis meses para aprender piano",
    "Crea un plan de entrenamiento para una meta a seis meses",
    "Crea un horario de estudio de aquí a seis meses",
    "Tengo una meta a seis meses: aprender piano",
    "Tengo una meta a seis meses: quiero correr una maratón",
    "Tengo que alcanzar mi objetivo en seis meses",
  ]) assert.equal(classifyWriteRequest(m).mode, "confirm", m);
  assert.equal(classifyWriteRequest("¿Cuál es mi meta?").mode, "readonly");
  assert.equal(classifyWriteRequest("crea una tarea para llamar al dentista mañana").mode, "direct", "la orden pequeña sigue directa");
});

test("borrador: describe las operaciones de forma exacta y con valores anteriores → nuevos", () => {
  const preview = stagedPreviewText([
    { op: "create", path: "Tareas/Llamar.md", text: "---\ntype: task\n---\n# Llamar\n" },
    { op: "setProp", path: "Tareas/Una.md", before: "h", props: { due: "2026-12-21", priority: 1 } },
    { op: "move", from: "Notas/B.md", to: "Notas/B ordenada.md", before: "h" },
    { op: "trash", path: "Notas/Vieja.md", before: "h" },
  ], (p) => p === "Tareas/Una.md" ? { due: "2026-12-20", priority: 2 } : undefined);
  assert.match(preview, /Borrador pendiente de tu aprobación/u);
  assert.match(preview, /Crear «Tareas\/Llamar\.md»/u);
  assert.match(preview, /due: «2026-12-20» → «2026-12-21»/u);
  assert.match(preview, /priority: 2 → 1/u);
  assert.match(preview, /Mover «Notas\/B\.md» → «Notas\/B ordenada\.md»/u);
  assert.match(preview, /papelera «Notas\/Vieja\.md»/u);
  assert.equal(describeOps([{ op: "create", path: "Notas/X.md", text: "x" }])[0], "Crear «Notas/X.md»: x");
});

test("plazos del plan: solo cuentan las fechas indicadas como límite, no las de inicio, las negadas ni la disponibilidad", () => {
  const due = (...messages: string[]) => planDeadlines(["Prepara un plan para mi meta", ...messages], "2026-12-22");
  for (const m of [
    "empiezo el 1 de marzo",
    "no vence el 15 de junio",
    "quiero empezar antes del 1 de marzo",
    "la fecha límite no es el 15 de junio",
    "el 15 de junio no es la fecha límite",
    "estoy de vacaciones hasta el 15 de junio",
    "a largo plazo, el 1 de marzo viajo",
    "puedo martes y jueves",
    "en junio",
  ]) assert.deepEqual(due(m), [], m);
  for (const m of [
    "fecha límite el 15 de junio",
    "la fecha límite del curso es el lunes 15 de junio",
    "vence el 15/6",
    "antes del 15 de junio",
    "para el 15 de junio",
    "tengo hasta el 15 de junio",
    "no más tarde del 15 de junio",
    "el 15 de junio como muy tarde",
    "empiezo el 1 de marzo y la fecha límite es el 15 de junio",
    "fecha límite el 15 de junio, empiezo el 1 de marzo",
    "No tengo experiencia\nFecha límite: 15 de junio",
  ]) assert.deepEqual(due(m), ["06-15"], m);
  assert.deepEqual(due("vence el 2027-06-15"), ["2027-06-15"]);
  assert.deepEqual(due("para el viernes"), ["2026-12-25"]);
  assert.deepEqual(due("fecha límite pasado mañana"), ["2026-12-24"]);
  assert.deepEqual(due("fecha límite el 15 de junio", "al final no vence el 15 de junio"), [], "negarla después la retira");
  assert.equal(planDeadlines(["crea una tarea para el viernes"], "2026-12-22"), undefined, "fuera de un plan no restringe");
});

test("borrador: muestra el vencimiento al crear y al modificar el contenido, también si cambia o se quita", () => {
  const text = (due?: string) => `---\ntype: task\n${due ? `due: ${due}\n` : ""}---\n# Entrega\n`;
  const update = (due: string | undefined, before?: string) =>
    describeOps([{ op: "update", path: "Tareas/E.md", before: "h", text: text(due) }], () => (before ? { due: before } : {}))[0];
  assert.equal(describeOps([{ op: "create", path: "Tareas/E.md", text: text("2027-06-15") }])[0], "Crear «Tareas/E.md» (vencimiento: «2027-06-15»): Entrega");
  assert.match(update("2027-06-15"), /\(vencimiento: «2027-06-15»\)$/u);
  assert.match(update("2027-06-15", "2027-06-01"), /«2027-06-01» → «2027-06-15»/u);
  assert.match(update(undefined, "2027-06-01"), /«2027-06-01» → \(quitar\)/u);
  assert.doesNotMatch(update(undefined), /vencimiento/u);
});

/* ───────── planificadores de operaciones (bases, mover) ───────── */

async function toolSetup() {
  const { root, cleanup } = tmpVault();
  const j = await Kioku.open({ root });
  const undo = new UndoStore(j);
  const tools = new AssistantTools(j, undo);
  const s = new SessionRegistry().open();
  s.conversation = "c-plan";
  s.writeMode = "confirm";
  const call = async (name: string, args: unknown = {}) => {
    const r = await tools.call(s, name, args);
    return { ...r, json: r.isError ? null : JSON.parse(r.text) };
  };
  return { j, undo, tools, s, call, done: () => { j.close(); cleanup(); } };
}

test("borrador: create_database se prepara sin escribir y al confirmar crea la base y sus filas; Deshacer lo quita todo", async () => {
  const t = await toolSetup();
  try {
    const r = await t.call("create_database", {
      name: "Gastos", template: "vacía", folder: "Casa",
      properties: { Concepto: "text", Importe: "number", Categoría: { type: "select", options: ["Casa", "Ocio"] } },
      board_by: "Categoría", rows: [{ title: "Pan", props: { Concepto: "Comida", Importe: 2, Categoría: "Casa" } }],
    });
    assert.ok(!r.isError, r.text);
    assert.equal(r.json.staged, true);
    assert.equal(t.j.vault.exists("Bases/Gastos.md"), false, "nada se escribe antes de confirmar");
    assert.equal(t.j.vault.exists("Casa/Pan.md"), false);
    const pending = await t.j.proposals.list("pending");
    assert.equal(pending.length, 1);
    assert.match(pending[0].conversation ?? "", /^c-plan$/);
    await t.j.applyProposal(pending[0].id, { sessionId: t.s.id });
    assert.equal(t.j.vault.exists("Bases/Gastos.md"), true);
    assert.equal(t.j.vault.exists("Casa/Pan.md"), true);
    const q = t.j.queryDatabase("Bases/Gastos.md");
    assert.equal(q.rows.length, 1);
    assert.ok(q.database.views.some((v) => v.kind === "board" && v.group === "Categoría"));
    await t.undo.undoSession(t.s.id);
    assert.equal(t.j.vault.exists("Bases/Gastos.md"), false);
    assert.equal(t.j.vault.exists("Casa/Pan.md"), false);
  } finally { t.done(); }
});

test("borrador: move_notes se prepara con enlaces entrantes y al confirmar mueve y actualiza; conflicto no aplica nada", async () => {
  const t = await toolSetup();
  try {
    const a = await t.j.createNote({ title: "B nota", body: "contenido\n" });
    await t.j.createNote({ title: "A nota", body: "otra\n" });
    await t.j.createNote({ title: "Índice", body: "ver [[B nota]] y [[A nota]]\n" });
    const r = await t.call("move_notes", { moves: [{ path: a.path, title: "B ordenada" }, { path: "Notas/A nota.md", title: "A ordenada" }] });
    assert.ok(!r.isError, r.text);
    assert.equal(r.json.staged, true);
    assert.equal(t.j.vault.exists("Notas/B nota.md"), true, "sigue con el nombre original antes de confirmar");
    const p = (await t.j.proposals.list("pending"))[0];
    assert.ok(p.ops.some((o) => o.op === "move" && o.to === "Notas/B ordenada.md"));
    assert.ok(p.ops.some((o) => o.op === "update" && o.path === "Notas/Índice.md"));
    // Si el índice cambia antes de confirmar, no se aplica nada del lote.
    const idx = await t.j.vault.read("Notas/Índice.md");
    await t.j.vault.write("Notas/Índice.md", idx.text + "cambio externo\n", idx.hash);
    await assert.rejects(() => t.j.applyProposal(p.id, { sessionId: t.s.id }), /cambió/u);
    assert.equal(t.j.vault.exists("Notas/B nota.md"), true);
    assert.equal(t.j.vault.exists("Notas/B ordenada.md"), false);
    // Un borrador nuevo (otro turno) con el enlace actualizado ya sí se aplica.
    const s2 = new SessionRegistry().open();
    s2.conversation = "c-plan-2";
    s2.writeMode = "confirm";
    const r2raw = await t.tools.call(s2, "move_notes", { moves: [{ path: a.path, title: "B ordenada" }, { path: "Notas/A nota.md", title: "A ordenada" }] });
    assert.ok(!r2raw.isError, r2raw.text);
    const p2 = (await t.j.proposals.list("pending")).at(-1)!;
    await t.j.applyProposal(p2.id, { sessionId: s2.id });
    assert.equal(t.j.vault.exists("Notas/B ordenada.md"), true);
    assert.equal(t.j.vault.exists("Notas/A ordenada.md"), true);
    assert.match((await t.j.vault.read("Notas/Índice.md")).text, /\[\[B ordenada\]\] y \[\[A ordenada\]\]/u);
    await t.undo.undoSession(s2.id);
    assert.equal(t.j.vault.exists("Notas/B nota.md"), true);
    assert.equal(t.j.vault.exists("Notas/A nota.md"), true);
  } finally { t.done(); }
});

test("borrador: edit_database se prepara y al confirmar cambia esquema y vista; Deshacer lo restaura", async () => {
  const t = await toolSetup();
  try {
    const db = await t.j.createDatabase({ name: "Libros", template: "libros" });
    const r = await t.call("edit_database", { database: db.path, properties: { Nota: { type: "text" }, Año: "number" }, view: { name: "Tabla", sort: [{ prop: "Año", dir: "desc" }] } });
    assert.ok(!r.isError, r.text);
    assert.equal(r.json.staged, true);
    const before = (await t.j.vault.read(db.path)).text;
    assert.doesNotMatch(before, /Año/u);
    const p = (await t.j.proposals.list("pending"))[0];
    await t.j.applyProposal(p.id, { sessionId: t.s.id });
    const q = t.j.queryDatabase(db.path);
    assert.ok(q.database.available.some((c) => c.key === "Año"));
    assert.deepEqual(q.database.views.find((v) => v.name === "Tabla")!.sort, [{ prop: "Año", dir: "desc" }]);
    await t.undo.undoSession(t.s.id);
    assert.equal((await t.j.vault.read(db.path)).text, before);
  } finally { t.done(); }
});

test("borrador: varios cambios sobre la misma nota se acumulan, repetir una llamada no duplica y Deshacer lo quita todo", async () => {
  const t = await toolSetup();
  try {
    const proj = await t.j.createProject("Alfa");
    const original = (await t.j.vault.read(proj.path)).text;
    for (const text of ["Primera", "Segunda", "Segunda"]) assert.equal((await t.call("add_decision", { project: proj.path, text })).json.staged, true);
    assert.equal((await t.call("add_checkpoint", { project: proj.path, text: "Avance" })).json.staged, true);
    assert.equal((await t.call("set_props", { path: proj.path, props: { cliente: "Ana" } })).json.staged, true);
    assert.equal((await t.call("append_to_note", { path: proj.path, text: "Al final" })).json.staged, true);
    assert.equal((await t.j.vault.read(proj.path)).text, original, "nada se escribe antes de confirmar");
    const p = (await t.j.proposals.list("pending"))[0];
    assert.equal(p.ops.length, 1, "una sola operación por nota");
    await t.j.applyProposal(p.id, { sessionId: t.s.id });
    const text = (await t.j.vault.read(proj.path)).text;
    for (const part of [/Primera/g, /Segunda/g, /Avance/g, /cliente: Ana/g, /Al final/g]) assert.equal(text.match(part)?.length, 1, String(part));
    await t.undo.undoSession(t.s.id);
    assert.equal((await t.j.vault.read(proj.path)).text, original);
  } finally { t.done(); }
});

test("borrador: varias decisiones generales crean un solo registro con todas, también al preparar un plan", async () => {
  for (const plan of [false, true]) {
    const t = await toolSetup();
    if (plan) t.s.planDeadlines = [];
    try {
      for (const text of ["Primera", "Segunda"]) assert.equal((await t.call("add_decision", { text })).json?.staged, true);
      const p = (await t.j.proposals.list("pending"))[0];
      assert.deepEqual(p.ops.map((o) => o.op), ["create"]);
      await t.j.applyProposal(p.id, { sessionId: t.s.id });
      assert.match((await t.j.vault.read("Kio/Decisiones.md")).text, /Primera\n- .*Segunda/u);
      await t.undo.undoSession(t.s.id);
      assert.equal(t.j.vault.exists("Kio/Decisiones.md"), false);
    } finally { t.done(); }
  }
});

test("borrador: al acumular texto y propiedades, la vista previa sigue enseñando las propiedades", async () => {
  const t = await toolSetup();
  try {
    const a = (await t.j.createNote({ title: "Con propiedad", body: "Uno.\n" })).path;
    const b = (await t.j.createNote({ title: "Solo texto", body: "Uno.\n" })).path;
    await t.call("set_props", { path: a, props: { cliente: "Ana" } });
    await t.call("append_to_note", { path: a, text: "Dos." });
    await t.call("append_to_note", { path: b, text: "Dos." });
    const p = (await t.j.proposals.list("pending"))[0];
    assert.deepEqual(describeOps(p.ops, (path) => t.j.index.getNote(path)?.fm), [
      `Modificar el contenido de «${a}» (cliente: — → «Ana»)`,
      `Modificar el contenido de «${b}»`,
    ]);
  } finally { t.done(); }
});

test("borrador: hábito, avance y vista de base también se calculan sobre lo ya preparado", async () => {
  const t = await toolSetup();
  try {
    const habits = await t.j.createDatabase({ name: "Hábitos", template: "hábitos" });
    const habit = await t.j.createRow(habits.path, { title: "Meditar" });
    // Un día ya marcado a mano, sin comillas, se conserva junto a los nuevos.
    const cur = await t.j.vault.read(habit.path);
    await t.j.saveNote(habit.path, cur.text.replace("---\n", "---\nHechos: [2026-12-19]\n"), cur.hash);
    const bible = await t.j.createDatabase({ name: "Biblia", template: "biblia" });
    const book = t.j.queryDatabase(bible.path).rows.find((r) => r.title === "Juan")!.path;
    const db = await t.j.createDatabase({ name: "Compras", template: "vacía" });
    for (const date of ["2026-12-20", "2026-12-21"]) assert.equal((await t.call("log_habit", { habit: "Meditar", date })).json?.staged, true);
    for (const value of [5, 3]) assert.equal((await t.call("log_progress", { item: "Juan", value })).json?.staged, true);
    for (const change of [
      { properties: { Precio: "number" } },
      { view: { name: "Tabla", columns: ["title", "Precio"] } },
      { view: { name: "Tabla", sort: [{ prop: "Precio", dir: "desc" }] } },
    ]) assert.equal((await t.call("edit_database", { database: db.path, ...change })).json?.staged, true);
    const p = (await t.j.proposals.list("pending"))[0];
    await t.j.applyProposal(p.id, { sessionId: t.s.id });
    assert.deepEqual(t.j.index.getNote(habit.path)!.fm.Hechos, ["2026-12-19", "2026-12-20", "2026-12-21"]);
    assert.equal(t.j.index.getNote(book)!.fm["Leídos"], 5);
    const view = t.j.queryDatabase(db.path).database.views.find((v) => v.name === "Tabla")!;
    assert.deepEqual([view.columns, view.sort], [["title", "Precio"], [{ prop: "Precio", dir: "desc" }]]);
  } finally { t.done(); }
});

test("borrador: si la nota cambia por fuera entre dos cambios del mismo borrador, no se aplica nada", async () => {
  const t = await toolSetup();
  try {
    const proj = await t.j.createProject("Alfa");
    await t.call("add_decision", { project: proj.path, text: "Primera" });
    const cur = await t.j.vault.read(proj.path);
    await t.j.vault.write(proj.path, cur.text + "cambio externo\n", cur.hash);
    await t.call("add_decision", { project: proj.path, text: "Segunda" });
    const p = (await t.j.proposals.list("pending"))[0];
    await assert.rejects(() => t.j.applyProposal(p.id, { sessionId: t.s.id }), /cambió/u);
    const after = (await t.j.vault.read(proj.path)).text;
    assert.match(after, /cambio externo/u);
    assert.doesNotMatch(after, /Primera|Segunda/u);
  } finally { t.done(); }
});

/* ───────── servidor: aceptación JARV-79 + JARV-80 ───────── */

type Tool = (name: string, args?: unknown) => Promise<any>;
async function setupServer(script: (i: Parameters<AssistantEngine["ask"]>[0], tool: Tool) => Promise<string>) {
  const { root, cleanup } = tmpVault();
  const web = mkdtempSync(path.join(tmpdir(), "kioku-web-"));
  writeFileSync(path.join(web, "index.html"), "<h1>hola</h1>");
  const j = await Kioku.open({ root });
  const calls: Parameters<AssistantEngine["ask"]>[0][] = [];
  const engine: AssistantEngine = {
    isolatesMobile: true,
    available: async () => ({ ok: true }),
    ask: async (i) => {
      calls.push(i);
      const tool: Tool = async (name, args = {}) => (await fetch(`${i.daemonUrl}/api/assistant/tools/call`, {
        method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${i.session.token}` }, body: JSON.stringify({ name, args }),
      })).json();
      return { answer: await script(i, tool) };
    },
  };
  const srv = await startServer(j, { port: 0, webDir: web, assistant: { engine } });
  const call = async (method: string, p: string, body?: unknown, key = srv.key) => {
    const r = await fetch(srv.url + p, { method, headers: { "x-kioku-key": key, ...(body === undefined ? {} : { "content-type": "application/json" }) }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, json: await r.json().catch(() => null) as any };
  };
  return { j, srv, call, calls, root, done: async () => { await srv.close(); j.close(); cleanup(); rmSync(web, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } };
}

const noteCount = async (j: Kioku) => (await j.vault.listMarkdown()).length;
const eventCount = (j: Kioku) => j.calendar.range("2026-12-20", "2026-12-26").items.length;

test("aceptación: «ayúdame a organizar…» pregunta, no escribe; la respuesta de disponibilidad prepara un borrador; solo «aplícalo» aplica y Deshacer lo revierte", async () => {
  const s = await setupServer(async (i, tool) => {
    if (i.message.includes("ayúdame a organizar")) {
      await tool("list_events", {});
      await tool("list_tasks", {});
      await tool("list_databases", {});
      return "¿Qué días y horas tienes disponibles para la lectura, la preparación de la reunión, la Atalaya y el estudio personal?";
    }
    if (i.message.includes("martes y jueves")) {
      await tool("create_event", { title: "Lectura de la Biblia", start: "2026-12-22T19:00", end: "2026-12-22T20:30" });
      await tool("create_task", { title: "Preparar la reunión", due: "2026-12-23" });
      await tool("create_note", { title: "Atalaya de la semana", body: "Puntos para comentar\n" });
      return "Preparé dos opciones:\n\nOpciones:\n1. **Estudio corto** — martes y jueves, 45 min.\n2. **Estudio amplio** — martes y jueves, 1 h 30 min.\n\nDime cuál prefieres.";
    }
    return "Sigo a la espera de tu confirmación.";
  });
  try {
    await s.j.createNote({ title: "Reunión de vecinos", body: "notas de la reunión\n" });
    await s.j.createDatabase({ name: "Biblia", template: "biblia" });
    const beforeNotes = await noteCount(s.j);
    const beforeEvents = eventCount(s.j);
    const first = await s.call("POST", "/api/assistant/ask", { message: "ayúdame a organizar la lectura de la Biblia, la preparación de la reunión, la Atalaya y el estudio personal", conversation: "c-amino" });
    assert.equal(first.status, 200, JSON.stringify(first.json));
    assert.match(first.json.answer, /\?/u);
    assert.equal(await noteCount(s.j), beforeNotes, "cero escrituras al preguntar");
    assert.equal(eventCount(s.j), beforeEvents);
    assert.equal((await s.call("GET", "/api/proposals")).json.length, 0);
    assert.equal(s.calls.length, 1);
    assert.equal((await s.j.today()).date !== undefined, true);

    const second = await s.call("POST", "/api/assistant/ask", { message: "martes y jueves de 19 a 20:30", conversation: "c-amino" });
    assert.equal(second.status, 200, JSON.stringify(second.json));
    assert.equal(s.calls.length, 2);
    assert.equal(await noteCount(s.j), beforeNotes, "tampoco escribe al preparar el borrador");
    assert.equal(eventCount(s.j), beforeEvents);
    assert.equal(s.j.index.tasks().some((t) => t.title === "Preparar la reunión"), false);
    assert.match(second.json.answer, /Borrador pendiente de tu aprobación/u);
    assert.match(second.json.answer, /Lectura de la Biblia/u);
    assert.deepEqual(second.json.message.choices, [
      { number: 1, label: "Estudio corto — martes y jueves, 45 min." },
      { number: 2, label: "Estudio amplio — martes y jueves, 1 h 30 min." },
    ]);
    const pending = (await s.call("GET", "/api/proposals")).json;
    assert.equal(pending.length, 1);
    assert.equal(pending[0].status, "pending");

    // Elegir una opción no autoriza cambios: el borrador anterior se descarta y no se escribe nada.
    const picked = await s.call("POST", "/api/assistant/ask", { message: "Opción 2: Estudio amplio", conversation: "c-amino" });
    assert.equal(picked.status, 200, JSON.stringify(picked.json));
    assert.equal(await noteCount(s.j), beforeNotes);
    assert.equal((await s.call("GET", "/api/proposals")).json.length, 0, "la opción invalida el borrador anterior");

    const again = await s.call("POST", "/api/assistant/ask", { message: "martes y jueves de 19 a 20:30", conversation: "c-amino" });
    assert.match(again.json.answer, /Borrador pendiente de tu aprobación/u);
    const draft = (await s.call("GET", "/api/proposals")).json[0];
    assert.equal(draft.ops.length, 3);
    const beforeApplyCalls = s.calls.length;

    const confirmed = await s.call("POST", "/api/assistant/ask", { message: "aplícalo", conversation: "c-amino" });
    assert.equal(confirmed.status, 200, JSON.stringify(confirmed.json));
    assert.equal(s.calls.length, beforeApplyCalls, "confirmar no vuelve a llamar al modelo");
    assert.match(confirmed.json.answer, /Apliqué solo los cambios que confirmaste/u);
    assert.equal(confirmed.json.actions.length, 1, "un solo Deshacer para todo el lote");
    assert.equal(s.j.index.tasks().some((t) => t.title === "Preparar la reunión"), true);
    assert.equal(s.j.vault.exists("Notas/Atalaya de la semana.md"), true);
    assert.equal(s.j.calendar.range("2026-12-22", "2026-12-22").items.some((e) => e.title === "Lectura de la Biblia"), true);
    assert.equal((await s.call("GET", "/api/proposals")).json.length, 0);

    // Reintento de la confirmación: no duplica nada ni llama al modelo.
    const retry = await s.call("POST", "/api/assistant/ask", { message: "aplícalo", conversation: "c-amino" });
    assert.equal(retry.status, 200, JSON.stringify(retry.json));
    assert.equal(s.calls.length, beforeApplyCalls);
    assert.match(retry.json.answer, /no se ha duplicado nada/u);
    assert.equal(s.j.calendar.range("2026-12-22", "2026-12-22").items.filter((e) => e.title === "Lectura de la Biblia").length, 1);
    assert.equal(s.j.index.tasks().filter((t) => t.title === "Preparar la reunión").length, 1);

    const undone = await s.call("POST", "/api/assistant/undo", { id: confirmed.json.actions[0].id });
    assert.equal(undone.status, 200, JSON.stringify(undone.json));
    assert.equal(s.j.index.tasks().some((t) => t.title === "Preparar la reunión"), false);
    assert.equal(s.j.vault.exists("Notas/Atalaya de la semana.md"), false);
    assert.equal(s.j.calendar.range("2026-12-22", "2026-12-22").items.some((e) => e.title === "Lectura de la Biblia"), false);
    // La conversación conserva la lista de opciones y el texto al reabrirla.
    const conv = (await s.call("GET", "/api/assistant/conversation?id=c-amino")).json;
    assert.ok(conv.messages.some((m: any) => Array.isArray(m.choices) && m.choices.length === 2));
  } finally { await s.done(); }
});

test("meta ficticia a varios meses: «Crea un plan…» consulta contexto, propone plan sin altas ni vencimientos inventados y espera confirmación antes de escribir", async () => {
  const results: Record<string, any> = {};
  const s = await setupServer(async (i, tool) => {
    if (i.message.includes("Crea un plan a seis meses")) {
      results["read_note"] = await tool("read_note", { path: "Notas/Apuntes de piano.md" });
      results["list_tasks"] = await tool("list_tasks", {});
      results["today"] = await tool("today", {});
      results["list_events"] = await tool("list_events", {});
      // El modelo intenta convertir suposiciones en tareas, fechas y notas antes de tener disponibilidad.
      results["task"] = await tool("create_task", { title: "Practicar piano 30 min", due: "2027-01-15" });
      results["event"] = await tool("create_event", { title: "Primera clase de piano", start: "2027-01-08T18:00", end: "2027-01-08T19:00" });
      results["note"] = await tool("create_note", { title: "Plan de piano a seis meses", body: "Empezar en enero\n" });
      return "Puedo ayudarte a preparar un plan de seis meses. ¿Cuántos días por semana puedes practicar?";
    }
    return "ok";
  });
  try {
    await s.j.createNote({ title: "Apuntes de piano", body: "Método anterior\n" });
    await s.j.createTask({ title: "Tarea real existente", due: "2026-12-22" });
    const beforeMarkdown = Object.fromEntries(await Promise.all((await s.j.vault.listMarkdown()).map(async (f) => [f.path, (await s.j.vault.read(f.path)).text])));
    const beforeTasks = s.j.index.tasks().map((t) => ({ title: t.title, due: t.due })).sort((a, b) => a.title.localeCompare(b.title));
    const eventsInPlan = () => s.j.calendar.range("2027-01-01", "2027-12-31").items.length;

    const first = await s.call("POST", "/api/assistant/ask", { message: "Crea un plan a seis meses para aprender piano", conversation: "c-meta" });
    assert.equal(first.status, 200, JSON.stringify(first.json));
    assert.equal(s.calls.length, 1);
    assert.match(first.json.answer, /¿Cuántos días por semana puedes practicar\?/u);
    assert.equal(first.json.reads.includes("Notas/Apuntes de piano.md"), true, "leyó la nota de contexto");
    assert.match(String(results["list_tasks"]?.text ?? ""), /Tarea real existente/u, "consultó las tareas existentes");
    for (const k of ["task", "event", "note"]) {
      assert.match(String(results[k]?.text ?? ""), /"staged"\s*:\s*true/u, `«${k}» queda en borrador sin escribir`);
    }
    assert.equal(first.json.actions.length, 0);
    assert.match(first.json.answer, /Borrador pendiente de tu aprobación/u);
    assert.equal(s.j.vault.exists("Notas/Plan de piano a seis meses.md"), false, "no se inventa una nota de plan");
    assert.equal(s.j.vault.exists("Tareas/Practicar piano 30 min.md"), false, "no se inventa la tarea ni su vencimiento");
    assert.equal(s.j.index.tasks().some((t) => t.title === "Practicar piano 30 min"), false);
    assert.equal(s.j.calendar.range("2027-01-01", "2027-12-31").items.some((e) => e.title === "Primera clase de piano"), false, "no se inventa el evento");
    assert.deepEqual(s.j.index.tasks().map((t) => ({ title: t.title, due: t.due })).sort((a, b) => a.title.localeCompare(b.title)), beforeTasks, "sin vencimientos inventados");
    assert.equal(eventsInPlan(), 0, "sin eventos inventados");
    const afterMarkdown = Object.fromEntries(await Promise.all((await s.j.vault.listMarkdown()).map(async (f) => [f.path, (await s.j.vault.read(f.path)).text])));
    assert.deepEqual(afterMarkdown, beforeMarkdown, "cero altas o cambios en la bóveda antes de confirmar");
    const pending = (await s.call("GET", "/api/proposals")).json;
    assert.equal(pending.length, 1);
    assert.equal(pending[0].status, "pending");
    assert.equal(pending[0].conversation, "c-meta");
    assert.equal(pending[0].ops.length, 3);
    assert.ok(pending[0].ops.every((o: any) => !/^due:/mu.test(o.text ?? "")), "el borrador no lleva el vencimiento que inventó el modelo");

    // Solo «aplícalo» escribe, sin volver a llamar al modelo; todo el borrador se deshace de una vez.
    const callsBefore = s.calls.length;
    const confirmed = await s.call("POST", "/api/assistant/ask", { message: "aplícalo", conversation: "c-meta" });
    assert.equal(confirmed.status, 200, JSON.stringify(confirmed.json));
    assert.equal(s.calls.length, callsBefore, "confirmar no vuelve a llamar al modelo");
    assert.equal(confirmed.json.actions.length, 1);
    assert.match(confirmed.json.answer, /Apliqué solo los cambios que confirmaste/u);
    assert.equal(s.j.index.tasks().some((t) => t.title === "Practicar piano 30 min" && !t.due), true, "la etapa se guarda sin vencimiento");
    assert.equal(s.j.vault.exists("Notas/Plan de piano a seis meses.md"), true);
    assert.equal(s.j.calendar.range("2027-01-08", "2027-01-08").items.some((e) => e.title === "Primera clase de piano"), true);
    const undone = await s.call("POST", "/api/assistant/undo", { id: confirmed.json.actions[0].id });
    assert.equal(undone.status, 200, JSON.stringify(undone.json));
    assert.equal(s.j.vault.exists("Notas/Plan de piano a seis meses.md"), false);
    assert.equal(s.j.index.tasks().some((t) => t.title === "Practicar piano 30 min"), false);
    assert.equal(s.j.calendar.range("2027-01-01", "2027-12-31").items.some((e) => e.title === "Primera clase de piano"), false);
  } finally { await s.done(); }
});

test("plan para una meta en junio: las etapas no se convierten en vencimientos; una fecha límite concreta sí se conserva", async () => {
  const s = await setupServer(async (i, tool) => {
    // El modelo intenta poner un vencimiento inventado a la etapa, y además usa la fecha límite si se la dieron.
    const n = i.conversation;
    await tool("create_task", { title: `Etapa ${n}`, due: "2027-02-01" });
    if (n !== "c-junio") await tool("create_task", { title: `Entrega ${n}`, due: "2027-06-15" });
    return "Te propongo estas etapas orientativas.";
  });
  try {
    const ask = async (conversation: string, message: string) => {
      const r = await s.call("POST", "/api/assistant/ask", { message, conversation });
      assert.equal(r.status, 200, JSON.stringify(r.json));
      return r.json;
    };
    const due = (title: string) => {
      const t = s.j.index.tasks().find((x) => x.title === title);
      assert.ok(t, `se guardó «${title}»`);
      return t.due ?? null;
    };
    const draftText = async () => (await s.call("GET", "/api/proposals")).json[0].ops.map((o: any) => o.text).join("\n");

    const first = await ask("c-junio", "Ayúdame a preparar un plan para una meta en junio");
    assert.match(first.answer, /Borrador pendiente de tu aprobación/u);
    assert.equal(s.j.index.tasks().length, 0, "no escribe antes de confirmar");
    assert.doesNotMatch(await draftText(), /^due:/mu, "el borrador no lleva vencimientos inventados");
    await ask("c-junio", "aplícalo");
    assert.equal(due("Etapa c-junio"), null);

    // Una fecha de inicio o un vencimiento negado no autorizan a guardar esa fecha como límite.
    for (const [conversation, said] of [["c-inicio", "empiezo el 1 de febrero"], ["c-negado", "no vence el 15 de junio"]]) {
      const r = await ask(conversation, `Ayúdame a preparar un plan para una meta: ${said}`);
      assert.doesNotMatch(r.answer, /vencimiento:/u);
      await ask(conversation, "aplícalo");
      assert.equal(due(`Etapa ${conversation}`), null);
      assert.equal(due(`Entrega ${conversation}`), null);
    }

    const dated = await ask("c-fecha", "Ayúdame a preparar un plan para una meta con fecha límite el 15 de junio");
    assert.match(dated.answer, /Entrega c-fecha\.md» \(vencimiento: «2027-06-15»\)/u, "el vencimiento se ve antes de confirmar");
    assert.doesNotMatch(dated.answer, /2027-02-01/u);
    await ask("c-fecha", "aplícalo");
    assert.equal(due("Etapa c-fecha"), null);
    assert.equal(due("Entrega c-fecha"), "2027-06-15", "la fecha límite del usuario se conserva");

    // La fecha dicha al principio sigue valiendo cuando el usuario contesta después.
    await ask("c-turnos", "Ayúdame a preparar un plan para una meta que vence el 2027-06-15");
    await ask("c-turnos", "puedo tres días por semana");
    await ask("c-turnos", "aplícalo");
    assert.equal(due("Entrega c-turnos"), "2027-06-15");
    for (const t of s.j.index.tasks().filter((x) => x.title.startsWith("Etapa c-turnos"))) assert.equal(t.due ?? null, null);

    // El iPhone usa otra rama del servidor: misma regla.
    const mk = loadOrCreateMobileKey(s.root);
    for (const message of ["Ayúdame a preparar un plan para una meta en junio", "aplícalo"]) {
      const r = await s.call("POST", "/api/assistant/ask", { message, conversation: "c-movil" }, mk);
      assert.equal(r.status, 200, JSON.stringify(r.json));
    }
    const mobileStages = s.j.index.tasks().filter((x) => x.title.startsWith("Etapa") && x.title.includes("c-movil"));
    assert.equal(mobileStages.length, 1);
    assert.equal(mobileStages[0].due ?? null, null);
  } finally { await s.done(); }
});

test("ambiguo y lote: cero escrituras hasta aclarar/confirmar; al confirmar cambia solo lo mostrado; destino cambiado no aplica", async () => {
  const s = await setupServer(async (i, tool) => {
    if (i.message.includes("ordéname todas estas notas")) {
      await tool("move_notes", { moves: [{ path: "Notas/B nota.md", title: "B ordenada" }, { path: "Notas/A nota.md", title: "A ordenada" }] });
      return "He preparado el lote.";
    }
    if (i.message.includes("deja todo listo")) {
      await tool("append_to_note", { path: "Notas/Plan.md", text: "\n- más cosas\n" });
      await tool("create_task", { title: "Tarea que no debe existir" });
      return "Listo, lo he organizado todo.";
    }
    return "ok";
  });
  try {
    const a = await s.j.createNote({ title: "A nota", body: "a\n" });
    await s.j.createNote({ title: "B nota", body: "b\n" });
    await s.j.createNote({ title: "Índice", body: "ver [[B nota]] y [[A nota]]\n" });
    const plan = await s.j.createNote({ title: "Plan", body: "original\n" });
    const before = Object.fromEntries(await Promise.all((await s.j.vault.listMarkdown()).map(async (f) => [f.path, (await s.j.vault.read(f.path)).text])));
    const ambiguous = await s.call("POST", "/api/assistant/ask", { message: "deja todo listo para la semana que viene", conversation: "c-lote" });
    assert.equal(ambiguous.status, 200, JSON.stringify(ambiguous.json));
    assert.match(ambiguous.json.answer, /Borrador pendiente de tu aprobación/u);
    assert.equal((await s.j.vault.read(plan.path)).text, before[plan.path], "una petición ambigua no escribe");
    assert.equal(s.j.index.tasks().some((t) => t.title === "Tarea que no debe existir"), false);
    const rejected = await s.call("POST", "/api/assistant/ask", { message: "descartarlo", conversation: "c-lote" });
    assert.equal(rejected.status, 200, JSON.stringify(rejected.json));
    assert.match(rejected.json.answer, /Descarté el borrador/u);
    assert.equal((await s.call("GET", "/api/proposals")).json.length, 0);
    const rejectedCalls = s.calls.length;

    const batch = await s.call("POST", "/api/assistant/ask", { message: "ordéname todas estas notas", conversation: "c-notas" });
    assert.equal(batch.status, 200, JSON.stringify(batch.json));
    assert.equal(s.calls.length, rejectedCalls + 1);
    assert.match(batch.json.answer, /Borrador pendiente de tu aprobación/u);
    assert.match(batch.json.answer, /Mover «Notas\/B nota\.md» → «Notas\/B ordenada\.md»/u);
    assert.equal(s.j.vault.exists("Notas/B nota.md"), true, "las notas siguen igual antes de confirmar");
    assert.equal(s.j.vault.exists("Notas/B ordenada.md"), false);
    // El destino cambia desde la propuesta: al confirmar no se aplica nada obsoleto.
    const aNow = await s.j.vault.read(a.path);
    await s.j.vault.write(a.path, aNow.text + "editado a mano\n", aNow.hash);
    const conflict = await s.call("POST", "/api/assistant/ask", { message: "aplícalo", conversation: "c-notas" });
    assert.equal(conflict.status, 200, JSON.stringify(conflict.json));
    assert.match(conflict.json.answer, /No apliqué ningún cambio porque el destino cambió/u);
    assert.equal(s.j.vault.exists("Notas/B ordenada.md"), false);
    assert.match((await s.j.vault.read(a.path)).text, /editado a mano/u);
    const failed = (await s.call("GET", "/api/proposals?status=failed")).json;
    assert.equal(failed.length, 1);
    const retry = await s.call("POST", "/api/assistant/ask", { message: "aplícalo", conversation: "c-notas" });
    assert.match(retry.json.answer, /No apliqué nada/u);
  } finally { await s.done(); }
});

test("consulta de solo lectura: bloquea cualquier escritura o propuesta aunque el modelo lo intente; un encargo de organizar sí deja borrador y la orden directa sigue funcionando", async () => {
  const results: Record<string, any> = {};
  const s = await setupServer(async (i, tool) => {
    if (i.message.includes("¿Qué tareas")) {
      await tool("list_tasks", {});
      results["create_task"] = await tool("create_task", { title: "Tarea inventada tras la pregunta" });
      results["create_note"] = await tool("create_note", { title: "Nota inventada tras la pregunta", body: "no debería existir" });
      results["append_to_note"] = await tool("append_to_note", { path: "Notas/Apuntes.md", text: "cambio no autorizado" });
      results["remember"] = await tool("remember", { text: "Dato inventado tras la pregunta" });
      results["propose"] = await tool("propose", { title: "Borrador inventado tras la pregunta", rationale: "no autorizada", ops: [{ op: "create", path: "Notas/Propuesta inventada.md", text: "no debería existir" }] });
      return "Listo, ya lo he cambiado.";
    }
    if (i.message.includes("ayúdame a organizar mis tareas")) {
      await tool("create_task", { title: "Tarea para revisar" });
      return "He preparado un borrador.";
    }
    if (i.message.includes("dentista")) {
      await tool("create_task", { title: "Llamar al dentista", due: "2026-12-21" });
      return "Tarea creada.";
    }
    return "ok";
  });
  try {
    const note = await s.j.createNote({ title: "Apuntes", body: "texto original\n" });
    await s.j.createTask({ title: "Tarea real" });
    const markdownBefore = Object.fromEntries(await Promise.all((await s.j.vault.listMarkdown()).map(async (f) => [f.path, (await s.j.vault.read(f.path)).text])));
    const tasksBefore = s.j.index.tasks().map((t) => t.title).sort();
    const memoriesBefore = s.j.memory.list({ limit: 50 }).items.map((m) => m.text).sort();
    const r = await s.call("POST", "/api/assistant/ask", { message: "¿Qué tareas tengo pendientes?", conversation: "c-pregunta" });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.doesNotMatch(r.json.answer, /Borrador pendiente de tu aprobación/u, "una consulta de solo lectura no muestra borrador");
    assert.equal(results["create_task"].isError, true);
    assert.equal(results["create_note"].isError, true);
    assert.equal(results["append_to_note"].isError, true);
    assert.equal(results["remember"].isError, true);
    assert.equal(results["propose"].isError, true, "ni siquiera propose puede crear una propuesta");
    assert.equal(s.j.vault.exists("Notas/Nota inventada tras la pregunta.md"), false);
    assert.equal(s.j.vault.exists("Notas/Propuesta inventada.md"), false);
    assert.equal((await s.j.vault.read(note.path)).text, markdownBefore[note.path], "la nota existente no cambió");
    assert.equal(s.j.index.tasks().some((t) => t.title === "Tarea inventada tras la pregunta"), false);
    assert.deepEqual(s.j.index.tasks().map((t) => t.title).sort(), tasksBefore, "ninguna tarea real cambió con la pregunta");
    assert.deepEqual(s.j.memory.list({ limit: 50 }).items.map((m) => m.text).sort(), memoriesBefore, "la memoria tampoco cambió con la pregunta");
    const markdownAfter = Object.fromEntries(await Promise.all((await s.j.vault.listMarkdown()).map(async (f) => [f.path, (await s.j.vault.read(f.path)).text])));
    assert.deepEqual(markdownAfter, markdownBefore, "cero archivos nuevos o modificados por la pregunta");
    assert.deepEqual((await s.call("GET", "/api/proposals")).json, [], "no queda ninguna propuesta, ni pendiente ni fallida");
    assert.deepEqual(await s.j.proposals.list(), [], "tampoco en Propuestas");

    // Un encargo de organizar sí puede acabar en borrador para revisar, sin escribir todavía.
    const organize = await s.call("POST", "/api/assistant/ask", { message: "ayúdame a organizar mis tareas", conversation: "c-organizar" });
    assert.equal(organize.status, 200, JSON.stringify(organize.json));
    assert.match(organize.json.answer, /Borrador pendiente de tu aprobación/u);
    assert.equal(s.j.index.tasks().some((t) => t.title === "Tarea para revisar"), false, "el borrador no escribe antes de confirmar");
    assert.equal((await s.call("GET", "/api/proposals?status=pending")).json.length, 1, "el encargo de organizar sí deja borrador");
    const discarded = await s.call("POST", "/api/assistant/ask", { message: "descartarlo", conversation: "c-organizar" });
    assert.match(discarded.json.answer, /Descarté el borrador/u);
    assert.equal((await s.call("GET", "/api/proposals")).json.length, 0);

    // La misma conversación (antes de solo lectura) sigue aceptando una orden clara y pequeña de forma directa.
    const direct = await s.call("POST", "/api/assistant/ask", { message: "crea una tarea para llamar al dentista mañana", conversation: "c-pregunta" });
    assert.equal(direct.status, 200, JSON.stringify(direct.json));
    assert.equal(direct.json.actions.length, 1);
    assert.equal(direct.json.actions[0].tool, "create_task");
    assert.equal(s.j.index.tasks().some((t) => t.title === "Llamar al dentista"), true);
    assert.equal((await s.j.vault.read(note.path)).text, markdownBefore[note.path]);
    assert.equal((await s.call("GET", "/api/proposals")).json.length, 0);
  } finally { await s.done(); }
});

test("encargo ambiguo no previsto: el modelo intenta escribir dos veces y no hay ningún cambio real hasta confirmar; al confirmar solo se aplica el borrador mostrado", async () => {
  const s = await setupServer(async (i, tool) => {
    if (i.message.includes("mejora la redacción")) {
      await tool("edit_note", { path: "Notas/Apuntes.md", body: "# Apuntes\n\nTexto mejorado\n" });
      await tool("create_task", { title: "Revisar apuntes", due: "2026-12-24" });
      await tool("remember", { text: "Dato inventado tras el encargo ambiguo" });
      return "Listo, ya está mejorado.";
    }
    return "ok";
  });
  try {
    const note = await s.j.createNote({ title: "Apuntes", body: "texto original\n" });
    const markdownBefore = Object.fromEntries(await Promise.all((await s.j.vault.listMarkdown()).map(async (f) => [f.path, (await s.j.vault.read(f.path)).text])));
    const r = await s.call("POST", "/api/assistant/ask", { message: "mejora la redacción de mis apuntes", conversation: "c-ambiguo" });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.match(r.json.answer, /Borrador pendiente de tu aprobación/u);
    assert.equal((await s.j.vault.read(note.path)).text, markdownBefore[note.path], "la primera escritura del modelo tampoco se aplica");
    assert.equal(s.j.index.tasks().some((t) => t.title === "Revisar apuntes"), false, "la segunda escritura tampoco se aplica");
    assert.equal(s.j.memory.list({ limit: 50 }).items.some((m) => /encargo ambiguo/.test(m.text)), false, "la memoria tampoco cambia antes de confirmar");
    assert.equal(Object.values(Object.fromEntries(await Promise.all((await s.j.vault.listMarkdown()).map(async (f) => [f.path, (await s.j.vault.read(f.path)).text])))).length, Object.keys(markdownBefore).length);
    assert.equal((await s.call("GET", "/api/proposals")).json.length, 1, "el borrador pendiente muestra lo que se aplicaría");
    const confirmed = await s.call("POST", "/api/assistant/ask", { message: "aplícalo", conversation: "c-ambiguo" });
    assert.equal(confirmed.status, 200, JSON.stringify(confirmed.json));
    assert.equal(confirmed.json.actions.length, 1);
    assert.match((await s.j.vault.read(note.path)).text, /Texto mejorado/u);
    assert.equal(s.j.index.tasks().some((t) => t.title === "Revisar apuntes"), true);
    assert.equal(s.j.memory.list({ limit: 50 }).items.some((m) => /encargo ambiguo/.test(m.text)), false, "confirmar solo aplica el borrador mostrado, no la memoria intentada");
  } finally { await s.done(); }
});

test("orden pequeña y captura rápida inequívoca se ejecutan directamente; las aprobaciones de borrado siguen igual", async () => {
  const s = await setupServer(async (i, tool) => {
    if (i.message.includes("dentista")) {
      await tool("create_task", { title: "Llamar al dentista", due: "2026-12-21" });
      return "Tarea creada.";
    }
    if (i.context?.includes("[Captura rápida]")) {
      await tool("create_task", { title: "Comprar pan" });
      return "Guardado.";
    }
    if (i.message.includes("borra la nota vieja")) {
      await tool("delete_notes", { paths: ["Notas/Vieja.md"], reason: "duplicada" });
      return "Propuesta preparada.";
    }
    return "ok";
  });
  try {
    await s.j.createNote({ title: "Vieja", body: "x\n" });
    const direct = await s.call("POST", "/api/assistant/ask", { message: "crea una tarea para llamar al dentista mañana", conversation: "c-directo" });
    assert.equal(direct.status, 200, JSON.stringify(direct.json));
    assert.equal(direct.json.actions.length, 1);
    assert.equal(direct.json.actions[0].tool, "create_task");
    assert.equal((await s.call("GET", "/api/proposals")).json.length, 0);
    assert.equal(s.j.index.tasks().some((t) => t.title === "Llamar al dentista"), true);

    const capture = await s.call("POST", "/api/assistant/ask", { message: "comprar pan", surface: "capture" });
    assert.equal(capture.status, 200, JSON.stringify(capture.json));
    assert.equal(capture.json.actions.length, 1);
    assert.equal(s.j.index.tasks().some((t) => t.title === "Comprar pan"), true);

    const deletion = await s.call("POST", "/api/assistant/ask", { message: "borra la nota vieja", conversation: "c-directo" });
    assert.equal(deletion.status, 200, JSON.stringify(deletion.json));
    assert.equal(s.j.vault.exists("Notas/Vieja.md"), true, "borrar sigue necesitando aprobación");
    assert.equal(deletion.json.actions.length, 0);
    assert.equal((await s.call("GET", "/api/proposals")).json.length, 1);
  } finally { await s.done(); }
});

test("orden pequeña: si el modelo intenta añadir un segundo cambio (nota de resumen), la tarea directa sí se crea y el extra queda en borrador sin guardar", async () => {
  const s = await setupServer(async (_i, tool) => {
    await tool("create_task", { title: "Llamar al dentista", due: "2026-12-21" });
    await tool("create_note", { title: "Resumen de la tarea", body: "nota auxiliar que no pidió el usuario" });
    return "Hecho.";
  });
  try {
    const r = await s.call("POST", "/api/assistant/ask", { message: "crea una tarea para llamar al dentista mañana", conversation: "c-extra" });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(s.j.index.tasks().some((t) => t.title === "Llamar al dentista"), true, "la orden pequeña sí se ejecuta directamente");
    assert.equal(s.j.vault.exists("Notas/Resumen de la tarea.md"), false, "la nota de resumen no se crea sin confirmar");
    assert.match(r.json.answer, /Borrador pendiente de tu aprobación/u);
    assert.equal((await s.call("GET", "/api/proposals")).json.length, 1);
  } finally { await s.done(); }
});

test("móvil: la misma puerta de confirmación funciona en el flujo del iPhone, conserva opciones en el historial y reintenta sin duplicar", async () => {
  const s = await setupServer(async (i, tool) => {
    if (i.message.includes("organiza mis notas y tareas")) {
      await tool("create_task", { title: "Revisar notas", due: "2026-12-24" });
      await tool("append_to_note", { path: "Notas/Plan.md", text: "más\n" });
      return "Tengo un borrador.\n\nOpciones:\n1. **Hoy** — dedicar 20 min.\n2. **Mañana** — dedicar 20 min.";
    }
    return "ok";
  });
  try {
    const mk = loadOrCreateMobileKey(s.root);
    await s.j.createNote({ title: "Plan", body: "base\n" });
    const before = (await s.j.vault.read("Notas/Plan.md")).text;
    const first = await s.call("POST", "/api/assistant/ask", { message: "organiza mis notas y tareas de la semana", conversation: "c1", turn: "t-1" }, mk);
    assert.equal(first.status, 200, JSON.stringify(first.json));
    assert.match(first.json.answer, /Borrador pendiente de tu aprobación/u);
    assert.equal(first.json.choices.length, 2);
    assert.equal((await s.j.vault.read("Notas/Plan.md")).text, before, "en el móvil tampoco se escribe antes de confirmar");
    assert.equal(s.j.index.tasks().some((t) => t.title === "Revisar notas"), false);
    const conv = (await s.call("GET", "/api/assistant/conversation?id=c1", undefined, mk)).json;
    assert.deepEqual(conv.messages.at(-1).choices, [
      { number: 1, label: "Hoy — dedicar 20 min." },
      { number: 2, label: "Mañana — dedicar 20 min." },
    ]);
    assert.match(conv.messages.at(-1).text, /Opciones:\n1\. \*\*Hoy\*\*/u, "el texto sigue ahí para clientes sin botones");

    const callsBefore = s.calls.length;
    const confirmed = await s.call("POST", "/api/assistant/ask", { message: "aplícalo", conversation: "c1", turn: "t-2" }, mk);
    assert.equal(confirmed.status, 200, JSON.stringify(confirmed.json));
    assert.equal(s.calls.length, callsBefore, "el servidor aplica la confirmación sin llamar al modelo");
    assert.equal(confirmed.json.actions.length, 1);
    assert.match(confirmed.json.answer, /Apliqué solo los cambios que confirmaste/u);
    assert.match((await s.j.vault.read("Notas/Plan.md")).text, /más/u);

    // Reintento con el mismo turno: devuelve la misma respuesta sin duplicar la nota ni la acción.
    const retrySameTurn = await s.call("POST", "/api/assistant/ask", { message: "aplícalo", conversation: "c1", turn: "t-2" }, mk);
    assert.equal(retrySameTurn.status, 200, JSON.stringify(retrySameTurn.json));
    assert.equal(retrySameTurn.json.answer, confirmed.json.answer);
    assert.match((await s.j.vault.read("Notas/Plan.md")).text, /más/u);
    assert.equal((await s.j.vault.read("Notas/Plan.md")).text.match(/más/gu)?.length, 1);
    assert.equal(s.j.index.tasks().filter((t) => t.title === "Revisar notas").length, 1);

    // Un turno nuevo repitiendo «aplícalo» tampoco duplica.
    const retryNewTurn = await s.call("POST", "/api/assistant/ask", { message: "aplícalo", conversation: "c1", turn: "t-3" }, mk);
    assert.match(retryNewTurn.json.answer, /no se ha duplicado nada/u);
    assert.equal((await s.j.vault.read("Notas/Plan.md")).text.match(/más/gu)?.length, 1);

    // Deshacer desde el móvil funciona y es visible en su actividad.
    const undo = await s.call("POST", "/api/assistant/undo", { id: confirmed.json.actions[0].id }, mk);
    assert.equal(undo.status, 200, JSON.stringify(undo.json));
    assert.equal((await s.j.vault.read("Notas/Plan.md")).text, before);
  } finally { await s.done(); }
});

for (const mobile of [false, true]) test(`«sí» y «sí, aplícalo y además…» aplican el borrador sin volver a preguntar; una corrección no (${mobile ? "móvil" : "escritorio"})`, async () => {
  const s = await setupServer(async (i, tool) => {
    if (i.message.includes("organiza mis notas")) { await tool("create_task", { title: "Repasar", due: "2026-12-24" }); return "Preparado."; }
    if (i.message.includes("falla")) throw new Error("El modelo no responde");
    return "Y sobre lo otro: hecho.";
  });
  try {
    const key = mobile ? loadOrCreateMobileKey(s.root) : undefined;
    let n = 0;
    const ask = (message: string, conversation: string, turn = `t-${++n}`) => s.call("POST", "/api/assistant/ask", { message, conversation, turn }, key);
    const tasks = () => s.j.index.tasks().filter((t) => t.title.startsWith("Repasar")).length;

    await ask("organiza mis notas y tareas de la semana", "c-si");
    const yes = await ask("sí", "c-si", "t-si");
    assert.match(yes.json.answer, /Apliqué solo los cambios/u);
    assert.equal(tasks(), 1);
    assert.equal(s.calls.length, 1, "no hace falta el modelo");
    if (mobile) assert.equal((await ask("sí", "c-si", "t-si")).json.answer, yes.json.answer, "un reintento contesta lo mismo");
    await ask("sí", "c-si");
    assert.equal(s.calls.length, 2, "sin borrador delante, «sí» es para Kio");
    assert.equal(tasks(), 1);

    await ask("organiza mis notas y tareas de la semana", "c-mas");
    const more = await ask("Si aplícalo y no hoy no tengo nada solo quiero el libro", "c-mas", "t-mas");
    assert.equal(more.status, 200, JSON.stringify(more.json));
    assert.match(more.json.answer, /^Apliqué solo los cambios[\s\S]*Y sobre lo otro: hecho\.$/u);
    assert.equal(more.json.actions.length, 1, "lo aplicado se puede deshacer desde esa respuesta");
    assert.equal(tasks(), 2);
    assert.equal(s.calls.at(-1)!.message, "no hoy no tengo nada solo quiero el libro");
    assert.match(s.calls.at(-1)!.context ?? "", /ya lo ha resuelto/u);
    if (mobile) {
      assert.match((await ask("Si aplícalo y no hoy no tengo nada solo quiero el libro", "c-mas", "t-mas")).json.answer, /no se ha duplicado nada/u);
      assert.equal(tasks(), 2);
    }

    await ask("organiza mis notas y tareas de la semana", "c-no");
    await ask("aplícalo, pero cambia la hora a las 20:00", "c-no");
    assert.equal(tasks(), 2, "corregir no aplica");

    await ask("organiza mis notas y tareas de la semana", "c-falla");
    assert.equal((await ask("aplícalo y mira por qué falla", "c-falla")).status, 502);
    assert.equal(tasks(), 3);
    const last = (await s.call("GET", "/api/assistant/conversation?id=c-falla", undefined, key)).json.messages.at(-1);
    assert.match(last.text, /Apliqué solo los cambios[\s\S]*no responde/u, "si Kio falla después, se ve lo que ya cambió");
  } finally { await s.done(); }
});

/* ───────── motores nativo y Hermes comparten la misma puerta ───────── */

test("prompt: ambos motores reciben las reglas de verificar antes de escribir, opciones y formato", () => {
  const p = soulText({ memory: "native" });
  assert.match(p, /invitación a pensar juntos/u);
  assert.match(p, /borrador pendiente/u);
  assert.match(p, /Opciones:/u);
  assert.match(p, /NO es autorizar cambios/u);
  assert.match(p, /tabla solo si de verdad compara/u);
  assert.match(p, /notas de resumen/u);
});

test("nativo: un modelo que intenta escribir en un encargo exploratorio queda en borrador, con opciones y texto; «aplícalo» aplica sin otra llamada al modelo", async () => {
  const { root, cleanup } = tmpVault();
  const web = mkdtempSync(path.join(tmpdir(), "kioku-nativo-web-"));
  const home = mkdtempSync(path.join(tmpdir(), "kioku-nativo-home-"));
  writeFileSync(path.join(web, "index.html"), "<h1>hola</h1>");
  const replies: { content?: string; tool_calls?: { name: string; args: unknown }[] }[] = [
    { tool_calls: [{ name: "create_task", args: { title: "Organizar la semana" } }] },
    { content: "Preparé dos alternativas.\n\nOpciones:\n1. **Martes y jueves** — 30 min después de cenar.\n2. **Sábado** — una sesión de 90 min por la mañana." },
  ];
  let requests = 0;
  const model = http.createServer(async (req, res) => {
    if (req.url === "/v1/models") { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ data: [{ id: "qwen-test" }] })); return; }
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    requests++;
    const r = replies.shift() ?? { content: "(sin guion)" };
    res.writeHead(200, { "content-type": "text/event-stream" });
    const send = (delta: object, finish: string | null = null) => res.write(`data: ${JSON.stringify({ choices: [{ delta, finish_reason: finish }] })}\n\n`);
    if (r.content) send({ content: r.content });
    r.tool_calls?.forEach((t, index) => send({ tool_calls: [{ index, id: `call_${index}`, function: { name: t.name, arguments: JSON.stringify(t.args) } }] }));
    send({}, r.tool_calls ? "tool_calls" : "stop");
    res.end("data: [DONE]\n\n");
  });
  await new Promise<void>((resolve) => model.listen(0, "127.0.0.1", resolve));
  const port = (model.address() as AddressInfo).port;
  mkdirSync(path.join(root, ".kioku"), { recursive: true });
  writeFileSync(path.join(root, ".kioku", "assistant.json"), JSON.stringify({ model: { provider: "custom", default: "qwen-test", base_url: `http://127.0.0.1:${port}/v1` } }));
  const j = await Kioku.open({ root });
  const engine = new NativeEngine({ homeDir: root, userHome: home, env: {}, retryDelayMs: [10, 10] });
  const srv = await startServer(j, { port: 0, webDir: web, assistant: { engine } });
  const call = async (method: string, p: string, body?: unknown) => {
    const r = await fetch(srv.url + p, { method, headers: { "x-kioku-key": srv.key, ...(body === undefined ? {} : { "content-type": "application/json" }) }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, json: await r.json().catch(() => null) as any };
  };
  try {
    const first = await call("POST", "/api/assistant/ask", { message: "ayúdame a organizar la semana", conversation: "n1" });
    assert.equal(first.status, 200, JSON.stringify(first.json));
    assert.equal(requests, 2);
    assert.equal(j.index.tasks().some((t) => t.title === "Organizar la semana"), false, "aunque el modelo llamó a create_task, no se escribió");
    assert.match(first.json.answer, /Borrador pendiente de tu aprobación/u);
    assert.match(first.json.answer, /Crear «Tareas\/Organizar la semana\.md»/u);
    assert.deepEqual(first.json.message.choices, [
      { number: 1, label: "Martes y jueves — 30 min después de cenar." },
      { number: 2, label: "Sábado — una sesión de 90 min por la mañana." },
    ]);
    const confirmed = await call("POST", "/api/assistant/ask", { message: "aplícalo", conversation: "n1" });
    assert.equal(confirmed.status, 200, JSON.stringify(confirmed.json));
    assert.equal(requests, 2, "la confirmación no vuelve a llamar al modelo");
    assert.equal(j.index.tasks().some((t) => t.title === "Organizar la semana"), true);
    assert.match(confirmed.json.answer, /Apliqué solo los cambios que confirmaste/u);
  } finally {
    await srv.close(); j.close(); cleanup();
    await new Promise<void>((resolve) => { model.closeAllConnections(); model.close(() => resolve()); });
    rmSync(web, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});

test("Hermes: un encargo exploratorio deja las herramientas en borrador y «aplícalo» aplica sin volver a lanzar Hermes", async () => {
  const { root, cleanup } = tmpVault();
  const home = mkdtempSync(path.join(tmpdir(), "kioku-hermes-home-"));
  const web = mkdtempSync(path.join(tmpdir(), "kioku-hermes-web-"));
  writeFileSync(path.join(web, "index.html"), "<h1>hola</h1>");
  mkdirSync(path.join(home, ".hermes/hermes-agent/venv/bin"), { recursive: true });
  writeFileSync(path.join(home, ".hermes/hermes-agent/venv/bin/hermes"), "#!/bin/sh\n", { mode: 0o755 });
  writeFileSync(path.join(home, ".hermes/auth.json"), "{}");
  let spawns = 0;
  const spawnFn = ((_bin: string, _args: string[]) => {
    spawns++;
    const child = new EventEmitter() as EventEmitter & { stdout: PassThrough; stderr: PassThrough; kill(): void };
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.kill = () => undefined;
    setImmediate(async () => {
      try {
        const cfg = readFileSync(path.join(root, ".kioku/hermes/config.yaml"), "utf8");
        const token = /KIOKU_TOKEN: "([0-9a-f]{64})"/.exec(cfg)?.[1] ?? "";
        const url = /KIOKU_URL: "([^"]+)"/.exec(cfg)?.[1] ?? "";
        const r = await fetch(`${url}/api/assistant/tools/call`, {
          method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
          body: JSON.stringify({ name: "create_task", args: { title: "Organizar la semana" } }),
        });
        const jr = await r.json() as { staged?: boolean };
        assert.equal(jr.staged, true, "Hermes también recibe staged en vez de escribir");
        child.stdout.write("session_id: H1\nPreparé el borrador y espero tu confirmación.\n");
      } catch (e) {
        child.stderr.write(String(e));
      } finally {
        child.stdout.end();
        child.emit("close", 0);
      }
    });
    return child;
  }) as never;
  const j = await Kioku.open({ root });
  const engine = new HermesEngine({ homeDir: root, userHome: home, bwrapBin: "/usr/bin/env", platform: "linux", spawnFn, env: {} });
  const srv = await startServer(j, { port: 0, webDir: web, assistant: { engine } });
  const call = async (method: string, p: string, body?: unknown) => {
    const r = await fetch(srv.url + p, { method, headers: { "x-kioku-key": srv.key, ...(body === undefined ? {} : { "content-type": "application/json" }) }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, json: await r.json().catch(() => null) as any };
  };
  try {
    const r = await call("POST", "/api/assistant/ask", { message: "ayúdame a organizar la semana", conversation: "h1" });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(spawns, 1);
    assert.equal(j.index.tasks().some((t) => t.title === "Organizar la semana"), false);
    assert.match(r.json.answer, /Borrador pendiente de tu aprobación/u);
    assert.equal((await call("GET", "/api/proposals")).json.length, 1);
    const c = await call("POST", "/api/assistant/ask", { message: "aplícalo", conversation: "h1" });
    assert.equal(c.status, 200, JSON.stringify(c.json));
    assert.equal(spawns, 1, "la confirmación se resuelve en el servidor");
    assert.equal(j.index.tasks().some((t) => t.title === "Organizar la semana"), true);
    assert.match(readFileSync(path.join(root, ".kioku/hermes/SOUL.md"), "utf8"), /Borrador pendiente|borrador pendiente/u);
  } finally {
    await srv.close(); j.close(); cleanup();
    rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    rmSync(web, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});
