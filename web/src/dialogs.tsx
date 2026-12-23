// Diálogos propios: sustituyen a confirm()/prompt() del navegador. Son <dialog> modales (top layer) para quedar por
// encima de otros modales como «Editar tarea»; Esc cancela, Enter acepta y el foco queda atrapado.
import { render, type ComponentChildren } from "preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { useOffline } from "./offline/runtime.ts";
import { isMobile } from "./role.ts";
import {
  captureConvertMessage, captureConvertTitleError, convertCapture, newConvertOpId,
  type CaptureConvertDone, type CaptureConvertKind,
} from "./capture-convert.ts";

function mount<T>(view: (done: (v: T) => void) => ComponentChildren): Promise<T> {
  return new Promise((resolve) => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const before = document.activeElement as HTMLElement | null;
    const done = (v: T) => { render(null, host); host.remove(); before?.focus?.(); resolve(v); };
    render(<>{view(done)}</>, host);
  });
}

function Shell({ title, onCancel, children }: { title: string; onCancel(): void; children: ComponentChildren }) {
  const box = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    if (!el.open) el.showModal();
    return () => { if (el.open) el.close(); };
  }, []);
  const onKey = (e: KeyboardEvent) => {
    e.stopPropagation(); // los atajos globales de la app no deben dispararse detrás del diálogo
    if (e.key === "Escape") { e.preventDefault(); onCancel(); return; }
    if (e.key !== "Tab" || !box.current) return;
    const els = [...box.current.querySelectorAll<HTMLElement>("button, input, textarea, select, a[href]")].filter((x) => !x.hasAttribute("disabled"));
    if (!els.length) return;
    const first = els[0];
    const last = els[els.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  };
  const onMouseDown = (e: MouseEvent) => {
    const el = box.current;
    if (!el || e.target !== el) return; // solo el velo (fuera de la caja del diálogo) cancela
    const r = el.getBoundingClientRect();
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) onCancel();
  };
  return (
    <dialog ref={box} class="modal dialog" role="alertdialog" aria-modal="true" aria-label={title}
      onCancel={(e) => { e.preventDefault(); e.stopPropagation(); onCancel(); }} onMouseDown={onMouseDown} onKeyDown={onKey}>
      <h2>{title}</h2>
      {children}
    </dialog>
  );
}

export function askConfirm(o: { title: string; body?: string; confirm: string; danger?: boolean }): Promise<boolean> {
  return mount<boolean>((done) => <ConfirmDialog {...o} done={done} />);
}

function ConfirmDialog({ title, body, confirm, danger, done }: { title: string; body?: string; confirm: string; danger?: boolean; done(v: boolean): void }) {
  const ok = useRef<HTMLButtonElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  // En acciones peligrosas el foco empieza en «Cancelar»: un Enter distraído no destruye nada.
  useEffect(() => { (danger ? cancel : ok).current?.focus(); }, []);
  return (
    <Shell title={title} onCancel={() => done(false)}>
      {body && <p class="muted">{body}</p>}
      <div class="row end">
        <button ref={cancel} onClick={() => done(false)}>Cancelar</button>
        <button ref={ok} class={danger ? "danger-solid" : "primary"} onClick={() => done(true)}>{confirm}</button>
      </div>
    </Shell>
  );
}

/** Elección entre varias salidas: «Cancelar» (también Esc y el velo) devuelve null y aborta; el foco empieza en «Cancelar». */
export function askChoice<T extends string>(o: { title: string; body?: string; choices: { value: T; label: string; danger?: boolean }[] }): Promise<T | null> {
  return mount<T | null>((done) => <ChoiceDialog {...o} done={done} />);
}

function ChoiceDialog<T extends string>({ title, body, choices, done }: { title: string; body?: string; choices: { value: T; label: string; danger?: boolean }[]; done(v: T | null): void }) {
  const cancel = useRef<HTMLButtonElement>(null);
  useEffect(() => cancel.current?.focus(), []);
  return (
    <Shell title={title} onCancel={() => done(null)}>
      {body && <p class="muted">{body}</p>}
      <div class="row end">
        <button ref={cancel} onClick={() => done(null)}>Cancelar</button>
        {choices.map((c) => <button key={c.value} class={c.danger ? "danger-solid" : "primary"} onClick={() => done(c.value)}>{c.label}</button>)}
      </div>
    </Shell>
  );
}

export function askText(o: { title: string; placeholder?: string; confirm: string }): Promise<string | null> {
  return mount<string | null>((done) => <TextDialog {...o} done={done} />);
}

/** Convierte una captura de la Bandeja: título editable, tipo tarea o nota, foco inicial y Escape. */
export function askCaptureConvert(o: { path: string; title: string; hash?: string }): Promise<CaptureConvertDone | null> {
  return mount<CaptureConvertDone | null>((done) => <CaptureConvertDialog {...o} done={done} />);
}

function CaptureConvertDialog({ path, title: initialTitle, hash, done }: {
  path: string; title: string; hash?: string; done(v: CaptureConvertDone | null): void;
}) {
  const [title, setTitle] = useState(initialTitle);
  const [kind, setKind] = useState<CaptureConvertKind>("task");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const attempt = useRef<{ key: string; id: string } | null>(null);
  const mobile = isMobile();
  const offlineState = useOffline();
  const offline = mobile && !(offlineState.online && (typeof navigator === "undefined" || navigator.onLine !== false));
  const problem = captureConvertTitleError(title);

  useEffect(() => { input.current?.focus(); input.current?.select(); }, []);

  const cancel = () => { if (!sending) done(null); };
  const submit = async (e: Event) => {
    e.preventDefault();
    if (sending || offline) return;
    if (problem) { setError(problem); input.current?.focus(); return; }
    const clean = title.trim();
    const key = [path, kind, clean, hash ?? ""].join("\u0000");
    // Mismo intento (mismos datos) reutiliza el opId: si se perdió la respuesta, el reintento no duplica la conversión.
    if (!attempt.current || attempt.current.key !== key) attempt.current = { key, id: newConvertOpId() };
    setSending(true);
    setError("");
    try {
      const res = await convertCapture({ path, kind, title: clean, hash, opId: attempt.current.id });
      done({ ...res, kind, title: clean });
    } catch (err) {
      setError(captureConvertMessage(err));
      setSending(false);
    }
  };

  return (
    <Shell title="Convertir captura" onCancel={cancel}>
      <form class="capture-convert-form" onSubmit={(e) => void submit(e)}>
        <label class="field-lbl">Título
          <input ref={input} value={title} disabled={sending} onInput={(e) => setTitle(e.currentTarget.value)} />
        </label>
        {problem && !error && <p class="muted small bad-text" role="note">{problem}</p>}
        <div class="field-lbl">Tipo
          <div class="seg" role="radiogroup" aria-label="Convertir en">
            {(["task", "note"] as const).map((k) => (
              <button key={k} type="button" role="radio" aria-checked={kind === k} class={kind === k ? "on" : ""} disabled={sending} onClick={() => setKind(k)}>
                {k === "task" ? "Tarea" : "Nota"}
              </button>
            ))}
          </div>
        </div>
        <p class="muted small">
          {kind === "task" ? "Se moverá a Tareas como una tarea por hacer." : "Se moverá a Notas como una nota."} La captura original no se duplica; si falla, sigue en Bandeja.
        </p>
        {offline && (
          <p class="banner warn" role="status">Sin conexión: para convertir la captura hace falta el portátil. La captura sigue en Bandeja y no se guarda para después.</p>
        )}
        {error && <p class="banner warn" role="alert">{error}</p>}
        <div class="row end">
          <button type="button" disabled={sending} onClick={cancel}>Cancelar</button>
          <button type="submit" class="primary" disabled={sending || offline || !!problem}>{sending ? "Convirtiendo…" : "Convertir"}</button>
        </div>
      </form>
    </Shell>
  );
}

function TextDialog({ title, placeholder, confirm, done }: { title: string; placeholder?: string; confirm: string; done(v: string | null): void }) {
  const [v, setV] = useState("");
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.focus(), []);
  const submit = () => { if (v.trim()) done(v.trim()); };
  return (
    <Shell title={title} onCancel={() => done(null)}>
      <input ref={input} class="wide-input" value={v} placeholder={placeholder} onInput={(e) => setV((e.target as HTMLInputElement).value)}
        onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); submit(); } }} />
      <div class="row end">
        <button onClick={() => done(null)}>Cancelar</button>
        <button class="primary" disabled={!v.trim()} onClick={submit}>{confirm}</button>
      </div>
    </Shell>
  );
}
