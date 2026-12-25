// Vistas tipo base de datos sobre las propiedades de las tareas (frontmatter): Tabla y Tablero, solo consulta.
import { useState } from "preact/hooks";
import { priorityLabel } from "./priority.ts";
import { draftAbout } from "./kio-draft.ts";
import { RowMenu, type MenuItem } from "./row-menu.tsx";
import { canDoToday } from "./task-groups.ts";
import type { TaskRow, TaskStatus } from "./types.ts";

interface Props { tasks: TaskRow[]; today?: string; fmt(d: string | null, today?: string): string; onEdit?(path: string): void; onDelete?: (path: string, title: string) => void; /** Tarea abierta en la ficha lateral. */ selected?: string | null; /** Pasa una tarea a hoy desde el menú (Tabla y Tablero). */ onToday?: (t: TaskRow) => void; busy?: (path: string) => boolean }

const enc = (p: string) => p.split("/").map(encodeURIComponent).join("/");
export const STATUS: { id: TaskStatus; label: string }[] = [
  { id: "todo", label: "Pendiente" }, { id: "doing", label: "En curso" }, { id: "done", label: "Hecha" }, { id: "dropped", label: "Descartada" },
];
export const taskStatusLabel = (status: TaskStatus): string => STATUS.find((s) => s.id === status)?.label ?? status;
/** Avance de las subtareas y regla de repetición, si las tiene. */
export function SeriesChips({ t }: { t: TaskRow }) {
  return (
    <>
      {t.steps && <span class="chip" title="Subtareas hechas">{t.steps.done}/{t.steps.total}<span class="sr-only"> subtareas hechas</span></span>}
      {t.repeat && <span class="chip" title="Al completarla se crea la siguiente">↻ {t.repeat}</span>}
    </>
  );
}
/** Clic normal en un título: abre la ficha de consulta; con modificadores (nueva pestaña) sigue siendo el enlace a la nota. */
const editClick = (onEdit: Props["onEdit"], path: string) => (e: MouseEvent) => {
  if (!onEdit || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  e.preventDefault();
  onEdit(path);
};

const rowItems = (t: TaskRow, onDelete?: Props["onDelete"], onToday?: Props["onToday"], today?: string, busy?: boolean): MenuItem[] => [
  ...(onToday && canDoToday(t, today) ? [{ label: "Hacer hoy", icon: "task" as const, disabled: busy, run: () => onToday(t) }] : []),
  { label: "Abrir nota", icon: "open", run: () => { location.hash = `/nota/${enc(t.path)}`; } },
  { label: "Preguntar a Kio", icon: "kio", run: () => { draftAbout(t.path); location.hash = "/asistente"; } },
  ...(onDelete ? [{ label: "A la papelera", icon: "trash" as const, danger: true, run: () => onDelete(t.path, t.title) }] : []),
];

type SortKey = "title" | "project" | "status" | "due" | "priority";
const COLS: { key: SortKey; label: string }[] = [
  { key: "title", label: "Tarea" }, { key: "project", label: "Proyecto" }, { key: "status", label: "Estado" },
  { key: "due", label: "Vence" }, { key: "priority", label: "Prioridad" },
];
const order = (t: TaskRow, k: SortKey): string | number => {
  switch (k) {
    case "title": return t.title.toLowerCase();
    case "project": return (t.projectTitle ?? "￿").toLowerCase();
    case "status": return STATUS.findIndex((s) => s.id === t.status);
    case "due": return t.due ?? "9999";
    case "priority": return t.priority ?? 9;
  }
};

export function TaskTable({ tasks, today, fmt, onEdit, onDelete, selected, onToday, busy }: Props) {
  const [sort, setSort] = useState<{ k: SortKey; dir: 1 | -1 }>({ k: "due", dir: 1 });
  const rows = [...tasks].sort((a, b) => {
    const x = order(a, sort.k), y = order(b, sort.k);
    return (x < y ? -1 : x > y ? 1 : 0) * sort.dir || a.title.localeCompare(b.title);
  });
  const th = (c: (typeof COLS)[number]) => (
    <th key={c.key} aria-sort={sort.k === c.key ? (sort.dir === 1 ? "ascending" : "descending") : "none"}>
      <button class="th" onClick={() => setSort({ k: c.key, dir: sort.k === c.key ? (sort.dir === 1 ? -1 : 1) : 1 })}>
        {c.label}{sort.k === c.key && <span class="muted">{sort.dir === 1 ? " ↑" : " ↓"}</span>}
      </button>
    </th>
  );
  const actions = !!onDelete;
  return (
    <div class="dbtable">
      <table>
        <thead><tr>{COLS.map(th)}{actions && <th class="col-more"><span class="sr-only">Opciones</span></th>}</tr></thead>
        <tbody>
          {rows.map((t) => {
            const closed = t.status === "done" || t.status === "dropped";
            return (
              <tr key={t.path} class={`${closed ? "is-done" : ""} ${selected === t.path ? "is-open" : ""}`}>
                <td><a href={`#/nota/${enc(t.path)}`} onClick={editClick(onEdit, t.path)}>{t.title}</a> <SeriesChips t={t} /></td>
                <td>{t.projectPath ? <a class="chip link" href={`#/proyecto/${enc(t.projectPath)}`}>{t.projectTitle}</a> : <span class="muted">—</span>}</td>
                <td><span class="chip">{taskStatusLabel(t.status)}</span></td>
                <td class={!closed && t.due && today && t.due < today ? "bad-text" : ""}>{t.due ? fmt(t.due, today) : <span class="muted">—</span>}</td>
                <td>{t.priority ? priorityLabel(t.priority) : <span class="muted">—</span>}</td>
                {actions && <td class="col-more"><RowMenu label={`Opciones de «${t.title}»`} items={rowItems(t, onDelete, onToday, today, !!busy?.(t.path))} /></td>}
              </tr>
            );
          })}
        </tbody>
      </table>
      {rows.length === 0 && <div class="empty">Nada que mostrar.</div>}
    </div>
  );
}

export function TaskBoard({ tasks, today, fmt, onEdit, onDelete, selected, onToday, busy }: Props) {
  const [shown, setShown] = useState<Partial<Record<TaskStatus, number>>>({});
  return (
    <div class="board">
      {STATUS.map((col) => {
        const items = tasks.filter((t) => t.status === col.id)
          .sort((a, b) => (a.due ?? "9999").localeCompare(b.due ?? "9999") || (a.priority ?? 9) - (b.priority ?? 9));
        const limit = shown[col.id] ?? 60;
        const rest = items.length - limit;
        return (
          <section key={col.id} class="col">
            <h2 class="sec">{col.label} <span class="muted">{items.length}</span></h2>
            {items.slice(0, limit).map((t) => {
              const overdue = !!t.due && !!today && t.due < today && col.id !== "done" && col.id !== "dropped";
              return (
                <article key={t.path} class={`kcard ${selected === t.path ? "is-open" : ""}`}>
                  <a href={`#/nota/${enc(t.path)}`} onClick={editClick(onEdit, t.path)}>{t.title}</a>
                  {onDelete && <RowMenu label={`Opciones de «${t.title}»`} items={rowItems(t, onDelete, onToday, today, !!busy?.(t.path))} />}
                  <div class="meta">
                    {t.priority && <span class="chip">{priorityLabel(t.priority)}</span>}
                    <SeriesChips t={t} />
                    {t.due && <span class={`chip ${overdue ? "bad" : ""}`}>{fmt(t.due, today)}</span>}
                    {t.projectPath && <a class="chip link" href={`#/proyecto/${enc(t.projectPath)}`}>{t.projectTitle}</a>}
                  </div>
                </article>
              );
            })}
            {rest > 0 && <button type="button" class="chip btn board-more" onClick={() => setShown((s) => ({ ...s, [col.id]: limit + 60 }))}>Ver {rest} más</button>}
            {items.length === 0 && <div class="kempty muted small">Sin tareas en este estado.</div>}
          </section>
        );
      })}
    </div>
  );
}
