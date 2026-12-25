// API del calendario: validación de rango, DTO sin relaciones crudas y visibilidad para el rol `mobile`.
import type { Kioku } from "../core/kioku.ts";
import { relationTarget } from "../core/index.ts";
import { VaultError } from "../core/vault.ts";
import { AREA_FOLDER } from "../core/areas.ts";
import type { CalendarItem } from "../core/calendar.ts";
import { splitCalendarPath } from "../core/calendar-store.ts";
import type { CalendarInput } from "../core/calendar-store.ts";
import { isPrivate } from "./mobile.ts";

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** El resto de rutas devuelven errores de la bóveda; los de fecha del núcleo llegan como `Error` simples. */
function invalid<T>(fn: () => T): T {
  try { return fn(); }
  catch (e) { throw e instanceof VaultError ? e : new VaultError("invalid", (e as Error).message); }
}

/** La actividad sin `task`/`project`/`area` crudos: la UI solo usa las rutas ya resueltas. */
export function calendarDto(item: CalendarItem): Omit<CalendarItem, "task" | "project" | "area"> {
  const { task: _task, project: _project, area: _area, ...rest } = item;
  return rest;
}

const FOLDER = "Calendario";

/** Una relación cruda (`[[Nota]]`) es inaccesible desde el móvil si no se resuelve (podría apuntar a algo privado) o cae en una carpeta privada. */
function hiddenRef(j: Kioku, raw: unknown, exclude: string[]): boolean {
  if (!raw) return false;
  const target = relationTarget(raw);
  const path = target ? j.index.resolve(target) : null;
  return !path || isPrivate(path, exclude);
}

/** ¿La tarea (ruta ya resuelta) tiene un proyecto que el móvil no puede ver? La actividad hereda ese proyecto. */
function taskProjectHidden(j: Kioku, taskPath: string, exclude: string[]): boolean {
  return hiddenRef(j, j.index.getNote(taskPath)?.fm.project, exclude);
}

/** ¿Las relaciones de una actividad (tarea, proyecto —también el heredado— o área) apuntan a algo privado o sin resolver? */
export function calendarHidden(j: Kioku, fm: Record<string, unknown>, exclude: string[]): boolean {
  const task = fm.task ? j.index.resolve(relationTarget(fm.task) ?? "") : null;
  return hiddenRef(j, fm.task, exclude) || hiddenRef(j, fm.project, exclude) || hiddenRef(j, fm.area, exclude) || (!!task && taskProjectHidden(j, task, exclude));
}

/**
 * Rutas de actividades de calendario que el móvil no ve aunque su carpeta no sea privada: su tarea, su proyecto (también el
 * heredado de la tarea) o su área es privado o no se resuelve. Se suman a las carpetas privadas, así que todas las rutas genéricas
 * (listas, búsqueda, sincronización, nota, grafo, eventos…) las tratan igual que a una nota privada.
 */
export function hiddenCalendarPaths(j: Kioku, exclude: string[]): string[] {
  const hidden: string[] = [];
  for (const { path } of j.index.listNotes({ type: "block", limit: 1_000_000 })) {
    if (isPrivate(path, exclude)) continue;
    if (calendarHidden(j, j.index.getNote(path)?.fm ?? {}, exclude)) hidden.push(path);
  }
  return hidden;
}

/** Tareas cuyo proyecto o área cae en una carpeta privada. Una relación que no se resuelve no las oculta: suele ser un proyecto borrado. */
function hiddenTaskPaths(j: Kioku, exclude: string[]): string[] {
  if (!exclude.length) return [];
  const seen = new Map<string, boolean>();
  const isHidden = (raw: unknown): boolean => {
    const target = raw ? relationTarget(raw) : null;
    if (!target) return false;
    let hidden = seen.get(target);
    if (hidden === undefined) {
      const path = j.index.resolve(target);
      seen.set(target, hidden = !!path && isPrivate(path, exclude));
    }
    return hidden;
  };
  return j.index.noteRows(["task"]).filter((t) => isHidden(t.fm.project) || isHidden(t.fm.area)).map((t) => t.path);
}

/** Todo lo que el móvil no ve aunque su carpeta no sea privada: actividades y tareas ligadas a algo que sí lo es. */
export function hiddenForMobile(j: Kioku, exclude: string[]): string[] {
  const tasks = hiddenTaskPaths(j, exclude);
  return [...tasks, ...hiddenCalendarPaths(j, [...exclude, ...tasks])];
}

/** `exclude` ya incluye las actividades ocultas; el filtrado de lo privado lo hace `mobileView`. */
export function calendarRange(j: Kioku, from: unknown, to: unknown) {
  if (typeof from !== "string" || typeof to !== "string" || !DAY.test(from) || !DAY.test(to)) throw new VaultError("invalid", "Indica «from» y «to» como YYYY-MM-DD");
  const r = invalid(() => j.calendar.range(from, to));
  // `areas` viaja con el rango para que la UI pinte etiquetas y filtros con una sola lectura; `mobileView` quita las privadas.
  return { ...r, items: r.items.map(calendarDto), areas: j.areas.list() };
}

/** Mover o terminar desde el móvil: lo que no es una actividad es indistinguible de una oculta (404). Las ocultas ya las corta `touchesPrivate`. */
export function assertMobileItem(j: Kioku, path: string): void {
  const { notePath } = splitCalendarPath(path);
  if (j.index.getNote(notePath)?.type !== "block") throw new VaultError("not-found", "No existe");
}

/**
 * Crear desde el móvil queda denegado si el destino cae en una carpeta privada (`"private"`, 403), si el identificador ya es de una
 * actividad oculta (`"taken"`, 409: igual que un conflicto normal) o si la tarea tiene un proyecto privado o sin resolver, porque la
 * actividad nacería oculta para quien la crea (`"private"`).
 */
export function mobileCreateDenied(j: Kioku, input: CalendarInput, config: string[], effective: string[]): "private" | "taken" | null {
  const target = `${FOLDER}/${input.id}.md`;
  if (isPrivate(target, config)) return "private";
  if (isPrivate(target, effective)) return "taken";
  const task = input.taskPath ? j.index.getNote(input.taskPath) : null;
  return task && taskProjectHidden(j, task.path, config) ? "private" : null;
}

/** Crear un área desde el móvil: su ruta (`Areas/<id>.md`) la fija el identificador, así que si cae en una carpeta privada se deniega antes de escribir. */
export function mobileAreaCreateDenied(id: string, config: string[]): boolean {
  return isPrivate(`${AREA_FOLDER}/${id}.md`, config);
}
