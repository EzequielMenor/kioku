// Árbol de carpetas de Notas: lo comparten la lista de Notas y la vista de una nota (a la izquierda, como un explorador).
import { useState } from "preact/hooks";
import type { JSX } from "preact";
import { useApi } from "./hooks.ts";
import { buildFolderTree, extractFolders, folderAncestors, isKnowledgeNote, noteFolder, splitBaseRows, type FolderNode } from "./notes-model.ts";
import type { NoteListItem } from "./types.ts";

const enc = (p: string) => encodeURI(p);

/** Notas de conocimiento (sin las filas de bases con carpeta propia) y su árbol de carpetas. */
export function useNotesTree(rev: number) {
  const { data } = useApi<NoteListItem[]>("/api/notes", rev);
  const { data: bases } = useApi<{ path: string; title: string; source?: { folder: string | null } }[]>("/api/databases", rev);
  const split = splitBaseRows((Array.isArray(data) ? data : []).filter(isKnowledgeNote), Array.isArray(bases) ? bases : []);
  const tree = buildFolderTree(extractFolders(split.notes));
  const nodes = new Map<string, FolderNode>();
  const index = (list: FolderNode[]) => { for (const n of list) { nodes.set(n.path, n); index(n.children); } };
  index(tree);
  return { data, knowledge: split.notes, bases: split.bases, tree, nodes };
}

/** Carpeta dibujada con trazo, del mismo peso que los iconos de la barra lateral. */
export function FolderGlyph({ open }: { open?: boolean }) {
  return (
    <svg class="folder-glyph" viewBox="0 0 24 24" aria-hidden="true">
      {open
        ? <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v1H7.5a2 2 0 0 0-1.9 1.4L3 19zm0 12 2.6-7.6A2 2 0 0 1 7.5 10H21l-2.6 7.6A2 2 0 0 1 16.5 19z" />
        : <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />}
    </svg>
  );
}

/**
 * Árbol de carpetas. `active` es «all» o la ruta de una carpeta. Con `files`, bajo la carpeta activa se listan sus notas
 * (la de `current` resaltada): así, dentro de una nota, se ve dónde está y se salta a sus vecinas.
 */
export function FolderTree({ tree, total, active, onSelect, files, current }: {
  tree: FolderNode[]; total: number; active: string; onSelect(path: string): void;
  files?: { path: string; title: string; icon?: string }[]; current?: string;
}) {
  const [open, setOpen] = useState<Set<string>>(() => new Set());
  const [closed, setClosed] = useState<Set<string>>(() => new Set());
  // Abierta: la activa y las que la contienen (salvo que se plieguen a mano), más las que se desplieguen.
  const shown = (path: string) => !closed.has(path) && (open.has(path) || active === path || active.startsWith(`${path}/`));
  const toggle = (path: string, expanded: boolean) => {
    setOpen((prev) => { const next = new Set(prev); if (expanded) next.delete(path); else next.add(path); return next; });
    setClosed((prev) => { const next = new Set(prev); if (expanded) next.add(path); else next.delete(path); return next; });
  };
  const select = (path: string) => {
    setClosed((prev) => { const next = new Set(prev); for (const p of [...folderAncestors(path), path]) next.delete(p); return next; });
    onSelect(path);
  };
  const fileList = (depth: number) => files && files.length > 0 && (
    <ul class="folder-files" role="group">
      {files.map((f) => (
        <li key={f.path} role="treeitem" aria-current={f.path === current ? "page" : undefined}>
          <a class={`folder-file ${f.path === current ? "on" : ""}`} href={`#/nota/${enc(f.path)}`} style={{ paddingLeft: `${26 + depth * 14}px` }} title={f.title}>
            {f.icon ? <span class="folder-file-icon" aria-hidden="true">{f.icon}</span> : <svg class="folder-glyph" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 3h7l5 5v11a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zM14 3v5h5" /></svg>}
            <span>{f.title}</span>
          </a>
        </li>
      ))}
    </ul>
  );
  const branch = (list: FolderNode[], depth: number): JSX.Element => (
    <ul class="folder-tree" role={depth ? "group" : "tree"} aria-label={depth ? undefined : "Carpetas"}>
      {list.map((n) => {
        const hasKids = n.children.length > 0 || (!!files && active === n.path && files.length > 0);
        const expanded = hasKids && shown(n.path);
        return (
          <li key={n.path} role="treeitem" aria-expanded={hasKids ? expanded : undefined} aria-selected={active === n.path}>
            <div class={`folder-item ${active === n.path ? "on" : ""}`} style={{ paddingLeft: `${6 + depth * 14}px` }}>
              {hasKids
                ? <button type="button" class="folder-caret" aria-label={expanded ? `Plegar ${n.name}` : `Desplegar ${n.name}`} onClick={() => toggle(n.path, expanded)}><svg viewBox="0 0 24 24" aria-hidden="true" class={expanded ? "open" : ""}><path d="m9 6 6 6-6 6" /></svg></button>
                : <span class="folder-caret" aria-hidden="true" />}
              <button type="button" class="folder-name" title={n.path} onClick={() => select(n.path)}>
                <FolderGlyph open={active === n.path} /><span>{n.name}</span><small>{n.total}</small>
              </button>
            </div>
            {expanded && n.children.length > 0 && branch(n.children, depth + 1)}
            {expanded && active === n.path && fileList(depth + 1)}
          </li>
        );
      })}
    </ul>
  );
  return (
    <>
      <div class={`folder-item all ${active === "all" ? "on" : ""}`}>
        <button type="button" class="folder-name" onClick={() => select("all")}>
          <span>Todas las notas</span><small>{total}</small>
        </button>
      </div>
      {branch(tree, 0)}
    </>
  );
}

/** Columna de carpetas junto a una nota abierta: su carpeta desplegada y la nota resaltada. */
export function NoteFolders({ path, rev, go }: { path: string; rev: number; go(route: string): void }) {
  const { knowledge, tree, nodes } = useNotesTree(rev);
  const folder = noteFolder(path);
  const active = nodes.has(folder) ? folder : "all";
  const files = knowledge.filter((n) => noteFolder(n.path) === folder).sort((a, b) => a.title.localeCompare(b.title, "es"));
  if (!tree.length) return null;
  return (
    <nav class="note-folders" aria-label="Carpetas de notas">
      <FolderTree tree={tree} total={knowledge.length} active={active} current={path} files={active === "all" ? undefined : files}
        onSelect={(p) => go(p === "all" ? "/notas" : `/notas/${p}`)} />
    </nav>
  );
}
