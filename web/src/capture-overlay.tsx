import { useEffect, useRef, useState } from "preact/hooks";
import { WorkspaceDialog } from "./workspace-dialog.tsx";
import { useOffline } from "./offline/runtime.ts";
import { isMobile } from "./role.ts";
import { isDemoMode } from "./demo/mode.ts";
import {
  acknowledgePrivacy, fetchAssistantEngine, privacyAcknowledged, privacyGate, sendNatural,
  type AssistantEngineInfo,
} from "./capture-flow.ts";
import "./capture.css";

/** Entrada única en lenguaje natural. En el escritorio se guarda y se cierra: Kio la atiende después y avisa. En el móvil responde aquí. */
export function CaptureOverlay({ onClose, say }: { onClose(): void; say(message: string): void }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [reply, setReply] = useState("");
  const [acked, setAcked] = useState(() => privacyAcknowledged());
  const [engine, setEngine] = useState<AssistantEngineInfo | null>(null);
  const [engineChecked, setEngineChecked] = useState(false);
  const [privacyBlocked, setPrivacyBlocked] = useState(false);
  const sending = useRef(false);
  const input = useRef<HTMLTextAreaElement>(null);
  // Móvil: el hilo se conserva entre turnos con el id del primero.
  const conversation = useRef<string | undefined>(undefined);
  const retryOp = useRef<{ text: string; opId: string } | null>(null);
  const mobile = isMobile();
  const offline = useOffline();
  const demo = isDemoMode();
  const isOnline = () => !mobile || (offline.online && (typeof navigator === "undefined" || navigator.onLine !== false));
  const offlineMobile = mobile && !(offline.online && (typeof navigator === "undefined" || navigator.onLine !== false));

  useEffect(() => {
    if (acked || demo || offlineMobile) return;
    let dead = false;
    void fetchAssistantEngine().then((info) => {
      if (dead) return;
      setEngine(info);
      setEngineChecked(true);
    });
    return () => { dead = true; };
  }, [acked, demo, offlineMobile]);

  const privacyNotice = !acked && (privacyBlocked || (engineChecked && privacyGate(engine)));

  const submit = async (e?: Event) => {
    e?.preventDefault();
    const value = text.trim();
    if (!value || sending.current) return;
    sending.current = true;
    setBusy(true);
    setError("");
    try {
      // Si el modelo es remoto hace falta el mismo consentimiento que en el Asistente, antes de enviar nada.
      const onlineNow = isOnline();
      if (!demo && !(mobile && !onlineNow) && !privacyAcknowledged() && engine?.local !== true) {
        let info = engine;
        if (!engineChecked) {
          info = await fetchAssistantEngine();
          setEngine(info);
          setEngineChecked(true);
        }
        if (privacyGate(info)) {
          setPrivacyBlocked(true);
          input.current?.focus();
          return;
        }
      }
      const previous = retryOp.current;
      const outcome = await sendNatural(value, {
        conversation: conversation.current,
        opId: previous?.text === value ? previous.opId : undefined,
        online: onlineNow,
      });
      if (outcome.kind === "assistant") {
        conversation.current = outcome.conversation ?? conversation.current;
        retryOp.current = null;
        setPrivacyBlocked(false);
        setText("");
        setReply(outcome.answer);
        window.setTimeout(() => input.current?.focus(), 0);
      } else if (outcome.kind === "accepted" || outcome.kind === "saved" || outcome.kind === "queued") {
        retryOp.current = null;
        say(outcome.message);
        onClose();
      } else {
        if (outcome.retryOpId) retryOp.current = { text: value, opId: outcome.retryOpId };
        setError(outcome.error);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      sending.current = false;
      setBusy(false);
    }
  };

  const close = () => { if (!sending.current) onClose(); };
  const acceptPrivacy = () => {
    acknowledgePrivacy();
    setAcked(true);
    setPrivacyBlocked(false);
    input.current?.focus();
  };
  const origin = engine?.origin?.replace(/^https?:\/\//, "") ?? "un servidor que Kioku no reconoce como tuyo";

  return (
    <WorkspaceDialog className="capture-dialog" label="Captura rápida" onClose={close}>
      <h2>Captura rápida</h2>
      <form class="capture-form" onSubmit={submit}>
        {reply && (
          <div class="capture-reply" role="status" aria-live="polite">
            <span class="eyebrow">Kio</span>
            <p>{reply}</p>
          </div>
        )}
        <textarea autofocus ref={input} class="big-input capture-input" rows={2} aria-label="Texto de la captura"
          aria-describedby="capture-hint" placeholder={reply ? "Sigue hablando con Kio…" : "Escribe una idea, una tarea, una cita… o pídele algo a Kio"}
          value={text} readOnly={busy} onInput={(e) => { setText(e.currentTarget.value); if (error) setError(""); }}
          onKeyDown={(e) => {
            if (e.key !== "Enter" || e.shiftKey) return;
            if (e.isComposing || e.keyCode === 229) return;
            e.preventDefault();
            void submit();
          }} />
        <p id="capture-hint" class="muted small">
          {reply ? "Responde si Kio te pregunta algo o pídele otra cosa." : mobile || demo ? "Escríbelo como quieras: Kio lo entiende, lo guarda o lo hace por ti."
            : "Escríbelo como quieras y sigue con lo tuyo: Kio lo guarda o lo hace por ti y te avisa."}
        </p>
        {privacyNotice && (
          <div class="capture-privacy" role="status">
            <p>Kio usa un modelo en <b>{origin}</b>: para responder, el texto de las notas que lee <b>se envía a ese servidor</b>. Queda registrado qué notas lee en cada respuesta.</p>
            <button type="button" class="primary" disabled={busy} onClick={acceptPrivacy}>Entendido</button>
          </div>
        )}
        {error && <p role="alert" class="bad-text">{error}</p>}
        <div class="row end">
          <button type="button" disabled={busy} onClick={close}>{reply ? "Cerrar" : "Cancelar"}</button>
          <button type="submit" class="primary" disabled={busy || !text.trim()}>{busy ? "Enviando…" : reply ? "Seguir" : "Guardar"}</button>
        </div>
      </form>
    </WorkspaceDialog>
  );
}
