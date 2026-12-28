// Conversaciones con el asistente, guardadas en el daemon (`.kioku/conversations/<id>.json`): texto plano, legible y
// borrable. Son la única copia: el panel de Kioku y el compañero de escritorio leen y escriben la misma, así que
// cambiar de interfaz no pierde el hilo.
import { createHash } from "node:crypto";
import { ulid } from "../core/ids.ts";
import { localDate } from "../core/dates.ts";
import type { Vault } from "../core/vault.ts";
import type { Step, Usage } from "./steps.ts";
import type { AttachmentRef } from "./attachments.ts";
import type { Choice } from "./confirmation.ts";
import { isExcludedPath } from "./policy.ts";
import { mentionsHiddenPath } from "./digests.ts";

export interface StoredMessage {
  id: string;
  role: "user" | "assistant";
  text: string;
  ts: string;
  error?: boolean;
  /** Notas leídas para responder. */
  reads?: string[];
  /** Identificadores de las acciones automáticas (Deshacer) de esta respuesta. */
  actions?: string[];
  /** Identificadores de las propuestas que nacieron en esta respuesta. */
  proposals?: string[];
  /** Interfaz desde la que se escribió («web», «desktop», «cli»…). */
  surface?: string;
  /** Lo que se adjuntó al mensaje. */
  attachments?: AttachmentRef[];
  /** Opciones tocables de una respuesta con decisión (el texto original sigue siendo la alternativa). */
  choices?: Choice[];
  /** Qué hizo para responder, paso a paso. */
  steps?: Step[];
  /** Razonamiento que envió el proveedor (recortado). */
  thinking?: string;
  usage?: Usage;
  /** Modelo que respondió. */
  model?: string;
  /** Identificador de la consulta que puso el móvil: con él recoge su respuesta si se cortó la conexión. */
  turn?: string;
  /** Duración del trabajo. */
  ms?: number;
}

export interface Conversation {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  messages: StoredMessage[];
  /** Kio está ayudando a preparar un plan: las respuestas de datos siguen en modo borrador hasta confirmar. */
  planning?: boolean;
  /** Captura en segundo plano en curso o terminada en «done»/«saved»: fuera de la lista de chats hasta que el usuario escriba en ella. */
  hidden?: boolean;
}

const MAX_MESSAGES = 400;
const DIR = "conversations";
const SAFE = /^[A-Za-z0-9_-]{1,80}$/;

export const newConversationId = (now = Date.now()): string => `c-${ulid(now).toLowerCase()}`;

/** Nombre de fichero de una conversación: el propio id si es simple; si no, su huella (nunca una ruta). */
export function conversationFile(id: string): string {
  return `${DIR}/${SAFE.test(id) ? id : `h-${createHash("sha256").update(id).digest("hex").slice(0, 40)}`}.json`;
}

const titleOf = (text: string): string => {
  const t = text.replace(/\s+/g, " ").trim();
  return t.length > 60 ? `${t.slice(0, 57)}…` : t || "Conversación";
};

export interface ConversationSearchFragment {
  role: "user" | "assistant";
  ts: string;
  text: string;
}

export interface ConversationSearchResult {
  id: string;
  title: string;
  /** Fecha local (AAAA-MM-DD) del mensaje que más encaja. */
  date: string;
  fragments: ConversationSearchFragment[];
}

export interface ConversationSearchOptions {
  /** Carpetas excluidas del asistente: fuera los mensajes que las leen o las nombran. */
  exclude?: string[];
  /** Conversación actual: nunca se devuelve. */
  excludeId?: string;
  /** Ámbito del móvil que pregunta: solo ve las suyas. Sin él, solo las del escritorio. */
  mobileScope?: string;
  limit?: number;
}

const SEARCH_FRAGMENT_CHARS = 300;
const SEARCH_MAX_FRAGMENTS = 3;

// Palabras vacías del español y verbos propios de preguntar por un chat pasado: no son el tema buscado.
const STOP_WORDS = new Set([
  "de", "del", "la", "el", "los", "las", "un", "una", "unos", "unas", "lo", "le", "les", "se", "su", "sus",
  "me", "te", "mi", "mis", "tu", "tus", "al", "a", "en", "y", "e", "o", "u", "que", "quien", "quienes", "cual", "cuales",
  "como", "cuanto", "cuanta", "cuantos", "cuantas", "cuando", "donde", "porque", "por", "para", "con", "sin", "sobre",
  "entre", "este", "esta", "estos", "estas", "ese", "esa", "esos", "esas", "aquel", "aquella", "algo", "algun", "alguna",
  "algunos", "algunas", "todo", "toda", "todos", "todas", "otro", "otra", "otros", "otras", "mas", "pero", "ya", "no",
  "si", "muy", "tanto", "tan", "hay", "es", "son", "era", "fue", "ser", "estan", "estoy", "he", "has", "ha", "hemos",
  "han", "haber", "tengo", "tienes", "tiene", "tenemos", "tener", "puedo", "puedes", "puede", "podemos", "voy", "vamos",
  "va", "van", "fui", "hablamos", "hable", "hablar", "hablaste", "dijimos", "dijiste", "dije", "dijo", "decir",
  "comentamos", "comente", "comentaste", "comentario", "conversacion", "conversaciones", "chat", "chats", "charla",
  "charlamos", "mencionamos", "mencione", "mencionaste", "contaste", "contamos", "cuentame", "dime", "preguntaste",
  "pregunte", "pregunta", "preguntas", "recordar", "recuerdas", "acuerdas", "acuerdate", "hoy", "ayer", "anteayer",
  "manana", "semana", "semanas", "pasado", "pasada", "ultimo", "ultima", "ultimos", "ultimas", "mes", "meses", "ano",
  "anos", "dia", "dias", "noche", "tarde", "hace", "atras", "acerca", "tema", "cosas",
]);

const foldText = (s: string): string => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
const tokensOf = (s: string): string[] => foldText(s).match(/[\p{L}\p{N}]+/gu) ?? [];

function usefulTerms(query: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const t of tokensOf(query)) {
    if (t.length < 2 || STOP_WORDS.has(t) || seen.has(t)) continue;
    seen.add(t);
    out.push(t);
  }
  return out;
}

/** Igual, o la misma palabra con otra terminación: «mudanza» encuentra «mudanzas» y al revés, pero «planta» no encuentra «plan». */
const sameWord = (term: string, token: string): boolean =>
  token === term || (term.length >= 4 && (token.startsWith(term) || (token.length >= 4 && term.length - token.length <= 1 && term.startsWith(token))));
const termMatches = (term: string, tokens: string[]): boolean => tokens.some((t) => sameWord(term, t));

function matchedTerms(terms: string[], tokens: string[]): string[] {
  return terms.filter((term) => termMatches(term, tokens));
}

/** Posición en el texto original de la primera coincidencia, comparando sin tildes ni mayúsculas. */
function matchPosition(text: string, terms: string[]): number {
  let folded = "";
  const map: number[] = [];
  let orig = 0;
  for (const ch of text) {
    const f = ch.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
    for (let i = 0; i < f.length; i++) { folded += f[i]; map.push(orig); }
    orig += ch.length;
  }
  const re = /[\p{L}\p{N}]+/gu;
  let m: RegExpExecArray | null;
  while ((m = re.exec(folded))) {
    const token = m[0];
    for (const term of terms) {
      if (sameWord(term, token)) return map[m.index] ?? 0;
    }
  }
  return -1;
}

function fragmentAround(text: string, terms: string[]): string {
  const MAX = SEARCH_FRAGMENT_CHARS;
  if (text.length <= MAX) return text.replace(/\s+/g, " ").trim();
  const pos = matchPosition(text, terms);
  const center = pos >= 0 ? pos : 0;
  const start = Math.max(0, Math.min(center - 100, text.length - MAX));
  const pre = start > 0 ? "…" : "";
  let post = start + MAX < text.length ? "…" : "";
  const end0 = Math.min(text.length, start + MAX - pre.length - post.length);
  if (end0 < text.length) post = "…"; else post = "";
  const room = MAX - pre.length - post.length;
  const piece = text.slice(start, start + room).replace(/\s+/g, " ").trim();
  return `${pre}${piece}${post}`;
}

const localDateOf = (ts: string): string => {
  const d = new Date(ts);
  return Number.isNaN(d.getTime()) ? ts.slice(0, 10) : localDate(d);
};

const messageHidden = (m: StoredMessage, exclude: string[]): boolean =>
  (m.reads ?? []).some((p) => isExcludedPath(p, exclude))
  || (m.steps ?? []).some((s) => typeof s.path === "string" && isExcludedPath(s.path, exclude))
  || mentionsHiddenPath(m.text ?? "", exclude);

export class ConversationStore {
  private vault: Vault;
  /** Las escrituras de una misma conversación van en fila. */
  private queues = new Map<string, Promise<unknown>>();

  constructor(vault: Vault) {
    this.vault = vault;
  }

  async get(id: string): Promise<Conversation | null> {
    const text = await this.vault.readInternal(conversationFile(id));
    if (!text) return null;
    try {
      const c = JSON.parse(text) as Conversation;
      return c && Array.isArray(c.messages) ? c : null;
    } catch {
      return null; // ilegible: se trata como inexistente, sin pisarla hasta que se escriba de nuevo
    }
  }

  append(id: string, m: Omit<StoredMessage, "id" | "ts"> & { ts?: string }): Promise<StoredMessage> {
    const run = (this.queues.get(id) ?? Promise.resolve()).then(async () => {
      const now = new Date();
      const cur = (await this.get(id)) ?? { id, title: "", createdAt: now.toISOString(), updatedAt: now.toISOString(), messages: [] };
      const msg: StoredMessage = { ...m, id: ulid(Math.max(now.getTime(), 0)), ts: m.ts ?? now.toISOString() };
      cur.messages = [...cur.messages, msg].slice(-MAX_MESSAGES);
      // El usuario vuelve a escribir en una conversación oculta: pasa a verse.
      if (m.role === "user" && cur.hidden) delete cur.hidden;
      if (!cur.title && m.role === "assistant" && (m.surface === "initiative" || m.surface === "routine")) cur.title = m.surface === "initiative" ? "Sugerencias de Kio" : "Mensajes de Kio";
      if (!cur.title && m.role === "user") cur.title = titleOf(m.text);
      cur.updatedAt = msg.ts;
      await this.vault.writeInternal(conversationFile(id), JSON.stringify(cur, null, 2) + "\n");
      return msg;
    });
    this.queues.set(id, run.catch(() => undefined));
    return run;
  }

  /** Crea una conversación con un título fijo y su primer mensaje del asistente (sin mensaje del usuario). */
  create(id: string, title: string, m: Omit<StoredMessage, "id" | "ts"> & { ts?: string }): Promise<StoredMessage> {
    const run = (this.queues.get(id) ?? Promise.resolve()).then(async () => {
      const now = new Date();
      const cur = (await this.get(id)) ?? { id, title, createdAt: now.toISOString(), updatedAt: now.toISOString(), messages: [] };
      if (!cur.title) cur.title = title;
      const msg: StoredMessage = { ...m, id: ulid(Math.max(now.getTime(), 0)), ts: m.ts ?? now.toISOString() };
      cur.messages = [...cur.messages, msg].slice(-MAX_MESSAGES);
      cur.updatedAt = msg.ts;
      await this.vault.writeInternal(conversationFile(id), JSON.stringify(cur, null, 2) + "\n");
      return msg;
    });
    this.queues.set(id, run.catch(() => undefined));
    return run;
  }

  /** Marca o desmarca que la conversación está en modo borrador (no cambia su fecha de actualización). */
  setPlanning(id: string, planning: boolean): Promise<void> {
    const run = (this.queues.get(id) ?? Promise.resolve()).then(async () => {
      const cur = await this.get(id);
      if (!cur || Boolean(cur.planning) === planning) return;
      cur.planning = planning;
      await this.vault.writeInternal(conversationFile(id), JSON.stringify(cur, null, 2) + "\n");
    });
    this.queues.set(id, run.catch(() => undefined));
    return run;
  }

  /** Oculta o muestra una conversación en la lista de chats (no cambia su fecha de actualización). */
  setHidden(id: string, hidden: boolean): Promise<void> {
    const run = (this.queues.get(id) ?? Promise.resolve()).then(async () => {
      const cur = await this.get(id);
      if (!cur || Boolean(cur.hidden) === hidden) return;
      if (hidden) cur.hidden = true;
      else delete cur.hidden;
      await this.vault.writeInternal(conversationFile(id), JSON.stringify(cur, null, 2) + "\n");
    });
    this.queues.set(id, run.catch(() => undefined));
    return run;
  }

  async list(limit = 30): Promise<{ id: string; title: string; updatedAt: string; count: number }[]> {
    const out: { id: string; title: string; updatedAt: string; count: number }[] = [];
    for (const f of await this.vault.listInternal(DIR)) {
      if (!f.endsWith(".json")) continue;
      try {
        const c = JSON.parse((await this.vault.readInternal(`${DIR}/${f}`)) ?? "") as Conversation;
        if (c?.id && c.messages?.length && c.hidden !== true) out.push({ id: c.id, title: c.title || "Conversación", updatedAt: c.updatedAt, count: c.messages.length });
      } catch { /* ilegible: se ignora */ }
    }
    return out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, limit);
  }

  async search(query: string, opts: ConversationSearchOptions = {}): Promise<ConversationSearchResult[]> {
    const terms = usefulTerms(query);
    if (!terms.length) return [];
    const exclude = opts.exclude ?? [];
    const limit = Math.max(1, Math.min(Math.floor(opts.limit ?? 5), 5));
    const scored: { result: ConversationSearchResult; score: number; updatedAt: string }[] = [];
    for (const f of await this.vault.listInternal(DIR)) {
      if (!f.endsWith(".json")) continue;
      let c: Conversation;
      try {
        c = JSON.parse((await this.vault.readInternal(`${DIR}/${f}`)) ?? "") as Conversation;
        if (!c?.id || !Array.isArray(c.messages) || !c.messages.length) continue;
      } catch { continue; /* ilegible: se ignora */ }
      if (c.id.startsWith("kio-ordena")) continue;
      if (opts.excludeId && c.id === opts.excludeId) continue;
      if (opts.mobileScope !== undefined ? !c.id.startsWith(`mobile:${opts.mobileScope}:`) : c.id.startsWith("mobile:")) continue;
      let title = (typeof c.title === "string" ? c.title : "").replace(/\s+/g, " ").trim() || "Conversación";
      if (mentionsHiddenPath(title, exclude) || isExcludedPath(title, exclude)) title = "Conversación";
      // Desde que se lee o se nombra algo privado, el resto del chat puede seguir hablando de ello: solo cuenta lo anterior
      // (sin la pregunta que lo provocó).
      let end = c.messages.findIndex((m) => messageHidden(m, exclude));
      if (end < 0) end = c.messages.length;
      else while (end > 0 && c.messages[end].role === "assistant") end--;
      const visible = c.messages.slice(0, end).filter((m) => !m.error && (m.role === "user" || m.role === "assistant"));
      if (!visible.length) continue;
      const titleTokens = tokensOf(title);
      const msgTokens = visible.map((m) => tokensOf(m.text ?? ""));
      const allTokens = [...titleTokens, ...msgTokens.flat()];
      const convMatched = matchedTerms(terms, allTokens);
      if (!convMatched.length) continue;
      // Puntúa cada mensaje con sus vecinos y el título; la fecha sale del que más encaja.
      let best: { index: number; local: number; own: number; ts: string } | null = null;
      const localScores: { index: number; local: number; own: number; ts: string }[] = [];
      for (let k = 0; k < visible.length; k++) {
        const near = [...titleTokens, ...(k > 0 ? msgTokens[k - 1] : []), ...msgTokens[k], ...(k + 1 < msgTokens.length ? msgTokens[k + 1] : [])];
        const local = matchedTerms(terms, near).length;
        const own = matchedTerms(terms, msgTokens[k]).length;
        const entry = { index: k, local, own, ts: visible[k].ts };
        if (local > 0) localScores.push(entry);
        if (!best || local > best.local || (local === best.local && own > best.own) || (local === best.local && own === best.own && entry.ts > best.ts)) best = entry;
      }
      if (!best) continue;
      let candidates = localScores.filter((e) => e.own > 0);
      if (!candidates.length) candidates = localScores;
      const picked = candidates
        .sort((a, b) => b.local - a.local || b.own - a.own || b.ts.localeCompare(a.ts))
        .slice(0, SEARCH_MAX_FRAGMENTS)
        .sort((a, b) => a.ts.localeCompare(b.ts));
      const fragments = picked.map((e) => {
        const m = visible[e.index];
        return { role: m.role as "user" | "assistant", ts: m.ts, text: fragmentAround(m.text ?? "", terms) };
      });
      scored.push({
        score: convMatched.length,
        updatedAt: typeof c.updatedAt === "string" ? c.updatedAt : best.ts,
        result: { id: c.id, title, date: localDateOf(best.ts), fragments },
      });
    }
    return scored
      .sort((a, b) => b.score - a.score || b.updatedAt.localeCompare(a.updatedAt))
      .slice(0, limit)
      .map((s) => s.result);
  }

  async remove(id: string): Promise<void> {
    await this.vault.removeInternal(conversationFile(id));
  }
}
