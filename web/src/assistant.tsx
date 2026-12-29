// Asistente: conversación con el motor (Hermes en jaula), actividad en vivo y Deshacer por acción.
import { ChatText, KioChoices } from "./chat-text.tsx";
import { useEffect, useRef, useState } from "preact/hooks";
import { api, lsGet, lsSet, onChange } from "./api.ts";
import { useApi } from "./hooks.ts";
import { askConfirm } from "./dialogs.tsx";
import type { Proposal, UndoRecord } from "./types.ts";
import { activityOrigin, askErrorText, createChat, type Msg } from "./assistant-chat.ts";
import { isAdmin, isMobile } from "./role.ts";
import { useOffline } from "./offline/runtime.ts";
import { undoneText } from "./series.ts";
import { AssistantProposals } from "./assistant-proposals.tsx";
import { UndoJobButton } from "./kio-job.tsx";
import { changesSummary } from "./kio-trace.ts";
import { MEMORY_SECTIONS, groupBySection, type MemoriesResponse, type MemoryRecord, type MemorySection } from "./kio-memory.ts";
import { AttachmentTags, KioComposer, KioPermissionsPicker, LiveSteps, MessageTrace, Sources, dropTarget } from "./kio-parts.tsx";
import { isPermissions, type KioPermissions } from "./kio-permissions.ts";
import type { MessageView } from "./types.ts";
import { KioFace, companion, furOf, useCompanion } from "./companion.tsx";
import { useLocalKioAppearance } from "./kio-appearance-settings.tsx";
import { kioSizePx } from "../../src/assistant/kio-appearance.ts";
import type { FaceState } from "./companion-face.ts";
import { faceState } from "./companion-store.ts";
import { takeDraft } from "./kio-draft.ts";
import type { InterviewView } from "../../src/assistant/interview.ts";
import type { Profile } from "../../src/core/profile.ts";
import { ProfileForm } from "./profile-form.tsx";
import {
  PROFILE_TEXT, buildProfile, cleanFacts, draftFromProfile, emptyDraft, mergeDraft, profileIsEmpty, remainingQuestionsText,
  type DraftField, type ProfileDraft,
} from "./profile-model.ts";
import "./assistant-layered.css";

import { MANAGE_KIO_EVENT } from "./kio-events.ts";

export { MANAGE_KIO_EVENT };

type Say = (text: string, error?: boolean, action?: { label: string; run(): void }) => void;

// La conversación vive en memoria del cliente, fuera de la vista: sobrevive a cambiar de pantalla (también
// con una consulta en curso) y no a recargar.
const chat = createChat({
  ask: (message, conversation) => api("POST", "/api/assistant/ask", { message, conversation }),
  describeError: (e) => askErrorText(e, isMobile()),
  pendingProposals: () => api<Proposal[]>("GET", "/api/proposals?status=pending"),
  actionsSince: (ts) => api<UndoRecord[]>("GET", "/api/assistant/actions").then((l) => l.filter((a) => a.ts >= ts && !a.undone && !activityOrigin(a))),
});
onChange((e) => { if (e.kind === "assistant.tool" && e.tool) chat.setLive(liveLabel(e.tool, e.path)); });

export async function sendToKio(message: string, route: string): Promise<boolean> {
  if (isMobile()) {
    const before = chat.getState().msgs.length;
    await chat.send(message);
    const last = chat.getState().msgs.at(-1);
    // Falló antes de que Kio hiciera nada (sin red, sin modelo): que quien llama lo guarde.
    return !(chat.getState().msgs.length > before && last?.error && !last.actions?.length);
  }
  await companion.send(message, { route });
  return !companion.getState().problem;
}

const SUGGESTIONS = ["¿Qué hago hoy?", "Ordena lo que tengo sin organizar", "Revisa mi espacio: lo sin organizar, proyectos parados, enlaces rotos y duplicados. Arregla lo que puedas."];

const enc = (p: string) => p.split("/").map(encodeURIComponent).join("/");

/** Texto del indicador en vivo a partir de un evento `assistant.tool`. */
export function liveLabel(tool: string, path?: string | null): string {
  const p = path ? ` ${path}` : "";
  if (tool === "read_note" || tool === "get_project") return `Leyendo${p}…`;
  if (tool === "search") return "Buscando en tus notas…";
  if (tool === "recall") return "Consultando su memoria…";
  if (tool === "inbox") return "Revisando tu Bandeja…";
  if (tool === "today") return "Mirando tu día…";
  if (tool === "list_tasks") return "Revisando tus tareas…";
  if (tool === "plan_day") return "Buscando hueco para tus tareas…";
  if (tool === "search_conversations") return "Buscando en conversaciones anteriores…";
  if (tool === "list_events") return "Mirando tu calendario…";
  if (tool === "update_event") return "Actualizando tu calendario…";
  if (tool === "complete_event") return "Terminando el bloque…";
  if (tool === "delete_event") return "Cancelando en tu calendario…";
  if (tool === "list_notes") return "Listando tus notas…";
  if (tool === "list_databases" || tool === "query_database") return "Consultando tus bases de datos…";
  if (tool === "related_notes") return `Buscando notas relacionadas con${p || " una nota"}…`;
  if (tool === "neighbors") return `Mirando los enlaces de${p || " una nota"}…`;
  if (tool === "recent_activity") return "Repasando tu actividad reciente…";
  if (tool === "propose") return "Preparando una propuesta…";
  if (tool === "create_row") return `Añadiendo una fila${path ? ` a ${path}` : ""}…`;
  if (tool === "create_rows") return `Añadiendo filas${path ? ` a ${path}` : ""}…`;
  if (tool === "create_database") return "Creando una base de datos…";
  if (tool === "update_notes") return "Actualizando varias notas…";
  if (tool === "edit_note" || tool === "replace_in_note") return `Editando${p}…`;
  if (tool === "move_notes") return "Renombrando y moviendo notas…";
  if (tool === "edit_database") return `Ajustando la base${p}…`;
  if (tool === "move_note") return `Moviendo${p}…`;
  if (tool === "remember" || tool === "forget") return "Actualizando lo que sabe de ti…";
  if (tool === "delete_notes") return "Preparando un borrado para que lo apruebes…";
  if (tool.endsWith("_routine") || tool === "list_routines") return "Gestionando rutinas…";
  if (tool.startsWith("create_") || tool.startsWith("add_") || tool === "append_to_note") return `Escribiendo${p}…`;
  if (tool === "set_props" || tool === "set_task_status" || tool === "convert_capture") return `Actualizando${p}…`;
  return `Consultando (${tool})…`;
}

export function AssistantView({ rev, say, go, demo = false, open }: { rev: number; say: Say; go(r: string): void; demo?: boolean; /** Conversación anterior que abrir (enlace «#/asistente/chat/<id>»). */ open?: string }) {
  const [legacy, setChat] = useState(chat.getState());
  useEffect(() => { setChat(chat.getState()); return chat.subscribe(setChat); }, []);
  const [text, setText] = useState(takeDraft);
  const [acked, setAck] = useState(lsGet("assistant.privacy.v3") === "1");
  const mobile = isMobile();
  const local = mobile || demo;
  const ownAppearance = useLocalKioAppearance();
  const [typing, setTyping] = useState(false);
  const [answering, setAnswering] = useState(false);
  const lastMessage = legacy.msgs.at(-1);
  useEffect(() => {
    if (!local || lastMessage?.role !== "assistant") { setAnswering(false); return; }
    setAnswering(true);
    const timer = window.setTimeout(() => setAnswering(false), 1200);
    return () => clearTimeout(timer);
  }, [local, lastMessage]);
  // Escritorio: la conversación vive en el daemon y es la misma que la del compañero (aquí y en el escritorio).
  // Móvil: sigue en memoria del cliente, con su privacidad propia.
  const shared = useCompanion(!local);
  useEffect(() => {
    if (!open || local) return;
    void (async () => {
      try {
        const c = await api<{ messages: unknown[] }>("GET", `/api/assistant/conversation?id=${encodeURIComponent(open)}`);
        if (c.messages.length) await companion.selectConversation(open);
        else say("Esa conversación ya no existe.", true);
      } catch (e) { say((e as Error).message, true); }
      location.replace("#/asistente"); // sin dejar el enlace en el historial: volver atrás no la reabre
    })();
  }, [open, local]);
  const msgs: Msg[] = local ? legacy.msgs : shared.msgs;
  const busy = local ? legacy.busy : shared.agent.busy || shared.sending;
  const live = local ? legacy.live : shared.agent.label ?? "Pensando…";
  const streaming = local ? "" : shared.streaming;
  const appearance = local ? ownAppearance : shared.companion;
  const headerPx = kioSizePx(appearance.size);
  const state: FaceState = local
    ? busy ? "thinking" : answering ? "responding" : typing ? "listening" : "idle"
    : faceState(shared.agent, false);
  const online = useOffline().online;
  const offline = mobile && !online; // el asistente es solo en línea: sin conexión no se pregunta ni se encola nada
  const statusRequest = useApi<{ ok: boolean; reason?: string; permissions?: unknown }>("/api/assistant/status", rev);
  const status = statusRequest.data;
  const statusPermissions = isPermissions(status?.permissions) ? status.permissions : null;
  const [permissions, setPermissions] = useState<KioPermissions | null>(null);
  useEffect(() => { setPermissions(statusPermissions); }, [statusPermissions]);
  const setKioPermissions = async (mode: KioPermissions) => {
    const res = await api<{ permissions?: unknown }>("POST", "/api/assistant/permissions", { mode });
    if (!isPermissions(res.permissions)) throw new Error("El servidor no confirmó los permisos de Kio");
    setPermissions(res.permissions);
  };
  const engine = useApi<{ model: string | null; local: boolean; origin: string | null }>("/api/assistant/engine", 0).data;
  // Con el modelo en tu ordenador no hace falta aviso: las notas no salen de él. Si es remoto, se avisa una vez.
  const remote = engine ? !engine.local : true; // sin saber dónde corre, se trata como remoto: se avisa antes de enviar nada
  const ack = acked || remote === false;
  const bottom = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);

  useEffect(() => bottom.current?.scrollIntoView({ block: "end" }), [msgs, live, streaming]);
  useEffect(() => { input.current?.focus(); }, [ack]);

  const canProfile = !local && isAdmin();
  const profileReq = useApi<ProfileResponse>(canProfile ? "/api/assistant/profile" : null, rev);
  const profileData = profileReq.data;
  const interview = profileData?.interview ?? null;
  const [startingInterview, setStartingInterview] = useState(false);
  const [forceSummary, setForceSummary] = useState<string | null>(null);

  const startInterview = async () => {
    if (startingInterview) return;
    setStartingInterview(true);
    try {
      const res = await api<ProfileResponse>("POST", "/api/assistant/interview", { action: "start" });
      setForceSummary(null);
      if (res.interview) await companion.selectConversation(res.interview.conversation);
      profileReq.reload();
    } catch (e) {
      say((e as Error).message, true);
    } finally {
      setStartingInterview(false);
    }
  };
  const leaveInterview = async () => {
    if (!(await askConfirm({ title: PROFILE_TEXT.leaveTitle, body: PROFILE_TEXT.leaveBody, confirm: PROFILE_TEXT.leaveInterview, danger: true }))) return;
    try {
      await api<ProfileResponse>("POST", "/api/assistant/interview", { action: "cancel" });
      setForceSummary(null);
      profileReq.reload();
      say("Entrevista dejada. No se ha guardado nada nuevo.");
    } catch (e) {
      say((e as Error).message, true);
    }
  };

  const statusOk = status?.ok === true;
  const inviteMode = canProfile && statusOk && profileData && msgs.length === 0 && ack
    ? interview && interview.conversation !== shared.conversation
      ? "resume"
      : !interview && profileIsEmpty(profileData.profile)
        ? "start"
        : null
    : null;
  const interviewHere = !!interview && canProfile && shared.conversation === interview.conversation;
  const showSummary = !!interview && interviewHere && (interview.ready || forceSummary === interview.conversation);

  const send = (message: string) => {
    if ((!message.trim() && (local || !shared.pending.length)) || busy || offline) return Promise.resolve();
    setText("");
    setTyping(false);
    return local ? chat.send(message) : companion.send(message, { route: "/asistente" });
  };
  const reset = () => {
    if (busy) return;
    if (local) chat.reset(); else void companion.newConversation();
    setText("");
    setTyping(false);
  };

  return (
    <div class="page narrow assistant-page" {...dropTarget(say, !local && ack)}>
      <header class="kio-head">
        <div class="assistant-kio"><KioFace state={state} size={mobile ? headerPx.headerMobile : headerPx.header} activity={local ? null : shared.agent.activity}
          appearance={appearance.appearance} animation={appearance.animation} fur={furOf(appearance)} watches /><h1>Kio</h1></div>
        <button class="ghost" onClick={reset} disabled={busy || !msgs.length}>Nueva conversación</button>
      </header>

      {status && !status.ok && (
        <div class="notice bad kio-down" role="alert">
          <p><strong>Kio no puede responder todavía.</strong> {status.reason}</p>
          {isAdmin() && <button class="primary" onClick={() => window.dispatchEvent(new Event(MANAGE_KIO_EVENT))}>Configurar Kio</button>}
        </div>
      )}
      {offline && <div class="notice bad" role="status">Sin conexión con tu ordenador. Lo que escribas en Captura rápida se guarda y se envía al volver la red.</div>}

      {!ack && (
        <div class="card notice-card">
          <p>Kio usa un modelo en <b>{engine?.origin?.replace(/^https?:\/\//, "") ?? "un servidor que Kioku no reconoce como tuyo"}</b>: para responder, el texto de las notas que lee <b>se envía a ese servidor</b>. Queda registrado qué notas lee en cada respuesta.</p>
          <button class="primary" onClick={() => { lsSet("assistant.privacy.v3", "1"); setAck(true); }}>Entendido</button>
        </div>
      )}

      <div class="chat" aria-live="polite">
        {msgs.length === 0 && ack && (
          <div class="chat-empty">
            <p class="muted">Cuéntame qué tienes en mente. Puedo organizar tus tareas, proyectos y citas o buscar algo en tus notas. Puedes deshacer los cambios y elegir cuánto te pregunto antes de hacerlos.</p>
            {!local && isAdmin() && <p class="small"><a href="#/asistente/rutinas">Activa mis sugerencias</a> si quieres que te escriba antes de una cita o para retomar un interés.</p>}
            <div class="pills">{SUGGESTIONS.map((s) => <button key={s} class="pill" onClick={() => void send(s)}>{s.length > 40 ? "Revisar mi espacio" : s}</button>)}</div>
            {inviteMode && (
              <div class="card profile-invite">
                <p>{PROFILE_TEXT.intro}</p>
                <button class="primary" disabled={startingInterview} onClick={() => void startInterview()}>
                  {inviteMode === "resume" ? PROFILE_TEXT.resume : PROFILE_TEXT.start}
                </button>
              </div>
            )}
          </div>
        )}
        {msgs.map((m, i) => <Bubble key={i} m={m} say={say} busy={busy} onChoose={(t) => void send(t)} />)}
        {busy && !local && <div class="kio-live-job"><LiveSteps s={shared} />{streaming && <ChatText text={`${streaming} ▍`} markdown />}</div>}
        {busy && local && (streaming
          ? <div class="bubble assistant"><div class="btext">{streaming}</div></div>
          : <div class="bubble assistant live"><span class="dots" aria-hidden="true" /> {live}</div>)}
        {!local && shared.problem && <div class="notice bad" role="alert">{shared.problem}</div>}
        {showSummary && interview && (
          <InterviewSummary
            key={interview.conversation}
            interview={interview}
            busy={busy}
            say={say}
            onSaved={() => { setForceSummary(null); profileReq.reload(); }}
          />
        )}
        <div ref={bottom} />
      </div>

      <div class="assistant-input-area">
      <AssistantProposals rev={rev} busy={busy} offline={offline} />
      {interviewHere && interview && !interview.ready && (
        <div class="profile-interview-bar">
          <span>{remainingQuestionsText(interview.missing.length)}</span>
          {forceSummary !== interview.conversation && (
            <button class="link" type="button" onClick={() => setForceSummary(interview.conversation)}>{PROFILE_TEXT.viewSummary}</button>
          )}
          <button class="link" type="button" onClick={() => void leaveInterview()}>{PROFILE_TEXT.leaveInterview}</button>
        </div>
      )}
      {!local ? <KioComposer s={shared} enabled={ack} say={say} onSend={(t) => void send(t)} value={text} onValue={setText} focusKey={shared.conversation} /> :
      <form class="composer" onSubmit={(e) => { e.preventDefault(); void send(text); }}>
        <textarea ref={input} rows={2} value={text} disabled={!ack || offline} aria-label="Mensaje para Kio" placeholder={!ack ? "Acepta el aviso para empezar" : offline ? "Sin conexión con tu ordenador" : "Escribe a Kio…"}
          onInput={(e) => { setText(e.currentTarget.value); setTyping(!!e.currentTarget.value.trim()); }}
          onBlur={() => setTyping(false)}
          onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); void send(text); } }} />
        {permissions && <KioPermissionsPicker value={permissions} disabled={!ack || offline || busy} say={say} onSet={setKioPermissions} />}
        <button class="primary" type="submit" disabled={!ack || offline || busy || !text.trim()}>Enviar</button>
      </form>}
      </div>
    </div>
  );
}

type ProfileResponse = { profile: Profile; interview: InterviewView | null };

function InterviewSummary({ interview, busy, say, onSaved }: { interview: InterviewView; busy: boolean; say: Say; onSaved(): void }) {
  const [draft, setDraft] = useState<ProfileDraft>(() => draftFromProfile(interview.draft));
  const touched = useRef<Set<DraftField>>(new Set());
  const [facts, setFacts] = useState<string[]>(() => [...interview.facts]);
  const factsEdited = useRef(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const incoming = draftFromProfile(interview.draft);
    setDraft((prev) => mergeDraft(prev, incoming, touched.current));
  }, [interview.draft]);

  const factsKey = interview.facts.join("\n");
  useEffect(() => {
    if (!factsEdited.current) setFacts([...interview.facts]);
  }, [factsKey]);

  const edit = (next: ProfileDraft, field: DraftField) => {
    touched.current.add(field);
    setDraft(next);
    setError(null);
  };
  const editFact = (i: number, value: string) => {
    factsEdited.current = true;
    setFacts((list) => list.map((f, j) => (j === i ? value : f)));
  };
  const removeFact = (i: number) => {
    factsEdited.current = true;
    setFacts((list) => list.filter((_, j) => j !== i));
  };

  const save = async () => {
    if (saving || busy) return;
    const built = buildProfile(draft);
    if (built.error) { setError(built.error); return; }
    setSaving(true);
    setError(null);
    try {
      await api("POST", "/api/assistant/interview/save", { profile: built.payload, facts: cleanFacts(facts) });
      touched.current.clear();
      factsEdited.current = false;
      say("Guardado lo que Kio sabe de ti.");
      onSaved();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div class="card profile-summary">
      <h2>{PROFILE_TEXT.summaryTitle}</h2>
      <p class="muted small">{PROFILE_TEXT.summaryNotice}</p>
      <ProfileForm draft={draft} onChange={edit} idPrefix="interview-profile" />
      {facts.length > 0 && (
        <div>
          <p class="muted small">{PROFILE_TEXT.factsNote}</p>
          <ul class="profile-facts">
            {facts.map((f, i) => (
              <li key={i}>
                <input type="text" maxLength={300} aria-label={`Dato ${i + 1}`} value={f} onInput={(e) => editFact(i, e.currentTarget.value)} />
                <button type="button" class="mini" aria-label={`Quitar dato ${i + 1}`} onClick={() => removeFact(i)}>Quitar</button>
              </li>
            ))}
          </ul>
        </div>
      )}
      <div class="row">
        <button type="button" class="primary" disabled={saving || busy} onClick={() => void save()}>{saving ? PROFILE_TEXT.saving : PROFILE_TEXT.save}</button>
      </div>
      {error && <p class="notice bad profile-error" role="alert">{error}</p>}
    </div>
  );
}

function Bubble({ m, say, busy, onChoose }: { m: Msg; say: Say; busy: boolean; onChoose(text: string): void }) {
  return (
    <div class={`bubble ${m.role}${m.error ? " error" : ""}`}>
      {m.role !== "user" && <MessageTrace m={m as Partial<MessageView>} />}
      <ChatText text={m.text} markdown={m.role !== "user" && !m.error} />
      {m.role !== "user" && <KioChoices choices={m.choices} onPick={onChoose} disabled={busy} />}
      <AttachmentTags list={(m as Partial<MessageView>).attachments} />
      <Sources steps={(m as Partial<MessageView>).steps} />
      {!!m.reads?.length && (
        <details class="reads"><summary>Ha leído {m.reads.length} {m.reads.length === 1 ? "nota" : "notas"}</summary>
          <ul>{m.reads.map((p) => <li key={p}><a href={`#/nota/${enc(p)}`}>{p}</a></li>)}</ul>
        </details>
      )}
      {!!m.actions?.length && (
        <details class="kio-changes">
          <summary>{changesSummary(m.actions)}</summary>
          {m.actions.map((a) => <ActionRow key={a.id} a={a} say={say} />)}
          <UndoJobButton actions={m.actions} say={say} onDone={() => companion.reload()} />
        </details>
      )}

    </div>
  );
}

function ActionRow({ a, say }: { a: UndoRecord; say: Say }) {
  const [undone, setUndone] = useState(!!a.undone);
  const [busy, setBusy] = useState(false);
  const undo = async () => {
    setBusy(true);
    try { const r = await api("POST", "/api/assistant/undo", { id: a.id }); setUndone(true); say(undoneText(r)); }
    catch (e) { say((e as Error).message, true); }
    finally { setBusy(false); }
  };
  return (
    <div class={`action${undone ? " undone" : ""}`}>
      <span>{a.summary}</span>
      <button class="mini" disabled={undone || busy} onClick={() => void undo()}>{undone ? "Deshecho" : "Deshacer"}</button>
    </div>
  );
}

/** Todo lo que el asistente ha hecho por su cuenta, con Deshacer. */
export function AssistantActivity({ rev, say }: { rev: number; say: Say }) {
  const { data, reload } = useApi<UndoRecord[]>("/api/assistant/actions", rev);
  return (
    <div class="page narrow">
      <header class="page-head"><h1>Lo que ha hecho Kio</h1>{!isMobile() && <a class="pill" href="#/asistente/memoria">Lo que sabe de ti</a>}{!isMobile() && <a class="pill" href="#/asistente/rutinas">Rutinas</a>}</header>
      <p class="muted">Cada cambio que Kio hace por su cuenta queda aquí con Deshacer (también los cambios de estructura de una tabla, marcados «Desde la tabla»). Si editaste la nota después, Deshacer avisa del conflicto y no pisa nada.</p>
      {data && data.length === 0 && <div class="empty">Kio aún no ha hecho cambios por su cuenta.</div>}
      <ul class="cards">
        {(data ?? []).map((a) => (
          <li key={a.id} class="card activity">
            <div>
              <div class="ctitle">{a.summary}{activityOrigin(a) && <span class="chip origin">{activityOrigin(a)}</span>}</div>
              <div class="muted small">{new Date(a.ts).toLocaleString("es-ES", { dateStyle: "medium", timeStyle: "short" })} · {[...a.files.map((f) => f.path), ...(a.memories?.length ? ["Memoria"] : [])].join(", ")}</div>
            </div>
            <ActivityUndo a={a} say={say} onDone={reload} />
          </li>
        ))}
      </ul>
    </div>
  );
}

function ActivityUndo({ a, say, onDone }: { a: UndoRecord; say: Say; onDone(): void }) {
  const [busy, setBusy] = useState(false);
  if (a.undone) return <span class="muted small">Deshecho</span>;
  return (
    <button class="mini" disabled={busy} onClick={async () => {
      setBusy(true);
      try { const r = await api("POST", "/api/assistant/undo", { id: a.id }); say(undoneText(r)); onDone(); }
      catch (e) { say((e as Error).message, true); }
      finally { setBusy(false); }
    }}>Deshacer</button>
  );
}

/** Lo que Kio sabe de ti: ver, buscar, corregir, marcar como esencial y olvidar. */
function KioKnows({ rev, say }: { rev: number; say: Say }) {
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(100);
  const [scopeFilter, setScopeFilter] = useState<"all" | "shared" | "private">("all");
  const [editing, setEditing] = useState<{ id: string; text: string; section: MemorySection } | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const q = query.trim();
  const params = new URLSearchParams({ limit: String(limit) });
  if (q) params.set("q", q);
  if (scopeFilter !== "all") params.set("scope", scopeFilter);
  const url = `/api/assistant/memories?${params.toString()}`;
  const { data, reload } = useApi<MemoriesResponse>(url, rev);

  const update = async (id: string, patch: { text?: string; section?: MemorySection; essential?: boolean; scope?: "private" | "shared" }, okMsg: string) => {
    setBusyId(id);
    try {
      await api("POST", "/api/assistant/memories/update", { id, ...patch });
      if (editing?.id === id && patch.text !== undefined) setEditing(null);
      say(okMsg);
      reload();
    } catch (e) {
      say((e as Error).message, true);
    } finally {
      setBusyId(null);
    }
  };

  const forget = async (m: MemoryRecord) => {
    setBusyId(m.id);
    try {
      const res = await api<{ ok: boolean; id: string; undoId?: string }>("POST", "/api/assistant/memories/delete", { id: m.id });
      if (editing?.id === m.id) setEditing(null);
      say(
        "Olvidado.",
        false,
        res.undoId
          ? {
              label: "Deshacer",
              run: () => void api("POST", "/api/assistant/undo", { id: res.undoId })
                .then(() => { say("Recuerdo recuperado."); reload(); })
                .catch((e) => say((e as Error).message, true)),
            }
          : undefined,
      );
      reload();
    } catch (e) {
      say((e as Error).message, true);
    } finally {
      setBusyId(null);
    }
  };

  const items = data?.items ?? [];
  const total = data?.total ?? 0;
  const maxEss = data?.maxEssentials ?? 10;
  const essCount = data?.essentialsCount ?? 0;
  const unavailable = data?.unavailable ?? null;

  const renderRow = (m: MemoryRecord, showSection = false) => {
    const isEd = editing?.id === m.id;
    const busy = busyId === m.id;
    if (isEd && editing) {
      return (
        <li key={m.id} class="kio-mem-edit">
          <form onSubmit={(e) => { e.preventDefault(); void update(m.id, { text: editing.text, section: editing.section }, "Recuerdo actualizado."); }}>
            <input
              type="text"
              maxLength={300}
              value={editing.text}
              aria-label="Texto del recuerdo"
              ref={(el) => { if (el && !el.dataset.f) { el.dataset.f = "1"; el.focus(); } }}
              onInput={(e) => setEditing({ ...editing, text: e.currentTarget.value })}
              onKeyDown={(e) => { if (e.key === "Escape") setEditing(null); }}
            />
            <select aria-label="Sección del recuerdo" value={editing.section} onChange={(e) => setEditing({ ...editing, section: e.currentTarget.value as MemorySection })}>
              {MEMORY_SECTIONS.map((s) => <option key={s} value={s}>{s}</option>)}
            </select>
            <button class="primary mini" type="submit" disabled={busy || !editing.text.trim()}>Guardar</button>
            <button class="mini" type="button" onClick={() => setEditing(null)}>Cancelar</button>
          </form>
        </li>
      );
    }
    return (
      <li key={m.id}>
        <div class="kio-mem-main">
          <span>{m.text}</span>
          {showSection && <span class="chip">{m.section}</span>}
          <span class="chip" title={m.scope === "shared" ? "Visible y usable en el chat del Mac y del iPhone vinculado" : "Solo en este Mac"}>{m.scope === "shared" ? "Compartida" : "Privada"}</span>
        </div>
        <div class="kio-mem-actions">
          <button
            class={`mini${m.essential ? " on" : ""}`}
            aria-pressed={m.essential}
            aria-label={m.essential ? `Quitar esencial: ${m.text}` : `Marcar como esencial: ${m.text}`}
            disabled={busy}
            onClick={() => void update(m.id, { essential: !m.essential }, m.essential ? "Ya no es esencial." : "Marcado como esencial.")}
          >
            {m.essential ? "★ Esencial" : "Esencial"}
          </button>
          <button
            class={`mini${m.scope === "shared" ? " on" : ""}`}
            aria-pressed={m.scope === "shared"}
            aria-label={m.scope === "shared" ? `Dejar de compartir: ${m.text}` : `Compartir con tus dispositivos: ${m.text}`}
            disabled={busy}
            onClick={() => void update(m.id, { scope: m.scope === "shared" ? "private" : "shared" }, m.scope === "shared" ? "Ya no se comparte con tus dispositivos." : "Preferencia compartida con tus dispositivos.")}
          >
            {m.scope === "shared" ? "Compartida" : "Compartir"}
          </button>
          <button class="mini" aria-label={`Corregir: ${m.text}`} disabled={busy} onClick={() => setEditing({ id: m.id, text: m.text, section: m.section })}>Corregir</button>
          <button class="mini" aria-label={`Olvidar: ${m.text}`} disabled={busy} onClick={() => void forget(m)}>Olvidar</button>
        </div>
      </li>
    );
  };

  return (
    <>
      {unavailable && <div class="banner warn" role="alert">{unavailable}</div>}
      <div class="kio-mem-bar">
        <input
          type="search"
          placeholder="Buscar recuerdos…"
          aria-label="Buscar recuerdos"
          disabled={!!unavailable}
          value={query}
          onInput={(e) => { setQuery(e.currentTarget.value); setLimit(100); }}
        />
        <span class="muted small">{essCount}/{maxEss} esenciales · {total} {total === 1 ? "recuerdo" : "recuerdos"}</span>
      </div>
      <div class="kio-mem-bar" role="group" aria-label="Filtrar recuerdos por ámbito">
        {(["all", "shared", "private"] as const).map((scope) => (
          <button
            key={scope}
            class={`mini${scopeFilter === scope ? " on" : ""}`}
            aria-pressed={scopeFilter === scope}
            disabled={!!unavailable}
            onClick={() => { setScopeFilter(scope); setLimit(100); }}
          >
            {scope === "all" ? "Todas" : scope === "shared" ? "Compartidas" : "Privadas"}
          </button>
        ))}
      </div>
      {data && !unavailable && !items.length && (
        <div class="empty">{q ? "No hay recuerdos que coincidan con esa búsqueda." : "Todavía nada. Cuéntale algo de ti («soy celíaco», «los lunes libro») y lo tendrá en cuenta."}</div>
      )}
      {q ? (
        items.length > 0 && <section class="kio-knows"><ul>{items.map((m) => renderRow(m, true))}</ul></section>
      ) : (
        groupBySection(items).map((g) => (
          <section key={g.section} class="kio-knows">
            <h2>{g.section}</h2>
            <ul>{g.items.map((m) => renderRow(m, false))}</ul>
          </section>
        ))
      )}
      {!q && items.length < total && (
        <p><button class="pill" onClick={() => setLimit((l) => l + 100)}>Mostrar más ({total - items.length} restantes)</button></p>
      )}
    </>
  );
}

/** «Cómo te organizas»: perfil editable a mano y botón para empezar o repetir la entrevista. */
function ProfileSection({ rev, say }: { rev: number; say: Say }) {
  const { data, reload } = useApi<ProfileResponse>("/api/assistant/profile", rev);
  const [draft, setDraft] = useState<ProfileDraft>(emptyDraft);
  const touched = useRef<Set<DraftField>>(new Set());
  const [busy, setBusy] = useState(false);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!data) return;
    setDraft((prev) => mergeDraft(prev, draftFromProfile(data.profile), touched.current));
  }, [data]);

  const edit = (next: ProfileDraft, field: DraftField) => {
    touched.current.add(field);
    setDraft(next);
    setError(null);
  };

  const save = async () => {
    if (busy) return;
    const built = buildProfile(draft);
    if (built.error) { setError(built.error); return; }
    setBusy(true);
    setError(null);
    try {
      const res = await api<ProfileResponse>("POST", "/api/assistant/profile", { profile: built.payload });
      touched.current.clear();
      setDraft(draftFromProfile(res.profile));
      reload();
      say("Guardado lo que Kio sabe de ti.");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const startInterview = async () => {
    if (starting) return;
    setStarting(true);
    setError(null);
    try {
      const res = await api<ProfileResponse>("POST", "/api/assistant/interview", { action: "start" });
      if (res.interview) await companion.selectConversation(res.interview.conversation);
      location.hash = "#/asistente";
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setStarting(false);
    }
  };

  const hasProfile = !!data && !profileIsEmpty(data.profile);
  return (
    <section class="kio-knows profile-section" aria-labelledby="profile-section-title">
      <h2 id="profile-section-title">{PROFILE_TEXT.sectionTitle}</h2>
      <ProfileForm draft={draft} onChange={edit} idPrefix="memory-profile" />
      <div class="profile-actions">
        <button class="primary" type="button" disabled={busy || !data} onClick={() => void save()}>{busy ? PROFILE_TEXT.saving : PROFILE_TEXT.save}</button>
        <button type="button" disabled={starting || !data} onClick={() => void startInterview()}>{hasProfile ? PROFILE_TEXT.repeatInterview : PROFILE_TEXT.doInterview}</button>
      </div>
      {error && <p class="notice bad profile-error" role="alert">{error}</p>}
    </section>
  );
}

/** Lo que Kio recuerda entre conversaciones. La memoria antigua solo aparece si queda algo no convertible. */
export function AssistantMemory({ rev, say }: { rev: number; say: Say }) {
  const { data, reload } = useApi<MemoriesResponse>("/api/assistant/memories?limit=1", rev);
  const legacy = data?.legacyHermes ?? [];
  const forgetLegacy = async (path: string) => {
    if (!(await askConfirm({ title: "Borrar este recuerdo antiguo", body: `El asistente dejará de conservar «${path}». No se puede deshacer.`, confirm: "Borrar", danger: true }))) return;
    try { await api("POST", "/api/assistant/memory/delete", { path }); say("Recuerdo borrado."); reload(); }
    catch (e) { say((e as Error).message, true); }
  };
  return (
    <div class="page narrow">
      <header class="page-head"><h1>Lo que Kio sabe de ti</h1><a class="pill" href="#/asistente/actividad">Volver</a></header>
      <p class="muted">En cada mensaje solo viajan los esenciales (máximo 10) y los pocos recuerdos relacionados con tu pregunta. Los recuerdos privados se quedan en este Mac. Las preferencias marcadas «Compartida» se usan también en el chat del iPhone vinculado y en otras conversaciones; aquí puedes revisarlas, corregirlas, dejar de compartirlas u olvidarlas.</p>
      {!isMobile() && isAdmin() && <ProfileSection rev={rev} say={say} />}
      <KioKnows rev={rev} say={say} />
      {!!legacy.length && <h2>Memoria antigua del motor</h2>}
      <ul class="cards">
        {legacy.map((m) => (
          <li key={m.path} class="card memory">
            <div>
              <div class="ctitle">{m.path}</div>
              <pre class="memtext">{m.text}</pre>
            </div>
            <button class="mini" onClick={() => void forgetLegacy(m.path)}>Borrar</button>
          </li>
        ))}
      </ul>
    </div>
  );
}
