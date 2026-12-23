// Ficha de un elemento en el escritorio: consulta, pospone tareas y permite abrir la nota, iniciar foco o preguntar a Kio.
// El resto de cambios se piden a Kio en lenguaje natural.
import { useEffect, useRef } from "preact/hooks";
import { checklistProgress } from "../../src/core/repeat.ts";
import { ChatText } from "./chat-text.tsx";
import { remindLabel, splitNote } from "./note-text.ts";
import { useApi } from "./hooks.ts";
import { lazyNamed } from "./lazy.tsx";
import { LineIcon } from "./icons.tsx";
import { previewText } from "./item-preview.ts";
import { draftAbout } from "./kio-draft.ts";
import { priorityLabel } from "./priority.ts";
import { taskStatusLabel } from "./task-views.tsx";
import type { PostponeActionsProps } from "./postpone.tsx";
import type { TrashSay } from "./trash.ts";
import type { NoteInfo, TaskStatus } from "./types.ts";

const PostponeActions = lazyNamed<PostponeActionsProps>(() => import("./postpone.tsx"), "PostponeActions", true);

const TYPE_LABEL: Record<string, string> = {
  note: "Nota", resource: "Recurso", task: "Tarea", project: "Proyecto", capture: "Sin organizar", journal: "Diario",
  block: "Actividad", event: "Evento", area: "Área", database: "Base",
};

export function ItemPanel({ path, rev, go, onClose, onFocus, say }: {
  path: string; rev: number; go(route: string): void; onClose(): void;
  /** Empezar foco en la tarea; no se pasa si ya hay un foco en marcha. */
  onFocus?: (path: string) => void;
  say?: TrashSay;
}) {
  const { data: info, error, reload } = useApi<NoteInfo>(`/api/note?path=${encodeURIComponent(path)}`, rev);
  const box = useRef<HTMLElement>(null);
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    const el = box.current;
    el?.focus();
    return () => { if (opener?.isConnected && (el?.contains(document.activeElement) || document.activeElement === document.body)) opener.focus(); };
  }, []);
  const note = info?.note;
  const type = note?.type ?? "";
  const title = note?.title ?? "";
  const isTask = type === "task" && !note?.fmError;
  const fm = note?.fm ?? {};
  const status = String(fm.status ?? "todo") as TaskStatus;
  const preview = info ? previewText(splitNote(info.text).body, title) : "";
  const steps = info && isTask ? checklistProgress(splitNote(info.text).body) : null;
  const reminder = remindLabel(fm.due, fm.remind);
  return (
    <aside ref={box} class="item-panel" aria-label={title ? `Ficha de «${title}»` : "Ficha"} tabIndex={-1}>
      <header class="ip-head">
        <span class="chip accent">{TYPE_LABEL[type] ?? (info ? "Nota" : "…")}</span>
        <button type="button" class="row-more" aria-label="Cerrar la ficha" title="Cerrar (Esc)" onClick={onClose}><LineIcon name="close" /></button>
      </header>
      {error && !info && <p class="muted">No se pudo abrir: {error}</p>}
      {!info && !error && <p class="muted">Cargando…</p>}
      {note && (
        <>
          <h2 class="ip-title">{title}</h2>
          {isTask && (
            <dl class="ip-meta">
              <dt>Estado</dt><dd>{taskStatusLabel(status)}</dd>
              {fm.priority != null && <><dt>Prioridad</dt><dd>{priorityLabel(Number(fm.priority))}</dd></>}
              {fm.due != null && <><dt>Vence</dt><dd>{String(fm.due)}</dd></>}
              {reminder !== null && <><dt>Aviso</dt><dd>{reminder}</dd></>}
              {fm.project != null && <><dt>Proyecto</dt><dd>{String(fm.project)}</dd></>}
              {fm.repeat != null && <><dt>Se repite</dt><dd>{String(fm.repeat)}</dd></>}
              {steps && <><dt>Subtareas</dt><dd>{steps.done} de {steps.total} hechas</dd></>}
            </dl>
          )}
          {isTask && info && status !== "done" && status !== "dropped" && (
            <PostponeActions path={path} hash={info.hash} text={info.text} due={fm.due} remind={fm.remind} status={status} say={say} onChanged={() => reload()} />
          )}
          {preview && <div class="ip-preview"><ChatText text={preview} markdown /></div>}
          <ul class="ip-actions">
            {isTask && onFocus && status !== "done" && status !== "dropped" && <li><button type="button" onClick={() => onFocus(path)}><LineIcon name="focus" />Empezar foco</button></li>}
            <li><button type="button" onClick={() => go(`/nota/${path}`)}><LineIcon name="open" />Abrir nota</button></li>
            <li><button type="button" onClick={() => { draftAbout(path); go("/asistente"); }}><LineIcon name="kio" />Preguntar a Kio</button></li>
          </ul>
        </>
      )}
    </aside>
  );
}
