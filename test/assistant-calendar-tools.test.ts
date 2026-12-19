import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { SessionRegistry } from "../src/assistant/session.ts";
import { AssistantTools } from "../src/assistant/tools.ts";
import { UndoStore } from "../src/assistant/undo.ts";
import { Kioku } from "../src/core/kioku.ts";
import { tmpVault } from "./helpers.ts";

const day = "2026-11-05";
const activity = { id: "cita-0001", title: "Reunión", kind: "event" as const, start: `${day}T10:00`, end: `${day}T11:00` };

async function setup(t: TestContext, exclude: string[] = []) {
  const { root, cleanup } = tmpVault();
  const j = await Kioku.open({ root, now: () => new Date(`${day}T10:30:00`) });
  t.after(() => { j.close(); cleanup(); });
  const undo = new UndoStore(j);
  const tools = new AssistantTools(j, undo, { exclude });
  const s = new SessionRegistry().open();
  const call = (name: string, args: unknown) => tools.call(s, name, args);
  return { j, tools, undo, s, call };
}

test("update_event mueve y renombra la cita elegida en list_events, con un único Deshacer", async (t) => {
  const { j, call, undo, tools } = await setup(t);
  const item = await j.calendar.create(activity);
  const other = await j.calendar.create({ ...activity, id: "cita-0002" });
  const before = await j.readNote(item.path);
  const [target] = JSON.parse((await call("list_events", { from: day })).text);
  assert.equal(target.hash, before.hash);
  const changes = { title: "Reunión anual", start: "2026-11-06T09:30", end: "2026-11-06T10:30" };
  const r = await call("update_event", { path: target.path, hash: target.hash, ...changes });
  assert.ok(r.undoId, r.text);
  assert.equal(tools.specs().find((x) => x.name === "update_event")?.level, "auto");
  assert.deepEqual(j.calendar.range(day, day).items, [other]);
  const [moved] = j.calendar.range("2026-11-06", "2026-11-06").items;
  assert.deepEqual(moved, { ...item, ...changes, hash: JSON.parse(r.text).hash, state: "pending" });
  await undo.undo(r.undoId);
  assert.equal((await j.readNote(item.path)).text, before.text);
});

test("update_event valida el intervalo completo, el tipo de nota y la versión; no aplica cambios parciales", async (t) => {
  const { j, call, s, undo } = await setup(t);
  const { path, hash } = await j.calendar.create(activity);
  const note = await j.createNote({ title: "Nota" });
  for (const changes of [
    {}, { title: " " }, { title: "Cambio", start: activity.end }, { end: "2026-02-30T12:00" },
    { title: "Cambio", end: null }, { title: "Cambio", kind: "block" }, { title: "Cambio", hash: undefined },
    { path: note.path, hash: note.hash, title: "Cambio" },
  ]) {
    const r = await call("update_event", { path, hash, ...changes });
    assert.equal(r.isError, true, r.text);
  }
  assert.equal((await j.readNote(path)).hash, hash);
  assert.equal((await j.readNote(note.path)).hash, note.hash);
  const edited = await j.setProps(path, { title: "Edición manual" });
  const conflict = await call("update_event", { path, hash, title: "Cambio" });
  assert.equal(conflict.isError, true);
  assert.match(conflict.text, /cambió/);
  assert.equal((await j.readNote(path)).hash, edited.hash);
  assert.equal(s.touched.size, 0);
  assert.deepEqual(await undo.list(), []);
});

test("update_event conserva lo no indicado al mover solo el inicio", async (t) => {
  const { j, call, undo } = await setup(t);
  const item = await j.calendar.create({ ...activity, id: "cita-0003", kind: "block" });
  const r = await call("update_event", { path: item.path, hash: item.hash, start: `${day}T10:30` });
  assert.ok(r.undoId, r.text);
  const out = JSON.parse(r.text);
  assert.equal(out.title, activity.title);
  assert.equal(out.start, `${day}T10:30`);
  assert.equal(out.end, activity.end);
  assert.equal(j.calendar.range(day, day).items[0].hash, out.hash);
  await undo.undo(r.undoId);
  assert.equal(j.calendar.range(day, day).items[0].start, activity.start);
});

test("complete_event completa un bloque con Deshacer; rechaza eventos y versiones viejas sin tocar nada", async (t) => {
  const { j, call, undo, tools, s } = await setup(t);
  const block = await j.calendar.create({ id: "bloque-0001", title: "Estudiar", kind: "block", start: `${day}T09:00`, end: `${day}T10:00` });
  const event = await j.calendar.create({ ...activity, id: "cita-0004" });
  for (const [changes, expected] of [
    [{ path: event.path, hash: event.hash }, /evento/i],
    [{ path: block.path, hash: "0".repeat(64) }, /cambió/],
    [{ path: block.path }, /hash/i],
  ] as const) {
    const bad = await call("complete_event", changes);
    assert.equal(bad.isError, true, bad.text);
    assert.match(bad.text, expected);
  }
  assert.equal(s.touched.size, 0);
  assert.deepEqual(await undo.list(), []);
  assert.equal((await j.readNote(block.path)).hash, block.hash);
  assert.equal((await j.readNote(event.path)).hash, event.hash);
  const done = await call("complete_event", { path: block.path, hash: block.hash });
  assert.ok(done.undoId, done.text);
  assert.equal(tools.specs().find((x) => x.name === "complete_event")?.level, "auto");
  const out = JSON.parse(done.text);
  assert.equal(out.state, "done");
  const cur = j.calendar.range(day, day).items.find((i) => i.path === block.path)!;
  assert.equal(cur.state, "done");
  assert.equal(out.hash, cur.hash);
  await undo.undo(done.undoId!);
  const back = j.calendar.range(day, day).items.find((i) => i.path === block.path)!;
  assert.equal(back.done_at, undefined);
  assert.equal(back.hash, block.hash);
});

test("update_event y complete_event respetan exclusiones y privacidad móvil sin filtrar relaciones privadas", async (t) => {
  const { j, tools, undo, s } = await setup(t, ["Privado/"]);
  const task = await j.createNote({ title: "Tarea secreta", type: "task", folder: "Privado", fm: { status: "todo" } });
  const item = await j.calendar.create({ ...activity, id: "cita-0005", kind: "block", taskPath: task.path });
  const mobile = new SessionRegistry().open("mobile");
  const noEx = await tools.call(mobile, "complete_event", { path: item.path, hash: item.hash });
  assert.equal(noEx.isError, true);
  const blocked = await tools.call(mobile, "complete_event", { path: item.path, hash: item.hash }, ["Calendario/"]);
  assert.equal(blocked.isError, true, blocked.text);
  assert.match(blocked.text, /excluida|privada/i);
  assert.equal(mobile.touched.size, 0);
  assert.deepEqual(await undo.list(), []);
  assert.equal((await j.readNote(item.path)).hash, item.hash);
  const r = await tools.call(s, "update_event", { path: item.path, hash: item.hash, title: "Reunión nueva" });
  assert.ok(!r.isError, r.text);
  const out = JSON.parse(r.text);
  assert.equal(out.taskPath, null);
  assert.doesNotMatch(r.text, /Tarea secreta|Privado/);
  const done = await tools.call(s, "complete_event", { path: item.path, hash: out.hash });
  assert.ok(!done.isError, done.text);
});

test("delete_event cancela un evento o bloque: a la papelera, con Deshacer, misma política que las demás herramientas de calendario", async (t) => {
  const { j, call, undo, tools, s } = await setup(t);
  const item = await j.calendar.create({ ...activity, id: "cita-0006" });
  const note = await j.createNote({ title: "Nota" });
  const before = await j.readNote(item.path);
  for (const [args, expected] of [
    [{ path: item.path, hash: "0".repeat(64) }, /cambió/],
    [{ path: item.path }, /hash/i],
    [{ path: note.path, hash: note.hash }, /calendario/i],
  ] as const) {
    const bad = await call("delete_event", args);
    assert.equal(bad.isError, true, bad.text);
    assert.match(bad.text, expected);
  }
  assert.equal(s.touched.size, 0);
  assert.deepEqual(await undo.list(), []);
  const r = await call("delete_event", { path: item.path, hash: item.hash });
  assert.ok(r.undoId, r.text);
  assert.equal(tools.specs().find((x) => x.name === "delete_event")?.level, "auto");
  assert.deepEqual(j.calendar.range(day, day).items, [], "ya no está en la agenda");
  assert.ok((await j.listTrash()).some((x) => x.path === item.path), "está en la papelera");
  assert.equal(JSON.parse(r.text).deleted, item.path);
  const [rec] = await undo.list();
  assert.match(rec.summary, /Cancelar el evento «Reunión»/);
  await undo.undo(r.undoId!);
  assert.equal((await j.readNote(item.path)).text, before.text, "Deshacer la devuelve igual");
  assert.equal(j.calendar.range(day, day).items.length, 1);
});
