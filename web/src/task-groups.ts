// Cómo se reparten las tareas en la lista: por cuándo tocan, igual en el móvil y en el escritorio.
import { addDays } from "../../src/core/dates.ts";
import { normKey } from "../../src/core/markdown-text.ts";
import { PRIORITIES, priorityLabel } from "./priority.ts";
import type { TaskRow } from "./types.ts";

export type TaskGroupBy = "date" | "project" | "priority";
export type DateFilter = "all" | "overdue" | "today" | "week" | "later" | "undated";
export type PriorityFilter = "all" | "none" | "1" | "2" | "3";

export interface TaskGroup {
  id: string;
  title: string;
  tasks: TaskRow[];
  /** El propio grupo ya dice la fecha: no hace falta repetirla en cada fila. */
  compact: boolean;
  /** El grupo ya dice el proyecto o la prioridad: no se repite en cada fila. */
  hideProject?: boolean;
  hidePriority?: boolean;
}

export interface TaskOption { value: string; label: string }

export const GROUP_OPTIONS: { value: TaskGroupBy; label: string }[] = [
  { value: "date", label: "Fecha" },
  { value: "project", label: "Proyecto" },
  { value: "priority", label: "Prioridad" },
];

export const DATE_OPTIONS: { value: DateFilter; label: string }[] = [
  { value: "all", label: "Todas" },
  { value: "overdue", label: "Vencidas" },
  { value: "today", label: "Hoy" },
  { value: "week", label: "Esta semana" },
  { value: "later", label: "Más adelante" },
  { value: "undated", label: "Sin fecha" },
];

export const PRIORITY_OPTIONS: { value: PriorityFilter; label: string }[] = [
  { value: "all", label: "Todas" },
  ...PRIORITIES.map((p) => ({ value: String(p.value) as PriorityFilter, label: p.label })),
  { value: "none", label: "Sin prioridad" },
];

export interface TaskFilterSettings {
  /** «all», «none» o la ruta del proyecto. */
  project: string;
  date: DateFilter;
  priority: PriorityFilter;
  group: TaskGroupBy;
}

export const DEFAULT_TASK_FILTERS: TaskFilterSettings = { project: "all", date: "all", priority: "all", group: "date" };

export const TASK_FILTER_KEYS = {
  project: "tasks.filter.project",
  date: "tasks.filter.date",
  priority: "tasks.filter.priority",
  group: "tasks.group",
} as const;

/** Lo guardado en localStorage: lo que no se reconoce vuelve al valor por defecto. */
export function parseTaskFilters(saved: Partial<Record<keyof TaskFilterSettings, string | null>>): TaskFilterSettings {
  const project = typeof saved.project === "string" && saved.project.trim() ? saved.project : "all";
  const date = DATE_OPTIONS.some((o) => o.value === saved.date) ? (saved.date as DateFilter) : "all";
  const priority = PRIORITY_OPTIONS.some((o) => o.value === saved.priority) ? (saved.priority as PriorityFilter) : "all";
  const group = GROUP_OPTIONS.some((o) => o.value === saved.group) ? (saved.group as TaskGroupBy) : "date";
  return { project, date, priority, group };
}

export const isOpenTask = (t: TaskRow): boolean => t.status === "todo" || t.status === "doing";

/** «Hacer hoy» solo tiene sentido en una tarea abierta sin fecha o con fecha futura. */
export function canDoToday(t: TaskRow, today?: string): boolean {
  if (!today || !isOpenTask(t)) return false;
  return !t.due || t.due > today;
}

/** Al pasarla a hoy, su aviso ya habría sonado (`now`, HH:MM) y saltaría como atrasado. En una que se repite el aviso es de toda la serie: no se toca. */
export function reminderPassed(t: TaskRow, now: string): boolean {
  return !!t.remind && !t.repeat && t.remind <= now;
}

const order = (a: TaskRow, b: TaskRow) => (a.due ?? "9999").localeCompare(b.due ?? "9999") || (a.priority ?? 9) - (b.priority ?? 9);

/** Filtro de tareas por título o proyecto, con la normalización de enlaces: sin acentos, mayúsculas ni espacios de más. */
export function filterTasks(tasks: readonly TaskRow[], query: string): TaskRow[] {
  const q = normKey(query);
  if (!q) return [...tasks];
  return tasks.filter((t) => normKey(t.title).includes(q) || normKey(t.projectTitle ?? "").includes(q));
}

/** Domingo de la semana de `today` (incluido hoy si ya es domingo). */
export function weekEnd(today: string): string {
  const [y, m, d] = today.split("-").map(Number);
  const day = new Date(y, m - 1, d).getDay();
  return addDays(today, (7 - day) % 7);
}

function matchesDate(t: TaskRow, filter: DateFilter, today?: string): boolean {
  if (filter === "undated") return !t.due;
  // Mientras carga la fecha de hoy no se oculta nada que tenga fecha.
  if (!today) return true;
  const due = t.due;
  if (!due) return false;
  const end = weekEnd(today);
  switch (filter) {
    case "overdue": return due < today;
    case "today": return due === today;
    case "week": return due >= today && due <= end;
    case "later": return due > end;
    default: return true;
  }
}

/** Aplica texto, proyecto, fecha y prioridad a cualquier lista (abiertas, tabla, tablero y completadas). */
export function applyTaskFilters(
  tasks: readonly TaskRow[],
  filters: { query: string; project: string; date: DateFilter; priority: string },
  today?: string,
): TaskRow[] {
  let out = filterTasks(tasks, filters.query);
  if (filters.project === "none") out = out.filter((t) => !t.projectPath);
  else if (filters.project !== "all") out = out.filter((t) => t.projectPath === filters.project);
  if (filters.priority === "none") out = out.filter((t) => t.priority === null);
  else if (filters.priority !== "all") {
    const priority = Number(filters.priority);
    out = out.filter((t) => t.priority === priority);
  }
  if (filters.date !== "all") out = out.filter((t) => matchesDate(t, filters.date, today));
  return out;
}

function projectFallback(path: string): string {
  return path.split("/").pop()!.replace(/\.md$/i, "");
}

/** El proyecto filtrado, o «all» si ya no tiene ninguna tarea (se renombró o se borró): si no, la lista se queda a cero sin motivo. */
export function liveProject(selected: string, tasks: readonly TaskRow[]): string {
  return selected === "all" || selected === "none" || tasks.some((t) => t.projectPath === selected) ? selected : "all";
}

/** Todos · Sin proyecto · los proyectos con tareas abiertas (y el elegido, aunque no tenga), por orden alfabético. */
export function projectOptions(tasks: readonly TaskRow[], selected: string = "all"): TaskOption[] {
  const labels = new Map<string, string>();
  for (const t of tasks) if (isOpenTask(t) && t.projectPath) labels.set(t.projectPath, t.projectTitle?.trim() || projectFallback(t.projectPath));
  if (selected !== "all" && selected !== "none" && selected.trim() && !labels.has(selected)) {
    const any = tasks.find((t) => t.projectPath === selected);
    labels.set(selected, any?.projectTitle?.trim() || projectFallback(selected));
  }
  const projects = [...labels.entries()]
    .map(([value, label]) => ({ value, label }))
    .sort((a, b) => a.label.localeCompare(b.label, "es", { sensitivity: "base" }) || a.value.localeCompare(b.value));
  return [{ value: "all", label: "Todos" }, { value: "none", label: "Sin proyecto" }, ...projects];
}

/** En curso · Vencidas · Hoy · Esta semana · Más adelante · Sin fecha. Los grupos vacíos no aparecen. Sin `today` (aún cargando), toda fecha es «más adelante». */
export function groupOpenTasks(tasks: readonly TaskRow[], today?: string, by: TaskGroupBy = "date"): TaskGroup[] {
  const open = tasks.filter(isOpenTask);
  if (by === "project") {
    const groups = new Map<string | null, TaskRow[]>();
    for (const t of open) {
      const key = t.projectPath ?? null;
      groups.set(key, [...(groups.get(key) ?? []), t]);
    }
    return [...groups.entries()]
      .map(([path, items]) => ({
        id: path ? `project:${path}` : "project:none",
        title: path ? items[0]!.projectTitle?.trim() || projectFallback(path) : "Sin proyecto",
        compact: false,
        hideProject: true,
        tasks: items.sort(order),
      }))
      .sort((a, b) => (a.id === "project:none" ? 1 : 0) - (b.id === "project:none" ? 1 : 0) || a.title.localeCompare(b.title, "es", { sensitivity: "base" }));
  }
  if (by === "priority") {
    const levels = PRIORITIES.map((p) => p.value as number);
    const groups = new Map<number | null, TaskRow[]>();
    for (const t of open) {
      const key = t.priority !== null && levels.includes(t.priority) ? t.priority : null;
      groups.set(key, [...(groups.get(key) ?? []), t]);
    }
    return [...levels, null]
      .filter((level) => (groups.get(level)?.length ?? 0) > 0)
      .map((level) => ({
        id: level === null ? "priority:none" : `priority:${level}`,
        title: level === null ? "Sin prioridad" : priorityLabel(level),
        compact: false,
        hidePriority: true,
        tasks: groups.get(level)!.sort(order),
      }));
  }
  const todo = open.filter((t) => t.status === "todo").sort(order);
  const end = today ? weekEnd(today) : null;
  const groups: TaskGroup[] = [
    { id: "doing", title: "En curso", compact: false, tasks: open.filter((t) => t.status === "doing").sort(order) },
    { id: "overdue", title: "Vencidas", compact: true, tasks: todo.filter((t) => !!t.due && !!today && t.due < today) },
    { id: "today", title: "Hoy", compact: true, tasks: todo.filter((t) => !!t.due && t.due === today) },
    { id: "week", title: "Esta semana", compact: false, tasks: todo.filter((t) => !!t.due && !!today && t.due > today && t.due <= end!) },
    { id: "later", title: "Más adelante", compact: false, tasks: todo.filter((t) => !!t.due && (!end || t.due > end)) },
    { id: "undated", title: "Sin fecha", compact: true, tasks: todo.filter((t) => !t.due) },
  ];
  return groups.filter((g) => g.tasks.length > 0);
}
