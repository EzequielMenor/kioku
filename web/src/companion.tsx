// Kioku Companion dentro de Kioku: el personaje (Kio) flotando en una esquina y un panel compacto para hablarle.
// Es una vista más del mismo agente: conversación, estado y ajustes vienen del daemon (companion-store), así que
// lo que se haga aquí aparece igual en la página Asistente y en el compañero de escritorio.
import { ChatText, KioChoices } from "./chat-text.tsx";
import { useEffect, useRef, useState } from "preact/hooks";
import { api, lsGet, lsSet, onChange, uploadAttachment } from "./api.ts";
import { CHARACTER_NAME, createFace, themePalette, type Face, type FaceState } from "./companion-face.ts";
import { createCompanionStore, faceState, viewContext, type CompanionEvent, type CompanionState } from "./companion-store.ts";
import { askConfirm } from "./dialogs.tsx";
import { OpView } from "./proposal-ops.tsx";
import { UndoJobButton } from "./kio-job.tsx";
import { changesSummary } from "./kio-trace.ts";
import { AttachmentTags, KioComposer, LiveSteps, MessageTrace, Sources, dropTarget } from "./kio-parts.tsx";
import type { CompanionMode, MessageView, Proposal, UndoRecord } from "./types.ts";
import { undoneText } from "./series.ts";
import { DEFAULT_KIO_APPEARANCE, DEFAULT_KIO_SIZE, kioSizePx, type KioAppearance } from "../../src/assistant/kio-appearance.ts";
import "./companion.css";

export const companion = createCompanionStore({ api, upload: uploadAttachment, onEvent: (cb) => onChange((e) => cb(e as CompanionEvent)) });

/** Estado compartido del compañero. `enabled`: solo el escritorio conecta (el móvil tiene su propia conversación privada). */
export function useCompanion(enabled = true): CompanionState {
  const [s, set] = useState(companion.getState());
  useEffect(() => {
    if (!enabled) return;
    companion.start();
    set(companion.getState());
    return companion.subscribe(set);
  }, [enabled]);
  return s;
}

const STATE_TEXT: Record<FaceState, string> = {
  idle: "Listo", listening: "Te escucho", thinking: "Pensando…", responding: "Respondiendo…",
  awaiting_confirmation: "Espera tu decisión", success: "Hecho", error: "Algo falló", quiet: "En concentración",
};

/** Forma y color del bot de pelo según los ajustes (compartidos o locales). */
export const furOf = (o: { furShape?: string; furColor?: string }) => ({ shape: o.furShape, color: o.furColor });

/** Espera al hueco libre del navegador tras `load`; devuelve una función para cancelar la espera. */
const FUR_IDLE_TIMEOUT_MS = 1000;
function scheduleIdle(run: () => void): () => void {
  const ric = typeof window !== "undefined" ? window.requestIdleCallback : undefined;
  if (typeof ric === "function" && typeof window.cancelIdleCallback === "function") {
    const id = ric.call(window, run, { timeout: FUR_IDLE_TIMEOUT_MS });
    return () => window.cancelIdleCallback(id);
  }
  const id = window.setTimeout(run, 0);
  return () => window.clearTimeout(id);
}

/** El personaje. Se anima solo mientras está a la vista y respeta «reducir movimiento». */
const DOZE_MS = 45_000;

/** `watches`: sigue el cursor y se duerme (el Kio flotante; los de las cabeceras, no). */
export function KioFace({ state, size, activity = null, watches = false, appearance = DEFAULT_KIO_APPEARANCE, animation = true, preview = false, fur }: {
  state: FaceState; size: number; activity?: string | null; watches?: boolean; appearance?: KioAppearance; animation?: boolean; preview?: boolean;
  /** Forma y color del bot de pelo (el Clásico); los demás diseños lo ignoran. */
  fur?: { shape?: string; color?: string };
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const face = useRef<Face | null>(null);
  const [asleep, setAsleep] = useState(false);
  const furShape = fur?.shape, furColor = fur?.color;
  const pose = useRef({ state, activity });
  pose.current = { state, activity: asleep && state === "idle" ? "doze" : activity };
  useEffect(() => {
    const preference = matchMedia("(prefers-reduced-motion: reduce)");
    let furCancel = () => {};
    let furClosed = false;
    const scheduleFur = () => {
      furCancel();
      if (preview || furClosed) return;
      let cancelled = false;
      let cancelCurrent = () => {};
      const arm = () => {
        if (cancelled) return;
        cancelCurrent = scheduleIdle(() => {
          if (cancelled) return;
          cancelled = true;
          cancelCurrent = () => {};
          face.current?.startFur();
        });
      };
      if (document.readyState === "complete") {
        arm();
      } else {
        const onLoad = () => {
          cancelCurrent = () => {};
          arm();
        };
        addEventListener("load", onLoad, { once: true });
        cancelCurrent = () => removeEventListener("load", onLoad);
      }
      furCancel = () => { cancelled = true; cancelCurrent(); furCancel = () => {}; };
    };
    const reset = () => {
      face.current?.stop();
      const f = createFace(ref.current!, { palette: themePalette, reducedMotion: !animation || preference.matches, appearance, preview, deferFur: !preview, fur: { shape: furShape, color: furColor } });
      face.current = f;
      f.set(pose.current.state, pose.current.activity);
      if (!document.hidden) f.start();
      scheduleFur();
    };
    reset();
    const vis = () => (document.hidden ? face.current?.stop() : face.current?.start());
    document.addEventListener("visibilitychange", vis);
    preference.addEventListener("change", reset);
    return () => {
      furClosed = true;
      furCancel();
      document.removeEventListener("visibilitychange", vis);
      preference.removeEventListener("change", reset);
      face.current?.stop();
    };
  }, [appearance, animation, preview, furShape, furColor]);
  // Dormido tras un rato sin que nadie le haga caso; cualquier cosa cerca o un cambio de estado lo despierta.
  useEffect(() => { face.current?.set(pose.current.state, pose.current.activity); }, [state, activity, asleep]);
  useEffect(() => { face.current?.draw(); }, [size]);
  useEffect(() => {
    if (!watches) return;
    let timer = 0;
    const stir = () => { setAsleep(false); clearTimeout(timer); timer = window.setTimeout(() => setAsleep(true), DOZE_MS); };
    const toward = (x: number, y: number, keen: number) => {
      const r = ref.current!.getBoundingClientRect(), dx = x - (r.left + r.width / 2), dy = y - (r.top + r.height / 2), d = Math.hypot(dx, dy), n = Math.max(size * 1.2, d);
      return { d, go: () => face.current?.look([dx / n, dy / n], keen) };
    };
    const move = (e: PointerEvent) => {
      // Mientras escribes a Kio, mira el cuadro; si no, el cursor cuando anda cerca.
      const box = document.activeElement?.closest?.(".kio-panel textarea") as HTMLTextAreaElement | null;
      if (box?.value) return;
      const t = toward(e.clientX, e.clientY, 0);
      const over = t.d < size * 0.55;
      if (over) stir();
      if (t.d < size * 5) toward(e.clientX, e.clientY, over ? 0.6 : 0).go(); else face.current?.look(null);
    };
    const type = (e: Event) => {
      const box = (e.target as HTMLElement).closest?.(".kio-panel textarea");
      if (!box) return;
      stir();
      const r = box.getBoundingClientRect();
      toward(r.left + r.width / 2, r.top + r.height / 2, 0).go();
    };
    stir();
    addEventListener("pointermove", move, { passive: true });
    addEventListener("input", type, { passive: true });
    return () => { clearTimeout(timer); removeEventListener("pointermove", move); removeEventListener("input", type); };
  }, [watches, size, state]);
  return <canvas ref={ref} class="kio-face" style={{ width: `${size}px`, height: `${size}px` }} data-state={state}
    data-activity={pose.current.activity ?? ""} data-appearance={appearance} data-animation={animation} aria-hidden="true"
    onPointerMove={preview ? (e) => {
      const r = e.currentTarget.getBoundingClientRect();
      face.current?.look([2 * (e.clientX - r.left) / r.width - 1, 2 * (e.clientY - r.top) / r.height - 1], 0.6);
    } : undefined}
    onPointerLeave={preview ? () => face.current?.look(null) : undefined} />;
}

/** Avisa al daemon de si Kioku está en primer plano: con Kioku delante manda este personaje y el de escritorio se retira. */
function usePresence(enabled: boolean) {
  useEffect(() => {
    if (!enabled) return;
    const id = Math.random().toString(36).slice(2, 10);
    const focused = () => !document.hidden && document.hasFocus();
    const report = () => companion.presence(id, focused());
    report();
    const beat = setInterval(() => { if (focused()) report(); }, 10_000);
    addEventListener("focus", report);
    addEventListener("blur", report);
    document.addEventListener("visibilitychange", report);
    addEventListener("pagehide", () => companion.presence(id, false));
    return () => { clearInterval(beat); removeEventListener("focus", report); removeEventListener("blur", report); document.removeEventListener("visibilitychange", report); companion.presence(id, false); };
  }, [enabled]);
}

const MODE_LABEL: Record<CompanionMode, string> = { active: "visible", focus: "concentración", hidden: "oculto" };
const NEXT_MODE: Record<CompanionMode, CompanionMode> = { active: "focus", focus: "hidden", hidden: "active" };

/** Botón de la barra lateral: muestra el modo del compañero y lo cambia (también lo recupera cuando está oculto). */
export function CompanionModeButton() {
  const s = useCompanion();
  if (!s.ready) return null;
  const mode = s.companion.mode;
  return (
    <button class="side-btn subtle" title="Visible · Concentración (mínimo y en silencio) · Oculto" onClick={() => void companion.setMode(NEXT_MODE[mode])}>
      {CHARACTER_NAME}: {MODE_LABEL[mode]}
    </button>
  );
}

type Say = (text: string, error?: boolean) => void;

export function Companion({ route, go, say }: { route: string; go(r: string): void; say: Say }) {
  const s = useCompanion();
  usePresence(s.ready);
  const [open, setOpenRaw] = useState(lsGet("companion.open") === "1");
  const setOpen = (v: boolean) => { setOpenRaw(v); lsSet("companion.open", v ? "1" : "0"); };
  const opener = useRef<HTMLElement | null>(null);
  const focusPending = useRef(false);
  /** Abre o cierra el panel recordando dónde estaba el foco para devolvérselo al cerrar. */
  const showPanel = (next: boolean) => {
    if (next) {
      const active = document.activeElement;
      opener.current = active instanceof HTMLElement && active !== document.body && !active.closest(".kio-panel") ? active : null;
      focusPending.current = true;
    }
    setOpen(next);
    if (!next) {
      focusPending.current = false;
      const target = opener.current;
      opener.current = null;
      window.setTimeout(() => {
        const back = target?.isConnected && !target.closest(".kio-panel") ? target : document.querySelector<HTMLElement>(".kio-button");
        back?.focus();
      }, 0);
    }
  };
  const onAssistantPage = route.split("/").filter(Boolean)[0] === "asistente";

  // «.» abre o cierra el panel cuando no se está escribiendo.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "." || e.ctrlKey || e.metaKey || e.altKey) return;
      if ((e.target as HTMLElement).closest("input, textarea, select, .cm-editor, [contenteditable]")) return;
      if (document.querySelector(".scrim")) return;
      e.preventDefault();
      showPanel(!(lsGet("companion.open") === "1"));
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, []);

  // Esc cierra el panel cuando el foco está dentro del panel o en body; si está en otro control, ese control decide.
  useEffect(() => {
    if (!open) return;
    const onEsc = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      if (document.querySelector(".scrim, dialog[open]")) return;
      const panel = document.querySelector(".kio-panel");
      const active = document.activeElement;
      const inPanel = !!panel && !!active && active !== document.body && panel.contains(active);
      if (!inPanel && active !== document.body) return;
      e.preventDefault();
      showPanel(false);
    };
    addEventListener("keydown", onEsc);
    return () => removeEventListener("keydown", onEsc);
  }, [open]);

  if (!s.ready || s.companion.mode === "hidden" || onAssistantPage) return null;
  const quiet = s.companion.quiet;
  // Un archivo soltado encima de Kio: se le pasa y se abre el chat.
  const drop = dropTarget(say, lsGet("assistant.privacy.v2") === "1");
  const dropKio = { onDragOver: drop.onDragOver, onDrop: (e: DragEvent) => { drop.onDrop(e); showPanel(true); } };
  const fs = faceState(s.agent, quiet);
  const label = s.agent.label ?? STATE_TEXT[fs];
  const px = kioSizePx(s.companion.size);
  const faceSize = open ? px.floatingOpen : quiet ? px.floatingQuiet : px.floating;
  // Sin el panel abierto, solo asoma un aviso corto cuando hay algo que atender; en concentración, ni eso.
  const peek = !open && !quiet && (fs === "awaiting_confirmation" || fs === "error" || fs === "thinking" || fs === "responding");

  return (
    <div class={`kio ${open ? "open" : ""} ${quiet ? "quiet" : ""}`} data-state={fs} data-kio-size={s.companion.size ?? DEFAULT_KIO_SIZE} style={{ "--kio-size": `${faceSize}px` } as Record<string, string>}>
      {open && <CompanionPanel s={s} route={route} go={go} say={say} onClose={() => showPanel(false)} focusOnOpen={focusPending.current} onFocusConsumed={() => { focusPending.current = false; }} />}
      {peek && <button class="kio-peek" onClick={() => showPanel(true)}>{label}</button>}
      <button class="kio-button" aria-label={`${CHARACTER_NAME}, tu compañero: ${label}. ${open ? "Cerrar" : "Abrir"} el panel`} aria-expanded={open} {...dropKio} title={`${CHARACTER_NAME} · ${label}  (.)`} onClick={() => showPanel(!open)}>
        <KioFace state={fs} size={faceSize} activity={s.agent.activity}
          appearance={s.companion.appearance} animation={s.companion.animation} fur={furOf(s.companion)} watches />
      </button>
    </div>
  );
}

function CompanionPanel({ s, route, go, say, onClose, focusOnOpen, onFocusConsumed }: { s: CompanionState; route: string; go(r: string): void; say: Say; onClose(): void; focusOnOpen: boolean; onFocusConsumed(): void }) {
  const [text, setText] = useState("");
  const [ack, setAck] = useState(lsGet("assistant.privacy.v2") === "1");
  const [engaged, setEngaged] = useState(false);
  const [status, setStatus] = useState<{ ok: boolean; reason?: string } | null>(null);
  const bottom = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLElement>(null);
  const focusOnMount = useRef(focusOnOpen).current;
  const ctx = viewContext(route);
  const busy = s.agent.busy || s.sending;
  const fs = faceState(s.agent, false);

  // Al abrir el panel la persona (no cuando solo se recuerda abierto), el foco entra en su primer control útil.
  useEffect(() => {
    if (!focusOnMount) return;
    const el = panel.current;
    if (!el) return;
    const target = el.querySelector<HTMLElement>("[data-autofocus]") ?? el.querySelector<HTMLElement>("textarea:not(:disabled)") ?? el.querySelector<HTMLElement>("button:not(:disabled)");
    target?.focus();
    onFocusConsumed();
  }, []);
  useEffect(() => { bottom.current?.scrollIntoView({ block: "end" }); }, [s.msgs.length, s.streaming, s.steps.length]);
  useEffect(() => { api<{ ok: boolean; reason?: string }>("GET", "/api/assistant/status").then(setStatus, () => setStatus(null)); }, [s.engine?.model, s.problem]);

  const send = (m: string) => {
    setText("");
    void companion.send(m, { route: ctx.route, path: ctx.path });
  };
  const engine = s.engine;

  return (
    <section ref={panel} class="kio-panel" role="dialog" aria-label={`Conversación con ${CHARACTER_NAME}`} onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); onClose(); } }} {...dropTarget(say, ack)}>
      <header class="kio-head">
        <div class="kio-title">
          <strong>{CHARACTER_NAME}</strong>
          <span class="kio-status" role="status">{s.agent.label ?? STATE_TEXT[fs]}</span>
        </div>
        <span class="grow" />
        <button class="kio-icon" title="Nueva conversación" aria-label="Nueva conversación" disabled={busy} onClick={() => void companion.newConversation()}>＋</button>
        <details class="kio-menu" onClick={(e) => { if ((e.target as HTMLElement).closest("button")) e.currentTarget.open = false; }} onFocusOut={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) e.currentTarget.open = false; }}>
          <summary class="kio-icon" title="Más opciones" aria-label="Más opciones">⋯</summary>
          <div>
            <button aria-pressed={s.companion.mode === "focus"} onClick={() => void companion.setMode(s.companion.mode === "focus" ? "active" : "focus")}>{s.companion.mode === "focus" ? "Salir de concentración" : "Modo concentración"}</button>
            <button onClick={() => { onClose(); go("/asistente"); }}>Abrir la conversación completa</button>
            <button onClick={() => { onClose(); go("/asistente/memoria"); }}>Lo que sabe de ti</button>
            <button onClick={() => { say(`${CHARACTER_NAME} se oculta. Recupéralo en la barra lateral.`); void companion.setMode("hidden"); }}>Ocultar a Kio</button>
          </div>
        </details>
        <button class="kio-icon" title="Cerrar (Esc)" aria-label="Cerrar el panel" onClick={onClose}>×</button>
      </header>

      <div class="kio-body" aria-live="polite">
        {status && !status.ok && <div class="notice bad">El asistente no está disponible: {status.reason}</div>}
        {!ack && (
          <div class="kio-ack">
            <p>Para responder, {CHARACTER_NAME} <b>lee las notas que necesita</b> y envía ese texto a tu modelo{engine?.model ? <> ({engine.model}, {engine.local ? "en tus equipos" : "remoto"})</> : null}. Puede buscar en internet: siempre ves qué busca. Lo que cambia se puede <b>deshacer</b>, y <b>borrar</b> te lo pregunta antes.</p>
            <button class="primary" data-autofocus onClick={() => { lsSet("assistant.privacy.v2", "1"); setAck(true); setEngaged(true); }}>Entendido</button>
          </div>
        )}
        {ack && s.msgs.length === 0 && !busy && (
          <div class="kio-empty">
            {["¿Qué hago hoy?", ctx.path ? `Resume «${ctx.label}»` : "Ordena lo que tengo sin organizar", "Busca en internet y guárdame una nota sobre…"].map((t) => (
              <button key={t} class="pill" onClick={() => (t.endsWith("…") ? setText(`${t.slice(0, -1)} `) : send(t))}>{t}</button>
            ))}
            <p class="muted small">Veo que estás en <b>{ctx.label}</b>. También puedes pegarme o arrastrarme archivos.</p>
          </div>
        )}
        {s.msgs.map((m) => <PanelMessage key={m.id} m={m} say={say} busy={busy} onChoose={(t) => void send(t)} />)}
        {busy && <div class="kio-live-job"><LiveSteps s={s} />{s.streaming && <ChatText text={`${s.streaming} ▍`} markdown />}</div>}
        {s.problem && <div class="notice bad" role="alert">{s.problem} <button class="mini" onClick={() => companion.dismissProblem()}>Vale</button></div>}
        <div ref={bottom} />
      </div>

      <KioComposer s={s} enabled={ack} say={say} onSend={send} value={text} onValue={setText} focusKey={s.conversation + (text === "")} autoFocus={focusOnMount || engaged} />
    </section>
  );
}

function PanelMessage({ m, say, busy, onChoose }: { m: MessageView; say: Say; busy: boolean; onChoose(text: string): void }) {
  return (
    <div class={`bubble ${m.role}${m.error ? " error" : ""}`}>
      {m.role !== "user" && <MessageTrace m={m} />}
      <ChatText text={m.text} markdown={m.role !== "user" && !m.error} />
      {m.role !== "user" && <KioChoices choices={m.choices} onPick={onChoose} disabled={busy} />}
      <AttachmentTags list={m.attachments} />
      <Sources steps={m.steps} />
      {!m.steps?.length && !!m.reads?.length && <div class="kio-reads muted small">Leyó {m.reads.length} {m.reads.length === 1 ? "nota" : "notas"}: {m.reads.slice(0, 3).map((p, i) => <span key={p}>{i > 0 && ", "}<a href={`#/nota/${encodeURI(p)}`}>{p.slice(p.lastIndexOf("/") + 1).replace(/\.md$/, "")}</a></span>)}{m.reads.length > 3 && "…"}</div>}
      {!!m.actions.length && (
        <details class="kio-changes">
          <summary>{changesSummary(m.actions)}</summary>
          {m.actions.map((a) => <PanelAction key={a.id} a={a} say={say} />)}
          {m.actions.length > 1 && <UndoJobButton actions={m.actions} say={say} onDone={() => companion.reload()} />}
        </details>
      )}
      {m.proposals.map((p) => <PanelProposal key={p.id} p={p} say={say} busy={busy} />)}
    </div>
  );
}

function PanelAction({ a, say }: { a: UndoRecord; say: Say }) {
  const [working, setWorking] = useState(false);
  const undo = async () => {
    setWorking(true);
    try { const r = await api("POST", "/api/assistant/undo", { id: a.id }); say(undoneText(r)); await companion.reload(); }
    catch (e) { say((e as Error).message, true); }
    finally { setWorking(false); }
  };
  return (
    <div class={`action${a.undone ? " undone" : ""}`}>
      <span>{a.summary}</span>
      <button class="mini" disabled={!!a.undone || working} onClick={() => void undo()}>{a.undone ? "Deshecho" : "Deshacer"}</button>
    </div>
  );
}

/** Confirmación de una propuesta: se ve qué cambiará y nada ocurre hasta pulsar Aplicar. */
function PanelProposal({ p, say, busy }: { p: Proposal; say: Say; busy: boolean }) {
  const [working, setWorking] = useState(false);
  const act = async (what: "apply" | "reject") => {
    const risky = p.ops.some((o) => o.op === "trash" || o.op === "move" || o.op === "update");
    if (what === "apply" && risky && !(await askConfirm({ title: "¿Aplicar esta propuesta?", body: `${p.title} · ${p.ops.length} ${p.ops.length === 1 ? "cambio" : "cambios"}. Lo borrado va a la papelera de Kioku.`, confirm: "Aplicar", danger: true }))) return;
    setWorking(true);
    try {
      const r = await api<Proposal>("POST", `/api/proposals/${p.id}/${what}`);
      if (r.status === "failed") say(r.error || "No se pudo aplicar la propuesta.", true);
      else say(what === "apply" ? "Propuesta aplicada." : "Propuesta descartada.");
      await companion.reload();
    } catch (e) { say((e as Error).message, true); }
    finally { setWorking(false); }
  };
  const done = p.status !== "pending";
  return (
    <div class={`kio-proposal ${done ? "done" : ""}`}>
      <div class="eyebrow">{done ? (p.status === "applied" ? "Aplicada" : p.status === "rejected" ? "Descartada" : "No se pudo aplicar") : "Necesita tu confirmación"}</div>
      <strong>{p.title}</strong>
      <p class="muted small">{p.rationale}</p>
      <details open={p.status === "pending"}><summary>{p.ops.length} {p.ops.length === 1 ? "cambio" : "cambios"}</summary>{p.ops.map((op, i) => <OpView key={i} op={op} />)}</details>
      {!done && <div class="row"><button class="primary" disabled={working || busy} onClick={() => void act("apply")}>Aplicar estos cambios</button><button disabled={working || busy} onClick={() => void act("reject")}>Descartar</button></div>}
    </div>
  );
}
