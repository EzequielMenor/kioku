// Lógica pura compartida para listar y agrupar notas de conocimiento (/notas y /grafo).

export const KNOWLEDGE_NOTE_TYPES = new Set(["note", "resource"]);

export function isKnowledgeNote(n: { type: string }): boolean {
  return KNOWLEDGE_NOTE_TYPES.has(n.type);
}

/** Carpeta contenedora de una nota relativa al vault (`Notas`, `Notas/Diseño`, `(Raíz)`). */
export function noteFolder(path: string): string {
  const norm = path.replace(/\\/g, "/");
  const idx = norm.lastIndexOf("/");
  return idx >= 0 ? norm.slice(0, idx) : "(Raíz)";
}

/** Devuelve las carpetas distintas presentes en las notas de conocimiento, con su recuento. */
export function extractFolders(items: readonly { path: string; type: string }[]): { folder: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const item of items) {
    if (!isKnowledgeNote(item)) continue;
    const f = noteFolder(item.path);
    counts.set(f, (counts.get(f) ?? 0) + 1);
  }
  return [...counts.entries()]
    .sort((a, b) => {
      if (a[0] === "Notas" && b[0] !== "Notas") return -1;
      if (b[0] === "Notas" && a[0] !== "Notas") return 1;
      return a[0].localeCompare(b[0], "es");
    })
    .map(([folder, count]) => ({ folder, count }));
}

export const ROOT_FOLDER = "(Raíz)";

/** Una carpeta del árbol de Notas: `count` son sus notas directas y `total` incluye las de sus subcarpetas. */
export interface FolderNode {
  name: string;
  path: string;
  count: number;
  total: number;
  children: FolderNode[];
}

/** Convierte la lista plana de `extractFolders` en un árbol; crea las carpetas intermedias que no tienen notas propias. */
export function buildFolderTree(folders: readonly { folder: string; count: number }[]): FolderNode[] {
  const top: FolderNode[] = [];
  const byPath = new Map<string, FolderNode>();
  const node = (path: string): FolderNode => {
    let n = byPath.get(path);
    if (n) return n;
    const cut = path.lastIndexOf("/");
    n = { name: cut >= 0 ? path.slice(cut + 1) : path, path, count: 0, total: 0, children: [] };
    byPath.set(path, n);
    (cut >= 0 ? node(path.slice(0, cut)).children : top).push(n);
    return n;
  };
  for (const { folder, count } of folders) {
    node(folder).count += count;
    for (let p: string | null = folder; p; p = p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : null) node(p).total += count;
  }
  const sort = (list: FolderNode[]) => {
    list.sort((a, b) => {
      for (const first of [ROOT_FOLDER, "Notas"]) {
        if (a.path === first && b.path !== first) return -1;
        if (b.path === first && a.path !== first) return 1;
      }
      return a.name.localeCompare(b.name, "es");
    });
    for (const n of list) sort(n.children);
  };
  sort(top);
  return top;
}

/** Carpetas que contienen a `folder` (de fuera a dentro), sin incluirla: `A/B/C` → `A`, `A/B`. */
export function folderAncestors(folder: string): string[] {
  const parts = folder.split("/");
  return parts.slice(0, -1).map((_, i) => parts.slice(0, i + 1).join("/"));
}

export interface NotesFilterOpts {
  subType: "all" | "note" | "resource";
  folder: string;
  query: string;
}

const fold = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

/** Filtra a solo notas de conocimiento (excluyendo tareas, proyectos, capturas, calendario, etc.). */
export function listKnowledgeNotes<T extends { path: string; title: string; type: string; mtime: number; tags?: string[] }>(
  items: readonly T[],
  opts: NotesFilterOpts,
): T[] {
  const rawQ = opts.query.trim();
  const tagOnly = rawQ.startsWith("#");
  const q = fold(tagOnly ? rawQ.slice(1) : rawQ);

  return items
    .filter((n) => isKnowledgeNote(n))
    .filter((n) => opts.subType === "all" || n.type === opts.subType)
    .filter((n) => opts.folder === "all" || noteFolder(n.path) === opts.folder)
    .filter((n) => {
      if (!q) return true;
      const tags = n.tags ?? [];
      if (tagOnly) return tags.some((t) => fold(t).includes(q));
      return fold(n.title).includes(q) || fold(n.path).includes(q) || tags.some((t) => fold(t).includes(q));
    })
    .sort((a, b) => b.mtime - a.mtime);
}

/**
 * Aparta las filas de las bases que viven en una carpeta propia (p. ej. los 66 libros de «Biblia/»): son elementos de
 * una colección y se ven en Bases; en Notas solo inundarían la lista. Devuelve las notas restantes y el recuento por base.
 */
export function splitBaseRows<T extends { path: string }>(
  items: readonly T[], bases: readonly { path: string; title: string; source?: { folder: string | null } | null }[],
): { notes: T[]; bases: { path: string; title: string; count: number }[] } {
  const withFolder = bases
    .filter((b) => b.source?.folder)
    .map((b) => ({ path: b.path, title: b.title, prefix: `${b.source!.folder!.replace(/\/+$/, "")}/`, count: 0 }));
  if (!withFolder.length) return { notes: [...items], bases: [] };
  const notes: T[] = [];
  for (const n of items) {
    const base = withFolder.find((b) => n.path.startsWith(b.prefix));
    if (base) base.count++; else notes.push(n);
  }
  return { notes, bases: withFolder.filter((b) => b.count > 0).map(({ path, title, count }) => ({ path, title, count })) };
}

/** ¿Hay que enseñar el título encima del texto? Sí, salvo que la nota ya empiece por `# <ese título>` (como en Apple Notes, el título siempre se ve). */
export function needsTitleHeading(text: string, title: string): boolean {
  const body = text.replace(/^---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/, "");
  const first = body.split(/\r?\n/).find((l) => l.trim() !== "") ?? "";
  const m = /^#\s+(.+?)\s*#*\s*$/.exec(first.trim());
  const norm = (s: string) => s.normalize("NFC").toLowerCase().replace(/\s+/g, " ").trim();
  if (m) return norm(m[1]) !== norm(title);
  return titleFromBody(first) !== title.trim(); // primera línea normal que ya dice el título: no se repite
}

/** Las notas nuevas nacen sin pedir título; se nombran solas con su primera línea al salir de ellas. */
export const UNTITLED = "Sin título";

export function isUntitledPath(path: string): boolean {
  const base = path.slice(path.lastIndexOf("/") + 1).replace(/\.md$/i, "");
  return new RegExp(`^${UNTITLED}(?: \\d+)?$`).test(base);
}

/** Primera línea con texto, sin marcas de markdown ni caracteres prohibidos en un nombre de archivo; máx. 60. */
export function titleFromBody(body: string): string | null {
  const first = body.split(/\r?\n/).find((l) => l.trim()) ?? "";
  const t = first
    .replace(/^\s*(?:#{1,6}\s+|[-*+]\s+(?:\[[ xX]\]\s+)?|\d+[.)]\s+|>\s*)/, "")
    .replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_m, a: string, b?: string) => b ?? a)
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/[*_`~]/g, "")
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, " ")
    .replace(/\s+/g, " ").trim().replace(/^\.+|\.+$/g, "");
  if (!t) return null;
  return t.length > 60 ? `${t.slice(0, 60).trim()}…` : t;
}
