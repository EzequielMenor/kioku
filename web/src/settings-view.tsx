// Ajustes de escritorio y móvil: tema, Kio, conexiones y sincronización, actualizaciones y avisos.
// Se carga en su propio fragmento al entrar en /ajustes (incluye Conexiones y el emparejamiento con QR).
import { useEffect, useState } from "preact/hooks";
import type { ComponentChildren } from "preact";
import { api } from "./api.ts";
import { askConfirm } from "./dialogs.tsx";
import { KioAppearanceSettings } from "./kio-appearance-settings.tsx";
import { CompanionModeButton } from "./companion.tsx";
import { ConnectionsView } from "./connections.tsx";
import { UpdateSection } from "./update-panel.tsx";
import { TemplatesSettings } from "./templates-settings.tsx";
import { HistorySettingsPanel } from "./history-panel.tsx";
import { BackupsSettings } from "./backups-settings.tsx";
import { SectionTabs } from "./section-tabs.tsx";
import { lazyNamed } from "./lazy.tsx";
import { useApi, encodeRoute } from "./hooks.ts";
import { isAdmin } from "./role.ts";
import { currentState, disablePush, enablePush, type PushState } from "./push.ts";
import { pushDeniedLabel } from "./push-state.ts";
import { discardCapture, formatAgo, loadQueue, retryCapture, syncNow, loadMutations, retryMutation, resetMutationPath, type OfflineState } from "./offline/runtime.ts";
import type { QueuedCapture, StoredMutation } from "./offline/store.ts";

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));
/** Carga diferida del panel de calendarios externos: solo se pide su fragmento al abrir esa pestaña. */
const CalendarSubscriptions = lazyNamed<object>(() => import("./calendar-subscriptions.tsx"), "CalendarSubscriptions");
type EngineInfo = { engine: string; provider: string | null; model: string | null; origin: string | null; local: boolean };

export interface SettingsViewProps {
  route: string;
  mobile: boolean;
  demo: boolean;
  theme: string;
  setTheme(t: string): void;
  onManageKio(): void;
  off: OfflineState;
}

export function SettingsView({ route, mobile, demo, theme, setTheme, onManageKio, off }: SettingsViewProps) {
  const tabs: { route: string; label: string; content: ComponentChildren }[] = [{
    route: "/ajustes",
    label: "Apariencia",
    content: <section class="card">
      <div class="eyebrow">Tema</div>
      <div class="seg" role="radiogroup" aria-label="Tema">
        {([["auto", "Sistema"], ["light", "Claro"], ["dark", "Oscuro"]] as const).map(([v, l]) => <button key={v} role="radio" aria-checked={theme === v} class={theme === v ? "on" : ""} onClick={() => setTheme(v)}>{l}</button>)}
      </div>
    </section>,
  }];
  tabs.push({
    route: "/ajustes/kio", label: "Kio",
    content: <><KioAppearanceSettings local={mobile || demo} />{!demo && <KioSettings mobile={mobile} onManage={onManageKio} />}{!demo && !mobile && <div class="row"><CompanionModeButton /></div>}</>,
  });
  tabs.push({
    route: "/ajustes/conexiones", label: "Conexiones y sincronización",
    content: <ConnectionsView mobile={mobile} demo={demo}>{mobile && <OfflineSection off={off} />}</ConnectionsView>,
  });
  if (!demo && !mobile && isAdmin()) tabs.push({ route: "/ajustes/plantillas", label: "Plantillas", content: <TemplatesSettings /> });
  if (!demo && !mobile) tabs.push({ route: "/ajustes/calendario", label: "Calendario", content: <CalendarSubscriptions /> });
  if (!demo && !mobile && isAdmin()) tabs.push({ route: "/ajustes/copias", label: "Copias de seguridad", content: <BackupsSettings /> });
  if (!demo && !mobile && isAdmin()) tabs.push({ route: "/ajustes/actualizaciones", label: "Actualizaciones", content: <UpdateSection /> });
  if (!demo && !mobile) tabs.push({ route: "/ajustes/historial", label: "Historial", content: <HistorySettingsPanel /> });
  if (!demo && mobile) tabs.push({ route: "/ajustes/avisos", label: "Avisos", content: <PushSetting /> });
  const active = tabs.find((tab) => tab.route === route) ?? tabs[0];
  return (
    <div class="page narrow settings">
      <h1>Ajustes</h1>
      <SectionTabs tabs={tabs.map((tab) => [tab.route, tab.label])} active={active.route} label="Ajustes" />
      {active.content}
    </div>
  );
}

/** Kio en una línea: qué modelo usa, dónde corre y si responde. Lo avanzado (proveedores, endpoints) queda detrás de un botón. */
function KioSettings({ mobile, onManage }: { mobile: boolean; onManage(): void }) {
  const state = useApi<{ engine: EngineInfo | null }>(mobile ? null : "/api/assistant/state", 0).data;
  const mobileEngine = useApi<{ model: string | null; local: boolean; origin: string | null } | null>(mobile ? "/api/assistant/engine" : null, 0).data;
  const status = useApi<{ ok: boolean; reason?: string }>("/api/assistant/status", 0);
  const e: { model: string | null; local: boolean; origin: string | null } | null | undefined = mobile ? mobileEngine : state?.engine;
  const where = e?.local ? "en tu ordenador" : e?.origin ? `en ${e.origin.replace(/^https?:\/\//, "")}` : "";
  return (
    <section class="card">
      <div class="eyebrow">Kio</div>
      <h2 class={status.data && !status.data.ok ? "bad-text" : ""}>
        {status.data ? (status.data.ok ? "✓ " : "✕ ") : ""}{e?.model ?? "Modelo sin configurar"}{where && <span class="muted"> · {where}</span>}
      </h2>
      <p class="muted">{!status.data ? "Comprobando…" : status.data.ok ? (e?.local ? "Responde. Tus notas no salen de tu ordenador." : "Responde. Las notas que lee se envían a ese servidor.") : status.data.reason ?? "No responde."}</p>
      <p class="muted small">Kioku funciona igual sin Kio: puedes escribir notas, buscar y consultar. Lo que captures mientras no responde se guarda en «Sin organizar» y lo ordena después.</p>
      {!mobile && <div class="row">{isAdmin() ? <button onClick={onManage}>Cambiar modelo…</button> : <span class="muted small">El modelo se cambia en el ordenador principal.</span>}<a class="pill" href="#/asistente/actividad">Lo que ha hecho Kio</a></div>}
    </section>
  );
}

function PushSetting() {
  const [push, setPush] = useState<PushState>("unsupported");
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  useEffect(() => { void currentState().then(setPush).catch((e) => setError(errText(e))).finally(() => setBusy(false)); }, []);
  const toggle = async () => {
    setBusy(true); setError("");
    try { if (push === "on") await disablePush(); else await enablePush(); }
    catch (e) { setError(errText(e)); }
    try { setPush(await currentState()); } catch (e) { setError(errText(e)); }
    setBusy(false);
  };
  const label = { on: "Avisos: activados", off: "Activar avisos", denied: pushDeniedLabel(navigator.userAgent, navigator.platform, navigator.maxTouchPoints), unsupported: "No disponibles: instala la app en la pantalla de inicio" }[push];
  return (
    <section class="card">
      <div class="eyebrow">Avisos</div>
      <button disabled={busy || push === "unsupported" || push === "denied"} onClick={() => void toggle()}>{label}</button>
      {error && <p class="bad-text" role="alert">{error}</p>}
    </section>
  );
}

/** Estado de la copia sin conexión: capturas sin enviar, última sincronización y espacio usado. */
function OfflineSection({ off }: { off: OfflineState }) {
  const [queue, setQueue] = useState<QueuedCapture[]>([]);
  const [used, setUsed] = useState<string | null>(null);
  const [mutations, setMutations] = useState<StoredMutation[]>([]);
  const [error, setError] = useState("");
  const refreshMutations = () => void loadMutations().then(setMutations);
  useEffect(() => { void loadQueue().then(setQueue); refreshMutations(); }, [off.pending, off.failed, off.mutations, off.syncing]);
  useEffect(() => {
    navigator.storage?.estimate?.().then((e) => { if (e.usage != null) setUsed(e.usage < 1_048_576 ? `${Math.max(1, Math.round(e.usage / 1024))} KB` : `${(e.usage / 1_048_576).toFixed(1)} MB`); }, () => {});
  }, [off.lastSync]);
  const failed = queue.filter((c) => c.state === "failed");
  return (
    <div class="offline-info">
      {off.pending > 0 && <p>{off.pending === 1 ? "1 captura sin enviar" : `${off.pending} capturas sin enviar`}: se enviará{off.pending === 1 ? "" : "n"} al abrir con red.</p>}
      {failed.map((c) => (
        <div class="failed-capture" key={c.opId}>
          <p><b>No se pudo enviar:</b> {c.text}<br /><span class="muted small">{c.error}</span></p>
          <div class="row"><button onClick={() => void retryCapture(c.opId)}>Reenviar</button><button onClick={() => void discardCapture(c.opId)}>Descartar</button></div>
        </div>
      ))}
      {!off.durable && <p class="bad-text">El almacenamiento persistente no está disponible; no se pueden guardar ediciones ni tareas.</p>}
      {error && <p class="bad-text" role="alert">{error}</p>}
      {mutations.filter(o => o.state !== "applied").map(o => <div class="failed-capture" key={o.body.opId}>
        <p><b>{o.state === "conflict" ? "Conflicto" : o.state === "failed" ? "No se pudo enviar" : "Pendiente o bloqueado"}</b> · {o.body.path}<br />
          {o.state === "conflict" && o.result && <>El original se conservó. <a href={`#/nota/${encodeRoute(o.result.path)}`}>Abrir copia de conflicto</a>.</>}
          {o.error && <span class="muted small">{o.error}</span>}</p>
        {o.state === "failed" && <button onClick={() => void retryMutation(o.body.opId).then(refreshMutations).catch(e => setError(errText(e)))}>Reintentar</button>}
        {(o.state === "conflict" || o.state === "failed") && <button onClick={() => void (async () => {
          if (!await askConfirm({ title: "¿Descartar cambios locales de esta nota?", body: "Se descartan el borrador y los cambios sin enviar de esta nota. La copia de conflicto del servidor se conserva.", confirm: "Descartar cambios locales", danger: true })) return;
          try { await resetMutationPath(o.body.path); await syncNow(); refreshMutations(); } catch (e) { setError(errText(e)); }
        })()}>Resolver y descartar cambios locales</button>}
      </div>)}
      <p class="muted small">Última sincronización: {off.lastSync ? formatAgo(off.lastSync, Date.now()) : "todavía ninguna"}{used ? ` · ${used} en este dispositivo` : ""}</p>
      <button disabled={off.syncing} onClick={() => void syncNow()}>{off.syncing ? "Sincronizando…" : "Sincronizar ahora"}</button>
    </div>
  );
}
