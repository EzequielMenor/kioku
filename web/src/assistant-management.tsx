// Gestión del asistente (solo escritorio): modelo de Hermes, estado honesto y guía para instalar Kioku en el iPhone.
// Es un panel de gestión web, no una app nativa. La clave de API solo entra (campo de contraseña → almacén de Kioku): el servidor
// nunca la devuelve, así que aquí solo se ve su estado (guardada en Kioku, en ~/.hermes/.env, en el entorno o ausente).
import { useEffect, useRef, useState } from "preact/hooks";
import type { ComponentChildren } from "preact";
import type { ModelState } from "../../src/assistant/model-management.ts";
import { ApiError, api } from "./api.ts";
import { isAdmin, isMobile } from "./role.ts";
import "./assistant-management.css";

export type ManagementSection = "model" | "web" | "status" | "iphone";

export interface AssistantManagementProps {
  onClose(): void;
  /** Navegación del cliente (p. ej. «/asistente»); sin ella no se ofrece el atajo. */
  go?(route: string): void;
  initial?: ManagementSection;
}

type ModelResponse = ModelState & { readiness: { ok: boolean; reason?: string } };

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

const PROVIDER_LABEL: Record<string, string> = {
  "openai-codex": "Codex (tu suscripción)", openrouter: "OpenRouter", anthropic: "Anthropic", gemini: "Google Gemini", deepseek: "DeepSeek",
  "opencode-go": "OpenCode Go", commandcode: "Command Code (plan Go/GOAT)",
  zai: "Z.AI (GLM)", "kimi-coding": "Kimi", minimax: "MiniMax", ollama: "Ollama (local)", "ollama-launch": "Ollama lanzado por Hermes (local)", custom: "Personalizado · endpoint compatible",
};
/** Proveedores con endpoint fijo y solo chat completions: el modelo es obligatorio y no hay modo de API que elegir. */
const FIXED_CHAT: Record<string, string> = { "opencode-go": "ID del modelo de OpenCode Go", commandcode: "ID del modelo de Command Code (p. ej. deepseek/deepseek-v4-flash)" };

const SOURCE_LABEL: Record<string, string> = {
  ui: "Elegido aquí, en Kioku", "assistant.json": "Fichero .kioku/assistant.json", hermes: "Tu configuración de Hermes (~/.hermes/config.yaml)", default: "Valor por defecto (Codex)",
};
const SECTIONS: [ManagementSection, string][] = [["model", "Modelo"], ["web", "Internet"], ["status", "Estado"], ["iphone", "iPhone"]];

/** Diálogo accesible: Esc cierra, el foco queda atrapado dentro y vuelve a donde estaba al cerrar. */
function Dialog({ onClose, children }: { onClose(): void; children: ComponentChildren }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    box.current?.querySelector<HTMLElement>("[data-autofocus]")?.focus();
    return () => before?.focus?.();
  }, []);
  const onKey = (e: KeyboardEvent) => {
    e.stopPropagation(); // los atajos globales no deben dispararse detrás del panel
    if (e.key === "Escape") { e.preventDefault(); onClose(); return; }
    if (e.key !== "Tab" || !box.current) return;
    const els = [...box.current.querySelectorAll<HTMLElement>("button, input, select, textarea, a[href]")].filter((x) => !x.hasAttribute("disabled"));
    if (!els.length) return;
    const first = els[0];
    const last = els[els.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  };
  return (
    <div class="scrim" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }} onKeyDown={onKey}>
      <div class="modal wide am" role="dialog" aria-modal="true" aria-labelledby="am-title" ref={box}>{children}</div>
    </div>
  );
}

export function AssistantManagement(props: AssistantManagementProps) {
  // El rol móvil no tiene formulario ni hace ninguna petición de configuración, aunque el componente se invoque por error.
  if (isMobile() || !isAdmin()) {
    return (
      <Dialog onClose={props.onClose}>
        <h2 id="am-title">Gestión del asistente</h2>
        <p class="notice">El modelo y las claves de Kio se gestionan solo en el ordenador principal de Kioku.</p>
        <div class="row end"><button data-autofocus onClick={props.onClose}>Cerrar</button></div>
      </Dialog>
    );
  }
  return <Panel {...props} />;
}

function Panel({ onClose, go, initial }: AssistantManagementProps) {
  const [section, setSection] = useState<ManagementSection>(initial ?? "model");
  const [data, setData] = useState<ModelResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = () => {
    setError(null);
    return api<ModelResponse>("GET", "/api/assistant/model").then(setData, (e) => setError(errText(e)));
  };
  useEffect(() => { void load(); }, []);

  return (
    <Dialog onClose={onClose}>
      <div class="am-head">
        <div>
          <p class="eyebrow">Asistente</p>
          <h2 id="am-title">Gestión del asistente</h2>
        </div>
        <button class="subtle" data-autofocus onClick={onClose} aria-label="Cerrar la gestión del asistente">Cerrar</button>
      </div>
      <nav class="am-tabs" aria-label="Secciones de la gestión">
        {SECTIONS.map(([id, label]) => (
          <button key={id} class={section === id ? "on" : ""} aria-current={section === id ? "page" : undefined} onClick={() => setSection(id)}>{label}</button>
        ))}
      </nav>
      {section === "model" && (error ? <p class="notice bad" role="alert">{error}</p> : data ? <ModelSection data={data} onData={setData} /> : <p class="muted" role="status">Leyendo la configuración…</p>)}
      {section === "web" && <WebSection />}
      {section === "status" && <StatusSection data={data} reload={load} />}
      {section === "iphone" && <IphoneSection go={go ? (r) => { go(r); onClose(); } : undefined} />}
    </Dialog>
  );
}

const originOf = (v: string): { origin: string; remote: boolean } | null => {
  try {
    const u = new URL(v.trim());
    return { origin: u.origin, remote: u.protocol === "https:" && !["localhost", "127.0.0.1", "[::1]"].includes(u.hostname) };
  } catch { return null; }
};

/** Valores iniciales del formulario: lo elegido en la interfaz y, si no hay nada, lo que está en uso. */
function fieldsOf(d: ModelResponse) {
  const ov = d.override.state === "ui" ? d.override : null;
  const eff = d.effective;
  return {
    provider: ov?.provider ?? eff?.provider ?? "openai-codex", model: ov?.model ?? eff?.model ?? "", baseUrl: ov?.baseUrl ?? "",
    apiMode: ov?.apiMode ?? eff?.apiMode ?? "", confirm: ov?.acknowledgedOrigin ?? "",
  };
}

/** Las tres formas de usar Kio que cubren casi todo: suscripción, plan con clave o modelo local. El resto queda en «Otro proveedor». */
const CHOICES: { id: string; title: string; sub: string; note: string; modelHint: string; needsModel: boolean }[] = [
  { id: "openai-codex", title: "ChatGPT Plus", sub: "Tu suscripción de ChatGPT", note: "Usa la sesión de ChatGPT que ya iniciaste en Hermes. En Mac se ejecuta aislado dentro de Docker, así que necesita Docker Desktop abierto y la imagen de Hermes descargada.", modelHint: "Vacío = el modelo por defecto de tu suscripción", needsModel: false },
  { id: "commandcode", title: "Command Code", sub: "Tu plan Go o GOAT", note: "Pega tu clave de commandcode.ai/settings/keys y elige un modelo. No necesita Docker.", modelHint: "Elige o escribe un modelo, p. ej. deepseek/deepseek-v4-flash", needsModel: true },
  { id: "ollama", title: "En este Mac", sub: "Ollama: privado, sin internet", note: "Necesita la app Ollama abierta y un modelo descargado (por ejemplo, ollama pull qwen3.5:9b). No necesita Docker.", modelHint: "Elige o escribe un modelo, p. ej. qwen3.5:9b", needsModel: true },
];

function ModelSection({ data, onData }: { data: ModelResponse; onData(d: ModelResponse): void }) {
  const eff = data.effective;
  const current = eff?.provider ?? null;
  const simple = CHOICES.some((c) => c.id === current);
  const [pick, setPick] = useState(simple ? current! : CHOICES[0].id);
  const [advanced, setAdvanced] = useState(!simple && current !== null);
  const [model, setModel] = useState(simple ? eff?.model ?? "" : "");
  const [models, setModels] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ text: string; bad?: boolean } | null>(null);
  const choice = CHOICES.find((c) => c.id === pick)!;
  const active = current === pick;

  useEffect(() => { setModel(active ? eff?.model ?? "" : ""); setResult(null); setTyping(false); }, [pick]);
  // La lista la da el propio proveedor (con la clave ya guardada, si la necesita); se vuelve a pedir al guardar la clave.
  const [typing, setTyping] = useState(false);
  useEffect(() => {
    setModels([]);
    if (pick === "openai-codex") return;
    let dead = false;
    api<{ models: string[] }>("GET", `/api/assistant/models?provider=${encodeURIComponent(pick)}`).then((r) => { if (!dead) setModels(r.models ?? []); }, () => {});
    return () => { dead = true; };
  }, [pick, data]);
  const listed = models.length > 0 && !typing;
  const inList = models.includes(model);

  const save = async () => {
    setBusy(true); setResult(null);
    try {
      const d = await api<ModelResponse>("PUT", "/api/assistant/model", { provider: pick, model: model.trim(), ...(pick === "commandcode" ? { api_mode: "chat_completions" } : {}) });
      onData(d);
      setResult(d.readiness.ok ? { text: `Listo: Kio ya usa ${choice.title}.` } : { text: "Guardado. Arriba tienes lo que le falta a Kio.", bad: true });
    } catch (e) { setResult({ text: errText(e), bad: true }); }
    setBusy(false);
  };

  return (
    <div>
      <KioStatus data={data} />
      <h3>¿Con qué piensa Kio?</h3>
      <div class="am-choices" role="radiogroup" aria-label="Cómo funciona Kio">
        {CHOICES.map((c) => (
          <button key={c.id} type="button" role="radio" aria-checked={pick === c.id && !advanced} class={`am-choice ${pick === c.id && !advanced ? "on" : ""}`} onClick={() => { setPick(c.id); setAdvanced(false); }}>
            <strong>{c.title}</strong>
            <span>{c.sub}</span>
            {current === c.id && <em>En uso</em>}
          </button>
        ))}
      </div>
      {!advanced && (
        <div class="am-setup">
          <p class="muted small">{choice.note}</p>
          {pick === "commandcode" && <CredentialForm key={pick} data={data} provider={pick} label={choice.title} onData={onData} />}
          <form class="am-form" onSubmit={(e) => { e.preventDefault(); if (!busy) void save(); }}>
            <label>Modelo
              {listed ? (
                <select value={inList ? model : ""} onChange={(e) => { const v = e.currentTarget.value; if (v === "\u0000") { setTyping(true); return; } setModel(v); }}>
                  {!inList && <option value="" disabled>{model ? `${model} (no está en la lista)` : "Elige un modelo…"}</option>}
                  {models.map((m) => <option key={m} value={m}>{m}</option>)}
                  <option value={"\u0000"}>Escribir otro…</option>
                </select>
              ) : (
                <input value={model} maxLength={200} spellcheck={false} autocomplete="off" required={choice.needsModel} placeholder={choice.modelHint} onInput={(e) => setModel(e.currentTarget.value)} />
              )}
              {typing && models.length > 0 && <button type="button" class="link small" onClick={() => setTyping(false)}>Elegir de la lista</button>}
              {!listed && !typing && choice.needsModel && <span class="muted small">{pick === "commandcode" ? "No he podido cargar la lista de Command Code: escribe el nombre del modelo." : "Abre Ollama y aparecerá la lista de modelos descargados."}</span>}
            </label>
            <div class="row">
              <button type="submit" class="primary" disabled={busy || (choice.needsModel && !model.trim())}>{busy ? "Guardando…" : active ? "Guardar cambios" : `Usar ${choice.title}`}</button>
            </div>
            {result && <p class={`notice ${result.bad ? "bad" : ""}`} role={result.bad ? "alert" : "status"}>{result.text}</p>}
          </form>
        </div>
      )}
      <details class="am-advanced" open={advanced} onToggle={(e) => setAdvanced((e.currentTarget as HTMLDetailsElement).open)}>
        <summary>Otro proveedor (avanzado)</summary>
        {advanced && <AdvancedModelSection data={data} onData={onData} />}
      </details>
    </div>
  );
}

const STATUS_NAME: Record<string, string> = { "openai-codex": "ChatGPT Plus", commandcode: "Command Code", ollama: "Ollama, en este Mac" };

/** Una línea honesta arriba del todo: qué usa Kio ahora y si está listo, o qué le falta. */
function KioStatus({ data }: { data: ModelResponse }) {
  const eff = data.effective;
  const name = eff ? STATUS_NAME[eff.provider] ?? PROVIDER_LABEL[eff.provider] ?? eff.provider : null;
  const ok = data.readiness.ok;
  return (
    <div class={`am-status ${ok ? "ok" : "bad"}`} role="status">
      <strong>{ok ? "Kio está listo" : "Kio no puede responder todavía"}</strong>
      <span>{name ? <>Usa {name}{eff?.model ? <> · <code>{eff.model}</code></> : null}</> : "Sin configurar"}</span>
      {!ok && <p>{data.readiness.reason ?? data.error ?? "Revisa la configuración de abajo."}</p>}
    </div>
  );
}

function AdvancedModelSection({ data, onData }: { data: ModelResponse; onData(d: ModelResponse): void }) {
  const ov = data.override.state === "ui" ? data.override : null;
  const eff = data.effective;
  const init = fieldsOf(data);
  const [provider, setProvider] = useState(init.provider);
  const [model, setModel] = useState(init.model);
  const [baseUrl, setBaseUrl] = useState(init.baseUrl);
  const [apiMode, setApiMode] = useState(init.apiMode);
  const [confirm, setConfirm] = useState(init.confirm);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ text: string; bad?: boolean } | null>(null);

  const info = data.providers.find((p) => p.id === provider);
  const target = info?.ownBaseUrl ? originOf(baseUrl) : null;
  const remote = !!target?.remote;
  const confirmed = !remote || confirm === target?.origin;

  const send = async (body: Record<string, unknown>, ok: string) => {
    setBusy(true);
    setResult(null);
    try {
      const d = await api<ModelResponse>("PUT", "/api/assistant/model", body);
      // El formulario pasa a mostrar lo que quedó guardado de verdad (tras «heredar», la configuración anterior).
      const f = fieldsOf(d);
      setProvider(f.provider); setModel(f.model); setBaseUrl(f.baseUrl); setApiMode(f.apiMode); setConfirm(f.confirm);
      onData(d);
      setResult({ text: ok });
    } catch (e) { setResult({ text: errText(e), bad: true }); }
    setBusy(false);
  };
  const save = () => send(
    { provider, model, api_mode: FIXED_CHAT[provider] ? "chat_completions" : apiMode, ...(info?.ownBaseUrl ? { base_url: baseUrl.trim(), confirm_origin: remote ? confirm : "" } : {}) },
    "Guardado. La próxima pregunta al asistente usará esta selección.",
  );

  return (
    <div>
      <section class="am-now" aria-label="Selección en uso">
        <h3>En uso ahora</h3>
        {eff ? (
          <dl class="am-facts">
            <dt>Proveedor</dt><dd>{PROVIDER_LABEL[eff.provider] ?? eff.provider}</dd>
            <dt>Modelo</dt><dd>{eff.model ?? "El que Hermes use por defecto"}</dd>
            <dt>Destino</dt><dd>{eff.baseOrigin ?? "El propio del proveedor"}</dd>
            <dt>Origen</dt><dd>{SOURCE_LABEL[eff.source]}</dd>
            <dt>Clave</dt><dd><CredentialLine data={data} /></dd>
          </dl>
        ) : <p class="notice bad" role="alert">{data.error ?? "La configuración actual no es válida."} El asistente no se lanzará hasta corregirlo (no se usa otro proveedor en silencio).</p>}
        {data.override.state === "invalid" && <p class="notice bad" role="alert">{data.override.error}</p>}
      </section>

      <form class="am-form" onSubmit={(e) => { e.preventDefault(); if (!busy && confirmed) void save(); }}>
        <h3>Elegir proveedor y modelo</h3>
        <label>Proveedor
          <select value={provider} onChange={(e) => { setProvider(e.currentTarget.value); setResult(null); }}>
            {data.providers.map((p) => <option key={p.id} value={p.id}>{PROVIDER_LABEL[p.id] ?? p.id}</option>)}
          </select>
        </label>
        <label>Modelo
          <input value={model} maxLength={200} spellcheck={false} autocomplete="off" required={!!FIXED_CHAT[provider]} placeholder={FIXED_CHAT[provider] ?? "Vacío = el modelo por defecto de Hermes"} onInput={(e) => setModel(e.currentTarget.value)} />
        </label>
        {info?.ownBaseUrl && (
          <label>Dirección del endpoint
            <input value={baseUrl} maxLength={300} spellcheck={false} autocomplete="off" inputMode="url" placeholder="http://localhost:11434/v1 o https://…" onInput={(e) => setBaseUrl(e.currentTarget.value)} />
            <span class="muted small">https:// (http:// solo hacia localhost), sin usuario, contraseña ni parámetros.</span>
          </label>
        )}
        {remote && target && (
          <div class="notice" role="group" aria-label="Destino remoto">
            <strong>Destino remoto: {target.origin}</strong>
            <p>Cada pregunta enviará a ese servidor tu consulta y la clave <code>{info?.keys[0]}</code>. Kioku no verifica quién es. Confirma solo si lo controlas o confías en él.</p>
            <label>Para confirmar, escribe exactamente ese origen
              <input value={confirm} spellcheck={false} autocomplete="off" placeholder={target.origin} aria-invalid={confirm !== "" && !confirmed} onInput={(e) => setConfirm(e.currentTarget.value)} />
            </label>
          </div>
        )}
        {!FIXED_CHAT[provider] && <label>Modo de API
          <select value={apiMode} onChange={(e) => setApiMode(e.currentTarget.value)}>
            <option value="">Predeterminado</option>
            {data.apiModes.map((m) => <option key={m} value={m}>{m}</option>)}
          </select>
        </label>}
        {!(info && info.keys.length > 0) && <p class="am-keys muted small">Codex usa tu suscripción de Hermes (<code>~/.hermes/auth.json</code>); no necesita clave de API.</p>}
        <div class="row">
          <button type="submit" class="primary" disabled={busy || !confirmed}>{busy ? "Guardando…" : "Guardar"}</button>
          {ov && <button type="button" disabled={busy} onClick={() => void send({ inherit: true }, "Restablecido: vuelve la configuración anterior (assistant.json, Hermes o Codex).")}>Heredar la configuración anterior</button>}
          {data.override.state === "invalid" && <button type="button" disabled={busy} onClick={() => void send({ inherit: true }, "Fichero restablecido.")}>Restablecer el fichero</button>}
        </div>
        {result && <p class={`notice ${result.bad ? "bad" : ""}`} role={result.bad ? "alert" : "status"}>{result.text}</p>}
        <p class="muted small">Cambiar de modelo no cambia los permisos de Kio: los eliges tú junto al chat.</p>
      </form>

      {info && info.keys.length > 0 && <CredentialForm key={provider} data={data} provider={provider} label={PROVIDER_LABEL[provider] ?? provider} onData={onData} />}
    </div>
  );
}

const CREDENTIAL_URL = "/api/assistant/model/credential";

const removeCredential = (provider: string) => api<ModelResponse>("DELETE", CREDENTIAL_URL, { provider });

const CREDENTIAL_WHERE: Record<string, string> = { kioku: "Kioku (guardada aquí)", "hermes-env": "~/.hermes/.env", environment: "el entorno de Kioku" };

function CredentialLine({ data }: { data: ModelResponse }) {
  const c = data.credentials;
  if (!c) return <>No se puede comprobar hasta corregir la configuración</>;
  switch (c.state) {
    case "not-needed": return <>No necesita clave (suscripción de Hermes)</>;
    case "found": return <><code>{c.name}</code> encontrada en {CREDENTIAL_WHERE[c.source ?? ""] ?? "el entorno de Kioku"}</>;
    case "invalid": return <><code>{c.name}</code> no es válida (vacía, con saltos de línea o demasiado larga): pega otra</>;
    case "local-keyless": return <>Endpoint local: la clave es opcional</>;
    default: return <>Falta <code>{c.names[0]}</code>: pégala abajo o defínela en <code>~/.hermes/.env</code></>;
  }
}

/**
 * Clave de API del proveedor elegido: se pega aquí y queda en el almacén de Kioku (fuera de la bóveda). El campo se vacía al
 * guardar; el servidor no devuelve el valor, solo el estado. Es un formulario aparte para que Intro no envíe el del modelo.
 */
function CredentialForm({ data, provider, label, onData }: { data: ModelResponse; provider: string; label: string; onData(d: ModelResponse): void }) {
  const info = data.providers.find((p) => p.id === provider);
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ text: string; bad?: boolean } | null>(null);
  const stored = (data.storedKeys ?? []).includes(provider);
  const effective = data.effective?.provider === provider;

  const run = async (call: () => Promise<ModelResponse>, ok: string, clear = false) => {
    setBusy(true);
    setResult(null);
    try {
      const d = await call();
      if (clear) setValue("");
      onData(d);
      setResult({ text: ok });
    } catch (e) { setResult({ text: errText(e), bad: true }); }
    setBusy(false);
  };

  return (
    <form class="am-form am-cred" aria-label={`Clave de API de ${label}`} onSubmit={(e) => { e.preventDefault(); if (!busy && value.trim()) void run(() => api<ModelResponse>("PUT", CREDENTIAL_URL, { provider, value }), effective ? "Clave guardada en Kioku. La próxima pregunta al asistente ya la usa." : `Clave guardada en Kioku. Se usará cuando guardes ${label} como modelo.`, true); }}>
      <h3>Clave de API</h3>
      <p class="am-keys" role="status">
        {effective ? <CredentialLine data={data} /> : stored ? <>Hay una clave de {label} guardada en Kioku</> : <>Aún no hay clave de {label} guardada.</>}
        {info?.keylessLocal ? " (con un endpoint local es opcional)" : ""}
      </p>
      <label>Pegar la clave de {label}
        <input type="password" value={value} autocomplete="off" spellcheck={false} maxLength={4096} placeholder={stored ? "Pega otra para reemplazar la guardada" : "Pega aquí la clave"} onInput={(e) => setValue(e.currentTarget.value)} />
        <span class="muted small">Se guarda solo en este Mac, fuera de tus notas. Kioku no la vuelve a mostrar.</span>
      </label>
      <div class="row">
        <button type="submit" class="primary" disabled={busy || !value.trim()}>{busy ? "Guardando…" : "Guardar clave"}</button>
        {stored && <button type="button" disabled={busy} onClick={() => void run(() => removeCredential(provider), "Clave quitada de Kioku.")}>Quitar</button>}
      </div>
      {result && <p class={`notice ${result.bad ? "bad" : ""}`} role={result.bad ? "alert" : "status"}>{result.text}</p>}
    </form>
  );
}

type WebState = { enabled: boolean; browser: boolean; keys: string[]; engine: string };
const SEARCHERS: [string, string][] = [["tavily", "Tavily"], ["brave", "Brave"]];

/** Internet para Kio: interruptor y clave opcional del buscador. La clave solo entra; aquí se ve si hay una guardada. */
function WebSection() {
  const [state, setState] = useState<WebState | null>(null);
  const [provider, setProvider] = useState("tavily");
  const [value, setValue] = useState("");
  const [result, setResult] = useState<{ text: string; bad?: boolean } | null>(null);
  const run = async (call: () => Promise<WebState>, ok = "") => {
    try { setState(await call()); setResult(ok ? { text: ok } : null); } catch (e) { setResult({ text: errText(e), bad: true }); }
  };
  useEffect(() => { void run(() => api<WebState>("GET", "/api/assistant/web")); }, []);
  if (!state) return result ? <p class="notice bad" role="alert">{result.text}</p> : <p class="muted">Comprobando…</p>;
  const stored = state.keys.includes(provider);
  const label = SEARCHERS.find(([id]) => id === provider)![1];
  return (
    <div>
      <label class="row"><input type="checkbox" checked={state.enabled} onChange={(e) => { const enabled = e.currentTarget.checked; void run(() => api<WebState>("PUT", "/api/assistant/web", { enabled })); }} /> Kio puede usar internet</label>
      <p class="muted small">Busca y lee páginas públicas cuando hace falta. Las palabras que busca salen de este equipo hacia el buscador ({state.engine}) y siempre las ves en los pasos de la respuesta. Vale también para el iPhone y el iPad: quien busca es este equipo.</p>
      <label class="row"><input type="checkbox" checked={state.browser} disabled={!state.enabled} onChange={(e) => { const browser = e.currentTarget.checked; void run(() => api<WebState>("PUT", "/api/assistant/web", { browser })); }} /> Buscar con el navegador de Kioku</label>
      <p class="muted small">Solo en la app del Mac y si no hay clave. Kio abre DuckDuckGo en una ventana oculta y lee los resultados, sin cuenta. Es para uso personal: DuckDuckGo no ofrece este uso de forma oficial y puede pedir una comprobación o bloquearlo un tiempo.</p>
      <form class="am-form am-cred" onSubmit={(e) => { e.preventDefault(); if (value.trim()) void run(async () => { const r = await api<WebState>("PUT", "/api/assistant/web", { provider, value }); setValue(""); return r; }, "Clave guardada. Kio buscará con ella."); }}>
        <h3>Clave propia</h3>
        <p class="am-keys">Recomendada: sin clave, Kio usa servicios gratuitos que se agotan pronto. Tavily da una gratis al crear una cuenta en <a href="https://tavily.com" target="_blank" rel="noreferrer">tavily.com</a>. Con clave, Kio solo busca con ella.</p>
        <label>Buscador<select value={provider} onChange={(e) => { setProvider(e.currentTarget.value); setResult(null); }}>{SEARCHERS.map(([id, l]) => <option key={id} value={id}>{l}{state.keys.includes(id) ? " · guardada" : ""}</option>)}</select></label>
        <label>Clave de {label}<input type="password" value={value} autocomplete="off" spellcheck={false} maxLength={4096} placeholder={stored ? "Pega otra para reemplazar la guardada" : "Pega aquí la clave"} onInput={(e) => setValue(e.currentTarget.value)} /><span class="muted small">Se guarda solo en este Mac, fuera de tus notas. Kioku no la vuelve a mostrar.</span></label>
        <div class="row"><button type="submit" class="primary" disabled={!value.trim()}>Guardar clave</button>{stored && <button type="button" onClick={() => void run(() => api<WebState>("DELETE", "/api/assistant/web", { provider }), "Clave quitada de Kioku.")}>Quitar</button>}</div>
      </form>
      {result && <p class={`notice ${result.bad ? "bad" : ""}`} role={result.bad ? "alert" : "status"}>{result.text}</p>}
    </div>
  );
}

function StatusSection({ data, reload }: { data: ModelResponse | null; reload(): Promise<void> }) {
  const [daemon, setDaemon] = useState<"checking" | "up" | "down">("checking");
  const [busy, setBusy] = useState(false);
  const check = async () => {
    setBusy(true);
    setDaemon("checking");
    await api("GET", "/api/health").then(() => setDaemon("up"), () => setDaemon("down"));
    await reload();
    setBusy(false);
  };
  useEffect(() => { void check(); }, []);
  const ready = data?.readiness;
  return (
    <div>
      <ul class="am-rows">
        <li>
          <strong>Kioku en este equipo</strong>
          <span>{daemon === "checking" ? "Comprobando…" : daemon === "up" ? "Responde" : "No responde"}</span>
        </li>
        <li>
          <strong>Requisitos del asistente</strong>
          <span>{!ready ? "Sin datos" : ready.ok ? "Detectados" : "Falta algo"}</span>
          {ready && !ready.ok && <p class="muted small">{ready.reason}</p>}
        </li>
      </ul>
      <p class="notice" role="note">
        Esto <strong>no es una prueba de ejecución</strong>: comprueba que Kioku responde y que los programas y credenciales necesarios están presentes, pero no lanza Hermes ni Docker ni envía nada a un modelo. Solo una pregunta real al asistente confirma que todo funciona.
      </p>
      <div class="row"><button disabled={busy} onClick={() => void check()}>{busy ? "Comprobando…" : "Comprobar de nuevo"}</button></div>
    </div>
  );
}

function IphoneSection({ go }: { go?(route: string): void }) {
  return (
    <div>
      <p>Kioku se instala en el iPhone como un icono más; el asistente sigue trabajando en este equipo, que debe estar encendido y con Kioku en marcha.</p>
      <ol class="am-steps">
        <li>En la terminal de este equipo ejecuta <code>kioku pair</code>. Imprime una dirección con la clave del móvil: ábrela solo en tu iPhone y no la compartas. Este panel nunca la muestra.</li>
        <li>Si dice que no conoce el nombre del equipo: con Tailscale, <code>tailscale serve --bg 47800</code> y vuelve a lanzar <code>kioku pair</code>, o indícalo con <code>KIOKU_PUBLIC_HOST</code>. El daemon debe aceptar ese nombre con <code>KIOKU_ALLOWED_HOSTS</code> (<code>kioku service install</code> lo conserva).</li>
        <li>En Safari, en el iPhone: <strong>Compartir → Añadir a pantalla de inicio</strong>.</li>
        <li>Abre Kioku desde su icono, sin buscar el enlace otra vez.</li>
      </ol>
      <p class="muted small">Para desemparejarlo: <code>kioku pair --revoke</code>. Esta guía no genera enlaces ni códigos QR ni comprueba tu iPhone: el emparejamiento real lo hace el comando.</p>
      {go && <div class="row"><button onClick={() => go("/asistente")}>Volver al asistente</button></div>}
    </div>
  );
}
