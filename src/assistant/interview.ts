// Entrevista «Que Kio te conozca»: preguntas fijas, respuestas con cita literal y estado en `.kioku/interview.json`.
// Nada se guarda en el perfil ni en la memoria hasta que la interfaz manda guardar.
import { parseProfileField, PROFILE_FIELDS, type Profile, type ProfileField } from "../core/profile.ts";
import { VaultError, type Vault } from "../core/vault.ts";
import { MAX_MEMORY_LENGTH } from "./memory.ts";

export const INTERVIEW_FILE = "interview.json";
export const INTERVIEW_TITLE = "Que Kio te conozca";
export const INTERVIEW_GREETING = "Hola, soy Kio. Te hago unas preguntas para saber cómo te organizas; no se guarda nada hasta que pulses Guardar.";
export const INTERVIEW_SAVED = "He guardado lo que sé de ti. Puedes revisarlo o cambiarlo cuando quieras en «Lo que Kio sabe de ti».";

export const INTERVIEW_READY = "Ya lo tengo todo. Revisa el resumen, corrige lo que haga falta y pulsa Guardar.";
/** Lo que devuelve un motor cuando el modelo responde vacío. */
const NO_TEXT = "(El modelo no devolvió texto.)";

export const TOPICS = ["uses", "areas", "schedule", "maxTasks", "captures", "doubts", "extra"] as const;
export type Topic = ProfileField | "extra";

export const QUESTIONS: Record<Topic, string> = {
  uses: "¿Para qué vas a usar Kioku?",
  areas: "¿Qué partes de tu vida quieres separar? (trabajo, estudios, casa…)",
  schedule: "¿Qué días y horas quieres que planifique?",
  maxTasks: "¿Cuántas tareas te caben en un día normal?",
  captures: "¿Ordeno tus capturas yo solo o no las toco?",
  doubts: "Si dudo, ¿te pregunto o lo dejo sin tocar?",
  extra: "¿Algo más que deba saber? (turnos, salud, manías)",
};

export interface InterviewAnswer {
  value?: unknown;
  skipped?: true;
  /** Dato personal contado antes de la última pregunta: se conserva, pero «¿Algo más?» sigue pendiente. */
  open?: true;
  quote: string;
}

export interface InterviewState {
  conversation: string;
  startedAt: string;
  answers: Partial<Record<Topic, InterviewAnswer>>;
}

export interface InterviewView {
  conversation: string;
  ready: boolean;
  missing: Topic[];
  draft: Profile;
  facts: string[];
}

export interface InterviewNote {
  value?: unknown;
  skip?: boolean;
  quote?: unknown;
}

const bad = (message: string): never => { throw new VaultError("invalid", message); };

/** Texto comparable: sin mayúsculas, tildes ni puntuación, con espacios colapsados. */
export function normalizeText(raw: string): string {
  return raw.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim().replace(/\s+/g, " ");
}

const wordsOf = (text: string): string[] => {
  const norm = normalizeText(text);
  return norm ? norm.split(" ") : [];
};

function parseFact(raw: unknown, i: number): string {
  const text = typeof raw === "string" ? raw.replace(/\s+/g, " ").trim() : "";
  if (!text) return bad(`Falta el texto del dato ${i + 1}`);
  if (text.length > MAX_MEMORY_LENGTH) return bad(`Cada dato admite hasta ${MAX_MEMORY_LENGTH} caracteres`);
  return text;
}

function parseExtra(raw: unknown): string[] {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > 10) return bad("«extra» debe ser una lista de 1 a 10 frases");
  return raw.map(parseFact);
}

/** Lista de datos para la memoria al guardar: hasta 10 frases no vacías de hasta 300 caracteres. */
export function parseInterviewFacts(raw: unknown): string[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw) || raw.length > 10) return bad("«facts» debe ser una lista de hasta 10 frases");
  return raw.map(parseFact);
}

function parseState(text: string | null): InterviewState | null {
  if (!text) return null;
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { return null; }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  if (typeof o.conversation !== "string" || !o.conversation || typeof o.startedAt !== "string") return null;
  if (!o.answers || typeof o.answers !== "object" || Array.isArray(o.answers)) return null;
  const answers: Partial<Record<Topic, InterviewAnswer>> = {};
  for (const topic of TOPICS) {
    const a = (o.answers as Record<string, unknown>)[topic];
    if (a === undefined) continue;
    if (!a || typeof a !== "object" || Array.isArray(a)) return null;
    const x = a as Record<string, unknown>;
    if (typeof x.quote !== "string" || !x.quote.trim()) return null;
    if (x.skipped === true) { answers[topic] = { skipped: true, quote: x.quote }; continue; }
    if (!("value" in x)) return null;
    try {
      answers[topic] = { value: topic === "extra" ? parseExtra(x.value) : parseProfileField(topic, x.value), quote: x.quote, ...(x.open === true ? { open: true as const } : {}) };
    } catch { return null; }
  }
  return { conversation: o.conversation, startedAt: o.startedAt, answers };
}

/** Temas sin respuesta (ni valor ni saltado), en orden. */
export const missingTopics = (state: InterviewState): Topic[] => TOPICS.filter((t) => !state.answers[t] || state.answers[t]!.open);
export const nextTopic = (state: InterviewState): Topic | undefined => missingTopics(state)[0];

export function interviewGreeting(state: InterviewState): string {
  const topic = nextTopic(state);
  return topic ? `${INTERVIEW_GREETING}\n\n${QUESTIONS[topic]}` : INTERVIEW_GREETING;
}

export function interviewView(state: InterviewState, profile: Profile): InterviewView {
  const draft: Profile = { ...profile };
  for (const field of PROFILE_FIELDS) {
    const a = state.answers[field];
    if (a && !a.skipped && a.value !== undefined) (draft as Record<string, unknown>)[field] = a.value;
  }
  const extra = state.answers.extra;
  const facts = extra && !extra.skipped && Array.isArray(extra.value) ? extra.value as string[] : [];
  const missing = missingTopics(state);
  return { conversation: state.conversation, ready: missing.length === 0, missing, draft, facts };
}

function describeAnswer(a: InterviewAnswer): string {
  const quote = `cita: «${a.quote}»`;
  if (a.skipped) return `saltado (${quote})`;
  const value = typeof a.value === "string" ? `«${a.value}»` : JSON.stringify(a.value);
  return `${value} (${quote})`;
}

/** Instrucciones del motor durante la entrevista. Sustituyen a las generales: son cortas para que un modelo local conteste pronto. */
export const INTERVIEW_ROLE = `Eres Kio, el asistente de Kioku. Estás entrevistando al usuario para saber cómo se organiza. Hablas en español, de tú, cercano y breve.

En cada mensaje suyo:
1. Si contesta a algo, llama a note_answer con el campo de ese tema y, en quote, sus palabras copiadas tal cual. Puede contestar varios temas a la vez: apúntalos todos.
2. Después haz la siguiente pregunta que te indique la herramienta. Una sola pregunta por mensaje.

Reglas:
- No supongas nada. Si la respuesta está a medias (horas sin días, días sin horas, «por las tardes»), no apuntes ese tema y pregúntale justo lo que falta.
- Si no quiere contestar, no lo sabe o dice «paso», usa skip con el nombre del tema. Dile solo que lo dejas sin decidir: saltar no es elegir ninguna de las opciones.
- Si te pregunta algo, contéstale en una o dos frases y vuelve a la pregunta pendiente. No decidas por él.
- Si corrige algo de antes, vuelve a apuntarlo con el valor nuevo.
- El horario es cuándo quiere que le planifiques, no cuándo trabaja. Si te cuenta su turno, apúntalo en extra y pregúntale qué días y horas quiere planificar. Un horario que cruza la medianoche no se puede planificar: díselo y pregúntale por otras horas.
- Aquí no puedes crear ni cambiar notas, tareas ni citas. Nada queda guardado hasta que él pulse Guardar: no digas que ya está guardado.
- No le enseñes nombres de campos, JSON ni detalles de la herramienta.`;

/** Lo que cambia en cada mensaje: lo apuntado y la pregunta que el usuario tiene delante. */
export function interviewContext(state: InterviewState): string {
  const answered = TOPICS.filter((t) => state.answers[t]);
  const pending = nextTopic(state);
  return [
    "[Entrevista «Que Kio te conozca»]",
    `Apuntado hasta ahora:${answered.length ? "" : " nada todavía."}`,
    ...answered.map((t) => `- ${t}: ${describeAnswer(state.answers[t]!)}`),
    pending
      ? `Pregunta que le has hecho y sigue pendiente (${pending}): ${QUESTIONS[pending]}`
      : nextStep(state),
  ].join("\n");
}

/** Qué toca ahora, según lo que falte. */
export function nextStep(state: InterviewState): string {
  const next = nextTopic(state);
  return next
    ? `Si no la ha contestado ya, pregúntale ahora (${next}): ${QUESTIONS[next]}`
    : "No falta ninguna pregunta: dile que revise el resumen y pulse Guardar. Todavía no se ha guardado nada.";
}

/** El hilo no depende del modelo: si su respuesta no pregunta nada, se añade la que toca; al acabar, cómo guardar. */
export function interviewAnswer(answer: string, state: InterviewState): string {
  const next = nextTopic(state);
  const text = answer === NO_TEXT ? "" : answer.trim();
  if (next) return /\?/.test(text) ? text : [text, QUESTIONS[next]].filter(Boolean).join("\n\n");
  return /guardar/i.test(text) ? text : [text, INTERVIEW_READY].filter(Boolean).join("\n\n");
}

/** Respuestas de la entrevista en `.kioku/interview.json`. Escrituras en fila; un fichero roto equivale a no tener entrevista. */
export class InterviewStore {
  private vault: Vault;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(vault: Vault) {
    this.vault = vault;
  }

  private enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn);
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async load(): Promise<InterviewState | null> {
    return parseState(await this.vault.readInternal(INTERVIEW_FILE));
  }

  async read(): Promise<InterviewState | null> {
    return this.load();
  }

  async start(conversation: string): Promise<InterviewState> {
    return this.enqueue(async () => {
      const state: InterviewState = { conversation, startedAt: new Date().toISOString(), answers: {} };
      await this.vault.writeInternal(INTERVIEW_FILE, JSON.stringify(state, null, 2) + "\n");
      return state;
    });
  }

  async note(topic: Topic, input: InterviewNote, userMessages: string[]): Promise<InterviewState> {
    return this.enqueue(async () => {
      const state = await this.load();
      if (!state) return bad("No hay ninguna entrevista abierta");
      if (!TOPICS.includes(topic)) return bad(`Tema de entrevista desconocido: «${String(topic)}»`);
      const quote = typeof input.quote === "string" ? input.quote.trim() : "";
      const normQuote = normalizeText(quote);
      const found = normQuote !== "" && userMessages.some((m) => ` ${normalizeText(m)} `.includes(` ${normQuote} `));
      if (!found) return bad("Eso no lo ha dicho el usuario: pregúntaselo");
      let answer: InterviewAnswer;
      const before = topic === "extra" ? state.answers.extra : undefined;
      const facts = Array.isArray(before?.value) ? before.value as string[] : [];
      if (input.skip === true) {
        // «Nada más» no borra los datos que ya contó
        answer = facts.length ? { value: facts, quote: before!.quote } : { skipped: true, quote };
      } else {
        let value: unknown;
        if (topic === "extra") {
          value = parseExtra([...new Set([...facts, ...parseExtra(input.value)])]);
        } else {
          value = parseProfileField(topic, input.value);
          if (topic === "areas") {
            const userWords = userMessages.flatMap(wordsOf);
            for (const area of value as string[]) {
              const words = wordsOf(area).filter((w) => w.length >= 4);
              for (const w of words) {
                const prefix = w.slice(0, 4);
                if (!userWords.some((u) => u.length >= 4 && u.slice(0, 4) === prefix)) {
                  throw new VaultError("invalid", `El área «${area}» no la ha mencionado el usuario: pregúntaselo`);
                }
              }
            }
          }
        }
        const early = topic === "extra" && TOPICS.some((t) => t !== "extra" && !state.answers[t]);
        answer = { value, quote, ...(early ? { open: true as const } : {}) };
      }
      state.answers[topic] = answer;
      await this.vault.writeInternal(INTERVIEW_FILE, JSON.stringify(state, null, 2) + "\n");
      return state;
    });
  }

  async clear(): Promise<void> {
    return this.enqueue(async () => { await this.vault.removeInternal(INTERVIEW_FILE); });
  }
}
