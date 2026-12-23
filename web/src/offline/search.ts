import type { NoteType, SearchHit } from "../types.ts";
import type { StoredNote } from "./store.ts";
import { noteDate } from "../../../src/core/dates.ts";
import { parseSearchQuery, foldSearchText, type ParsedSearchQuery } from "../../../src/core/search-query.ts";

const W_TITLE = 10, W_HEADING = 4, W_BODY = 1;
const TYPES: readonly string[] = ["note", "task", "project", "journal", "resource", "capture", "database", "block", "area"];

/** Minúsculas sin diacríticos, con el índice de cada carácter en el original (para recortar el snippet). */
function fold(s: string): { text: string; at: number[] } {
  let text = "";
  const at: number[] = [];
  let i = 0;
  for (const ch of s) {
    const f = ch.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
    for (let k = 0; k < f.length; k++) at.push(i);
    text += f;
    i += ch.length;
  }
  return { text, at };
}

function splitNote(text: string): { fm: string; body: string } {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text);
  return m ? { fm: m[1], body: text.slice(m[0].length) } : { fm: "", body: text };
}

function noteType(fm: string): NoteType {
  const t = /^type:\s*(\S+)/m.exec(fm)?.[1] ?? "note";
  return (TYPES.includes(t) ? t : "note") as NoteType;
}

function titleOf(path: string, body: string): string {
  const h = /^#\s+(.+)$/m.exec(body);
  if (h) return h[1].trim();
  return (path.split("/").pop() ?? path).replace(/\.md$/i, "");
}

function snippetAround(body: string, needles: string[]): string {
  const { text, at } = fold(body);
  let pos = -1;
  for (const w of needles) { const p = text.indexOf(w); if (p >= 0 && (pos < 0 || p < pos)) pos = p; }
  const from = pos < 0 ? 0 : Math.max(0, at[pos] - 60);
  const chunk = body.slice(from, from + 160).replace(/\s+/g, " ").trim();
  return (from > 0 ? "…" : "") + chunk;
}

/** Título (primera cabecera o nombre del fichero) y tipo de una nota a partir de su texto. */
export function describeNote(path: string, text: string): { title: string; type: NoteType } {
  const { fm, body } = splitNote(text);
  return { title: titleOf(path, body), type: noteType(fm) };
}

/** Etiquetas del frontmatter y del cuerpo (#etiqueta), para la búsqueda offline con operadores. */
function noteTags(fm: string, body: string): string[] {
  const out = new Set<string>();
  const add = (raw: string) => {
    const clean = raw.replace(/^["']|["']$/g, "").replace(/^#+/, "").trim();
    if (clean) out.add(clean);
  };
  const lines = fm.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const m = /^tags:\s*(.*)$/.exec(lines[i]!);
    if (!m) continue;
    const inline = m[1]!.trim();
    if (inline) {
      const list = inline.replace(/^\[|\]$/g, "").split(",");
      for (const raw of list) add(raw);
      if (list.length === 1 && !inline.includes(",") && !inline.startsWith("[")) {
        // YAML permite `tags: uno dos` en algunas notas
        for (const raw of inline.split(/\s+/).slice(1)) add(raw);
        add(inline);
      }
    } else {
      for (let j = i + 1; j < lines.length; j++) {
        const item = /^\s*-\s*(.+?)\s*$/.exec(lines[j]!);
        if (!item) break;
        add(item[1]!);
      }
    }
  }
  for (const m of body.matchAll(/(?<![\p{L}\p{N}_/&#])#([\p{L}\p{N}_/-]*\p{L}[\p{L}\p{N}_/-]*)/gu)) add(m[1]!);
  return [...out];
}

function createdFromFm(fm: string): string | undefined {
  const raw = /^created:\s*["']?([^"'\n]+?)["']?\s*$/m.exec(fm)?.[1]?.trim();
  return raw || undefined;
}

interface Prepared {
  note: StoredNote;
  fm: string;
  body: string;
  title: string;
  type: NoteType;
  tags: string[];
  tagsFolded: string[];
  date: string;
  t: string;
  headings: string;
  b: string;
}

function prepare(n: StoredNote): Prepared {
  const { fm, body } = splitNote(n.text);
  const title = titleOf(n.path, body);
  const tags = noteTags(fm, body);
  return {
    note: n, fm, body, title, type: noteType(fm), tags,
    tagsFolded: tags.map(foldSearchText),
    date: noteDate(createdFromFm(fm), n.mtime),
    t: fold(title).text,
    headings: fold(body.split("\n").filter((l) => /^#{1,6}\s/.test(l)).join("\n")).text,
    b: fold(body).text,
  };
}

function matchesFilters(p: Prepared, parsed: ParsedSearchQuery): boolean {
  for (const f of parsed.filters) {
    if (f.kind === "tag" && !p.tagsFolded.some((tag) => tag === f.value)) return false;
    if (f.kind === "type" && p.type !== f.value) return false;
    if (f.kind === "path") {
      const foldPath = foldSearchText(p.note.path);
      const exact = f.value.endsWith(".md") ? foldPath === f.value : foldPath === `${f.value}.md`;
      if (!(exact || (!f.value.endsWith(".md") && foldPath.startsWith(`${f.value}/`)))) return false;
    }
    if (f.kind === "before" && !(p.date < f.value)) return false;
    if (f.kind === "after" && !(p.date >= f.value)) return false;
  }
  for (const phrase of parsed.phrases) {
    const needle = fold(phrase.value).text.replace(/\s+/g, " ");
    if (![p.t, p.headings, p.b, p.tagsFolded.join(" ")].some((text) => text.replace(/\s+/g, " ").includes(needle))) return false;
  }
  return true;
}

/** Búsqueda sencilla sobre la réplica: todas las palabras (AND), título > cabecera > cuerpo. */
export function searchNotes(notes: StoredNote[], query: string, limit = 12): SearchHit[] {
  if (!query.trim() || query.trim().length < 2) return [];
  const parsed = parseSearchQuery(query);
  if (parsed.plain) return searchPlainNotes(notes, query, limit);
  if (parsed.filters.length || parsed.phrases.length) {
    const prepared = notes.map(prepare);
    const matching = prepared.filter((p) => matchesFilters(p, parsed));
    const words = fold(parsed.text).text.split(/\s+/).filter(Boolean);
    if (!words.length) {
      return matching
        .sort((a, c) => c.note.mtime - a.note.mtime || a.note.path.localeCompare(c.note.path))
        .slice(0, limit)
        .map((p) => {
          const text = p.body.replace(/\s+/g, " ").trim();
          return { path: p.note.path, title: p.title, type: p.type, snippet: text.length > 140 ? `${text.slice(0, 139)}…` : text, kind: "title" as const, score: 1 };
        });
    }
    const hits: SearchHit[] = [];
    for (const p of matching) {
      let score = 0, inTitle = false, ok = true;
      for (const w of words) {
        if (p.t.includes(w)) { score += W_TITLE; inTitle = true; } else if (p.headings.includes(w)) score += W_HEADING;
        else if (p.b.includes(w)) score += W_BODY;
        else { ok = false; break; }
      }
      if (!ok) continue;
      const needles = [...words, ...parsed.phrases.map((x) => fold(x.value).text.split(/\s+/)[0] ?? "").filter(Boolean)];
      hits.push({ path: p.note.path, title: p.title, type: p.type, snippet: snippetAround(p.body, needles), kind: inTitle ? "title" : "content", score });
    }
    return hits.sort((a, c) => c.score - a.score || a.path.localeCompare(c.path)).slice(0, limit);
  }
  return searchPlainNotes(notes, parsed.text, limit);
}

function searchPlainNotes(notes: StoredNote[], query: string, limit: number): SearchHit[] {
  const words = fold(query.trim()).text.split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const hits: SearchHit[] = [];
  for (const n of notes) {
    const p = prepare(n);
    let score = 0, inTitle = false, ok = true;
    for (const w of words) {
      if (p.t.includes(w)) { score += W_TITLE; inTitle = true; }
      else if (p.headings.includes(w)) score += W_HEADING;
      else if (p.b.includes(w)) score += W_BODY;
      else { ok = false; break; }
    }
    if (!ok) continue;
    hits.push({
      path: n.path, title: p.title,
      type: p.type,
      snippet: snippetAround(p.body, words),
      kind: inTitle ? "title" : "content",
      score,
    });
  }
  return hits.sort((a, c) => c.score - a.score || a.path.localeCompare(c.path)).slice(0, limit);
}

/** Carpetas y etiquetas de la réplica visible para el autocompletado sin red. */
export function facetsNotes(notes: StoredNote[]): { folders: { value: string; count: number }[]; tags: { value: string; count: number }[] } {
  const folders = new Map<string, number>();
  const tags = new Map<string, Set<string>>();
  for (const n of notes) {
    const parents = n.path.normalize("NFC").split("/").slice(0, -1);
    if (!parents.length) folders.set("", (folders.get("") ?? 0) + 1);
    let folder = "";
    for (const segment of parents) { folder = folder ? `${folder}/${segment}` : segment; folders.set(folder, (folders.get(folder) ?? 0) + 1); }
    for (const tag of noteTags(splitNote(n.text).fm, splitNote(n.text).body)) {
      const key = tag.normalize("NFC").toLowerCase();
      if (!tags.has(key)) tags.set(key, new Set());
      tags.get(key)!.add(n.path);
    }
  }
  const sorted = (m: Map<string, number>) => [...m].sort(([a], [b]) => a.localeCompare(b, "es", { numeric: true })).map(([value, count]) => ({ value, count }));
  return { folders: sorted(folders), tags: sorted(new Map([...tags].map(([tag, set]) => [tag, set.size]))) };
}
