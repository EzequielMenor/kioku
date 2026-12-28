import { test } from "node:test";
import assert from "node:assert/strict";
import { planDay, slotConflicts, type PlanItem, type PlanTask } from "../src/core/day-plan.ts";

const DAY = "2026-06-15";
const NEXT = "2026-06-16";
const at = (h: number, m = 0, day = 15) => new Date(2026, 5, day, h, m);
const l = (time: string, day = DAY) => `${day}T${time}`;

const task = (path: string, estimate: number | null = 60, over: Partial<PlanTask> = {}): PlanTask => ({
  path, title: path, status: "todo", due: null, estimate, ...over,
});
const item = (start: string, end: string, over: Partial<PlanItem> = {}): PlanItem => ({
  kind: "event", start, end, ...over,
});

test("día vacío: coloca desde las 9:00", () => {
  const plan = planDay({ tasks: [task("a.md", 60)], items: [], now: at(8) });
  assert.equal(plan.date, DAY);
  assert.deepEqual(plan.unplaced, []);
  assert.deepEqual(plan.slots, [{
    taskPath: "a.md", title: "a.md", start: l("09:00"), end: l("10:00"),
    minutes: 60, estimated: false, overdue: false, projectTitle: null,
  }]);
});

test("citas solapadas no abren huecos falsos", () => {
  const items = [
    item(l("10:00"), l("11:00")),
    item(l("10:30"), l("11:30")),
  ];
  // 90 min antes de las 10:00 no caben con margen; tras el fin real (11:30) empieza 11:45.
  const plan = planDay({ tasks: [task("a.md", 90)], items, now: at(8) });
  assert.equal(plan.slots[0]!.start, l("11:45"));
  assert.equal(plan.slots[0]!.end, l("13:15"));
});

test("margen de 10 min antes y después de una cita", () => {
  const items = [item(l("10:00"), l("11:00"))];
  // 50 min caben justo hasta las 9:50.
  const before = planDay({ tasks: [task("a.md", 50)], items, now: at(8) });
  assert.deepEqual([before.slots[0]!.start, before.slots[0]!.end], [l("09:00"), l("09:50")]);
  // 60 min ya no caben antes; después empieza en el primer cuarto tras 11:10.
  const after = planDay({ tasks: [task("b.md", 60)], items, now: at(8) });
  assert.deepEqual([after.slots[0]!.start, after.slots[0]!.end], [l("11:15"), l("12:15")]);
  // Cita que termina a las 10:00 y ahora son las 9:00: no empieza hasta 10:15.
  const later = planDay({
    tasks: [task("c.md", 30)],
    items: [item(l("08:00"), l("10:00"))],
    now: at(9),
  });
  assert.equal(later.slots[0]!.start, l("10:15"));
});

test("redondea la hora actual al siguiente cuarto de hora", () => {
  const plan = planDay({ tasks: [task("a.md", 30)], items: [], now: at(10, 7) });
  assert.deepEqual([plan.slots[0]!.start, plan.slots[0]!.end], [l("10:15"), l("10:45")]);
  const exact = planDay({ tasks: [task("a.md", 30)], items: [], now: at(10, 0) });
  assert.equal(exact.slots[0]!.start, l("10:00"));
});

test("a las 20:50 ya no cabe nada", () => {
  const plan = planDay({ tasks: [task("a.md", 10)], items: [], now: at(20, 50) });
  assert.deepEqual(plan.slots, []);
  assert.deepEqual(plan.unplaced, [{ taskPath: "a.md", title: "a.md", minutes: 10, reason: "no-gap" }]);
});

test("antes de las 9:00 empieza a las 9:00", () => {
  const plan = planDay({ tasks: [task("a.md", 30)], items: [], now: at(7, 30) });
  assert.equal(plan.slots[0]!.start, l("09:00"));
});

test("día lleno: todo queda sin hueco", () => {
  const plan = planDay({
    tasks: [task("a.md", 30)],
    items: [item(l("09:00"), l("21:00"))],
    now: at(8),
  });
  assert.deepEqual(plan.slots, []);
  assert.equal(plan.unplaced[0]!.reason, "no-gap");
});

test("sin estimación usa 30 min y lo indica", () => {
  for (const estimate of [null, 0, -5, Number.NaN]) {
    const plan = planDay({ tasks: [task("a.md", estimate)], items: [], now: at(8) });
    assert.equal(plan.slots[0]!.minutes, 30);
    assert.equal(plan.slots[0]!.estimated, true);
    assert.deepEqual([plan.slots[0]!.start, plan.slots[0]!.end], [l("09:00"), l("09:30")]);
  }
  const withEst = planDay({ tasks: [task("b.md", 45)], items: [], now: at(8) });
  assert.equal(withEst.slots[0]!.estimated, false);
});

test("tarea larga que no cabe no bloquea a una corta", () => {
  const plan = planDay({
    tasks: [task("larga.md", 300, { title: "Larga" }), task("corta.md", 60, { title: "Corta" })],
    items: [item(l("09:00"), l("18:00"))],
    now: at(8),
  });
  assert.deepEqual(plan.unplaced, [{ taskPath: "larga.md", title: "Larga", minutes: 300, reason: "no-gap" }]);
  assert.equal(plan.slots.length, 1);
  assert.equal(plan.slots[0]!.taskPath, "corta.md");
  assert.equal(plan.slots[0]!.start, l("18:15"));
});

test("ignora tareas que ya tienen un bloque hoy, hecho o no", () => {
  const items = [
    item(l("10:00"), l("11:00"), { kind: "block", taskPath: "ya.md" }),
    item(l("12:00"), l("13:00"), { kind: "block", taskPath: "hecha.md", done_at: "2026-06-15T09:00:00Z" }),
  ];
  const plan = planDay({ tasks: [task("ya.md"), task("hecha.md")], items, now: at(8) });
  assert.deepEqual(plan.slots, []);
  assert.deepEqual(plan.unplaced, []);
});

test("como máximo 5 bloques; el resto va a limit en orden", () => {
  const tasks = Array.from({ length: 7 }, (_, i) => task(`t${i}.md`, 30));
  const plan = planDay({ tasks, items: [], now: at(8) });
  assert.equal(plan.slots.length, 5);
  assert.deepEqual(plan.slots.map((s) => s.taskPath), ["t0.md", "t1.md", "t2.md", "t3.md", "t4.md"]);
  assert.deepEqual(plan.unplaced, [
    { taskPath: "t5.md", title: "t5.md", minutes: 30, reason: "limit" },
    { taskPath: "t6.md", title: "t6.md", minutes: 30, reason: "limit" },
  ]);
});

test("todo el día y transparente no ocupan", () => {
  const plan = planDay({
    tasks: [task("a.md", 30)],
    items: [
      item(DAY, NEXT, { all_day: true }),
      item(l("09:00"), l("12:00"), { transparent: true }),
    ],
    now: at(8),
  });
  assert.equal(plan.slots[0]!.start, l("09:00"));
});

test("cita desde la víspera que cruza medianoche", () => {
  const plan = planDay({
    tasks: [task("a.md", 30)],
    items: [item(l("22:00", "2026-06-14"), l("10:00"))],
    now: at(8),
  });
  assert.equal(plan.slots[0]!.start, l("10:15"));
});

test("tareas duplicadas cuentan una sola vez", () => {
  const plan = planDay({ tasks: [task("a.md", 30), task("a.md", 30)], items: [], now: at(8) });
  assert.equal(plan.slots.length, 1);
  assert.deepEqual(plan.unplaced, []);
});

test("overdue y projectTitle se trasladan al slot", () => {
  const plan = planDay({
    tasks: [task("a.md", 30, { due: "2026-06-14", projectTitle: "Casa" })],
    items: [],
    now: at(8),
  });
  assert.equal(plan.slots[0]!.overdue, true);
  assert.equal(plan.slots[0]!.projectTitle, "Casa");
  const today = planDay({ tasks: [task("b.md", 30, { due: DAY })], items: [], now: at(8) });
  assert.equal(today.slots[0]!.overdue, false);
});

test("sin perfil: ventana de 9:00 a 21:00 y máximo cinco, como antes", () => {
  const tasks = Array.from({ length: 7 }, (_, i) => task(`t${i}.md`, 30));
  const plan = planDay({ tasks, items: [], now: at(8) });
  assert.deepEqual(plan.window, { start: "09:00", end: "21:00" });
  assert.equal(plan.limit, 5);
  assert.equal(plan.dayOff, undefined);
  assert.equal(plan.slots.length, 5);
});

test("horario del perfil: solo propone dentro de su ventana", () => {
  const schedule = { days: [1], start: "16:00", end: "20:00" };
  const plan = planDay({ tasks: [task("a.md", 60)], items: [], now: at(8), schedule });
  assert.deepEqual(plan.window, { start: "16:00", end: "20:00" });
  assert.equal(plan.slots[0]!.start, l("16:00"));
  assert.equal(plan.slots[0]!.end, l("17:00"));
  const late = planDay({ tasks: [task("a.md", 60)], items: [], now: at(19, 30), schedule });
  assert.deepEqual(late.slots, []);
  assert.equal(late.unplaced[0]!.reason, "no-gap");
  const atEnd = planDay({ tasks: [task("a.md", 30)], items: [], now: at(20), schedule });
  assert.deepEqual(atEnd.slots, []);
  const full = planDay({ tasks: [task("a.md", 30)], items: [item(l("16:00"), l("20:00"))], now: at(8), schedule });
  assert.deepEqual(full.slots, []);
});

test("máximo del perfil: el resto queda como limit", () => {
  const schedule = { days: [1], start: "16:00", end: "20:00" };
  const tasks = Array.from({ length: 4 }, (_, i) => task(`t${i}.md`, 30));
  const plan = planDay({ tasks, items: [], now: at(8), schedule, maxTasks: 2 });
  assert.equal(plan.limit, 2);
  assert.deepEqual(plan.slots.map((s) => s.taskPath), ["t0.md", "t1.md"]);
  assert.deepEqual(plan.unplaced, [
    { taskPath: "t2.md", title: "t2.md", minutes: 30, reason: "limit" },
    { taskPath: "t3.md", title: "t3.md", minutes: 30, reason: "limit" },
  ]);
});

test("día no elegido: dayOff sin huecos ni descartadas; el día elegido planifica", () => {
  const schedule = { days: [2], start: "16:00", end: "20:00" };
  const off = planDay({ tasks: [task("a.md", 30)], items: [], now: at(8), schedule });
  assert.equal(off.dayOff, true);
  assert.deepEqual(off.slots, []);
  assert.deepEqual(off.unplaced, []);
  assert.deepEqual(off.window, { start: "16:00", end: "20:00" });
  assert.equal(off.limit, 5);
  const on = planDay({ tasks: [task("a.md", 30)], items: [], now: at(8), schedule: { ...schedule, days: [1] } });
  assert.equal(on.dayOff, undefined);
  assert.equal(on.slots[0]!.start, l("16:00"));
});

test("slotConflicts en bordes y solapes", () => {
  const slot = (start: string, end: string) => ({ start: l(start), end: l(end) });
  const ev = (start: string, end: string, over: Partial<PlanItem> = {}) => item(l(start), l(end), over);
  // Tocarse en el borde no es conflicto.
  assert.equal(slotConflicts([slot("10:00", "11:00")], [ev("11:00", "12:00")]), false);
  assert.equal(slotConflicts([slot("10:00", "10:30")], [ev("10:30", "11:00")]), false);
  assert.equal(slotConflicts([slot("10:00", "11:00"), slot("11:00", "12:00")], []), false);
  // Solaparse sí.
  assert.equal(slotConflicts([slot("10:00", "11:00")], [ev("10:30", "11:30")]), true);
  assert.equal(slotConflicts([slot("10:00", "11:00"), slot("10:30", "11:30")], []), true);
  // Todo el día y transparente no cuentan.
  assert.equal(slotConflicts([slot("10:00", "11:00")], [ev("10:00", "11:00", { transparent: true })]), false);
  assert.equal(slotConflicts([slot("10:00", "11:00")], [item(DAY, NEXT, { all_day: true })]), false);
  // Cita desde la víspera que entra en el día.
  assert.equal(slotConflicts([slot("00:00", "01:00")], [item(l("23:00", "2026-06-14"), l("00:30"))]), true);
  assert.equal(slotConflicts([slot("00:30", "01:00")], [item(l("23:00", "2026-06-14"), l("00:30"))]), false);
});
