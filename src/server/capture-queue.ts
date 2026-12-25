// Cola de capturas rápidas de escritorio: el servidor guarda el encargo en disco y responde al instante; Kio lo atiende
// después, de uno en uno y en orden. Un reinicio no repite un trabajo que ya empezó ni pierde el texto sin guardar.
import type { CaptureResult } from "../core/kioku.ts";
import { ulid } from "../core/ids.ts";

export interface CaptureContext {
  route: string;
  path?: string;
}

export type CaptureStatus = "done" | "reply" | "saved" | "interrupted";

/** Cómo acabó una captura que Kio atendió en segundo plano (evento `capture.result`). */
export interface CaptureOutcome {
  id: string;
  conversation: string;
  status: CaptureStatus;
  text: string;
  path: string | null;
  /** En el orden en que hay que deshacerlas (la última acción primero). */
  undoIds: string[];
}

export interface CaptureJob {
  id: string;
  text: string;
  context?: CaptureContext;
  conversation: string;
  createdAt: number;
  /** `queued`: en espera · `saving`: guardando literal · `running`: turno empezado · `finished`: resultado durable pendiente de avisar. */
  state: "queued" | "saving" | "running" | "finished";
  /** Sesión del turno, persistida ANTES de pedir nada al modelo. */
  sessionId?: string;
  /** Vino de otro ordenador: su credencial vive solo en memoria y nunca se guarda en disco. */
  computer?: boolean;
  /** Resultado ya calculado y durable. */
  outcome?: CaptureOutcome;
}

export interface CaptureTurnOutcome {
  answer: string;
  /** Dejó opciones, propuestas o borradores pendientes que atender. */
  asks: boolean;
}

export interface CaptureActionInfo {
  /** Ids de Deshacer en el orden en que hay que aplicarlos (la última acción primero). */
  undoIds: string[];
  /** Resumen de cada acción, en orden cronológico. */
  summaries: string[];
  /** Nota tocada o creada por la primera acción útil. */
  path: string | null;
  /** Hubo alguna escritura, con o sin registro de Deshacer. */
  any: boolean;
}

export interface CaptureQueueDeps {
  /** Contenido de `.kioku/capture-queue.json` (null si no existe). */
  read(): Promise<string | null>;
  /** Escritura atómica de la cola. */
  write(text: string): Promise<void>;
  /** Aparta un fichero ilegible con otro nombre para no perder capturas. */
  quarantine(raw: string): Promise<void>;
  now(): number;
  newId(): string;
  /** ¿Hay modelo que responda ahora? (puede tardar; nunca se pregunta al encolar). */
  available(): Promise<boolean>;
  /** ¿Kio está libre? */
  idle(): boolean;
  /** Otro ordenador: la credencial en memoria sigue vinculada. */
  computerAllowed(jobId: string): boolean;
  /** Ejecuta el turno de captura; cierra su sesión antes de resolver o lanzar. */
  run(job: CaptureJob, hooks: CaptureTurnHooks): Promise<CaptureTurnOutcome>;
  /** Guarda literal; si ya existe la nota de este intento, devuelve esa sin duplicarla. */
  literal(job: CaptureJob): Promise<CaptureResult>;
  /** Acciones de una sesión, con y sin registro de Deshacer. */
  actions(sessionId: string): Promise<CaptureActionInfo>;
  /** Marca la conversación oculta (en curso, done, saved) o visible (reply, interrupted). */
  hide(conversation: string, hidden: boolean): Promise<void>;
  /** Añade a la conversación el error de un cierre a medias (solo al recuperar un turno con acciones). */
  interrupted(conversation: string, undoIds: string[]): Promise<void>;
  /** Entrega el resultado ya durable (evento y aviso). */
  finish(result: CaptureOutcome): Promise<void> | void;
}

export interface CaptureTurnHooks {
  /** La sesión ya existe: persiste su id antes de empezar el turno. */
  sessionStarted(sessionId: string): Promise<void>;
  /** El turno ya empezó (mensaje del usuario guardado): oculta la conversación mientras corre. */
  turnStarted(conversation: string): Promise<void>;
}

export interface CaptureQueueStartOptions {
  /** Espera entre comprobaciones mientras Kio está ocupado. */
  pollMs?: number;
  /** Espera tras un error al guardar. */
  retryMs?: number;
}

export const CAPTURE_POLL_MS = 250;
/** Tras un error al guardar (disco lleno, bóveda bloqueada) se reintenta con calma: el trabajo sigue en la cola. */
const RETRY_MS = 5_000;

const INTERRUPTED_TEXT = "Kio se quedó a medias con tu captura y no la repetirá. Abre el chat para ver qué llegó a hacer.";

/** Texto del aviso cuando no se pudo atender con Kio y se guardó literal. */
export function savedText(result: CaptureResult): string {
  if (result.kind === "capture" && !result.parked) return "Kio no pudo atenderla. Tu texto está en «Sin organizar».";
  if (result.kind === "capture" && result.parked) return "Kio no pudo atenderla. Tu texto está guardado para después del foco.";
  const message = (result.message || "Tu texto está guardado").replace(/\s+/g, " ").trim();
  return `Kio no pudo atenderla. ${/[.!?]$/.test(message) ? message : `${message}.`}`;
}

/** Una respuesta así de larga dice algo («Hecho.» no) y cabe en un aviso. */
const tellsEnough = (said: string): boolean => said.length >= 24 && said.length <= 160;

const plain = (text: string, max = 400): string => {
  const one = text.replace(/\*\*|__|`/g, "").replace(/\s+/g, " ").trim();
  return one.length > max ? `${one.slice(0, max - 1)}…` : one;
};

const endsQuestion = (answer: string): boolean => /[?]\s*$/.test(answer.replace(/[*_`"»)\]]+\s*$/u, "").trimEnd());

export class CaptureQueue {
  private d: CaptureQueueDeps;
  private jobs: CaptureJob[] = [];
  private loaded: Promise<void> | null = null;
  private pumping = false;
  private stopped = true;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private writes: Promise<void> = Promise.resolve();
  private blocked = false;
  private pollMs: number;
  private retryMs: number;

  constructor(d: CaptureQueueDeps, opts: CaptureQueueStartOptions = {}) {
    this.d = d;
    this.pollMs = opts.pollMs ?? CAPTURE_POLL_MS;
    this.retryMs = opts.retryMs ?? RETRY_MS;
  }

  /** Genera un id de trabajo antes de encolarlo (útil para asociar credenciales en memoria). */
  newJobId(): string {
    return this.d.newId() || ulid().toLowerCase();
  }

  private async load(): Promise<void> {
    if (!this.loaded) this.loaded = this.loadNow();
    return this.loaded;
  }

  private async loadNow(): Promise<void> {
    const raw = await this.d.read();
    if (!raw) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      await this.quarantine(raw);
      return;
    }
    const jobs = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as { jobs?: unknown }).jobs : null;
    if (!Array.isArray(jobs) || !jobs.every((x) => x && typeof x === "object"
      && typeof (x as CaptureJob).id === "string" && typeof (x as CaptureJob).text === "string"
      && typeof (x as CaptureJob).conversation === "string")) {
      await this.quarantine(raw);
      return;
    }
    this.jobs = (jobs as CaptureJob[]).map((j) => ({ ...j, state: j.state ?? "queued" }));
  }

  private async quarantine(raw: string): Promise<void> {
    try {
      await this.d.quarantine(raw);
      this.jobs = [];
    } catch {
      // No se pudo apartar: se arranca igual, pero no se pisa el fichero dañado perdiendo capturas.
      this.blocked = true;
      this.jobs = [];
    }
  }

  private persist(): Promise<void> {
    if (this.blocked) return Promise.reject(new Error("La cola de capturas está dañada y no se ha podido apartar"));
    const text = JSON.stringify({ jobs: this.jobs }, null, 2) + "\n";
    const run = this.writes.then(() => this.d.write(text));
    this.writes = run.catch(() => undefined);
    return run;
  }

  /** Guarda un trabajo en disco ANTES de responder `{ queued: true }`. */
  async enqueue(input: { text: string; context?: CaptureContext; computer?: boolean }, o: { id?: string } = {}): Promise<CaptureJob> {
    await this.load();
    if (this.blocked) throw new Error("La cola de capturas está dañada y no se ha podido apartar");
    const id = o.id ?? this.newJobId();
    const job: CaptureJob = {
      id,
      text: input.text,
      ...(input.context ? { context: input.context } : {}),
      conversation: `captura-${id}`,
      createdAt: this.d.now(),
      state: "queued",
      ...(input.computer ? { computer: true } : {}),
    };
    this.jobs.push(job);
    try {
      await this.persist();
    } catch (e) {
      this.jobs = this.jobs.filter((x) => x.id !== id);
      throw e;
    }
    this.kick();
    return job;
  }

  /** Arranca: carga la cola (apartando un JSON roto si hace falta) y empieza a atender. */
  async start(o: CaptureQueueStartOptions = {}): Promise<void> {
    if (o.pollMs !== undefined) this.pollMs = o.pollMs;
    this.stopped = false;
    await this.load();
    this.kick();
  }

  /** Para la cola sin dejar temporizadores ni marcar como fallido un trabajo que se podrá retomar o recuperar. */
  stop(): void {
    this.stopped = true;
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
  }

  private kick(): void {
    if (this.stopped || this.pumping) return;
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    void this.pump().catch(() => {
      this.schedule(this.retryMs);
    });
  }

  private schedule(ms = this.pollMs): void {
    if (this.stopped || this.timer) return;
    this.timer = setTimeout(() => { this.timer = null; this.kick(); }, ms);
    this.timer.unref?.();
  }

  private async pump(): Promise<void> {
    if (this.pumping || this.stopped) return;
    this.pumping = true;
    try {
      await this.load();
      while (!this.stopped) {
        const job = this.jobs[0];
        if (!job) break;
        if (job.state === "finished" && job.outcome) {
          await this.deliver(job);
          continue;
        }
        if (job.state === "running" && job.sessionId) {
          await this.recover(job);
          continue;
        }
        if (job.state === "queued") {
          if (job.computer && !this.d.computerAllowed(job.id)) {
            await this.saveLiteral(job);
            continue;
          }
        }
        if (job.state === "saving") {
          await this.saveLiteral(job);
          continue;
        }
        if (!this.d.idle()) {
          this.schedule();
          break;
        }
        if (job.computer && !this.d.computerAllowed(job.id)) {
          await this.saveLiteral(job);
          continue;
        }
        const available = await this.d.available().catch(() => false);
        if (this.stopped) break;
        if (!available) {
          await this.saveLiteral(job);
          continue;
        }
        await this.runTurn(job);
      }
    } finally {
      this.pumping = false;
    }
  }

  private remove(job: CaptureJob): Promise<void> {
    this.jobs = this.jobs.filter((x) => x !== job && x.id !== job.id);
    return this.persist();
  }

  private async deliver(job: CaptureJob): Promise<void> {
    const outcome = job.outcome;
    if (!outcome) { await this.remove(job); return; }
    // El resultado ya es durable: el trabajo sale del archivo antes de avisar, así un corte no lo repite.
    await this.remove(job);
    if (this.stopped) return;
    try { await this.d.finish(outcome); } catch { /* un aviso fallido no afecta a la captura */ }
  }

  /** Persiste el resultado durable antes de avisar; si se para después, se entregará al arrancar. */
  private async finishJob(job: CaptureJob, outcome: CaptureOutcome): Promise<void> {
    job.outcome = outcome;
    job.state = "finished";
    await this.persist();
    if (this.stopped) return;
    await this.deliver(job);
  }

  private async hide(conversation: string, hidden: boolean): Promise<void> {
    await this.d.hide(conversation, hidden).catch(() => undefined);
  }

  private async runTurn(job: CaptureJob): Promise<void> {
    if (job.state !== "running") {
      job.state = "running";
      job.sessionId = undefined;
    }
    let error: unknown;
    let turn: CaptureTurnOutcome | undefined;
    try {
      turn = await this.d.run(job, {
        sessionStarted: async (sessionId) => {
          job.state = "running";
          job.sessionId = sessionId;
          await this.persist();
        },
        turnStarted: async (conversation) => {
          await this.hide(conversation, true);
        },
      });
    } catch (e) {
      error = e;
    }
    if (this.stopped) return;
    const actions = job.sessionId ? await this.d.actions(job.sessionId) : emptyActions();
    if (error !== undefined) {
      if (actions.any) {
        await this.hide(job.conversation, false);
        await this.finishJob(job, { id: job.id, conversation: job.conversation, status: "interrupted", text: INTERRUPTED_TEXT, path: actions.path, undoIds: actions.undoIds });
        return;
      }
      job.sessionId = undefined;
      await this.saveLiteral(job);
      return;
    }
    const outcome = turn ?? { answer: "", asks: false };
    const asks = outcome.asks || endsQuestion(outcome.answer);
    if (actions.any && !asks) {
      // La respuesta de Kio suele decir más que el registro («al martes a las 16:30»); si no, valen los resúmenes de lo hecho.
      const said = plain(outcome.answer);
      const text = said && (tellsEnough(said) || !actions.summaries.length) ? said : plain(actions.summaries.join(" · ")) || "Kio hizo los cambios pedidos.";
      await this.hide(job.conversation, true);
      await this.finishJob(job, { id: job.id, conversation: job.conversation, status: "done", text, path: actions.path, undoIds: actions.undoIds });
      return;
    }
    const answer = outcome.answer.trim();
    if (!answer && !actions.any && !asks) {
      // El modelo no dijo ni hizo nada: el texto no se queda solo en un chat vacío.
      await this.saveLiteral(job);
      return;
    }
    await this.hide(job.conversation, false);
    await this.finishJob(job, {
      id: job.id, conversation: job.conversation, status: "reply",
      text: answer || "Kio ha respondido. Abre el chat para verlo.",
      path: actions.path, undoIds: actions.undoIds,
    });
  }

  /** Un turno que quedó en marcha tras un reinicio no se vuelve a pedir a Kio. */
  private async recover(job: CaptureJob): Promise<void> {
    const actions = job.sessionId ? await this.d.actions(job.sessionId) : emptyActions();
    if (this.stopped) return;
    if (!actions.any) {
      job.sessionId = undefined;
      await this.saveLiteral(job);
      return;
    }
    await this.hide(job.conversation, false);
    try { await this.d.interrupted(job.conversation, actions.undoIds); } catch { /* el resultado sigue siendo válido */ }
    if (this.stopped) return;
    await this.finishJob(job, {
      id: job.id, conversation: job.conversation, status: "interrupted", text: INTERRUPTED_TEXT,
      path: actions.path, undoIds: actions.undoIds,
    });
  }

  private async saveLiteral(job: CaptureJob): Promise<void> {
    if (this.stopped) return;
    if (job.state !== "saving") {
      job.sessionId = undefined;
      job.state = "saving";
      await this.persist();
    }
    if (this.stopped) return;
    const result = await this.d.literal(job);
    if (this.stopped) return;
    await this.hide(job.conversation, true);
    await this.finishJob(job, {
      id: job.id, conversation: job.conversation, status: "saved",
      text: savedText(result), path: result.path, undoIds: [],
    });
  }
}

const emptyActions = (): CaptureActionInfo => ({ undoIds: [], summaries: [], path: null, any: false });
