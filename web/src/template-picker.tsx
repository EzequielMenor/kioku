// Selector de plantilla al crear una nota (D-30). Solo aparece si hay plantillas activas y visibles; se abre con
// teclado: título, flechas para moverse por la lista, Enter para crear (o Escape para cancelar).
import { useEffect, useRef, useState } from "preact/hooks";
import type { TemplatesInfo } from "./types.ts";
import { UNTITLED } from "./notes-model.ts";
import { isMobile } from "./role.ts";

export interface TemplatePickerProps {
  info: TemplatesInfo;
  folder?: string;
  onClose(): void;
  onPick(title: string, template?: string): Promise<void>;
}

export function TemplatePicker({ info, onClose, onPick }: TemplatePickerProps) {
  const [title, setTitle] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const titleRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const boxRef = useRef<HTMLFormElement>(null);
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    titleRef.current?.focus();
    return () => { if (opener?.isConnected) opener.focus(); };
  }, []);
  const options: { key: string; label: string; template: string | null; detail?: string }[] = [
    { key: "__blank", label: "En blanco", template: null, detail: "Sin plantilla" },
    ...info.templates.map((t) => ({ key: t.path, label: t.name, template: t.path, detail: t.relative !== `${t.name}.md` ? t.relative : undefined })),
  ];
  const submit = async (template: string | null = selected) => {
    if (busy) return;
    setBusy(true);
    setErr(null);
    try { await onPick(title.trim() || UNTITLED, template ?? undefined); }
    catch (e) { setErr(e instanceof Error ? e.message : String(e)); setBusy(false); }
  };
  const move = (from: EventTarget | null, dir: 1 | -1) => {
    const buttons = [...(listRef.current?.querySelectorAll<HTMLButtonElement>("button.template-option") ?? [])];
    if (!buttons.length) return;
    const idx = buttons.indexOf(from as HTMLButtonElement);
    const next = idx < 0 ? (dir > 0 ? 0 : buttons.length - 1) : (idx + dir + buttons.length) % buttons.length;
    buttons[next]!.focus();
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); if (!busy) onClose(); return; }
    if (e.key === "Tab") {
      const els = [...(boxRef.current?.querySelectorAll<HTMLElement>("input:not([disabled]), button:not([disabled]), a[href]") ?? [])];
      const edge = e.shiftKey ? els[0] : els[els.length - 1];
      if (els.length && (document.activeElement === edge || !boxRef.current?.contains(document.activeElement))) { e.preventDefault(); (e.shiftKey ? els[els.length - 1] : els[0])!.focus(); }
      return;
    }
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      const target = e.target as HTMLElement;
      if (target === titleRef.current || target.closest(".template-list")) {
        e.preventDefault();
        move(target.closest("button.template-option") ?? null, e.key === "ArrowDown" ? 1 : -1);
      }
    }
  };
  return (
    <div class="scrim" onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) onClose(); }} onKeyDown={onKeyDown}>
      <form ref={boxRef} class="modal dialog template-picker" role="dialog" aria-modal="true" aria-label="Nueva nota" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        <h2>Nueva nota</h2>
        <label class="field-lbl">Título
          <input ref={titleRef} value={title} maxLength={200} placeholder="Sin título (o escribe el título)" disabled={busy}
            onInput={(e) => setTitle(e.currentTarget.value)} />
        </label>
        <div class="field-lbl">Plantilla
          <div ref={listRef} class="template-list" role="group" aria-label="Plantilla para la nota">
            {options.map((o) => (
              <button key={o.key} type="button" class={`template-option ${selected === o.template ? "on" : ""}`} disabled={busy}
                aria-pressed={selected === o.template}
                onFocus={() => setSelected(o.template)}
                onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); void submit(o.template); } }}
                onClick={() => void submit(o.template)}>
                <span>{o.label}</span>
                {o.detail && <span class="muted small">{o.detail}</span>}
              </button>
            ))}
          </div>
        </div>
        {info.templates.some((t) => t.name) && !isMobile() && (
          <p class="muted small">Las plantillas se editan en <a href="#/ajustes/plantillas" onClick={() => !busy && onClose()}>Ajustes · Plantillas</a>.</p>
        )}
        {err && <div class="banner warn" role="alert">{err}</div>}
        <div class="row end">
          <button type="button" disabled={busy} onClick={onClose}>Cancelar</button>
          <button type="submit" class="primary" disabled={busy}>{busy ? "Creando…" : "Crear nota"}</button>
        </div>
      </form>
    </div>
  );
}
