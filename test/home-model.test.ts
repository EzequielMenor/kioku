// Inicio (escritorio): qué dice cada acceso y qué cuenta como «tu día».
import { test } from "node:test";
import assert from "node:assert/strict";
import { basesLine, calendarLine, dayItems, itemNote, itemTime, kioLine, notesLine, projectsLine, tasksLine, tomorrowText } from "../web/src/home-model.ts";
import type { CalendarEntry, NoteListItem, ResumeCard, TaskRow } from "../web/src/types.ts";

const DAY = "2026-12-25", NEXT = "2026-12-26"; // viernes
const it = (title: string, start: string, end: string, o: Partial<CalendarEntry> = {}) => ({ path: `Calendario/${title}.md`, title, start, end, state: "pending", kind: "event", ...o }) as CalendarEntry;
const task = (o: Partial<TaskRow> = {}) => ({ path: "Tareas/x.md", title: "x", status: "todo", due: null, priority: null, projectPath: null, projectTitle: null, doneAt: null, ...o }) as TaskRow;
const note = (path: string, mtime: number, type = "note") => ({ path, title: path.split("/").pop()!.replace(".md", ""), type, mtime }) as NoteListItem;
const project = (title: string, status = "active") => ({ project: { path: `Proyectos/${title}.md`, title, status }, open: [] }) as unknown as ResumeCard;

test("tu día: todo el día primero, luego por hora; entra lo que viene de ayer salvo que acabara a medianoche", () => {
  const items = [
    it("tarde", `${DAY}T17:00`, `${DAY}T18:00`), it("mañana", `${NEXT}T09:00`, `${NEXT}T10:00`), it("noche", "2026-12-24T23:00", `${DAY}T01:00`),
    it("ayer", "2026-12-24T22:00", `${DAY}T00:00`), it("fiesta", `${DAY}T00:00`, `${NEXT}T00:00`, { all_day: true }), it("pronto", `${DAY}T09:30`, `${DAY}T11:00`, { state: "active" }),
  ];
  const day = dayItems(items, DAY);
  assert.deepEqual(day.map((i) => i.title), ["fiesta", "noche", "pronto", "tarde"]);
  assert.deepEqual(day.map((i) => [itemTime(i, DAY), itemNote(i)]), [["Todo el día", ""], ["Desde ayer", "2 h"], ["09:30", "ahora"], ["17:00", "1 h"]]);
});

test("mañana: cuántas cosas y desde cuándo", () => {
  assert.equal(tomorrowText([], DAY), "Nada en el calendario");
  assert.equal(tomorrowText([it("a", `${NEXT}T12:00`, `${NEXT}T13:00`)], DAY), "1 cosa, a las 12:00");
  assert.equal(tomorrowText([it("b", `${NEXT}T12:00`, `${NEXT}T13:00`), it("a", `${NEXT}T10:00`, `${NEXT}T11:00`)], DAY), "2 cosas, desde las 10:00");
  assert.equal(tomorrowText([it("f", `${NEXT}T00:00`, "2026-12-27T00:00", { all_day: true })], DAY), "1 cosa, todo el día");
});

test("tareas: lo urgente manda; si no, cuántas hay y la próxima", () => {
  assert.deepEqual(tasksLine([task({ status: "done", due: DAY })], DAY), { text: "Nada pendiente" });
  assert.deepEqual(tasksLine([task({ due: DAY }), task({ due: `${DAY}T10:00` }), task({ due: "2026-12-22" }), task()], DAY), { text: "2 para hoy · 1 vencida", bad: true });
  assert.deepEqual(tasksLine([task({ due: DAY })], DAY), { text: "1 para hoy" });
  assert.equal(tasksLine([task({ due: "2026-12-29" }), task({ due: NEXT })], DAY).text, "2 abiertas · la próxima, mañana");
  assert.equal(tasksLine([task({ due: "2026-12-27" })], DAY).text, "1 abierta · la próxima, el domingo");
  assert.match(tasksLine([task({ due: "2027-01-12" })], DAY).text, /la próxima, el 12 ene/);
  assert.equal(tasksLine([task()], DAY).text, "1 abierta · sin fecha");
});

test("proyectos, bases, calendario y Kio: singular, plural y vacío", () => {
  assert.deepEqual([projectsLine([]), projectsLine([project("A", "paused")]), projectsLine([project("A"), project("B", "done")]), projectsLine([project("A"), project("B")])].map((l) => l.text),
    ["Ninguno todavía", "Ninguno activo", "1 activo · A", "2 activos"]);
  assert.deepEqual([basesLine(0, null), basesLine(1, null), basesLine(3, null), basesLine(3, { done: 1, total: 3 })].map((l) => l.text), ["Ninguna todavía", "1 base", "3 bases", "Hábitos de hoy: 1 de 3"]);
  assert.deepEqual([calendarLine(0), calendarLine(1), calendarLine(3), kioLine(0), kioLine(1), kioLine(2)].map((l) => l.text),
    ["Nada hoy", "1 cosa hoy", "3 cosas hoy", "Nada pendiente", "1 propuesta por revisar", "2 propuestas por revisar"]);
});

test("notas: la última es tuya, no del diario de Kio, de una base ni una tarea", () => {
  const notes = [note("Notas/Vieja.md", 1), note("Notas/Ideas.md", 5), note("Kio/Diario/2026-12-25.md", 9), note("Biblia/Rut.md", 8), note("Tareas/T.md", 10, "task")];
  const bases = [{ path: "Bases/Biblia.md", title: "Biblia", source: { folder: "Biblia" } }];
  assert.equal(notesLine(notes, bases).text, "Última: Ideas");
  assert.equal(notesLine([], []).text, "Ninguna todavía");
});
