// Rutinas de Kio: encargos que hace solo, cada día, cada semana o cada pocas horas. El resultado llega a la
// conversación «Rutinas de Kio» y lo que cambie queda en Actividad con Deshacer.
import { useState } from "preact/hooks";
import { api } from "./api.ts";
import { useApi } from "./hooks.ts";
import { askConfirm } from "./dialogs.tsx";
import { companion } from "./companion.tsx";

type Schedule = { every: "day"; time: string } | { every: "week"; time: string; days: number[] } | { every: "hours"; hours: number };
interface RoutineView {
  id: string; title: string; prompt: string; schedule: Schedule; when: string; enabled: boolean;
  createdBy: "user" | "kio"; lastRun: string | null; lastStatus?: "ok" | "error" | "skipped"; lastError?: string;
}
type Say = (text: string, error?: boolean) => void;

const DAYS = ["L", "M", "X", "J", "V", "S", "D"];
const TEMPLATES: { title: string; prompt: string; schedule: Schedule }[] = [
  { title: "Resumen de la mañana", schedule: { every: "day", time: "08:00" }, prompt: "Prepárame el día: mira mi agenda, las tareas que vencen hoy o están atrasadas y lo que tengo sin organizar. Escribe un resumen breve con lo más importante y una propuesta de por dónde empezar." },
  { title: "Ordenar lo pendiente", schedule: { every: "day", time: "21:00" }, prompt: "Ordena todo lo que tengo sin organizar: conviértelo en tareas o notas con títulos claros, etiquetas y enlaces a lo relacionado." },
  { title: "Revisión semanal", schedule: { every: "week", time: "18:00", days: [5] }, prompt: "Haz mi revisión semanal: qué he hecho esta semana, proyectos parados, tareas atrasadas, enlaces rotos y duplicados. Arregla lo que puedas y déjame una nota «Revisión semanal» con el resumen y lo que necesita mi decisión." },
];

export function AssistantRoutines({ rev, say, go }: { rev: number; say: Say; go(r: string): void }) {
  const { data, reload } = useApi<RoutineView[]>("/api/assistant/routines", rev);
  const [editing, setEditing] = useState<{ title: string; prompt: string; schedule: Schedule } | null>(null);
  const act = async (fn: () => Promise<unknown>, ok: string) => {
    try { await fn(); say(ok); reload(); } catch (e) { say((e as Error).message, true); }
  };
  const runNow = (r: RoutineView) => act(async () => {
    await api("POST", "/api/assistant/routines/run", { id: r.id });
    await companion.selectConversation("kio-rutinas");
  }, `«${r.title}» en marcha: el resultado llegará a la conversación de rutinas.`);
  const remove = async (r: RoutineView) => {
    if (!(await askConfirm({ title: "Quitar esta rutina", body: `Kio dejará de hacer «${r.title}».`, confirm: "Quitar", danger: true }))) return;
    await act(() => api("POST", "/api/assistant/routines/delete", { id: r.id }), "Rutina quitada.");
  };
  const existing = new Set((data ?? []).map((r) => r.title));

  return (
    <div class="page narrow">
      <header class="page-head"><h1>Rutinas de Kio</h1><button class="primary" onClick={() => setEditing({ title: "", prompt: "", schedule: { every: "day", time: "08:00" } })}>Nueva rutina</button></header>
      <p class="muted">Encargos que Kio hace solo, aunque no estés mirando: con los mismos permisos que cuando se lo pides tú (todo con Deshacer; borrar, nunca sin preguntarte). El resultado llega a la conversación «Rutinas de Kio». También puedes pedírselo en el chat: «cada lunes a las 9 revisa mis proyectos».</p>
      {editing && <RoutineForm initial={editing} onCancel={() => setEditing(null)} onSave={async (v) => { await act(() => api("POST", "/api/assistant/routines", v), "Rutina creada."); setEditing(null); }} />}
      {data && data.length === 0 && !editing && (
        <div class="empty">
          <p>Todavía no hay rutinas. Empieza con una de estas:</p>
          <div class="pills">{TEMPLATES.map((t) => <button key={t.title} class="pill" onClick={() => setEditing(t)}>{t.title}</button>)}</div>
        </div>
      )}
      <ul class="cards">
        {(data ?? []).map((r) => (
          <li key={r.id} class={`card routine${r.enabled ? "" : " paused"}`}>
            <div>
              <div class="ctitle">{r.title}{r.createdBy === "kio" && <span class="chip origin">creada por Kio</span>}{!r.enabled && <span class="chip">en pausa</span>}</div>
              <div class="muted small">{r.when}{r.lastRun ? ` · última vez ${new Date(r.lastRun).toLocaleString("es-ES", { dateStyle: "short", timeStyle: "short" })}${r.lastStatus === "error" ? ` (falló: ${r.lastError ?? "error"})` : r.lastStatus === "skipped" ? " (se saltó: el ordenador estaba apagado)" : ""}` : " · aún no se ha ejecutado"}</div>
              <p class="small">{r.prompt}</p>
            </div>
            <div class="row">
              <button class="mini" onClick={() => void runNow(r)}>Ejecutar ahora</button>
              <button class="mini" onClick={() => void act(() => api("POST", "/api/assistant/routines/update", { id: r.id, enabled: !r.enabled }), r.enabled ? "Rutina en pausa." : "Rutina reanudada.")}>{r.enabled ? "Pausar" : "Reanudar"}</button>
              <button class="mini" onClick={() => void remove(r)}>Quitar</button>
            </div>
          </li>
        ))}
      </ul>
      {!!data?.length && TEMPLATES.some((t) => !existing.has(t.title)) && !editing && (
        <p class="muted small">Ideas: {TEMPLATES.filter((t) => !existing.has(t.title)).map((t, i) => <span key={t.title}>{i > 0 && " · "}<a href="#/asistente/rutinas" onClick={(e) => { e.preventDefault(); setEditing(t); }}>{t.title}</a></span>)}</p>
      )}
      <p><a class="pill" href="#/asistente" onClick={(e) => { e.preventDefault(); void companion.selectConversation("kio-rutinas"); go("/asistente"); }}>Ver la conversación de rutinas</a></p>
    </div>
  );
}

function RoutineForm({ initial, onSave, onCancel }: { initial: { title: string; prompt: string; schedule: Schedule }; onSave(v: { title: string; prompt: string; schedule: Schedule }): Promise<void>; onCancel(): void }) {
  const [title, setTitle] = useState(initial.title);
  const [prompt, setPrompt] = useState(initial.prompt);
  const [every, setEvery] = useState<Schedule["every"]>(initial.schedule.every);
  const [time, setTime] = useState(initial.schedule.every === "hours" ? "08:00" : initial.schedule.time);
  const [days, setDays] = useState<number[]>(initial.schedule.every === "week" ? initial.schedule.days : [1]);
  const [hours, setHours] = useState(initial.schedule.every === "hours" ? initial.schedule.hours : 4);
  const [saving, setSaving] = useState(false);
  const schedule: Schedule = every === "hours" ? { every, hours } : every === "week" ? { every, time, days } : { every, time };
  return (
    <form class="card routine-form" onSubmit={async (e) => { e.preventDefault(); setSaving(true); try { await onSave({ title, prompt, schedule }); } finally { setSaving(false); } }}>
      <label>Nombre<input value={title} required maxLength={120} onInput={(e) => setTitle((e.target as HTMLInputElement).value)} /></label>
      <label>Qué tiene que hacer Kio<textarea rows={4} value={prompt} required maxLength={4000} onInput={(e) => setPrompt((e.target as HTMLTextAreaElement).value)} /></label>
      <div class="row">
        <label>Cuándo
          <select value={every} onChange={(e) => setEvery((e.target as HTMLSelectElement).value as Schedule["every"])}>
            <option value="day">Cada día</option><option value="week">Algunos días de la semana</option><option value="hours">Cada pocas horas</option>
          </select>
        </label>
        {every !== "hours"
          ? <label>Hora<input type="time" value={time} required onInput={(e) => setTime((e.target as HTMLInputElement).value)} /></label>
          : <label>Cada<input type="number" min={1} max={168} value={hours} onInput={(e) => setHours(Number((e.target as HTMLInputElement).value))} /> horas</label>}
      </div>
      {every === "week" && (
        <div class="pills" role="group" aria-label="Días">
          {DAYS.map((d, i) => <button type="button" key={d} class={`pill ${days.includes(i + 1) ? "on" : ""}`} aria-pressed={days.includes(i + 1)} onClick={() => setDays(days.includes(i + 1) ? days.filter((x) => x !== i + 1) : [...days, i + 1].sort())}>{d}</button>)}
        </div>
      )}
      <div class="row"><button class="primary" type="submit" disabled={saving || !title.trim() || !prompt.trim() || (every === "week" && !days.length)}>Guardar</button><button type="button" onClick={onCancel}>Cancelar</button></div>
    </form>
  );
}
