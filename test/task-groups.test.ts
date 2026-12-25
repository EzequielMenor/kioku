// Lógica pura de la pantalla Tareas: filtros, opciones, agrupación y valores guardados.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DATE_OPTIONS, DEFAULT_TASK_FILTERS, GROUP_OPTIONS, PRIORITY_OPTIONS, applyTaskFilters, canDoToday,
  filterTasks, groupOpenTasks, isOpenTask, liveProject, parseTaskFilters, projectOptions, reminderPassed, weekEnd,
  type DateFilter, type PriorityFilter,
} from "../web/src/task-groups.ts";
import type { TaskRow } from "../web/src/types.ts";

const task = (title: string, o: Partial<TaskRow> = {}) =>
  ({ path: `Tareas/${title}.md`, title, status: "todo", due: null, priority: null, projectPath: null, projectTitle: null, doneAt: null, ...o }) as TaskRow;

test("valores guardados: válidos se respetan; ausentes o inválidos vuelven al valor por defecto", () => {
  assert.deepEqual(parseTaskFilters({}), DEFAULT_TASK_FILTERS);
  assert.deepEqual(parseTaskFilters({ project: null, date: "ayer", priority: "4", group: "otra" }), DEFAULT_TASK_FILTERS);
  assert.deepEqual(parseTaskFilters({ project: "  ", date: "", priority: "", group: "" }), DEFAULT_TASK_FILTERS);
  assert.deepEqual(parseTaskFilters({ project: "Proyectos/Casa.md", date: "week", priority: "2", group: "project" }), {
    project: "Proyectos/Casa.md", date: "week", priority: "2", group: "project",
  });
  assert.deepEqual(parseTaskFilters({ project: "none", date: "undated", priority: "none", group: "priority" }), {
    project: "none", date: "undated", priority: "none", group: "priority",
  });
});

test("opciones de filtros y agrupación: etiquetas y orden de priority.ts", () => {
  assert.deepEqual(DATE_OPTIONS.map((o) => o.label), ["Todas", "Vencidas", "Hoy", "Esta semana", "Más adelante", "Sin fecha"]);
  assert.deepEqual(PRIORITY_OPTIONS, [
    { value: "all", label: "Todas" },
    { value: "1", label: "Alta" },
    { value: "2", label: "Media" },
    { value: "3", label: "Baja" },
    { value: "none", label: "Sin prioridad" },
  ]);
  assert.deepEqual(GROUP_OPTIONS.map((o) => o.value), ["date", "project", "priority"]);
});

test("opciones de proyecto: Todos, Sin proyecto y los proyectos abiertos en orden alfabético; el elegido aunque no tenga tareas abiertas", () => {
  const list = [
    task("a", { projectPath: "Proyectos/Zeta.md", projectTitle: "Zeta" }),
    task("b", { projectPath: "Proyectos/alfa.md", projectTitle: "alfa" }),
    task("c", { projectPath: "Proyectos/Viejo.md", projectTitle: "Viejo", status: "done" }),
    task("d"),
  ];
  assert.deepEqual(projectOptions(list).map((o) => o.label), ["Todos", "Sin proyecto", "alfa", "Zeta"]);
  assert.deepEqual(projectOptions(list, "Proyectos/Nuevo.md").map((o) => [o.value, o.label]), [
    ["all", "Todos"], ["none", "Sin proyecto"], ["Proyectos/alfa.md", "alfa"], ["Proyectos/Nuevo.md", "Nuevo"], ["Proyectos/Zeta.md", "Zeta"],
  ]);
  assert.deepEqual(projectOptions(list, "Proyectos/Viejo.md").map((o) => o.label), ["Todos", "Sin proyecto", "alfa", "Viejo", "Zeta"]);
  assert.deepEqual(projectOptions(list, "all").map((o) => o.label), ["Todos", "Sin proyecto", "alfa", "Zeta"]);
});

test("filtros combinados: texto, proyecto, fecha y prioridad; también sobre completadas", () => {
  const list = [
    task("Redactar guía", { due: "2026-12-16", priority: 1, projectPath: "Proyectos/Casa.md", projectTitle: "Casa" }),
    task("Grabar vídeo", { due: "2026-12-18", priority: 2, projectPath: "Proyectos/Lanzamiento.md", projectTitle: "Lanzamiento" }),
    task("Sin nada", {}),
    task("Vencida", { due: "2026-12-14", priority: 3, projectPath: "Proyectos/Casa.md", projectTitle: "Casa" }),
    task("Hecha", { status: "done", due: "2026-12-16", priority: 1, projectPath: "Proyectos/Casa.md", projectTitle: "Casa" }),
    task("En curso lejana", { status: "doing", due: "2026-12-31", priority: 2, projectPath: "Proyectos/Lanzamiento.md", projectTitle: "Lanzamiento" }),
  ];
  const today = "2026-12-16";
  const base = { query: "", project: "all", date: "all" as DateFilter, priority: "all" as PriorityFilter };
  const titles = (f: Partial<typeof base>) => applyTaskFilters(list, { ...base, ...f }, today).map((x) => x.title);

  assert.deepEqual(titles({ query: "  GUIA " , project: "Proyectos/Casa.md" }), ["Redactar guía"]);
  assert.deepEqual(titles({ project: "none" }), ["Sin nada"]);
  assert.deepEqual(titles({ priority: "none" }), ["Sin nada"]);
  assert.deepEqual(titles({ priority: "2" }), ["Grabar vídeo", "En curso lejana"]);
  assert.deepEqual(titles({ date: "today" }), ["Redactar guía", "Hecha"]);
  assert.deepEqual(titles({ date: "overdue" }), ["Vencida"]);
  assert.deepEqual(titles({ date: "week" }), ["Redactar guía", "Grabar vídeo", "Hecha"]);
  assert.deepEqual(titles({ date: "later" }), ["En curso lejana"]);
  assert.deepEqual(titles({ date: "undated" }), ["Sin nada"]);
  assert.deepEqual(titles({ query: "grabar", priority: "2", date: "week" }), ["Grabar vídeo"]);
  assert.deepEqual(titles({ project: "Proyectos/Casa.md", date: "today", query: "hecha" }), ["Hecha"]);
  // Sin la fecha de hoy (cargando) un filtro de fecha no oculta lo que tiene fecha.
  assert.equal(applyTaskFilters(list, { ...base, date: "today" }, undefined).length, 6);
  assert.deepEqual(applyTaskFilters(list, { ...base, date: "undated" }, undefined).map((x) => x.title), ["Sin nada"]);
});

test("filterTasks y isOpenTask mantienen su comportamiento", () => {
  const list = [task("Redactar guía"), task("Grabar vídeo", { projectTitle: "Lanzamiento Ñandú" })];
  assert.deepEqual(filterTasks(list, "  GUIA  ").map((t) => t.title), ["Redactar guía"]);
  assert.deepEqual(filterTasks(list, "nandu").map((t) => t.title), ["Grabar vídeo"]);
  assert.equal(isOpenTask(task("x", { status: "todo" })), true);
  assert.equal(isOpenTask(task("x", { status: "doing" })), true);
  assert.equal(isOpenTask(task("x", { status: "done" })), false);
  assert.equal(isOpenTask(task("x", { status: "dropped" })), false);
});

test("semana: hoy domingo no hay «Esta semana»; hoy lunes llega al domingo; cambio de año", () => {
  assert.equal(weekEnd("2026-12-20"), "2026-12-20"); // domingo
  assert.equal(weekEnd("2026-12-21"), "2026-12-27"); // lunes
  assert.equal(weekEnd("2026-12-31"), "2027-01-03"); // jueves, cruza el año
  const ids = (list: TaskRow[], today: string) => groupOpenTasks(list, today).map((g) => [g.id, g.tasks.map((t) => t.title)]);

  const sunday = [task("ayer", { due: "2026-12-19" }), task("hoy", { due: "2026-12-20" }), task("lunes", { due: "2026-12-21" }), task("sin")];
  assert.deepEqual(ids(sunday, "2026-12-20"), [
    ["overdue", ["ayer"]], ["today", ["hoy"]], ["later", ["lunes"]], ["undated", ["sin"]],
  ]);

  const monday = [task("hoy", { due: "2026-12-21" }), task("martes", { due: "2026-12-22" }), task("domingo", { due: "2026-12-27" }), task("otro lunes", { due: "2026-12-28" })];
  assert.deepEqual(ids(monday, "2026-12-21"), [
    ["today", ["hoy"]], ["week", ["martes", "domingo"]], ["later", ["otro lunes"]],
  ]);

  const newYear = [
    task("vieja", { due: "2026-12-30" }), task("fin de año", { due: "2026-12-31" }),
    task("domingo", { due: "2027-01-03" }), task("lunes", { due: "2027-01-04" }),
  ];
  assert.deepEqual(ids(newYear, "2026-12-31"), [
    ["overdue", ["vieja"]], ["today", ["fin de año"]], ["week", ["domingo"]], ["later", ["lunes"]],
  ]);
});

test("grupos por fecha: En curso, Vencidas, Hoy, Esta semana, Más adelante y Sin fecha; orden por fecha y prioridad", () => {
  const list = [
    task("sin"), task("luego", { due: "2026-12-20" }), task("pronto", { due: "2026-12-17" }), task("hoy-baja", { due: "2026-12-16", priority: 3 }),
    task("hoy-alta", { due: "2026-12-16", priority: 1 }), task("tarde", { due: "2026-12-01" }), task("ya", { status: "doing", due: "2026-12-01" }),
    task("hecha", { status: "done", due: "2026-12-16" }), task("fuera", { status: "dropped" }),
    task("lejos", { due: "2026-12-21" }), task("semana-alta", { due: "2026-12-17", priority: 1 }),
  ];
  assert.deepEqual(groupOpenTasks(list, "2026-12-16").map((g) => [g.id, g.title, g.tasks.map((t) => t.title)]), [
    ["doing", "En curso", ["ya"]],
    ["overdue", "Vencidas", ["tarde"]],
    ["today", "Hoy", ["hoy-alta", "hoy-baja"]],
    ["week", "Esta semana", ["semana-alta", "pronto", "luego"]],
    ["later", "Más adelante", ["lejos"]],
    ["undated", "Sin fecha", ["sin"]],
  ]);
  // Sin `today` (cargando) no se pierde ninguna tarea abierta: toda fecha es «Más adelante».
  assert.deepEqual(groupOpenTasks(list).map((g) => g.id), ["doing", "later", "undated"]);
  assert.equal(groupOpenTasks(list).flatMap((g) => g.tasks).length, 9);
  assert.deepEqual(groupOpenTasks([task("sin")], "2026-12-16").map((g) => g.id), ["undated"]);
});

test("grupos por proyecto: alfabético, «Sin proyecto» al final, sin repetir el proyecto en las filas", () => {
  const list = [
    task("b", { projectPath: "Proyectos/Beta.md", projectTitle: "Beta", due: "2026-12-17", priority: 2 }),
    task("a", { projectPath: "Proyectos/Beta.md", projectTitle: "Beta", due: "2026-12-16", priority: 3 }),
    task("c", { projectPath: "Proyectos/alfa.md", projectTitle: "alfa", due: "2026-12-18" }),
    task("d"),
    task("e", { status: "doing", projectPath: "Proyectos/alfa.md", projectTitle: "alfa", due: "2026-12-15" }),
    task("hecha", { status: "done", projectPath: "Proyectos/Zeta.md", projectTitle: "Zeta" }),
  ];
  const groups = groupOpenTasks(list, "2026-12-16", "project");
  assert.deepEqual(groups.map((g) => [g.id, g.title, g.tasks.map((t) => t.title)]), [
    ["project:Proyectos/alfa.md", "alfa", ["e", "c"]],
    ["project:Proyectos/Beta.md", "Beta", ["a", "b"]],
    ["project:none", "Sin proyecto", ["d"]],
  ]);
  assert.ok(groups.every((g) => g.hideProject && !g.hidePriority));
});

test("grupos por prioridad: de mayor a menor (Alta, Media, Baja) y «Sin prioridad» al final", () => {
  const list = [
    task("baja", { priority: 3 }), task("alta-tarde", { priority: 1, due: "2026-12-20" }), task("alta-pronto", { priority: 1, due: "2026-12-18" }),
    task("media", { priority: 2 }), task("nada"), task("hecha", { status: "done", priority: 1 }),
  ];
  const groups = groupOpenTasks(list, "2026-12-16", "priority");
  assert.deepEqual(groups.map((g) => [g.id, g.title, g.tasks.map((t) => t.title)]), [
    ["priority:1", "Alta", ["alta-pronto", "alta-tarde"]],
    ["priority:2", "Media", ["media"]],
    ["priority:3", "Baja", ["baja"]],
    ["priority:none", "Sin prioridad", ["nada"]],
  ]);
  assert.ok(groups.every((g) => g.hidePriority && !g.hideProject));
});

test("«Hacer hoy»: solo tareas abiertas sin fecha o con fecha futura", () => {
  const today = "2026-12-16";
  assert.equal(canDoToday(task("sin"), today), true);
  assert.equal(canDoToday(task("futura", { due: "2026-12-17" }), today), true);
  assert.equal(canDoToday(task("en curso sin", { status: "doing" }), today), true);
  assert.equal(canDoToday(task("hoy", { due: today }), today), false);
  assert.equal(canDoToday(task("vencida", { due: "2026-12-15" }), today), false);
  assert.equal(canDoToday(task("hecha", { status: "done" }), today), false);
  assert.equal(canDoToday(task("descartada", { status: "dropped", due: "2026-12-18" }), today), false);
  assert.equal(canDoToday(task("sin"), undefined), false);
});

test("filtro de proyecto: si el proyecto se renombra o se borra vuelve a «Todos»; con tareas completadas se conserva", () => {
  const tasks = [task("a", { projectPath: "Proyectos/Casa.md", status: "done" })];
  assert.equal(liveProject("Proyectos/Casa.md", tasks), "Proyectos/Casa.md");
  assert.equal(liveProject("Proyectos/Antiguo.md", tasks), "all");
  assert.deepEqual([liveProject("none", tasks), liveProject("all", [])], ["none", "all"]);
});

test("«Hacer hoy» y el aviso: solo estorba si su hora ya ha pasado y la tarea no se repite", () => {
  assert.equal(reminderPassed(task("a", { remind: "09:00" }), "10:30"), true);
  assert.equal(reminderPassed(task("a", { remind: "18:00" }), "10:30"), false);
  assert.equal(reminderPassed(task("a"), "10:30"), false);
  assert.equal(reminderPassed(task("a", { remind: "09:00", repeat: "FREQ=DAILY" }), "10:30"), false);
});
