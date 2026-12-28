// Reparte las tareas de hoy en los huecos libres de la agenda. Puro: sin disco, red ni reloj propio.
import { localMinute, parseLocal, type BlockData } from "./calendar.ts";
import { localDate } from "./dates.ts";
import type { ProfileSchedule } from "./profile.ts";

export interface PlanTask {
  path: string;
  title: string;
  status: string;
  due: string | null;
  estimate: number | null;
  projectTitle?: string | null;
}
export interface PlanSlot {
  taskPath: string;
  title: string;
  start: string;
  end: string;
  minutes: number;
  estimated: boolean;
  overdue: boolean;
  projectTitle: string | null;
}
export interface DayPlan {
  date: string;
  window: { start: string; end: string };
  limit: number;
  dayOff?: true;
  slots: PlanSlot[];
  unplaced: { taskPath: string; title: string; minutes: number; reason: "no-gap" | "limit" }[];
}
export interface PlanItem extends BlockData {
  transparent?: boolean;
  taskPath?: string | null;
}

const DEFAULT_WINDOW = { start: "09:00", end: "21:00" };
const DEFAULT_MINUTES = 30;
const MARGIN = 10;
const MAX_SLOTS = 5;

/** Minutos de pared desde el inicio de `day`; fechas anteriores o posteriores quedan negativas o > 1440. */
function minuteOf(value: string, day: string): number {
  parseLocal(value);
  const [y, m, d] = day.split("-").map(Number);
  const [Y, M, D] = value.slice(0, 10).split("-").map(Number);
  const days = Math.round((Date.UTC(Y!, M! - 1, D!) - Date.UTC(y!, m! - 1, d!)) / 86_400_000);
  return days * 1440 + Number(value.slice(11, 13)) * 60 + Number(value.slice(14, 16));
}

/** Un intervalo ocupa [start, end]; el margen de 10 min se exige antes y después. */
function clashes(start: number, end: number, busy: { start: number; end: number }[]): boolean {
  return busy.some((b) => end > b.start - MARGIN && start < b.end + MARGIN);
}

export function planDay(o: { tasks: PlanTask[]; items: PlanItem[]; now: Date; schedule?: ProfileSchedule; maxTasks?: number }): DayPlan {
  const day = localDate(o.now);
  const here = localMinute(o.now);
  const nowMin = Number(here.slice(11, 13)) * 60 + Number(here.slice(14, 16));
  const ceilQuarter = Math.ceil((nowMin * 60 + o.now.getSeconds()) / 900) * 15;
  const window = o.schedule ? { start: o.schedule.start, end: o.schedule.end } : { ...DEFAULT_WINDOW };
  const limit = o.maxTasks ?? MAX_SLOTS;
  const weekday = (o.now.getDay() + 6) % 7 + 1;
  if (o.schedule && !o.schedule.days.includes(weekday)) {
    return { date: day, window, limit, dayOff: true, slots: [], unplaced: [] };
  }
  const minutesOf = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
  const windowStart = Math.max(minutesOf(window.start), ceilQuarter);
  const windowEnd = minutesOf(window.end);

  const pad = (n: number) => String(n).padStart(2, "0");
  const minuteText = (mins: number) => {
    const [y, m, d] = day.split("-").map(Number);
    return localMinute(new Date(y!, m! - 1, d!, Math.floor(mins / 60), mins % 60));
  };

  // Ni lo transparente ni lo de todo el día ocupa una hora concreta.
  const busy: { start: number; end: number }[] = [];
  for (const i of o.items) {
    if (i.all_day || i.transparent) continue;
    const start = minuteOf(i.start, day), end = minuteOf(i.end, day);
    if (end > start) busy.push({ start, end });
  }
  const placed: { start: number; end: number }[] = [];

  // Tareas que ya tienen una actividad hoy (hecha o no), sea bloque, cita o todo el día.
  const scheduled = new Set<string>();
  for (const i of o.items) {
    if (!i.taskPath) continue;
    const today = i.all_day
      ? i.start.slice(0, 10) <= day && i.end.slice(0, 10) > day
      : minuteOf(i.start, day) < 1440 && minuteOf(i.end, day) > 0;
    if (today) scheduled.add(i.taskPath);
  }

  const slots: PlanSlot[] = [];
  const unplaced: DayPlan["unplaced"] = [];
  const seen = new Set<string>();

  for (const task of o.tasks) {
    if (seen.has(task.path)) continue;
    seen.add(task.path);
    if (scheduled.has(task.path)) continue;

    const valid = typeof task.estimate === "number" && Number.isInteger(task.estimate) && task.estimate > 0;
    const minutes = valid ? task.estimate! : DEFAULT_MINUTES;
    const base = { taskPath: task.path, title: task.title, minutes };

    if (slots.length >= limit) {
      unplaced.push({ ...base, reason: "limit" });
      continue;
    }

    let spot: { start: number; end: number } | null = null;
    for (let start = windowStart; start + minutes <= windowEnd; start += 15) {
      const end = start + minutes;
      if (clashes(start, end, busy) || clashes(start, end, placed)) continue;
      spot = { start, end };
      break;
    }
    if (!spot) {
      unplaced.push({ ...base, reason: "no-gap" });
      continue;
    }
    placed.push(spot);
    slots.push({
      ...base,
      start: minuteText(spot.start),
      end: minuteText(spot.end),
      estimated: !valid,
      overdue: task.due !== null && task.due.trim() !== "" && task.due.slice(0, 10) < day,
      projectTitle: task.projectTitle ?? null,
    });
  }

  slots.sort((a, b) => a.start.localeCompare(b.start) || a.end.localeCompare(b.end));
  return { date: day, window, limit, slots, unplaced };
}

export function slotConflicts(slots: { start: string; end: string }[], items: PlanItem[]): boolean {
  const occupying = items.filter((i) => !i.all_day && !i.transparent);
  if (slots.some((s) => occupying.some((i) => s.start < i.end && s.end > i.start))) return true;
  return slots.some((a, idx) => slots.slice(idx + 1).some((b) => a.start < b.end && a.end > b.start));
}
