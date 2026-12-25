import { api } from "./api.ts";
import { companion } from "./companion.tsx";
import { askConfirm } from "./dialogs.tsx";
import { useApi } from "./hooks.ts";
import { KioInitiativeSetting } from "./kio-nudge.tsx";
import { isAdmin } from "./role.ts";

interface RoutineView {
  id: string; title: string; prompt: string; when: string; enabled: boolean;
  createdBy: "user" | "kio"; preset?: string; lastRun: string | null; lastStatus?: "ok" | "error" | "skipped"; lastError?: string;
}
interface PresetView {
  id: string; title: string; description: string; when: string; enabled: boolean; hasRoutine: boolean; routineId: string | null;
  lastRun: string | null; lastStatus?: "ok" | "error" | "skipped"; lastError?: string;
}
type Say = (text: string, error?: boolean) => void;

const lastRunText = (r: { lastRun: string | null; lastStatus?: "ok" | "error" | "skipped"; lastError?: string }) =>
  r.lastRun
    ? ` · última vez ${new Date(r.lastRun).toLocaleString("es-ES", { dateStyle: "short", timeStyle: "short" })}${r.lastStatus === "error" ? ` (falló: ${r.lastError ?? "error"})` : r.lastStatus === "skipped" ? " (se saltó: el ordenador estaba apagado o no hubo un buen momento)" : ""}`
    : " · aún no se ha ejecutado";

export function AssistantRoutines({ rev, say, go }: { rev: number; say: Say; go(r: string): void }) {
  const { data, reload, error } = useApi<RoutineView[]>(isAdmin() ? "/api/assistant/routines" : null, rev);
  const presets = useApi<PresetView[]>(isAdmin() ? "/api/assistant/routines/presets" : null, rev);
  const reloadAll = () => { reload(); presets.reload(); };
  const act = async (fn: () => Promise<unknown>, ok: string) => {
    try { say((await fn() as { message?: string } | undefined)?.message ?? ok); reloadAll(); } catch (e) { say((e as Error).message, true); }
  };
  // Las rutinas antiguas del usuario están protegidas: Kio no puede quitarlas.
  const remove = async (r: RoutineView) => {
    if (!(await askConfirm({ title: "Quitar esta rutina", body: `Kio dejará de hacer «${r.title}».`, confirm: "Quitar", danger: true }))) return;
    await act(() => api("POST", "/api/assistant/routines/delete", { id: r.id }), "Rutina quitada.");
  };
  const myRoutines = (data ?? []).filter((r) => !r.preset);
  const mineById = new Map((data ?? []).filter((r) => r.preset).map((r) => [r.preset!, r]));

  return (
    <div class="page narrow">
      <header class="page-head"><h1>Rutinas de Kio</h1></header>
      {isAdmin() ? <>
        <KioInitiativeSetting rev={rev} />
        <h2 class="sec">Rutinas listas para activar</h2>
        <p class="muted">Propuestas que puedes activar o pausar cuando quieras. Te escriben en Inicio y en la conversación de Kio, con los mismos límites que «Dejar que Kio me escriba»: de 8:00 a 21:00, como máximo dos mensajes al día y nunca durante el foco. No cambian nada sin tu aprobación; si usas un modelo remoto, recibe títulos, fechas y recuentos, nunca carpetas excluidas o privadas.</p>
        {presets.error && <p role="alert" class="bad-text">{presets.error}</p>}
        <ul class="cards">
          {(presets.data ?? []).map((p) => {
            const r = mineById.get(p.id);
            return (
              <li key={p.id} class={`card routine${p.enabled ? "" : " paused"}`}>
                <div>
                  <div class="ctitle">{p.title}{!p.enabled && <span class="chip">{p.hasRoutine ? "en pausa" : "apagada"}</span>}</div>
                  <div class="muted small">{p.when}{lastRunText(r ?? p)}</div>
                  <p class="small">{p.description}</p>
                </div>
                <div class="row">
                  <button class="mini" onClick={() => void act(() => api("POST", "/api/assistant/routines/presets", { id: p.id, enabled: !p.enabled }), p.enabled ? "Rutina en pausa." : "Rutina activada.")}>
                    {p.enabled ? "Pausar" : p.hasRoutine ? "Reanudar" : "Activar"}
                  </button>
                  {r?.enabled && <button class="mini" onClick={() => void act(() => api("POST", "/api/assistant/routines/run", { id: r.id }), "Kio lo está preparando. Lo verás en Hoy.")}>Ejecutar ahora</button>}
                </div>
              </li>
            );
          })}
        </ul>
        <h2 class="sec">Encargos programados</h2>
        <p class="muted">Pídelos en Captura rápida. Por ejemplo: «Cada lunes a las 9, revisa mis proyectos y dime por dónde empezar».</p>
        {error && <p role="alert" class="bad-text">{error}</p>}
        <ul class="cards">
          {myRoutines.map((r) => (
            <li key={r.id} class={`card routine${r.enabled ? "" : " paused"}`}>
              <div>
                <div class="ctitle">{r.title}{!r.enabled && <span class="chip">en pausa</span>}</div>
                <div class="muted small">{r.when}{lastRunText(r)}</div>
                <p class="small">{r.prompt}</p>
              </div>
              <div class="row">
                <button class="mini" onClick={() => void act(() => api("POST", "/api/assistant/routines/update", { id: r.id, enabled: !r.enabled }), r.enabled ? "Rutina en pausa." : "Rutina reanudada.")}>{r.enabled ? "Pausar" : "Reanudar"}</button>
                {r.createdBy === "user" && <button class="mini" onClick={() => void remove(r)}>Quitar</button>}
              </div>
            </li>
          ))}
        </ul>
        <p><a class="pill" href="#/asistente" onClick={async (e) => {
          e.preventDefault();
          try { await companion.selectConversation("kio-rutinas"); go("/asistente"); }
          catch (err) { say((err as Error).message, true); }
        }}>Ver la conversación de rutinas</a></p>
      </> : <p class="muted">Las rutinas se gestionan desde el ordenador principal.</p>}
    </div>
  );
}
