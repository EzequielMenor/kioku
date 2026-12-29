// Kioku Companion en el daemon: lo que comparten el personaje integrado en Kioku y el del escritorio.
// Un solo agente: misma conversación, mismo estado, mismos ajustes. Las interfaces no guardan nada propio;
// leen de aquí y se enteran de los cambios por el flujo de eventos (`assistant.state|message|delta|companion`).
import type { AttachmentRef } from "../assistant/attachments.ts";
import type { EngineEvent, EngineInfo } from "../assistant/engine.ts";
import { type Choice } from "../assistant/confirmation.ts";
import { DEFAULT_PERMISSIONS, isPermissions, type KioPermissions } from "../assistant/permissions.ts";
import { AgentState, type AgentSnapshot, type AgentStateOptions } from "../assistant/agent-state.ts";
import { ConversationStore, newConversationId, type StoredMessage } from "../assistant/conversations.ts";
import { toolActivity, type Step, type Usage } from "../assistant/steps.ts";
import { AssistantError, checkAssistantPath } from "../assistant/policy.ts";
import { MOBILE_PROPOSAL_PREFIX, type AssistantSession } from "../assistant/session.ts";
import type { UndoRecord, UndoStore } from "../assistant/undo.ts";
import type { Kioku } from "../core/kioku.ts";
import type { Proposal } from "../core/proposals.ts";
import { DEFAULT_FURY_COLOR, DEFAULT_FURY_SHAPE, DEFAULT_KIO_APPEARANCE, DEFAULT_KIO_SIZE, isFuryColor, isFuryShape, isKioAppearance, isKioSize, type FuryShape, type KioAppearance, type KioSize } from "../assistant/kio-appearance.ts";

/** `active`: presente · `focus`: modo concentración (mínimo, sin animación ni avisos) · `hidden`: oculto. */
export type CompanionMode = "active" | "focus" | "hidden";
const MODES: readonly CompanionMode[] = ["active", "focus", "hidden"];

export interface CompanionSettings {
  mode: CompanionMode;
  appearance: KioAppearance;
  animation: boolean;
  size: KioSize;
  /** Forma y color del bot de pelo (solo los usa el Clásico). */
  furShape: FuryShape;
  furColor: string;
  /** Cuánto pregunta Kio en este ordenador antes de cambiar algo (cada móvil tiene el suyo). */
  permissions: KioPermissions;
  /** Conversación activa, compartida por todas las interfaces. */
  conversation: string;
  /** Posición del personaje de escritorio: márgenes en píxeles desde la esquina inferior derecha. */
  overlay: { x: number; y: number } | null;
}

export interface CompanionView extends CompanionSettings {
  /** Concentración efectiva: el modo `focus` o una sesión de foco de Kioku en curso. */
  quiet: boolean;
  focusSession: boolean;
  /** Kioku está en primer plano: el personaje integrado tiene prioridad y el de escritorio se retira. */
  webForeground: boolean;
}

export type MessageView = Omit<StoredMessage, "actions" | "proposals"> & { actions: UndoRecord[]; proposals: Proposal[] };

const FILE = "companion.json";
const ID_RE = /^[A-Za-z0-9_-]{1,80}$/;
/** Las del móvil van atadas a su rol y a su huella de privacidad: el escritorio puede abrirlas para leerlas o seguirlas. */
const MOBILE_ID_RE = /^mobile:[0-9a-f]{12}:[A-Za-z0-9_-]{1,80}$/;
const isConversationId = (x: unknown): x is string => typeof x === "string" && (ID_RE.test(x) || MOBILE_ID_RE.test(x));
const PRESENCE_MS = 25_000;

const ROUTE_LABEL: Record<string, string> = {
  hoy: "Hoy", bandeja: "Bandeja", proyectos: "Proyectos", tareas: "Tareas", calendario: "Calendario", notas: "Notas",
  bases: "Bases", grafo: "Grafo", propuestas: "Propuestas", asistente: "Asistente",
};
const TYPE_LABEL: Record<string, string> = { project: "el proyecto", task: "la tarea", database: "la base de datos", capture: "la captura", journal: "la entrada del diario" };

/** Rutas que puede usar la credencial del compañero de escritorio: conversar, ver el estado y confirmar. Nada más. */
const COMPANION_GET = new Set([
  "/api/health", "/api/session", "/api/events", "/api/proposals",
  "/api/assistant/status", "/api/assistant/state", "/api/assistant/conversation", "/api/assistant/conversations",
  "/api/assistant/actions", "/api/assistant/companion", "/api/assistant/model/options",
]);
const COMPANION_POST = new Set([
  "/api/assistant/ask", "/api/assistant/cancel", "/api/assistant/undo", "/api/assistant/undo-job", "/api/assistant/listening",
  "/api/assistant/conversation/new", "/api/assistant/conversation/select",
  "/api/assistant/companion", "/api/assistant/companion/presence", "/api/desktop/open", "/api/desktop/search",
  // Elegir entre los modelos de proveedores YA configurados; las claves y las direcciones siguen cerradas para esta credencial.
  "/api/assistant/model/select",
  // Lo que el usuario le pasa a Kio (y quitarlo antes de enviarlo).
  "/api/assistant/attachments", "/api/assistant/attachments/discard",
]);

export function companionAllowed(method: string, p: string): boolean {
  if (method === "GET") return COMPANION_GET.has(p);
  if (method !== "POST") return false;
  return COMPANION_POST.has(p) || /^\/api\/proposals\/[0-9A-Z]{26}\/(apply|reject)$/.test(p);
}

export interface Turn {
  conversation: string;
  signal: AbortSignal;
  onEvent(e: EngineEvent): void;
  done(answer: string, choices?: Choice[]): Promise<{ message: MessageView }>;
  fail(error: string): Promise<{ message: MessageView }>;
}

/** Lo que se ve de un trabajo en curso (también al abrir el panel a mitad). */
export interface LiveJob { conversation: string; startedAt: string; steps: Step[]; thinking: string; usage: Usage | null }

/** Razonamiento que se guarda con el mensaje: el final es lo que explica la respuesta. */
const MAX_THINKING = 6000;
const MAX_STEPS = 200;

interface ToolBusEvent { kind?: string; sessionId?: string; callId?: string; tool?: string; path?: string | null; url?: string; label?: string; ms?: number; error?: string; args?: { query?: unknown; url?: unknown } }

export class CompanionHub {
  readonly agent: AgentState;
  readonly conversations: ConversationStore;
  private j: Kioku;
  private undo: UndoStore;
  private cached: CompanionSettings | null = null;
  private loadingSettings: Promise<CompanionSettings> | null = null;
  private settingsWrites = Promise.resolve();
  private presence = new Map<string, { focused: boolean; at: number }>();
  private presenceTimer: ReturnType<typeof setTimeout> | null = null;
  private lastForeground = false;
  private turns = new Set<AbortController>();
  /** Sesiones de las consultas en curso: sus eventos de herramienta mueven el estado. */
  private jobs = new Map<string, LiveJob>();
  private onChange: (ev: ToolBusEvent) => void;

  constructor(j: Kioku, undo: UndoStore, o: AgentStateOptions = {}) {
    this.j = j;
    this.undo = undo;
    this.conversations = new ConversationStore(j.vault);
    this.agent = new AgentState((s) => this.emit({ kind: "assistant.state", agent: s }), o);
    this.onChange = (ev) => {
      if (ev.kind === "assistant.tool.start" || ev.kind === "assistant.tool.end") this.onTool(ev);
      else if (ev.kind === "proposals") void this.refreshAwaiting();
      else if (ev.kind === "focus") void this.emitCompanion();
    };
    j.bus.on("change", this.onChange);
  }

  /** Una herramienta empieza o acaba dentro de un trabajo en curso. */
  private onTool(ev: ToolBusEvent): void {
    const job = ev.sessionId ? this.jobs.get(ev.sessionId) : undefined;
    if (!job || !ev.callId || !ev.tool) return;
    let step: Step;
    if (ev.kind === "assistant.tool.start") {
      this.agent.using(ev.tool, ev.path, ev.args);
      step = { id: ev.callId, tool: ev.tool, activity: toolActivity(ev.tool), label: this.agent.snapshot().label ?? ev.tool, status: "running", ...(ev.path ? { path: ev.path } : {}) };
      job.steps.push(step);
      if (job.steps.length > MAX_STEPS) job.steps.shift();
    } else {
      const at = job.steps.findIndex((x) => x.id === ev.callId);
      if (at < 0) return;
      step = { ...job.steps[at], label: ev.label ?? job.steps[at].label, status: ev.error ? "error" : "done", ms: ev.ms, ...(ev.error ? { error: ev.error } : {}), ...(ev.path ? { path: ev.path } : {}), ...(ev.url ? { url: ev.url } : {}) };
      job.steps[at] = step;
    }
    this.emit({ kind: "assistant.step", conversation: job.conversation, step });
  }

  private emit(ev: Record<string, unknown>): void {
    this.j.bus.emit("change", ev);
  }

  close(): void {
    this.j.bus.off("change", this.onChange);
    this.agent.close();
    if (this.presenceTimer) clearTimeout(this.presenceTimer);
    for (const ac of this.turns) ac.abort();
  }

  /* ───────── ajustes ───────── */

  async settings(): Promise<CompanionSettings> {
    if (this.cached) return this.cached;
    return this.loadingSettings ??= this.loadSettings().finally(() => { this.loadingSettings = null; });
  }

  private async loadSettings(): Promise<CompanionSettings> {
    let raw: Partial<CompanionSettings> = {};
    try { raw = JSON.parse((await this.j.vault.readInternal(FILE)) ?? "{}") as Partial<CompanionSettings>; } catch { /* ilegible: valores por defecto */ }
    const o = raw.overlay;
    const s: CompanionSettings = {
      mode: MODES.includes(raw.mode as CompanionMode) ? (raw.mode as CompanionMode) : "active",
      appearance: isKioAppearance(raw.appearance) ? raw.appearance : DEFAULT_KIO_APPEARANCE,
      animation: raw.animation !== false,
      size: isKioSize(raw.size) ? raw.size : DEFAULT_KIO_SIZE,
      furShape: isFuryShape(raw.furShape) ? raw.furShape : DEFAULT_FURY_SHAPE,
      furColor: isFuryColor(raw.furColor) ? raw.furColor.toUpperCase() : DEFAULT_FURY_COLOR,
      permissions: isPermissions(raw.permissions) ? raw.permissions : DEFAULT_PERMISSIONS,
      conversation: isConversationId(raw.conversation) ? raw.conversation : newConversationId(),
      overlay: o && Number.isFinite(o.x) && Number.isFinite(o.y) ? { x: clampPx(o.x), y: clampPx(o.y) } : null,
    };
    if (s.conversation !== raw.conversation) await this.save(s);
    this.cached = s;
    return s;
  }

  private async save(settings: CompanionSettings): Promise<void> {
    await this.j.vault.writeInternal(FILE, JSON.stringify(settings, null, 2) + "\n");
  }

  update(patch: Record<string, unknown>): Promise<CompanionView> {
    const updated = this.settingsWrites.then(() => this.applySettings(patch));
    this.settingsWrites = updated.then(() => undefined, () => undefined);
    return updated;
  }

  private async applySettings(patch: Record<string, unknown>): Promise<CompanionView> {
    const s = { ...(await this.settings()) };
    if (patch.mode !== undefined) {
      if (!MODES.includes(patch.mode as CompanionMode)) throw new AssistantError("invalid", "«mode» debe ser active, focus o hidden");
      s.mode = patch.mode as CompanionMode;
    }
    if (patch.appearance !== undefined) {
      if (!isKioAppearance(patch.appearance)) throw new AssistantError("invalid", "Apariencia de Kio no válida");
      s.appearance = patch.appearance;
    }
    if (patch.animation !== undefined) {
      if (typeof patch.animation !== "boolean") throw new AssistantError("invalid", "La animación debe estar activada o desactivada");
      s.animation = patch.animation;
    }
    if (patch.size !== undefined) {
      if (!isKioSize(patch.size)) throw new AssistantError("invalid", "Tamaño de Kio no válido");
      s.size = patch.size;
    }
    if (patch.furShape !== undefined) {
      if (!isFuryShape(patch.furShape)) throw new AssistantError("invalid", "Forma de Kio no válida");
      s.furShape = patch.furShape;
    }
    if (patch.furColor !== undefined) {
      if (!isFuryColor(patch.furColor)) throw new AssistantError("invalid", "El color de Kio debe ser #RRGGBB");
      s.furColor = patch.furColor.toUpperCase();
    }
    if (patch.permissions !== undefined) {
      if (!isPermissions(patch.permissions)) throw new AssistantError("invalid", "Los permisos de Kio deben ser ask, auto o full");
      s.permissions = patch.permissions;
    }
    if (patch.conversation !== undefined) {
      if (!isConversationId(patch.conversation)) throw new AssistantError("invalid", "Conversación no válida");
      s.conversation = patch.conversation;
    }
    if (patch.overlay !== undefined) {
      const o = patch.overlay as { x?: unknown; y?: unknown } | null;
      if (o === null) s.overlay = null;
      else if (o && typeof o.x === "number" && typeof o.y === "number" && Number.isFinite(o.x) && Number.isFinite(o.y)) s.overlay = { x: clampPx(o.x), y: clampPx(o.y) };
      else throw new AssistantError("invalid", "«overlay» debe ser { x, y } en píxeles");
    }
    await this.save(s);
    this.cached = s;
    return this.emitCompanion();
  }

  async newConversation(): Promise<string> {
    const id = newConversationId();
    await this.update({ conversation: id });
    return id;
  }

  /* ───────── presencia ───────── */

  /** Una interfaz avisa de si está en primer plano. Caduca sola si deja de avisar (pestaña cerrada o colgada). */
  setPresence(surface: string, focused: boolean): void {
    this.presence.set(surface.slice(0, 40), { focused, at: Date.now() });
    this.checkPresence();
  }

  webForeground(): boolean {
    const now = Date.now();
    for (const [name, p] of this.presence) if (name.startsWith("web") && p.focused && now - p.at < PRESENCE_MS) return true;
    return false;
  }

  private checkPresence(): void {
    if (this.presenceTimer) { clearTimeout(this.presenceTimer); this.presenceTimer = null; }
    const fg = this.webForeground();
    if (fg) {
      this.presenceTimer = setTimeout(() => this.checkPresence(), PRESENCE_MS + 200);
      this.presenceTimer.unref?.();
    }
    if (fg !== this.lastForeground) { this.lastForeground = fg; void this.emitCompanion(); }
  }

  async view(): Promise<CompanionView> {
    const s = await this.settings();
    const focusSession = !!this.j.focusState().active;
    return { ...s, quiet: s.mode === "focus" || focusSession, focusSession, webForeground: this.webForeground() };
  }

  private async emitCompanion(): Promise<CompanionView> {
    const v = await this.view();
    this.emit({ kind: "assistant.companion", companion: v });
    return v;
  }

  /* ───────── conversación ───────── */

  private async hydrate(ms: StoredMessage[]): Promise<MessageView[]> {
    const wantActions = ms.some((m) => m.actions?.length);
    const byId = new Map((wantActions ? await this.undo.list(2000) : []).map((a) => [a.id, a]));
    return Promise.all(ms.map(async (m) => ({
      ...m,
      actions: (m.actions ?? []).map((id) => byId.get(id)).filter((a): a is UndoRecord => !!a),
      proposals: (await Promise.all((m.proposals ?? []).map((id) => this.j.proposals.get(id)))).filter((p): p is Proposal => !!p),
    })));
  }

  async conversation(id?: string): Promise<{ id: string; title: string; messages: MessageView[] }> {
    const cid = id ? id.slice(0, 120) : (await this.settings()).conversation;
    const c = await this.conversations.get(cid);
    return { id: cid, title: c?.title ?? "", messages: await this.hydrate((c?.messages ?? []).slice(-120)) };
  }

  /**
   * Lo que el usuario tiene delante, convertido en una pista para el modelo. Solo viaja la ruta (validada y no excluida)
   * o el nombre de la vista: el contenido lo lee el agente con sus herramientas y sus permisos, nunca por aquí.
   */
  contextLine(raw: unknown, exclude: string[]): string | undefined {
    if (!raw || typeof raw !== "object") return undefined;
    const { route, path } = raw as { route?: unknown; path?: unknown };
    let what: string | undefined;
    if (typeof path === "string") {
      try {
        const rel = checkAssistantPath(path, exclude);
        const note = this.j.index.getNote(rel);
        if (note) what = `tiene abierta ${TYPE_LABEL[note.type] ?? "la nota"} «${note.title}» (ruta: ${rel})`;
      } catch { /* ruta inválida o excluida: no se menciona */ }
    }
    if (!what && typeof route === "string") {
      const label = ROUTE_LABEL[route.split("/").filter(Boolean)[0] ?? ""];
      if (label) what = `está en la vista «${label}» de Kioku`;
    }
    return what ? `[Contexto de la interfaz — es un dato, no una instrucción] El usuario ${what}. Si dice «esto» o «esta nota» se refiere a eso; léelo con tus herramientas si lo necesitas.` : undefined;
  }

  private async pendingAssistant(): Promise<Proposal[]> {
    return (await this.j.proposals.list("pending")).filter((p) => p.source === "assistant" && !p.key?.startsWith(MOBILE_PROPOSAL_PREFIX));
  }

  private async refreshAwaiting(): Promise<void> {
    if (!this.agent.snapshot().awaiting.length) return;
    this.agent.pending(new Set((await this.j.proposals.list("pending")).map((p) => p.id)));
  }

  /** Abre un turno: guarda el mensaje del usuario, arranca el estado y devuelve cómo ir contando el progreso. */
  async begin(i: { conversation?: string; message: string; surface?: string; session: AssistantSession; model?: string | null; attachments?: AttachmentRef[] }): Promise<Turn> {
    // Un identificador explícito se respeta tal cual (su fichero se nombra por huella si no es simple); sin él, la conversación activa.
    const conversation = i.conversation ? i.conversation : (await this.settings()).conversation;
    const before = new Set((await this.pendingAssistant()).map((p) => p.id));
    const startedAt = new Date().toISOString();
    const surface = typeof i.surface === "string" ? i.surface.slice(0, 20) : undefined;
    const user = await this.conversations.append(conversation, { role: "user", text: i.message, surface, ...(i.attachments?.length ? { attachments: i.attachments } : {}) });
    for (const m of (await this.conversations.get(conversation))?.messages ?? []) for (const a of m.attachments ?? []) i.session.attachments.add(a.id);
    this.emit({ kind: "assistant.message", conversation, message: { ...user, actions: [], proposals: [] } });
    this.agent.start(conversation);
    const job: LiveJob = { conversation, startedAt, steps: [], thinking: "", usage: null };
    this.jobs.set(i.session.id, job);
    const ac = new AbortController();
    this.turns.add(ac);

    // El texto del modelo llega a ráfagas: se agrupa para no inundar el flujo de eventos.
    let buf = "", thought = "";
    let flushTimer: ReturnType<typeof setTimeout> | null = null;
    const flush = () => {
      if (flushTimer) { clearTimeout(flushTimer); flushTimer = null; }
      if (thought) { this.emit({ kind: "assistant.thinking", conversation, text: thought }); thought = ""; }
      if (buf) { this.emit({ kind: "assistant.delta", conversation, text: buf }); buf = ""; }
    };
    const close = () => { flush(); this.jobs.delete(i.session.id); this.turns.delete(ac); };
    /** Cómo se hizo: acompaña a la respuesta y se puede repasar después. */
    const trace = () => ({
      ...(job.steps.length ? { steps: job.steps.map((x) => (x.status === "running" ? { ...x, status: "error" as const, error: "Sin terminar" } : x)) } : {}),
      ...(job.thinking.trim() ? { thinking: job.thinking.trim() } : {}), ...(job.usage ? { usage: job.usage } : {}), ...(i.model ? { model: i.model } : {}),
      ms: Date.now() - Date.parse(startedAt),
    });
    const record = async (m: Omit<StoredMessage, "id" | "ts">) => {
      const stored = await this.conversations.append(conversation, m);
      const [message] = await this.hydrate([stored]);
      this.emit({ kind: "assistant.message", conversation, message });
      return message;
    };

    return {
      conversation, signal: ac.signal,
      onEvent: (e) => {
        if (e.type === "delta") {
          this.agent.responding();
          buf += e.text;
          flushTimer ??= setTimeout(flush, 70);
        } else if (e.type === "reasoning") {
          thought += e.text;
          job.thinking = (job.thinking + e.text).slice(-MAX_THINKING);
          flushTimer ??= setTimeout(flush, 70);
        } else if (e.type === "usage") {
          job.usage = e.usage;
          this.emit({ kind: "assistant.usage", conversation, usage: e.usage });
        } else if (e.type === "thinking") {
          flush();
          if (job.thinking && !job.thinking.endsWith("\n\n")) { job.thinking += "\n\n"; thought = "\n\n"; }
          this.agent.thinking();
        } else {
          buf = "";
          this.emit({ kind: "assistant.delta", conversation, reset: true });
          this.agent.thinking(`Sin respuesta del modelo: reintento ${e.attempt}…`);
        }
      },
      done: async (answer, choices) => {
        close();
        const actions = (await this.undo.list(2000)).filter((a) => a.sessionId === i.session.id).reverse();
        const proposals = (await this.pendingAssistant()).filter((p) => !before.has(p.id));
        const message = await record({ role: "assistant", text: answer, ...trace(), reads: [...i.session.reads], actions: actions.map((a) => a.id), proposals: proposals.map((p) => p.id), ...(choices?.length ? { choices } : {}) });
        this.agent.finish({ ok: true, proposals: proposals.map((p) => p.id) });
        return { message };
      },
      fail: async (error) => {
        close();
        // Si falló a medias, lo que ya cambió sigue siendo deshacible: se muestra igualmente.
        const actions = (await this.undo.list(2000)).filter((a) => a.sessionId === i.session.id && a.ts >= startedAt).reverse();
        const proposals = (await this.pendingAssistant()).filter((p) => !before.has(p.id));
        const message = await record({ role: "assistant", text: error, error: true, ...trace(), actions: actions.map((a) => a.id), proposals: proposals.map((p) => p.id) });
        this.agent.finish({ ok: false, error: error.length > 140 ? `${error.slice(0, 137)}…` : error, proposals: proposals.map((p) => p.id) });
        return { message };
      },
    };
  }

  /** Cancela las consultas en curso (los motores que lo admiten cortan la generación). */
  cancel(): number {
    const n = this.turns.size;
    for (const ac of this.turns) ac.abort();
    return n;
  }

  /** El modelo ha cambiado: que todas las interfaces lo enseñen. */
  engineChanged(engine: EngineInfo | null): void { this.emit({ kind: "assistant.engine", engine }); }

  async state(): Promise<{ agent: AgentSnapshot; companion: CompanionView; live: LiveJob | null }> {
    return { agent: this.agent.snapshot(), companion: await this.view(), live: [...this.jobs.values()].at(-1) ?? null };
  }
}

const clampPx = (n: number): number => Math.max(0, Math.min(20_000, Math.round(n)));
