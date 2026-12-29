// Daemon HTTP local (solo 127.0.0.1). API JSON + SSE + estáticos de la UI.
import { Organizer, ORGANIZE_TOOLS, organizePrompt } from "./organizer.ts";
import { Initiative, INITIATIVE_CHAT } from "./initiative.ts";
import { CaptureQueue, type CaptureActionInfo, type CaptureContext, type CaptureJob, type CaptureOutcome, type CaptureTurnOutcome } from "./capture-queue.ts";
import { desktopChannel } from "./notifier.ts";
import { parseCapture } from "../core/capture.ts";
import { parseNotifyConfig, parsePostponeAction, type Notification } from "../core/notifications.ts";
import { listDecisions } from "../core/decisions.ts";
import { listMeetings, MEETINGS_FOLDER, MeetingInputError, parseMeetingInput } from "../core/meetings.ts";
import { ulid } from "../core/ids.ts";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { FOLDERS, Kioku, type CaptureResult, type TaskInput } from "../core/kioku.ts";
import { isLocalUrl } from "../core/llm.ts";
import { VaultError } from "../core/vault.ts";
import { KNOWLEDGE_TYPES, type Index, type NoteType, type TaskStatus } from "../core/index.ts";
import { planNoteRename, RenamePlanError, parseNote } from "../core/markdown.ts";
import { splitCalendarPath } from "../core/calendar-store.ts";
import type { CalendarInput } from "../core/calendar-store.ts";
import { NO_TEXT, type AssistantEngine, type EngineInfo } from "../assistant/engine.ts";
import { ModelConfigError } from "../assistant/model-config.ts";
import { ModelManagementError } from "../assistant/model-management.ts";
import { isExcludedPath, parseAssistantConfig } from "../assistant/policy.ts";
import { SessionRegistry, type AssistantSession, type SessionOrigin } from "../assistant/session.ts";
import { AssistantTools, MEMORY_TOOLS, WEB_TOOLS } from "../assistant/tools.ts";
import { MAX_ESSENTIALS, MAX_ESSENTIAL_TOKENS, MemoryError, matchMemoryScope } from "../assistant/memory.ts";
import { filterCitationsInAnswer, matchingSourceRules, parseSourceRules } from "../assistant/source-policy.ts";
import { AttachmentStore, MAX_ATTACHMENT_BYTES, type AttachmentInput } from "../assistant/attachments.ts";
import { ATTACHMENTS_FOLDER, detectAttachmentType, MAX_NOTE_ATTACHMENT_BYTES } from "../core/attachment-links.ts";
import { listAttachmentFiles, resolveExistingNoteAttachment, resolveNamedAttachment, safeAttachmentPath } from "../core/attachments.ts";
import { BrowserSearch } from "../assistant/browser-search.ts";
import { WebAccess, urlsIn } from "../assistant/web.ts";
import { ExternalCalendarError, ExternalCalendars } from "./external-calendars.ts";
import { UndoStore, type UndoRecord } from "../assistant/undo.ts";
import { RoutineRunner, RoutineStore, ROUTINE_PRESETS, describeSchedule, routinePrompt, routineLinks, type Routine } from "../assistant/routines.ts";
import { InterviewStore, INTERVIEW_SAVED, INTERVIEW_TITLE, interviewAnswer, interviewContext, interviewGreeting, interviewView, parseInterviewFacts } from "../assistant/interview.ts";
import { buildDigest, digestPrompt, validateDigestText } from "../assistant/digests.ts";
import { JOURNAL_FOLDER, KioJournal } from "../assistant/journal.ts";
import type { SchemaOp } from "../core/database-schema.ts";
import type { PushStore } from "./webpush.ts";
import { assertMobileItem, calendarDto, calendarRange, hiddenCalendarPaths, hiddenForMobile, mobileAreaCreateDenied, mobileCreateDenied } from "./calendar.ts";
import { OpsLedger, validOp } from "./ops.ts";
import { MobileOperations, operationErrorStatus } from "./mobile-operations.ts";
import { MobileNoteCreates, mobileNoteCreateErrorStatus, MOBILE_NOTE_TITLE_MAX, validMobileNoteOp } from "./mobile-note-create.ts";
import { mobileActions, mobileJobAllowed, mobileRestore, mobileTrash } from "./mobile-recovery.ts";
import { ASSISTANT_STREAM_TYPE, mobileAssistantStream } from "./mobile-assistant-stream.ts";
import { allowedCaptureModel, captureModelID, mobileCaptureID, mobileCaptureOwner, mobilePermissions, savedCaptureConsent, setCaptureConsent, setMobilePermissions, signMobileCapture } from "./mobile-capture.ts";
import { keyMatches, newKey, presentedKey, readCompanionKey, readMobileKey } from "./key.ts";
import { credentialDigest, DeviceError, Devices } from "./devices.ts";
import { ConnectionError, PrivateConnection, savedRemoteHost, type ConnectionProbeFetch, type ConnectionRunner } from "./private-connection.ts";
import { UpdateError, UpdateManager } from "./updates.ts";
import { CompanionHub, companionAllowed, type MessageView } from "./companion.ts";
import { AssistantError } from "../assistant/policy.ts";
import { confirmationIntent, confirmationRest, describeOps, extractChoices, isPlainOrder, looksLikeChoiceOrRevision, permissionsContext, permittedWriteMode, planDeadlines, stagedPreviewText, type Choice } from "../assistant/confirmation.ts";
import { isPermissions, type KioPermissions } from "../assistant/permissions.ts";
import type { Proposal } from "../core/proposals.ts";
import { profileText, validateProfile } from "../core/profile.ts";
import { newConversationId } from "../assistant/conversations.ts";
import type { AgentStateOptions } from "../assistant/agent-state.ts";
import { seedBuiltinSkills } from "../assistant/skills.ts";
import { exclusionScope, hiddenRelation, isOwnMobileConversation, mobileAction, mobileAllowed, mobileConversation, mobileEvent, mobileLibraryFilters, mobileLibraryPaths, mobileProposalVisible, mobileStoredMessage, mobileToolText, mobileView, mobileVisiblePaths, parseMobileConfig, touchesPrivate, isPrivate, type Role } from "./mobile.ts";
import { dedicatedBaseRowPaths } from "../core/database.ts";
import { homeSummary, visibleCalendarItems } from "./home.ts";
import { BackupError, BackupManager, type PreparedRestore } from "../core/backups.ts";

export const DEFAULT_PORT = 47800;

/** Consulta del móvil en curso: quién la pidió (su credencial), en qué conversación y turno, y cómo detenerla. */
interface MobileTurn {
  conversation: string;
  turn?: string;
  owner: string;
  cancelledByUser: boolean;
  abort: () => void;
}

/** Texto de una respuesta detenida por el usuario: conserva lo a medias y lo marca como detenida. */
const mobileStoppedText = (raw: string): string => {
  const cleaned = raw
    .replace(/\(Consulta cancelada\.\)/g, "")
    .replace(/^Consulta cancelada\.?\s*/u, "")
    .replace(/«Lo que ha hecho Kio»/g, "«Actividad reciente»")
    .trim();
  return cleaned ? `${cleaned}\n\n(Consulta detenida.)` : "Consulta detenida.";
};
/** Sincronización móvil: tope de rutas por petición y de texto por respuesta (lo que no cabe vuelve en `pending`). */
const SYNC_MAX_PATHS = 50;
const SYNC_MAX_BYTES = 1_048_576;

class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml", ".json": "application/json", ".png": "image/png", ".ico": "image/x-icon",
  ".webmanifest": "application/manifest+json", ".woff2": "font/woff2",
};

function userPath(p: unknown): string {
  if (typeof p !== "string" || !p.toLowerCase().endsWith(".md")) throw new HttpError(400, "Ruta de nota inválida");
  if (p.split("/").some((seg) => seg.startsWith(".") || seg === "..")) throw new HttpError(400, "Ruta no permitida");
  return p;
}

/** Ruta de una actividad o de una ocurrencia (`Calendario/x.md/<clave>.md` o la antigua `...#AAAA-MM-DD[THH:mm]`). */
function calendarPath(p: unknown): string {
  if (typeof p !== "string") throw new HttpError(400, "Ruta de nota inválida");
  if (splitCalendarPath(p).occurrence) {
    const note = splitCalendarPath(p).notePath;
    if (note.split("/").some((seg) => seg.startsWith(".") || seg === "..")) throw new HttpError(400, "Ruta no permitida");
    return p;
  }
  return userPath(p);
}

function calendarTargetOpts(body: Record<string, unknown>): { scope?: "occurrence" | "series"; occurrence?: string | null } {
  let scope: "occurrence" | "series" | undefined;
  if (body.scope !== undefined && body.scope !== null) {
    if (body.scope !== "occurrence" && body.scope !== "series") throw new HttpError(400, "«scope» debe ser occurrence o series");
    scope = body.scope;
  }
  let occurrence: string | null | undefined;
  if (body.occurrence !== undefined && body.occurrence !== null) {
    if (typeof body.occurrence !== "string" || !/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2})?$/.test(body.occurrence)) throw new HttpError(400, "«occurrence» debe ser una fecha u hora de la serie");
    occurrence = body.occurrence;
  }
  return { ...(scope ? { scope } : {}), ...(occurrence !== undefined ? { occurrence } : {}) };
}

function calendarExtras(body: Record<string, unknown>, update: boolean): { allDay?: boolean | null; timezone?: string | null; tz?: string | null; repeat?: string | null } {
  const out: { allDay?: boolean | null; timezone?: string | null; tz?: string | null; repeat?: string | null } = {};
  const rawAllDay = "allDay" in body ? body.allDay : "all_day" in body ? body.all_day : undefined;
  if (rawAllDay !== undefined) {
    if (rawAllDay !== null && typeof rawAllDay !== "boolean") throw new HttpError(400, "«allDay» debe ser booleano");
    out.allDay = rawAllDay as boolean | null;
  } else if (!update) out.allDay = false;
  const rawTz = "timezone" in body ? body.timezone : "tz" in body ? body.tz : undefined;
  if (rawTz !== undefined) {
    if (rawTz !== null && typeof rawTz !== "string") throw new HttpError(400, "«timezone» debe ser texto");
    out.timezone = rawTz as string | null;
  }
  const rawRepeat = "repeat" in body ? body.repeat : "rrule" in body ? body.rrule : undefined;
  if (rawRepeat !== undefined) {
    if (rawRepeat !== null && typeof rawRepeat !== "string") throw new HttpError(400, "«repeat» debe ser texto");
    out.repeat = rawRepeat as string | null;
  }
  return out;
}

function noteFilters(q: URLSearchParams): { folder?: string; tag?: string } {
  const folder = q.get("folder") ?? undefined;
  const tag = q.get("tag") ?? undefined;
  const invalid = (value: string) => Buffer.byteLength(value) > 1024 || /[\p{Cc}\p{Zl}\p{Zp}]/u.test(value);
  if (folder && (invalid(folder) || folder.includes("\\") || folder.split("/").some((part) => !part || part.startsWith(".")))) {
    throw new HttpError(400, "Carpeta no válida");
  }
  if (tag !== undefined && (invalid(tag) || !tag.trim().replace(/^#+/, "").trim())) {
    throw new HttpError(400, "Etiqueta no válida");
  }
  return { folder, tag };
}

function filteredLimit(q: URLSearchParams, max: number): number {
  const limit = Number(q.get("limit") ?? max);
  if (!Number.isSafeInteger(limit) || limit < 1) throw new HttpError(400, "Límite no válido");
  return Math.min(max, limit);
}

/** Petición de esquema: ruta de usuario y `op` objeto con etiqueta; la validación completa es del planificador. */
function schemaRequest(body: Record<string, unknown>): { path: string; op: SchemaOp } {
  const op = body.op as { op?: unknown } | null | undefined;
  if (!op || typeof op !== "object" || Array.isArray(op) || typeof op.op !== "string") throw new HttpError(400, "Falta «op» (objeto con «op»)");
  return { path: userPath(body.path), op: op as SchemaOp };
}

const MEMORY_DIR = "hermes/memories";
const MOBILE_ISOLATION_REASON = "El asistente aún no está disponible desde el móvil: su motor no mantiene separados la memoria y las conversaciones del móvil y las del portátil. Úsalo en el portátil.";
const CAPTURE_CONTEXT = "[Captura rápida] Organiza lo que te dicte el usuario sin pedirle elegir un tipo. Distingue preguntas, ideas, tareas, citas, decisiones, proyectos y registros en bases. Si hay varias cosas, atiéndelas todas. Para cambios busca el elemento antes de editarlo; si hay varios candidatos pregunta cuál. Comprueba la agenda antes de reservar tiempo. Respeta las notas escritas por el usuario: no cambies su texto sin petición explícita. Confirma brevemente solo lo que se haya hecho.";

/** Ruta relativa a memories/ validada: sin `..`, sin absolutas, sin ocultos. */
function memoryRel(v: unknown): string {
  if (typeof v !== "string" || !v || v.startsWith("/") || v.includes("\\") || v.includes("\0")) throw new HttpError(400, "Ruta de memoria no válida");
  if (v.split("/").some((seg) => !seg || seg === "." || seg === ".." || seg.startsWith("."))) throw new HttpError(400, "Ruta de memoria no válida");
  return v;
}

/** Lo que Hermes guardó en su memoria (ficheros de texto de `.kioku/hermes/memories/`). */
async function listMemory(j: Kioku): Promise<{ path: string; text: string }[]> {
  const out: { path: string; text: string }[] = [];
  for (const f of (await j.vault.listInternal(MEMORY_DIR)).sort()) {
    if (f.startsWith(".")) continue;
    const text = await j.vault.readInternal(`${MEMORY_DIR}/${f}`).catch(() => null); // subcarpeta o ilegible: se omite
    if (text !== null) out.push({ path: f, text });
  }
  return out;
}

function str(v: unknown, name: string): string {
  if (typeof v !== "string") throw new HttpError(400, `Falta «${name}»`);
  return v;
}

/**
 * Campos de tarea del cuerpo JSON. `undefined` = no viene; `null` = quitar el valor (solo tiene efecto al editar).
 * Estado, prioridad y área solo los lee el formulario de tareas (`extended`); el calendario los sigue ignorando.
 */
function taskFields(b: Record<string, unknown>, extended = false): Partial<TaskInput> {
  const out: Partial<TaskInput> = {};
  if (b.title !== undefined) out.title = str(b.title, "title");
  if (b.due !== undefined) out.due = b.due === null ? null : str(b.due, "due");
  if (b.remind !== undefined) out.remind = b.remind === null ? null : str(b.remind, "remind");
  if (b.estimate !== undefined) {
    if (b.estimate !== null && typeof b.estimate !== "number") throw new HttpError(400, "La estimación debe ser un número de minutos");
    out.estimate = b.estimate;
  }
  if (b.projectPath !== undefined) out.projectPath = b.projectPath === null ? null : userPath(b.projectPath);
  if (!extended) return out;
  if (b.areaPath !== undefined) out.areaPath = b.areaPath === null ? null : userPath(b.areaPath);
  if (b.status !== undefined) out.status = str(b.status, "status") as TaskStatus;
  if (b.priority !== undefined) {
    if (b.priority !== null && typeof b.priority !== "number") throw new HttpError(400, "La prioridad debe ser 1, 2 o 3");
    out.priority = b.priority;
  }
  return out;
}

/** Un rechazo con explicación para el usuario, no un fallo del servidor. */
function badRequest(e: unknown): never {
  if (e instanceof AssistantError) throw new HttpError(400, e.message);
  throw e;
}

async function readBody(req: http.IncomingMessage, type: string, max: number, tooBig: string): Promise<Buffer> {
  if (!(req.headers["content-type"] ?? "").toLowerCase().startsWith(type)) throw new HttpError(415, `Se requiere ${type}`);
  if (Number(req.headers["content-length"]) > max) throw new HttpError(413, tooBig);
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > max) throw new HttpError(413, tooBig);
    chunks.push(c as Buffer);
  }
  return Buffer.concat(chunks);
}

async function readJson(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  const raw = await readBody(req, "application/json", 5_000_000, "Cuerpo demasiado grande");
  if (!raw.length) return {};
  try {
    const v = JSON.parse(raw.toString("utf8"));
    return v && typeof v === "object" ? (v as Record<string, unknown>) : {};
  } catch {
    throw new HttpError(400, "JSON inválido");
  }
}

export interface ServerHandle {
  port: number;
  url: string;
  sessions: SessionRegistry;
  assistantTools: AssistantTools;
  /** Conversación, estado y ajustes compartidos por el personaje integrado y el de escritorio. */
  companion: CompanionHub;
  initiative: Initiative;
  /** Clave que exige toda ruta /api salvo las del asistente (token de sesión) y /api/health. */
  key: string;
  close(): Promise<void>;
}

/** Administración del equipo principal: nunca desde otro ordenador emparejado. */
export function adminRoute(p: string, q: URLSearchParams): boolean {
  const under = (base: string) => p === base || p.startsWith(base + "/");
  return under("/api/devices") || under("/api/connections") || under("/api/update") || under("/api/assistant/model") || under("/api/assistant/web") || under("/api/desktop") || under("/api/assistant/routines")
    || under("/api/assistant/initiative") || under("/api/assistant/profile") || under("/api/assistant/interview") || under("/api/backups") || (p === "/api/assistant/models" && q.has("provider"));
}

export async function startServer(
  j: Kioku,
  opts: {
    port?: number;
    /** Clave del daemon; si falta se genera una efímera. */
    key?: string;
    /** Hosts extra aceptados además de 127.0.0.1/localhost (p. ej. el nombre de Tailscale); lista cerrada y exacta. */
    allowedHosts?: string[];
    /** Adaptador de Tailscale; las pruebas inyectan un ejecutable simulado. */
    connectionRunner?: ConnectionRunner;
    /** Sonda HTTPS para comprobar el acceso privado; las pruebas pueden inyectarla. */
    connectionProbeFetch?: ConnectionProbeFetch;
    webDir: string;
    onQuickHide?: () => void | Promise<void>;
    onOpenWorkspace?: (route: string) => void | Promise<void>;
    assistant?: { engine: AssistantEngine };
    /** Internet para Kio; inyectable en las pruebas. */
    web?: WebAccess;
    attachments?: AttachmentStore;
    /** Avisos push al móvil: claves VAPID y suscripciones. Sin esto las rutas /api/push responden 404. */
    push?: PushStore;
    /** Comprobación y descarga de actualizaciones desde la interfaz de escritorio. */
    updates?: UpdateManager;
    /** Calendarios externos de solo lectura (ICS): almacén y descargas inyectables en pruebas. */
    externalCalendars?: ExternalCalendars;
    /** Home del usuario para derivar el almacén de suscripciones fuera de la bóveda (el daemon real lo pasa). */
    userHome?: string;
    /** Duraciones de los estados transitorios del agente (las pruebas las acortan). */
    agentState?: AgentStateOptions;
    /** Kio ordena «Sin organizar» por su cuenta (el daemon real lo activa; las pruebas, solo cuando lo prueban). */
    organize?: boolean;
    /** El planificador de rutinas de Kio corre solo (el daemon real lo activa; las pruebas lo lanzan a mano). */
    routines?: boolean;
    initiative?: { now(): Date; notify(text: string): Promise<void> };
    /** Captura rápida en segundo plano: aviso de escritorio inyectable (las pruebas no lanzan avisos reales). */
    capture?: {
      notify?(n: Notification): void | Promise<void>;
      /** El daemon real activa el aviso nativo del escritorio; las pruebas no. */
      desktopNotifications?: boolean;
    };
    /** Copias de seguridad de esta bóveda; si falta se crea una con la configuración de este ordenador. */
    backups?: BackupManager;
    /** Avisa tras preparar una restauración (el daemon reinicia para activarla; las pruebas no). */
    onRestorePrepared?: (prepared: PreparedRestore) => void | Promise<void>;
  },
): Promise<ServerHandle> {
  await seedBuiltinSkills(j.vault.root); // las skills originales viven en la bóveda desde el primer arranque; no pisa ediciones
  const devices = new Devices(j.vault.root);
  const backups = opts.backups ?? new BackupManager({ vaultRoot: j.vault.root });
  const mobileCredential = (given: string | undefined) => {
    const legacy = readMobileKey(j.vault.root);
    return !!(legacy && keyMatches(legacy, given)) || devices.accepts(given, "mobile");
  };
  /** Otro ordenador emparejado: rol completo sobre el conocimiento, nunca administración (releído del disco: revocar es inmediato). */
  const computerCredential = (given: string | undefined) => devices.accepts(given, "computer");
  const sessions = new SessionRegistry();
  const undo = new UndoStore(j, (id) => sessions.get(id)?.owner);
  const hub = new CompanionHub(j, undo, opts.agentState);
  const organizerIdle = () => {
    const agent = hub.agent.snapshot();
    return !agent.busy && agent.state !== "listening";
  };
  const capturesAuto = async () => (await j.profile()).captures !== "off";
  const organizer = opts.assistant && opts.organize ? new Organizer({
    pending: () => j.inbox().filter((n) => n.fm.mobile_capture === undefined && !isExcludedPath(n.path, exclude)),
    ready: async () => (await opts.assistant!.engine.available().catch(() => ({ ok: false }))).ok,
    idle: organizerIdle,
    auto: capturesAuto,
    organize: async (paths) => {
      await loadExclude();
      const sess = sessions.open("full", "", "organize"); // ordenar capturas no es programar rutinas: solo ve sus 8 herramientas
      sess.internet = false; // ni sacar nada fuera: ordenar capturas no lo necesita
      try {
        await j.log.record("ai.organize", null, { sessionId: sess.id, count: paths.length });
        await opts.assistant!.engine.ask({ message: organizePrompt(paths, (await j.today()).date as string, await j.profile()), conversation: "kio-ordena", session: sess, daemonUrl: `http://127.0.0.1:${boundPort}` });
      } finally { sessions.close(sess.id); }
    },
    now: () => Date.now(),
  }) : null;
  const ops = new OpsLedger(j.vault);
  const mobileOps = new MobileOperations(j);
  const mobileNoteCreates = new MobileNoteCreates(j);
  const exclude: string[] = []; // misma referencia que usa AssistantTools; se refresca desde .kioku/assistant.json
  const routines = new RoutineStore(j.vault);
  const interviews = new InterviewStore(j.vault);
  const journal = new KioJournal(j, undo);
  const web = opts.web ?? new WebAccess({ homeDir: j.vault.root, userHome: os.homedir() });
  const browserSearch = web.browser ??= new BrowserSearch();
  const externalCalendars = opts.externalCalendars
    ?? (opts.userHome ? new ExternalCalendars({ userHome: opts.userHome, onChange: () => j.bus.emit("change", { kind: "calendar.external" }) }) : undefined);
  if (externalCalendars) {
    await externalCalendars.init().catch(() => undefined);
    j.calendar.setExternalCalendars({
      range: (from, to, now) => externalCalendars.range(from, to, now),
      mobileVisible: (id) => externalCalendars.mobileVisibleSync(id),
    });
  }
  /** Direcciones que puede abrir una consulta: las ya vistas en su conversación y las que escribe ahora el usuario. */
  const openUrls = (sess: AssistantSession, conversation: string, urls: string[]) => { sess.urls = web.urlsFor(conversation); WebAccess.allow(sess.urls, urls); };
  const attachments = opts.attachments ?? new AttachmentStore(j.vault.root);
  void attachments.sweep().catch(() => undefined);
  const assistantTools = new AssistantTools(j, undo, { exclude, routines, web, attachments, conversations: hub.conversations, interviews });
  /** Lo que el diario de Kio no debe mencionar: carpetas excluidas del asistente y privadas del móvil (el móvil sí lee el diario). */
  const journalHidden = async (): Promise<(path: string) => boolean> => {
    let mobile: string[] = [];
    try { mobile = parseMobileConfig(await j.vault.readInternal("mobile.json")); } catch { /* roto: se oculta todo lo dudoso */ return () => true; }
    const all = [...exclude, ...mobile];
    return (p) => isExcludedPath(p, all);
  };
  const engineModel = async () => (await opts.assistant?.engine.describe?.().catch(() => null))?.model ?? null;
  /** Conversación donde Kio deja lo que hacen sus rutinas (la ves en el panel como cualquier otra). */
  const ROUTINE_CONVERSATION = "kio-rutinas";
  const clock = opts.initiative?.now ?? (() => new Date());
  let runPresetRoutine: ((r: Routine, manual: boolean) => Promise<void>) | null = null;
  const routineRunner = opts.assistant ? new RoutineRunner({
    store: routines,
    ready: async () => (await opts.assistant!.engine.available().catch(() => ({ ok: false }))).ok,
    idle: () => !hub.agent.snapshot().busy,
    now: clock,
    wait: async () => (await initiative.waitReason()) !== null,
    run: async (r, manual) => {
      await loadExclude();
      if (r.preset) { if (runPresetRoutine) await runPresetRoutine(r, manual); return; }
      const sess = sessions.open("full", "", "routine");
      const message = routinePrompt(r, clock());
      const turn = await hub.begin({ conversation: ROUTINE_CONVERSATION, message, surface: "routine", session: sess, model: await engineModel() });
      openUrls(sess, ROUTINE_CONVERSATION, routineLinks(r));
      try {
        await j.log.record("ai.routine", null, { sessionId: sess.id, op: "run", id: r.id, title: r.title });
        const { answer } = await opts.assistant!.engine.ask({ message, conversation: ROUTINE_CONVERSATION, session: sess, daemonUrl: `http://127.0.0.1:${boundPort}`, onEvent: turn.onEvent, signal: turn.signal });
        await turn.done(answer);
        await journal.record({ sessionId: sess.id, request: `Rutina «${r.title}»`, hidden: await journalHidden() }).catch(() => undefined);
      } catch (e) {
        const text = e instanceof Error ? e.message : String(e);
        await turn.fail(text);
        throw e;
      } finally { sessions.close(sess.id); }
    },
  }) : null;
  const readAssistantExclude = async (): Promise<string[]> => {
    try {
      return parseAssistantConfig(await j.vault.readInternal("assistant.json")).exclude;
    } catch (e) {
      throw new HttpError(503, (e as Error).message); // config rota: no se actúa sin saber qué está excluido
    }
  };
  const loadExclude = async () => { exclude.splice(0, exclude.length, ...(await readAssistantExclude())); };
  const initiative = new Initiative({
    j, chats: hub.conversations,
    now: clock,
    idle: () => {
      const agent = hub.agent.snapshot();
      return !agent.busy && agent.state !== "listening";
    },
    quiet: async () => (await hub.view()).quiet,
    excluded: async () => {
      const hidden = await readAssistantExclude();
      return [...hidden, ...hiddenCalendarPaths(j, hidden)];
    },
    ready: async () => !!opts.assistant && (await opts.assistant.engine.available()).ok,
    compose: async (message, signal) => {
      const session = sessions.open("full", "", "initiative");
      session.internet = false;
      try {
        await j.log.record("ai.initiative", null, { sessionId: session.id });
        const { answer } = await opts.assistant!.engine.ask({
          message, signal, session, conversation: INITIATIVE_CHAT, daemonUrl: `http://127.0.0.1:${boundPort}`,
        });
        return answer;
      } finally { sessions.close(session.id); }
    },
    notify: opts.initiative?.notify ?? ((body) => desktopChannel().send({
      id: INITIATIVE_CHAT, kind: "digest", title: "Kioku", body, paths: [],
    })),
  });
  /** Rutas que un resumen de rutina lista no puede leer ni mencionar: exclusiones del asistente + privadas del móvil. */
  const presetPrivate = async (): Promise<string[]> => {
    const assistantExclude = await readAssistantExclude(); // si assistant.json está roto, falla cerrado
    let mobile: string[];
    try { mobile = parseMobileConfig(await j.vault.readInternal("mobile.json")); }
    catch { throw new Error("mobile.json no es JSON válido: no se generan mensajes con privacidad dudosa"); }
    return [...new Set([...assistantExclude, ...mobile])];
  };
  runPresetRoutine = async (r, manual) => {
    const preset = r.preset!;
    const fresh = async () => buildDigest(j, preset, clock(), await presetPrivate());
    const first = await fresh();
    if (!first) {
      await j.log.record("ai.routine", null, { op: "run", id: r.id, title: r.title, preset, result: "vacio" }).catch(() => undefined);
      return;
    }
    await initiative.publish({
      key: first.key,
      manual,
      currentKey: async () => (await fresh())?.key ?? null,
      draft: async (signal) => {
        const now = await fresh();
        if (!now || now.key !== first.key) return ""; // cambió mientras esperaba: mejor no mandar datos viejos
        let text = "";
        let modelUsed = false;
        const available = await opts.assistant?.engine.available().catch(() => ({ ok: false }));
        if (available?.ok && !signal.aborted) {
          const session = sessions.open("full", "", "initiative"); // sin herramientas: solo redacta
          session.internet = false;
          session.conversation = INITIATIVE_CHAT;
          try {
            await j.log.record("ai.routine", null, { op: "run", id: r.id, title: r.title, preset, model: true, sessionId: session.id });
            const { answer } = await opts.assistant!.engine.ask({
              message: digestPrompt(now), signal, session, conversation: INITIATIVE_CHAT, daemonUrl: `http://127.0.0.1:${boundPort}`,
            });
            modelUsed = true;
            const clean = answer.trim();
            if (clean && validateDigestText(clean, { index: j.index, allowed: now.allowed, hidden: await presetPrivate(), max: now.maxLength }) === null) text = clean;
          } catch { /* modelo caído: resumen sencillo */ }
          finally { sessions.close(session.id); }
        }
        if (!text) {
          if (!modelUsed) await j.log.record("ai.routine", null, { op: "run", id: r.id, title: r.title, preset, model: false }).catch(() => undefined);
          text = now.fallback;
        }
        return text;
      },
    });
  };
  /**
   * Privacidad de una consulta del móvil, releída del disco cada vez y SIN tocar la lista compartida del escritorio:
   * assistant.json + mobile.json + actividades de calendario ocultas. `scope` cambia también al ocultarse una actividad.
   */
  const mobileScope = async (): Promise<{ exclude: string[]; scope: string }> => {
    let mobile: string[];
    try { mobile = parseMobileConfig(await j.vault.readInternal("mobile.json")); }
    catch (e) { throw new HttpError(503, (e as Error).message); }
    const config = [...(await readAssistantExclude()), ...mobile];
    // La huella no cuenta las tareas ocultas: cambian a diario y cada una dejaría al móvil sin sus conversaciones.
    const scope = exclusionScope([...config, ...hiddenCalendarPaths(j, config)]);
    return { exclude: [...config, ...hiddenForMobile(j, config)], scope };
  };
  /** Clave móvil con la que se abrió cada consulta del móvil: si se revoca o se rota mientras corre, sus herramientas y su respuesta dejan de valer. */
  const askedWith = new WeakMap<AssistantSession, string>();
  const stillPaired = (s: AssistantSession) => mobileCredential(askedWith.get(s));
  const captureSessions = new WeakMap<AssistantSession, { path: string; authorize: () => Promise<void> }>();
  const captureEngine = async () => await opts.assistant?.engine.describe?.().catch(() => null) ?? null;
  const ownerPaired = (owner: string) => {
    const legacy = readMobileKey(j.vault.root);
    return (legacy !== null && credentialDigest(legacy) === owner) || devices.hasDigest(owner, "mobile");
  };
  const canOrganizeCapture = async (owner: string, model: EngineInfo | null) =>
    ownerPaired(owner) && await allowedCaptureModel(j.vault, owner, model);
  const mobileOrganizer = opts.assistant?.engine.isolatesMobile && opts.organize ? new Organizer({
    pending: async () => {
      const { exclude } = await mobileScope();
      const pending = j.inbox().filter((note) => note.fm.mobile_capture !== undefined && !isPrivate(note.path, exclude));
      if (!pending.length) return [];
      const model = await captureEngine();
      const owners = new Map<string, boolean>();
      const allowed = [];
      for (const note of pending) {
        const owner = mobileCaptureOwner(key, note.uid, note.fm.mobile_capture);
        if (!owner) continue;
        if (!owners.has(owner)) owners.set(owner, await canOrganizeCapture(owner, model));
        if (owners.get(owner)) allowed.push(note);
      }
      return allowed;
    },
    ready: async () => (await opts.assistant!.engine.available()).ok,
    idle: () => organizerIdle() && mobileTurns.size === 0,
    auto: capturesAuto,
    organize: async (paths) => {
      for (const target of paths) {
        const note = j.index.getNote(target);
        if (!note || note.type !== "capture") continue;
        const owner = mobileCaptureOwner(key, note.uid, note.fm.mobile_capture);
        const { scope, exclude } = await mobileScope();
        if (!owner || isPrivate(target, exclude)) continue;
        const sess = sessions.open("mobile", scope, "organize");
        sess.internet = false;
        let model: EngineInfo | null = null;
        const authorize = async () => {
          if (!await canOrganizeCapture(owner, model) || (await mobileScope()).scope !== scope) {
            throw new HttpError(409, "Cambió la privacidad o el permiso de Captura rápida");
          }
        };
        captureSessions.set(sess, { path: target, authorize });
        try {
          await opts.assistant!.engine.ask({
            message: organizePrompt([target], (await j.today()).date as string),
            conversation: "kio-ordena-movil", session: sess, daemonUrl: `http://127.0.0.1:${boundPort}`,
            authorizeModel: async (current) => { model = current; await authorize(); },
          });
        } catch { /* queda en Bandeja para la siguiente pasada */ }
        finally { sessions.close(sess.id); }
      }
    },
    now: () => Date.now(),
  }) : null;
  /** Consultas del móvil en marcha por conversación, aunque el móvil ya no esté escuchando. */
  const mobileTurns = new Map<string, Set<MobileTurn>>();
  const mobileStreams = new Set<{ abort: () => void }>();
  const mobileAssistantProgress = new WeakMap<AssistantSession, (tool: string) => void>();
  /** El móvil que llama, por la huella de su credencial (ya validada). */
  const deviceOf = (req: http.IncomingMessage) => credentialDigest(presentedKey(req.headers) ?? "");
  /** «Deshacer todo» desde el móvil: permiso, privacidad y cambios se comprueban en el mismo turno de escritura. */
  const undoMobileJob = (sessionId: string, owner: string): Promise<UndoRecord[]> => j.vault.exclusive(async () => {
    const job = async () => (await undo.list(Infinity)).filter((r) => r.sessionId === sessionId);
    const records = await job();
    if (!await mobileJobAllowed(j, undo, records, owner, (await mobileScope()).exclude)) throw new HttpError(404, "No existe");
    if (sessions.get(sessionId)) throw new HttpError(409, "Kio sigue con esa respuesta. Espera a que termine para deshacerla.");
    // Repetirlo tras perder la respuesta no vuelve a tocar nada: se contesta lo mismo.
    const warnings = records.some((r) => !r.undone) ? (await undo.undoSession(sessionId)).flatMap((r) => r.warnings ?? []) : [];
    return (await job()).map((r, i) => ({ ...mobileAction(r, [])!, ...(i === 0 && warnings.length ? { warnings } : {}) }));
  });
  /** Propuestas pendientes (o del estado pedido) que el móvil puede ver ahora mismo. */
  const mobileProposals = async (status: "pending" | "applied" | "rejected" | "failed", ex: string[]) =>
    (await j.proposals.list(status)).filter((pr) => mobileProposalVisible(pr, ex, (t) => j.index.resolve(t)));

  /* ───────── borradores de Kio y confirmaciones (JARV-79) ───────── */

  const fmLookup = (path: string) => j.index.getNote(path)?.fm;
  /** Borradores pendientes de confirmación de una conversación, del más antiguo al más reciente. */
  const stagedDrafts = async (conversation: string): Promise<Proposal[]> =>
    (await j.proposals.list("pending")).filter((pr) => pr.source === "assistant" && pr.conversation === conversation).sort((a, b) => a.id.localeCompare(b.id));
  const pendingStaged = async (conversation: string): Promise<Proposal | null> => (await stagedDrafts(conversation)).at(-1) ?? null;
  const latestStaged = async (conversation: string): Promise<Proposal | null> =>
    (await j.proposals.list()).filter((pr) => pr.source === "assistant" && pr.conversation === conversation).sort((a, b) => a.id.localeCompare(b.id)).at(-1) ?? null;
  const appliedProposalText = (proposal: Proposal) =>
    `Apliqué solo los cambios que confirmaste:\n${describeOps(proposal.ops, fmLookup).map((l) => `- ${l}`).join("\n")}\n\nPuedes deshacerlo todo desde esta misma respuesta.`;
  /** Texto determinista para una confirmación repetida: no vuelve a aplicar nada. */
  const stagedRetryReplyText = async (conversation: string, intent: "apply" | "reject"): Promise<string | null> => {
    const last = await latestStaged(conversation);
    if (!last) return null;
    if (intent === "apply" && last.status === "applied") {
      return `Estos cambios ya se habían aplicado; no se ha duplicado nada:\n${describeOps(last.ops, fmLookup).map((l) => `- ${l}`).join("\n")}`;
    }
    if (intent === "reject" && last.status === "rejected") return "Ese borrador ya estaba descartado; no se ha cambiado nada.";
    if (intent === "apply" && last.status === "failed") return `No apliqué nada: ese borrador ya no era válido (${last.error ?? "cambió el destino"}). Pídeme uno nuevo con lo que hay ahora.`;
    return null;
  };
  const confirmStaged = async (proposal: Proposal, intent: "apply" | "reject", opts: { sessionId: string; turn?: string; owner?: string }): Promise<string> => {
    if (intent === "reject") {
      try { await j.rejectProposal(proposal.id); }
      catch (e) { if (!(e instanceof VaultError && e.code === "invalid" && /ya está/.test(e.message))) throw e; }
      return "Descarté el borrador sin cambiar nada. Si quieres, dime otro plan o ajusto lo que necesites.";
    }
    try {
      await j.applyProposal(proposal.id, { sessionId: opts.sessionId, owner: opts.owner, ...(opts.turn ? { turn: opts.turn } : {}) });
      return appliedProposalText(proposal);
    } catch (e) {
      if (e instanceof VaultError) {
        if (e.code === "conflict") {
          await j.failProposal(proposal.id, e.message).catch(() => undefined);
          return `No apliqué ningún cambio porque el destino cambió desde que se hizo el borrador (${e.message}). Dime si quieres que prepare uno nuevo con lo que hay ahora.`;
        }
        if (/ya está aplicad/.test(e.message)) {
          return `Estos cambios ya se habían aplicado; no se ha duplicado nada:\n${describeOps(proposal.ops, fmLookup).map((l) => `- ${l}`).join("\n")}`;
        }
      }
      throw e;
    }
  };
  /** Lo último que dijo Kio, sin contar la respuesta a `turn` (un reintento del mismo mensaje). */
  const lastReply = async (conversation: string, turn?: string): Promise<string> =>
    (await hub.conversations.get(conversation))?.messages.findLast((m) => m.role === "assistant" && (!turn || m.turn !== turn))?.text ?? "";
  /** Para el modelo cuando el mensaje también confirmaba el borrador: ya está resuelto y solo queda el resto. */
  const confirmedContext = (outcome: string) =>
    `[Borrador anterior] El usuario acaba de confirmarlo y el servidor ya lo ha resuelto:\n${outcome}\nNo lo repitas ni vuelvas a pedir confirmación por él: atiende solo el mensaje.`;
  /** Añade al texto de Kio el borrador exacto cuando el servidor retuvo sus escrituras. */
  const withStagedPreview = async (answer: string, sess: AssistantSession): Promise<string> => {
    if (!sess.stagedProposalId) return answer;
    const p = await j.proposals.get(sess.stagedProposalId);
    if (!p || p.status !== "pending") return answer;
    return `${answer}${stagedPreviewText(p.ops, fmLookup)}`;
  };
  /** Plazos dichos por el usuario en el plan en curso. Se llama antes de `setPlanning`, que cambia el estado anterior. */
  const conversationDeadlines = async (conversation: string, message: string, hasOldDraft: boolean): Promise<string[] | undefined> => {
    const conv = await hub.conversations.get(conversation);
    let said: string[] = [];
    let reply = "";
    for (const m of conv && (conv.planning || hasOldDraft) ? conv.messages : []) {
      if (m.role !== "user") { reply = m.text; continue; }
      // Lo anterior a la última confirmación o descarte pertenece a otro plan.
      const rest = confirmationRest(m.text);
      if (confirmationIntent(m.text, reply) !== null) said = [];
      else if (rest !== null) said = [rest];
      else said.push(m.text);
    }
    return planDeadlines([...said, message], j.today_());
  };

  /** Fija qué puede hacer Kio en este turno según los permisos elegidos, y deja apuntado si sigue un plan abierto. */
  const setWriteMode = async (sess: AssistantSession, conversation: string, message: string, capture: boolean, permissions: KioPermissions, draft: Proposal | null): Promise<void> => {
    if (capture) {
      sess.writeMode = "direct";
      return hub.conversations.setPlanning(conversation, false);
    }
    const concrete = isPlainOrder(message);
    const planning = !!(await hub.conversations.get(conversation))?.planning;
    // Un ajuste o una elección deja obsoleto el borrador anterior; otra respuesta, en cuanto Kio cambie algo.
    if (draft && looksLikeChoiceOrRevision(message)) await j.rejectProposal(draft.id).catch(() => undefined);
    else if (draft && !concrete) sess.replacesDraft = draft.id;
    sess.permissions = permissions;
    sess.concreteOrder = concrete;
    sess.writeMode = permittedWriteMode(permissions, message, { planning, draft: !!draft });
    // Antes de `setPlanning`, que cambia el estado anterior.
    if (sess.writeMode === "confirm" || (sess.writeMode === "direct" && !concrete && (planning || draft))) {
      sess.planDeadlines = await conversationDeadlines(conversation, message, !!draft);
    }
    await hub.conversations.setPlanning(conversation, sess.writeMode === "confirm" && !concrete);
  };

  /** Los permisos solo se le cuentan al modelo si en este turno puede cambiar algo. */
  const changesContext = (sess: AssistantSession) => sess.permissions && sess.writeMode !== "readonly" && permissionsContext(sess.permissions);

  const profilePayload = async () => {
    const profile = await j.profile();
    const state = await interviews.read();
    return { profile, interview: state ? interviewView(state, profile) : null };
  };

  /** Turno de escritorio compartido por /api/assistant/ask y la cola de capturas. */
  const desktopTurn = async (i: {
    message: string;
    conversation: string;
    context?: unknown;
    capture: boolean;
    origin: SessionOrigin;
    surface: string;
    /** Credencial de otro ordenador: la sesión deja de actuar si se desconecta. */
    credential?: string;
    attachments?: AttachmentInput[];
    onSession?: (sess: AssistantSession) => Promise<void> | void;
    onBegin?: (conversation: string) => Promise<void> | void;
  }): Promise<{ answer: string; choices: Choice[]; stored: MessageView; conversation: string }> => {
    const sess = sessions.open("full", "", i.origin);
    try {
      sess.request = i.message;
      sess.hasAttachments = (i.attachments?.length ?? 0) > 0;
      sess.capture = i.capture;
      if (i.credential !== undefined) askedWith.set(sess, i.credential);
      await i.onSession?.(sess);
      const turn = await hub.begin({
        conversation: i.conversation, message: i.message, surface: i.surface, session: sess, model: await engineModel(),
        attachments: (i.attachments ?? []).map(({ id, name, kind }) => ({ id, name, kind })),
      });
      sess.conversation = turn.conversation;
      openUrls(sess, turn.conversation, urlsIn([i.message, ...(i.attachments ?? []).map((f) => f.head)].join("\n")));
      const openInterview = i.origin === "user" && !i.capture ? await interviews.read() : null;
      const inInterview = !!openInterview && openInterview.conversation === turn.conversation;
      if (inInterview) {
        sess.interview = true;
        sess.internet = false;
      }
      await i.onBegin?.(turn.conversation);
      let confirmed = "";
      try {
        await j.log.record("ai.request", null, { sessionId: sess.id, chars: i.message.length });
        let request = i.message;
        if (inInterview) {
          sess.writeMode = "direct";
        } else {
          const rest = i.capture || sess.hasAttachments ? null : confirmationRest(i.message);
          const draft = rest === null ? null : await pendingStaged(turn.conversation);
          if (rest !== null && draft) {
            confirmed = await confirmStaged(draft, "apply", { sessionId: sess.id });
            await hub.conversations.setPlanning(turn.conversation, false);
            request = rest;
          }
          await setWriteMode(sess, turn.conversation, request, i.capture, (await hub.settings()).permissions, confirmed ? null : await pendingStaged(turn.conversation));
        }
        if (inInterview) await hub.conversations.setPlanning(turn.conversation, false);
        const prior = turn.conversation === INITIATIVE_CHAT ? (await hub.conversations.get(INITIATIVE_CHAT))?.messages.at(-2) : null;
        const suggestion = prior?.surface === "initiative" && prior.role === "assistant"
          ? `[Tu sugerencia anterior, solo como contexto] ${prior.text}` : undefined;
        const context = [inInterview ? interviewContext(openInterview!) : "", confirmed && confirmedContext(confirmed), changesContext(sess), i.capture && CAPTURE_CONTEXT, suggestion, hub.contextLine(i.context, exclude)].filter(Boolean).join("\n") || undefined;
        const { answer: rawAnswer } = await opts.assistant!.engine.ask({
          message: request, conversation: turn.conversation, session: sess, daemonUrl: `http://127.0.0.1:${boundPort}`,
          context,
          attachments: i.attachments, onEvent: turn.onEvent, signal: turn.signal,
        });
        const citationRules = matchingSourceRules(parseSourceRules(j.memory.sharedPreferences().map((m) => m.text)), [i.message]);
        let answer = filterCitationsInAnswer(rawAnswer, citationRules);
        answer = await withStagedPreview(answer, sess);
        if (confirmed) answer = `${confirmed}\n\n${answer}`;
        const after = inInterview ? await interviews.read() : null;
        if (after) answer = interviewAnswer(answer, after);
        const choices = extractChoices(answer);
        const { message: stored } = await turn.done(answer, choices);
        await journal.record({ sessionId: sess.id, request: i.message, hidden: await journalHidden() }).catch(() => undefined);
        return { answer, choices, stored, conversation: turn.conversation };
      } catch (e) {
        const text = e instanceof Error ? e.message : String(e);
        await turn.fail(confirmed ? `${confirmed}\n\n${text}` : text);
        throw e;
      }
    } finally {
      sessions.close(sess.id);
    }
  };

  /* ───────── capturas rápidas en segundo plano (JARV-91) ───────── */

  const captureComputerKeys = new Map<string, string>();
  const QUEUE_FILE = "capture-queue.json";
  const existingLiteral = (path: string): CaptureResult => {
    const note = j.index.getNote(path);
    const kind = note?.type === "task" ? "task" : note?.type === "note" ? "note" : "capture";
    const parked = kind === "capture" && !!note?.fm.parked;
    const message = kind === "task" ? "Tarea creada" : kind === "note" ? "Nota creada" : parked ? "Guardado para después del foco" : "Guardado en Bandeja";
    return { kind: kind as CaptureResult["kind"], path, message, parked, warnings: [] };
  };
  /** Guarda el texto tal cual con el identificador del encargo: si un corte dejó la nota ya escrita, se reconoce y no se duplica. */
  const captureLiteral = async (job: CaptureJob): Promise<CaptureResult> => {
    const id = job.id.toUpperCase();
    const saved = j.index.getNoteByUid(id);
    if (saved) return existingLiteral(saved.path);
    try { return await j.capture(job.text, { natural: true, id }); }
    catch (e) {
      if (!(e instanceof VaultError) || e.code !== "invalid") throw e;
      // Un texto que la captura no sabe interpretar tampoco se pierde ni atasca la cola.
      return existingLiteral((await j.createNote({ title: "Captura", type: "capture", body: `${job.text}\n`, fm: { id } })).path);
    }
  };
  const captureActions = async (sessionId: string): Promise<CaptureActionInfo> => {
    const records = (await undo.list(2000)).filter((r) => r.sessionId === sessionId);
    const chronological = [...records].reverse();
    let path: string | null = null;
    const summaries: string[] = [];
    for (const rec of chronological) {
      if (rec.summary) summaries.push(rec.summary);
      if (!path) {
        const useful = rec.files.find((f) => f.beforeText === null && f.afterHash !== null)
          ?? rec.files.find((f) => f.afterHash !== null); // lo que mandó a la papelera no se puede abrir
        if (useful?.path) path = useful.path;
      }
    }
    const events = j.index.events({ kinds: ["ai.action", "ai.routine"], limit: 5000 })
      .filter((e) => (e.data as { sessionId?: unknown }).sessionId === sessionId).reverse();
    let extra = 0;
    for (const ev of events) {
      const data = ev.data as Record<string, unknown>;
      if (ev.kind === "ai.routine") {
        const op = data.op;
        if (op !== "create" && op !== "update" && op !== "delete") continue;
        extra++;
        const title = typeof data.title === "string" ? data.title : "";
        const label = op === "create" ? "Crear rutina" : op === "update" ? "Actualizar rutina" : "Quitar rutina";
        summaries.push(title ? `${label} «${title}»` : label);
        continue;
      }
      if (data.level !== "auto" || data.staged === true) continue;
      if (typeof data.undoId === "string" && data.undoId) continue;
      const tool = typeof data.tool === "string" ? data.tool : "";
      if (!tool || tool === "create_routine" || tool === "update_routine" || tool === "delete_routine") continue;
      extra++;
    }
    return { undoIds: records.map((r) => r.id), summaries, path, any: records.length > 0 || extra > 0 };
  };
  const captureNotification = (result: CaptureOutcome): Notification | null => {
    const line = result.text.replace(/\*\*|__|`/g, "").replace(/\s+/g, " ").trim();
    const short = line.length > 160 ? `${line.slice(0, 159)}…` : line;
    if (!short) return null;
    return {
      id: `capture:${result.id}`, kind: "digest", title: "Kio",
      body: result.status === "reply" ? `Tiene una respuesta para ti: ${short}` : short,
      paths: result.path ? [result.path] : [],
    };
  };
  const sendCaptureNotification = async (result: CaptureOutcome): Promise<void> => {
    if (hub.webForeground()) return;
    const notification = captureNotification(result);
    if (!notification) return;
    try {
      const config = parseNotifyConfig(await j.vault.readInternal("notifications.json"));
      if (!config.desktop) return;
      if (opts.capture?.notify) { await opts.capture.notify(notification); return; }
      if (!opts.capture?.desktopNotifications) return;
      await desktopChannel().send(notification);
    } catch { /* un aviso fallido no afecta a la captura */ }
  };
  const captureQueue = new CaptureQueue({
    read: () => j.vault.readInternal(QUEUE_FILE),
    write: (text) => j.vault.writeInternal(QUEUE_FILE, text),
    quarantine: async (raw) => {
      const stamp = new Date().toISOString().replace(/[:.]/g, "-");
      let name = `capture-queue.broken-${stamp}.json`;
      for (let n = 1; await j.vault.readInternal(name) !== null; n++) name = `capture-queue.broken-${stamp}-${n}.json`;
      await j.vault.writeInternal(name, raw);
      await j.vault.removeInternal(QUEUE_FILE);
    },
    now: () => j.now().getTime(),
    newId: () => ulid().toLowerCase(),
    // Un foco empezado mientras esperaba: la captura se aparta hasta que termine, como al enviarla durante el foco.
    available: async () => !!opts.assistant && !j.focusState().active && (await opts.assistant.engine.available().catch(() => ({ ok: false }))).ok,
    idle: organizerIdle,
    computerAllowed: (jobId) => {
      const key = captureComputerKeys.get(jobId);
      return !!key && computerCredential(key);
    },
    run: async (job, hooks): Promise<CaptureTurnOutcome> => {
      await loadExclude();
      const credential = job.computer ? captureComputerKeys.get(job.id) : undefined;
      if (job.computer && (!credential || !computerCredential(credential))) throw new Error("Ese ordenador ya no está conectado");
      organizer?.noteUserActivity();
      mobileOrganizer?.noteUserActivity();
      const result = await desktopTurn({
        message: job.text, conversation: job.conversation, context: job.context, capture: true,
        origin: job.computer ? "computer" : "user", surface: "capture", credential,
        onSession: async (sess) => { await hooks.sessionStarted(sess.id); },
        onBegin: async (conv) => { await hooks.turnStarted(conv); },
      });
      return {
        answer: result.answer.trim() === NO_TEXT ? "" : result.answer,
        asks: result.choices.length > 0 || (result.stored.proposals?.length ?? 0) > 0,
      };
    },
    literal: captureLiteral,
    actions: captureActions,
    hide: (conversation, hidden) => hub.conversations.setHidden(conversation, hidden),
    interrupted: async (conversation, undoIds) => {
      await hub.conversations.append(conversation, {
        role: "assistant",
        text: "Kioku se cerró a medias mientras Kio atendía esta captura. Lo que ya había hecho sigue en Actividad y puedes deshacerlo; no se repetirá.",
        error: true,
        ...(undoIds.length ? { actions: undoIds } : {}),
      });
    },
    finish: async (result) => {
      captureComputerKeys.delete(result.id);
      j.bus.emit("change", { kind: "capture.result", result });
      await sendCaptureNotification(result);
    },
  });

  const allowedHosts = new Set((opts.allowedHosts ?? []).map((h) => h.trim().toLowerCase()).filter(Boolean));
  const savedHost = savedRemoteHost(j.vault.root);
  if (savedHost) allowedHosts.add(savedHost);
  const privateConnection = new PrivateConnection(j.vault.root, opts.connectionRunner);
  const updates = opts.updates ?? new UpdateManager({ home: j.vault.root, appRoot: path.resolve(import.meta.dirname, "..", ".."), autoCheck: false });
  const unsubUpdates = updates.subscribe((status) => { j.bus.emit("change", { kind: "update", status }); });
  let mobileConfig: string[] = []; // carpetas privadas del móvil (`mobile.json`); se refresca en cada petición del rol `mobile`
  let mobileExclude: string[] = []; // lo anterior + actividades y tareas ligadas a algo privado
  /** Adjuntos recién subidos por cada móvil: se pueden previsualizar antes de que la nota que los enlaza se guarde. */
  const mobileUploads = new Map<string, Map<string, number>>();
  const MOBILE_UPLOAD_MS = 10 * 60_000;
  const rememberMobileUpload = (owner: string, rel: string): void => {
    const m = mobileUploads.get(owner) ?? new Map<string, number>();
    const now = Date.now();
    for (const [p, until] of m) if (until <= now) m.delete(p);
    m.set(rel, now + MOBILE_UPLOAD_MS);
    mobileUploads.set(owner, m);
  };
  const wasMobileUpload = (owner: string, rel: string): boolean => {
    const m = mobileUploads.get(owner);
    const until = m?.get(rel);
    if (until === undefined) return false;
    if (until <= Date.now()) { m!.delete(rel); return false; }
    return true;
  };
  /** Carpetas privadas más las actividades ocultas según el estado actual del índice (no el de la última petición). */
  const currentExclude = () => [...mobileConfig, ...hiddenForMobile(j, mobileConfig)];
  // Cada cliente SSE lleva su rol: el móvil solo recibe eventos de notas visibles.
  const sseClients = new Map<http.ServerResponse, Role>();
  const sseCredentials = new Map<http.ServerResponse, string>();
  // Caché de /api/graph: se vacía al cambiar el índice y la clave lleva el ámbito de privacidad (nunca se mezclan sesiones).
  const graphCache = new Map<string, ReturnType<Index["graph"]>>();
  let graphRevision = "";
  j.bus.on("change", (ev) => {
    const data = `data: ${JSON.stringify(ev)}\n\n`;
    // Las relaciones de una actividad pueden cambiar con el flujo abierto: la visibilidad se calcula con cada evento.
    let exclude: string[] | null = null;
    for (const [c, role] of sseClients) {
      const credential = sseCredentials.get(c);
      if (role === "mobile" || credential !== undefined) {
        let paired = false;
        try { paired = role === "mobile" ? mobileCredential(credential) : computerCredential(credential); }
        catch { /* Registro inválido: cerrar ese móvil, sin alterar el resultado de una escritura ya realizada. */ }
        if (!paired) { c.end(); sseClients.delete(c); sseCredentials.delete(c); continue; }
      }
      // Otro ordenador no recibe órdenes del equipo principal (navegar su escritorio, estado de actualizaciones).
      if (role === "full" && credential !== undefined && (ev.kind === "navigate" || ev.kind === "update")) continue;
      // El resultado de una captura rápida solo llega al escritorio con rol completo; nunca al móvil.
      if (ev.kind === "capture.result" && role !== "full") continue;
      if (role === "full" || mobileEvent(ev, (exclude ??= currentExclude()))) c.write(data);
    }
  });
  const keepAlive = setInterval(() => { for (const c of sseClients.keys()) c.write(": ka\n\n"); }, 25_000);
  keepAlive.unref();

  let boundPort = 0;
  const key = opts.key ?? newKey();
  // Estas rutas se autentican con el token de sesión del asistente (la jaula comparte red y no conoce la clave).
  const BEARER_ROUTES = new Set(["/api/assistant/tools/list", "/api/assistant/tools/call", "/api/assistant/memory/context"]);

  const sendJson = (res: http.ServerResponse, status: number, body: unknown) => {
    const text = JSON.stringify(body);
    res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
    res.end(text);
  };

  /** Sesión del asistente a partir de «Authorization: Bearer …»; sin token válido nada se ejecuta. */
  function bearer(req: http.IncomingMessage) {
    const m = /^Bearer ([0-9a-f]{64})$/.exec(req.headers.authorization ?? "");
    const sess = sessions.byToken(m?.[1]);
    if (!sess) throw new HttpError(401, "Token de asistente ausente o caducado");
    return sess;
  }

  /** Quién es el que llama: la clave completa, la del móvil (releída del disco: revocar es inmediato) o nadie. */
  function roleOf(req: http.IncomingMessage): Role | "companion" | "computer" | null {
    const given = presentedKey(req.headers);
    if (keyMatches(key, given)) return "full";
    if (mobileCredential(given)) return "mobile";
    if (computerCredential(given)) return "computer";
    // Compañero de escritorio: credencial propia, acotada por lista blanca a conversar, ver el estado y confirmar.
    const ck = readCompanionKey(j.vault.root);
    return ck && keyMatches(ck, given) ? "companion" : null;
  }

  /**
   * Modelo del asistente (solo escritorio): estado real, guardar y «heredar»; y, en `/credential`, pegar o quitar la clave de API
   * del proveedor (almacén de Kioku fuera de la bóveda). Rol completo comprobado antes de leer o escribir nada; la lista blanca
   * del móvil y la del compañero ya lo deniegan, y el token Bearer de sesión no abre esta ruta. La clave solo entra (PUT): ninguna
   * respuesta, error ni log lleva el valor, solo el estado (nombre de la variable y de dónde sale).
   */
  async function assistantModel(method: string, role: Role, body: Record<string, unknown>, res: http.ServerResponse, credential = false): Promise<void> {
    if (role !== "full") throw new HttpError(403, "El modelo del asistente se gestiona solo desde el portátil");
    if (credential ? method !== "PUT" && method !== "DELETE" : method !== "GET" && method !== "PUT") throw new HttpError(405, "Método no permitido");
    const engine = opts.assistant?.engine;
    if (!engine) throw new HttpError(503, "El asistente no está configurado en este daemon");
    const management = engine.modelManagement;
    if (!management) throw new HttpError(503, "Este motor del asistente no permite gestionar el modelo desde Kioku: fíjalo en .kioku/assistant.json o en ~/.hermes/config.yaml");
    try {
      const state = credential
        ? method === "PUT" ? await management.saveCredential(body) : await management.removeCredential(body)
        : method === "GET" ? await management.state() : Object.keys(body).length === 1 && body.inherit === true ? await management.reset() : await management.save(body);
      // Solo lo detectado (binarios y credenciales presentes): no ejecuta Hermes ni Docker.
      const readiness = await engine.available().catch(() => ({ ok: false, reason: "No se pudieron comprobar los requisitos del asistente" }));
      if (method !== "GET") hub.engineChanged(await engine.describe?.().catch(() => null) ?? null);
      return sendJson(res, 200, { ...state, readiness });
    } catch (e) {
      if (e instanceof ModelConfigError) throw new HttpError(400, e.message);
      if (e instanceof ModelManagementError) throw new HttpError(409, e.message);
      throw e;
    }
  }

  async function api(req: http.IncomingMessage, res: http.ServerResponse, url: URL, role: Role, companion = false, admin = true): Promise<void> {
    const m = req.method ?? "GET";
    const p = url.pathname;
    const q = url.searchParams;
    // Un segundo ordenador lo hace todo con tu conocimiento, pero no administra el equipo principal (dispositivos, conexión,
    // actualizaciones, modelo y claves de Kio, su escritorio): así, si se pierde, basta con desconectarlo.
    if (!admin && adminRoute(p, q)) throw new HttpError(403, "Esto solo se gestiona en el ordenador principal de Kioku");
    if (role === "mobile" && (p === "/api/assistant/profile" || p.startsWith("/api/assistant/interview"))) throw new HttpError(404, "No existe");
    if (companion && !companionAllowed(m, p)) throw new HttpError(403, "Eso no se puede hacer desde el compañero de escritorio: hazlo en Kioku");
    if (role === "mobile" && !mobileAllowed(m, p)) throw new HttpError(403, "Eso no se puede hacer desde el móvil: hazlo en el portátil");
    if (role === "mobile") {
      try { mobileConfig = parseMobileConfig(await j.vault.readInternal("mobile.json")); }
      catch (e) { throw new HttpError(503, (e as Error).message); }
      mobileExclude = currentExclude();
    }
    if (p === "/api/attachment" && m === "POST") {
      // Imagen o PDF pegado/arrastrado a una nota: en crudo, con el nombre original en una cabecera.
      if (role !== "full" && role !== "mobile") throw new HttpError(403, "Los adjuntos se suben desde Kioku");
      if (role === "mobile" && isPrivate(`${ATTACHMENTS_FOLDER}/adjunto.png`, mobileExclude)) {
        throw new HttpError(403, "La carpeta de adjuntos es privada en el Mac");
      }
      const raw = await readBody(req, "application/octet-stream", MAX_NOTE_ATTACHMENT_BYTES, "El archivo es demasiado grande (máximo 20 MB)");
      let name = "";
      try { name = decodeURIComponent(String(req.headers["x-file-name"] ?? "")); } catch { /* nombre ilegible */ }
      try {
        const saved = await j.addAttachment(raw, name);
        if (role === "mobile") rememberMobileUpload(credentialDigest(presentedKey(req.headers) ?? ""), saved.path);
        return sendJson(res, 200, saved);
      } catch (e) {
        if (e instanceof VaultError) throw new HttpError(e.code === "exists" ? 409 : e.code === "not-found" ? 404 : 400, e.message);
        throw e;
      }
    }
    if (p === "/api/assistant/attachments" && m === "POST") {
      // Un archivo para Kio: va en crudo (no en JSON), con el nombre en una cabecera.
      if (role !== "full") throw new HttpError(403, "Los archivos solo se pasan a Kio desde el ordenador");
      const raw = await readBody(req, "application/octet-stream", MAX_ATTACHMENT_BYTES, "El archivo es demasiado grande (máximo 20 MB)");
      let name = "";
      try { name = decodeURIComponent(String(req.headers["x-file-name"] ?? "")); } catch { /* nombre ilegible */ }
      return sendJson(res, 200, await attachments.add(raw, name, req.headers["x-kind"] === "selection").catch(badRequest));
    }
    const body = m === "GET" ? {} : await readJson(req);
    // Lo privado no existe para el móvil: al leerlo, 404; al escribirlo, 403. Y lo que sale de cualquier lectura va filtrado.
    if (role === "mobile" && touchesPrivate([q, body], mobileExclude)) {
      // Mover o terminar una actividad oculta responde como si no existiera, igual que una lectura.
      const absent = m === "GET" || p === "/api/calendar/move" || p === "/api/calendar/finish" || p === "/api/calendar/area";
      throw new HttpError(absent ? 404 : 403, absent ? "No existe" : "Esa carpeta es privada y no se toca desde el móvil");
    }
    const send = role === "mobile" ? (r: http.ServerResponse, status: number, b: unknown) => sendJson(r, status, mobileView(p, b, mobileExclude)) : sendJson;
    const skip = role === "mobile" ? (x: string) => isPrivate(x, mobileExclude) : undefined;

    // Calendarios externos de solo lectura (ICS): gestionar suscripciones es solo del Mac (rol completo), nunca del móvil.
    if (p === "/api/calendar/subscriptions" || p.startsWith("/api/calendar/subscriptions/")) {
      if (role !== "full") throw new HttpError(403, "Los calendarios externos se gestionan solo desde el ordenador (rol completo)");
      if (!externalCalendars) throw new HttpError(503, "Los calendarios externos no están disponibles en este servidor");
      try {
        if (p === "/api/calendar/subscriptions" && m === "GET") return sendJson(res, 200, await externalCalendars.list());
        if (p === "/api/calendar/subscriptions/test" && m === "POST") return sendJson(res, 200, await externalCalendars.test(body.url));
        if (p === "/api/calendar/subscriptions" && m === "POST") return sendJson(res, 200, await externalCalendars.add(body));
        if (p === "/api/calendar/subscriptions/update" && m === "POST") return sendJson(res, 200, await externalCalendars.update(body));
        if (p === "/api/calendar/subscriptions/remove" && m === "POST") { await externalCalendars.remove(body.id); return sendJson(res, 200, { ok: true }); }
        if (p === "/api/calendar/subscriptions/refresh" && m === "POST") {
          const result = await externalCalendars.refresh(body.id);
          return sendJson(res, 200, Array.isArray(result) ? { subscriptions: result } : { subscription: result });
        }
        throw new HttpError(405, "Método no permitido");
      } catch (e) {
        if (e instanceof ExternalCalendarError) throw new HttpError(e.status, e.message);
        throw e;
      }
    }

    const isLocalHost = (h: string | undefined) => h === `127.0.0.1:${boundPort}` || h === `localhost:${boundPort}`;
    if (p === "/api/backups" || p.startsWith("/api/backups/")) {
      if (companion || role !== "full" || !isLocalHost(req.headers.host)) throw new HttpError(403, "Las copias de seguridad solo se gestionan desde el ordenador principal de Kioku");
      try {
        if (p === "/api/backups" && m === "GET") return sendJson(res, 200, await backups.status());
        if (p === "/api/backups/config" && m === "PUT") {
          if (!("folder" in body) || (body.folder !== null && typeof body.folder !== "string")) throw new HttpError(400, "Indica una carpeta o null para apagar las copias");
          return sendJson(res, 200, await backups.configure(body.folder as string | null));
        }
        if (p === "/api/backups/run" && m === "POST") {
          const r = await backups.runBackupNow();
          return sendJson(res, 200, { ok: true, ...r });
        }
        if (p === "/api/backups/preview" && m === "GET") {
          const source = q.get("source") || undefined;
          return sendJson(res, 200, await backups.previewRestore(q.get("name") ?? "", source));
        }
        if (p === "/api/backups/restore" && m === "POST") {
          if (typeof body.name !== "string") throw new HttpError(400, "Falta el nombre de la copia");
          const source = typeof body.source === "string" && body.source ? body.source : undefined;
          const r = await backups.prepareRestore(body.name, body.confirm, source);
          sendJson(res, 200, { ok: true, ...r, restarting: !!opts.onRestorePrepared });
          if (opts.onRestorePrepared) {
            const cb = opts.onRestorePrepared;
            setTimeout(() => { void Promise.resolve(cb(r.prepared)).catch(() => undefined); }, 300);
          }
          return;
        }
        if (p === "/api/backups/accept" && m === "POST") {
          if (typeof body.name !== "string") throw new HttpError(400, "Falta el nombre de la copia");
          return sendJson(res, 200, { ok: true, ...await backups.acceptReference(body.name) });
        }
        if (p === "/api/backups/restart" && m === "POST") {
          const st = await backups.status();
          if (!st.pendingRestore) throw new HttpError(400, "No hay ninguna restauración pendiente");
          sendJson(res, 200, { ok: true, restarting: !!opts.onRestorePrepared });
          if (opts.onRestorePrepared) {
            const cb = opts.onRestorePrepared;
            setTimeout(() => { void Promise.resolve(cb({
              backupName: st.pendingRestoreInfo?.backupName ?? "", restoredDir: st.pendingRestoreInfo?.restoredDir ?? "",
              previousDir: "", preRestoreBackupName: st.pendingRestoreInfo?.preRestoreBackupName ?? "", journalPath: "",
            })).catch(() => undefined); }, 300);
          }
          return;
        }
        if (p === "/api/backups/cancel" && m === "POST") {
          return sendJson(res, 200, { ok: true, status: await backups.cancelPendingRestore() });
        }
        if (p === "/api/backups/notice/dismiss" && m === "POST") {
          return sendJson(res, 200, { ok: true, status: await backups.dismissRestoreNotice() });
        }
        if (p === "/api/backups/remove-unverified" && m === "POST") {
          if (typeof body.name !== "string") throw new HttpError(400, "Falta el nombre de la copia");
          return sendJson(res, 200, { ok: true, status: await backups.removeUnverified(body.name) });
        }
        throw new HttpError(405, "Método no permitido");
      } catch (e) {
        if (e instanceof BackupError) throw new HttpError(e.status, e.message);
        throw e;
      }
    }
    if (p === "/api/connections/status" && m === "GET") {
      if (role !== "full") throw new HttpError(403, "Las conexiones se gestionan desde el ordenador");
      const localAdmin = isLocalHost(req.headers.host);
      return sendJson(res, 200, { ...await privateConnection.status(boundPort, allowedHosts), localAdmin });
    }
    if (p === "/api/connections/configure" && m === "POST") {
      if (role !== "full" || !isLocalHost(req.headers.host)) throw new HttpError(403, "Abre Kioku en el propio ordenador para configurar su conexión");
      if (body.confirm !== true) throw new HttpError(400, "Confirma que quieres activar el proxy privado de esta instancia");
      const previous = savedRemoteHost(j.vault.root);
      const host = await privateConnection.configure(boundPort);
      if (previous && !(opts.allowedHosts ?? []).includes(previous)) allowedHosts.delete(previous);
      allowedHosts.add(host);
      return sendJson(res, 200, { ...await privateConnection.status(boundPort, allowedHosts), localAdmin: true });
    }
    if (p === "/api/connections/probe" && m === "POST") {
      if (role !== "full" || !isLocalHost(req.headers.host)) throw new HttpError(403, "Abre Kioku en el propio ordenador para comprobar su acceso privado");
      return sendJson(res, 200, await privateConnection.probe(boundPort, allowedHosts, opts.connectionProbeFetch));
    }

    if (p === "/api/update" || p.startsWith("/api/update/")) {
      if (role !== "full") throw new HttpError(403, "Las actualizaciones se gestionan desde el ordenador");
      const localAdmin = isLocalHost(req.headers.host);
      if (p === "/api/update/status" && m === "GET") return sendJson(res, 200, { ...await updates.status(), localAdmin });
      if (p === "/api/update/check" && m === "POST") return sendJson(res, 200, { ...await updates.checkNow(), localAdmin });
      if (p === "/api/update/install" && m === "POST") {
        if (!localAdmin) throw new HttpError(403, "Abre Kioku en el propio ordenador para actualizarlo");
        if (body.confirm !== true) throw new HttpError(400, "Confirma que quieres actualizar Kioku ahora");
        const expectedCommit = typeof body.commit === "string" ? body.commit : undefined;
        return sendJson(res, 202, { ...await updates.startInstall(expectedCommit), localAdmin });
      }
      throw new HttpError(405, "Método no permitido");
    }

    if (p === "/api/devices" || p.startsWith("/api/devices/")) {
      if (role !== "full") throw new HttpError(403, "Los dispositivos se gestionan desde el ordenador");
      if (p === "/api/devices" && m === "GET") return sendJson(res, 200, { devices: devices.list(), legacyPaired: !!readMobileKey(j.vault.root) });
      if (p === "/api/devices/enrollments" && m === "POST") return sendJson(res, 201, devices.enrollment("access" in body ? body.access : "mobile"));
      const match = /^\/api\/devices\/([0-9a-f]{32})$/.exec(p);
      if (match && m === "DELETE") {
        const digest = devices.revoke(match[1]);
        for (const [client, credential] of sseCredentials) if (credentialDigest(credential) === digest) {
          client.end(); sseCredentials.delete(client); sseClients.delete(client);
        }
        await opts.push?.removeOwner(digest);
        return sendJson(res, 200, { revoked: true });
      }
      throw new HttpError(405, "Método no permitido");
    }

    if (p === "/api/assistant/model/options" || p === "/api/assistant/model/select") {
      // Elegir entre lo ya configurado. Lo puede pedir también el compañero: su credencial sigue sin ver ni tocar claves ni direcciones.
      if (role !== "full") throw new HttpError(403, "El modelo del asistente se gestiona solo desde el portátil");
      const picker = opts.assistant?.engine.modelPicker;
      if (!picker) throw new HttpError(503, "Este motor del asistente no permite cambiar de modelo desde el chat");
      try {
        if (p.endsWith("/options") && m === "GET") return sendJson(res, 200, await picker.options());
        if (p.endsWith("/select") && m === "POST") {
          const r = await picker.select(body);
          const engine = await opts.assistant!.engine.describe?.().catch(() => null) ?? null;
          if (!r.needsConfirm) hub.engineChanged(engine);
          return sendJson(res, 200, { ...r, engine });
        }
        throw new HttpError(405, "Método no permitido");
      } catch (e) {
        if (e instanceof ModelConfigError) throw new HttpError(400, e.message);
        if (e instanceof ModelManagementError) throw new HttpError(409, e.message);
        throw e;
      }
    }
    if (p === "/api/assistant/web") {
      // Internet para Kio: encender o apagar y la clave opcional del buscador (solo entra; nunca se devuelve).
      if (role !== "full") throw new HttpError(403, "Internet para Kio se gestiona solo desde el portátil");
      if (m === "PUT" && typeof body.enabled === "boolean" && Object.keys(body).length === 1) await web.setEnabled(body.enabled);
      else if (m === "PUT" && typeof body.browser === "boolean" && Object.keys(body).length === 1) await web.setBrowser(body.browser);
      else if ((m === "PUT" || m === "DELETE") && (body.provider === "tavily" || body.provider === "brave")) {
        try { await (m === "PUT" ? web.saveKey(body.provider, body.value) : web.removeKey(body.provider)); }
        catch (e) { if (e instanceof ModelConfigError) throw new HttpError(400, e.message); throw e; }
      } else if (m !== "GET") throw new HttpError(400, "Petición no válida");
      return sendJson(res, 200, await web.settings());
    }
    if (p === "/api/assistant/model") return assistantModel(m, role, body, res);
    if (p === "/api/assistant/model/credential") return assistantModel(m, role, body, res, true);

    if (m === "GET") {
      const mobileLibrary = role === "mobile" && q.get("collection") === "notes";
      switch (p) {
        case "/api/health": return q.has("vault") ? send(res, 200, { ok: true, vaultId: await backups.vaultId() }) : send(res, 200, { ok: true });
        case "/api/session": return send(res, 200, companion ? { role: "companion" } : { role, admin: role === "full" && admin });
        // Cómo se dibuja a Kio (diseño, forma y color del bot): lo único del compañero que el móvil necesita para
        // mostrar el mismo que el usuario eligió en el escritorio. Nada de modo, posición ni conversación.
        case "/api/kio-look": {
          const c = await hub.settings();
          return send(res, 200, { appearance: c.appearance, animation: c.animation, size: c.size, furShape: c.furShape, furColor: c.furColor });
        }
        case "/api/assistant/state": {
          const engine = opts.assistant ? await opts.assistant.engine.describe?.().catch(() => null) ?? null : null;
          return send(res, 200, { ...(await hub.state()), engine });
        }
        case "/api/assistant/engine": {
          // Solo qué modelo y si corre en este equipo: lo justo para decidir si avisar de privacidad (también en el móvil).
          const e = await captureEngine();
          const info = e ? { model: e.model, local: e.local, origin: e.local ? null : e.origin } : { model: null, local: false, origin: null };
          if (role !== "mobile") return send(res, 200, info);
          const captureModel = captureModelID(e);
          const saved = await savedCaptureConsent(j.vault, credentialDigest(presentedKey(req.headers)!));
          const captureAllowed = saved !== null && saved === captureModel;
          return send(res, 200, { ...info, captureModel, captureAllowed, captureConsentSaved: saved !== null, captureOrganizer: !!mobileOrganizer });
        }
        case "/api/assistant/conversation": {
          if (role !== "mobile") return send(res, 200, await hub.conversation(q.get("id") ?? undefined));
          // El móvil solo abre las suyas y siempre por id: la activa del escritorio puede citar carpetas privadas.
          const asked = q.get("id") ?? "";
          const { scope, exclude } = await mobileScope();
          const id = asked.startsWith("mobile:") ? asked : mobileConversation(scope, asked);
          if (!isOwnMobileConversation(id, scope)) throw new HttpError(404, "No existe");
          const pending = mobileTurns.has(id); // antes de leer: si termina entre medias, se vuelve a preguntar y ya está
          const c = await hub.conversations.get(id);
          if (!c && !pending && !asked.startsWith("mobile:")) throw new HttpError(404, "No existe");
          const visible = new Map((await mobileActions(j, undo, await undo.list(200), deviceOf(req), exclude)).map((a) => [a.id, a]));
          return send(res, 200, { id, title: c?.title ?? "", pending, messages: (c?.messages ?? []).slice(-120).map((m) => ({
            ...mobileStoredMessage(m, exclude), actions: (m.actions ?? []).flatMap((a) => visible.get(a) ?? []),
          })) });
        }
        case "/api/assistant/conversations": {
          const list = await hub.conversations.list();
          if (role !== "mobile") return send(res, 200, list);
          const { scope } = await mobileScope();
          return send(res, 200, list.filter((c) => isOwnMobileConversation(c.id, scope)));
        }
        case "/api/assistant/companion": return send(res, 200, await hub.view());
        case "/api/assistant/models": {
          const engine = opts.assistant?.engine as { models?: (provider?: string) => Promise<string[]> } | undefined;
          const provider = q.get("provider") || undefined;
          if (provider && role !== "full") throw new HttpError(403, "Solo desde el equipo principal");
          try { return send(res, 200, { models: (await engine?.models?.(provider)) ?? [] }); }
          catch (e) { return send(res, 200, { models: [], error: e instanceof Error ? e.message : String(e) }); }
        }
        case "/api/push/key":
          if (!opts.push) throw new HttpError(404, "Los avisos al móvil no están activados en este daemon");
          return send(res, 200, { publicKey: opts.push.vapid.publicKey });
        case "/api/today": {
          const t = await j.today();
          const wantHome = q.get("home") === "1";
          if (role !== "mobile") return send(res, 200, wantHome ? { ...t, home: homeSummary(j, t.date, { mobile: false, exclude: [] }) } : t);
          // El contador de propuestas del móvil solo cuenta las que puede ver.
          const { exclude } = await mobileScope();
          const base = { ...t, proposals: (await mobileProposals("pending", exclude)).length };
          return send(res, 200, wantHome ? { ...base, home: homeSummary(j, t.date, { mobile: true, exclude }) } : base);
        }
        case "/api/focus": return send(res, 200, j.focusState());
        case "/api/inbox": return send(res, 200, j.inbox().map((n) => ({ path: n.path, title: n.title, mtime: n.mtime, hash: n.hash, excerpt: n.body.trim().slice(0, 200) })));
        case "/api/search":
        case "/api/search/filtered": {
          const filtered = p === "/api/search/filtered";
          if (filtered && !mobileLibrary) throw new HttpError(404, "No existe");
          const paths = mobileLibrary
            ? mobileLibraryPaths(j.index, mobileExclude, filtered ? noteFilters(q) : undefined)
            : role === "mobile" ? mobileVisiblePaths(j.index, mobileExclude) : undefined;
          const limit = filtered ? filteredLimit(q, 100) : Number(q.get("limit") ?? 20);
          const attachmentAllowed = role === "mobile" ? (attachmentPath: string) => !isPrivate(attachmentPath, mobileExclude) : undefined;
          return send(res, 200, j.index.search(q.get("q") ?? "", limit, paths, attachmentAllowed ? { attachmentAllowed } : undefined));
        }
        case "/api/search/facets": {
          // Autocompletado de carpetas y etiquetas: el móvil recibe solo la biblioteca visible, sin nombres ni recuentos privados.
          return send(res, 200, role === "mobile" ? mobileLibraryFilters(j.index, mobileExclude) : j.index.facets());
        }
        case "/api/ai": {
          const cfg = await j.aiConfig();
          return send(res, 200, cfg ? { configured: true, model: cfg.model, baseUrl: cfg.baseUrl, local: isLocalUrl(cfg.baseUrl), apiKeyEnv: cfg.apiKeyEnv ?? null } : { configured: false });
        }
        case "/api/ai/preview": return send(res, 200, await j.aiPreview());
        case "/api/assistant/status": {
          if (!opts.assistant) return send(res, 200, { ok: false, reason: "El asistente no está configurado en este daemon" });
          if (role === "mobile" && !opts.assistant.engine.isolatesMobile) return send(res, 200, { ok: false, reason: MOBILE_ISOLATION_REASON });
          const permissions = role === "mobile" ? await mobilePermissions(j.vault, deviceOf(req)) : (await hub.settings()).permissions;
          return send(res, 200, { ...await opts.assistant.engine.available(), permissions });
        }
        case "/api/assistant/organize": return send(res, 200, { available: !!organizer });
        case "/api/assistant/actions": {
          if (role !== "mobile") return send(res, 200, await undo.list(50));
          const ex = (await mobileScope()).exclude;
          return send(res, 200, await mobileActions(j, undo, (await undo.list(200)).filter((a) => mobileAction(a, ex)).slice(0, 50), deviceOf(req), ex));
        }
        case "/api/assistant/memory": return send(res, 200, await listMemory(j));
        case "/api/assistant/profile": return send(res, 200, await profilePayload());
        case "/api/assistant/memories": {
          const query = q.get("q") ?? undefined;
          const section = q.get("section") ?? undefined;
          const rawScope = q.get("scope");
          const scope = rawScope ? matchMemoryScope(rawScope) : undefined;
          if (rawScope && !scope) throw new HttpError(400, "Ámbito de memoria no válido");
          const limit = q.has("limit") ? Number(q.get("limit")) : 100;
          const offset = q.has("offset") ? Number(q.get("offset")) : 0;
          return send(res, 200, {
            ...j.memory.list({ query, section, limit, offset, scope }),
            maxEssentials: MAX_ESSENTIALS,
            maxEssentialTokens: MAX_ESSENTIAL_TOKENS,
            unavailable: j.memory.unavailableReason,
            legacyHermes: await j.memory.unconvertedHermes(j.vault.root),
          });
        }
        case "/api/assistant/initiative": {
          const view = await initiative.view();
          if (!q.has("settings")) return send(res, 200, view);
          const available = !!opts.routines && !!opts.assistant && await opts.assistant.engine.available().then((a) => a.ok, () => false);
          return send(res, 200, { ...view, available });
        }
        case "/api/assistant/routines": {
          if (role === "mobile") throw new HttpError(404, "No existe");
          return send(res, 200, (await routines.list()).map((r) => ({ ...r, when: describeSchedule(r.schedule) })));
        }
        case "/api/assistant/routines/presets": {
          if (role === "mobile") throw new HttpError(404, "No existe");
          const all = await routines.list();
          return send(res, 200, ROUTINE_PRESETS.map((p) => {
            const r = all.find((x) => x.preset === p.id);
            return {
              id: p.id, title: p.title, description: p.description, when: describeSchedule(p.schedule),
              enabled: !!r?.enabled, hasRoutine: !!r, routineId: r?.id ?? null, lastRun: r?.lastRun ?? null,
              ...(r?.lastStatus ? { lastStatus: r.lastStatus } : {}), ...(r?.lastError ? { lastError: r.lastError } : {}),
            };
          }));
        }
        case "/api/assistant/tools/list": {
          const sess = bearer(req);
          if (sess.origin === "initiative") return send(res, 200, []);
          if (sess.role === "mobile" && !captureSessions.has(sess) && askedWith.has(sess) && !stillPaired(sess)) throw new HttpError(401, "El móvil ya no está emparejado");
          if (sess.interview && sess.role === "full") return send(res, 200, assistantTools.specs(sess.role, true));
          const online = sess.internet && await web.enabled();
          return send(res, 200, assistantTools.specs(sess.role).filter((t) => (online || !WEB_TOOLS.has(t.name)) && (sess.origin !== "organize" || ORGANIZE_TOOLS.has(t.name))));
        }
        case "/api/graph": {
          const focus = q.get("focus");
          const focusPath = focus ? userPath(focus) : undefined;
          const depth = Math.min(3, Number(q.get("depth") ?? 1));
          const max = Number(q.get("max") ?? 400);
          const rawTypes = q.get("types")?.trim();
          const types = rawTypes === "all"
            ? undefined
            : rawTypes
              ? (rawTypes.split(",").map((x) => x.trim()).filter(Boolean) as NoteType[])
              : KNOWLEDGE_TYPES;
          const includeIsolated = q.get("isolated") === "1";
          const baseRowsOnly = q.get("baseRows") === "1";
          // Distinta sesión/rol y distintas exclusiones → claves distintas. La revisión del índice invalida todo al cambiar.
          const scope = role === "mobile" ? `mobile:${exclusionScope(mobileExclude)}:${JSON.stringify(mobileExclude)}` : "open";
          const cacheKey = JSON.stringify([scope, baseRowsOnly, focusPath ?? null, depth, max, types ?? null, includeIsolated]);
          const revision = j.index.revision();
          if (revision !== graphRevision) { graphCache.clear(); graphRevision = revision; }
          const cached = graphCache.get(cacheKey);
          if (cached) return send(res, 200, cached);
          const baseRows = baseRowsOnly ? new Set<string>() : dedicatedBaseRowPaths(j.index.noteRows(), skip);
          const result = j.index.graph({
            focus: focusPath,
            depth,
            max,
            types,
            includeIsolated,
            // El diario de Kio es su registro, no conocimiento del usuario: fuera del grafo (JARV-6; el resto de la limpieza, JARV-7).
            skip: (x: string) => baseRows.has(x) || x.normalize("NFC").toLowerCase().startsWith(`${JOURNAL_FOLDER.toLowerCase()}/`) || (skip?.(x) ?? false),
          });
          if (graphCache.size >= 32) {
            const oldest = graphCache.keys().next().value;
            if (oldest !== undefined) graphCache.delete(oldest);
          }
          graphCache.set(cacheKey, result);
          return send(res, 200, result);
        }
        case "/api/resolve": return send(res, 200, { path: j.index.resolve(q.get("q") ?? "") });
        case "/api/suggest-links": return send(res, 200, j.index.suggestLinks(q.get("q") ?? "", 8));
        case "/api/notes":
        case "/api/notes/filtered": {
          const filtered = p === "/api/notes/filtered";
          if (filtered && !mobileLibrary) throw new HttpError(404, "No existe");
          const type = q.get("type") as NoteType | null;
          const paths = mobileLibrary ? mobileLibraryPaths(j.index, mobileExclude, filtered ? noteFilters(q) : undefined) : undefined;
          const limit = filtered ? filteredLimit(q, 501) : Number(q.get("limit") ?? 2000);
          const notes = j.index.listNotes({ type: type ?? undefined, limit, excerpt: true, paths });
          return send(res, 200, mobileLibrary ? notes.map(({ path, title, type, excerpt }) => ({ path, title, type, excerpt })) : notes);
        }
        case "/api/notes/filters": {
          if (!mobileLibrary) throw new HttpError(404, "No existe");
          return send(res, 200, mobileLibraryFilters(j.index, mobileExclude));
        }
        case "/api/meetings": return send(res, 200, listMeetings(j.index, skip));
        case "/api/templates": return send(res, 200, await j.templatesInfo(skip));
        case "/api/decisions": {
          const list = listDecisions(j.index, skip);
          if (role !== "mobile") return send(res, 200, list);
          // El móvil solo conoce sus conversaciones: del resto no recibe ni el identificador.
          const { scope } = await mobileScope();
          return send(res, 200, list.map((d) => (d.sessionId && !isOwnMobileConversation(d.sessionId, scope) ? { ...d, sessionId: null } : d)));
        }
        case "/api/trash": return send(res, 200, { items: role === "mobile" ? await mobileTrash(j, mobileExclude) : await j.listTrash() });
        case "/api/attachment": {
          const rawPath = q.get("path");
          const rawName = q.get("name");
          const mobileCanOpen = (attachmentRel: string): boolean => {
            if (isPrivate(attachmentRel, mobileExclude)) return false;
            const owner = deviceOf(req);
            if (wasMobileUpload(owner, attachmentRel)) return true;
            return j.index.notesLinkingAttachment(attachmentRel).some((note) => !isPrivate(note, mobileExclude));
          };
          let rel: string | null = null;
          if (rawPath !== null) {
            const noteHint = q.get("note");
            if (noteHint !== null) {
              let noteRel: string | null = null;
              try { noteRel = userPath(noteHint); } catch { /* pista inválida: 404 */ }
              rel = noteRel ? resolveExistingNoteAttachment(j.vault.root, noteRel, rawPath)?.path ?? null : null;
            } else rel = safeAttachmentPath(rawPath);
          } else if (rawName !== null) {
            const files = await listAttachmentFiles(j.vault.root);
            const allow = role === "mobile" ? (f: string) => mobileCanOpen(f) : undefined;
            rel = resolveNamedAttachment(rawName, files, allow);
          }
          if (!rel) throw new HttpError(404, "No existe");
          // El móvil solo ve un adjunto si puede ver alguna nota que lo enlaza (o acaba de subirlo él).
          if (role === "mobile" && !mobileCanOpen(rel)) throw new HttpError(404, "No existe");
          let file;
          try { file = await j.vault.readBinary(rel); }
          catch (e) { if (e instanceof VaultError) throw new HttpError(404, "No existe"); throw e; }
          const type = detectAttachmentType(file.data);
          if (!type) throw new HttpError(404, "No existe");
          const base = path.posix.basename(rel);
          const ascii = base.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_").slice(0, 120) || `adjunto.${type.ext}`;
          res.writeHead(200, {
            "content-type": type.mime,
            "content-length": String(file.data.length),
            "x-content-type-options": "nosniff",
            "content-security-policy": type.kind === "pdf" ? "default-src 'none'" : "default-src 'none'; sandbox",
            "content-disposition": `inline; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(base)}`,
            "cache-control": "private, no-store",
            "cross-origin-resource-policy": "same-origin",
            "referrer-policy": "no-referrer",
          });
          res.end(file.data);
          return;
        }
        case "/api/sync/manifest": return send(res, 200, j.index.listNotes({ limit: 1_000_000 }).map((n) => ({ path: n.path, mtime: n.mtime, hash: n.hash })));
        case "/api/sync/notes": {
          let want: unknown;
          try { want = JSON.parse(q.get("paths") ?? ""); } catch { throw new HttpError(400, "paths debe ser un array JSON"); }
          if (!Array.isArray(want) || want.some((x) => typeof x !== "string")) throw new HttpError(400, "paths debe ser una lista de rutas");
          if (want.length > SYNC_MAX_PATHS) throw new HttpError(400, `Máximo ${SYNC_MAX_PATHS} rutas por petición`);
          const paths = want as string[];
          // Antes de leer nada: una sola ruta privada hace que toda la petición «no exista».
          if (skip) for (const x of paths) if (skip(x)) throw new HttpError(404, "No existe");
          const notes: { path: string; mtime: number; hash: string; text: string }[] = [];
          const pending: string[] = [];
          const gone: string[] = [];
          let bytes = 0;
          for (const x of paths) {
            if (pending.length) { pending.push(x); continue; } // lo que sigue a un lote lleno espera al siguiente
            const rel = userPath(x);
            let r;
            try { r = await j.vault.read(rel); }
            catch (e) { if (e instanceof VaultError && e.code === "not-found") { gone.push(x); continue; } throw e; }
            const size = Buffer.byteLength(r.text);
            if (notes.length && bytes + size > SYNC_MAX_BYTES) { pending.push(x); continue; } // la primera siempre cabe, aunque supere el tope
            bytes += size;
            notes.push({ path: rel, mtime: r.mtimeMs, hash: r.hash, text: r.text });
          }
          return send(res, 200, { notes, pending, gone });
        }
        case "/api/day-plan": {
          if (role === "mobile") throw new HttpError(403, "Solo desde el ordenador");
          return send(res, 200, await j.dayPlan());
        }
        case "/api/calendar": {
          const r = calendarRange(j, q.get("from"), q.get("to"));
          const items = visibleCalendarItems(j, r.items, role === "mobile");
          let externalSummaries: unknown[] = [];
          if (externalCalendars) {
            try { externalSummaries = (await externalCalendars.list()).filter((s) => role !== "mobile" || s.mobile); }
            catch (e) { if (!(e instanceof ExternalCalendarError)) throw e; }
          }
          return send(res, 200, { ...r, items, ...(externalSummaries.length ? { externalCalendars: externalSummaries } : {}) });
        }
        case "/api/calendar/areas": return send(res, 200, j.areas.list());
        case "/api/calendar/projects": return send(res, 200, j.calendar.projects());
        case "/api/databases": return send(res, 200, j.listDatabases({ skip }));
        case "/api/database": {
          const view = q.get("view");
          return send(res, 200, j.queryDatabase(userPath(q.get("path")), view ?? undefined, { skip }));
        }
        case "/api/tasks": {
          const st = q.get("status");
          const status = st ? (st.split(",") as TaskStatus[]) : undefined;
          return send(res, 200, j.index.tasks({ status, projectPath: q.get("project") ?? undefined }));
        }
        case "/api/projects": {
          const list = j.index.listNotes({ type: "project", limit: 500 });
          return send(res, 200, list.map((n) => j.resume(n.path)).filter(Boolean));
        }
        case "/api/project": {
          const card = j.resume(userPath(q.get("path")));
          if (!card) throw new HttpError(404, "Proyecto no encontrado");
          return send(res, 200, card);
        }
        case "/api/context": {
          const c = j.contextFor(userPath(q.get("path")));
          if (!c) throw new HttpError(404, "Proyecto no encontrado");
          return send(res, 200, c);
        }
        case "/api/note": {
          const requested = str(q.get("path"), "path");
          const rel = j.index.getNote(requested) ? userPath(requested) : userPath(splitCalendarPath(requested).notePath);
          const r = await j.readNote(rel);
          const isTemplate = j.isTemplatePath(rel);
          return send(res, 200, {
            path: requested, text: r.text, hash: r.hash,
            note: r.note && { title: r.note.title, type: r.note.type, tags: r.note.tags, fm: r.note.fm, fmError: r.note.fmError },
            backlinks: isTemplate ? [] : j.index.backlinks(rel), outgoing: isTemplate ? [] : j.index.outgoing(rel),
            unlinked: isTemplate ? [] : j.index.unlinkedMentions(rel), related: isTemplate ? [] : j.index.related(rel, 6),
          });
        }
        case "/api/note/history": {
          const rel = userPath(q.get("path"));
          const items = await j.historyList(rel, role === "mobile" ? { mobile: true, exclude: mobileExclude } : {});
          return send(res, 200, { items });
        }
        case "/api/note/history/version": {
          const rel = userPath(q.get("path"));
          const id = Number(q.get("id"));
          if (!Number.isSafeInteger(id) || id < 1) throw new HttpError(400, "Versión inválida");
          const found = await j.historyRead(rel, id, role === "mobile" ? { mobile: true, exclude: mobileExclude } : {});
          if (!found) throw new HttpError(404, "La versión no existe");
          return send(res, 200, found);
        }
        case "/api/history/settings": {
          if (role !== "full") throw new HttpError(403, "El historial se gestiona en el ordenador principal");
          return send(res, 200, await j.historySettings());
        }
        case "/api/proposals": {
          const status = (q.get("status") as "pending") ?? "pending";
          const list = role === "mobile" ? await mobileProposals(status, (await mobileScope()).exclude) : await j.proposals.list(status);
          const withDiff = await Promise.all(list.map(async (pr) => ({
            ...pr,
            ops: await Promise.all(pr.ops.map(async (op) => {
              if (op.op === "setProp") {
                const cur = await j.vault.read(op.path).catch(() => null);
                const fm = cur ? j.index.getNote(op.path)?.fm ?? {} : null;
                // El móvil ve solo el valor actual de las propiedades que se van a cambiar, no toda la ficha.
                return { ...op, current: fm && role === "mobile" ? Object.fromEntries(Object.keys(op.props).filter((k) => k in fm).map((k) => [k, fm[k]])) : fm };
              }
              return op;
            })),
          })));
          return send(res, 200, withDiff);
        }
        case "/api/events": {
          res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", connection: "keep-alive" });
          res.write(": ok\n\n");
          sseClients.set(res, role);
          if (role === "mobile" || !admin) sseCredentials.set(res, presentedKey(req.headers)!);
          req.on("close", () => { sseClients.delete(res); sseCredentials.delete(res); });
          return;
        }
      }
    } else if (m === "POST" || m === "PUT") {
      switch (p) {
        case "/api/mobile/operation": {
          try {
            const result = await mobileOps.run(body, (target) => role !== "mobile" || !isPrivate(target, mobileExclude));
            return result.outcome === "applied" ? send(res, 200, result) : send(res, 409, { code: "mobile-conflict", error: "La nota cambió; se guardó una copia de conflicto móvil", result });
          } catch (e) {
            const status = operationErrorStatus(e);
            if (status) throw new HttpError(status, (e as Error).message);
            throw e;
          }
        }
        case "/api/push/subscribe": {
          if (!opts.push) throw new HttpError(404, "Los avisos al móvil no están activados en este daemon");
          const credential = presentedKey(req.headers);
          await opts.push.add(body.subscription, credential && devices.accessOf(credential) !== null ? credentialDigest(credential) : undefined);
          return send(res, 200, { ok: true });
        }
        case "/api/push/unsubscribe": {
          if (!opts.push) throw new HttpError(404, "Los avisos al móvil no están activados en este daemon");
          await opts.push.remove(str(body.endpoint, "endpoint"));
          return send(res, 200, { ok: true });
        }
        case "/api/capture/ask": {
          if (role !== "full" || companion) throw new HttpError(403, "La captura rápida con Kio se usa desde el ordenador");
          const text = str(body.text, "text").trim();
          if (!text) throw new HttpError(400, "Escribe algo para guardar o pedir a Kio.");
          let context: CaptureContext | undefined;
          if (body.context !== undefined && body.context !== null) {
            if (typeof body.context !== "object" || Array.isArray(body.context)) throw new HttpError(400, "Contexto inválido");
            const raw = body.context as { route?: unknown; path?: unknown };
            if (typeof raw.route !== "string") throw new HttpError(400, "Falta «context.route»");
            if (raw.path !== undefined && typeof raw.path !== "string") throw new HttpError(400, "«context.path» debe ser texto");
            context = { route: raw.route.slice(0, 500), ...(raw.path ? { path: raw.path.slice(0, 1000) } : {}) };
          }
          const run = async () => {
            if (!opts.assistant || j.focusState().active || (await j.profile()).captures === "off") {
              const result = await j.capture(text, { natural: true });
              return { queued: false as const, result };
            }
            organizer?.noteUserActivity();
            mobileOrganizer?.noteUserActivity();
            const id = captureQueue.newJobId();
            const credential = presentedKey(req.headers);
            if (!admin && credential) captureComputerKeys.set(id, credential);
            try {
              const job = await captureQueue.enqueue({ text, ...(context ? { context } : {}), computer: !admin }, { id });
              return { queued: true as const, id: job.id };
            } catch (e) {
              captureComputerKeys.delete(id);
              throw e;
            }
          };
          const op = req.headers["x-kioku-op"];
          if (op === undefined) return send(res, 200, await run());
          let opId: string;
          try { opId = validOp(Array.isArray(op) ? op[0] : op); } catch (e) { throw new HttpError(400, (e as Error).message); }
          return send(res, 200, await ops.run(opId, run));
        }
        case "/api/capture": {
          const text = str(body.text, "text");
          const natural = body.natural === true;
          const projectPath = body.projectPath === undefined || body.projectPath === null ? undefined : userPath(body.projectPath);
          let literal = false;
          if (role === "mobile") {
            // «recuérdame…» que acabaría en Tareas privada se guarda literal en Bandeja, como antes; el resto no cambia.
            const parsed = parseCapture(text, (await j.today()).date as string, natural, j.now());
            literal = !!parsed.remind && isPrivate(j.buildNote({ title: parsed.title, type: "task" }).rel, mobileExclude);
          }
          const run = () => j.capture(text, { projectPath, natural, literal });
          const op = req.headers["x-kioku-op"];
          if (op === undefined) return send(res, 200, await run());
          let id: string;
          try { id = validOp(Array.isArray(op) ? op[0] : op); } catch (e) { throw new HttpError(400, (e as Error).message); }
          return send(res, 200, await ops.run(id, run));
        }
        case "/api/mobile/quick-capture": {
          if (role !== "mobile") throw new HttpError(403, "La captura móvil necesita un iPhone vinculado");
          const text = str(body.text, "text");
          let operation: string;
          try { operation = validOp(String(req.headers["x-kioku-op"] ?? "")); }
          catch (e) { throw new HttpError(400, (e as Error).message); }
          if (isPrivate(`${FOLDERS.capture}/captura.md`, mobileExclude)) throw new HttpError(403, "La Bandeja es privada en el Mac");
          const today = (await j.today()).date as string;
          const parsed = parseCapture(text, today, true, j.now());
          const literal = !!parsed.remind && isPrivate(j.buildNote({ title: parsed.title, type: "task" }).rel, mobileExclude);
          const owner = credentialDigest(presentedKey(req.headers)!);
          const id = mobileCaptureID(owner, operation);
          return send(res, 200, await ops.run(id, async () => {
            if (!ownerPaired(owner)) throw new HttpError(401, "El iPhone ya no está vinculado");
            if (!j.index.getNoteByUid(id)) {
              await j.capture(text, { natural: true, literal, mobile: { id, tag: signMobileCapture(key, owner, id) } });
            }
            return { ok: true };
          }));
        }
        case "/api/mobile/note/create": {
          if (role !== "mobile") throw new HttpError(403, "El alta de notas necesita un iPhone vinculado");
          let operation: string;
          try { operation = validMobileNoteOp(req.headers["x-kioku-op"]); }
          catch (e) { throw new HttpError(400, (e as Error).message); }
          const title = str(body.title, "title").trim();
          if (!title) throw new HttpError(400, "Falta «title»");
          if (title.length > MOBILE_NOTE_TITLE_MAX) throw new HttpError(400, `El título admite hasta ${MOBILE_NOTE_TITLE_MAX} caracteres`);
          if (/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(title)) throw new HttpError(400, "El título no puede llevar caracteres de control");
          const text = str(body.body, "body");
          const owner = credentialDigest(presentedKey(req.headers)!);
          try {
            const result = await mobileNoteCreates.create({ owner, opId: operation, title, body: text },
              (target) => !isPrivate(target, mobileExclude), () => ownerPaired(owner));
            return send(res, 200, result);
          } catch (e) {
            const status = mobileNoteCreateErrorStatus(e);
            if (status) throw new HttpError(status, (e as Error).message);
            throw e;
          }
        }
        case "/api/note/create": {
          let folder: string | undefined;
          if (body.folder !== undefined) {
            const raw = str(body.folder, "folder");
            try { folder = planNoteRename("Notas/tmp.md", "tmp", { folder: raw }).targetDir; }
            catch (e) { if (e instanceof RenamePlanError) throw new HttpError(400, e.message); throw e; }
          }
          let template: string | undefined;
          if (body.template !== undefined && body.template !== null) {
            const raw = str(body.template, "template");
            if (role === "mobile" && !await j.resolveTemplatePath(raw, skip)) throw new HttpError(404, "No existe");
            template = raw;
          }
          const project = body.project === undefined || body.project === null ? undefined : str(body.project, "project");
          const opts = {
            title: str(body.title, "title"), type: (body.type as NoteType) ?? "note", body: (body.body as string) ?? "", folder,
            ...(template ? { template, templateSkip: skip } : {}), ...(project !== undefined ? { project } : {}),
          };
          if (role === "mobile" && template) {
            const planned = await j.planNewNote(opts);
            const fm = parseNote(planned.text, planned.rel).frontmatter;
            if ([fm.project, fm.area].some((r) => hiddenRelation(r, (t) => j.index.resolve(t), mobileExclude))) throw new HttpError(403, "Esa carpeta es privada y no se toca desde el móvil");
          }
          const n = await j.createNote(opts);
          return send(res, 200, { path: n.path, title: n.title });
        }
        case "/api/template/create": {
          if (role !== "full" || !admin) throw new HttpError(403, "Las plantillas se gestionan desde el ordenador principal");
          const n = await j.createTemplate({ name: str(body.name, "name"), ...(body.body === undefined ? {} : { body: str(body.body, "body") }) });
          return send(res, 200, { path: n.path, title: n.title });
        }
        case "/api/templates/config": {
          if (role !== "full" || !admin) throw new HttpError(403, "Las plantillas se gestionan desde el ordenador principal");
          return send(res, 200, await j.setTemplatesConfig(body));
        }
        case "/api/meeting/create": {
          if (role === "mobile" && isPrivate(`${MEETINGS_FOLDER}/reunion.md`, mobileExclude)) throw new HttpError(403, "Esa carpeta es privada y no se toca desde el móvil");
          let input;
          try { input = parseMeetingInput(body); } catch (e) { if (e instanceof MeetingInputError) throw new HttpError(400, e.message); throw e; }
          const n = await j.createMeeting(input, { templateSkip: skip });
          return send(res, 200, { path: n.path, title: n.title });
        }
        case "/api/note/open": { await j.openedNote(userPath(body.path)); return send(res, 200, { ok: true }); }
        case "/api/capture/convert": {
          const kind = body.kind;
          if (kind !== "task" && kind !== "note") throw new HttpError(400, "Tipo inválido");
          const capture = userPath(body.path);
          let title: string | undefined;
          if (body.title !== undefined && body.title !== null) {
            if (typeof body.title !== "string") throw new HttpError(400, "Falta «title»");
            title = body.title.trim();
            if (title.length > 120) throw new HttpError(400, "El título admite hasta 120 caracteres");
            if (/[\u0000-\u001f\u007f]/.test(title)) throw new HttpError(400, "El título no puede llevar caracteres de control");
            if (!title) title = undefined;
          }
          const opts: { title?: string } = title ? { title } : {};
          // Hash opcional (web): avisa si la captura cambió o desapareció; iOS no lo manda y su contrato no cambia.
          const expectedHash = body.hash === undefined || body.hash === null ? undefined : str(body.hash, "hash");
          const op = req.headers["x-kioku-op"];
          let id: string | undefined;
          if (op !== undefined) {
            try { id = validOp(Array.isArray(op) ? op[0] : op); } catch (e) { throw new HttpError(400, (e as Error).message); }
          }
          if (role === "mobile" && isPrivate(j.planCaptureConversion(capture, kind, opts).to, mobileExclude)) throw new HttpError(403, "Esa carpeta es privada y no se toca desde el móvil");
          const run = () => j.vault.exclusive(async () => {
            if (expectedHash !== undefined) {
              let cur;
              try { cur = await j.vault.read(capture); }
              catch (e) {
                if (e instanceof VaultError && e.code === "not-found") throw new VaultError("not-found", "La captura ya no existe en la Bandeja");
                throw e;
              }
              if (cur.hash !== expectedHash) throw new VaultError("conflict", "La captura cambió; vuelve a abrirla y revisa el título antes de convertirla");
            }
            const snap = await undo.capture([capture]);
            const n = await j.convertCapture(capture, kind, opts);
            const rec = await undo.commit(snap, {
              sessionId: role === "mobile" ? "mobile-ui" : "ui",
              tool: "capture.convert",
              summary: kind === "task" ? "Convertir captura en tarea" : "Convertir captura en nota",
            }, [n.path]);
            return { path: n.path, undoId: rec.id };
          });
          return send(res, 200, id === undefined ? await run() : await ops.run(id, run));
        }
        case "/api/note/delete": return send(res, 200, { trashed: await j.deleteNote(userPath(body.path)) });
        case "/api/note/restore": {
          const rel = userPath(body.path);
          const note = role !== "mobile" ? await j.restoreNote(rel)
            : await mobileRestore(j, mobileExclude, rel, body.id === undefined ? undefined : str(body.id, "id"), body.hash === undefined ? undefined : str(body.hash, "hash"));
          return send(res, 200, { ok: true, path: note.path, title: note.title, hash: note.hash });
        }
        case "/api/note": {
          const r = await j.saveNote(userPath(body.path), str(body.text, "text"), str(body.hash, "hash"));
          return send(res, 200, { hash: r.hash });
        }
        case "/api/note/history/restore": {
          const rel = userPath(body.path);
          const id = Number(body.versionId ?? body.id);
          if (!Number.isSafeInteger(id) || id < 1) throw new HttpError(400, "Versión inválida");
          const baseHash = str(body.hash, "hash");
          const restored = await j.restoreHistoryVersion(rel, id, baseHash, role === "mobile" ? { mobile: true, exclude: mobileExclude } : {});
          return send(res, 200, {
            ok: true, path: rel, hash: restored.hash, previousVersionId: restored.previousVersionId,
            title: restored.note.title,
          });
        }
        case "/api/trash/delete": {
          if (role !== "full") throw new HttpError(403, "Borrar definitivamente se hace en el ordenador principal");
          await j.purgeTrash(str(body.id, "id"));
          return send(res, 200, { ok: true });
        }
        case "/api/trash/empty": {
          if (role !== "full") throw new HttpError(403, "Vaciar la papelera se hace en el ordenador principal");
          if (!Array.isArray(body.ids) || !body.ids.every((id) => typeof id === "string")) throw new HttpError(400, "Falta «ids» con las entradas mostradas");
          const ids = body.ids.map((id) => str(id, "ids"));
          const removed = await j.emptyTrash(ids);
          return send(res, 200, { ok: true, removed });
        }
        case "/api/history/settings": {
          if (role !== "full") throw new HttpError(403, "El historial se gestiona en el ordenador principal");
          if (body.limitBytes === undefined) throw new HttpError(400, "Falta «limitBytes»");
          const limitBytes = Number(body.limitBytes);
          if (!Number.isFinite(limitBytes) || limitBytes < 1000) throw new HttpError(400, "El límite debe ser un número positivo de bytes");
          try { return send(res, 200, await j.setHistoryLimit(limitBytes)); }
          catch (e) { throw new HttpError(400, (e as Error).message); }
        }
        case "/api/history/clear": {
          if (role !== "full") throw new HttpError(403, "El historial se gestiona en el ordenador principal");
          return send(res, 200, await j.clearHistory());
        }
        case "/api/note/rename": {
          const rel = userPath(body.path);
          const opt = (v: unknown, name: string) => (v === undefined ? undefined : str(v, name));
          const title = opt(body.title, "title");
          const fileName = opt(body.fileName, "fileName");
          const folder = opt(body.folder, "folder");
          const hash = str(body.hash, "hash");
          if (role === "mobile" && folder !== undefined) {
            const cleanFolder = folder.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
            if (cleanFolder && isPrivate(`${cleanFolder}/nota.md`, mobileExclude)) {
              throw new HttpError(403, "Esa carpeta es privada y no se toca desde el móvil");
            }
          }
          return send(res, 200, await j.renameNote(rel, { title, fileName, folder }, hash));
        }
        case "/api/task/status": {
          const st = str(body.status, "status") as TaskStatus;
          if (!["todo", "doing", "done", "dropped"].includes(st)) throw new HttpError(400, "Estado inválido");
          const rel = userPath(body.path);
          // Terminar un bloque es otra acción (/api/calendar/finish): este endpoint es solo de tareas.
          const kind = j.index.getNote(rel)?.type;
          if (kind === "block") throw new HttpError(400, "Una actividad de calendario no es una tarea");
          if (kind === "area") throw new HttpError(400, "Un área no es una tarea");
          const { repeat } = await j.setTaskStatus(rel, st);
          return send(res, 200, { ok: true, ...(repeat ? { repeat } : {}) });
        }
        // Formulario de tareas (en línea, también desde el móvil): lo privado lo para `touchesPrivate`; la ruta de la tarea nueva se comprueba aquí.
        case "/api/task/create": {
          const input = { ...taskFields(body, true), title: str(body.title, "title") };
          if (role === "mobile" && isPrivate(j.buildNote({ title: input.title, type: "task" }).rel, mobileExclude)) throw new HttpError(403, "Esa carpeta es privada y no se toca desde el móvil");
          const n = await j.createTask(input);
          return send(res, 200, { path: n.path, title: n.title, hash: n.hash });
        }
        case "/api/task/update": {
          const rel = userPath(body.path);
          // Una tarea con proyecto o área privados (o sin resolver) no existe para el móvil: se rechaza aunque el cuerpo intente quitarlos.
          const fm = j.index.getNote(rel)?.fm;
          if (role === "mobile" && fm && [fm.project, fm.area].some((r) => hiddenRelation(r, (t) => j.index.resolve(t), mobileExclude))) throw new HttpError(403, "Esa carpeta es privada y no se toca desde el móvil");
          const n = await j.updateTask(rel, taskFields(body, true), str(body.hash, "hash"));
          return send(res, 200, { path: n.path, title: n.title, hash: n.hash, ...(n.repeat ? { repeat: n.repeat } : {}) });
        }
        case "/api/task/postpone": {
          const rel = userPath(body.path);
          const fm = j.index.getNote(rel)?.fm;
          if (role === "mobile" && fm && [fm.project, fm.area].some((r) => hiddenRelation(r, (t) => j.index.resolve(t), mobileExclude))) throw new HttpError(403, "Esa carpeta es privada y no se toca desde el móvil");
          const action = parsePostponeAction(body.action);
          if (!action) throw new HttpError(400, "Acción de posponer inválida (1h, tomorrow, next-week o someday)");
          const n = await j.postponeTask(rel, action, str(body.hash, "hash"));
          return send(res, 200, { ok: true, path: n.path, title: n.title, hash: n.hash, due: typeof n.fm.due === "string" ? n.fm.due : null, remind: typeof n.fm.remind === "string" ? n.fm.remind : null });
        }
        case "/api/calendar/link": {
          const rel = calendarPath(body.path), hash = str(body.hash, "hash");
          const fresh = body.task;
          if (("taskPath" in body) === (fresh !== undefined)) throw new HttpError(400, "Indica «taskPath» (o null para quitarla) o «task» con una tarea nueva");
          if (fresh === undefined) return send(res, 200, calendarDto(await j.calendar.linkTask(rel, body.taskPath === null ? null : userPath(body.taskPath), hash)));
          if (!fresh || typeof fresh !== "object" || Array.isArray(fresh)) throw new HttpError(400, "«task» debe ser un objeto");
          const fields = fresh as Record<string, unknown>;
          return send(res, 200, calendarDto(await j.calendar.linkNewTask(rel, { ...taskFields(fields), title: str(fields.title, "title") }, hash)));
        }
        case "/api/day-plan/apply": {
          if (role === "mobile") throw new HttpError(403, "Solo desde el ordenador");
          if (!Array.isArray(body.slots)) throw new HttpError(400, "Falta «slots»");
          const slots = body.slots.map((s: Record<string, unknown> | null) => ({ taskPath: userPath(s?.taskPath), start: str(s?.start, "start"), end: str(s?.end, "end") }));
          return send(res, 200, await j.applyDayPlan(str(body.date, "date"), slots));
        }
        case "/api/calendar/create": {
          const optional = (v: unknown) => (v === undefined || v === null ? undefined : userPath(v));
          const kind = body.kind;
          if (kind !== "block" && kind !== "event") throw new HttpError(400, "Tipo de actividad inválido");
          const extras = calendarExtras(body, false);
          const input: CalendarInput = {
            id: str(body.id, "id"), title: str(body.title, "title"), kind, start: str(body.start, "start"), end: str(body.end, "end"),
            taskPath: optional(body.taskPath), projectPath: optional(body.projectPath), areaPath: optional(body.areaPath),
            ...(extras.allDay ? { allDay: extras.allDay } : {}),
            ...(extras.timezone !== undefined ? { timezone: extras.timezone } : {}),
            ...(extras.repeat !== undefined && extras.repeat !== null ? { repeat: extras.repeat } : {}),
          };
          const denied = role === "mobile" ? mobileCreateDenied(j, input, mobileConfig, mobileExclude) : null;
          if (denied === "private") throw new HttpError(403, "Esa carpeta es privada y no se toca desde el móvil");
          if (denied === "taken") throw new VaultError("conflict", "El identificador ya corresponde a otra actividad");
          return send(res, 200, calendarDto(await j.calendar.create(input)));
        }
        case "/api/calendar/move": {
          const rel = calendarPath(body.path);
          if (role === "mobile") assertMobileItem(j, rel);
          const opts = calendarTargetOpts(body);
          return send(res, 200, calendarDto(await j.calendar.move(rel, str(body.start, "start"), str(body.end, "end"), str(body.hash, "hash"), opts)));
        }
        case "/api/calendar/update": {
          const opt = (v: unknown, name: string) => (v === undefined ? undefined : str(v, name));
          const kind = body.kind;
          if (kind !== undefined && kind !== "block" && kind !== "event") throw new HttpError(400, "Tipo de actividad inválido");
          const extras = calendarExtras(body, true);
          const opts = calendarTargetOpts(body);
          return send(res, 200, calendarDto(await j.calendar.update(calendarPath(body.path), {
            title: opt(body.title, "title"), kind, start: opt(body.start, "start"), end: opt(body.end, "end"),
            ...extras,
          }, str(body.hash, "hash"), opts)));
        }
        case "/api/calendar/delete": {
          await j.calendar.remove(calendarPath(body.path), str(body.hash, "hash"), calendarTargetOpts(body));
          return send(res, 200, { ok: true });
        }
        case "/api/calendar/restore": return send(res, 200, calendarDto(await j.calendar.restore(userPath(body.path))));
        case "/api/calendar/finish": {
          const rel = calendarPath(body.path);
          if (role === "mobile") assertMobileItem(j, rel);
          return send(res, 200, calendarDto(await j.calendar.finish(rel, str(body.hash, "hash"), calendarTargetOpts(body))));
        }
        case "/api/calendar/areas/create": {
          const id = str(body.id, "id");
          if (role === "mobile" && mobileAreaCreateDenied(id, mobileConfig)) throw new HttpError(403, "Esa carpeta es privada y no se toca desde el móvil");
          return send(res, 200, await j.areas.create({ id, title: body.title as string, color: body.color as string }));
        }
        case "/api/calendar/areas/update":
          return send(res, 200, await j.areas.update(userPath(body.path), body.title as string, body.color as string, str(body.hash, "hash")));
        case "/api/calendar/area": {
          const rel = calendarPath(body.path);
          if (role === "mobile") assertMobileItem(j, rel);
          const areaPath = body.areaPath === null ? null : userPath(body.areaPath);
          return send(res, 200, calendarDto(await j.calendar.setArea(rel, areaPath, str(body.hash, "hash"))));
        }
        case "/api/database/create": {
          const n = await j.createDatabase({ name: str(body.name, "name"), template: body.template as never });
          return send(res, 200, { path: n.path });
        }
        case "/api/database/query": return send(res, 200, j.queryDatabase(userPath(body.path), body.view as never, { skip }));
        case "/api/database/view": { await j.saveView(userPath(body.path), body.view as never); return send(res, 200, { ok: true }); }
        case "/api/database/view/delete": { await j.deleteView(userPath(body.path), str(body.name, "name")); return send(res, 200, { ok: true }); }
        case "/api/database/row": {
          const props = body.props ?? {};
          if (typeof props !== "object" || Array.isArray(props)) throw new HttpError(400, "«props» debe ser un objeto");
          const n = await j.createRow(userPath(body.path), { title: str(body.title, "title"), props: props as Record<string, unknown> });
          return send(res, 200, { path: n.path });
        }
        case "/api/database/schema/preview": {
          const { path: rel, op } = schemaRequest(body);
          const plan = j.planDatabaseEdit(rel, op, { skip });
          return send(res, 200, { affected: plan.affected, summary: plan.summary });
        }
        case "/api/database/schema": {
          const { path: rel, op } = schemaRequest(body);
          const plan = j.planDatabaseEdit(rel, op, { skip });
          // En un turno: una edición entre el cambio y su registro quedaría apuntada como parte de él y Deshacer la pisaría.
          const { done, rec } = await j.vault.exclusive(async () => {
            const done = await j.editDatabase(rel, op, { skip, expect: plan.paths });
            // La instantánea es lo que `editDatabase` sobrescribió de verdad (no una foto previa, que otra escritura podría adelantar).
            return { done, rec: await undo.commit({ before: done.before }, { sessionId: "ui", tool: `database.${op.op}`, summary: done.summary }) };
          });
          return send(res, 200, { undoId: rec.id, summary: done.summary, affected: done.affected });
        }
        case "/api/database/meta": {
          const title = body.title !== undefined ? str(body.title, "title") : undefined;
          const icon = body.icon === undefined ? undefined : body.icon === null ? null : typeof body.icon === "string" ? body.icon : (() => { throw new HttpError(400, "«icon» debe ser texto o null"); })();
          const source = body.source === undefined ? undefined : (body.source && typeof body.source === "object" && !Array.isArray(body.source) ? body.source as Record<string, unknown> : (() => { throw new HttpError(400, "«source» debe ser un objeto"); })());
          const n = await j.updateDatabaseMeta(userPath(body.path), { title, icon, source });
          return send(res, 200, { path: n.path, title: n.title });
        }
        case "/api/project/create": {
          const kind = body.kind === undefined || body.kind === null ? undefined : str(body.kind, "kind");
          const n = await j.createProject(str(body.title, "title"), { kind, templateSkip: skip });
          return send(res, 200, { path: n.path });
        }
        case "/api/project/checkpoint": { await j.addCheckpoint(userPath(body.path), str(body.text, "text")); return send(res, 200, { ok: true }); }
        case "/api/project/decision": { await j.addDecision(userPath(body.path), str(body.text, "text")); return send(res, 200, { ok: true }); }
        case "/api/focus/start": return send(res, 200, await j.startFocus({
          taskPath: body.taskPath ? userPath(body.taskPath) : undefined, projectPath: body.projectPath ? userPath(body.projectPath) : undefined,
        }));
        case "/api/focus/end": return send(res, 200, await j.endFocus({ checkpoint: body.checkpoint as string | undefined, done: !!body.done }));
        case "/api/journal": { const n = await j.journal(body.date as string | undefined, { templateSkip: skip }); return send(res, 200, { path: n.path }); }
        case "/api/note/props": {
          const props = body.props;
          if (!props || typeof props !== "object" || Array.isArray(props)) throw new HttpError(400, "Falta «props»");
          const BLOCK = new Set(["id", "created"]);
          for (const k of Object.keys(props)) if (BLOCK.has(k)) throw new HttpError(400, `«${k}» no es editable`);
          const n = await j.setProps(userPath(body.path), props as Record<string, unknown>);
          return send(res, 200, { fm: n.fm });
        }
        case "/api/desktop/open": {
          const route = typeof body.route === "string" && body.route.startsWith("/") ? body.route : "/hoy";
          j.bus.emit("change", { kind: "navigate", route });
          await opts.onOpenWorkspace?.(route);
          return send(res, 200, { ok: true });
        }
        case "/api/desktop/search": {
          // La app del Mac entrega la búsqueda anterior (si la hay) y espera la siguiente.
          browserSearch.finish(body.done);
          const gone = new AbortController();
          res.on("close", () => gone.abort());
          const job = await browserSearch.next(gone.signal);
          return gone.signal.aborted ? undefined : send(res, 200, { job });
        }
        case "/api/desktop/quick/hide": { await opts.onQuickHide?.(); return send(res, 200, { ok: true }); }
        case "/api/assistant/tools/call": {
          const sess = bearer(req);
          if (sess.origin === "initiative") return send(res, 200, { isError: true, text: "Las sugerencias no usan herramientas" });
          if (sess.origin === "organize" && !ORGANIZE_TOOLS.has(str(body.name, "name"))) return send(res, 200, { isError: true, text: "El ordenado de capturas solo puede usar sus herramientas de conversión y lectura" });
          if (sess.role === "mobile") {
            const capture = captureSessions.get(sess);
            if (capture) await capture.authorize();
            else if (!stillPaired(sess)) throw new HttpError(401, "El móvil ya no está emparejado");
            // Privacidad del móvil en CADA llamada (releída ahora), sin tocar la lista compartida del escritorio.
            const current = await mobileScope();
            if (current.scope !== sess.scope) return send(res, 200, { isError: true, text: "La privacidad cambió durante la consulta: volvé a preguntar." });
            const ex = current.exclude;
            const name = str(body.name, "name");
            if (capture && name === "convert_capture" && capture.path !== (body.args as { path?: string } | null)?.path) {
              return send(res, 200, { isError: true, text: "Solo se puede convertir la captura asignada" });
            }
            if (body.quiet !== true) mobileAssistantProgress.get(sess)?.(name);
            const r = await assistantTools.call(sess, name, body.args, ex);
            if (r.isError) return send(res, 200, r);
            const visible = name === "today" ? (await mobileProposals("pending", ex)).length : 0;
            return send(res, 200, { ...r, text: mobileToolText(r.text, ex, name === "today" ? (o) => { if ("proposals" in o) o.proposals = visible; } : undefined) });
          }
          if (askedWith.has(sess) && !computerCredential(askedWith.get(sess))) throw new HttpError(401, "Ese ordenador ya no está conectado");
          await loadExclude();
          return send(res, 200, await assistantTools.call(sess, str(body.name, "name"), body.args, undefined, { quiet: body.quiet === true }));
        }
        case "/api/assistant/memory/context": {
          const sess = bearer(req);
          if (sess.origin === "initiative" || sess.interview) return send(res, 200, { text: "" });
          if (sess.role === "mobile") {
            if (!captureSessions.has(sess) && askedWith.has(sess) && !stillPaired(sess)) throw new HttpError(401, "El móvil ya no está emparejado");
            const current = await mobileScope();
            if (current.scope !== sess.scope) throw new HttpError(409, "La privacidad cambió durante la consulta: vuelve a preguntar.");
          }
          const query = typeof body.query === "string" ? body.query : "";
          const memories = j.memory.contextFor(query, { scope: sess.role === "mobile" ? "shared" : "all" }).text;
          const profile = sess.role === "full" && sess.origin !== "organize" ? profileText(await j.profile()) : "";
          const text = profile
            ? `Cómo se organiza (lo eligió él: respétalo, también por encima de tus reglas generales sobre qué hacer si dudas):\n${profile}${memories ? `\n${memories}` : ""}`
            : memories;
          return send(res, 200, { text });
        }
        case "/api/assistant/memories/update": {
          const id = str(body.id, "id");
          const text = body.text === undefined ? undefined : str(body.text, "text");
          const section = body.section === undefined ? undefined : str(body.section, "section");
          const essential = body.essential === undefined ? undefined : Boolean(body.essential);
          let scope = body.scope === undefined ? undefined : matchMemoryScope(typeof body.scope === "string" ? body.scope : null);
          if (body.scope !== undefined && !scope) throw new HttpError(400, "Ámbito de memoria no válido");
          if (typeof body.shared === "boolean") scope = body.shared ? "shared" : "private";
          const updated = j.memory.updateById(id, { text, section, essential, scope });
          j.bus.emit("change", { kind: "assistant.memory" });
          return send(res, 200, updated);
        }
        case "/api/assistant/memories/delete": {
          const id = str(body.id, "id");
          const snap = await undo.capture([], [id]);
          const removed = j.memory.deleteById(id);
          const rec = await undo.commit(snap, {
            sessionId: "ui",
            tool: "memory.forget",
            summary: `Olvidar: ${removed.text.slice(0, 120)}`,
          });
          await j.log.record("ai.memory.delete", null, { id: removed.id });
          j.bus.emit("change", { kind: "assistant.memory" });
          return send(res, 200, { ok: true, id: removed.id, undoId: rec.id });
        }
        case "/api/assistant/memory/delete": {
          const rel = memoryRel(body.path);
          await j.vault.removeInternal(`${MEMORY_DIR}/${rel}`);
          await j.log.record("ai.memory.delete", null, { path: rel });
          return send(res, 200, { ok: true });
        }
        case "/api/assistant/undo": {
          const id = str(body.id, "id");
          if (role !== "mobile") return send(res, 200, await undo.undo(id));
          // Desde el móvil solo se deshace lo hecho por sesiones del móvil y que sigue siendo visible; el resto «no existe».
          const text = /^[0-9A-Z]{26}$/.test(id) ? await j.vault.readInternal(`undo/${id}.json`) : null;
          const seen = text && mobileAction(JSON.parse(text) as UndoRecord, (await mobileScope()).exclude);
          if (!seen) throw new HttpError(404, "No existe");
          return send(res, 200, mobileAction(await undo.undo(id), []));
        }
        case "/api/assistant/initiative": {
          if (typeof body.enabled === "boolean") await initiative.configure({ enabled: body.enabled });
          else await initiative.configure({ dismiss: str(body.dismiss, "dismiss") });
          return send(res, 200, await initiative.view());
        }
        case "/api/assistant/profile": {
          const profile = await j.setProfile(body.profile);
          j.bus.emit("change", { kind: "assistant.interview" });
          const state = await interviews.read();
          return send(res, 200, { profile, interview: state ? interviewView(state, profile) : null });
        }
        case "/api/assistant/interview": {
          const action = str(body.action, "action");
          if (action !== "start" && action !== "cancel") throw new HttpError(400, "«action» debe ser start o cancel");
          if (action === "cancel") {
            await interviews.clear();
            j.bus.emit("change", { kind: "assistant.interview" });
            return send(res, 200, await profilePayload());
          }
          if (!opts.assistant) throw new HttpError(503, "El asistente no está configurado");
          const existing = await interviews.read();
          if (existing && await hub.conversations.get(existing.conversation)) {
            await hub.update({ conversation: existing.conversation });
            return send(res, 200, await profilePayload());
          }
          // Si borró ese chat, se abre otra vez con lo que ya había contestado.
          const state = existing ?? await interviews.start(newConversationId());
          const id = state.conversation;
          const first = await hub.conversations.create(id, INTERVIEW_TITLE, { role: "assistant", text: interviewGreeting(state) });
          await hub.update({ conversation: id });
          j.bus.emit("change", { kind: "assistant.message", conversation: id, message: { ...first, actions: [], proposals: [] } });
          j.bus.emit("change", { kind: "assistant.interview" });
          return send(res, 200, await profilePayload());
        }
        case "/api/assistant/interview/save": {
          const state = await interviews.read();
          if (!state) throw new HttpError(409, "No hay ninguna entrevista abierta");
          const profile = validateProfile(body.profile);
          const facts = parseInterviewFacts(body.facts);
          if (facts.length && !j.memory.isAvailable()) {
            throw new MemoryError("unavailable", j.memory.unavailableReason ?? "La memoria persistente no está disponible.");
          }
          const toSave: string[] = [];
          for (const fact of facts) {
            try {
              j.memory.planRemember({ text: fact, section: "Sobre ti", scope: "private" });
              toSave.push(fact);
            } catch (e) {
              if (e instanceof MemoryError && e.code === "invalid" && /Ya lo recordabas/.test(e.message)) continue;
              throw e;
            }
          }
          const saved = await j.setProfile(profile);
          for (const fact of toSave) {
            try { j.memory.remember({ text: fact, section: "Sobre ti", scope: "private" }); }
            catch (e) {
              if (!(e instanceof MemoryError && e.code === "invalid" && /Ya lo recordabas/.test(e.message))) throw e;
            }
          }
          j.bus.emit("change", { kind: "assistant.memory" });
          await interviews.clear();
          const msg = await hub.conversations.append(state.conversation, { role: "assistant", text: INTERVIEW_SAVED });
          j.bus.emit("change", { kind: "assistant.message", conversation: state.conversation, message: { ...msg, actions: [], proposals: [] } });
          j.bus.emit("change", { kind: "assistant.interview" });
          return send(res, 200, { profile: saved, interview: null });
        }
        case "/api/assistant/routines/presets": {
          if (role === "mobile") throw new HttpError(404, "No existe");
          try {
            const id = str(body.id, "id");
            const preset = ROUTINE_PRESETS.find((p) => p.id === id);
            if (!preset) throw new HttpError(400, "Rutina lista desconocida");
            const existing = (await routines.list()).find((r) => r.preset === preset.id);
            const enabled = body.enabled !== false;
            if (existing) {
              const updated = await routines.update(existing.id, { enabled });
              return send(res, 200, { ...updated, preset: preset.id, when: describeSchedule(updated.schedule) });
            }
            if (!enabled) throw new HttpError(400, "Esa rutina lista aún no está activada");
            const created = await routines.create({ title: preset.title, prompt: preset.description, schedule: preset.schedule, enabled: true, preset: preset.id }, "user");
            return send(res, 200, { ...created, when: describeSchedule(created.schedule) });
          } catch (e) {
            if (e instanceof AssistantError) throw new HttpError(400, e.message);
            throw e;
          }
        }
        case "/api/assistant/routines":
        case "/api/assistant/routines/update":
        case "/api/assistant/routines/delete":
        case "/api/assistant/routines/run": {
          if (role === "mobile") throw new HttpError(404, "No existe");
          try {
            if (p === "/api/assistant/routines") return send(res, 200, await routines.create({ title: body.title, prompt: body.prompt, schedule: body.schedule, enabled: body.enabled }, "user"));
            const id = str(body.id, "id");
            if (p === "/api/assistant/routines/update") return send(res, 200, await routines.update(id, { title: body.title, prompt: body.prompt, schedule: body.schedule, enabled: body.enabled }));
            if (p === "/api/assistant/routines/delete") return send(res, 200, await routines.remove(id));
            if (!routineRunner) throw new HttpError(503, "El asistente no está configurado");
            const routine = (await routines.list()).find((r) => r.id === id);
            if (!routine) throw new HttpError(404, "Rutina no encontrada");
            if (routine.preset) {
              if (routineRunner.busy || hub.agent.snapshot().busy) throw new HttpError(409, "Kio está ocupado. Inténtalo cuando termine.");
              if (!buildDigest(j, routine.preset, clock(), await presetPrivate())) return send(res, 200, { started: false, message: "No hay nada que contar ahora mismo." });
              void routineRunner.tick({ id }).catch(() => undefined);
              return send(res, 200, { started: true, conversation: INITIATIVE_CHAT });
            }
            void routineRunner.tick({ id }).catch(() => undefined); // corre en segundo plano; el resultado llega a «Rutinas de Kio»
            return send(res, 200, { started: true, conversation: ROUTINE_CONVERSATION });
          } catch (e) {
            if (e instanceof AssistantError) throw new HttpError(400, e.message);
            throw e;
          }
        }
        case "/api/assistant/undo-job": {
          // Deshace todo lo que hizo Kio en un trabajo (una petición). El móvil, solo los turnos propios de ese dispositivo.
          const sessionId = str(body.sessionId, "sessionId");
          if (role === "mobile") {
            if (!/^mobile-[0-9a-f]{16}$/.test(sessionId)) throw new HttpError(404, "No existe");
            return send(res, 200, { undone: await undoMobileJob(sessionId, deviceOf(req)) });
          }
          if (!/^[0-9a-f]{16}$/.test(sessionId)) throw new HttpError(400, "Trabajo no válido");
          return send(res, 200, { undone: await undo.undoSession(sessionId) });
        }
        case "/api/assistant/listening": { hub.agent.listening(body.active !== false); return send(res, 200, { ok: true }); }
        case "/api/assistant/cancel": return send(res, 200, { cancelled: hub.cancel() });
        case "/api/assistant/cancel-mobile": {
          // Solo detiene consultas de ESTE móvil (su credencial) y de la conversación/turno que indique; nunca las del escritorio ni las de otro móvil.
          if (role !== "mobile") throw new HttpError(403, "Eso solo se hace desde el móvil");
          const asked = typeof body.conversation === "string" ? body.conversation.trim().slice(0, 120) : "";
          const turnId = typeof body.turn === "string" && /^[A-Za-z0-9-]{1,64}$/.test(body.turn) ? body.turn : undefined;
          let cancelled = 0;
          if (asked) {
            const { scope } = await mobileScope();
            const active = mobileTurns.get(mobileConversation(scope, asked));
            const owner = credentialDigest(presentedKey(req.headers) ?? "");
            for (const t of active ?? []) {
              if (t.owner !== owner || (turnId && t.turn !== turnId)) continue;
              t.cancelledByUser = true;
              t.abort();
              cancelled++;
            }
          }
          return send(res, 200, { cancelled });
        }
        case "/api/assistant/conversation/new": return send(res, 200, { id: await hub.newConversation() });
        case "/api/assistant/conversation/select": {
          try { return send(res, 200, await hub.update({ conversation: body.id })); }
          catch (e) { if (e instanceof AssistantError) throw new HttpError(400, e.message); throw e; }
        }
        case "/api/assistant/companion": {
          try { return send(res, 200, await hub.update({ mode: body.mode, overlay: body.overlay, appearance: body.appearance, animation: body.animation, size: body.size, furShape: body.furShape, furColor: body.furColor, permissions: body.permissions })); }
          catch (e) { if (e instanceof AssistantError) throw new HttpError(400, e.message); throw e; }
        }
        case "/api/assistant/companion/presence": {
          hub.setPresence(companion ? "desktop" : `web:${typeof body.id === "string" ? body.id.slice(0, 20) : ""}`, body.focused === true);
          return send(res, 200, { ok: true });
        }
        case "/api/assistant/permissions": {
          if (role !== "mobile") throw new HttpError(403, "En el ordenador se cambia con los ajustes de Kio");
          if (!isPermissions(body.mode)) throw new HttpError(400, "Los permisos de Kio deben ser ask, auto o full");
          const owner = deviceOf(req);
          if (!ownerPaired(owner)) throw new HttpError(401, "El móvil ya no está vinculado");
          await setMobilePermissions(j.vault, owner, body.mode);
          return send(res, 200, { permissions: body.mode });
        }
        case "/api/assistant/capture-consent": {
          if (role !== "mobile") throw new HttpError(403, "El permiso se elige desde el iPhone vinculado");
          const owner = credentialDigest(presentedKey(req.headers)!);
          const model = body.model;
          if (model !== null && (typeof model !== "string" || model !== captureModelID(await captureEngine()))) {
            throw new HttpError(409, "Cambió el modelo de Kio. Comprueba el proveedor y vuelve a elegir.");
          }
          if (!ownerPaired(owner)) throw new HttpError(401, "El iPhone ya no está vinculado");
          await setCaptureConsent(j.vault, owner, model);
          return send(res, 200, { ok: true });
        }
        case "/api/assistant/organize": {
          if (!organizer) throw new HttpError(503, "Kio no está ordenando ahora mismo. Tus capturas siguen en «Sin organizar».");
          const regular = await organizer.tick({ now: true });
          const mobile = await mobileOrganizer?.tick({ now: true }) ?? [];
          return send(res, 200, { organized: regular.length + mobile.length });
        }
        case "/api/assistant/attachments/discard": await attachments.discard(str(body.id, "id")); return send(res, 200, { ok: true });
        case "/api/assistant/ask": {
          const capture = body.surface === "capture";
          // Solo antes de iniciar el turno: un error posterior podría ocurrir tras una escritura.
          const unavailable = (error: string) => send(res, 503, { error, ...(capture ? { code: "capture_unavailable" } : {}) });
          if (!opts.assistant) return unavailable("El asistente no está configurado");
          if (capture && j.focusState().active) return unavailable("Captura aplazada hasta terminar el foco");
          organizer?.noteUserActivity();
          mobileOrganizer?.noteUserActivity();
          const mobile = role === "mobile";
          const withFiles = !mobile && Array.isArray(body.attachments) && body.attachments.length > 0;
          const message = withFiles && !String(body.message ?? "").trim() ? "Mira lo que te adjunto y dime lo importante." : str(body.message, "message").trim();
          if (!message) throw new HttpError(400, "Escribe un mensaje");
          if (mobile && !opts.assistant.engine.isolatesMobile) return unavailable(MOBILE_ISOLATION_REASON);
          if (!mobile) {
            // Escritorio (Kioku o el compañero): la conversación y el estado viven en el daemon y los comparten todas las interfaces.
            await loadExclude();
            const conversation = typeof body.conversation === "string" && body.conversation ? body.conversation.slice(0, 120) : (await hub.settings()).conversation;
            const intent = capture || withFiles ? null : confirmationIntent(message, await lastReply(conversation));
            const pendingDraft = intent ? await pendingStaged(conversation) : null;
            const retryText = intent && !pendingDraft ? await stagedRetryReplyText(conversation, intent) : null;
            if (intent && (pendingDraft || retryText !== null)) {
              const sess = sessions.open("full", "", admin ? "user" : "computer");
              sess.request = message;
              sess.hasAttachments = false;
              sess.conversation = conversation;
              sess.capture = capture;
              if (!admin) askedWith.set(sess, presentedKey(req.headers) ?? "");
              const turn = await hub.begin({ conversation, message, surface: companion ? "desktop" : typeof body.surface === "string" ? body.surface : "web", session: sess, model: await engineModel(), attachments: [] });
              try {
                await j.log.record("ai.request", null, { sessionId: sess.id, chars: message.length, confirmation: intent });
                const answer = pendingDraft ? await confirmStaged(pendingDraft, intent, { sessionId: sess.id }) : retryText!;
                await hub.conversations.setPlanning(conversation, false);
                const { message: stored } = await turn.done(answer);
                await journal.record({ sessionId: sess.id, request: message, hidden: await journalHidden() }).catch(() => undefined);
                return send(res, 200, { answer, reads: stored.reads ?? [], actions: stored.actions, conversation: turn.conversation, message: stored });
              } catch (e) {
                const text = e instanceof Error ? e.message : String(e);
                await turn.fail(text);
                if (e instanceof HttpError || e instanceof VaultError) throw e;
                throw new HttpError(502, text);
              } finally {
                sessions.close(sess.id);
              }
            }
            const avail = await opts.assistant.engine.available();
            if (!avail.ok) return unavailable(avail.reason ?? "El asistente no está disponible");
            const files = await attachments.take(body.attachments).catch(badRequest);
            try {
              const out = await desktopTurn({
                message,
                conversation,
                context: body.context,
                capture,
                origin: admin ? "user" : "computer",
                surface: companion ? "desktop" : typeof body.surface === "string" ? body.surface : "web",
                ...(admin ? {} : { credential: presentedKey(req.headers) ?? "" }),
                attachments: files,
              });
              return send(res, 200, {
                answer: out.answer, reads: out.stored.reads ?? [], actions: out.stored.actions, conversation: out.conversation, message: out.stored,
                ...(out.choices.length ? { choices: out.choices } : {}),
              });
            } catch (e) {
              if (e instanceof HttpError || e instanceof VaultError) throw e;
              throw new HttpError(502, e instanceof Error ? e.message : String(e));
            }
          }
          const scope = await mobileScope();
          const captureAuthorization = typeof body.captureAuthorization === "string" ? body.captureAuthorization : undefined;
          const authorizeModel = captureAuthorization === undefined ? undefined : async (model: EngineInfo) => {
            const credential = presentedKey(req.headers);
            if (!credential || !mobileCredential(credential) || captureAuthorization !== captureModelID(model)
              || !await allowedCaptureModel(j.vault, credentialDigest(credential), model)) {
              throw new HttpError(409, "El permiso del modelo cambió antes de enviar el mensaje");
            }
          };
          const conversationId = mobileConversation(scope.scope, (typeof body.conversation === "string" && body.conversation ? body.conversation : "default").slice(0, 120));
          const turn = typeof body.turn === "string" && /^[A-Za-z0-9-]{1,64}$/.test(body.turn) ? { turn: body.turn } : {};
          const intent = capture ? null : confirmationIntent(message, await lastReply(conversationId, turn.turn));
          const rest = capture || intent ? null : confirmationRest(message);
          const pendingDraft = await pendingStaged(conversationId);
          const retryText = intent && !pendingDraft ? await stagedRetryReplyText(conversationId, intent) : null;
          const existingReplyMsg = intent && turn.turn
            ? (await hub.conversations.get(conversationId))?.messages.find((m) => m.role === "assistant" && m.turn === turn.turn)
            : undefined;
          const deterministic = !!existingReplyMsg || !!(intent && (pendingDraft || retryText !== null));
          if (!deterministic) {
            const avail = await opts.assistant.engine.available();
            if (!avail.ok) return unavailable(avail.reason ?? "El asistente no está disponible");
          }
          const sess = sessions.open("mobile", scope.scope);
          sess.request = message;
          sess.hasAttachments = false;
          sess.conversation = conversationId;
          sess.capture = capture;
          sess.owner = deviceOf(req);
          askedWith.set(sess, presentedKey(req.headers) ?? "");
          openUrls(sess, conversationId, urlsIn(message));
          const validate = async () => {
            const current = await mobileScope();
            if (!stillPaired(sess)) throw new HttpError(401, "El móvil ya no está emparejado");
            if (current.scope !== sess.scope) throw new HttpError(409, "La privacidad cambió durante la consulta: volvé a preguntar.");
            return current.exclude;
          };
          const controller = new AbortController();
          const stream = req.headers.accept === ASSISTANT_STREAM_TYPE
            ? mobileAssistantStream(res, validate, () => sessions.close(sess.id), controller)
            : null;
          if (stream) { mobileAssistantProgress.set(sess, stream.tool); mobileStreams.add(stream); }
          const done = async () => (await undo.list(200)).filter((a) => a.sessionId === sess.id).reverse();
          const active: MobileTurn = {
            conversation: conversationId, turn: turn.turn, owner: credentialDigest(presentedKey(req.headers) ?? ""),
            cancelledByUser: false, abort: () => { controller.abort(); stream?.abort(); },
          };
          let confirmed = "";
          const running = mobileTurns.get(conversationId) ?? new Set<MobileTurn>();
          running.add(active);
          mobileTurns.set(conversationId, running);
          try {
            if (existingReplyMsg) {
              const ex = await validate();
              const storedView = mobileStoredMessage(existingReplyMsg, ex);
              const allUndo = new Map((await undo.list(200)).map((a) => [a.id, a]));
              const actions = await mobileActions(j, undo, (existingReplyMsg.actions ?? []).map((id) => allUndo.get(id)).filter((a): a is UndoRecord => !!a), sess.owner!, ex);
              const choices = storedView.choices ?? [];
              const reply = { answer: storedView.text, reads: storedView.reads ?? [], actions, ...(choices.length ? { choices } : {}) };
              if (stream) return stream.done(mobileView(p, reply, ex) as object);
              return send(res, 200, reply);
            }
            await j.log.record("ai.request", null, { sessionId: sess.id, chars: message.length, ...(intent ? { confirmation: intent } : {}), ...(mobile ? { role } : {}) });
            const repeated = !!turn.turn && !!(await hub.conversations.get(conversationId))?.messages.some((m) => m.role === "user" && m.turn === turn.turn);
            // La conversación del móvil se guarda en el Mac, como las del escritorio: es lo que permite verla después.
            await hub.conversations.append(conversationId, { role: "user", text: message, surface: "mobile", ...turn });
            if (deterministic) {
              const answer = pendingDraft ? await confirmStaged(pendingDraft, intent!, { sessionId: sess.id, owner: sess.owner, ...(turn.turn ? { turn: turn.turn } : {}) }) : retryText!;
              await hub.conversations.setPlanning(conversationId, false);
              const mine = await done();
              const ex = await validate();
              const reads = [...sess.reads].filter((r) => !isPrivate(r, ex));
              const actions = await mobileActions(j, undo, mine, sess.owner!, ex);
              const choices = extractChoices(answer);
              await hub.conversations.append(conversationId, { role: "assistant", text: answer, reads, actions: actions.map((a) => a.id), ...(choices.length ? { choices } : {}), ...turn });
              const reply = { answer, reads, actions, ...(choices.length ? { choices } : {}) };
              if (stream) return stream.done(mobileView(p, reply, ex) as object);
              return send(res, 200, reply);
            }
            if (rest !== null && pendingDraft) confirmed = await confirmStaged(pendingDraft, "apply", { sessionId: sess.id, owner: sess.owner, ...(turn.turn ? { turn: turn.turn } : {}) });
            else if (rest !== null && repeated) confirmed = await stagedRetryReplyText(conversationId, "apply") ?? "";
            if (confirmed) await hub.conversations.setPlanning(conversationId, false);
            const request = confirmed ? rest! : message;
            await setWriteMode(sess, conversationId, request, capture, await mobilePermissions(j.vault, sess.owner!), confirmed ? null : pendingDraft);
            const { answer: rawAnswer } = await opts.assistant.engine.ask({
              message: request, conversation: conversationId,
              context: capture ? [CAPTURE_CONTEXT, hub.contextLine(body.context, scope.exclude)].filter(Boolean).join("\n") : [confirmed && confirmedContext(confirmed), changesContext(sess)].filter(Boolean).join("\n") || undefined,
              session: sess, daemonUrl: `http://127.0.0.1:${boundPort}`, onEvent: stream?.event, signal: controller.signal,
              authorizeModel,
            });
            const citationRules = matchingSourceRules(parseSourceRules(j.memory.sharedPreferences().map((m) => m.text)), [message]);
            let answer = filterCitationsInAnswer(rawAnswer, citationRules);
            answer = await withStagedPreview(answer, sess);
            if (confirmed) answer = `${confirmed}\n\n${answer}`;
            const choices = extractChoices(answer);
            const mine = await done();
            // Lo leído y lo hecho se vuelven a filtrar con la privacidad de AHORA (puede haber cambiado durante la consulta).
            const ex = await validate();
            const reads = [...sess.reads].filter((r) => !isPrivate(r, ex));
            const actions = await mobileActions(j, undo, mine, sess.owner!, ex);
            await hub.conversations.append(conversationId, { role: "assistant", text: answer, reads, actions: actions.map((a) => a.id), ...(choices.length ? { choices } : {}), ...turn });
            const reply = { answer, reads, actions, ...(choices.length ? { choices } : {}) };
            if (stream) return stream.done(mobileView(p, reply, ex) as object);
            return send(res, 200, reply);
          } catch (e) {
            // Si falló a medias (o lo detuvo el móvil), lo que ya cambió se sigue viendo y se puede deshacer.
            const reason = active.cancelledByUser ? mobileStoppedText(e instanceof Error ? e.message : String(e)) : e instanceof Error ? e.message : String(e);
            const text = confirmed ? `${confirmed}\n\n${reason}` : reason;
            const actions = (await done().catch(() => [])).map((a) => a.id);
            await hub.conversations.append(conversationId, { role: "assistant", text, error: true, actions, ...turn }).catch(() => undefined);
            if (stream) return stream.fail(e instanceof HttpError ? e.status : 502);
            if (e instanceof HttpError || e instanceof VaultError) throw e;
            throw new HttpError(502, text);
          } finally {
            mobileAssistantProgress.delete(sess);
            if (stream) mobileStreams.delete(stream);
            running.delete(active);
            if (!running.size) mobileTurns.delete(conversationId);
            sessions.close(sess.id);
          }
        }
        case "/api/ai/triage": {
          try { return send(res, 200, await j.llmTriage(str(body.hash, "hash"))); }
          catch (e) { if (e instanceof VaultError) throw e; throw new HttpError(502, e instanceof Error ? e.message : String(e)); }
        }
        case "/api/triage": return send(res, 200, await j.refreshTriage());
        case "/api/reindex": return send(res, 200, await j.reindex());
      }
      const mm = /^\/api\/proposals\/([0-9A-Z]{26})\/(apply|reject)$/.exec(p);
      if (mm) {
        if (role === "mobile") {
          // Aplicar o descartar desde el móvil exige que la propuesta sea del móvil y que TODO lo que toca se vea hoy.
          const pr = await j.proposals.get(mm[1]);
          if (!pr || !mobileProposalVisible(pr, (await mobileScope()).exclude, (t) => j.index.resolve(t))) throw new HttpError(404, "No existe");
        }
        return send(res, 200, mm[2] === "apply" ? await j.applyProposal(mm[1]) : await j.rejectProposal(mm[1]));
      }
    }
    throw new HttpError(404, "No existe");
  }

  async function serveStatic(res: http.ServerResponse, pathname: string): Promise<void> {
    const route = pathname === "/" ? "/index.html" : pathname === "/quick" ? "/quick.html" : pathname;
    const file = path.normalize(path.join(opts.webDir, route));
    if (!file.startsWith(opts.webDir + path.sep)) throw new HttpError(404, "No existe");
    try {
      const data = await fs.readFile(file);
      // Las fuentes no cambian (nombres con peso y subconjunto): una semana de caché; el resto se revalida siempre.
      const cache = file.endsWith(".woff2") ? "public, max-age=604800" : "no-cache";
      res.writeHead(200, { "content-type": MIME[path.extname(file)] ?? "application/octet-stream", "cache-control": cache });
      res.end(data);
    } catch {
      // SPA: rutas de cliente (#/…) no llegan aquí; cualquier otra → 404
      throw new HttpError(404, "No existe");
    }
  }

  const isLocalHost = (host: string) =>
    host === `127.0.0.1:${boundPort}` || host === `localhost:${boundPort}` || host === `host.docker.internal:${boundPort}`;

  const server = http.createServer(async (req, res) => {
    try {
      // Anti DNS-rebinding / CSRF: solo aceptamos nuestro propio origen (o un host de la lista cerrada, p. ej. Tailscale).
      const host = (req.headers.host ?? "").toLowerCase();
      const local = isLocalHost(host);
      if (!local && !allowedHosts.has(host)) throw new HttpError(403, "Host no permitido");
      const origin = req.headers.origin;
      if (origin) {
        const okOrigin =
          origin === `http://127.0.0.1:${boundPort}` ||
          origin === `http://localhost:${boundPort}` ||
          origin === `http://host.docker.internal:${boundPort}` ||
          [...allowedHosts].some((h) => origin === `https://${h}`);
        if (!okOrigin) throw new HttpError(403, "Origen no permitido");
      }
      const url = new URL(req.url ?? "/", `http://${host}`);
      if (url.pathname === "/api/devices/redeem") {
        if (req.method !== "POST") throw new HttpError(405, "Método no permitido");
        const body = await readJson(req);
        const enrolled = devices.redeem(body.token, body.name);
        res.setHeader("set-cookie", `kioku_key=${enrolled.key}; HttpOnly; SameSite=Strict; Path=/; Max-Age=31536000${local ? "" : "; Secure"}`);
        return sendJson(res, 201, enrolled.device);
      }
      if (url.pathname.startsWith("/api/")) {
        const open = url.pathname === "/api/health" || BEARER_ROUTES.has(url.pathname);
        const role = roleOf(req);
        if (!open && !role) throw new HttpError(401, "Falta la clave de Kioku: abre la interfaz con `kioku open` (o `kioku url`)");
        await api(req, res, url, role === "companion" || role === "computer" ? "full" : role ?? "full", role === "companion", role !== "computer");
      } else if (req.method === "GET") {
        // Intercambio de clave: /…?k=<clave> deja la cookie y redirige a la ruta limpia (el fragmento #… lo conserva el navegador).
        const given = url.searchParams.get("k") ?? undefined;
        const valid = keyMatches(key, given) ? key : mobileCredential(given) || computerCredential(given) ? given : null;
        if (valid) {
          url.searchParams.delete("k");
          res.writeHead(302, {
            // Un año: el móvil no debe volver a pedir la clave. `Secure` en cuanto el acceso no es local (HTTPS de Tailscale).
            "set-cookie": `kioku_key=${valid}; HttpOnly; SameSite=Strict; Path=/; Max-Age=31536000${local ? "" : "; Secure"}`,
            location: url.pathname + url.search, "cache-control": "no-store",
          });
          return res.end();
        }
        await serveStatic(res, url.pathname);
      } else throw new HttpError(405, "Método no permitido");
    } catch (e) {
      if (res.headersSent) return res.end();
      if (e instanceof HttpError || e instanceof DeviceError || e instanceof ConnectionError || e instanceof UpdateError) return sendJson(res, e.status, { error: e.message });
      if (e instanceof VaultError) {
        const status = e.code === "not-found" ? 404 : e.code === "conflict" || e.code === "exists" ? 409 : 400;
        return sendJson(res, status, { error: e.message, code: e.code });
      }
      if (e instanceof MemoryError) {
        const status = e.code === "not-found" ? 404 : e.code === "conflict" ? 409 : e.code === "unavailable" ? 503 : 400;
        return sendJson(res, status, { error: e.message, code: e.code });
      }
      console.error(e);
      sendJson(res, 500, { error: (e as Error).message });
    }
  });

  const start = opts.port ?? DEFAULT_PORT;
  let port = start;
  for (;;) {
    try {
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(port, "127.0.0.1", () => { server.off("error", reject); resolve(); });
      });
      break;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "EADDRINUSE" && port < start + 20) { port++; continue; }
      throw e;
    }
  }
  boundPort = (server.address() as AddressInfo).port;
  port = boundPort;
  organizer?.start();
  mobileOrganizer?.start();
  await captureQueue.start().catch(() => undefined); // una cola ilegible no impide arrancar; el fichero se queda como está
  externalCalendars?.start();
  if (opts.routines) routineRunner?.start();
  if (opts.routines && opts.assistant) initiative.start();
  return {
    port, url: `http://127.0.0.1:${port}`, sessions, assistantTools, key, companion: hub, initiative,
    close: () => new Promise((resolve) => {
      unsubUpdates();
      if (!opts.updates) updates.close();
      clearInterval(keepAlive);
      captureQueue.stop();
      hub.close();
      organizer?.stop();
      mobileOrganizer?.stop();
      routineRunner?.stop();
      externalCalendars?.stop();
      initiative.stop();
      for (const s of mobileStreams) s.abort();
      for (const c of sseClients.keys()) c.end();
      server.close(() => resolve());
      server.closeAllConnections();
    }),
  };
}
