// Barra de filtros de Tareas (escritorio) y acción «Hacer hoy» con Deshacer.
import { useRef, useState } from "preact/hooks";
import { api } from "./api.ts";
import {
  DATE_OPTIONS, GROUP_OPTIONS, PRIORITY_OPTIONS, canDoToday,
  reminderPassed, type TaskFilterSettings, type TaskOption,
} from "./task-groups.ts";
import { localTime } from "../../src/core/dates.ts";
import type { TaskRow } from "./types.ts";

type Say = (text: string, error?: boolean, action?: { label: string; run(): void }) => void;
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function TaskFilterBar({ query, onQuery, values, onChange, projects, showGroup, active, summary, onClear }: {
  query: string;
  onQuery(q: string): void;
  values: TaskFilterSettings;
  onChange(patch: Partial<TaskFilterSettings>): void;
  projects: TaskOption[];
  showGroup: boolean;
  active: boolean;
  summary: { shown: number; total: number } | null;
  onClear(): void;
}) {
  return (
    <>
      <div class="task-filters" role="group" aria-label="Filtros de tareas">
        <input class={`search ${query.trim() ? "is-active" : ""}`} aria-label="Filtrar tareas" placeholder="Filtrar…" value={query} onInput={(e) => onQuery(e.currentTarget.value)} />
        <label class="tf"><span>Proyecto</span>
          <select aria-label="Filtrar por proyecto" class={values.project !== "all" ? "is-active" : ""} value={values.project} onChange={(e) => onChange({ project: e.currentTarget.value })}>
            {projects.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
        </label>
        <label class="tf"><span>Fecha</span>
          <select aria-label="Filtrar por fecha" class={values.date !== "all" ? "is-active" : ""} value={values.date} onChange={(e) => onChange({ date: e.currentTarget.value as typeof values.date })}>
            {DATE_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
        </label>
        <label class="tf"><span>Prioridad</span>
          <select aria-label="Filtrar por prioridad" class={values.priority !== "all" ? "is-active" : ""} value={values.priority} onChange={(e) => onChange({ priority: e.currentTarget.value as typeof values.priority })}>
            {PRIORITY_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
        </label>
        {showGroup && (
          <label class="tf"><span>Agrupar por</span>
            <select aria-label="Agrupar por" value={values.group} onChange={(e) => onChange({ group: e.currentTarget.value as typeof values.group })}>
              {GROUP_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          </label>
        )}
      </div>
      {active && summary && (
        <div class="task-filter-summary">
          <span class="muted small">{summary.shown} de {summary.total} {summary.total === 1 ? "tarea" : "tareas"}</span>
          <button type="button" class="chip btn" onClick={onClear}>Quitar filtros</button>
        </div>
      )}
    </>
  );
}

/** Pasa la tarea a hoy y deja Deshacer con la fecha anterior. Solo quita el aviso si su hora ya ha pasado. */
async function moveTaskToToday(t: TaskRow, today: string, say: Say): Promise<void> {
  const note = await api<{ hash: string }>("GET", `/api/note?path=${encodeURIComponent(t.path)}`);
  const late = reminderPassed(t, localTime(new Date()));
  const updated = await api<{ hash: string }>("POST", "/api/task/update", { path: t.path, hash: note.hash, due: today, ...(late ? { remind: null } : {}) });
  say(late ? `«${t.title}» pasa a hoy, sin su aviso de las ${t.remind}, que ya había pasado.` : `«${t.title}» pasa a hoy.`, false, {
    label: "Deshacer",
    run: () => {
      void (async () => {
        try {
          await api("POST", "/api/task/update", { path: t.path, hash: updated.hash, due: t.due, ...(late && t.due ? { remind: t.remind } : {}) });
          say("Fecha restaurada.");
        } catch (e) { say(errText(e), true); }
      })();
    },
  });
}

/** Evita el doble clic mientras la petición está en marcha y muestra el error si falla. */
export function useDoToday(today: string | undefined, say: Say) {
  const inFlight = useRef(new Set<string>());
  const [busy, setBusy] = useState<Record<string, boolean>>({});
  const doToday = (t: TaskRow) => {
    if (!today || inFlight.current.has(t.path) || !canDoToday(t, today)) return;
    inFlight.current.add(t.path);
    setBusy((s) => ({ ...s, [t.path]: true }));
    void (async () => {
      try { await moveTaskToToday(t, today, say); }
      catch (e) { say(errText(e), true); }
      finally {
        inFlight.current.delete(t.path);
        setBusy((s) => { const next = { ...s }; delete next[t.path]; return next; });
      }
    })();
  };
  return { doToday, isBusy: (path: string) => !!busy[path] };
}
