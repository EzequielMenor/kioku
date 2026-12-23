import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { SessionRegistry } from "../src/assistant/session.ts";
import { AssistantTools } from "../src/assistant/tools.ts";
import { UndoStore } from "../src/assistant/undo.ts";
import { Kioku } from "../src/core/kioku.ts";
import { TOOL_GROUPS } from "../src/assistant/tool-groups.ts";
import { tmpVault } from "./helpers.ts";

async function setup(t: TestContext) {
  const { root, cleanup } = tmpVault();
  const j = await Kioku.open({ root, now: () => new Date("2026-03-03T09:00:00") });
  t.after(() => { j.close(); cleanup(); });
  const undo = new UndoStore(j);
  const tools = new AssistantTools(j, undo, { exclude: [] });
  const s = new SessionRegistry().open();
  const call = (name: string, args: unknown) => tools.call(s, name, args);
  return { j, tools, undo, s, call };
}

test("Kio: create_event entiende repetición semanal, todo el día y zona horaria con las herramientas existentes", async (t) => {
  const { j, call, tools } = await setup(t);
  assert.ok(tools.specs().find((x) => x.name === "create_event")?.inputSchema);
  const weekly = await call("create_event", { title: "Reunión", start: "2026-03-03T10:00", end: "2026-03-03T11:00", repeat: "FREQ=WEEKLY;BYDAY=TU" });
  assert.ok(weekly.undoId, weekly.text);
  const allDay = await call("create_event", { title: "Vacaciones", start: "2026-08-01", end: "2026-08-08", all_day: true });
  assert.ok(allDay.undoId, allDay.text);
  const birthday = await call("create_event", { title: "Cumpleaños de Ana", start: "2026-05-03", end: "2026-05-04", all_day: true, repeat: "FREQ=YEARLY;BYMONTH=5;BYMONTHDAY=3" });
  assert.ok(birthday.undoId, birthday.text);
  const zoned = await call("create_event", { title: "Madrid", start: "2026-03-03T09:00", end: "2026-03-03T10:00", timezone: "Europe/Madrid" });
  assert.ok(zoned.undoId, zoned.text);
  const madrid = JSON.parse((await call("list_events", { from: "2026-03-03", to: "2026-03-03" })).text) as { title: string; tz?: string }[];
  assert.equal(madrid.find((e) => e.title === "Madrid")?.tz, "Europe/Madrid");

  const list = JSON.parse((await call("list_events", { from: "2026-03-03", to: "2026-03-10" })).text) as { path: string; title: string; occurrence?: string; repeat?: string; seriesPath?: string }[];
  const reuniones = list.filter((e) => e.title === "Reunión");
  assert.equal(reuniones.length, 2, "todas las semanas en el rango");
  assert.ok(reuniones.every((e) => e.repeat === "FREQ=WEEKLY;BYDAY=TU" && e.occurrence && e.seriesPath));
  const vac = JSON.parse((await call("list_events", { from: "2026-08-04", to: "2026-08-04" })).text) as { title: string; all_day?: boolean; start: string; end: string }[];
  const foundVac = vac.find((e) => e.title === "Vacaciones");
  assert.equal(foundVac?.all_day, true);
  assert.equal(foundVac?.start, "2026-08-01T00:00");
  assert.equal(foundVac?.end, "2026-08-08T00:00");
  const cumple = JSON.parse((await call("list_events", { from: "2027-05-03", to: "2027-05-03" })).text) as { title: string; all_day?: boolean }[];
  assert.equal(cumple.find((e) => e.title === "Cumpleaños de Ana")?.all_day, true);
  // Una regla que no se entiende no se inventa: error claro antes de escribir.
  const bad = await call("create_event", { title: "Mal", start: "2026-03-03T10:00", end: "2026-03-03T11:00", repeat: "FREQ=NOPE" });
  assert.equal(bad.isError, true);
  assert.match(bad.text, /repetición|FREQ|No entiendo/i);
  assert.equal(j.index.listNotes({ type: "block", limit: 100 }).filter((n) => n.title === "Mal").length, 0);
});

test("Kio: en una serie, mover/cambiar/cancelar/terminar exige scope y una ocurrencia no toca a las demás", async (t) => {
  const { j, call, undo } = await setup(t);
  await call("create_event", { title: "Clase", kind: "block", start: "2026-03-03T10:00", end: "2026-03-03T11:00", repeat: "FREQ=WEEKLY;BYDAY=TU" });
  const list = JSON.parse((await call("list_events", { from: "2026-03-03", to: "2026-03-17" })).text) as { path: string; title: string; hash: string; occurrence: string; start: string; seriesPath: string }[];
  const second = list.find((e) => e.occurrence === "2026-03-10T10:00")!;

  // Un cliente antiguo con solo la ruta de la nota y el hash no cambia toda la serie: claro y sin escribir.
  for (const [name, args] of [
    ["update_event", { path: second.seriesPath, hash: second.hash, title: "Otra" }],
    ["complete_event", { path: second.seriesPath, hash: second.hash }],
    ["delete_event", { path: second.seriesPath, hash: second.hash }],
  ] as const) {
    const r = await call(name, args);
    assert.equal(r.isError, true, `${name}: ${r.text}`);
    assert.match(r.text, /se repite|occurrence|series/i);
  }

  const moved = await call("update_event", { path: second.path, hash: second.hash, title: "Clase especial", start: "2026-03-11T12:00", end: "2026-03-11T13:00", scope: "occurrence", occurrence: second.occurrence });
  assert.ok(moved.undoId, moved.text);
  assert.equal(JSON.parse(moved.text).title, "Clase especial");
  const again = JSON.parse((await call("list_events", { from: "2026-03-03", to: "2026-03-17" })).text) as { title: string; occurrence: string; start: string; path: string; hash: string }[];
  assert.deepEqual(again.filter((e) => e.occurrence === "2026-03-03T10:00" || e.occurrence === "2026-03-17T10:00").map((e) => e.title), ["Clase", "Clase"]);
  assert.equal(again.find((e) => e.occurrence === "2026-03-10T10:00")?.start, "2026-03-11T12:00");

  const first = again.find((e) => e.occurrence === "2026-03-03T10:00")!;
  const done = await call("complete_event", { path: first.path, hash: first.hash, scope: "occurrence", occurrence: "2026-03-03T10:00" });
  assert.ok(done.undoId, done.text);
  const afterDone = JSON.parse((await call("list_events", { from: "2026-03-03", to: "2026-03-17" })).text) as { occurrence: string; state: string; path: string; hash: string }[];
  assert.equal(afterDone.find((e) => e.occurrence === "2026-03-03T10:00")?.state, "done");
  assert.notEqual(afterDone.find((e) => e.occurrence === "2026-03-17T10:00")?.state, "done");

  const third = afterDone.find((e) => e.occurrence === "2026-03-17T10:00")!;
  const del = await call("delete_event", { path: third.path, hash: third.hash, scope: "occurrence", occurrence: "2026-03-17T10:00" });
  assert.ok(del.undoId, del.text);
  const afterDel = JSON.parse((await call("list_events", { from: "2026-03-17", to: "2026-03-17" })).text) as { occurrence: string }[];
  assert.equal(afterDel.length, 0);
  // Deshacer devuelve la ocurrencia cancelada.
  await undo.undo(del.undoId!);
  assert.equal(j.calendar.range("2026-03-17", "2026-03-17").items.length, 1);
});

test("Kio: las herramientas de agenda se ofrecen para cumpleaños, vacaciones y repeticiones", () => {
  for (const message of ["reunión cada martes a las 10", "cumpleaños de Ana el 3 de mayo", "vacaciones del 1 al 7 de agosto"]) {
    assert.match(message.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase(), TOOL_GROUPS.agenda.when, message);
  }
});
