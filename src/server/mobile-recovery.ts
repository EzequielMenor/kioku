// Recuperar desde el móvil: la papelera visible, restaurar una copia y «Deshacer todo» un turno propio. Todo se decide aquí
// con la privacidad de este momento: lo privado no aparece (ni su recuento) y ninguna ruta que ahora sea privada se toca.
import { lstat } from "node:fs/promises";
import path from "node:path";
import type { UndoRecord, UndoStore } from "../assistant/undo.ts";
import { parseNote } from "../core/markdown.ts";
import { hashText, INTERNAL_DIR, VaultError } from "../core/vault.ts";
import type { Kioku, TrashItem } from "../core/kioku.ts";
import type { NoteRow } from "../core/index.ts";
import { calendarHidden } from "./calendar.ts";
import { isPrivate, mobileAction } from "./mobile.ts";

export type MobileTrashItem = TrashItem & { hash: string };

const STAMP = /^(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z__/;
const OCCUPIED = "Ya hay una nota en esa ruta. Muévela o cámbiale el nombre y vuelve a intentarlo: la copia sigue en la papelera.";

/** Qué hay en `rel` sin seguir enlaces: nada, un fichero u otra cosa. `linked`: algún tramo es un enlace y podría llevar a lo privado. */
async function probe(j: Kioku, rel: string): Promise<"free" | "file" | "other" | "linked"> {
  let current = j.vault.root;
  const parts = rel.split("/");
  for (const [i, part] of parts.entries()) {
    current = path.join(current, part);
    try {
      const st = await lstat(current);
      if (st.isSymbolicLink()) return "linked";
      if (i === parts.length - 1) return st.isFile() ? "file" : "other";
      if (!st.isDirectory()) return "other";
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return "free";
      throw e;
    }
  }
  return "other";
}

/** Contenido que no se puede enseñar aunque su carpeta sea visible: una actividad que cuelga de algo privado. */
function hiddenContent(j: Kioku, rel: string, raw: string, exclude: string[]): boolean {
  const note = parseNote(raw, rel);
  if (note.frontmatterError) return rel.startsWith("Calendario/"); // sin relaciones legibles no se puede saber
  return note.frontmatter.type === "block" && calendarHidden(j, note.frontmatter, exclude);
}

const userNote = (rel: string) => rel.toLowerCase().endsWith(".md") && !rel.includes("\\") && !rel.startsWith("/") && !rel.split("/").some((s) => !s || s.startsWith("."));

/** La papelera tal como la ve el móvil, de lo último borrado a lo más antiguo. Sin ruta original fiable, una copia no se enseña. */
export async function mobileTrash(j: Kioku, exclude: string[]): Promise<MobileTrashItem[]> {
  const out: MobileTrashItem[] = [];
  for (const e of await j.vault.listTrash()) {
    const stamp = STAMP.exec(e.trashName);
    if (!stamp || !e.meta || !e.trashName.endsWith(`__${e.path.replaceAll("/", "__")}`) || !userNote(e.path) || isPrivate(e.path, exclude)) continue;
    if (await probe(j, e.path) === "linked") continue;
    const file = `${INTERNAL_DIR}/trash/${e.trashName}`;
    const raw = await probe(j, file) === "file" ? await j.vault.readInternal(`trash/${e.trashName}`) : null;
    if (raw === null || hiddenContent(j, e.path, raw, exclude)) continue;
    const note = parseNote(raw, e.path);
    out.push({
      id: e.trashName, path: e.path,
      title: note.title || path.posix.basename(e.path).replace(/\.md$/i, ""),
      type: typeof note.frontmatter.type === "string" ? note.frontmatter.type : "note",
      trashedAt: `${stamp[1]}T${stamp[2]}:${stamp[3]}:${stamp[4]}.${stamp[5]}Z`,
      hash: hashText(raw),
    });
  }
  return out.sort((a, b) => b.id.localeCompare(a.id));
}

/**
 * Restaura una copia visible a su ruta original. Nunca pisa ni renombra. Con `id` (la app) se restaura esa copia y repetir la
 * petición tras perder la respuesta la da por hecha; sin `id`, la última de esa ruta.
 */
export function mobileRestore(j: Kioku, exclude: string[], rel: string, id?: string, hash?: string): Promise<NoteRow> {
  return j.vault.exclusive(async () => {
    const visible = await mobileTrash(j, exclude);
    const entry = visible.find((e) => e.path === rel && (id === undefined || e.id === id));
    const at = await probe(j, rel);
    const missing = () => new VaultError("not-found", "No hay copia en la papelera");
    if (at === "linked") throw missing();
    if (id === undefined) {
      if (at !== "free") throw new VaultError("exists", OCCUPIED);
      // «Deshacer» recién borrado: solo la última copia; si esa no se puede ver, no se recupera otra más antigua en su lugar.
      const latest = (await j.vault.listTrash()).filter((e) => e.path === rel).map((e) => e.trashName).sort().at(-1);
      if (!entry || entry.id !== latest) throw missing();
    } else if (!entry) {
      const gone = !(await j.vault.listTrash()).some((e) => e.trashName === id);
      const current = gone && at === "file" ? await j.vault.read(rel) : null;
      const note = j.index.getNote(rel);
      if (current && note && current.hash === hash && !hiddenContent(j, rel, current.text, exclude)) return note;
      throw missing();
    }
    if (at !== "free") throw new VaultError("exists", OCCUPIED);
    return j.restoreNote(rel, entry!.id);
  });
}

/**
 * ¿Puede ese dispositivo deshacer entero el trabajo? Solo si TODAS sus acciones son de sesiones del móvil, suyas y visibles hoy
 * (incluido lo que volvería a escribirse). `records`: todas las del trabajo, también las ya deshechas.
 */
export async function mobileJobAllowed(j: Kioku, undo: UndoStore, records: UndoRecord[], owner: string, exclude: string[]): Promise<boolean> {
  if (!records.length) return false;
  for (const rec of records) {
    if (!mobileAction(rec, exclude) || await undo.ownerOf(rec.id) !== owner) return false;
    for (const f of rec.files) {
      if (await probe(j, f.path) === "linked" || (f.beforeText !== null && hiddenContent(j, f.path, f.beforeText, exclude))) return false;
    }
  }
  return true;
}

/** Acciones para el móvil; `jobUndo` marca las pendientes cuyo trabajo entero puede deshacer quien pregunta. */
export async function mobileActions(j: Kioku, undo: UndoStore, shown: UndoRecord[], owner: string, exclude: string[]): Promise<(UndoRecord & { jobUndo?: true })[]> {
  const visible = shown.map((a) => mobileAction(a, exclude)).filter((a) => a !== null);
  const jobs = new Set(visible.filter((a) => !a.undone).map((a) => a.sessionId));
  if (!jobs.size) return visible;
  const all = await undo.list(Infinity);
  for (const id of jobs) {
    if (!await mobileJobAllowed(j, undo, all.filter((r) => r.sessionId === id), owner, exclude)) jobs.delete(id);
  }
  return visible.map((a) => (!a.undone && jobs.has(a.sessionId) ? { ...a, jobUndo: true as const } : a));
}
