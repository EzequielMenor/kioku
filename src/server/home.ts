// Resumen para Inicio (`GET /api/today?home=1`): agenda, fijadas, tareas, proyectos, última nota, bases y hábitos.
// Con rol móvil se calcula ya filtrado: lo privado no sale ni cuenta.
import { addDays, daysOf } from "../core/dates.ts";
import type { Kioku } from "../core/kioku.ts";
import { calendarRange } from "./calendar.ts";
import { isPrivate, mobileLibraryPaths } from "./mobile.ts";

const HIDDEN_PIN_TYPES = new Set(["task", "capture", "event", "block"]);

/** Eventos de calendarios externos: el móvil solo ve los marcados como visibles; el resto, todos. */
export function visibleCalendarItems<T extends { external?: true; calendarId?: string }>(j: Kioku, items: readonly T[], mobile: boolean): T[] {
  return mobile ? items.filter((i) => !i.external || j.calendar.externalMobileVisible(i.calendarId)) : [...items];
}

export function homeSummary(j: Kioku, date: string, opts: { mobile: boolean; exclude: string[] }) {
  const { mobile, exclude } = opts;
  const visible = (p: string) => !mobile || !isPrivate(p, exclude);

  const agenda = visibleCalendarItems(j, calendarRange(j, date, addDays(date, 7)).items, mobile)
    .filter((i) => visible(i.path));

  const pins = j.index.listNotes({ limit: 1_000_000 })
    .filter((n) => n.pinned === true && !HIDDEN_PIN_TYPES.has(n.type) && visible(n.path))
    .sort((a, b) => a.title.localeCompare(b.title, "es", { sensitivity: "base" }) || a.path.localeCompare(b.path))
    .map((n) => ({ path: n.path, title: n.title, type: n.type, ...(n.icon ? { icon: n.icon } : {}) }));

  const tasks = j.index.tasks({ status: ["todo", "doing"] })
    .filter((t) => visible(t.path))
    .map((t) => ({ path: t.path, due: t.due }));

  const projectRows = j.index.noteRows(["project"]).filter((p) => visible(p.path));
  const activeProjects = projectRows.filter((p) => !p.fm.status || p.fm.status === "active");

  const library = mobileLibraryPaths(j.index, mobile ? exclude : []);
  const last = j.index.listNotes({ paths: library, limit: 1 })[0];
  const lastNote = last ? { path: last.path, title: last.title } : null;

  const databases = j.listDatabases().filter((d) => visible(d.path));

  let habits: { path: string; done: number; total: number } | null = null;
  const habitsDb = databases.find((d) => d.views.some((v) => v.kind === "habits"));
  const habitsView = habitsDb?.views.find((v) => v.kind === "habits");
  if (habitsDb && habitsView) {
    const res = j.queryDatabase(habitsDb.path, habitsView.name, mobile ? { skip: (p) => isPrivate(p, exclude) } : {});
    if (res.rows.length) {
      const track = habitsView.track ?? "Hechos";
      habits = { path: res.database.path, done: res.rows.filter((r) => daysOf(r.cells[track]).includes(date)).length, total: res.rows.length };
    }
  }

  return {
    agenda, pins, tasks,
    projects: { total: projectRows.length, active: activeProjects.length, title: activeProjects.length === 1 ? activeProjects[0].title : null },
    lastNote,
    bases: databases.length,
    habits,
  };
}
