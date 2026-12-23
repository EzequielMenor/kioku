import type { Kioku, TaskInput } from "./kioku.ts";
import { relationTarget, type NoteRow } from "./index.ts";
import { parseNote, setFrontmatter } from "./markdown.ts";
import { VaultError } from "./vault.ts";
import { addDays, diffDays } from "./dates.ts";
import { calendarState, parseBlockInfo, parseLocal, taskEstimate, type BlockData, type CalendarItem, type CalendarState, type ParsedBlock } from "./calendar.ts";
import {
  expandOccurrences, isDate, isSeriesOccurrence, isWall, originalOccurrenceEnd, parseRecurrence,
  processMinute, serializeExceptions, shiftRuleForSeries, shiftWall, wallDelta, wallInZone, wallRangeInstant,
  type CalendarException, type ExpandedOccurrence,
} from "./calendar-recurrence.ts";

export interface CalendarInput {
  id: string;
  title: string;
  kind: "block" | "event";
  start: string;
  end: string;
  taskPath?: string | null;
  projectPath?: string | null;
  areaPath?: string | null;
  allDay?: boolean | null;
  timezone?: string | null;
  tz?: string | null;
  repeat?: string | null;
}

export interface CalendarChanges {
  title?: string;
  kind?: "block" | "event";
  start?: string;
  end?: string;
  allDay?: boolean | null;
  timezone?: string | null;
  tz?: string | null;
  repeat?: string | null;
}

export interface OccurrenceOptions {
  scope?: "occurrence" | "series";
  occurrence?: string | null;
}

/** Calendarios externos de solo lectura (ICS): se consultan al vuelo y no son notas de la bóveda. */
export interface ExternalCalendarSource {
  range(from: string, to: string, now: Date): CalendarItem[];
  mobileVisible(calendarId: string): boolean;
}

type Target = {
  notePath: string;
  occurrenceKey: string | null;
  series: boolean;
  scope: "occurrence" | "series";
  note: NoteRow;
  info: ParsedBlock;
};

const OCCURRENCE_SEGMENT = /^(.*\.md)\/(\d{4}-\d{2}-\d{2}(?:T\d{2}-\d{2})?)\.md$/;

/** Ruta de una ocurrencia válida también para la app iOS publicada (termina en `.md` y no tiene `#`). */
export function occurrencePath(notePath: string, key: string): string {
  return `${notePath}/${key.replace(/:/g, "-")}.md`;
}

/** Separa una ruta de ocurrencia (`Calendario/x.md/<clave>.md` o la antigua `Calendario/x.md#AAAA-MM-DD[THH:mm]`) en nota y clave. */
export function splitCalendarPath(path: string): { notePath: string; occurrence: string | null } {
  const i = path.indexOf("#");
  if (i >= 0 && path.slice(0, i).toLowerCase().endsWith(".md")) {
    const key = path.slice(i + 1).trim();
    if (/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2})?$/.test(key)) return { notePath: path.slice(0, i), occurrence: key };
  }
  const m = OCCURRENCE_SEGMENT.exec(path);
  if (m) {
    const key = m[2].replace(/T(\d{2})-(\d{2})$/, "T$1:$2");
    return { notePath: m[1], occurrence: key };
  }
  return { notePath: path, occurrence: null };
}

function apiSpan(start: string, end: string, allDay: boolean, tz?: string) {
  if (allDay) {
    const apiStart = `${start}T00:00`, apiEnd = `${end}T00:00`;
    return { apiStart, apiEnd, startMs: new Date(apiStart).getTime(), endMs: new Date(apiEnd).getTime() };
  }
  if (tz) {
    const r = wallRangeInstant(start, end, tz);
    return { apiStart: processMinute(r.startMs), apiEnd: processMinute(r.endMs), startMs: r.startMs, endMs: r.endMs };
  }
  return { apiStart: start, apiEnd: end, startMs: new Date(start).getTime(), endMs: new Date(end).getTime() };
}

function stateAt(kind: "block" | "event", doneAt: string | undefined, allDay: boolean, startMs: number, endMs: number, now: Date, dates?: { start: string; end: string }): CalendarState {
  if (doneAt) return "done";
  if (allDay && dates) {
    const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
    if (today < dates.start) return "pending";
    if (today < dates.end) return "active";
    return kind === "event" ? "past" : "unfinished";
  }
  const t = now.getTime();
  if (t < startMs) return "pending";
  if (t < endMs) return "active";
  return kind === "event" ? "past" : "unfinished";
}

const datePart = (value: string) => value.slice(0, 10);

export class Calendar {
  constructor(privateHost: Kioku, now: () => Date) {
    this.host = privateHost; this.now = now;
  }
  private host: Kioku;
  private now: () => Date;
  private external?: ExternalCalendarSource;

  setExternalCalendars(source: ExternalCalendarSource | undefined): void { this.external = source; }
  externalMobileVisible(calendarId: string | undefined): boolean {
    if (!calendarId) return true;
    return this.external?.mobileVisible(calendarId) ?? true;
  }

  private relation(value: unknown): string | null {
    const target = relationTarget(value);
    return target ? this.host.index.resolve(target) : null;
  }

  private relations(data: BlockData) {
    const taskPath = this.relation(data.task), task = taskPath ? this.host.index.getNote(taskPath) : null;
    const projectPath = this.relation(data.project) ?? (task ? this.relation(task.fm.project) : null);
    // El área es independiente del proyecto; si ya no es un área válida (borrada, color roto) la actividad se muestra sin área.
    const areaPath = this.relation(data.area), area = areaPath ? this.host.areas.get(areaPath) : null;
    return {
      taskPath, projectPath,
      projectTitle: projectPath ? this.host.index.getNote(projectPath)?.title ?? null : null,
      areaPath: area?.path ?? null, areaTitle: area?.title ?? null, areaColor: area?.color ?? null,
    };
  }

  /** Actividad maestra (la nota): los eventos actuales tienen exactamente los mismos campos que antes. */
  private masterItem(path: string, note: NoteRow, info: ParsedBlock): CalendarItem {
    const data = info.data;
    const allDay = !!data.all_day;
    const span = apiSpan(data.start, data.end, allDay, data.tz);
    let state: CalendarState;
    if (allDay || !data.tz) state = calendarState(data, this.now());
    else state = stateAt(data.kind, data.done_at, false, span.startMs, span.endMs, this.now());
    return {
      ...data,
      path, title: note.title, hash: note.hash, ...this.relations(data),
      start: span.apiStart, end: span.apiEnd,
      state,
      ...(info.repeatError ? { repeatError: info.repeatError } : {}),
    };
  }

  private occurrenceItem(note: NoteRow, info: ParsedBlock, occ: ExpandedOccurrence): CalendarItem {
    const data = info.data;
    const allDay = !!data.all_day;
    const kind = occ.kind ?? data.kind;
    const doneAt = occ.done_at ?? data.done_at;
    const { done_at: _done, ...rest } = data;
    return {
      ...rest, kind,
      path: occurrencePath(note.path, occ.occurrence), title: occ.title ?? note.title, hash: note.hash,
      ...this.relations(data),
      start: occ.apiStart, end: occ.apiEnd,
      ...(doneAt ? { done_at: doneAt } : {}),
      occurrence: occ.occurrence, seriesPath: note.path,
      state: stateAt(kind, doneAt, allDay, occ.startMs, occ.endMs, this.now(), { start: occ.start, end: occ.end }),
    };
  }

  private block(path: string): { note: NoteRow; info: ParsedBlock } {
    const { notePath } = splitCalendarPath(path);
    const note = this.host.index.getNote(notePath);
    if (!note || note.type !== "block" || note.fmError) throw new VaultError("invalid", "No es una actividad de calendario válida");
    let info: ParsedBlock;
    try { info = parseBlockInfo(note.fm); } catch (e) { throw new VaultError("invalid", (e as Error).message); }
    return { note, info };
  }

  private item(path: string): CalendarItem {
    const { notePath, occurrence } = splitCalendarPath(path);
    const { note, info } = this.block(notePath);
    if (occurrence) return this.occurrenceByKey(note, info, occurrence);
    return this.masterItem(notePath, note, info);
  }

  /** Construye la ocurrencia `key` tal como quedaría con sus excepciones actuales (sin filtrar por rango). */
  private occurrenceByKey(note: NoteRow, info: ParsedBlock, key: string): CalendarItem {
    const data = info.data;
    const allDay = !!data.all_day;
    const ex = info.exceptions.find((e) => e.occurrence === key);
    const start = ex?.start ?? key;
    const originalEnd = originalOccurrenceEnd(allDay, data.start, data.end, key);
    const end = ex?.end ?? (ex?.start ? originalOccurrenceEnd(allDay, data.start, data.end, ex.start) : originalEnd);
    const span = apiSpan(start, end, allDay, data.tz);
    const kind = ex?.kind ?? data.kind;
    const doneAt = ex?.done_at ?? data.done_at;
    const { done_at: _done, ...rest } = data;
    return {
      ...rest, kind,
      path: occurrencePath(note.path, key), title: ex?.title ?? note.title, hash: note.hash,
      ...this.relations(data),
      start: span.apiStart, end: span.apiEnd,
      ...(doneAt ? { done_at: doneAt } : {}),
      occurrence: key, seriesPath: note.path,
      state: stateAt(kind, doneAt, allDay, span.startMs, span.endMs, this.now(), { start, end }),
    };
  }

  range(from: string, to: string) {
    parseLocal(from + "T00:00"); parseLocal(to + "T00:00");
    if (to < from || diffDays(from, to) > 366) throw new VaultError("invalid", "Rango inválido (máximo 367 días)");
    const items: CalendarItem[] = [], invalid: { path: string }[] = [];
    const fromStart = from + "T00:00", toNext = addDays(to, 1) + "T00:00";
    const rangeStartMs = new Date(fromStart).getTime(), rangeEndMs = new Date(toNext).getTime();
    for (const row of this.host.index.blockRange(fromStart, toNext)) {
      if (!row.valid) { invalid.push({ path: row.path }); continue; }
      try {
        const note = this.host.index.getNote(row.path);
        if (!note) { invalid.push({ path: row.path }); continue; }
        const info = parseBlockInfo(note.fm);
        const data = info.data;
        if (info.rule) {
          const expanded = expandOccurrences({
            start: data.start, end: data.end, allDay: !!data.all_day, tz: data.tz, rule: info.rule,
            exceptions: info.exceptions, from, to,
          });
          for (const occ of expanded) items.push(this.occurrenceItem(note, info, occ));
        } else {
          const b = this.masterItem(row.path, note, info);
          const overlaps = data.tz && !data.all_day
            ? (() => { const s = apiSpan(data.start, data.end, false, data.tz); return s.startMs < rangeEndMs && s.endMs > rangeStartMs; })()
            : b.start < toNext && b.end > fromStart;
          if (overlaps) items.push(b);
        }
      } catch { invalid.push({ path: row.path }); }
    }
    const tasks = this.host.index.tasks({ status: ["todo", "doing"] }).map((t) => {
      const note = this.host.index.getNote(t.path);
      return { ...t, estimate: taskEstimate(note?.fm.estimate), hash: note?.hash ?? "" };
    });
    if (this.external) {
      const now = this.now();
      for (const item of this.external.range(from, to, now)) items.push(item);
    }
    return { items: items.sort((a, b) => a.start.localeCompare(b.start) || a.path.localeCompare(b.path)), tasks, invalid, now: this.now().toISOString() };
  }

  /** Proyectos que se ofrecen al crear o editar una tarea, por título. */
  projects(): { path: string; title: string }[] {
    return this.host.index.listNotes({ type: "project", limit: 500 }).map(({ path, title }) => ({ path, title }))
      .sort((a, b) => a.title.localeCompare(b.title, "es", { sensitivity: "base" }) || a.path.localeCompare(b.path));
  }

  async create(input: CalendarInput): Promise<CalendarItem> {
    return this.host.vault.exclusive(async () => {
      if (typeof input.id !== "string" || !/^[a-zA-Z0-9-]{8,64}$/.test(input.id)) throw new VaultError("invalid", "Identificador de calendario inválido");
      if (typeof input.title !== "string" || !input.title.trim()) throw new VaultError("invalid", "Escribí un título");
      const fm: Record<string, unknown> = { kind: input.kind, start: input.start, end: input.end };
      for (const [key, type] of [["taskPath", "task"], ["projectPath", "project"]] as const) {
        const ref = input[key];
        if (!ref) continue;
        const n = this.host.index.getNote(ref);
        if (!n || n.type !== type || /[\[\]#|\n\r]/.test(ref)) throw new VaultError("invalid", type === "task" ? "La tarea no existe o no es válida" : "El proyecto no existe o no es válido");
        fm[type] = "[[" + ref.replace(/\.md$/i, "") + "]]";
      }
      if (input.areaPath !== undefined && input.areaPath !== null) fm.area = this.areaLink(input.areaPath);
      const allDay = input.allDay === true;
      if (allDay) fm.all_day = true;
      const tz = input.timezone ?? input.tz;
      if (typeof tz === "string" && tz.trim()) fm.tz = tz.trim();
      if (input.repeat !== undefined && input.repeat !== null && input.repeat.trim()) {
        const parsed = parseRecurrence(input.repeat.trim());
        if (!parsed.ok) throw new VaultError("invalid", parsed.error);
        fm.repeat = parsed.canonical;
      }
      let next: ParsedBlock;
      try { next = parseBlockInfo(fm); } catch (e) { throw new VaultError("invalid", (e as Error).message); }
      const path = "Calendario/" + input.id + ".md";
      const existing = this.host.index.getNote(path);
      if (existing) {
        const old = parseBlockInfo(existing.fm);
        if (existing.title !== input.title.trim() || old.data.kind !== next.data.kind || old.data.start !== next.data.start || old.data.end !== next.data.end
          || old.data.task !== fm.task || old.data.project !== fm.project || old.data.area !== fm.area
          || !!old.data.all_day !== !!next.data.all_day || (old.data.tz ?? undefined) !== (next.data.tz ?? undefined) || (old.data.repeat ?? undefined) !== (next.data.repeat ?? undefined)) {
          throw new VaultError("conflict", "El identificador ya corresponde a otra actividad");
        }
        return this.masterItem(path, existing, old);
      }
      await this.host.createNote({ title: input.id, type: "block", folder: "Calendario", fm: { ...fm, title: input.title.trim() } });
      return this.item(path);
    });
  }

  /** El enlace `[[Areas/<id>]]` de un área existente y válida; cualquier otra ruta se rechaza antes de escribir. */
  private areaLink(ref: unknown): string {
    if (typeof ref !== "string" || /[\[\]#|\n\r]/.test(ref) || !this.host.areas.get(ref)) throw new VaultError("invalid", "El área no existe o no es válida");
    return "[[" + ref.replace(/\.md$/i, "") + "]]";
  }

  /** Asigna, cambia o quita (`null`) el área de un bloque o evento; no toca su tarea, su proyecto ni el resto del Markdown. */
  async setArea(path: string, areaPath: string | null, hash: string): Promise<CalendarItem> {
    const { notePath } = splitCalendarPath(path);
    const { note, info } = this.block(notePath);
    const b = this.masterItem(notePath, note, info);
    const link = areaPath === null ? null : this.areaLink(areaPath);
    if (areaPath === null ? !b.area : b.areaPath === areaPath) return b;
    await this.patch(notePath, { area: link }, hash);
    return this.item(notePath);
  }

  /** Enlaza una tarea existente a un bloque o evento, la cambia o la quita (`null`); no toca la tarea ni la finalización de la actividad. */
  async linkTask(path: string, taskPath: string | null, hash: string): Promise<CalendarItem> {
    const { notePath } = splitCalendarPath(path);
    const { note, info } = this.block(notePath);
    const b = this.masterItem(notePath, note, info);
    let link: string | null = null, task: string | null = null;
    if (taskPath !== null) {
      const n = typeof taskPath === "string" && !/[\[\]#|\n\r]/.test(taskPath) ? this.host.index.getNote(taskPath) : null;
      if (!n || n.type !== "task") throw new VaultError("invalid", "La tarea no existe o no es válida");
      task = n.path;
      link = "[[" + n.path.replace(/\.md$/i, "") + "]]";
    }
    // El hash se comprueba también cuando el enlace ya está como se pide (o ya no hay enlace): el cambio nulo no se salta la validación.
    const current = await this.current(notePath, hash);
    if (task === null ? !b.task : b.taskPath === task) return b;
    await this.host.saveNote(notePath, setFrontmatter(current.text, { task: link }), hash);
    return this.item(notePath);
  }

  /** Crea una tarea nueva (título literal) y la enlaza a la actividad. La actividad y su `hash` se comprueban antes de crear nada. */
  async linkNewTask(path: string, task: TaskInput, hash: string): Promise<CalendarItem> {
    const { notePath } = splitCalendarPath(path);
    return this.host.vault.exclusive(async () => {
      this.item(notePath);
      await this.current(notePath, hash);
      const created = await this.host.createTask(task);
      return this.linkTask(notePath, created.path, hash);
    });
  }

  /** Resuelve ruta/ocurrencia/ámbito. En una serie, un cliente antiguo con solo ruta y hash se rechaza sin escribir. */
  private target(path: string, opts: OccurrenceOptions, verb: string): Target {
    const { notePath, occurrence: fromPath } = splitCalendarPath(path);
    const { note, info } = this.block(notePath);
    const series = info.data.repeat !== undefined;
    const bodyKey = typeof opts.occurrence === "string" && opts.occurrence.trim() ? opts.occurrence.trim() : null;
    const key = bodyKey ?? fromPath;
    if (opts.scope !== undefined && opts.scope !== "occurrence" && opts.scope !== "series") throw new VaultError("invalid", "Indica si el cambio es «solo esta» ocurrencia o «toda la serie»");
    if (!series) {
      if (key && key !== info.data.start) {
        // En un evento suelto la única ocurrencia es él mismo; una clave ajena no se acepta.
        throw new VaultError("invalid", "La ocurrencia no pertenece a la serie");
      }
      return { notePath, occurrenceKey: null, series: false, scope: "series", note, info };
    }
    if (opts.scope === "series") {
      if (key) {
        if (!info.rule) throw new VaultError("invalid", "La repetición de esta actividad no se entiende: no se puede identificar la ocurrencia");
        if (!isSeriesOccurrence({ start: info.data.start, end: info.data.end, allDay: !!info.data.all_day, rule: info.rule }, key)) {
          throw new VaultError("invalid", "La ocurrencia no pertenece a la serie");
        }
      }
      return { notePath, occurrenceKey: key, series: true, scope: "series", note, info };
    }
    if (opts.scope === "occurrence" || key) {
      if (!key) throw new VaultError("invalid", `Indica qué ocurrencia quieres ${verb} (scope: «occurrence» lleva «occurrence» o la ruta única de la ocurrencia)`);
      if (!info.rule) throw new VaultError("invalid", "La repetición de esta actividad no se entiende: corrígela antes de cambiar o borrar una ocurrencia");
      if (!isSeriesOccurrence({ start: info.data.start, end: info.data.end, allDay: !!info.data.all_day, rule: info.rule }, key)) {
        throw new VaultError("invalid", "La ocurrencia no pertenece a la serie");
      }
      return { notePath, occurrenceKey: key, series: true, scope: "occurrence", note, info };
    }
    throw new VaultError("invalid", `Esta actividad se repite: indica si quieres ${verb} «solo esta» ocurrencia (scope: occurrence) o «toda la serie» (scope: series)`);
  }

  private checkInterval(data: BlockData, start: string, end: string): void {
    try {
      parseBlockInfo({
        kind: data.kind, start, end,
        ...(data.all_day ? { all_day: true } : {}),
        ...(data.tz ? { tz: data.tz } : {}),
        ...(data.repeat ? { repeat: data.repeat } : {}),
        ...(data.kind === "block" && data.done_at ? { done_at: data.done_at } : {}),
      });
    } catch (e) { throw new VaultError("invalid", (e as Error).message); }
  }

  /** Lo que lee la API es la hora local del proceso; al escribir se interpreta igual y se guarda en la hora de pared de la cita. */
  private frameInput(data: BlockData, value: string): string {
    if (!data.tz || !isWall(value)) return value;
    let instant: number;
    try { instant = parseLocal(value).getTime(); } catch (e) { throw new VaultError("invalid", (e as Error).message); }
    return wallInZone(instant, data.tz);
  }

  private effectiveOccurrence(info: ParsedBlock, key: string): { start: string; end: string } {
    const data = info.data;
    const ex = info.exceptions.find((e) => e.occurrence === key);
    const originalEnd = originalOccurrenceEnd(!!data.all_day, data.start, data.end, key);
    const start = ex?.start ?? key;
    const end = ex?.end ?? (ex?.start ? originalOccurrenceEnd(!!data.all_day, data.start, data.end, ex.start) : originalEnd);
    return { start, end };
  }

  private cleanException(e: CalendarException): CalendarException | null {
    const out: CalendarException = { occurrence: e.occurrence, ...(e.extra ? { extra: e.extra } : {}) };
    if (e.cancelled) out.cancelled = true;
    if (e.start) out.start = e.start;
    if (e.end) out.end = e.end;
    if (e.title) out.title = e.title;
    if (e.kind) out.kind = e.kind;
    if (e.done_at) out.done_at = e.done_at;
    return Object.keys(out).length > 1 || out.cancelled ? out : null;
  }

  private nextExceptions(info: ParsedBlock, key: string, next: CalendarException | null): { list: CalendarException[]; changed: boolean } {
    const map = new Map(info.exceptions.map((e) => [e.occurrence, { ...e }]));
    const cleaned = next ? this.cleanException(next) : null;
    if (cleaned) map.set(key, cleaned); else map.delete(key);
    const list = [...map.values()];
    const before = JSON.stringify(serializeExceptions(info.exceptions, info.preservedExceptions));
    const after = JSON.stringify(serializeExceptions(list, info.preservedExceptions));
    return { list, changed: before !== after };
  }

  /** Desplaza claves y horarios de las excepciones válidas; las entradas preservadas no se tocan. */
  private shiftExceptions(info: ParsedBlock, data: BlockData, delta: { startMs: number; endMs: number; startDays: number; endDays: number }): CalendarException[] | null {
    if (!info.exceptions.length) return null;
    const allDay = !!data.all_day;
    const occurrences = allDay ? (v: string) => addDays(v, delta.startDays) : (v: string) => shiftWall(v, delta.startMs);
    const starts = allDay ? (v: string) => addDays(v, delta.startDays) : (v: string) => shiftWall(v, delta.startMs);
    const ends = allDay ? (v: string) => addDays(v, delta.endDays) : (v: string) => shiftWall(v, delta.endMs);
    return info.exceptions.map((e) => ({
      ...e,
      occurrence: isDate(e.occurrence) || isWall(e.occurrence) ? occurrences(e.occurrence) : e.occurrence,
      ...(e.start && (isDate(e.start) || isWall(e.start)) ? { start: starts(e.start) } : {}),
      ...(e.end && (isDate(e.end) || isWall(e.end)) ? { end: ends(e.end) } : {}),
    }));
  }

  /** Propiedades para mover o cambiar el horario de toda la serie: inicio/fin, regla, UNTIL y excepciones con el mismo desplazamiento. */
  private seriesShiftProps(t: Target, fromStart: string, fromEnd: string, toStart: string, toEnd: string): Record<string, unknown> {
    const data = t.info.data;
    const allDay = !!data.all_day;
    if (allDay) {
      if (!isDate(fromStart) || !isDate(fromEnd) || !isDate(toStart) || !isDate(toEnd)) throw new VaultError("invalid", "Un evento de todo el día usa fechas (AAAA-MM-DD)");
    }
    const deltaStartMs = allDay ? diffDays(fromStart, toStart) * 86_400_000 : wallDelta(fromStart, toStart);
    const deltaEndMs = allDay ? diffDays(fromEnd, toEnd) * 86_400_000 : wallDelta(fromEnd, toEnd);
    const newStart = deltaStartMs === 0 ? data.start : (allDay ? addDays(data.start, diffDays(fromStart, toStart)) : shiftWall(data.start, deltaStartMs));
    const newEnd = deltaEndMs === 0 ? data.end : (allDay ? addDays(data.end, diffDays(fromEnd, toEnd)) : shiftWall(data.end, deltaEndMs));
    // Los días de la regla los marca la serie: una ocurrencia ya movida puede cruzar la medianoche sin que la serie lo haga.
    const deltaStartDays = diffDays(datePart(data.start), datePart(newStart));
    const deltaEndDays = diffDays(datePart(data.end), datePart(newEnd));
    const props: Record<string, unknown> = { start: newStart, end: newEnd };
    let nextRepeat = data.repeat;
    if (deltaStartMs !== 0 || deltaStartDays !== 0) {
      if (data.repeat !== undefined) {
        if (!t.info.rule) throw new VaultError("invalid", "La repetición de esta actividad no se entiende: no se puede desplazar la serie con exactitud");
        if (allDay !== (isDate(newStart) && isDate(newEnd))) throw new VaultError("invalid", "No se puede cambiar entre todo el día y con hora una serie con repetición");
        const shifted = shiftRuleForSeries(t.info.rule, {
          deltaMs: deltaStartMs, deltaDays: deltaStartDays,
          startDate: datePart(data.start), newStartDate: datePart(newStart),
          allDay, tz: data.tz,
        });
        if (!shifted.ok) throw new VaultError("invalid", shifted.error);
        nextRepeat = shifted.canonical;
        if (nextRepeat !== data.repeat) props.repeat = nextRepeat;
      }
    }
    const shifted = this.shiftExceptions(t.info, data, { startMs: deltaStartMs, endMs: deltaEndMs, startDays: deltaStartDays, endDays: deltaEndDays });
    if (shifted) {
      const before = JSON.stringify(serializeExceptions(t.info.exceptions, t.info.preservedExceptions));
      const after = JSON.stringify(serializeExceptions(shifted, t.info.preservedExceptions));
      if (before !== after) props.exceptions = serializeExceptions(shifted, t.info.preservedExceptions);
    }
    try {
      parseBlockInfo({
        kind: data.kind, start: newStart, end: newEnd,
        ...(allDay ? { all_day: true } : {}),
        ...(data.tz ? { tz: data.tz } : {}),
        ...(nextRepeat ? { repeat: nextRepeat } : {}),
        ...(data.task ? { task: data.task } : {}),
        ...(data.project ? { project: data.project } : {}),
        ...(data.area ? { area: data.area } : {}),
        ...(data.kind === "block" && data.done_at ? { done_at: data.done_at } : {}),
      });
    } catch (e) { throw new VaultError("invalid", (e as Error).message); }
    return props;
  }

  async move(path: string, start: string, end: string, hash: string, opts: OccurrenceOptions = {}): Promise<CalendarItem> {
    const t = this.target(path, opts, "mover");
    const data = t.info.data;
    const inStart = this.frameInput(data, start), inEnd = this.frameInput(data, end);
    if (t.scope === "occurrence" && t.occurrenceKey) {
      this.checkInterval(data, inStart, inEnd);
      const key = t.occurrenceKey;
      const current = t.info.exceptions.find((e) => e.occurrence === key);
      const originalEnd = originalOccurrenceEnd(!!data.all_day, data.start, data.end, key);
      const curStart = current?.start ?? key, curEnd = current?.end ?? originalEnd;
      if (curStart === inStart && curEnd === inEnd) return this.item(occurrencePath(t.notePath, key));
      const next: CalendarException = { ...(current ?? { occurrence: key }), cancelled: false, start: inStart, end: inEnd };
      const { list, changed } = this.nextExceptions(t.info, key, next);
      if (changed) await this.patch(t.notePath, { exceptions: serializeExceptions(list, t.info.preservedExceptions) }, hash);
      return this.item(occurrencePath(t.notePath, key));
    }
    if (t.series && t.occurrenceKey) {
      const eff = this.effectiveOccurrence(t.info, t.occurrenceKey);
      this.checkInterval({ ...data, start: eff.start, end: eff.end }, inStart, inEnd);
      if (eff.start === inStart && eff.end === inEnd) return this.item(t.notePath);
      const props = this.seriesShiftProps(t, eff.start, eff.end, inStart, inEnd);
      await this.patch(t.notePath, props, hash);
      return this.item(t.notePath);
    }
    this.checkInterval(data, inStart, inEnd);
    if (data.start === inStart && data.end === inEnd) return this.item(t.notePath);
    const props = t.series
      ? this.seriesShiftProps(t, data.start, data.end, inStart, inEnd)
      : { start: inStart, end: inEnd };
    await this.patch(t.notePath, props, hash);
    return this.item(t.notePath);
  }

  /** Cambia título, tipo, inicio o fin (lo no indicado queda igual). Un evento conserva su tarea, pero no se termina: al pasar a evento se suelta la finalización. Todo se valida antes de escribir. */
  async update(path: string, changes: CalendarChanges, hash: string, opts: OccurrenceOptions = {}): Promise<CalendarItem> {
    const t = this.target(path, opts, "editar");
    const data = t.info.data;
    if (t.scope === "occurrence" && t.occurrenceKey) {
      if (changes.allDay !== undefined || changes.timezone !== undefined || changes.tz !== undefined || changes.repeat !== undefined) {
        throw new VaultError("invalid", "Todo el día, la zona y la repetición solo se cambian en toda la serie (scope: series)");
      }
      const key = t.occurrenceKey;
      const current = t.info.exceptions.find((e) => e.occurrence === key);
      const originalEnd = originalOccurrenceEnd(!!data.all_day, data.start, data.end, key);
      const curStart = current?.start ?? key, curEnd = current?.end ?? originalEnd;
      const nextStart = changes.start !== undefined ? this.frameInput(data, changes.start) : curStart;
      const nextEnd = changes.end !== undefined ? this.frameInput(data, changes.end) : curEnd;
      const nextKind = changes.kind ?? current?.kind ?? data.kind;
      this.checkInterval({ ...data, kind: nextKind }, nextStart, nextEnd);
      let title = current?.title;
      if (changes.title !== undefined) {
        const clean = typeof changes.title === "string" ? changes.title.trim() : "";
        if (!clean) throw new VaultError("invalid", "Escribí un título");
        title = clean === t.note.title ? undefined : clean;
      }
      const next: CalendarException = {
        occurrence: key,
        ...(current?.extra ? { extra: current.extra } : {}),
        ...(current?.cancelled ? { cancelled: true } : {}),
        ...(current?.done_at ? { done_at: current.done_at } : {}),
      };
      if (nextStart !== key || nextEnd !== originalEnd) { next.start = nextStart; next.end = nextEnd; }
      if (title) next.title = title;
      if (nextKind !== data.kind) next.kind = nextKind;
      const { list, changed } = this.nextExceptions(t.info, key, next);
      if (changed) await this.patch(t.notePath, { exceptions: serializeExceptions(list, t.info.preservedExceptions) }, hash);
      return this.item(occurrencePath(t.notePath, key));
    }
    const props: Record<string, unknown> = {};
    if (changes.title !== undefined) {
      const title = typeof changes.title === "string" ? changes.title.trim() : "";
      if (!title) throw new VaultError("invalid", "Escribí un título");
      if (title !== t.note.title) props.title = title;
    }
    const nextKind = changes.kind ?? data.kind;
    if (nextKind !== "block" && nextKind !== "event") throw new VaultError("invalid", "Tipo de actividad inválido");
    const hasAllDay = changes.allDay !== undefined;
    const nextAllDay = hasAllDay ? changes.allDay === true : !!data.all_day;
    const tzChange = changes.timezone !== undefined ? changes.timezone : changes.tz;
    const hasTz = tzChange !== undefined;
    const nextTz = hasTz ? (typeof tzChange === "string" && tzChange.trim() ? tzChange.trim() : undefined) : data.tz;
    const hasRepeat = changes.repeat !== undefined;
    let nextRepeat = data.repeat;
    if (hasRepeat) {
      const r = changes.repeat;
      if (r === null || r === undefined || (typeof r === "string" && !r.trim())) nextRepeat = undefined;
      else if (typeof r === "string") {
        const parsed = parseRecurrence(r.trim());
        if (!parsed.ok) throw new VaultError("invalid", parsed.error);
        nextRepeat = parsed.canonical;
      } else throw new VaultError("invalid", "Propiedad inválida: repeat");
    }
    const timeChanged = changes.start !== undefined || changes.end !== undefined;
    let finalStart = data.start, finalEnd = data.end;
    let shiftedExceptions: Record<string, unknown> | undefined;
    let shiftedRepeat: string | undefined;
    if (timeChanged) {
      // Si a la vez cambia la zona, la hora es la escrita en la zona nueva, igual que al crear.
      const frame = (value: string) => (nextTz === data.tz ? this.frameInput(data, value) : value);
      const inStart = changes.start !== undefined ? frame(changes.start) : undefined;
      const inEnd = changes.end !== undefined ? frame(changes.end) : undefined;
      if (t.series && hasRepeat && t.info.data.repeat !== undefined) {
        throw new VaultError("invalid", "No se puede cambiar la repetición y el horario a la vez en una serie: hazlo en dos pasos");
      }
      if (nextAllDay !== !!data.all_day && t.series && (data.repeat !== undefined || t.info.exceptions.length)) {
        throw new VaultError("invalid", "No se puede cambiar entre todo el día y con hora una serie con repetición o excepciones");
      }
      if (t.series && t.occurrenceKey && nextAllDay === !!data.all_day) {
        const eff = this.effectiveOccurrence(t.info, t.occurrenceKey);
        const desiredStart = inStart ?? eff.start;
        const desiredEnd = inEnd ?? eff.end;
        if (desiredStart !== eff.start || desiredEnd !== eff.end) {
          const shifted = this.seriesShiftProps(t, eff.start, eff.end, desiredStart, desiredEnd);
          finalStart = shifted.start as string;
          finalEnd = shifted.end as string;
          if (shifted.repeat !== undefined) shiftedRepeat = shifted.repeat as string;
          if (shifted.exceptions !== undefined) shiftedExceptions = { exceptions: shifted.exceptions };
        } else {
          finalStart = data.start; finalEnd = data.end;
        }
      } else {
        const desiredStart = inStart ?? data.start;
        const desiredEnd = inEnd ?? data.end;
        if (t.series && data.repeat !== undefined && nextAllDay === !!data.all_day) {
          const shifted = this.seriesShiftProps(t, data.start, data.end, desiredStart, desiredEnd);
          finalStart = shifted.start as string;
          finalEnd = shifted.end as string;
          if (shifted.repeat !== undefined) shiftedRepeat = shifted.repeat as string;
          if (shifted.exceptions !== undefined) shiftedExceptions = { exceptions: shifted.exceptions };
        } else {
          finalStart = desiredStart; finalEnd = desiredEnd;
        }
      }
    }
    if (shiftedRepeat !== undefined) {
      if (hasRepeat) throw new VaultError("invalid", "No se puede cambiar la repetición y el horario a la vez en una serie");
      nextRepeat = shiftedRepeat;
    }
    // Validación completa del resultado antes de tocar nada.
    try {
      parseBlockInfo({
        kind: nextKind, start: finalStart, end: finalEnd,
        ...(nextAllDay ? { all_day: true } : {}),
        ...(nextTz ? { tz: nextTz } : {}),
        ...(nextRepeat ? { repeat: nextRepeat } : {}),
        ...(nextKind === "block" && data.done_at ? { done_at: data.done_at } : {}),
        ...(data.task ? { task: data.task } : {}),
        ...(data.project ? { project: data.project } : {}),
        ...(data.area ? { area: data.area } : {}),
      });
    } catch (e) { throw new VaultError("invalid", (e as Error).message); }
    if (nextKind !== data.kind) {
      props.kind = nextKind;
      if (nextKind === "event") props.done_at = null;
    }
    if (finalStart !== data.start) props.start = finalStart;
    if (finalEnd !== data.end) props.end = finalEnd;
    if (nextAllDay !== !!data.all_day) props.all_day = nextAllDay ? true : null;
    if ((nextTz ?? undefined) !== (data.tz ?? undefined)) {
      props.tz = nextTz ?? null;
      if (t.note.fm.timezone !== undefined) props.timezone = null;
    }
    if ((nextRepeat ?? undefined) !== (data.repeat ?? undefined)) {
      props.repeat = nextRepeat ?? null;
      if (t.note.fm.rrule !== undefined) props.rrule = null;
    }
    if (shiftedExceptions) props.exceptions = shiftedExceptions.exceptions;
    if (t.info.exceptions.length && (finalStart !== data.start || finalEnd !== data.end) && !shiftedExceptions) {
      if (nextAllDay !== !!data.all_day) {
        throw new VaultError("invalid", "No se puede cambiar entre todo el día y con hora una serie con excepciones movidas");
      }
      const shifted = this.shiftExceptions(t.info, data, {
        startMs: wallDelta(data.start, finalStart), endMs: wallDelta(data.end, finalEnd),
        startDays: diffDays(datePart(data.start), datePart(finalStart)), endDays: diffDays(datePart(data.end), datePart(finalEnd)),
      });
      if (shifted && JSON.stringify(serializeExceptions(shifted, t.info.preservedExceptions)) !== JSON.stringify(serializeExceptions(t.info.exceptions, t.info.preservedExceptions))) {
        props.exceptions = serializeExceptions(shifted, t.info.preservedExceptions);
      }
    }
    if (!Object.keys(props).length) return this.item(t.notePath);
    await this.patch(t.notePath, props, hash);
    return this.item(t.notePath);
  }

  /** Borrar manda la actividad a la papelera (`restore` la devuelve); nunca borra de verdad. En una serie, una ocurrencia se cancela. */
  async remove(path: string, hash: string, opts: OccurrenceOptions = {}): Promise<void> {
    const t = this.target(path, opts, "borrar");
    if (t.scope === "occurrence" && t.occurrenceKey) {
      const key = t.occurrenceKey;
      const current = t.info.exceptions.find((e) => e.occurrence === key);
      if (current?.cancelled) { await this.current(t.notePath, hash); return; }
      const { list } = this.nextExceptions(t.info, key, { occurrence: key, cancelled: true });
      await this.patch(t.notePath, { exceptions: serializeExceptions(list, t.info.preservedExceptions) }, hash);
      return;
    }
    return this.host.vault.exclusive(async () => {
      this.block(t.notePath);
      const current = await this.host.readNote(t.notePath);
      if (typeof hash !== "string" || !hash || current.hash !== hash) throw new VaultError("conflict", "La actividad cambió: recargá antes de borrarla");
      await this.host.deleteNote(t.notePath);
    });
  }

  /** Deshacer un borrado: recupera de la papelera la última copia de esa actividad. */
  async restore(path: string): Promise<CalendarItem> {
    // La actividad puede llamarse como sea y estar en otra carpeta (creada a mano u Obsidian): decide su contenido, no su nombre.
    const { vault } = this.host;
    if (!vault.exists(path)) {
      const last = (await vault.listTrash()).filter((e) => e.path === path).sort((a, b) => b.trashName.localeCompare(a.trashName))[0];
      const text = last ? await vault.readInternal(`trash/${last.trashName}`) : null;
      // Sin copia en la papelera, dentro de Calendario/ lo explica restoreNote; fuera, no es una actividad.
      if (text === null ? !path.startsWith("Calendario/") : parseNote(text, path).frontmatter.type !== "block") throw new VaultError("invalid", "No es una actividad de calendario válida");
    }
    await this.host.restoreNote(path);
    return this.item(path);
  }

  async finish(path: string, hash: string, opts: OccurrenceOptions = {}): Promise<CalendarItem> {
    const t = this.target(path, opts, "terminar");
    const data = t.info.data;
    if (data.kind !== "block") throw new VaultError("invalid", "Un evento no se termina como bloque");
    if (t.series && t.scope === "series") throw new VaultError("invalid", "Terminar un bloque se aplica solo a una ocurrencia (scope: occurrence)");
    if (t.scope === "occurrence" && t.occurrenceKey) {
      const key = t.occurrenceKey;
      const current = t.info.exceptions.find((e) => e.occurrence === key);
      if (current?.done_at) return this.item(occurrencePath(t.notePath, key));
      const next: CalendarException = { ...(current ?? { occurrence: key }), done_at: this.now().toISOString() };
      const { list } = this.nextExceptions(t.info, key, next);
      await this.patch(t.notePath, { exceptions: serializeExceptions(list, t.info.preservedExceptions) }, hash);
      return this.item(occurrencePath(t.notePath, key));
    }
    if (data.done_at) return this.item(t.notePath);
    await this.patch(t.notePath, { done_at: this.now().toISOString() }, hash);
    return this.item(t.notePath);
  }

  /** El texto vigente de la actividad, si `hash` es el suyo; sin hash es `invalid` y con uno viejo `conflict`. */
  private async current(path: string, hash: string) {
    if (typeof hash !== "string" || !hash) throw new VaultError("invalid", "Falta el hash de la actividad");
    const current = await this.host.readNote(path);
    if (current.hash !== hash) throw new VaultError("conflict", "La actividad cambió: recargá antes de modificarla");
    return current;
  }

  private async patch(path: string, props: Record<string, unknown>, hash: string): Promise<void> {
    const current = await this.current(path, hash);
    await this.host.saveNote(path, setFrontmatter(current.text, props), hash);
  }
}
