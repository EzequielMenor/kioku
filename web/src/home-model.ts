// Página de inicio (escritorio): qué dice cada acceso de su sección. Sin DOM; la pantalla está en home-view.tsx.
import { addDays, diffDays } from "../../src/core/dates.ts";
import { durationOf, formatDuration, weekdayName } from "./calendar-model.ts";
import { isKnowledgeNote, splitBaseRows, splitKioJournal } from "./notes-model.ts";
import { isOpenTask } from "./task-groups.ts";
import type { CalendarEntry, NoteListItem, ResumeCard, TaskRow } from "./types.ts";

export interface Line { text: string; bad?: true }

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const things = (n: number) => plural(n, "cosa", "cosas");
const dateOf = (minute: string) => minute.slice(0, 10);

/** Lo que ocupa `day`: también lo que viene del día anterior, salvo que terminara justo a medianoche. */
export function dayItems(items: readonly CalendarEntry[], day: string): CalendarEntry[] {
  return items
    .filter((i) => i.all_day
      ? dateOf(i.start) <= day && dateOf(i.end) > day
      : dateOf(i.start) === day || (dateOf(i.start) < day && i.end > `${day}T00:00`))
    .sort((a, b) => Number(!!b.all_day) - Number(!!a.all_day) || a.start.localeCompare(b.start) || a.title.localeCompare(b.title, "es"));
}

export const itemTime = (i: CalendarEntry, day: string): string =>
  i.all_day ? "Todo el día" : dateOf(i.start) < day ? "Desde ayer" : i.start.slice(11, 16);

export function itemNote(i: CalendarEntry): string {
  if (i.state === "active") return i.all_day ? "" : "ahora";
  if (i.state === "done") return "hecho";
  return i.all_day ? "" : formatDuration(durationOf(i));
}

export function tomorrowText(items: readonly CalendarEntry[], today: string): string {
  const day = addDays(today, 1), list = dayItems(items, day);
  if (!list.length) return "Nada en el calendario";
  const first = list.find((i) => !i.all_day && dateOf(i.start) === day);
  if (!first) return `${things(list.length)}, todo el día`;
  return `${things(list.length)}, ${list.length === 1 ? "a" : "desde"} las ${first.start.slice(11, 16)}`;
}

function dayLabel(due: string, today: string): string {
  const d = diffDays(today, due);
  if (d === 1) return "mañana";
  if (d < 7) return `el ${weekdayName(due)}`;
  return `el ${new Date(`${due}T12:00:00`).toLocaleDateString("es-ES", { day: "numeric", month: "short" })}`;
}

/** Lo urgente manda: si algo vence hoy o ya venció, no se habla de la próxima. */
export function tasksLine(tasks: readonly TaskRow[], today: string): Line {
  const open = tasks.filter(isOpenTask);
  if (!open.length) return { text: "Nada pendiente" };
  const dues = open.flatMap((t) => t.due ? [t.due.slice(0, 10)] : []).sort();
  const late = dues.filter((d) => d < today).length, now = dues.filter((d) => d === today).length;
  if (late || now) return { text: [now && `${now} para hoy`, late && plural(late, "vencida", "vencidas")].filter(Boolean).join(" · "), ...(late ? { bad: true as const } : {}) };
  return { text: `${plural(open.length, "abierta", "abiertas")} · ${dues.length ? `la próxima, ${dayLabel(dues[0]!, today)}` : "sin fecha"}` };
}

export function projectsLine(cards: readonly ResumeCard[]): Line {
  if (!cards.length) return { text: "Ninguno todavía" };
  const active = cards.filter((c) => (c.project.status || "active") === "active");
  if (!active.length) return { text: "Ninguno activo" };
  return { text: active.length === 1 ? `1 activo · ${active[0]!.project.title}` : `${active.length} activos` };
}

/** La última nota tuya: ni el diario de Kio ni las filas de una base. */
export function notesLine(notes: readonly NoteListItem[], bases: readonly { path: string; title: string; source?: { folder: string | null } }[]): Line {
  const { notes: mine } = splitKioJournal(splitBaseRows(notes.filter(isKnowledgeNote), bases).notes);
  const last = mine.reduce<NoteListItem | null>((a, b) => (!a || b.mtime > a.mtime ? b : a), null);
  return { text: last ? `Última: ${last.title}` : "Ninguna todavía" };
}

export function basesLine(count: number, habits: { done: number; total: number } | null): Line {
  if (habits?.total) return { text: `Hábitos de hoy: ${habits.done} de ${habits.total}` };
  return { text: count ? plural(count, "base", "bases") : "Ninguna todavía" };
}

export const calendarLine = (today: number): Line => ({ text: today ? `${things(today)} hoy` : "Nada hoy" });
export const inboxLine = (count: number): Line => ({ text: things(count) });
export const kioLine = (proposals: number): Line => ({ text: proposals ? plural(proposals, "propuesta por revisar", "propuestas por revisar") : "Nada pendiente" });
