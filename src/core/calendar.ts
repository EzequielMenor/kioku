// Local calendar minutes are intentionally zone-less; only completion is an instant.
// Todo el día (por fechas), zona IANA opcional y repetición viven en la misma nota (D-29).
import { localDate } from "./dates.ts";
import { isDate, isWall, isValidTimeZone, parseExceptionEntries, parseRecurrence, wallRangeInstant, type CalendarException, type RRule } from "./calendar-recurrence.ts";

export interface BlockData {
  kind: "block" | "event";
  start: string;
  end: string;
  task?: string;
  project?: string;
  area?: string;
  done_at?: string;
  /** Todo el día: `start`/`end` son fechas AAAA-MM-DD (fin exclusivo), sin zona. */
  all_day?: boolean;
  /** Zona IANA (hora de pared de esa zona para `start`/`end`). */
  tz?: string;
  /** Regla RRULE tal como está en la nota (puede no entenderse; se conserva). */
  repeat?: string;
}
export interface CalendarItem extends BlockData {
  path: string;
  title: string;
  hash: string;
  taskPath: string | null;
  projectPath: string | null;
  projectTitle: string | null;
  areaPath: string | null;
  areaTitle: string | null;
  areaColor: string | null;
  state: CalendarState;
  /** Aviso si `repeat` existe pero no se entiende: el evento se muestra una vez. */
  repeatError?: string;
  /** Clave de la ocurrencia original en una serie (`AAAA-MM-DD` o `AAAA-MM-DDTHH:mm`). */
  occurrence?: string;
  /** Ruta de la nota de la serie (las ocurrencias de una serie llevan `path` único). */
  seriesPath?: string;
  /** Calendario externo de solo lectura (ICS): no es una nota y no se puede editar desde Kioku. */
  external?: true;
  calendarId?: string;
  calendarName?: string;
  calendarColor?: string;
  /** Descripción externa: texto no fiable, se pinta como texto y Kio la recibe como dato. */
  description?: string;
  /** TRANSP:TRANSPARENT: se muestra pero no ocupa hueco. */
  transparent?: boolean;
  /** Solo interno para los avisos: la suscripción tiene «Avisar» activado. */
  externalNotify?: boolean;
}
export type CalendarState = "pending" | "active" | "unfinished" | "past" | "done";
export interface Gap { start: string; end: string; minutes: number }

export function localMinute(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function parseLocal(value: unknown): Date {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) throw new Error("Fecha local inválida (YYYY-MM-DDTHH:mm)");
  const date = new Date(value);
  if (!Number.isFinite(date.getTime()) || localMinute(date) !== value) throw new Error("Fecha local inválida (YYYY-MM-DDTHH:mm)");
  return date;
}

export interface ParsedBlock {
  data: BlockData;
  exceptions: CalendarException[];
  /** Entradas de `exceptions` que no se entienden: se conservan tal cual al escribir. */
  preservedExceptions: unknown[];
  rule?: RRule;
  repeatError?: string;
}

/** Frontmatter completo de una actividad: datos públicos, excepciones y regla interpretada (si se entiende). */
export function parseBlockInfo(fm: Record<string, unknown>): ParsedBlock {
  if (fm.kind !== "block" && fm.kind !== "event") throw new Error("Tipo de actividad inválido");
  const rawAllDay = fm.all_day ?? fm.allDay;
  if (rawAllDay !== undefined && rawAllDay !== null && typeof rawAllDay !== "boolean") throw new Error("Propiedad inválida: all_day");
  const allDay = rawAllDay === true;
  const rawTz = fm.tz ?? fm.timezone;
  let tz: string | undefined;
  if (rawTz !== undefined && rawTz !== null && rawTz !== "") {
    if (allDay) throw new Error("Un evento de todo el día no lleva zona horaria");
    if (!isValidTimeZone(rawTz)) throw new Error("Zona horaria inválida (usa un identificador IANA, p. ej. Europe/Madrid)");
    tz = rawTz;
  }
  if (allDay) {
    if (!isDate(fm.start) || !isDate(fm.end)) throw new Error("Un evento de todo el día usa fechas (AAAA-MM-DD)");
    if (fm.end <= fm.start) throw new Error("El fin debe ser posterior al inicio");
  } else if (tz) {
    // Con zona IANA la hora de pared se valida sin mirar la zona del proceso: en el hueco de marzo, 02:30 no existe
    // para `Date` local pero sí es una hora escrita válida en Madrid; el motor la resuelve al siguiente instante.
    if (!isWall(fm.start) || !isWall(fm.end)) throw new Error("Fecha local inválida (YYYY-MM-DDTHH:mm)");
    if (fm.end <= fm.start) throw new Error("El fin debe ser posterior al inicio");
  } else {
    const start = parseLocal(fm.start), end = parseLocal(fm.end);
    if (end <= start) throw new Error("El fin debe ser posterior al inicio");
  }
  const rawRepeat = fm.repeat ?? fm.rrule;
  let repeat: string | undefined;
  if (rawRepeat !== undefined && rawRepeat !== null) {
    if (typeof rawRepeat !== "string") throw new Error("Propiedad inválida: repeat");
    if (rawRepeat.trim()) repeat = rawRepeat.trim();
  }
  // Un evento puede enlazar una tarea (reunión → preparar), pero no se termina: la tarea y el bloque se completan por separado.
  if (fm.kind === "event" && fm.done_at) throw new Error("Un evento no se termina como bloque");
  for (const key of ["task", "project", "area", "done_at"] as const) {
    if (fm[key] !== undefined && fm[key] !== null && typeof fm[key] !== "string") throw new Error(`Propiedad inválida: ${key}`);
  }
  if (fm.done_at && !Number.isFinite(Date.parse(String(fm.done_at)))) throw new Error("Fecha de finalización inválida");
  const data: BlockData = {
    kind: fm.kind, start: fm.start as string, end: fm.end as string,
    ...(fm.task ? { task: fm.task as string } : {}),
    ...(fm.project ? { project: fm.project as string } : {}),
    ...(fm.area ? { area: fm.area as string } : {}),
    ...(fm.done_at ? { done_at: fm.done_at as string } : {}),
    ...(allDay ? { all_day: true } : {}),
    ...(tz ? { tz } : {}),
    ...(repeat ? { repeat } : {}),
  };
  const parsed = repeat ? parseRecurrence(repeat) : null;
  const exceptions = parseExceptionEntries(fm.exceptions);
  return {
    data,
    exceptions: exceptions.valid,
    preservedExceptions: exceptions.preserved,
    ...(parsed?.ok ? { rule: parsed.rule } : {}),
    ...(parsed && !parsed.ok ? { repeatError: `Repetición no válida: ${parsed.error}. Se muestra una sola vez.` } : {}),
  };
}

export function parseBlock(fm: Record<string, unknown>): BlockData {
  return parseBlockInfo(fm).data;
}

export function taskEstimate(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : null;
}

/** Instante de un bloque para estado: zona si tiene, local flotante si no. */
export function blockInstant(block: Pick<BlockData, "start" | "end" | "tz">, now: Date): CalendarState | null {
  if (block.tz) {
    const { startMs, endMs } = wallRangeInstant(block.start, block.end, block.tz);
    const t = now.getTime();
    return t < startMs ? "pending" : t < endMs ? "active" : null;
  }
  return null;
}

export function calendarState(block: BlockData, now: Date): CalendarState {
  if (block.done_at) return "done";
  if (block.all_day) {
    const today = localDate(now);
    const start = block.start.slice(0, 10), end = block.end.slice(0, 10);
    if (today < start) return "pending";
    if (today < end) return "active";
    return block.kind === "event" ? "past" : "unfinished";
  }
  if (block.tz) {
    const { startMs, endMs } = wallRangeInstant(block.start, block.end, block.tz);
    const t = now.getTime();
    if (t < startMs) return "pending";
    if (t < endMs) return "active";
    return block.kind === "event" ? "past" : "unfinished";
  }
  if (now < parseLocal(block.start)) return "pending";
  if (now < parseLocal(block.end)) return "active";
  return block.kind === "event" ? "past" : "unfinished";
}

/** Union occupied ranges before finding gaps; overlapping activities never double-count. */
export function freeGaps(blocks: BlockData[], day: string): Gap[] {
  const start = `${day}T07:00`, end = `${day}T22:00`;
  parseLocal(start); parseLocal(end);
  // Los eventos de todo el día van en su franja y no ocupan una hora concreta ni recortan los huecos.
  const occupied = blocks.filter((b) => !b.all_day && b.start < end && b.end > start)
    .map((b) => ({ start: b.start < start ? start : b.start, end: b.end > end ? end : b.end }))
    .sort((a, b) => a.start.localeCompare(b.start));
  const gaps: Gap[] = [];
  let cursor = start;
  const add = (a: string, b: string) => {
    if (a < b) gaps.push({ start: a, end: b, minutes: Math.round((parseLocal(b).getTime() - parseLocal(a).getTime()) / 60_000) });
  };
  for (const b of occupied) {
    add(cursor, b.start);
    if (b.end > cursor) cursor = b.end;
  }
  add(cursor, end);
  return gaps;
}
