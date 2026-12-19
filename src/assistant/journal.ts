// Diario de Kio: una nota por día en `Kio/Diario/` con lo que hizo y para qué. Es una nota normal (la ves, la editas, la
// borras). Solo se apuntan los trabajos que cambiaron algo; las preguntas sin cambios no dejan rastro aquí.
import { localDate, localTime } from "../core/dates.ts";
import type { Kioku } from "../core/kioku.ts";
import type { UndoStore } from "./undo.ts";

export const JOURNAL_FOLDER = "Kio/Diario";
/** Cabecera de cada día: quién lo escribe, que no es una nota del usuario y qué puede hacer con él. */
export const JOURNAL_INTRO = "Este diario lo escribe Kio solo: apunta lo que cambió en tu espacio y por qué. No es una nota tuya ni sale entre tus notas. Cada cambio se puede deshacer en «Lo que ha hecho Kio», y puedes borrar el diario sin perder nada más.";
const MAX_ITEMS = 6;

/** Una línea de texto plano: sin nada que un visor cargue solo al abrir la nota (imágenes, HTML). */
const oneLine = (s: string, max: number) => {
  const t = s.replace(/\s+/g, " ").replace(/!\[/g, "[").replace(/[<>]/g, "").trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
};

export class KioJournal {
  private j: Kioku;
  private undo: UndoStore;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(j: Kioku, undo: UndoStore) { this.j = j; this.undo = undo; }

  /**
   * Apunta un trabajo terminado. Devuelve la ruta del diario, o null si el trabajo no cambió nada.
   * `hidden(path)`: rutas que no deben aparecer en el diario (carpetas excluidas o privadas del móvil, que sí ve el diario).
   * Si el trabajo tocó alguna, se apunta solo cuántos cambios hubo, sin la petición ni los detalles.
   */
  record(i: { sessionId: string; request: string; now?: Date; hidden?: (path: string) => boolean }): Promise<string | null> {
    const run = this.queue.then(() => this.write(i));
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async write(i: { sessionId: string; request: string; now?: Date; hidden?: (path: string) => boolean }): Promise<string | null> {
    const actions = (await this.undo.list(2000)).filter((a) => a.sessionId === i.sessionId).reverse();
    if (!actions.length) return null;
    // El diario en Kio/Diario/ es legible desde el móvil: nunca exponer ahí recuerdos ni peticiones que los cambien.
    const fileActions = actions.filter((a) => a.files.length > 0 || !a.memories?.length);
    if (!fileActions.length) return null;
    const now = i.now ?? new Date();
    const day = localDate(now);
    const rel = `${JOURNAL_FOLDER}/${day}.md`;
    if (i.hidden?.(rel)) return null;
    const secretFiles = fileActions.some((a) => a.files.some((f) => i.hidden?.(f.path)));
    const touchesMemory = actions.some((a) => Boolean(a.memories?.length));
    const shown = secretFiles
      ? []
      : fileActions.slice(0, MAX_ITEMS).map((a) => `  - ${oneLine(a.summary, 140)}`);
    if (!secretFiles && fileActions.length > MAX_ITEMS) shown.push(`  - …y ${fileActions.length - MAX_ITEMS} cambios más`);
    const head = secretFiles
      ? `trabajo en carpetas privadas (${fileActions.length} ${fileActions.length === 1 ? "cambio" : "cambios"})`
      : touchesMemory
        ? `trabajo en tu espacio (${fileActions.length} ${fileActions.length === 1 ? "cambio" : "cambios"}; detalles privados omitidos)`
        : oneLine(i.request, 160);
    const entry = `- ${localTime(now)} — ${head}\n${shown.length ? `${shown.join("\n")}\n` : ""}`;
    if (!this.j.vault.exists(rel)) {
      await this.j.createNote({ title: day, folder: JOURNAL_FOLDER, body: `# Diario de Kio — ${day}\n\n${JOURNAL_INTRO}\n\n${entry}` });
      return rel;
    }
    const cur = await this.j.vault.read(rel);
    await this.j.saveNote(rel, `${cur.text.replace(/\s*$/, "\n")}${entry}`, cur.hash);
    return rel;
  }
}
