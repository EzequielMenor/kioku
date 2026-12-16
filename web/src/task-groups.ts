// Cómo se reparten las tareas en la lista: por cuándo tocan, igual en el móvil y en el escritorio.
import type { TaskRow } from "./types.ts";

export interface TaskGroup { id: "doing" | "overdue" | "today" | "upcoming" | "undated"; title: string; tasks: TaskRow[]; /** El propio grupo ya dice la fecha: no hace falta repetirla en cada fila. */ compact: boolean }

const order = (a: TaskRow, b: TaskRow) => (a.due ?? "9999").localeCompare(b.due ?? "9999") || (a.priority ?? 9) - (b.priority ?? 9);

/** En curso · Vencidas · Hoy · Próximas · Sin fecha. Los grupos vacíos no aparecen. Sin `today` (aún cargando), toda fecha es «próxima». */
export function groupOpenTasks(tasks: readonly TaskRow[], today?: string): TaskGroup[] {
  const todo = tasks.filter((t) => t.status === "todo").sort(order);
  const groups: TaskGroup[] = [
    { id: "doing", title: "En curso", compact: false, tasks: tasks.filter((t) => t.status === "doing").sort(order) },
    { id: "overdue", title: "Vencidas", compact: true, tasks: todo.filter((t) => !!t.due && !!today && t.due < today) },
    { id: "today", title: "Hoy", compact: true, tasks: todo.filter((t) => !!t.due && t.due === today) },
    { id: "upcoming", title: "Próximas", compact: false, tasks: todo.filter((t) => !!t.due && (!today || t.due > today)) },
    { id: "undated", title: "Sin fecha", compact: true, tasks: todo.filter((t) => !t.due) },
  ];
  return groups.filter((g) => g.tasks.length > 0);
}
