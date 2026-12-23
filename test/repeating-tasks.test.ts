// JARV-45: la siguiente repetición la crea el servidor, una sola vez, y Deshacer no se lleva lo que la persona cambió.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { Kioku } from "../src/core/kioku.ts";
import { parseNote, setFrontmatter } from "../src/core/markdown.ts";
import { AssistantTools } from "../src/assistant/tools.ts";
import { SessionRegistry } from "../src/assistant/session.ts";
import { UndoStore } from "../src/assistant/undo.ts";
import { startServer } from "../src/server/server.ts";
import { loadOrCreateMobileKey } from "../src/server/key.ts";
import { tmpVault } from "./helpers.ts";

const ID = "01J00000000000000000000000";
const TEXT = `---
id: ${ID}
type: task
status: todo # mi comentario
due: 2026-12-23
repeat: cada semana
priority: 2
---
Regar las del balcón.

- [x] llenar la regadera
  - [ ] abonar
`;
const REL = "Tareas/Regar.md";
const NEXT = "Tareas/Regar 2026-12-30.md";

async function setup(files: Record<string, string> = { [REL]: TEXT }, mobile: string[] = []) {
  const v = tmpVault(files);
  const j = await Kioku.open({ root: v.root, now: () => new Date(2026, 11, 23, 12) });
  if (mobile.length) await j.vault.writeInternal("mobile.json", JSON.stringify({ exclude: mobile }));
  const undo = new UndoStore(j);
  const tools = new AssistantTools(j, undo);
  const s = new SessionRegistry().open();
  const call = async (name: string, args: unknown) => {
    const r = await tools.call(s, name, args);
    return { ...r, json: r.isError ? null : JSON.parse(r.text) };
  };
  const text = async (rel: string) => (await j.vault.read(rel)).text;
  const fm = async (rel: string) => parseNote(await text(rel), rel).frontmatter;
  const tasks = async () => (await j.vault.listMarkdown("Tareas")).map((f) => f.path).sort();
  return { v, j, undo, s, call, text, fm, tasks, close: () => { j.close(); v.cleanup(); } };
}
type Setup = Awaited<ReturnType<typeof setup>>;

/** Lo que hace la app del iPhone publicada: cambia solo la línea `status` (y quita `done_at`), sin tocar nada más. */
const iosMaterialize = (text: string, status: string) => {
  const out = text.replace(/^status:[ \t]*[a-z]+/m, `status: ${status}`);
  return status === "done" ? out : out.replace(/^done_at:.*\n/m, "");
};

async function withMobile(s: Setup, fn: (send: (op: Record<string, unknown>) => Promise<{ status: number; body: any }>, restart: () => Promise<void>) => Promise<void>) {
  const key = loadOrCreateMobileKey(s.v.root);
  let srv = await startServer(s.j, { port: 0, webDir: s.v.root });
  try {
    await fn(async (body) => {
      const r = await fetch(`${srv.url}/api/mobile/operation`, { method: "POST", headers: { "content-type": "application/json", "x-kioku-key": key }, body: JSON.stringify(body) });
      return { status: r.status, body: await r.json() };
    }, async () => { await srv.close(); srv = await startServer(s.j, { port: 0, webDir: s.v.root }); });
  } finally { await srv.close(); }
}
const doneOp = async (s: Setup, opId: string, rel = REL, status = "done") => {
  const cur = await s.j.vault.read(rel);
  return { opId, kind: "task", path: rel, baseHash: cur.hash, text: iosMaterialize(cur.text, status), status };
};

test("marcar hecha una semanal crea la siguiente con su fecha, sus propiedades y las casillas sin marcar", async () => {
  const s = await setup();
  try {
    const r = await s.j.setTaskStatus(REL, "done");
    assert.deepEqual(r.repeat?.next, { path: NEXT, due: "2026-12-30" });
    assert.deepEqual(await s.tasks(), [NEXT, REL]);
    const next = await s.fm(NEXT);
    assert.deepEqual([next.type, next.status, next.due, next.repeat, next.priority, next.title], ["task", "todo", "2026-12-30", "cada semana", 2, "Regar"]);
    assert.notEqual(next.id, ID);
    assert.equal(next.done_at, undefined);
    assert.equal(next.repeat_next, undefined);
    assert.equal(parseNote(await s.text(NEXT), NEXT).body, "Regar las del balcón.\n\n- [ ] llenar la regadera\n  - [ ] abonar\n");
    const done = await s.text(REL);
    assert.match(done, /status: done # mi comentario/);
    assert.equal(parseNote(done, REL).body, parseNote(TEXT, REL).body, "la completada conserva su texto y sus marcas");
    assert.equal((await s.fm(REL)).repeat_next, next.id);
    assert.equal(s.j.index.getNote(NEXT)?.title, "Regar");
  } finally { s.close(); }
});

test("una sola: petición repetida, desmarcar y volver a marcar, y a la vez", async () => {
  const s = await setup();
  try {
    await Promise.all([s.j.setTaskStatus(REL, "done"), s.j.setTaskStatus(REL, "done"), s.j.setProps(REL, { status: "done" })]);
    assert.deepEqual(await s.tasks(), [NEXT, REL]);
    const id = (await s.fm(NEXT)).id;
    const reopened = await s.j.setTaskStatus(REL, "todo");
    assert.equal(reopened.repeat?.removed, NEXT);
    assert.deepEqual(await s.tasks(), [REL], "reabrir retira la siguiente intacta");
    assert.equal((await s.fm(REL)).repeat_next, undefined);
    assert.equal((await s.j.listTrash()).length, 1, "va a la papelera, no se borra");
    await s.j.setTaskStatus(REL, "done");
    await s.j.setTaskStatus(REL, "done");
    assert.deepEqual(await s.tasks(), [NEXT, REL]);
    assert.equal((await s.fm(NEXT)).id, id, "la misma identidad");
  } finally { s.close(); }
});

test("si borras la siguiente, desmarcar y marcar no la resucita", async () => {
  const s = await setup();
  try {
    await s.j.setTaskStatus(REL, "done");
    await s.j.deleteNote(NEXT);
    await s.j.setTaskStatus(REL, "todo");
    const r = await s.j.setTaskStatus(REL, "done");
    assert.match(r.repeat?.warning ?? "", /no la vuelvo a crear/);
    assert.deepEqual(await s.tasks(), [REL]);
  } finally { s.close(); }
});

test("reabrir conserva una siguiente que ya cambiaste, avisa y no duplica", async () => {
  for (const change of ["texto", "nombre", "enlace", "disco"] as const) {
    const s = await setup();
    try {
      await s.j.setTaskStatus(REL, "done");
      let kept = NEXT;
      if (change === "texto") { const n = await s.j.vault.read(NEXT); await s.j.saveNote(NEXT, n.text + "mi apunte\n", n.hash); }
      if (change === "nombre") kept = (await s.j.renameNote(NEXT, { title: "Regar mucho" }, (await s.j.vault.read(NEXT)).hash)).path;
      if (change === "enlace") await s.j.createNote({ title: "Jardín", body: `Ver [[${NEXT.slice(0, -3)}]]\n` });
      if (change === "disco") await writeFile(path.join(s.v.root, NEXT), (await s.text(NEXT)) + "desde Obsidian\n");
      const r = await s.j.setTaskStatus(REL, "todo");
      assert.match(r.repeat?.warning ?? "", /la dejo como está/, change);
      assert.ok(s.j.vault.exists(kept), change);
      await s.j.setTaskStatus(REL, "done");
      assert.deepEqual(await s.tasks(), [kept, REL].sort(), change);
    } finally { s.close(); }
  }
});

test("iPhone publicado: la cola llega dos veces, tras reiniciar y encadenada, sin conflictos ni duplicados", async () => {
  const s = await setup();
  try {
    await withMobile(s, async (send, restart) => {
      const op = await doneOp(s, "aaaaaaaa-0001");
      const a = await send(op);
      assert.equal(a.status, 200);
      assert.equal(a.body.text, await s.text(REL), "el texto devuelto es el del disco");
      assert.equal(a.body.hash, (await s.j.vault.read(REL)).hash);
      await restart();
      assert.deepEqual(await send(op), a);
      assert.deepEqual(await s.tasks(), [NEXT, REL]);
      // El siguiente cambio encadenado parte del hash devuelto: desmarcar y volver a marcar.
      const b = await send({ opId: "aaaaaaaa-0002", kind: "task", path: REL, baseHash: a.body.hash, text: iosMaterialize(a.body.text, "todo"), status: "todo" });
      assert.equal(b.status, 200);
      assert.equal(b.body.text, await s.text(REL));
      assert.deepEqual(await s.tasks(), [REL]);
      const c = await send({ opId: "aaaaaaaa-0003", kind: "task", path: REL, baseHash: b.body.hash, text: iosMaterialize(b.body.text, "done"), status: "done" });
      assert.equal(c.status, 200);
      assert.deepEqual(await s.tasks(), [NEXT, REL]);
      // Repetir ahora la primera, ya entregada, no toca nada.
      assert.equal((await send(op)).status, 200);
      assert.deepEqual(await s.tasks(), [NEXT, REL]);
    });
  } finally { s.close(); }
});

test("Mac y móvil a la vez: una siguiente y ninguna copia de conflicto", async () => {
  const s = await setup();
  try {
    await withMobile(s, async (send) => {
      const op = await doneOp(s, "aaaaaaaa-0001");
      await s.j.setTaskStatus(REL, "done");
      const late = await send(op);
      assert.equal(late.status, 200);
      assert.equal(late.body.outcome, "applied");
      assert.equal(late.body.text, await s.text(REL));
      assert.deepEqual(await s.tasks(), [NEXT, REL]);
    });
  } finally { s.close(); }
  const t = await setup();
  try {
    await withMobile(t, async (send) => {
      const op = await doneOp(t, "aaaaaaaa-0001");
      await Promise.all([send(op), t.j.setTaskStatus(REL, "done"), send(op)]);
      assert.equal((await t.tasks()).filter((p) => p.includes("2026-12-30")).length, 1);
      assert.equal(t.j.index.tasks({ status: ["todo"] }).length, 1);
    });
  } finally { t.close(); }
});

test("iPhone: una edición encadenada sin la marca de serie no duplica", async () => {
  const s = await setup();
  try {
    await withMobile(s, async (send) => {
      const op = await doneOp(s, "aaaaaaaa-0001");
      const a = await send(op);
      const stale = op.text.replace("Regar las del balcón.", "Regar hoy.");
      assert.equal((await send({ opId: "aaaaaaaa-0002", kind: "edit", path: REL, baseHash: a.body.hash, text: stale })).status, 200);
      await s.j.setTaskStatus(REL, "todo");
      await s.j.setTaskStatus(REL, "done");
      assert.deepEqual(await s.tasks(), [NEXT, REL]);
    });
  } finally { s.close(); }
});

test("una tarea sin id escrita a mano tampoco se duplica", async () => {
  const s = await setup({ [REL]: TEXT.replace(`id: ${ID}\n`, "") });
  try {
    await withMobile(s, async (send) => {
      const op = await doneOp(s, "aaaaaaaa-0001");
      const a = await send(op);
      assert.equal(a.body.text, await s.text(REL));
      await send({ opId: "aaaaaaaa-0002", kind: "task", path: REL, baseHash: a.body.hash, text: iosMaterialize(a.body.text, "todo"), status: "todo" });
      await s.j.setTaskStatus(REL, "done");
      assert.deepEqual(await s.tasks(), [NEXT, REL]);
    });
  } finally { s.close(); }
});

test("si la siguiente ya estaba escrita (corte a medias), marcar solo completa el paso", async () => {
  const s = await setup();
  try {
    await s.j.setTaskStatus(REL, "done");
    await writeFile(path.join(s.v.root, REL), TEXT); // el proceso murió antes de guardar «hecha»
    await s.j.setTaskStatus(REL, "done");
    assert.deepEqual(await s.tasks(), [NEXT, REL]);
  } finally { s.close(); }
});

test("también crean la siguiente el formulario, el editor y el final de un foco", async () => {
  for (const way of ["form", "editor", "focus"] as const) {
    const s = await setup();
    try {
      const hash = (await s.j.vault.read(REL)).hash;
      if (way === "form") await s.j.updateTask(REL, { status: "done" }, hash);
      if (way === "editor") await s.j.saveNote(REL, TEXT.replace("status: todo", "status: done"), hash);
      if (way === "focus") { await s.j.startFocus({ taskPath: REL }); await s.j.endFocus({ done: true }); }
      assert.deepEqual(await s.tasks(), [NEXT, REL], way);
    } finally { s.close(); }
  }
});

test("descartar no crea nada, y una regla ilegible avisa sin inventar", async () => {
  const s = await setup({ [REL]: TEXT, "Tareas/Rara.md": "---\ntype: task\nstatus: todo\nrepeat: cada quincena\n---\n" });
  try {
    await s.j.setTaskStatus(REL, "dropped");
    const r = await s.j.setTaskStatus("Tareas/Rara.md", "done");
    assert.match(r.repeat?.warning ?? "", /No entiendo la repetición «cada quincena»/);
    assert.deepEqual(await s.tasks(), ["Tareas/Rara.md", REL]);
    assert.equal((await s.fm("Tareas/Rara.md")).status, "done");
  } finally { s.close(); }
});

test("sin repetición todo sigue igual: solo estado y done_at, y filas sin campos nuevos", async () => {
  const plain = TEXT.replace("repeat: cada semana\n", "").replace(/\nRegar[\s\S]*$/, "\nSin casillas.\n");
  const s = await setup({ [REL]: plain });
  try {
    const r = await s.j.setTaskStatus(REL, "done");
    assert.equal("repeat" in r, false);
    assert.equal(await s.text(REL), setFrontmatter(plain, s.j.taskStatusProps("done")));
    await s.j.setTaskStatus(REL, "todo");
    assert.equal(await s.text(REL), setFrontmatter(setFrontmatter(plain, s.j.taskStatusProps("done")), s.j.taskStatusProps("todo")));
    assert.deepEqual(await s.tasks(), [REL]);
    const [row] = s.j.index.tasks();
    assert.equal("steps" in row, false);
    assert.equal("repeat" in row, false);
    await withMobile(s, async (send) => {
      const op = await doneOp(s, "aaaaaaaa-0001");
      const a = await send(op);
      assert.equal(a.body.text, setFrontmatter(op.text, s.j.taskStatusProps("done")));
      const late = await send({ ...op, opId: "aaaaaaaa-0002" });
      assert.equal(late.status, 409, "el conflicto de una tarea normal se trata como antes");
    });
  } finally { s.close(); }
});

test("las listas llevan la repetición y el avance de las casillas", async () => {
  const s = await setup();
  try {
    const [row] = s.j.index.tasks();
    assert.deepEqual([row.repeat, row.steps], ["cada semana", { done: 1, total: 2 }]);
  } finally { s.close(); }
});

test("Deshacer de Kio revierte la tarea hecha y la repetición creada", async () => {
  const s = await setup();
  try {
    const r = await s.call("set_task_status", { path: REL, status: "done" });
    assert.equal(r.json.repeat.next.due, "2026-12-30");
    const rec = await s.undo.undo(r.undoId!);
    assert.equal(rec.warnings, undefined);
    assert.equal(await s.text(REL), TEXT);
    assert.deepEqual(await s.tasks(), [REL]);
    await s.j.setTaskStatus(REL, "done");
    assert.deepEqual(await s.tasks(), [NEXT, REL], "tras deshacer se puede volver a completar");
  } finally { s.close(); }
});

test("Deshacer no borra la nueva si ya la cambiaste: revierte la original y avisa", async () => {
  for (const [how, whole] of [["texto", false], ["texto", true], ["enlace", false], ["nombre", false]] as const) {
    const s = await setup();
    try {
      const r = await s.call("set_task_status", { path: REL, status: "done" });
      let kept = NEXT;
      if (how === "texto") { const n = await s.j.vault.read(NEXT); await s.j.saveNote(NEXT, n.text + "mi apunte\n", n.hash); }
      if (how === "enlace") await s.j.createNote({ title: "Jardín", body: `Ver [[${NEXT.slice(0, -3)}]]\n` });
      if (how === "nombre") kept = (await s.j.renameNote(NEXT, { title: "Otra" }, (await s.j.vault.read(NEXT)).hash)).path;
      const mine = await s.text(kept);
      const rec = whole ? (await s.undo.undoSession(s.s.id))[0] : await s.undo.undo(r.undoId!);
      assert.match((rec.warnings ?? []).join(" "), /la dejo como está/, how);
      assert.equal(await s.text(REL), TEXT, how);
      assert.equal(await s.text(kept), mine, how);
      await s.j.setTaskStatus(REL, "done");
      assert.deepEqual(await s.tasks(), [kept, REL].sort(), how);
    } finally { s.close(); }
  }
});

test("Kio reabre y deshacer esa acción devuelve las dos", async () => {
  const s = await setup();
  try {
    await s.j.setTaskStatus(REL, "done");
    const done = await s.text(REL), next = await s.text(NEXT);
    const r = await s.call("set_task_status", { path: REL, status: "todo" });
    assert.deepEqual(await s.tasks(), [REL]);
    await s.undo.undo(r.undoId!);
    assert.equal(await s.text(REL), done);
    assert.equal(await s.text(NEXT), next);
  } finally { s.close(); }
});

test("un borrador confirmado crea la siguiente y su Deshacer la retira", async () => {
  const s = await setup();
  try {
    const hash = (await s.j.vault.read(REL)).hash;
    const p = await s.j.createProposal({ source: "assistant", title: "Hecha", rationale: "x", ops: [{ op: "setProp", path: REL, before: hash, props: s.j.taskStatusProps("done") }] });
    assert.deepEqual(await s.tasks(), [REL], "un borrador no escribe");
    await s.j.applyProposal(p.id);
    assert.deepEqual(await s.tasks(), [NEXT, REL]);
    const [rec] = await s.undo.list();
    await s.undo.undo(rec.id);
    assert.deepEqual(await s.tasks(), [REL]);
    assert.equal(await s.text(REL), TEXT);
  } finally { s.close(); }
});

test("privacidad: con la carpeta excluida la siguiente queda dentro; con solo el archivo excluido no se crea", async () => {
  const folder = await setup({ "Privado/Regar.md": TEXT }, ["Privado/"]);
  try {
    const r = await folder.j.setTaskStatus("Privado/Regar.md", "done");
    assert.equal(r.repeat?.next?.path, "Privado/Regar 2026-12-30.md");
  } finally { folder.close(); }
  const file = await setup({ [REL]: TEXT }, [REL]);
  try {
    const r = await file.j.setTaskStatus(REL, "done");
    assert.match(r.repeat?.warning ?? "", /privada/);
    assert.deepEqual(await file.tasks(), [REL]);
  } finally { file.close(); }
});

test("captura: «cada lunes» crea la tarea con su regla y lo que no se entiende se avisa", async () => {
  const s = await setup({});
  try {
    const a = await s.j.capture("t Sacar la basura cada lunes");
    const fm = await s.fm(a.path);
    assert.deepEqual([a.path, fm.repeat, fm.due], ["Tareas/Sacar la basura.md", "cada lunes", "2026-12-28"]);
    const b = await s.j.capture("t Cambiar el filtro 3 días después de hacerla");
    assert.deepEqual([(await s.fm(b.path)).repeat, (await s.fm(b.path)).due], ["cada 3 días después de hacerla", undefined]);
    const c = await s.j.capture("t Pagar el alquiler cada mes el día 1 !5/1");
    assert.deepEqual([(await s.fm(c.path)).repeat, (await s.fm(c.path)).due], ["cada mes el día 1", "2027-01-05"]);
    const d = await s.j.capture("t Podar cada dos semanas");
    assert.equal((await s.fm(d.path)).repeat, undefined);
    assert.equal(d.path, "Tareas/Podar cada dos semanas.md", "no se pierde el texto");
    assert.match(d.warnings.join(" "), /No entendí la repetición «cada dos semanas»/);
    const e = await s.j.capture("Regar cada lunes");
    assert.equal(e.kind, "capture");
    assert.equal((await s.fm(e.path)).repeat, undefined);
  } finally { s.close(); }
});

test("Kio crea y cambia repeticiones; una regla que no entiende se pregunta", async () => {
  const s = await setup({});
  try {
    const a = await s.call("create_task", { title: "Basura", repeat: "todos los lunes" });
    assert.deepEqual([(await s.fm(a.json.path)).repeat, (await s.fm(a.json.path)).due], ["cada lunes", "2026-12-28"]);
    const bad = await s.call("create_task", { title: "Filtro", repeat: "cada quincena" });
    assert.equal(bad.isError, true);
    assert.match(bad.text, /Pregunta/);
    assert.deepEqual(await s.tasks(), [a.json.path]);
    const badProps = await s.call("set_props", { path: a.json.path, props: { repeat: "cada 3 días" } });
    assert.equal(badProps.isError, true);
    s.s.directWrites = 0;
    await s.call("set_props", { path: a.json.path, props: { repeat: "cada mes" } });
    assert.equal((await s.fm(a.json.path)).repeat, "cada mes");
    const cap = await s.j.capture("Regar las plantas cada lunes");
    s.s.directWrites = 0;
    const c = await s.call("convert_capture", { path: cap.path, kind: "task", title: "Regar las plantas", repeat: "cada lunes" });
    assert.deepEqual([(await s.fm(c.json.path)).repeat, (await s.fm(c.json.path)).due], ["cada lunes", "2026-12-28"]);
    assert.match(await readFile(path.join(s.v.root, c.json.path), "utf8"), /Regar las plantas cada lunes|Regar las plantas/);
  } finally { s.close(); }
});

test("privacidad: el aviso no nombra la siguiente y desde fuera no se retira una que hiciste privada", async () => {
  const s = await setup({ [REL]: TEXT }, [NEXT, "Privado/"]);
  try {
    // La siguiente nace visible y después se excluye por su nombre.
    await s.j.vault.writeInternal("mobile.json", JSON.stringify({ exclude: ["Privado/"] }));
    await s.j.setTaskStatus(REL, "done");
    await s.j.vault.writeInternal("mobile.json", JSON.stringify({ exclude: [NEXT] }));
    const r = await s.j.setTaskStatus(REL, "todo");
    assert.deepEqual(r.repeat, undefined, "ni se retira ni se menciona");
    assert.ok(s.j.vault.exists(NEXT));
  } finally { s.close(); }
  const t = await setup();
  try {
    await t.j.setTaskStatus(REL, "done");
    await t.j.renameNote(NEXT, { title: "Nombre reservado", folder: "Privado" }, (await t.j.vault.read(NEXT)).hash);
    const r = await t.j.setTaskStatus(REL, "todo");
    assert.match(r.repeat?.warning ?? "", /la dejo como está/);
    assert.doesNotMatch(r.repeat?.warning ?? "", /reservado/);
  } finally { t.close(); }
});

test("iPhone: desmarcar y después enviar una edición que aún lleva la marca no pierde la serie", async () => {
  const s = await setup();
  try {
    await withMobile(s, async (send) => {
      const a = await send(await doneOp(s, "aaaaaaaa-0001"));
      const reopened = iosMaterialize(a.body.text, "todo");
      const b = await send({ opId: "aaaaaaaa-0002", kind: "task", path: REL, baseHash: a.body.hash, text: reopened, status: "todo" });
      // La app encadena la edición sobre su copia, que aún tiene `repeat_next`.
      assert.equal((await send({ opId: "aaaaaaaa-0003", kind: "edit", path: REL, baseHash: b.body.hash, text: reopened + "apunte\n" })).status, 200);
      const r = await s.j.setTaskStatus(REL, "done");
      assert.equal(r.repeat?.warning, undefined);
      assert.deepEqual(await s.tasks(), [NEXT, REL]);
    });
  } finally { s.close(); }
});

test("una siguiente que borraste no vuelve aunque se haya perdido la marca; la retirada por Deshacer sí puede volver", async () => {
  const s = await setup();
  try {
    await s.j.setTaskStatus(REL, "done");
    await s.j.deleteNote(NEXT);
    await writeFile(path.join(s.v.root, REL), TEXT); // una copia vieja sin la marca
    await s.j.setTaskStatus(REL, "done");
    assert.deepEqual(await s.tasks(), [REL]);
  } finally { s.close(); }
  const t = await setup();
  try {
    const r = await t.call("set_task_status", { path: REL, status: "done" });
    const marked = await t.text(REL);
    await t.undo.undo(r.undoId!);
    await writeFile(path.join(t.v.root, REL), marked.replace("status: done", "status: todo")); // copia vieja con la marca
    await t.j.setTaskStatus(REL, "done");
    assert.deepEqual(await t.tasks(), [NEXT, REL]);
  } finally { t.close(); }
  // Deshacer una reapertura devuelve la siguiente; si luego la borras tú, no vuelve.
  const u = await setup();
  try {
    await u.j.setTaskStatus(REL, "done");
    const r = await u.call("set_task_status", { path: REL, status: "todo" });
    await u.undo.undo(r.undoId!);
    await u.j.deleteNote(NEXT);
    await u.j.setTaskStatus(REL, "todo");
    await u.j.setTaskStatus(REL, "done");
    assert.deepEqual(await u.tasks(), [REL]);
  } finally { u.close(); }
});
