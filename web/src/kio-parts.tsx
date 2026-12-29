// Piezas del chat de Kio que comparten el panel flotante y la página Kio: pasos, fuentes, adjuntos, modelo y contexto.
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import type { Step, Usage } from "../../src/assistant/steps.ts";
import type { ModelChoice, ModelOptions } from "../../src/assistant/model-picker.ts";
import type { AttachmentRef } from "../../src/assistant/attachments.ts";
import { api } from "./api.ts";
import { companion } from "./companion.tsx";
import type { CompanionState } from "./companion-store.ts";
import { askConfirm } from "./dialogs.tsx";
import { KIO_FULL_CONFIRM, KIO_PERMISSIONS, KIO_PERMISSION_TEXT, isPermissions, type KioPermissions } from "./kio-permissions.ts";
import { Popover } from "./popover.tsx";
import { contextFill, contextLabel, contextTip, durationText, sourcesOf, tokensText, traceSummary } from "./kio-trace.ts";
import type { MessageView } from "./types.ts";
import { isAdmin, isMobile } from "./role.ts";

type Say = (text: string, error?: boolean) => void;

const MARK: Record<Step["status"], string> = { running: "●", done: "✓", error: "✕" };

/** Lo que hizo para responder: en marcha, abierto; terminado, una línea que se despliega. */
export function StepsView({ steps, thinking, title, live, model }: { steps: Step[]; thinking?: string; title: string; live?: boolean; model?: string }) {
  if (!steps.length && !thinking) return title ? <div class="kio-trace" title={model && `Respondió ${model}`}>{title}</div> : null;
  return (
    <details class="kio-trace" open={live}>
      <summary title={model && `Respondió ${model}`}>{title}</summary>
      <ul>{steps.map((s) => <li key={s.id} data-status={s.status} title={s.error}><span aria-hidden="true">{MARK[s.status]}</span>{s.label}{s.status === "error" && <span class="sr-only"> (no salió)</span>}</li>)}</ul>
      {!!thinking && <details class="kio-thought"><summary>Razonamiento</summary><div>{thinking}</div></details>}
    </details>
  );
}

export function MessageTrace({ m }: { m: Partial<MessageView> }) {
  if (!m.steps?.length && !m.thinking && !m.usage) return null;
  return <StepsView steps={m.steps ?? []} thinking={m.thinking} title={traceSummary(m)} model={m.model} />;
}

export function Sources({ steps }: { steps?: Step[] }) {
  const list = sourcesOf(steps);
  if (!list.length) return null;
  return <div class="kio-sources">Fuentes: {list.slice(0, 6).map((s, i) => <span key={s.url}>{i > 0 && " · "}<a href={s.url} target="_blank" rel="noopener noreferrer">{s.host}</a></span>)}</div>;
}

export function AttachmentTags({ list }: { list?: AttachmentRef[] }) {
  return list?.length ? <div class="kio-files">{list.map((a) => <span key={a.id} class="kio-file">{a.name}</span>)}</div> : null;
}

/** El trabajo en curso, con su reloj. */
export function LiveSteps({ s }: { s: CompanionState }) {
  const [, tick] = useState(0);
  useEffect(() => { const t = setInterval(() => tick((n) => n + 1), 1000); return () => clearInterval(t); }, []);
  return <StepsView live steps={s.steps} thinking={s.thinking} title={`Trabajando · ${durationText(s.startedAt ? Date.now() - s.startedAt : 0)}`} />;
}

function ContextRing({ usage }: { usage: Usage | null }) {
  if (!usage?.context) return null;
  const fill = contextFill(usage);
  const tip = contextTip(usage);
  return (
    <span class={`kio-ring ${fill !== null && fill > 0.85 ? "full" : ""}`} title={tip} aria-label={tip}>
      {fill !== null && <i style={{ background: `conic-gradient(currentColor ${Math.max(2, fill * 100)}%, var(--line2) 0)` }} aria-hidden="true" />}{contextLabel(usage)}
    </span>
  );
}

function ModelPicker({ onClose, say }: { onClose(): void; say: Say }) {
  const [options, setOptions] = useState<ModelOptions | null>(null);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => { api<ModelOptions>("GET", "/api/assistant/model/options").then(setOptions, (e) => setError((e as Error).message)); }, []);
  useEffect(() => {
    const away = (e: MouseEvent) => { if (!(e.target as HTMLElement).closest(".kio-models, .kio-model, .scrim")) onClose(); };
    addEventListener("mousedown", away);
    return () => removeEventListener("mousedown", away);
  }, []);
  const pick = async (c: ModelChoice) => {
    try {
      const r = await api<{ needsConfirm: boolean }>("POST", "/api/assistant/model/select", { provider: c.provider, model: c.model });
      if (r.needsConfirm) {
        if (!(await askConfirm({ title: `¿Usar ${c.model}?`, body: "Ahora tu modelo corre en tus equipos. Con este, el texto de las notas que Kio lea se enviará a su proveedor.", confirm: "Usarlo" }))) return;
        await api("POST", "/api/assistant/model/select", { provider: c.provider, model: c.model, confirmRemote: true });
      }
      onClose();
    } catch (e) { say((e as Error).message, true); }
  };
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const cur = options?.current;
  const row = (c: ModelChoice & { local: boolean }, key: string) => {
    const on = cur?.provider === c.provider && cur.model === c.model;
    return <button key={key} type="button" class="kio-model-row" aria-pressed={on} onClick={() => (on ? onClose() : void pick(c))}><span aria-hidden="true">{on ? "✓" : ""}</span><b>{c.model}</b>{c.local && <small>en tu equipo</small>}</button>;
  };
  return (
    <div class="kio-models" ref={box} role="dialog" aria-label="Elegir modelo" onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); onClose(); } }}>
      <input type="search" placeholder="Buscar modelo…" aria-label="Buscar modelo" value={query} ref={(el) => { if (el && !el.dataset.f) { el.dataset.f = "1"; el.focus(); } }} onInput={(e) => setQuery(e.currentTarget.value)} />
      <div class="kio-models-list">
        {!options && <p class="muted small">{error || "Pidiendo la lista…"}</p>}
        {options && !words.length && <>{cur && row(cur, "cur")}{options.recents.map((c) => row(c, `r-${c.provider}-${c.model}`))}</>}
        {options?.groups.map((g) => {
          const models = g.models.filter((m) => words.every((w) => `${g.label} ${m}`.toLowerCase().includes(w))).slice(0, words.length ? 200 : 40);
          if (!models.length && (words.length || !g.note)) return null;
          return <section key={g.provider}><h4>{g.label}</h4>{models.map((m) => row({ provider: g.provider, model: m, local: g.local }, m))}{g.note && !words.length && <p class="muted small">{g.note}.</p>}</section>;
        })}
      </div>
    </div>
  );
}

const MAX_BYTES = 20_000_000;
/** Pasa archivos a Kio (botón, pegar o arrastrar). */
export function attachFiles(files: Iterable<File>, say: Say): void {
  if (isMobile()) { say("Los archivos solo se pasan a Kio desde el ordenador", true); return; }
  for (const f of files) {
    if (f.size > MAX_BYTES) { say(`«${f.name}» es demasiado grande (máximo 20 MB)`, true); continue; }
    void companion.attach(f, f.name || "Imagen pegada").catch((e) => say(`«${f.name || "Imagen pegada"}»: ${(e as Error).message}`, true));
  }
}
/** Manejadores para soltar archivos sobre una zona. */
export const dropTarget = (say: Say, enabled = true) => ({
  onDragOver: (e: DragEvent) => { if (enabled && e.dataTransfer?.types.includes("Files")) e.preventDefault(); },
  onDrop: (e: DragEvent) => { if (enabled && e.dataTransfer?.files.length) { e.preventDefault(); attachFiles(e.dataTransfer.files, say); } },
});

/** Selector de permisos de Kio: cuánto pregunta antes de cambiar algo. */
export function KioPermissionsPicker({ value, disabled = false, say, onSet }: { value?: KioPermissions; disabled?: boolean; say: Say; onSet(mode: KioPermissions): Promise<void> }) {
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  if (!isPermissions(value)) return null;
  const current = KIO_PERMISSION_TEXT[value];
  const pick = async (mode: KioPermissions) => {
    if (saving || disabled) return;
    if (mode === value) { setOpen(false); return; }
    if (mode === "full" && !(await askConfirm({ ...KIO_FULL_CONFIRM, danger: true }))) return;
    setSaving(true);
    try {
      await onSet(mode);
      setOpen(false);
    } catch (e) {
      say((e as Error).message, true);
    } finally {
      setSaving(false);
    }
  };
  return (
    <>
      <button ref={button} type="button" class="kio-model kio-perms-btn" disabled={disabled || saving} aria-label={`Permisos de Kio: ${current.label}`} aria-haspopup="dialog" aria-expanded={open} title={`Permisos de Kio: ${current.label} — ${current.detail}`} onClick={() => setOpen(!open)}>
        <span>{current.label}</span> ▾
      </button>
      {open && (
        <Popover anchor={button.current} label="Permisos de Kio" onClose={() => setOpen(false)}>
          <div class="pop-list kio-perms">
            {KIO_PERMISSIONS.map((mode) => {
              const item = KIO_PERMISSION_TEXT[mode];
              const on = mode === value;
              return (
                <button key={mode} type="button" class="pop-item kio-perm" aria-pressed={on} disabled={disabled || saving} onClick={() => void pick(mode)}>
                  <span aria-hidden="true">{on ? "✓" : ""}</span>
                  <span><b>{item.label}</b><small>{item.detail}</small></span>
                </button>
              );
            })}
          </div>
        </Popover>
      )}
    </>
  );
}

/** El pie del chat: adjuntos, cuadro que crece, modelo, contexto y enviar. */
export function KioComposer({ s, enabled, say, onSend, value, onValue, focusKey, autoFocus = true }: { s: CompanionState; enabled: boolean; say: Say; onSend(text: string): void; value: string; onValue(v: string): void; focusKey?: unknown; autoFocus?: boolean }) {
  const [picking, setPicking] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null);
  const file = useRef<HTMLInputElement>(null);
  const attach = !isMobile();
  const busy = s.agent.busy || s.sending;
  const reading = s.pending.some((f) => !f.ref);
  const can = enabled && !busy && !reading && (!!value.trim() || s.pending.length > 0);
  useEffect(() => { if (enabled && autoFocus) input.current?.focus(); }, [enabled, focusKey, autoFocus]);
  useLayoutEffect(() => { const t = input.current; if (t) { t.style.height = "auto"; t.style.height = `${Math.min(140, t.scrollHeight)}px`; } }, [value]);
  const send = () => { if (can) { companion.listening(false); onSend(value); } };
  const usage = s.usage ?? s.msgs.findLast((m) => m.role === "assistant")?.usage ?? null;
  const model = s.engine?.model;
  return (
    <form class="kio-write" onSubmit={(e) => { e.preventDefault(); send(); }}>
      {picking && <ModelPicker say={say} onClose={() => { setPicking(false); input.current?.focus(); }} />}
      {s.pending.length > 0 && (
        <div class="kio-files">
          {s.pending.map((f) => <span key={f.id} class="kio-file" data-reading={!f.ref}>{f.name}<button type="button" aria-label={`Quitar ${f.name}`} onClick={() => companion.detach(f.id)}>×</button></span>)}
        </div>
      )}
      <textarea ref={input} rows={1} value={value} disabled={!enabled} aria-label="Mensaje para Kio" placeholder={enabled ? "Escribe a Kio…" : "Acepta el aviso para empezar"}
        onInput={(e) => { onValue(e.currentTarget.value); companion.listening(e.currentTarget.value.trim() !== ""); }}
        onBlur={() => companion.listening(false)}
        onPaste={(e) => { const files = [...(e.clipboardData?.files ?? [])]; if (files.length) { e.preventDefault(); attachFiles(files, say); } }}
        onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); } }} />
      <div class="kio-tools">
        {attach && <>
          <button type="button" class="kio-icon" disabled={!enabled} title="Pasar un archivo: texto, PDF o imagen (también puedes pegarlo o arrastrarlo)" aria-label="Adjuntar un archivo" onClick={() => file.current?.click()}>＋</button>
          <input ref={file} type="file" multiple hidden onChange={(e) => { attachFiles(e.currentTarget.files ?? [], say); e.currentTarget.value = ""; }} />
        </>}
        <KioPermissionsPicker value={s.companion.permissions} disabled={busy} say={say} onSet={(mode) => companion.setPermissions(mode)} />
        <button type="button" class="kio-model" disabled={!isAdmin()} aria-expanded={picking} title={!s.engine ? undefined : s.engine.local ? "El modelo corre en tus equipos: tus notas no salen de ellos" : "Modelo remoto: el texto de las notas que lea se envía a su proveedor"} onClick={() => setPicking(!picking)}>
          {s.engine && !s.engine.local && <span aria-label="remoto">☁</span>}<span>{model ? model.split("/").pop() : "Elegir modelo"}</span> ▾
        </button>
        <span class="grow" />
        <ContextRing usage={usage} />
        {s.agent.busy
          ? <button type="button" class="kio-send stop" title="Detener" aria-label="Detener" onClick={() => void companion.cancel()}>■</button>
          : <button type="submit" class="kio-send" title="Enviar (Enter)" aria-label="Enviar" disabled={!can}>↑</button>}
      </div>
    </form>
  );
}
