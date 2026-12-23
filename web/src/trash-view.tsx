import { useState } from "preact/hooks";
import { api } from "./api.ts";
import { askConfirm } from "./dialogs.tsx";
import { useApi } from "./hooks.ts";
import { isMobile } from "./role.ts";
import type { TrashGuard, TrashSay } from "./trash.ts";

interface TrashItem { id: string; path: string; title: string; type: string; trashedAt: string }

const TYPE_LABEL: Record<string, string> = {
  note: "Nota", resource: "Recurso", task: "Tarea", project: "Proyecto", capture: "Captura",
  journal: "Diario", block: "Actividad", event: "Evento", area: "Área", database: "Base",
};

function folderOf(path: string): string {
  const idx = path.lastIndexOf("/");
  return idx < 0 ? "Raíz" : path.slice(0, idx).replaceAll("/", " › ");
}

/** Papelera: lo borrado se puede recuperar al lugar original. Solo escritorio (el rol movil no lista la papelera). */
export function TrashView({ rev, guard, say }: { rev: number; guard: TrashGuard; say: TrashSay }) {
  const { data, error, reload } = useApi<{ items: TrashItem[] }>(isMobile() ? null : "/api/trash", rev);
  const [busy, setBusy] = useState<string | null>(null);
  if (isMobile()) return <div class="page narrow"><div class="empty">La papelera se abre desde el portátil.</div></div>;
  const restore = async (it: TrashItem) => {
    if (busy) return;
    setBusy(it.id);
    try {
      const ok = await guard(() => api<{ ok: boolean }>("POST", "/api/note/restore", { path: it.path }));
      if (ok) say(`«${it.title}» restaurada.`);
    } finally { setBusy(null); }
  };
  const purge = async (it: TrashItem) => {
    if (busy) return;
    const ok = await askConfirm({
      title: `¿Borrar definitivamente «${it.title}»?`,
      body: "Se borra la copia de la papelera y también el historial de versiones de esta nota. No se puede deshacer.",
      confirm: "Borrar definitivamente",
      danger: true,
    });
    if (!ok) return;
    setBusy(it.id);
    try {
      const done = await guard(() => api<{ ok: boolean }>("POST", "/api/trash/delete", { id: it.id }));
      if (done) { say(`«${it.title}» borrada definitivamente.`); reload(); }
    } finally { setBusy(null); }
  };
  const emptyTrash = async () => {
    if (busy) return;
    const ids = (data?.items ?? []).map((it) => it.id);
    if (!ids.length) return;
    const n = ids.length;
    const ok = await askConfirm({
      title: "¿Vaciar la papelera?",
      body: `Se borrarán definitivamente ${n === 1 ? "la copia guardada" : `las ${n} copias guardadas`} y el historial de esas notas. No se puede deshacer.`,
      confirm: "Vaciar papelera",
      danger: true,
    });
    if (!ok) return;
    setBusy("__empty");
    try {
      // Solo las entradas que se estaban viendo: si entró algo nuevo entretanto, se queda en la papelera.
      const done = await guard(() => api<{ ok: boolean; removed: number }>("POST", "/api/trash/empty", { ids }));
      if (done) { say("Papelera vaciada; también se borró su historial."); reload(); }
    } finally { setBusy(null); }
  };
  return (
    <div class="page">
      <header class="page-head">
        <h1>Papelera</h1>
        {(data?.items.length ?? 0) > 0 && (
          <div class="row"><button type="button" class="danger" disabled={busy !== null} onClick={() => void emptyTrash()}>{busy === "__empty" ? "Vaciando…" : "Vaciar papelera"}</button></div>
        )}
      </header>
      <p class="muted">Lo que borras va aquí y se puede restaurar en su carpeta original. Al borrar definitivamente o vaciar la papelera también se borra el historial de esas notas y no se puede deshacer.</p>
      {error && <div class="empty">{error}</div>}
      {data && data.items.length === 0 && <div class="empty">La papelera está vacía.</div>}
      <ul class="rows">
        {(data?.items ?? []).map((it) => (
          <li key={it.id} class="note-row">
            <div class="note-row-main">
              <div class="note-row-top">
                <b>{it.title}</b>
                <span class="chip">{TYPE_LABEL[it.type] ?? it.type}</span>
              </div>
              <div class="note-row-excerpt"><code>{it.path}</code> · {folderOf(it.path)}</div>
            </div>
            <div class="note-row-meta">
              <span>{new Date(it.trashedAt).toLocaleString("es")}</span>
              <div class="row">
                <button class="mini" disabled={busy !== null} onClick={() => void restore(it)}>{busy === it.id ? "Restaurando…" : "Restaurar"}</button>
                <button class="mini danger" disabled={busy !== null} onClick={() => void purge(it)}>Borrar definitivamente</button>
              </div>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
