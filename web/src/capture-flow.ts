// Entrada única en lenguaje natural para captura (diálogo de captura rápida y ventana Quick).
// En el escritorio la captura se entrega al servidor y Kio la atiende después; en el móvil se le pide a Kio y se espera su
// respuesta. Sin asistente se guarda literal. Nunca se repite una operación ambigua.
import { ApiError, api, lsGet, lsSet } from "./api.ts";
import type { CaptureResult } from "./types.ts";
import { postCapture } from "./offline/capture.ts";
import { submit as submitMobileCapture } from "./offline/runtime.ts";
import { isDemoMode } from "./demo/mode.ts";
import { isMobile } from "./role.ts";
import type { QueuedCapture } from "./offline/store.ts";

export interface CaptureContext { route: string; path?: string }

export interface CaptureAskBody {
  surface: "capture";
  message: string;
  context: CaptureContext;
  conversation?: string;
}

export interface CaptureAskResponse {
  answer: string;
  reads?: string[];
  actions?: unknown[];
  conversation?: string;
}

export type EnqueueResponse = { queued: true; id: string } | { queued: false; result: CaptureResult };

/** Cómo acabó una captura que Kio atendió en segundo plano (evento `capture.result`). */
export interface CaptureOutcome {
  id: string;
  conversation: string;
  status: "done" | "reply" | "saved" | "interrupted";
  text: string;
  path: string | null;
  /** En el orden en que hay que deshacer. */
  undoIds: string[];
}

export interface MobileQueueResult {
  sent: true;
  result: CaptureResult;
  durable: boolean;
}
export interface MobileQueuedResult {
  sent: false;
  queued: QueuedCapture;
  durable: boolean;
}
export type MobileSubmitResult = MobileQueueResult | MobileQueuedResult;

export type NaturalOutcome =
  /** Guardada en el servidor: Kio la atiende en segundo plano y avisa. */
  | { kind: "accepted"; message: string }
  | { kind: "assistant"; answer: string; conversation?: string; reads?: string[]; actions?: unknown[] }
  | { kind: "saved"; result: CaptureResult; message: string; opId?: string }
  | { kind: "queued"; queued: QueuedCapture; durable: boolean; message: string }
  | { kind: "error"; error: string; ambiguous: boolean; retryOpId?: string };

export interface NaturalRequest {
  text: string;
  context: CaptureContext;
  conversation?: string;
  mobile: boolean;
  online: boolean;
  demo?: boolean;
  /** Se reutiliza si un guardado anterior quedó en un estado ambiguo. */
  opId?: string;
}

export interface NaturalDeps {
  ask(body: CaptureAskBody): Promise<CaptureAskResponse>;
  enqueue(body: { text: string; context: CaptureContext }, opId: string): Promise<EnqueueResponse>;
  saveDirect(text: string, opId: string): Promise<CaptureResult>;
  submitMobile(text: string, options: { offline: boolean }): Promise<MobileSubmitResult>;
  newId(): string;
}

const fallbackId = (): string => {
  const c = typeof crypto !== "undefined" ? crypto : undefined;
  if (c && "randomUUID" in c) return c.randomUUID();
  return `cap-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
};

export const defaultNaturalDeps: NaturalDeps = {
  ask: (body) => api<CaptureAskResponse>("POST", "/api/assistant/ask", body),
  enqueue: (body, opId) => api<EnqueueResponse>("POST", "/api/capture/ask", body, { "x-kioku-op": opId }),
  saveDirect: (text, opId) => postCapture(text, opId, true),
  submitMobile: (text, { offline }) => submitMobileCapture(text, { natural: true, offline }),
  newId: fallbackId,
};

export const currentContext = (hash?: string): CaptureContext => {
  const raw = (hash ?? (typeof location !== "undefined" ? location.hash : "")).replace(/^#/, "");
  let route = raw || "/hoy";
  try { route = decodeURIComponent(raw) || "/hoy"; } catch { /* ruta mal formada: se deja tal cual */ }
  const [head, ...rest] = route.split("/").filter(Boolean);
  const arg = rest.join("/");
  if ((head === "nota" || head === "proyecto" || head === "bases") && arg.toLowerCase().endsWith(".md")) return { route, path: arg };
  return { route };
};

export const isCaptureUnavailable = (e: unknown): boolean =>
  e instanceof ApiError && e.status === 503 && e.code === "capture_unavailable";

const savedMessage = (result: CaptureResult): string => [result.message, ...(result.warnings ?? [])].filter(Boolean).join(" · ");

const queuedMessage = (durable: boolean): string =>
  durable
    ? "Guardada sin conexión. Se enviará al volver la red."
    : "Guardada sin conexión solo en esta ventana: el almacenamiento persistente no está disponible.";

const errorText = (e: unknown): string => e instanceof Error ? e.message : String(e);

const definitiveSaveError = (e: unknown): boolean => {
  if (!(e instanceof ApiError)) return false;
  return e.status >= 400 && e.status < 500 && e.status !== 408 && e.status !== 429;
};

const ambiguousAsk = (e: unknown): boolean => {
  if (!(e instanceof ApiError)) return true; // red caída al pedir: el servidor pudo haber actuado
  return ![400, 401, 403, 404].includes(e.status);
};

const askFailure = (e: unknown): string => {
  if (ambiguousAsk(e)) {
    const detail = e instanceof TypeError ? "se cortó la conexión" : errorText(e);
    return `No se pudo confirmar si Kio terminó: ${detail}. No lo he vuelto a guardar para no duplicar cambios.`;
  }
  return errorText(e);
};

async function saveLiteral(req: NaturalRequest, deps: NaturalDeps, forcedOffline: boolean): Promise<NaturalOutcome> {
  const opId = req.opId ?? deps.newId();
  const mobile = req.mobile && !req.demo;
  if (mobile) {
    try {
      const r = await deps.submitMobile(req.text, { offline: forcedOffline });
      if (r.sent) return { kind: "saved", result: r.result, message: savedMessage(r.result) };
      return { kind: "queued", queued: r.queued, durable: r.durable, message: queuedMessage(r.durable) };
    } catch (e) {
      return { kind: "error", error: errorText(e), ambiguous: false };
    }
  }
  return saveOnce(opId, async () => {
    const result = await deps.saveDirect(req.text, opId);
    return { kind: "saved", result, message: savedMessage(result), opId };
  });
}

/** Un guardado con identificador: si no se sabe si llegó, se reintenta con el mismo para no duplicarlo. */
async function saveOnce(opId: string, run: () => Promise<NaturalOutcome>): Promise<NaturalOutcome> {
  try { return await run(); } catch (e) {
    if (definitiveSaveError(e)) return { kind: "error", error: errorText(e), ambiguous: false };
    return {
      kind: "error",
      ambiguous: true,
      retryOpId: opId,
      error: `No se pudo confirmar si se guardó la captura (${errorText(e)}). Vuelve a intentarlo: se reutilizará el mismo envío para no duplicarla.`,
    };
  }
}

/** Escritorio: el servidor la guarda en disco y contesta enseguida; lo que haga Kio llega después como aviso. */
function handOver(req: NaturalRequest, deps: NaturalDeps): Promise<NaturalOutcome> {
  const opId = req.opId ?? deps.newId();
  return saveOnce(opId, async () => {
    const r = await deps.enqueue({ text: req.text, context: req.context }, opId);
    return r.queued
      ? { kind: "accepted", message: "Guardado. Kio se encarga y te avisa." }
      : { kind: "saved", result: r.result, message: savedMessage(r.result), opId };
  });
}

const NOTICE_MAX = 160;

/** El aviso de una captura ya atendida: qué dice, qué abre y qué se puede deshacer. */
export function captureNotice(r: CaptureOutcome): { text: string; open: string; undoIds: string[] } {
  const line = r.text.replace(/\*\*|__|`/g, "").replace(/\s+/g, " ").trim(); // el aviso no interpreta Markdown
  const short = line.length > NOTICE_MAX ? `${line.slice(0, NOTICE_MAX - 1)}…` : line;
  const chat = `/asistente/chat/${r.conversation}`;
  const open = (r.status === "done" || r.status === "saved") && r.path ? `/nota/${r.path}` : chat;
  return { text: r.status === "reply" ? `Kio: ${short}` : short, open, undoIds: r.undoIds };
}

/**
 * En el escritorio entrega la captura y no espera a Kio. En el móvil se la pide: si no hay asistente antes de actuar (503 capture_unavailable),
 * sin red en el móvil o en la demo, la guarda literal con natural:true. Un fallo ambiguo (por ejemplo
 * 502 tras actuar o red cortada) no se reenvía como captura para no duplicar cambios.
 */
export async function runNatural(req: NaturalRequest, deps: NaturalDeps = defaultNaturalDeps): Promise<NaturalOutcome> {
  const text = req.text.trim();
  if (!text) return { kind: "error", error: "Escribe algo para guardar o pedir a Kio.", ambiguous: false };
  const request = { ...req, text };
  const offlineMobile = request.mobile && !request.online;
  if (request.demo || offlineMobile) return saveLiteral(request, deps, offlineMobile);
  if (!request.mobile) return handOver(request, deps);

  const askedConversation = request.conversation ?? deps.newId();
  const body: CaptureAskBody = {
    surface: "capture",
    message: request.text,
    context: { route: request.context.route, ...(request.context.path ? { path: request.context.path } : {}) },
    conversation: askedConversation,
  };
  try {
    const res = await deps.ask(body);
    const answer = String(res.answer ?? "").trim();
    if (!answer) return { kind: "error", error: "Kio no devolvió ninguna respuesta.", ambiguous: true };
    return {
      kind: "assistant",
      answer,
      conversation: res.conversation ?? askedConversation,
      reads: res.reads ?? [],
      actions: res.actions ?? [],
    };
  } catch (e) {
    if (isCaptureUnavailable(e)) return saveLiteral(request, deps, false);
    return { kind: "error", error: askFailure(e), ambiguous: ambiguousAsk(e) };
  }
}

export interface NaturalSendOptions {
  online?: boolean;
  conversation?: string;
  opId?: string;
  deps?: NaturalDeps;
}

/** Atajo para las interfaces: detecta rol, demo y red, y conserva el hilo que corresponda. */
export function sendNatural(text: string, options: NaturalSendOptions = {}): Promise<NaturalOutcome> {
  const mobile = isMobile();
  const online = options.online ?? (!mobile || (typeof navigator === "undefined" || navigator.onLine !== false));
  return runNatural(
    {
      text,
      context: currentContext(),
      conversation: options.conversation,
      mobile,
      online,
      demo: isDemoMode(),
      opId: options.opId,
    },
    options.deps,
  );
}

// ───────── aviso de privacidad: mismo consentimiento que el Asistente (`assistant.privacy.v3`) ─────────

export const PRIVACY_KEY = "assistant.privacy.v3";
export const privacyAcknowledged = (): boolean => lsGet(PRIVACY_KEY) === "1";
export const acknowledgePrivacy = (): void => lsSet(PRIVACY_KEY, "1");

export interface AssistantEngineInfo { local: boolean; available: boolean; origin?: string | null; model?: string | null }

/** Dónde corre el modelo y si el asistente puede atender. Si no se puede saber, se trata como remoto. */
export async function fetchAssistantEngine(): Promise<AssistantEngineInfo | null> {
  try {
    const [e, status] = await Promise.all([
      api<{ local?: unknown; origin?: unknown; model?: unknown }>("GET", "/api/assistant/engine"),
      api<{ ok?: unknown }>("GET", "/api/assistant/status"),
    ]);
    return {
      local: e?.local === true,
      available: status?.ok === true,
      origin: typeof e?.origin === "string" ? e.origin : null,
      model: typeof e?.model === "string" ? e.model : null,
    };
  } catch {
    return null;
  }
}

/** ¿Hay que enseñar el aviso antes de enviar a Kio? Sin asistente se guardará literal; local no saca nada del equipo. */
export function privacyGate(engine: AssistantEngineInfo | null): boolean {
  if (engine?.available === false) return false;
  return !privacyAcknowledged() && engine?.local !== true;
}
