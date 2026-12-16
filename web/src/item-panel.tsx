// Ficha de un elemento en el escritorio: la misma idea que la del iPhone, pero al lado de la lista en vez de taparla.
// Dice qué es, deja cambiar lo habitual (cada cambio se guarda solo) y ofrece abrir la nota, preguntar a Kio o borrarla.
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { addDays } from "../../src/core/dates.ts";
import { api } from "./api.ts";
import { ChatText } from "./chat-text.tsx";
import { splitNote } from "./editor.ts";
import { useApi } from "./hooks.ts";
import { LineIcon } from "./icons.tsx";
import { previewText } from "./item-preview.ts";
import { draftAbout } from "./kio-draft.ts";
import { PRIORITIES } from "./priority.ts";
import { relation } from "./task-form.tsx";
import { STATUS } from "./task-views.tsx";
import { trashNote, type TrashGuard, type TrashSay } from "./trash.ts";
import type { AreaRow, CalendarProject, NoteInfo, TaskStatus } from "./types.ts";

const TYPE_LABEL: Record<string, string> = {
  note: "Nota", resource: "Recurso", task: "Tarea", project: "Proyecto", capture: "Sin organizar", journal: "Diario",
  block: "Actividad", event: "Evento", area: "Área", database: "Base",
};

interface Fields { title: string; status: TaskStatus; due: string | null; priority: number | null; projectPath: string | null; areaPath: string | null; estimate: number | null }

function taskFields(info: NoteInfo): Fields {
  const fm = info.note!.fm;
  return {
    title: info.note!.title, status: (fm.status ?? "todo") as TaskStatus, due: fm.due ? String(fm.due) : null,
    priority: fm.priority ? Number(fm.priority) : null, estimate: fm.estimate ? Number(fm.estimate) : null,
    projectPath: relation(fm.project, info) || null, areaPath: relation(fm.area, info) || null,
  };
}

export function ItemPanel({ path, rev, today, go, guard, say, onClose, onToggle, onFocus }: {
  path: string; rev: number; today: string; go(route: string): void; guard: TrashGuard; say: TrashSay; onClose(): void;
  onToggle(task: { path: string; title: string; status: TaskStatus }): void;
  /** Empezar foco en la tarea; no se pasa si ya hay un foco en marcha. */
  onFocus?: (path: string) => void;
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
  const convert = (kind: "task" | "note") => void guard(async () => {
    await api("POST", "/api/capture/convert", { path, kind });
    say(kind === "task" ? "Convertida en tarea." : "Guardada como nota.");
    onClose();
  });
  const preview = info ? previewText(splitNote(info.text).body, title) : "";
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
          {isTask ? <TaskEditor key={path} info={info!} today={today} guard={guard} reload={reload} onToggle={onToggle} /> : <h2 class="ip-title">{title}</h2>}
          {preview && <div class="ip-preview"><ChatText text={preview} markdown /></div>}
          <ul class="ip-actions">
            {type === "capture" && <li><button type="button" onClick={() => convert("task")}><LineIcon name="task" />Convertir en tarea</button></li>}
            {type === "capture" && <li><button type="button" onClick={() => convert("note")}><LineIcon name="edit" />Guardar como nota</button></li>}
            {isTask && onFocus && note.fm.status !== "done" && note.fm.status !== "dropped" && <li><button type="button" onClick={() => onFocus(path)}><LineIcon name="focus" />Empezar foco</button></li>}
            <li><button type="button" onClick={() => go(`/nota/${path}`)}><LineIcon name="open" />Abrir nota</button></li>
            <li><button type="button" onClick={() => { draftAbout(path); go("/asistente"); }}><LineIcon name="kio" />Preguntar a Kio</button></li>
            <li><button type="button" class="danger" onClick={() => void trashNote(path, title, guard, say).then((ok) => { if (ok) onClose(); })}><LineIcon name="trash" />Mover a la papelera</button></li>
          </ul>
        </>
      )}
    </aside>
  );
}

function TaskEditor({ info, today, guard, reload, onToggle }: {
  info: NoteInfo; today: string; guard: TrashGuard; reload(): void; onToggle(task: { path: string; title: string; status: TaskStatus }): void;
}) {
  const path = info.path;
  const projects = useApi<CalendarProject[]>("/api/calendar/projects", 0).data ?? [];
  const areas = useApi<AreaRow[]>("/api/calendar/areas", 0).data ?? [];
  const [local, setLocal] = useState<Partial<Fields>>({}); // lo recién elegido se ve ya, sin esperar a la respuesta
  useEffect(() => setLocal({}), [info]);
  const f = { ...taskFields(info), ...local };
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  /** Solo viaja el campo cambiado, sobre la versión más reciente de la nota y de uno en uno: nada pisa otra edición. */
  const save = (patch: Partial<Fields>) => {
    setLocal((l) => ({ ...l, ...patch }));
    queue.current = queue.current.then(async () => {
      const ok = await guard(async () => {
        const fresh = await api<NoteInfo>("GET", `/api/note?path=${encodeURIComponent(path)}`);
        await api("POST", "/api/task/update", { path, hash: fresh.hash, ...patch });
        return true;
      });
      if (!ok) setLocal({});
      reload();
    });
  };
  const [title, setTitle] = useState(f.title);
  const typing = useRef(false);
  useEffect(() => { if (!typing.current) setTitle(info.note!.title); }, [info]);
  const area = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => { const el = area.current; if (el) { el.style.height = "auto"; el.style.height = `${el.scrollHeight}px`; } }, [title]);
  const commitTitle = () => {
    typing.current = false;
    const next = title.replace(/\s+/g, " ").trim();
    if (!next || next === f.title) setTitle(f.title); else save({ title: next });
  };
  const closed = f.status === "done" || f.status === "dropped";
  const tomorrow = addDays(today, 1);
  const options = (items: { path: string; title: string }[], value: string | null) => <>
    {value && !items.some((i) => i.path === value) && <option value={value}>{value.replace(/^.*\//, "").replace(/\.md$/i, "")}</option>}
    {items.map((i) => <option key={i.path} value={i.path}>{i.title}</option>)}
  </>;
  return (
    <>
      <div class="ip-task">
        <input type="checkbox" class="check-round" checked={f.status === "done"} aria-label={`Marcar «${f.title}» como hecha`} onChange={() => onToggle({ path, title: f.title, status: f.status })} />
        <textarea ref={area} class={`ip-title ${closed ? "is-done" : ""}`} rows={1} maxLength={200} aria-label="Título de la tarea" value={title}
          onFocus={() => { typing.current = true; }} onInput={(e) => setTitle(e.currentTarget.value)} onBlur={commitTitle}
          onKeyDown={(e) => { if (e.key === "Enter" && !e.isComposing) { e.preventDefault(); e.currentTarget.blur(); } }} />
      </div>
      <div class="ip-fields">
        <div class="ip-field"><span id="ip-due">Vence</span>
          <div>
            <div class="seg" role="group" aria-labelledby="ip-due">
              <button type="button" class={f.due === today ? "on" : ""} aria-pressed={f.due === today} onClick={() => save({ due: today })}>Hoy</button>
              <button type="button" class={f.due === tomorrow ? "on" : ""} aria-pressed={f.due === tomorrow} onClick={() => save({ due: tomorrow })}>Mañana</button>
              <button type="button" class={!f.due ? "on" : ""} aria-pressed={!f.due} onClick={() => save({ due: null })}>Sin fecha</button>
            </div>
            <input type="date" aria-labelledby="ip-due" value={f.due ?? ""} onChange={(e) => save({ due: e.currentTarget.value || null })} />
          </div>
        </div>
        <div class="ip-field"><span id="ip-prio">Prioridad</span>
          <div class="seg" role="group" aria-labelledby="ip-prio">
            {[...PRIORITIES, { value: null, label: "Sin" }].map((p) => <button key={p.label} type="button" class={f.priority === p.value ? "on" : ""} aria-pressed={f.priority === p.value} aria-label={p.value === null ? "Sin prioridad" : p.label} onClick={() => save({ priority: p.value })}>{p.label}</button>)}
          </div>
        </div>
        <label class="ip-field"><span>Estado</span>
          <select value={f.status} onChange={(e) => save({ status: e.currentTarget.value as TaskStatus })}>{STATUS.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}</select>
        </label>
        <label class="ip-field"><span>Proyecto</span>
          <select value={f.projectPath ?? ""} onChange={(e) => save({ projectPath: e.currentTarget.value || null })}><option value="">Sin proyecto</option>{options(projects, f.projectPath)}</select>
        </label>
        <details class="ip-more">
          <summary>Área y estimación</summary>
          <label class="ip-field"><span>Área</span>
            <select value={f.areaPath ?? ""} onChange={(e) => save({ areaPath: e.currentTarget.value || null })}><option value="">Sin área</option>{options(areas, f.areaPath)}</select>
          </label>
          <label class="ip-field"><span>Minutos</span>
            <input type="number" min={1} max={1440} step={1} placeholder="Sin estimar" value={f.estimate ?? ""} onChange={(e) => {
              const v = e.currentTarget.value;
              if (e.currentTarget.checkValidity()) save({ estimate: v ? Number(v) : null }); else e.currentTarget.reportValidity();
            }} />
          </label>
        </details>
      </div>
    </>
  );
}
