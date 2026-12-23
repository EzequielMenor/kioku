// Análisis de la consulta del buscador (JARV-52): puro, sin disco ni SQLite, compartido por el índice, la web y la búsqueda offline.
// Los operadores se reconocen solo si la clave es conocida: «https://…», «10:30» o «C:\ruta» son texto normal.
import { validDate } from "./dates.ts";

export type SearchFilterKind = "tag" | "path" | "type" | "before" | "after";

export interface SearchFilter {
  kind: SearchFilterKind;
  /** Valor normalizado para filtrar: etiqueta plegada, ruta limpia, tipo canónico (`task`…) o inicio del día `AAAA-MM-DD`. */
  value: string;
  /** Texto original del operador, tal como lo escribió la persona. */
  raw: string;
  start: number;
  end: number;
}

export interface SearchPhrase {
  value: string;
  raw: string;
  start: number;
  end: number;
}

export interface SearchChip {
  kind: SearchFilterKind | "phrase";
  value: string;
  raw: string;
  start: number;
  end: number;
}

export interface SearchNotice {
  token: string;
  message: string;
}

export interface ParsedSearchQuery {
  /** Texto libre que se busca (sin los operadores reconocidos ni las frases). */
  text: string;
  filters: SearchFilter[];
  phrases: SearchPhrase[];
  /** Operadores y frases reconocidos, en orden, para enseñarlos y poder quitarlos. */
  chips: SearchChip[];
  notices: SearchNotice[];
  /** Sin operadores, frases ni avisos: la búsqueda de siempre, con el mismo resultado y orden. */
  plain: boolean;
}

export const SEARCH_DATE_RULE = "«antes:» y «después:» usan la fecha de la nota: la del campo created de su frontmatter si existe (pasada a tu hora local si trae hora); si no, la de última modificación del archivo.";

export const SEARCH_OPERATORS_HELP: { syntax: string; description: string }[] = [
  { syntax: "tag:lectura", description: "Notas con la etiqueta «lectura» (sin distinguir mayúsculas ni tildes)." },
  { syntax: "path:Recursos · carpeta:Recursos", description: "Notas dentro de esa carpeta o de sus subcarpetas." },
  { syntax: "type:tarea", description: "Por tipo de nota: nota, tarea, proyecto, recurso, diario, captura, base, bloque o área (o su nombre en inglés)." },
  { syntax: "is:tarea", description: "Solo notas que son tareas (equivale a type:tarea)." },
  { syntax: "antes:2026-11", description: "Fecha de la nota anterior al 1 de noviembre de 2026. Acepta AAAA, AAAA-MM y AAAA-MM-DD." },
  { syntax: "después:2026-11", description: "Fecha de la nota desde el 1 de noviembre de 2026 (incluido). También «despues:» sin tilde; acepta AAAA, AAAA-MM y AAAA-MM-DD." },
  { syntax: '"capítulo"', description: "Frase exacta: las palabras tienen que aparecer seguidas en el título, el cuerpo o las etiquetas." },
];

const OP_ALIASES: Record<string, SearchFilterKind> = {
  tag: "tag", etiqueta: "tag",
  path: "path", carpeta: "path", folder: "path",
  type: "type", tipo: "type",
  is: "type",
  antes: "before", before: "before",
  despues: "after", after: "after",
};

const TYPE_ALIASES: Record<string, string> = {
  note: "note", nota: "note",
  task: "task", tarea: "task",
  project: "project", proyecto: "project",
  journal: "journal", diario: "journal",
  resource: "resource", recurso: "resource",
  capture: "capture", captura: "capture",
  database: "database", base: "database",
  block: "block", bloque: "block",
  area: "area",
};

/** Igual que `normKey`: minúsculas, sin tildes, espacios colapsados. Local para no cargar YAML en la web. */
export function foldSearchText(s: string): string {
  return s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/\s+/g, " ").trim();
}

function parseDateValue(raw: string): string | null {
  const m = /^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?$/.exec(raw.trim());
  if (!m) return null;
  const y = Number(m[1]);
  if (y < 1000 || y > 9999) return null;
  if (m[2] === undefined) return `${m[1]}-01-01`;
  const mo = Number(m[2]);
  if (mo < 1 || mo > 12) return null;
  if (m[3] === undefined) return `${m[1]}-${m[2]}-01`;
  return validDate(y, mo, Number(m[3]));
}

export interface RawSearchToken {
  raw: string;
  start: number;
  end: number;
  /** La comilla inicial se cerró. */
  closedQuote?: boolean;
  /** Empezó con comilla de frase, no con operador. */
  phraseStart?: boolean;
}

/** Trocea respetando las comillas de frase y los valores entrecomillados de un operador (`path:"Mis notas"`). */
export function scanSearchTokens(query: string): RawSearchToken[] {
  const out: RawSearchToken[] = [];
  const n = query.length;
  let i = 0;
  while (i < n) {
    while (i < n && /\s/.test(query[i]!)) i++;
    if (i >= n) break;
    const start = i;
    if (query[i] === '"') {
      let j = i + 1;
      while (j < n && query[j] !== '"') j++;
      if (j < n) {
        out.push({ raw: query.slice(start, j + 1), start, end: j + 1, closedQuote: true, phraseStart: true });
        i = j + 1;
      } else {
        out.push({ raw: query.slice(start), start, end: n, closedQuote: false, phraseStart: true });
        i = n;
      }
      continue;
    }
    const op = /^([\p{L}]+):/u.exec(query.slice(i));
    if (op) {
      const after = i + op[0].length;
      if (after < n && query[after] === '"') {
        let j = after + 1;
        while (j < n && query[j] !== '"') j++;
        if (j < n) {
          out.push({ raw: query.slice(start, j + 1), start, end: j + 1, closedQuote: true });
          i = j + 1;
          continue;
        }
        out.push({ raw: query.slice(start), start, end: n, closedQuote: false });
        i = n;
        continue;
      }
    }
    let j = i;
    while (j < n && !/\s/.test(query[j]!)) j++;
    out.push({ raw: query.slice(start, j), start, end: j });
    i = j;
  }
  return out;
}

export function parseSearchQuery(query: string): ParsedSearchQuery {
  const filters: SearchFilter[] = [];
  const phrases: SearchPhrase[] = [];
  const chips: SearchChip[] = [];
  const notices: SearchNotice[] = [];
  const text: string[] = [];

  const addChip = (kind: SearchChip["kind"], value: string, raw: string, start: number, end: number) => {
    chips.push({ kind, value, raw, start, end });
  };

  for (const tok of scanSearchTokens(query)) {
    if (tok.phraseStart) {
      if (!tok.closedQuote) {
        notices.push({ token: tok.raw, message: "Falta cerrar las comillas; se busca como texto." });
        text.push(tok.raw);
        continue;
      }
      const inner = tok.raw.slice(1, -1).trim();
      if (!inner) {
        notices.push({ token: tok.raw, message: "La frase entre comillas está vacía; se ignora." });
        continue;
      }
      if (!/[\p{L}\p{N}_]/u.test(inner)) {
        notices.push({ token: tok.raw, message: "La frase entre comillas no tiene palabras que buscar; se ignora." });
        continue;
      }
      phrases.push({ value: inner, raw: tok.raw, start: tok.start, end: tok.end });
      addChip("phrase", inner, tok.raw, tok.start, tok.end);
      continue;
    }
    const op = /^([\p{L}]+):(.*)$/su.exec(tok.raw);
    if (!op) { text.push(tok.raw); continue; }
    const key = op[1]!;
    let valueText = op[2]!;
    if (valueText.startsWith('"')) {
      if (!tok.closedQuote || valueText.length < 2) {
        notices.push({ token: tok.raw, message: `Falta cerrar las comillas en «${key}:»; se busca como texto.` });
        text.push(tok.raw);
        continue;
      }
      valueText = valueText.slice(1, -1);
    }
    // Una URL o una ruta de Windows no son operadores aunque tengan dos puntos.
    if (valueText.startsWith("//") || /^[a-zA-Z]:\\/.test(tok.raw)) { text.push(tok.raw); continue; }

    const kind = OP_ALIASES[foldSearchText(key)];
    if (!kind) {
      // «Reunión: presupuesto», «TODO: llamar» o «Nota:» son texto normal si no hay valor pegado a los dos puntos.
      if (valueText.trim() !== "") notices.push({ token: tok.raw, message: `No conozco el operador «${key}:»; lo busco como texto.` });
      text.push(tok.raw);
      continue;
    }
    const value = valueText.trim();
    if (!value) {
      notices.push({ token: tok.raw, message: `«${key}:» está vacío; no se aplica ese filtro.` });
      continue;
    }
    if (kind === "tag") {
      const clean = value.replace(/^#+/, "").trim();
      const tag = foldSearchText(clean);
      if (!tag) {
        notices.push({ token: tok.raw, message: `«${key}:» está vacío; no se aplica ese filtro.` });
        continue;
      }
      filters.push({ kind: "tag", value: tag, raw: tok.raw, start: tok.start, end: tok.end });
      addChip("tag", tag, tok.raw, tok.start, tok.end);
    } else if (kind === "path") {
      const clean = value.replace(/\\/g, "/").trim().replace(/^(?:\.?\/)+/, "").replace(/\/+$/, "");
      if (!clean) {
        notices.push({ token: tok.raw, message: `«${key}:» está vacío; no se aplica ese filtro.` });
        continue;
      }
      const pathValue = foldSearchText(clean);
      filters.push({ kind: "path", value: pathValue, raw: tok.raw, start: tok.start, end: tok.end });
      addChip("path", pathValue, tok.raw, tok.start, tok.end);
    } else if (kind === "type") {
      const type = TYPE_ALIASES[foldSearchText(value)];
      if (!type) {
        notices.push({ token: tok.raw, message: `«${tok.raw}» no es un tipo de nota válido; se ignora el filtro.` });
        continue;
      }
      filters.push({ kind: "type", value: type, raw: tok.raw, start: tok.start, end: tok.end });
      addChip("type", type, tok.raw, tok.start, tok.end);
    } else {
      const boundary = parseDateValue(value);
      if (!boundary) {
        notices.push({ token: tok.raw, message: `«${tok.raw}» no es una fecha válida (usa AAAA, AAAA-MM o AAAA-MM-DD); se ignora el filtro.` });
        continue;
      }
      filters.push({ kind, value: boundary, raw: tok.raw, start: tok.start, end: tok.end });
      addChip(kind, boundary, tok.raw, tok.start, tok.end);
    }
  }

  const joined = text.join(" ").trim();
  return {
    text: joined,
    filters,
    phrases,
    chips,
    notices,
    plain: filters.length === 0 && phrases.length === 0 && notices.length === 0,
  };
}

/** Quita un chip de la consulta conservando el resto (y sin dejar dobles espacios). */
export function removeSearchChip(query: string, chip: Pick<SearchChip, "start" | "end">): string {
  const before = query.slice(0, chip.start).replace(/\s+$/, "");
  const after = query.slice(chip.end).replace(/^\s+/, "");
  return [before, after].filter(Boolean).join(" ");
}

export interface SearchTokenAt {
  start: number;
  end: number;
  raw: string;
  key: string;
  value: string;
}

/** Token que se está escribiendo en la posición del cursor, para el autocompletado. */
export function searchTokenAt(query: string, cursor: number): SearchTokenAt | null {
  const pos = Math.max(0, Math.min(query.length, cursor));
  if (pos === query.length) {
    const lastChar = query.slice(0, pos).slice(-1);
    if (lastChar && /\s/.test(lastChar) && query.slice(0, pos).trim() === "") return null;
  }
  for (const tok of scanSearchTokens(query)) {
    const inside = pos >= tok.start && (pos <= tok.end || (tok.end === pos && pos > tok.start));
    if (inside) {
      if (tok.phraseStart) return { start: tok.start, end: tok.end, raw: tok.raw, key: "", value: "" };
      const m = /^([\p{L}]+):(.*)$/su.exec(tok.raw);
      if (!m) return { start: tok.start, end: tok.end, raw: tok.raw, key: "", value: tok.raw };
      let value = m[2]!;
      if (value.startsWith('"')) value = value.slice(1).replace(/"$/, "");
      return { start: tok.start, end: tok.end, raw: tok.raw, key: m[1]!, value };
    }
    if (pos < tok.start) break;
  }
  if (pos === query.length || (pos > 0 && /\s/.test(query[pos - 1] ?? " "))) {
    return { start: pos, end: pos, raw: "", key: "", value: "" };
  }
  return null;
}
