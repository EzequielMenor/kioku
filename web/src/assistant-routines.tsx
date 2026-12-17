import { api } from "./api.ts";
import { companion } from "./companion.tsx";
import { askConfirm } from "./dialogs.tsx";
import { useApi } from "./hooks.ts";
import { KioInitiativeSetting } from "./kio-nudge.tsx";
import { isAdmin } from "./role.ts";

interface RoutineView {
  id: string; title: string; prompt: string; when: string; enabled: boolean;
  createdBy: "user" | "kio"; lastRun: string | null; lastStatus?: "ok" | "error" | "skipped"; lastError?: string;
}
type Say = (text: string, error?: boolean) => void;

export function AssistantRoutines({ rev, say, go }: { rev: number; say: Say; go(r: string): void }) {
  const { data, reload, error } = useApi<RoutineView[]>(isAdmin() ? "/api/assistant/routines" : null, rev);
  const act = async (fn: () => Promise<unknown>, ok: string) => {
    try { await fn(); say(ok); reload(); } catch (e) { say((e as Error).message, true); }
  };
  // Las rutinas antiguas del usuario están protegidas: Kio no puede quitarlas.
  const remove = async (r: RoutineView) => {
    if (!(await askConfirm({ title: "Quitar esta rutina", body: `Kio dejará de hacer «${r.title}».`, confirm: "Quitar", danger: true }))) return;
    await act(() => api("POST", "/api/assistant/routines/delete", { id: r.id }), "Rutina quitada.");
  };

  return (
    <div class="page narrow">
      <header class="page-head"><h1>Rutinas de Kio</h1></header>
      {isAdmin() ? <>
        <KioInitiativeSetting rev={rev} />
        <h2 class="sec">Encargos programados</h2>
        <p class="muted">Pídelos en Captura rápida. Por ejemplo: «Cada lunes a las 9, revisa mis proyectos y dime por dónde empezar».</p>
        {error && <p role="alert" class="bad-text">{error}</p>}
        <ul class="cards">
          {(data ?? []).map((r) => (
            <li key={r.id} class={`card routine${r.enabled ? "" : " paused"}`}>
              <div>
                <div class="ctitle">{r.title}{!r.enabled && <span class="chip">en pausa</span>}</div>
                <div class="muted small">{r.when}{r.lastRun ? ` · última vez ${new Date(r.lastRun).toLocaleString("es-ES", { dateStyle: "short", timeStyle: "short" })}${r.lastStatus === "error" ? ` (falló: ${r.lastError ?? "error"})` : r.lastStatus === "skipped" ? " (se saltó: el ordenador estaba apagado)" : ""}` : " · aún no se ha ejecutado"}</div>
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
