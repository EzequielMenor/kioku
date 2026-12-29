// Estado del compañero en el cliente. No guarda nada propio: es un espejo de lo que tiene el daemon
// (conversación, estado del agente, ajustes), que es lo mismo que ve el compañero de escritorio.
// Carga inicial por HTTP y actualizaciones por el flujo de eventos (`assistant.*`).
import type { Step, Usage } from "../../src/assistant/steps.ts";
import type { AttachmentRef } from "../../src/assistant/attachments.ts";
import type { LiveJob } from "../../src/server/companion.ts";
import type { KioPermissions } from "../../src/assistant/permissions.ts";
import { DEFAULT_PERMISSIONS } from "../../src/assistant/permissions.ts";
import type { AgentSnapshot, CompanionMode, CompanionView, EngineInfo, MessageView } from "./types.ts";
import { DEFAULT_FURY_COLOR, DEFAULT_FURY_SHAPE, DEFAULT_KIO_APPEARANCE, DEFAULT_KIO_SIZE, type FuryShape, type KioAppearance, type KioSize } from "../../src/assistant/kio-appearance.ts";

/** Añadido al mensaje que aún no se ha enviado; sin `ref`, se está leyendo. */
export interface PendingFile { id: string; name: string; ref?: AttachmentRef }

export interface CompanionState {
  ready: boolean;
  agent: AgentSnapshot;
  companion: CompanionView;
  engine: EngineInfo | null;
  conversation: string;
  msgs: MessageView[];
  /** Texto de la respuesta que está llegando ahora mismo. */
  streaming: string;
  /** Mensaje enviado desde esta interfaz que el daemon aún no ha confirmado. */
  sending: boolean;
  /** Aviso de un fallo que no pertenece a la conversación (p. ej. el asistente no está disponible). */
  problem: string | null;
  /** Trabajo en curso: pasos, razonamiento, uso e inicio. */
  steps: Step[];
  thinking: string;
  usage: Usage | null;
  startedAt: number | null;
  pending: PendingFile[];
}

export interface CompanionEvent { kind: string; conversation?: string; text?: string; reset?: boolean; message?: MessageView; agent?: AgentSnapshot; companion?: CompanionView; step?: Step; usage?: Usage; engine?: EngineInfo | null }

export interface CompanionDeps {
  api<T>(method: "GET" | "POST", path: string, body?: unknown): Promise<T>;
  /** Suscripción al flujo de eventos del daemon. */
  onEvent(cb: (e: CompanionEvent) => void): () => void;
  now?(): number;
  upload?(data: Blob, name: string): Promise<AttachmentRef>;
}

const IDLE: AgentSnapshot = { state: "idle", label: null, activity: null, conversation: null, since: "", busy: false, awaiting: [] };
const DEFAULT_VIEW: CompanionView = { mode: "active", appearance: DEFAULT_KIO_APPEARANCE, animation: true, size: DEFAULT_KIO_SIZE, furShape: DEFAULT_FURY_SHAPE, furColor: DEFAULT_FURY_COLOR, permissions: DEFAULT_PERMISSIONS, conversation: "", overlay: null, quiet: false, focusSession: false, webForeground: false };

/** Sin trabajo en curso. */
const noLive = () => ({ steps: [] as Step[], thinking: "", usage: null, startedAt: null });
const MAX_THINKING = 20_000;

export function createCompanionStore(deps: CompanionDeps) {
  let state: CompanionState = { ready: false, agent: IDLE, companion: DEFAULT_VIEW, engine: null, conversation: "", msgs: [], streaming: "", sending: false, problem: null, pending: [], ...noLive() };
  const listeners = new Set<(s: CompanionState) => void>();
  const set = (patch: Partial<CompanionState>) => { state = { ...state, ...patch }; for (const l of listeners) l(state); };
  let started = false;
  let stop: (() => void) | null = null;
  let lastListening = 0;

  const discard = (id: string) => { void deps.api("POST", "/api/assistant/attachments/discard", { id }).catch(() => undefined); };

  const loadConversation = async () => {
    const c = await deps.api<{ id: string; messages: MessageView[] }>("GET", "/api/assistant/conversation");
    set({ ...(c.id !== state.conversation ? noLive() : {}), conversation: c.id, msgs: c.messages, streaming: "" });
  };
  const load = async () => {
    try {
      const [s] = await Promise.all([
        deps.api<{ agent: AgentSnapshot; companion: CompanionView; engine: EngineInfo | null; live?: LiveJob | null }>("GET", "/api/assistant/state"),
        loadConversation(),
      ]);
      // La demo (y un daemon antiguo) pueden responder sin estos campos: se conservan los valores en reposo.
      const live = s.live?.conversation === state.conversation ? s.live : null;
      set({ ready: true, agent: s.agent ?? IDLE, companion: s.companion ?? state.companion, engine: s.engine ?? null, ...(live ? { steps: live.steps, thinking: live.thinking, usage: live.usage, startedAt: Date.parse(live.startedAt) } : noLive()) });
    } catch { /* sin daemon o sin permiso: el compañero no aparece */ }
  };

  const onEvent = (e: CompanionEvent) => {
    if (e.kind === "assistant.state" && e.agent) {
      set({ agent: e.agent, ...(e.agent.busy ? { startedAt: state.startedAt ?? (deps.now ?? Date.now)() } : { streaming: "", ...noLive() }) });
    } else if (e.kind === "assistant.engine") {
      set({ engine: e.engine ?? null });
    } else if (e.kind === "assistant.step" && e.step && e.conversation === state.conversation) {
      const known = state.steps.some((x) => x.id === e.step!.id);
      // Lo que dijo antes de usar una herramienta era un comentario de paso, no la respuesta.
      set({ steps: known ? state.steps.map((x) => (x.id === e.step!.id ? e.step! : x)) : [...state.steps, e.step], ...(e.step.status === "running" ? { streaming: "" } : {}) });
    } else if (e.kind === "assistant.thinking" && e.conversation === state.conversation) {
      set({ thinking: (state.thinking + (e.text ?? "")).slice(-MAX_THINKING) });
    } else if (e.kind === "assistant.usage" && e.usage && e.conversation === state.conversation) {
      set({ usage: e.usage });
    } else if (e.kind === "assistant.companion" && e.companion) {
      const changed = e.companion.conversation !== state.conversation;
      set({ companion: e.companion });
      if (changed) void loadConversation().catch(() => undefined);
    } else if (e.kind === "assistant.delta" && e.conversation === state.conversation) {
      set({ streaming: e.reset ? "" : state.streaming + (e.text ?? "") });
    } else if (e.kind === "assistant.message" && e.message && e.conversation === state.conversation) {
      if (state.msgs.some((m) => m.id === e.message!.id)) return;
      set({ msgs: [...state.msgs, e.message], ...(e.message.role === "assistant" ? { streaming: "", ...noLive() } : { sending: false, startedAt: (deps.now ?? Date.now)() }) });
    } else if (e.kind === "proposals" || e.kind === "note" || e.kind === "delete") {
      // Una propuesta se resolvió o una acción se deshizo: los botones de los mensajes deben reflejarlo.
      if (state.msgs.some((m) => m.proposals.length || m.actions.length)) void loadConversation().catch(() => undefined);
    }
  };

  return {
    getState: () => state,
    subscribe(l: (s: CompanionState) => void): () => void {
      listeners.add(l);
      return () => { listeners.delete(l); };
    },
    /** Conecta con el daemon (una sola vez). */
    start(): void {
      if (started) return;
      started = true;
      stop = deps.onEvent(onEvent);
      void load();
    },
    stop(): void { stop?.(); stop = null; started = false; },
    reload: load,
    async send(message: string, context?: { route?: string; path?: string }): Promise<void> {
      const m = message.trim();
      const files = state.pending;
      if ((!m && !files.length) || state.sending || files.some((f) => !f.ref)) return;
      set({ sending: true, problem: null, pending: [] });
      try {
        await deps.api("POST", "/api/assistant/ask", { message: m, context, surface: "web", ...(files.length ? { attachments: files.map((f) => f.ref!.id) } : {}) });
      } catch (e) {
        // Los fallos de una consulta ya abierta llegan como mensaje de la conversación; aquí solo los previos (asistente no disponible).
        const text = (e as Error).message;
        if (!state.msgs.some((x) => x.error && x.text === text)) set({ problem: text, pending: [...files, ...state.pending] }); // los adjuntos no se pierden
      } finally {
        set({ sending: false });
      }
    },
    /** Pasa un archivo a Kio; aparece como etiqueta y viaja con el próximo mensaje. Lanza si no se puede leer. */
    async attach(data: Blob, name: string): Promise<void> {
      if (!deps.upload) return;
      if (state.pending.length >= 6) throw new Error("Como mucho 6 adjuntos por mensaje");
      const id = Math.random().toString(36).slice(2);
      set({ pending: [...state.pending, { id, name }] });
      try {
        const ref = await deps.upload(data, name);
        if (state.pending.some((f) => f.id === id)) set({ pending: state.pending.map((f) => (f.id === id ? { ...f, ref } : f)) });
        else discard(ref.id); // quitado mientras se leía
      } catch (e) {
        set({ pending: state.pending.filter((f) => f.id !== id) });
        throw e;
      }
    },
    detach(id: string): void {
      const ref = state.pending.find((f) => f.id === id)?.ref;
      set({ pending: state.pending.filter((f) => f.id !== id) });
      if (ref) discard(ref.id);
    },
    cancel: () => deps.api("POST", "/api/assistant/cancel", {}).catch(() => undefined),
    /** Abre otra conversación (p. ej. «kio-rutinas», donde Kio deja lo que hacen sus rutinas). */
    async selectConversation(id: string): Promise<void> {
      await deps.api("POST", "/api/assistant/conversation/select", { id });
      await loadConversation();
    },
    async newConversation(): Promise<void> {
      await deps.api("POST", "/api/assistant/conversation/new", {});
      await loadConversation();
    },
    async setMode(mode: CompanionMode): Promise<void> {
      set({ companion: await deps.api<CompanionView>("POST", "/api/assistant/companion", { mode }) });
    },
    async setPermissions(permissions: KioPermissions): Promise<void> {
      set({ companion: await deps.api<CompanionView>("POST", "/api/assistant/companion", { permissions }) });
    },
    async setAppearance(patch: { appearance?: KioAppearance; animation?: boolean; size?: KioSize; furShape?: FuryShape; furColor?: string }): Promise<void> {
      set({ companion: await deps.api<CompanionView>("POST", "/api/assistant/companion", patch) });
    },
    /** El usuario está escribiendo: el agente «escucha». Se limita para no enviar una petición por tecla. */
    listening(active: boolean): void {
      const now = (deps.now ?? Date.now)();
      if (active && now - lastListening < 2500) return;
      if (!active && !lastListening) return;
      lastListening = active ? now : 0;
      void deps.api("POST", "/api/assistant/listening", { active }).catch(() => undefined);
    },
    presence(id: string, focused: boolean): void {
      void deps.api("POST", "/api/assistant/companion/presence", { id, focused }).catch(() => undefined);
    },
    dismissProblem(): void { set({ problem: null }); },
  };
}

export type CompanionStore = ReturnType<typeof createCompanionStore>;

/** Qué tiene delante el usuario según la ruta del cliente: una nota concreta o una vista. */
export function viewContext(route: string): { route: string; path?: string; label: string } {
  const [head, ...rest] = route.split("/").filter(Boolean);
  const arg = rest.join("/");
  if ((head === "nota" || head === "proyecto" || head === "bases") && arg.toLowerCase().endsWith(".md")) {
    return { route, path: arg, label: arg.slice(arg.lastIndexOf("/") + 1).replace(/\.md$/i, "") };
  }
  const names: Record<string, string> = { hoy: "Inicio", bandeja: "Bandeja", proyectos: "Proyectos", tareas: "Tareas", calendario: "Calendario", notas: "Notas", bases: "Bases", grafo: "Grafo", propuestas: "Propuestas", asistente: "Asistente" };
  return { route, label: names[head ?? "hoy"] ?? "Kioku" };
}

/** Estado que pinta el personaje: el del agente, salvo en concentración, donde descansa mientras no haya nada que atender. */
export function faceState(agent: AgentSnapshot, quiet: boolean): "idle" | "listening" | "thinking" | "responding" | "awaiting_confirmation" | "success" | "error" | "quiet" {
  if (quiet && (agent.state === "idle" || agent.state === "success" || agent.state === "listening")) return "quiet";
  return agent.state;
}
