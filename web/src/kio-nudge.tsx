import { useState } from "preact/hooks";
import { api } from "./api.ts";
import { ChatText } from "./chat-text.tsx";
import { companion } from "./companion.tsx";
import { isDemoMode } from "./demo/mode.ts";
import { useApi } from "./hooks.ts";
import { isAdmin } from "./role.ts";

const endpoint = "/api/assistant/initiative";
interface Suggestions { available: boolean; enabled: boolean; id?: string; text?: string }

function useSuggestions(rev: number, settings = false) {
  const allowed = isAdmin() && !isDemoMode();
  const { data, reload } = useApi<Suggestions>(allowed ? endpoint + (settings ? "?settings" : "") : null, rev);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError("");
    try { await fn(); reload(); }
    catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  };
  const open = () => act(async () => {
    await companion.selectConversation("kio-iniciativa");
    location.hash = "/asistente";
  });
  return { data: allowed ? data : null, act, open, busy, error };
}

/** `compact`: una línea en Inicio; un mensaje largo se despliega a petición. */
export function KioNudge({ rev, compact }: { rev: number; compact?: boolean }) {
  const { data, act, open, busy, error } = useSuggestions(rev);
  const [whole, setWhole] = useState(false);
  if (!data?.text) return null;
  const long = data.text.length > 90 || data.text.includes("\n");
  return (
    <section class={`card kio-nudge ${compact ? "one-line" : ""} ${whole ? "whole" : ""}`} aria-label="Mensaje de Kio">
      <strong>Kio</strong>
      <div class="kio-nudge-text" role="status"><ChatText text={data.text} markdown /></div>
      <div class="row">
        {compact && long && <button class="mini ghost" aria-expanded={whole} onClick={() => setWhole(!whole)}>{whole ? "Ver menos" : "Leer"}</button>}
        <button class="mini" disabled={busy} onClick={open}>Responder a Kio</button>
        <button class="mini ghost" disabled={busy} onClick={() => act(() => api("POST", endpoint, { dismiss: data.id }))}>Descartar</button>
      </div>
      {error && <p role="alert" class="bad-text">{error}</p>}
    </section>
  );
}

export function KioInitiativeSetting({ rev }: { rev: number }) {
  const { data, act, busy, error, open } = useSuggestions(rev, true);
  if (!data) return null;
  return (
    <section class="card">
      <label class="row">
        <input type="checkbox" checked={data.enabled} disabled={busy || (!data.available && !data.enabled)}
          onChange={() => act(() => api("POST", endpoint, { enabled: !data.enabled }))} />
        <strong>Dejar que Kio me escriba</strong>
      </label>
      <p class="muted small">Kio usa datos de tu agenda, recuerdos e intereses de chats recientes para sugerirte un siguiente paso. Si usas un modelo remoto, su proveedor recibe esos datos. Kio solo te escribe, sin cambiar nada.</p>
      <p class="muted small">Verás el mensaje en Inicio y un aviso de escritorio si está habilitado. Como máximo dos al día, de 8:00 a 21:00 y fuera de tus sesiones de foco.</p>
      {!data.available && <p class="muted small">Necesitas tener Kio y el servicio de rutinas disponibles en el ordenador principal.</p>}
      {data.enabled && <button class="ghost mini" disabled={busy} onClick={open}>Ver sugerencias de Kio</button>}
      {!data.enabled && data.text && <button class="ghost mini" disabled={busy} onClick={open}>Ver el mensaje de Kio</button>}
      {error && <p class="bad-text" role="alert">{error}</p>}
    </section>
  );
}
