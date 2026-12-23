// Series de tareas (D-25): al completar una que se repite, la siguiente se crea en el mismo turno de escritura; al reabrirla,
// se retira solo si sigue tal como se creó. Todo dentro de `vault.exclusive`.
import { createHash } from "node:crypto";
import path from "node:path";
import { isExcludedPath, parseAssistantConfig } from "../assistant/policy.ts";
import { localDate, validDate } from "./dates.ts";
import type { Kioku } from "./kioku.ts";
import { parseNote, setFrontmatter, splitFrontmatter, type Frontmatter, type ParsedNote } from "./markdown.ts";
import { formatRepeat, nextDue, parseRepeat, REPEAT_HELP, resetChecklist, ruleForNext } from "./repeat.ts";
import { hashText, sanitizeFileName } from "./vault.ts";

export interface RepeatOutcome {
  /** Siguiente repetición creada. */
  next?: { path: string; due: string };
  /** Siguiente retirada al reabrir (va a la papelera). */
  removed?: string;
  /** Algo que la persona tiene que saber. */
  warning?: string;
}

interface Plan {
  /** Texto que se guarda en la tarea. */
  text: string;
  create?: { id: string; path: string; text: string };
  remove?: string;
  /** Id de la que se retira. */
  retired?: string;
  outcome?: RepeatOutcome;
}

export const KEPT = "Ya habías cambiado la siguiente repetición: la dejo como está.";

/** Lo que se recuerda de cada siguiente en `.kioku/repeats/`: cómo se creó, o que la retiró Kioku (reabrir, Deshacer). */
interface Made { path?: string; hash?: string; retired?: true }

const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/** Identidad calculada: la misma semilla da siempre el mismo id con forma de ULID, así una repetición nunca sale dos veces. */
function seriesId(seed: string): string {
  const hash = createHash("sha256").update(seed).digest();
  return Array.from({ length: 26 }, (_, i) => ALPHABET[hash[i] % (i ? 32 : 8)]).join("");
}

const statusOf = (fm: Frontmatter) => String(fm.status ?? "todo").toLowerCase();
const idOf = (fm: Frontmatter) => (typeof fm.id === "string" && fm.id ? fm.id : null);

function dueOf(fm: Frontmatter): string | null {
  const m = typeof fm.due === "string" ? /^(\d{4})-(\d{2})-(\d{2})/.exec(fm.due) : null;
  return m ? validDate(Number(m[1]), Number(m[2]), Number(m[3])) : null;
}

export class TaskSeries {
  private readonly j: Kioku;
  constructor(j: Kioku) { this.j = j; }

  /** Texto que quedaría al guardar `after` sobre `before`, sin escribir nada (la cola del móvil lo necesita antes de enviar). */
  async preview(rel: string, before: string, after: string): Promise<string> {
    return (await this.plan(rel, before, after)).text;
  }

  /** Guarda la tarea y lo que implique para su serie. `before` = lo que hay en disco; null si no se va a poder guardar. */
  async write<T>(rel: string, before: string | null, after: string, save: (text: string) => Promise<T>): Promise<{ result: T; repeat?: RepeatOutcome }> {
    return this.j.vault.exclusive(async () => {
      const plan = await this.plan(rel, before, after);
      const { create, remove } = plan;
      if (create) {
        // Antes que la marca de «hecha»: si se corta aquí, repetir la acción la encuentra y no crea otra.
        const { hash } = await this.j.vault.write(create.path, create.text, null);
        this.j.vault.noteSideEffect(create.path, null);
        await this.remember(create.id, { path: create.path, hash });
        await this.j.notifyNoteChanged(create.path);
      }
      let result: T;
      try { result = await save(plan.text); }
      catch (e) {
        if (create) { await this.j.deleteNote(create.path); await this.remember(create.id, { retired: true }); }
        throw e;
      }
      if (remove) {
        this.j.vault.noteSideEffect(remove, (await this.j.vault.read(remove)).text);
        await this.j.deleteNote(remove);
        await this.remember(plan.retired!, { retired: true });
      }
      return { result, ...(plan.outcome ? { repeat: plan.outcome } : {}) };
    });
  }

  private async plan(rel: string, before: string | null, after: string): Promise<Plan> {
    const same = { text: after };
    if (before === null || before === after) return same;
    const old = parseNote(before, rel), next = parseNote(after, rel);
    if (old.frontmatterError || next.frontmatterError || old.frontmatter.type !== "task" || next.frontmatter.type !== "task") return same;
    const was = statusOf(old.frontmatter), is = statusOf(next.frontmatter);
    if (was !== "done" && is === "done") return this.completed(rel, old, next, after);
    if (was === "done" && (is === "todo" || is === "doing")) return this.reopened(rel, old, next, after);
    return same;
  }

  private async completed(rel: string, old: ParsedNote, task: ParsedNote, after: string): Promise<Plan> {
    const fm = task.frontmatter;
    if (fm.repeat === undefined || fm.repeat === null || fm.repeat === "") return { text: after };
    const rule = parseRepeat(fm.repeat);
    if (!rule) return { text: after, outcome: { warning: `No entiendo la repetición «${String(fm.repeat)}»: no he creado la siguiente. ${REPEAT_HELP}` } };
    const due = dueOf(fm);
    const sourceId = idOf(fm) ?? seriesId(`task:${rel}|${due ?? ""}`);
    const id = seriesId(`next:${sourceId}`);
    const text = setFrontmatter(after, { ...(idOf(fm) ? {} : { id: sourceId }), repeat_next: id });
    if (this.j.index.pathsByUid(id).length) return { text };
    // Falta y no la retiró Kioku: la quitaste tú. Sin recuerdo (`.kioku` borrado) decide la marca.
    const made = await this.made(id);
    if (made ? !made.retired : old.frontmatter.repeat_next === id) return { text, outcome: { warning: "La siguiente repetición ya se había creado y la quitaste: no la vuelvo a crear." } };

    const now = this.j.now(), done = localDate(now);
    const date = nextDue(rule, due, done);
    const dir = path.posix.dirname(rel);
    const target = this.j.vault.uniquePath(`${dir === "." ? "" : `${dir}/`}${sanitizeFileName(task.title, 69)} ${date}.md`);
    // La copia tiene otro nombre: si la original está excluida por su nombre, la nueva quedaría a la vista del móvil.
    const exclude = await this.exclusions();
    if (!exclude || (isExcludedPath(rel, exclude) && !isExcludedPath(target, exclude))) {
      return { text: after, outcome: { warning: "Esta tarea está marcada como privada y la siguiente quedaría visible: no la he creado. Excluye su carpeta para que se repita." } };
    }
    const copy = setFrontmatter(after, {
      id, title: task.title, status: "todo", due: date, repeat: formatRepeat(ruleForNext(rule, due, done)), created: now.toISOString(),
      done_at: null, parked: null, repeat_next: null, aliases: null, mobile_capture: null,
    });
    const { body } = splitFrontmatter(copy);
    return {
      text,
      create: { id, path: target, text: copy.slice(0, copy.length - body.length) + resetChecklist(body) },
      outcome: { next: { path: target, due: date } },
    };
  }

  private async reopened(rel: string, old: ParsedNote, task: ParsedNote, after: string): Promise<Plan> {
    const sourceId = idOf(old.frontmatter);
    if (!sourceId || !(old.frontmatter.repeat_next || old.frontmatter.repeat || task.frontmatter.repeat)) return { text: after };
    const id = seriesId(`next:${sourceId}`);
    const found = this.j.index.pathsByUid(id);
    if (!found.length) return { text: after }; // la quitó la persona: la marca se queda para no resucitarla
    // Los avisos no la nombran: puede haber acabado en una carpeta privada y llegar al móvil.
    if (!await this.untouched(id, found)) return { text: after, outcome: { warning: KEPT } };
    // Hecha privada por su nombre: reabrir una tarea visible no la toca ni la menciona.
    const exclude = await this.exclusions();
    if (!exclude || (isExcludedPath(found[0], exclude) && !isExcludedPath(rel, exclude))) return { text: after };
    const text = "repeat_next" in task.frontmatter ? setFrontmatter(after, { repeat_next: null }) : after;
    return { text, remove: found[0], retired: id, outcome: { removed: found[0] } };
  }

  /** ¿La siguiente sigue tal como se creó? Sin la huella guardada se conserva. */
  private async untouched(id: string, found: string[]): Promise<boolean> {
    if (found.length !== 1) return false;
    const made = await this.made(id);
    if (made?.path !== found[0] || !this.j.vault.existsExact(found[0])) return false;
    return (await this.j.vault.read(found[0])).hash === made.hash && !this.j.index.backlinks(found[0]).length;
  }

  /** Deshacer ha quitado (`text` null) o devuelto una siguiente. */
  async reverted(id: string, rel: string, text: string | null): Promise<void> {
    await this.remember(id, text === null ? { retired: true } : { path: rel, hash: hashText(text) });
  }

  private async remember(id: string, made: Made): Promise<void> {
    await this.j.vault.writeInternal(`repeats/${id}.json`, JSON.stringify(made) + "\n");
  }

  private async made(id: string): Promise<Made | null> {
    try { return JSON.parse((await this.j.vault.readInternal(`repeats/${id}.json`)) ?? "null") as Made | null; } catch { return null; }
  }

  /** Lo que el móvil y Kio no ven. `null`: la configuración no se puede leer. */
  private async exclusions(): Promise<string[] | null> {
    try {
      return (await Promise.all(["assistant.json", "mobile.json"].map(async (f) => parseAssistantConfig(await this.j.vault.readInternal(f)).exclude))).flat();
    } catch { return null; }
  }
}
