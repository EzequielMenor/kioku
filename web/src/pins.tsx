// Fijar notas, proyectos y bases en Inicio: `pinned: true` en el frontmatter de la propia nota.
import { useEffect, useRef, useState } from "preact/hooks";
import type { NoteListItem } from "./types.ts";
import type { MenuItem } from "./row-menu.tsx";
import { api } from "./api.ts";
import { encodeRoute } from "./hooks.ts";
import { normKey } from "../../src/core/markdown-text.ts";
import "./pins.css";

type Say = (t: string, e?: boolean, action?: { label: string; run(): void }) => void;

const HIDDEN_TYPES = new Set(["task", "capture", "event", "block"]);

/** Notas fijadas, en orden alfabético español; a igual título, por ruta. */
export function pinnedNotes(notes: readonly NoteListItem[]): NoteListItem[] {
  return notes
    .filter((n) => n.pinned === true)
    .sort((a, b) => a.title.localeCompare(b.title, "es", { sensitivity: "base" }) || a.path.localeCompare(b.path));
}

/** Ruta de la app donde se abre una nota fijada. */
export function pinRoute(n: { path: string; type: string }): string {
  const prefix = n.type === "project" ? "proyecto" : n.type === "database" ? "bases" : "nota";
  return `/${prefix}/${encodeRoute(n.path)}`;
}

async function applyPin(path: string, title: string, on: boolean, say: Say, offerUndo: boolean): Promise<boolean> {
  try {
    await api("POST", "/api/note/props", { path, props: { pinned: on ? true : null } });
    say(on ? `«${title}» está en Inicio.` : `«${title}» ya no está en Inicio.`, false, offerUndo ? {
      label: "Deshacer",
      run: () => { void applyPin(path, title, !on, say, false); },
    } : undefined);
    return true;
  } catch (e) {
    say(e instanceof Error ? e.message : String(e), true);
    return false;
  }
}

export async function setPinned(path: string, title: string, on: boolean, say: Say): Promise<void> {
  await applyPin(path, title, on, say, true);
}

export function pinAction(n: { path: string; title: string; pinned?: boolean }, say: Say): MenuItem {
  const on = n.pinned === true;
  return {
    label: on ? "Quitar de Inicio" : "Fijar en Inicio",
    icon: "pin",
    run: () => { void setPinned(n.path, n.title, !on, say); },
  };
}

export function PinPicker({ notes, onClose, say }: { notes: readonly NoteListItem[]; onClose(): void; say: Say }) {
  const [query, setQuery] = useState("");
  // El orden se fija al abrir: marcar una nota no la mueve de sitio bajo el cursor.
  const [order] = useState(() => notes
    .filter((n) => !HIDDEN_TYPES.has(n.type))
    .sort((a, b) => Number(b.pinned === true) - Number(a.pinned === true) || b.mtime - a.mtime || a.path.localeCompare(b.path)));
  const live = new Map(notes.map((n) => [n.path, n]));
  const isOn = (path: string) => overrides[path] ?? live.get(path)?.pinned === true;
  const [overrides, setOverrides] = useState<Record<string, boolean>>({});
  const inputRef = useRef<HTMLInputElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    inputRef.current?.focus();
    return () => { if (opener?.isConnected) opener.focus(); };
  }, []);
  useEffect(() => {
    setOverrides((o) => {
      const next: Record<string, boolean> = {};
      let changed = false;
      for (const [p, v] of Object.entries(o)) {
        const n = notes.find((x) => x.path === p);
        if (!n || (n.pinned === true) !== v) next[p] = v;
        else changed = true;
      }
      return changed ? next : o;
    });
  }, [notes]);

  const toggle = async (n: NoteListItem) => {
    const prev = overrides[n.path];
    const on = !isOn(n.path);
    setOverrides((o) => ({ ...o, [n.path]: on }));
    const ok = await applyPin(n.path, n.title, on, say, true);
    if (!ok) {
      setOverrides((o) => {
        const next = { ...o };
        if (prev === undefined) delete next[n.path];
        else next[n.path] = prev;
        return next;
      });
    }
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); onClose(); return; }
    if (e.key !== "Tab" || !boxRef.current) return;
    const els = [...boxRef.current.querySelectorAll<HTMLElement>("input:not([disabled]), button:not([disabled])")];
    if (!els.length) return;
    const edge = e.shiftKey ? els[0] : els[els.length - 1];
    if (document.activeElement === edge || !boxRef.current.contains(document.activeElement)) {
      e.preventDefault();
      (e.shiftKey ? els[els.length - 1] : els[0])!.focus();
    }
  };

  const q = normKey(query);
  const list = order.filter((n) => live.has(n.path) && (!q || normKey(n.title).includes(q))).slice(0, 30);

  return (
    <div class="scrim" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }} onKeyDown={onKeyDown}>
      <div ref={boxRef} class="modal dialog pin-picker" role="dialog" aria-modal="true" aria-label="Fijar en Inicio">
        <h2>Fijar en Inicio</h2>
        <label class="field-lbl">Buscar
          <input ref={inputRef} type="search" value={query} maxLength={200} placeholder="Buscar por título"
            onInput={(e) => setQuery(e.currentTarget.value)} />
        </label>
        <div class="pin-list" role="group" aria-label="Notas para fijar">
          {list.length === 0 && <p class="muted small">{q ? "Ninguna nota coincide." : "No hay notas para fijar."}</p>}
          {list.map((n) => {
            const on = isOn(n.path);
            return (
              <label key={n.path} class="pin-row">
                <input type="checkbox" checked={on} aria-label={`${on ? "Quitar de Inicio" : "Fijar en Inicio"}: ${n.title}`}
                  onChange={() => void toggle(n)} />
                <span class="pin-name">{n.title}</span>
                <span class="muted small pin-path">{n.path.split("/").slice(0, -1).join("/")}</span>
              </label>
            );
          })}
        </div>
        <div class="row end">
          <button type="button" onClick={onClose}>Cerrar</button>
        </div>
      </div>
    </div>
  );
}
