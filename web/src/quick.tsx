import { render } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import "./typography.css";
import "./quick.css";
import { api } from "./api.ts";
import { useOffline } from "./offline/runtime.ts";
import { isMobile } from "./role.ts";
import { isDemoMode } from "./demo/mode.ts";
import {
  acknowledgePrivacy, fetchAssistantEngine, privacyAcknowledged, privacyGate, sendNatural,
  type AssistantEngineInfo,
} from "./capture-flow.ts";

/** Ventana rápida: una sola entrada natural. Al enviar se guarda y se esconde; Kio la atiende después y avisa. */
function Quick() {
  const [text, setText] = useState("");
  const [msg, setMsg] = useState<{ t: string; err?: boolean } | null>(null);
  const [reply, setReply] = useState(false);
  const [busy, setBusy] = useState(false);
  const [acked, setAcked] = useState(() => privacyAcknowledged());
  const [engine, setEngine] = useState<AssistantEngineInfo | null>(null);
  const [engineChecked, setEngineChecked] = useState(false);
  const [privacyBlocked, setPrivacyBlocked] = useState(false);
  const sending = useRef(false);
  const conversation = useRef<string | undefined>(undefined);
  const retryOp = useRef<{ text: string; opId: string } | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const mobile = isMobile();
  const offline = useOffline();
  const demo = isDemoMode();
  const isOnline = () => !mobile || (offline.online && (typeof navigator === "undefined" || navigator.onLine !== false));
  const offlineMobile = mobile && !(offline.online && (typeof navigator === "undefined" || navigator.onLine !== false));

  const reset = () => { setText(""); setMsg(null); setReply(false); };
  const hide = async () => {
    reset();
    try { await api("POST", "/api/desktop/quick/hide", {}); } catch { /* sin daemon de escritorio */ }
    setTimeout(() => { if (document.visibilityState === "visible" && document.hasFocus()) window.close(); }, 250);
  };

  useEffect(() => {
    const refocus = () => { if (document.visibilityState === "visible") { reset(); input.current?.focus(); } };
    document.addEventListener("visibilitychange", refocus);
    addEventListener("focus", () => input.current?.focus());
    input.current?.focus();
    return () => document.removeEventListener("visibilitychange", refocus);
  }, []);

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
  const origin = engine?.origin?.replace(/^https?:\/\//, "") ?? "un servidor que Kioku no reconoce como tuyo";
  const acceptPrivacy = () => {
    acknowledgePrivacy();
    setAcked(true);
    setPrivacyBlocked(false);
    input.current?.focus();
  };

  const submit = async () => {
    const value = text.trim();
    if (!value || sending.current) return;
    sending.current = true;
    setBusy(true);
    setMsg(null);
    try {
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
        setReply(true);
        setMsg({ t: outcome.answer.length > 320 ? `${outcome.answer.slice(0, 320)}…` : outcome.answer });
        input.current?.focus();
      } else if (outcome.kind === "accepted") {
        retryOp.current = null;
        void hide();
      } else if (outcome.kind === "saved" || outcome.kind === "queued") {
        retryOp.current = null;
        setText("");
        setMsg({ t: outcome.message });
        const delay = outcome.kind === "queued" || outcome.result.warnings.length ? 1800 : 650;
        setTimeout(() => void hide(), delay);
      } else {
        if (outcome.retryOpId) retryOp.current = { text: value, opId: outcome.retryOpId };
        setMsg({ t: outcome.error, err: true });
      }
    } catch (e) {
      setMsg({ t: e instanceof Error ? e.message : String(e), err: true });
    } finally {
      sending.current = false;
      setBusy(false);
    }
  };

  const onKey = (e: KeyboardEvent) => {
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === "Escape") { e.preventDefault(); void hide(); }
    else if ((e.ctrlKey || e.metaKey) && e.key === "Enter") { e.preventDefault(); void api("POST", "/api/desktop/open", { route: "/hoy" }).then(hide); }
    else if (e.key === "Enter") { e.preventDefault(); void submit(); }
  };

  return (
    <div class="q">
      <input ref={input} class="qi" autofocus spellcheck={false} autocomplete="off"
        placeholder={reply ? "Sigue hablando con Kio…" : "Pídele algo a Kio o escribe lo que quieras guardar…"}
        value={text} readOnly={busy} aria-label="Captura rápida"
        onInput={(e) => { setText(e.currentTarget.value); if (msg?.err) setMsg(null); }}
        onKeyDown={onKey} />
      {privacyNotice && (
        <div class="qprivacy" role="status">
          <span>Kio envía el texto de las notas que lee a <b>{origin}</b> para responder.</span>
          <button type="button" disabled={busy} onClick={acceptPrivacy}>Entendido</button>
        </div>
      )}
      <div class={`qf ${msg?.err ? "err" : ""}`} role={msg?.err ? "alert" : "status"} aria-live="polite">
        {msg ? msg.t : reply ? "Enter responde · Esc cierra" : "Enter envía · Esc cierra"}
      </div>
    </div>
  );
}

render(<Quick />, document.getElementById("root")!);
