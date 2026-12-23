import type { Kioku, TaskInput } from "./kioku.ts";
import { relationTarget } from "./index.ts";
import { setFrontmatter } from "./markdown.ts";
import { VaultError } from "./vault.ts";
import { addDays, diffDays } from "./dates.ts";
import { calendarState, parseBlock, parseLocal, taskEstimate, type BlockData, type CalendarItem } from "./calendar.ts";

export interface CalendarInput {
  id: string;
  title: string;
  kind: "block" | "event";
  start: string;
  end: string;
  taskPath?: string | null;
  projectPath?: string | null;
  areaPath?: string | null;
}

export class Calendar {
  constructor(privateHost: Kioku, now: () => Date) {
    this.host = privateHost; this.now = now;
  }
  private host: Kioku;
  private now: () => Date;

  private relation(value: unknown): string | null {
    const target = relationTarget(value);
    return target ? this.host.index.resolve(target) : null;
  }

  private item(path: string): CalendarItem {
    const note = this.host.index.getNote(path);
    if (!note || note.type !== "block" || note.fmError) throw new VaultError("invalid", "No es una actividad de calendario válida");
    let data: BlockData;
    try { data = parseBlock(note.fm); } catch (e) { throw new VaultError("invalid", (e as Error).message); }
    const taskPath = this.relation(data.task), task = taskPath ? this.host.index.getNote(taskPath) : null;
    const projectPath = this.relation(data.project) ?? (task ? this.relation(task.fm.project) : null);
    // El área es independiente del proyecto; si ya no es un área válida (borrada, color roto) la actividad se muestra sin área.
    const areaPath = this.relation(data.area), area = areaPath ? this.host.areas.get(areaPath) : null;
    return {
      ...data, path, title: note.title, hash: note.hash, taskPath, projectPath,
      projectTitle: projectPath ? this.host.index.getNote(projectPath)?.title ?? null : null,
      areaPath: area?.path ?? null, areaTitle: area?.title ?? null, areaColor: area?.color ?? null,
      state: calendarState(data, this.now()),
    };
  }

  range(from: string, to: string) {
    parseLocal(from + "T00:00"); parseLocal(to + "T00:00");
    if (to < from || diffDays(from, to) > 366) throw new VaultError("invalid", "Rango inválido (máximo 367 días)");
    const items: CalendarItem[] = [], invalid: { path: string }[] = [];
    const fromStart = from + "T00:00", toNext = addDays(to, 1) + "T00:00";
    for (const row of this.host.index.blockRange(fromStart, toNext)) {
      if (!row.valid) { invalid.push({ path: row.path }); continue; }
      try {
        const b = this.item(row.path);
        if (b.start < toNext && b.end > fromStart) items.push(b);
      } catch { invalid.push({ path: row.path }); }
    }
    const tasks = this.host.index.tasks({ status: ["todo", "doing"] }).map((t) => {
      const note = this.host.index.getNote(t.path);
      return { ...t, estimate: taskEstimate(note?.fm.estimate), hash: note?.hash ?? "" };
    });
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
      try { parseBlock(fm); } catch (e) { throw new VaultError("invalid", (e as Error).message); }
      const path = "Calendario/" + input.id + ".md";
      if (this.host.index.getNote(path)) {
        const old = this.item(path);
        if (old.title !== input.title.trim() || old.kind !== input.kind || old.start !== input.start || old.end !== input.end || old.task !== fm.task || old.project !== fm.project || old.area !== fm.area) {
          throw new VaultError("conflict", "El identificador ya corresponde a otra actividad");
        }
        return old;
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
    const b = this.item(path);
    const link = areaPath === null ? null : this.areaLink(areaPath);
    if (areaPath === null ? !b.area : b.areaPath === areaPath) return b;
    await this.patch(path, { area: link }, hash);
    return this.item(path);
  }

  /** Enlaza una tarea existente a un bloque o evento, la cambia o la quita (`null`); no toca la tarea ni la finalización de la actividad. */
  async linkTask(path: string, taskPath: string | null, hash: string): Promise<CalendarItem> {
    const b = this.item(path);
    let link: string | null = null, task: string | null = null;
    if (taskPath !== null) {
      const n = typeof taskPath === "string" && !/[\[\]#|\n\r]/.test(taskPath) ? this.host.index.getNote(taskPath) : null;
      if (!n || n.type !== "task") throw new VaultError("invalid", "La tarea no existe o no es válida");
      task = n.path;
      link = "[[" + n.path.replace(/\.md$/i, "") + "]]";
    }
    // El hash se comprueba también cuando el enlace ya está como se pide (o ya no hay enlace): el cambio nulo no se salta la validación.
    const current = await this.current(path, hash);
    if (task === null ? !b.task : b.taskPath === task) return b;
    await this.host.saveNote(path, setFrontmatter(current.text, { task: link }), hash);
    return this.item(path);
  }

  /** Crea una tarea nueva (título literal) y la enlaza a la actividad. La actividad y su `hash` se comprueban antes de crear nada. */
  async linkNewTask(path: string, task: TaskInput, hash: string): Promise<CalendarItem> {
    return this.host.vault.exclusive(async () => {
      this.item(path);
      await this.current(path, hash);
      const created = await this.host.createTask(task);
      return this.linkTask(path, created.path, hash);
    });
  }

  async move(path: string, start: string, end: string, hash: string): Promise<CalendarItem> {
    const b = this.item(path);
    try { parseBlock({ ...b, start, end }); } catch (e) { throw new VaultError("invalid", (e as Error).message); }
    if (b.start === start && b.end === end) return b;
    await this.patch(path, { start, end }, hash);
    return this.item(path);
  }

  /** Cambia título, tipo, inicio o fin (lo no indicado queda igual). Un evento conserva su tarea, pero no se termina: al pasar a evento se suelta la finalización. Todo se valida antes de escribir. */
  async update(path: string, changes: { title?: string; kind?: "block" | "event"; start?: string; end?: string }, hash: string): Promise<CalendarItem> {
    const b = this.item(path);
    const props: Record<string, unknown> = {};
    if (changes.title !== undefined) {
      const title = typeof changes.title === "string" ? changes.title.trim() : "";
      if (!title) throw new VaultError("invalid", "Escribí un título");
      if (title !== b.title) props.title = title;
    }
    const next = { kind: changes.kind ?? b.kind, start: changes.start ?? b.start, end: changes.end ?? b.end };
    try { parseBlock({ ...b, ...next, ...(next.kind === "event" ? { done_at: undefined } : {}) }); } catch (e) { throw new VaultError("invalid", (e as Error).message); }
    if (next.kind !== b.kind) {
      props.kind = next.kind;
      if (next.kind === "event") props.done_at = null;
    }
    if (next.start !== b.start) props.start = next.start;
    if (next.end !== b.end) props.end = next.end;
    if (!Object.keys(props).length) return b;
    await this.patch(path, props, hash);
    return this.item(path);
  }

  /** Borrar manda la actividad a la papelera (`restore` la devuelve); nunca borra de verdad. */
  async remove(path: string, hash: string): Promise<void> {
    return this.host.vault.exclusive(async () => {
      this.item(path);
      const current = await this.host.readNote(path);
      if (typeof hash !== "string" || !hash || current.hash !== hash) throw new VaultError("conflict", "La actividad cambió: recargá antes de borrarla");
      await this.host.deleteNote(path);
    });
  }

  /** Deshacer un borrado: recupera de la papelera la última copia de esa actividad. */
  async restore(path: string): Promise<CalendarItem> {
    if (!/^Calendario\/[a-zA-Z0-9-]{8,64}\.md$/.test(path)) throw new VaultError("invalid", "No es una actividad de calendario válida");
    await this.host.restoreNote(path);
    return this.item(path);
  }

  async finish(path: string, hash: string): Promise<CalendarItem> {
    const b = this.item(path);
    if (b.kind !== "block") throw new VaultError("invalid", "Un evento no se termina como bloque");
    if (b.done_at) return b;
    await this.patch(path, { done_at: this.now().toISOString() }, hash);
    return this.item(path);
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
