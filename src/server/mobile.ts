// Acceso desde el móvil: lista blanca del rol `mobile` (la impone el servidor, la UI solo la refleja),
// privacidad (`.kioku/mobile.json`: carpetas que nunca salen del portátil) y filtrado de respuestas.
import path from "node:path";
import { createHash } from "node:crypto";
import { isExcludedPath, parseAssistantConfig } from "../assistant/policy.ts";
import { JOURNAL_FOLDER } from "../assistant/journal.ts";
import { LEGACY_MEMORY_NOTE_PATH } from "../assistant/memory.ts";
import { MOBILE_PROPOSAL_PREFIX, isMobileSessionId } from "../assistant/session.ts";
import type { UndoRecord } from "../assistant/undo.ts";
import { dedicatedBaseRowPaths } from "../core/database.ts";
import type { Proposal } from "../core/proposals.ts";
import { KNOWLEDGE_TYPES, relationTarget, type Index } from "../core/index.ts";

export type Role = "full" | "mobile";

/** Lo único que el móvil puede escribir: capturar, tareas (estado y formulario en línea), notas, borrar/restaurar desde la papelera y el asistente (preguntar y deshacer una acción o un turno propio). Escritorio y mantenimiento quedan fuera. */
const WRITES = new Set([
  "POST /api/capture", "POST /api/mobile/quick-capture", "POST /api/capture/convert", "POST /api/note/create", "POST /api/meeting/create", "PUT /api/note", "POST /api/note/history/restore", "POST /api/note/props", "POST /api/note/rename",
  "POST /api/note/restore", "POST /api/attachment",
  "POST /api/task/status", "POST /api/task/create", "POST /api/task/update", "POST /api/task/postpone", "POST /api/journal", "POST /api/note/open", "POST /api/mobile/operation", "POST /api/mobile/note/create",
  "POST /api/database/query", // lectura que viaja por POST
  "POST /api/push/subscribe", "POST /api/push/unsubscribe", // avisos al móvil: cada móvil gestiona su propia suscripción
  "POST /api/calendar/create", "POST /api/calendar/move", "POST /api/calendar/finish", // calendario en línea; sin cola sin conexión
  "POST /api/calendar/areas/create", "POST /api/calendar/areas/update", "POST /api/calendar/area", // áreas del calendario y su asignación
  "POST /api/assistant/ask", "POST /api/assistant/undo", "POST /api/assistant/undo-job", "POST /api/assistant/cancel-mobile", "POST /api/assistant/capture-consent",
  "POST /api/assistant/permissions", // cuánto pregunta Kio en este móvil; no cambia el ajuste del ordenador
]);

/** Del asistente el móvil solo lee su estado, su actividad y sus propias conversaciones: ni memoria ni herramientas (esas son del escritorio y del puente). */
const ASSISTANT_READS = new Set(["/api/assistant/status", "/api/assistant/actions", "/api/assistant/engine", "/api/assistant/conversations", "/api/assistant/conversation"]);
const PROPOSAL_ACTION = /^\/api\/proposals\/[0-9A-Z]{26}\/(?:apply|reject)$/;

const under = (p: string, base: string) => p === base || p.startsWith(`${base}/`);

export function mobileAllowed(method: string, p: string): boolean {
  if (method === "GET") return !(under(p, "/api/devices") || under(p, "/api/connections") || under(p, "/api/update") || under(p, "/api/ai") || (under(p, "/api/trash") && p !== "/api/trash") || (under(p, "/api/assistant") && !ASSISTANT_READS.has(p)) || (under(p, "/api/proposals") && p !== "/api/proposals"));
  return WRITES.has(`${method} ${p}`) || (method === "POST" && PROPOSAL_ACTION.test(p));
}

/** Parámetros que nombran una nota: si alguno cae en una carpeta privada, la petición no se atiende. */
const PATH_PARAMS = ["path", "folder", "focus", "project", "taskPath", "projectPath", "areaPath"];

/** Ruta sin trucos (`//`, `./`, `a/../b`, `\`) antes de compararla con las carpetas privadas. */
const canonical = (p: string) => path.posix.normalize(p.replace(/\\/g, "/")).replace(/^(\.?\/)+/, "");

export const isPrivate = (p: string, exclude: string[]) => isExcludedPath(p, exclude) || isExcludedPath(canonical(p), exclude);

/** Biblioteca del iPhone: una vista con carpeta propia recoge sus filas; una vista global no se apropia de las notas. */
function mobileLibraryNotes(index: Index, exclude: string[]) {
  const rows = index.noteRows([...KNOWLEDGE_TYPES, "database"]);
  const baseRows = dedicatedBaseRowPaths(rows, (p) => isPrivate(p, exclude));
  const hidden = [...exclude, `${JOURNAL_FOLDER}/`];
  const maxBytes = 8_000_000; // Mismo tope de lectura que KiokuEndpoint.maxResponseBytes.
  return rows.filter((row) =>
    KNOWLEDGE_TYPES.includes(row.type) && row.size < maxBytes && !isPrivate(row.path, hidden) &&
    !baseRows.has(row.path),
  );
}

const libraryTag = (tag: string) => tag.trim().replace(/^#+/, "").trim().normalize("NFC").toLowerCase();

/** Todas las rutas visibles para el móvil (cualquier tipo), para que las notas privadas no consuman el límite de una búsqueda. */
export function mobileVisiblePaths(index: Index, exclude: string[]): ReadonlySet<string> {
  return new Set(index.listNotes({ limit: 1_000_000 }).map((n) => n.path).filter((p) => !isPrivate(p, exclude)));
}

export function mobileLibraryPaths(index: Index, exclude: string[], filters: { folder?: string; tag?: string } = {}): ReadonlySet<string> {
  const folder = filters.folder?.normalize("NFC");
  const tag = filters.tag === undefined ? undefined : libraryTag(filters.tag);
  return new Set(mobileLibraryNotes(index, exclude).filter((note) => {
    const matchesFolder = folder === undefined || (folder === ""
      ? !note.path.includes("/")
      : note.path.normalize("NFC").startsWith(`${folder}/`));
    return matchesFolder && (tag === undefined || note.tags.some((value) => libraryTag(value) === tag));
  }).map((note) => note.path));
}

/** Recuentos sobre toda la biblioteca visible, incluso cuando «Tus notas» no caben en una sola página. */
export function mobileLibraryFilters(index: Index, exclude: string[]) {
  const folders = new Map<string, number>();
  const tags = new Map<string, number>();
  const count = (values: Map<string, number>, value: string) => values.set(value, (values.get(value) ?? 0) + 1);
  for (const note of mobileLibraryNotes(index, exclude)) {
    const parents = note.path.normalize("NFC").split("/").slice(0, -1);
    if (!parents.length) count(folders, "");
    let folder = "";
    for (const segment of parents) {
      folder = folder ? `${folder}/${segment}` : segment;
      count(folders, folder);
    }
    for (const tag of new Set(note.tags.map(libraryTag))) {
      if (tag && Buffer.byteLength(tag) <= 1024 && !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(tag)) count(tags, tag);
    }
  }
  const sorted = (values: Map<string, number>) =>
    [...values].sort(([a], [b]) => a.localeCompare(b, "es", { numeric: true })).map(([value, count]) => ({ value, count }));
  return { folders: sorted(folders), tags: sorted(tags) };
}

export function touchesPrivate(sources: (URLSearchParams | Record<string, unknown>)[], exclude: string[]): boolean {
  return sources.some((s) => PATH_PARAMS.some((k) => {
    const v = s instanceof URLSearchParams ? s.get(k) : s[k];
    if (typeof v !== "string") return false;
    if (k === "folder") {
      const clean = v.trim().replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
      return clean !== "" && (isPrivate(clean, exclude) || isPrivate(`${clean}/_`, exclude));
    }
    return isPrivate(v, exclude);
  }));
}

/** Una relación existente (`[[Nota]]`) que el móvil no puede ver: cae en una carpeta privada o no se resuelve (podría apuntar a algo privado). */
export function hiddenRelation(raw: unknown, resolve: (target: string) => string | null, exclude: string[]): boolean {
  if (!raw) return false;
  const target = relationTarget(raw);
  const found = target ? resolve(target) : null;
  return !found || isPrivate(found, exclude);
}

/** `.kioku/mobile.json` añade exclusiones a la antigua nota de memoria, reservada siempre al Mac. */
export function parseMobileConfig(text: string | null): string[] {
  try {
    return [LEGACY_MEMORY_NOTE_PATH, ...parseAssistantConfig(text).exclude];
  } catch {
    throw new Error("mobile.json no es JSON válido: corrígelo para usar Kioku en el móvil (así no se salta ninguna carpeta privada)");
  }
}

type Obj = Record<string, unknown>;
const isObj = (x: unknown): x is Obj => !!x && typeof x === "object" && !Array.isArray(x);

/** Claves que nombran una nota en las respuestas (la tarea de un foco, el proyecto de una tarea…). */
const NOTE_KEYS = ["path", "seriesPath", "projectPath", "taskPath", "areaPath"];
const names = (o: Obj, exclude: string[]) => NOTE_KEYS.some((k) => typeof o[k] === "string" && isPrivate(o[k] as string, exclude));
/** El objeto es de una nota privada, o lleva una (`{ task: {…privada…} }`, `{ project: {…} }`). */
const touches = (o: Obj, exclude: string[]) => names(o, exclude) || Object.values(o).some((x) => isObj(x) && names(x, exclude));

/** Quita lo privado: los elementos de las listas desaparecen; un objeto suelto que lo toca queda en `null`. */
function clean(v: unknown, exclude: string[]): unknown {
  if (Array.isArray(v)) return v.filter((x) => !(isObj(x) && touches(x, exclude))).map((x) => clean(x, exclude));
  if (!isObj(v)) return v;
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, isObj(x) && touches(x, exclude) ? null : clean(x, exclude)]));
}

/** «Hoy»: si la mejor tarea es privada se sugiere la mejor visible, y el foco o los proyectos privados no aparecen. */
function todayView(t: Obj, exclude: string[]): unknown {
  const visible = [t.suggestion, ...(Array.isArray(t.alternatives) ? t.alternatives : [])].filter((s) => isObj(s) && !touches(s, exclude));
  const inbox = isObj(t.inbox) && Array.isArray(t.inbox.items) ? t.inbox : null;
  const hidden = inbox ? (inbox.items as unknown[]).length - (clean(inbox.items, exclude) as unknown[]).length : 0;
  const base = clean({ ...t, suggestion: null, alternatives: [], focus: isObj(t.focus) && touches(t.focus, exclude) ? { active: false } : t.focus }, exclude) as Obj;
  return {
    ...base, suggestion: clean(visible[0] ?? null, exclude), alternatives: clean(visible.slice(1), exclude),
    ...(inbox && hidden ? { inbox: { ...(base.inbox as Obj), count: Math.max(0, Number(inbox.count) - hidden) } } : {}),
  };
}

/** Respuesta de lectura sin nada de las carpetas privadas. */
export function mobileView(route: string, v: unknown, exclude: string[]): unknown {
  if (!exclude.length) return v;
  if (route === "/api/resolve") { const r = v as { path: string | null }; return { ...r, path: r.path && isPrivate(r.path, exclude) ? null : r.path }; }
  if (route === "/api/today" && isObj(v)) return todayView(v, exclude);
  if (route === "/api/focus" && isObj(v) && touches(v, exclude)) return { active: false };
  return clean(v, exclude);
}

/** Eventos en vivo que le llegan al móvil: cambios de notas visibles; nada de escritorio, actualizaciones, asistente ni rutas privadas. */
export function mobileEvent(ev: { kind?: string; path?: unknown }, exclude: string[]): boolean {
  if (ev.kind === "navigate" || ev.kind === "update" || ev.kind?.startsWith("assistant") || ev.kind === "ai.memory.delete") return false;
  return !(typeof ev.path === "string" && isPrivate(ev.path, exclude));
}

/* ───────── Asistente en el móvil ───────── */

const fold = (s: string) => s.normalize("NFC").toLowerCase();

/** Entrada de exclusión lista para buscarla dentro de un texto (misma normalización que `isExcludedPath`). */
function needle(x: string): string {
  const k = fold(x.trim()).replace(/^(\.?\/)+/, "");
  return k && !k.endsWith("/") && !k.endsWith(".md") ? `${k}/` : k;
}

/** ¿El texto nombra una carpeta o nota oculta? Guarda extra para lo que no es una ruta (títulos, resúmenes, textos de propuestas). */
export function mentionsHidden(text: string, exclude: string[]): boolean {
  const t = fold(text).replace(/\\/g, "/");
  return exclude.some((x) => { const n = needle(x); return n !== "" && t.includes(n); });
}

/** Huella corta de las exclusiones: si cambian, la conversación y la memoria del motor cambian de espacio (nada se borra). */
export function exclusionScope(exclude: string[]): string {
  const keys = [...new Set(exclude.map(needle).filter(Boolean))].sort();
  return createHash("sha256").update(JSON.stringify(keys)).digest("hex").slice(0, 12);
}

/** Identificador de conversación del móvil: atado al rol y a la huella de privacidad vigente, nunca igual al del escritorio. */
/** Identificador completo. El móvil manda el suyo corto o, al retomar una guardada, el completo: no se vuelve a prefijar, y siempre queda en la huella vigente. */
export const mobileConversation = (scope: string, id: string) => `mobile:${scope}:${id.replace(/^mobile:[0-9a-f]{12}:/, "")}`;

const MOBILE_CONVERSATION_ID = /^mobile:[0-9a-f]{12}:[A-Za-z0-9_-]{1,80}$/;

/**
 * ¿Esa conversación guardada es de ESTE móvil? Solo las de su rol y su huella de privacidad vigente: la del escritorio puede
 * citar carpetas privadas, y las de otra huella se escribieron con otra privacidad.
 */
export function isOwnMobileConversation(id: string, scope: string): boolean {
  return MOBILE_CONVERSATION_ID.test(id) && id.startsWith(`mobile:${scope}:`);
}

/** Mensaje guardado tal como lo puede ver el móvil: texto, momento y las notas que leyó que hoy no son privadas. */
export function mobileStoredMessage(m: { id: string; role: string; text: string; ts: string; error?: boolean; reads?: string[]; turn?: string; choices?: { number: number; label: string }[] }, exclude: string[]) {
  // Una respuesta que el usuario detuvo se conserva como detenida, con lo que ya hizo y su Deshacer.
  const stopped = m.error === true && /(?:^|\n)\(?Consulta detenida\.?\)?\s*$/.test(m.text);
  const choices = (m.choices ?? []).filter((c) => !mentionsHidden(c.label, exclude));
  return {
    id: m.id, role: m.role, text: m.text, ts: m.ts, ...(m.error ? { error: true } : {}), ...(stopped ? { stopped: true } : {}),
    ...(m.turn ? { turn: m.turn } : {}),
    reads: (m.reads ?? []).filter((r) => !isPrivate(r, exclude)),
    ...(choices.length ? { choices } : {}),
  };
}

/** Resultado de una herramienta para una sesión del móvil: el mismo filtro que las lecturas del móvil, y fuera los elementos de lista que nombran algo oculto. */
export function mobileToolText(text: string, exclude: string[], patch?: (v: Obj) => void): string {
  let v: unknown;
  try { v = JSON.parse(text); } catch { return text; }
  const scrub = (x: unknown): unknown => Array.isArray(x)
    ? x.filter((i) => !(isObj(i) && mentionsHidden(JSON.stringify(i), exclude))).map(scrub)
    : isObj(x) ? Object.fromEntries(Object.entries(x).map(([k, i]) => [k, scrub(i)])) : x;
  const out = scrub(mobileView("/api/assistant/tools", v, exclude));
  if (patch && isObj(out)) patch(out);
  return JSON.stringify(out);
}

/** Acción automática tal como la ve el móvil: solo las de sesiones del móvil con todo visible hoy, sin recuerdos ni instantáneas previas. */
export function mobileAction(rec: UndoRecord, exclude: string[]): UndoRecord | null {
  if (!isMobileSessionId(rec.sessionId)) return null;
  if (rec.memories?.length) return null;
  if (rec.files.some((f) => isPrivate(f.path, exclude)) || mentionsHidden(rec.summary, exclude)) return null;
  return { ...rec, files: rec.files.map((f) => ({ path: f.path, beforeText: null, afterHash: null })) };
}

const stringsOf = (v: unknown): string[] => typeof v === "string" ? [v] : Array.isArray(v) ? v.flatMap(stringsOf) : isObj(v) ? Object.values(v).flatMap(stringsOf) : [];

/**
 * Propuesta visible para el móvil: nacida de una sesión del móvil, con TODAS sus rutas (origen y destino), textos y enlaces
 * [[…]] visibles hoy. `resolve` es la del índice: un enlace a una nota oculta esconde la propuesta entera.
 */
export function mobileProposalVisible(p: Proposal, exclude: string[], resolve: (target: string) => string | null): boolean {
  if (!p.key?.startsWith(MOBILE_PROPOSAL_PREFIX)) return false;
  const paths = p.ops.flatMap((op) => (op.op === "move" ? [op.from, op.to] : [op.path]));
  if (paths.some((x) => isPrivate(x, exclude))) return false;
  const texts = [p.title, p.rationale, p.error ?? "", ...stringsOf(p.ops)];
  if (texts.some((t) => mentionsHidden(t, exclude))) return false;
  return !texts.some((t) => [...t.matchAll(/\[\[([^\]|#]+)/g)].some((m) => { const found = resolve(m[1].trim()); return !!found && isPrivate(found, exclude); }));
}
