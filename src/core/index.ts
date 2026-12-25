// Índice derivado en SQLite. NUNCA es fuente de verdad: se puede borrar y reconstruir desde los .md.
import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { hashText, VaultError, type Vault } from "./vault.ts";
import { normKey, parseNote, plainMarkdown, type Frontmatter } from "./markdown.ts";
import { parseBlock } from "./calendar.ts";
import { checklistProgress } from "./repeat.ts";
import { noteDate } from "./dates.ts";
import { parseSearchQuery, type ParsedSearchQuery, type SearchFilter } from "./search-query.ts";
import { extractAttachmentLinks, mightHaveAttachmentLinks, resolveRelativeNotePath, resolveRootNotePath, resolveWikiAttachment, wikiTargetMatches } from "./attachment-links.ts";
import { attachmentKindByExtension, listAttachmentFilesSync, resolveExistingNoteAttachment, safeRegularFileSync } from "./attachments.ts";

const SCHEMA_VERSION = 4;

export type NoteType = "note" | "task" | "project" | "journal" | "resource" | "capture" | "database" | "block" | "area";
const NOTE_TYPES = new Set<string>(["note", "task", "project", "journal", "resource", "capture", "database", "block", "area"]);
export const KNOWLEDGE_TYPES: readonly NoteType[] = ["note", "resource"];
export type TaskStatus = "todo" | "doing" | "done" | "dropped";
export const OPEN_STATUSES: TaskStatus[] = ["todo", "doing"];

export interface NoteRow {
  path: string;
  uid: string | null;
  type: NoteType;
  title: string;
  mtime: number;
  size: number;
  hash: string;
  body: string;
  fm: Frontmatter;
  fmError: boolean;
  tags: string[];
  icon?: string;
}

export interface TaskRow {
  path: string;
  title: string;
  status: TaskStatus;
  projectPath: string | null;
  projectTitle: string | null;
  due: string | null;
  priority: number | null;
  doneAt: string | null;
  mtime: number;
  focus: string | null;
  /** Regla de repetición (D-25); solo si la tiene. */
  repeat?: string;
  /** Hora local del aviso `HH:MM` (D-27); solo si la tiene. */
  remind?: string;
  /** Identidad del frontmatter (`id`), estable al renombrar o mover; ausente si la nota no la tiene. */
  uid?: string;
  /** Casillas de la nota, anidadas incluidas; solo si tiene alguna. */
  steps?: { done: number; total: number };
}

export interface SearchHit {
  path: string;
  title: string;
  type: NoteType;
  snippet: string;
  kind: "title" | "content";
  score: number;
}

/** Nota que trata lo mismo que otra sin estar enlazada con ella. `shared`: términos en común (normalizados). */
export interface RelatedNote {
  path: string;
  title: string;
  type: NoteType;
  snippet: string;
  shared: string[];
}

export interface Backlink {
  path: string;
  title: string;
  type: NoteType;
  context: string;
}

export interface EventRow {
  ts: string;
  kind: string;
  path: string | null;
  data: Record<string, unknown>;
}

const DDL = `
CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS notes(
  rid INTEGER PRIMARY KEY, path TEXT UNIQUE NOT NULL, uid TEXT, type TEXT NOT NULL, title TEXT NOT NULL,
  mtime REAL NOT NULL, size INTEGER NOT NULL, hash TEXT NOT NULL, body TEXT NOT NULL,
  fm_json TEXT NOT NULL, fm_error INTEGER NOT NULL DEFAULT 0, tags_json TEXT NOT NULL DEFAULT '[]',
  title_key TEXT NOT NULL DEFAULT '', raw TEXT
);
CREATE INDEX IF NOT EXISTS notes_type ON notes(type);
CREATE INDEX IF NOT EXISTS notes_uid ON notes(uid);
CREATE TABLE IF NOT EXISTS links(
  src TEXT NOT NULL, dst_raw TEXT NOT NULL, dst_key TEXT NOT NULL, dst_path TEXT,
  anchor TEXT, alias TEXT, embed INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS links_src ON links(src);
CREATE INDEX IF NOT EXISTS links_dst ON links(dst_path);
CREATE INDEX IF NOT EXISTS links_key ON links(dst_key);
CREATE TABLE IF NOT EXISTS names(key TEXT NOT NULL, path TEXT NOT NULL, rank INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS names_key ON names(key);
CREATE INDEX IF NOT EXISTS names_path ON names(path);
CREATE TABLE IF NOT EXISTS tags(path TEXT NOT NULL, tag TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS tags_tag ON tags(tag);
CREATE TABLE IF NOT EXISTS tasks(
  path TEXT PRIMARY KEY, status TEXT NOT NULL, project_key TEXT, project_path TEXT,
  due TEXT, priority INTEGER, done_at TEXT, focus TEXT
);
CREATE TABLE IF NOT EXISTS blocks(
  path TEXT PRIMARY KEY, start_at TEXT, end_at TEXT, valid INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS events(
  id INTEGER PRIMARY KEY, ts TEXT NOT NULL, kind TEXT NOT NULL, path TEXT, data TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS tasks_project_key ON tasks(project_key);
CREATE INDEX IF NOT EXISTS events_ts ON events(ts);
CREATE INDEX IF NOT EXISTS events_path ON events(path);
CREATE INDEX IF NOT EXISTS blocks_range ON blocks(start_at, end_at);
CREATE VIRTUAL TABLE IF NOT EXISTS notes_fts USING fts5(
  title, body, tags, tokenize = 'unicode61 remove_diacritics 2'
);
CREATE TABLE IF NOT EXISTS note_attachments(
  src TEXT NOT NULL, raw TEXT NOT NULL, wiki INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(src, raw, wiki)
);
CREATE INDEX IF NOT EXISTS note_attachments_src ON note_attachments(src);
CREATE TABLE IF NOT EXISTS attachments(
  path TEXT PRIMARY KEY, hash TEXT NOT NULL, kind TEXT NOT NULL DEFAULT 'image', mtime REAL NOT NULL DEFAULT 0, size INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS attachments_hash ON attachments(hash);
CREATE TABLE IF NOT EXISTS attachment_texts(
  hash TEXT PRIMARY KEY, text TEXT NOT NULL
);
CREATE VIRTUAL TABLE IF NOT EXISTS attachment_fts USING fts5(
  path UNINDEXED, text, tokenize = 'unicode61 remove_diacritics 2'
);
`;

export interface SyncResult { added: number; updated: number; removed: number }

/** Cambio de contenido detectado al sincronizar el índice (para el historial; nunca incluye cambios de mtime sin contenido). */
export interface IndexChange {
  kind: "added" | "updated" | "removed";
  path: string;
  before: string | null;
  after: string | null;
  /** Fecha del archivo antes del cambio (mtime guardado en la fila del índice); null si es un alta. */
  beforeMtimeMs: number | null;
}

const v = <T>(x: T | undefined): T | null => (x === undefined ? null : x);

/** Inicio y fin de un bloque si su frontmatter es válido; si no, `null` (va a la lista de inválidos del calendario). */
function blockRange(fm: Record<string, unknown>): { start: string; end: string } | null {
  try {
    const b = parseBlock(fm);
    return { start: b.start, end: b.end };
  } catch {
    return null;
  }
}

/** A qué nota apunta `links.dst_key` / `tasks.project_key`. */
const LINK_TARGET = "(SELECT path FROM names WHERE names.key = links.dst_key ORDER BY rank, length(path), path LIMIT 1)";
const PROJECT_TARGET = `(SELECT names.path FROM names JOIN notes ON notes.path = names.path AND notes.type = 'project'
  WHERE names.key = tasks.project_key ORDER BY names.rank, length(names.path), names.path LIMIT 1)`;

/** Palabras vacías del español (y de pregunta) que no sirven para buscar: «¿qué medicamento…?» busca «medicamento». */
const STOPWORDS = new Set(("a al algo algún alguna algunas algunos ante como cómo con cual cuál cuales cuáles cuando cuándo cuanto cuánto cuanta cuánta " +
  "cuantos cuántos cuantas cuántas de del desde donde dónde e el él ella ellas ellos en entre era es esa ese eso esta está este esto estos estas " +
  "fue ha han hay la las le les lo los me mi mí mis muy nos o os para pero por que qué quien quién se sea ser si sí sin sobre soy su sus " +
  "también te tengo tiene tienen tu tú tus un una uno unos unas y ya yo").split(" "));

/** Vista previa de una nota para listas: texto plano de las primeras líneas, sin el título repetido. Máximo 140 caracteres. */
export function excerptOf(body: string, title: string): string {
  const lines = body
    .split("\n")
    .filter((l, i) => !(i < 3 && /^#\s/.test(l) && normKey(plainMarkdown(l.replace(/^#+\s*/, ""))) === normKey(title)));
  const text = plainMarkdown(lines.join("\n"));
  return text.length > 140 ? text.slice(0, 139).trimEnd() + "…" : text;
}

const NORM_STOPWORDS = new Set([...STOPWORDS].map((w) => normKey(w)));

/** Términos más característicos de una nota: frecuencia en el cuerpo, el título y las etiquetas cuentan triple. */
function topTerms(title: string, body: string, tags: string[], max: number): string[] {
  const count = new Map<string, number>();
  const add = (text: string, weight: number) => {
    const clean = text.replace(/https?:\/\/\S+/g, " ").replace(/^---[\s\S]*?\n---\n/, " ");
    for (const w of normKey(clean).split(/[^a-z0-9ñ]+/)) {
      if (w.length < 4 || /^\d+$/.test(w) || NORM_STOPWORDS.has(w)) continue;
      count.set(w, (count.get(w) ?? 0) + weight);
    }
  };
  add(body, 1);
  add(title, 3);
  add(tags.join(" "), 3);
  return [...count.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, max).map(([w]) => w);
}

function asString(x: unknown): string | null {
  if (x === null || x === undefined) return null;
  if (x instanceof Date) return x.toISOString().slice(0, 10);
  const s = String(x).trim();
  return s ? s : null;
}

function taskExtras(r: Record<string, unknown>): Pick<TaskRow, "repeat" | "remind" | "steps"> {
  const steps = typeof r.checklist === "string" ? checklistProgress(r.checklist) : null;
  return {
    ...(typeof r.repeat_rule === "string" && r.repeat_rule ? { repeat: r.repeat_rule } : {}),
    ...(typeof r.remind_rule === "string" && r.remind_rule ? { remind: r.remind_rule } : {}),
    ...(steps ? { steps } : {}),
  };
}

/** "[[Proyecto X]]" | "Proyecto X" → "Proyecto X" */
export function relationTarget(x: unknown): string | null {
  const s = asString(x);
  if (!s) return null;
  const m = /\[\[([^\]|#]+)/.exec(s);
  return (m ? m[1] : s).trim() || null;
}

export class Index {
  readonly db: DatabaseSync;
  /** Sube con cada cambio del índice (notas, enlaces, nombres, tareas): invalida cachés derivadas como la del grafo. */
  rev = 0;
  /** Como `rev`, pero también cambia si otro proceso (la línea de comandos) escribe en el mismo índice. */
  revision(): string {
    const { data_version } = this.db.prepare("PRAGMA data_version").get() as { data_version: number };
    return `${this.rev}.${data_version}`;
  }
  /** Nombres que han cambiado de dueño y notas reescritas: solo sus enlaces y tareas se vuelven a resolver. */
  private dirtyKeys = new Set<string>();
  private dirtySrc = new Set<string>();
  /** Raíz de la bóveda cuando la conoce (para resolver adjuntos); puede no haberla en pruebas con índice en memoria. */
  private vaultRoot: string | null;
  /** Notas con referencias a adjuntos guardadas (evita borrar/consultar por nota en bóvedas sin adjuntos). */
  private attachmentSources = new Set<string>();
  private attachmentLinksReady = false;
  /** Rutas que el índice no debe contener (plantillas activas, D-30). Por defecto ninguna. */
  private hiddenPath: (rel: string) => boolean = () => false;

  /** Cambia el predicado de rutas ocultas. El llamante debe resincronizar para retirar o readmitir sus filas. */
  setHiddenPath(fn: (rel: string) => boolean): void {
    this.hiddenPath = fn;
  }

  isHidden(rel: string): boolean {
    return this.hiddenPath(rel);
  }
  /** Lo que no se ha podido indexar. Nunca se calla. */
  onError: (path: string, error: unknown) => void = (rel, e) => {
    console.error(`Kioku: no se pudo indexar «${rel}»: ${e instanceof Error ? e.message : String(e)}`);
  };

  constructor(dbPath: string, opts: { root?: string } = {}) {
    this.vaultRoot = opts.root ?? null;
    if (dbPath !== ":memory:") mkdirSync(path.dirname(dbPath), { recursive: true });
    this.db = new DatabaseSync(dbPath);
    try {
      this.db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = OFF;");
    } catch {
      // En carpetas gestionadas por iCloud Drive / FileProvider, WAL puede devolver disk I/O error.
      this.db.exec("PRAGMA journal_mode = DELETE; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = OFF;");
    }
    // Funciones de apoyo para filtrar en SQL con parámetros: plegado de etiquetas/rutas y la fecha local de la nota.
    this.db.function("kioku_norm", { deterministic: true }, (x) => (typeof x === "string" ? normKey(x) : ""));
    this.db.function("kioku_date", { deterministic: true }, (created, mtime) => {
      const ms = typeof mtime === "number" ? mtime : typeof mtime === "string" ? Number(mtime) : NaN;
      return noteDate(typeof created === "string" ? created : undefined, ms);
    });
    const row = this.safeGet("SELECT value FROM meta WHERE key='schema_version'");
    const version = row ? Number(row.value) : null;
    if (version !== null && version !== SCHEMA_VERSION && version !== 2 && version !== 3) this.reset();
    this.db.exec(DDL);
    if (version === 2) this.migrateFromV2();
    else if (version === 3) this.migrateFromV3();
    else this.db.prepare("INSERT OR REPLACE INTO meta(key,value) VALUES('schema_version', ?)").run(String(SCHEMA_VERSION));
    try {
      // Si la base es anterior a los adjuntos (main v3), rellena las referencias básicas ya; sync(vault) completará desde disco.
      if (!this.attachmentLinksReady) this.backfillFromStoredBodies();
      this.attachmentSources = new Set((this.db.prepare("SELECT DISTINCT src FROM note_attachments").all() as { src: string }[]).map((r) => r.src));
    } catch { /* tablas aún no creadas: quedan vacías */ }
  }

  /** Rellena referencias de adjuntos desde el cuerpo ya guardado en `notes` (bases v3 de main, sin leer disco). */
  private backfillFromStoredBodies(): void {
    const marker = this.safeGet("SELECT value FROM meta WHERE key='attachment_links_v'");
    if (marker?.value === "1") { this.attachmentLinksReady = true; return; }
    const rows = this.db.prepare("SELECT path,body FROM notes").all() as { path: string; body: string }[];
    if (!rows.length) return;
    const del = this.db.prepare("DELETE FROM note_attachments WHERE src=?");
    const ins = this.db.prepare("INSERT OR IGNORE INTO note_attachments(src,raw,wiki) VALUES(?,?,?)");
    this.db.exec("BEGIN");
    try {
      for (const r of rows) {
        if (!mightHaveAttachmentLinks(r.body)) continue;
        del.run(r.path);
        for (const ref of extractAttachmentLinks(r.body, r.path)) ins.run(r.path, ref.type === "path" ? ref.raw : ref.target, ref.type === "wiki" ? 1 : 0);
      }
      this.db.exec("COMMIT");
    } catch (e) { this.db.exec("ROLLBACK"); throw e; }
  }

  /** Migración completa al abrir/actualizar: relee las notas existentes para guardar sus referencias sin borrar el índice. */
  private async backfillAttachmentLinks(vault: Vault): Promise<void> {
    const paths = (this.db.prepare("SELECT path FROM notes").all() as { path: string }[]).map((r) => r.path);
    const rows: { path: string; refs: ReturnType<typeof extractAttachmentLinks> }[] = [];
    for (const rel of paths) {
      try {
        const text = (await vault.read(rel)).text;
        if (mightHaveAttachmentLinks(text)) rows.push({ path: rel, refs: extractAttachmentLinks(text, rel) });
      } catch { /* nota desaparecida: se omite */ }
    }
    const existing = this.db.prepare("SELECT DISTINCT src FROM note_attachments").all() as { src: string }[];
    const del = this.db.prepare("DELETE FROM note_attachments WHERE src=?");
    const ins = this.db.prepare("INSERT OR IGNORE INTO note_attachments(src,raw,wiki) VALUES(?,?,?)");
    const upsert = this.db.prepare("INSERT OR REPLACE INTO meta(key,value) VALUES('attachment_links_v','1')");
    this.db.exec("BEGIN");
    try {
      for (const e of existing) del.run(e.src);
      for (const row of rows) for (const ref of row.refs) ins.run(row.path, ref.type === "path" ? ref.raw : ref.target, ref.type === "wiki" ? 1 : 0);
      upsert.run();
      this.db.exec("COMMIT");
    } catch (e) { this.db.exec("ROLLBACK"); throw e; }
    this.attachmentSources = new Set(rows.filter((r) => r.refs.length).map((r) => r.path));
    this.attachmentLinksReady = true;
  }

  private markAttachmentLinksReady(): void {
    this.db.prepare("INSERT OR REPLACE INTO meta(key,value) VALUES('attachment_links_v','1')").run();
    this.attachmentLinksReady = true;
  }

  /** De la versión 2 a la actual: añade title_key, raw y el índice de bloques sin reconstruir la base. */
  private migrateFromV2(): void {
    const cols = this.db.prepare("PRAGMA table_info(notes)").all() as { name: string }[];
    this.db.exec("BEGIN");
    try {
      if (!cols.some((c) => c.name === "title_key")) this.db.exec("ALTER TABLE notes ADD COLUMN title_key TEXT NOT NULL DEFAULT ''");
      if (!cols.some((c) => c.name === "raw")) this.db.exec("ALTER TABLE notes ADD COLUMN raw TEXT");
      const rows = this.db.prepare("SELECT path,type,title,fm_json,fm_error FROM notes").all() as { path: string; type: string; title: string; fm_json: string; fm_error: number }[];
      const setTitleKey = this.db.prepare("UPDATE notes SET title_key=? WHERE path=?");
      this.db.exec("DELETE FROM blocks"); // puede traer filas viejas si se volvió a una versión que no conoce esta tabla
      const insBlock = this.db.prepare("INSERT INTO blocks(path,start_at,end_at,valid) VALUES(?,?,?,?)");
      for (const r of rows) {
        setTitleKey.run(normKey(r.title), r.path);
        if (r.type !== "block") continue;
        let range: { start: string; end: string } | null = null;
        if (!r.fm_error) {
          try { range = blockRange(JSON.parse(r.fm_json) as Record<string, unknown>); } catch { range = null; }
        }
        if (range) insBlock.run(r.path, range.start, range.end, 1);
        else insBlock.run(r.path, null, null, 0);
      }
      this.db.prepare("INSERT OR REPLACE INTO meta(key,value) VALUES('schema_version', ?)").run(String(SCHEMA_VERSION));
      this.db.exec("COMMIT");
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }

  /** De la versión 3 a la 4: añade `raw` (texto exacto para el historial) sin reconstruir; sync(vault) lo rellena desde disco. */
  private migrateFromV3(): void {
    const cols = this.db.prepare("PRAGMA table_info(notes)").all() as { name: string }[];
    this.db.exec("BEGIN");
    try {
      if (!cols.some((c) => c.name === "raw")) this.db.exec("ALTER TABLE notes ADD COLUMN raw TEXT");
      this.db.prepare("INSERT OR REPLACE INTO meta(key,value) VALUES('schema_version', ?)").run(String(SCHEMA_VERSION));
      this.db.exec("COMMIT");
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }

  private safeGet(sql: string): Record<string, unknown> | undefined {
    try {
      return this.db.prepare(sql).get() as Record<string, unknown> | undefined;
    } catch {
      return undefined;
    }
  }

  close(): void {
    this.db.close();
  }

  /** Borra todo el contenido derivado. */
  reset(): void {
    for (const t of ["notes_fts", "notes", "links", "names", "tags", "tasks", "blocks", "events", "meta", "note_attachments", "attachments", "attachment_texts", "attachment_fts"]) {
      this.db.exec(`DROP TABLE IF EXISTS ${t}`);
    }
    this.db.exec(DDL);
    this.dirtyKeys.clear();
    this.dirtySrc.clear();
    this.rev++;
    this.attachmentSources.clear();
    this.attachmentLinksReady = false;
  }

  tx<T>(fn: () => T): T {
    this.db.exec("BEGIN");
    try {
      const r = fn();
      this.resolveDirty();
      this.db.exec("COMMIT");
      this.rev++;
      return r;
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }

  /* ---------- escritura ---------- */

  upsertNote(rel: string, text: string, stat: { mtimeMs: number; size: number }): NoteRow {
    this.rev++;
    const parsed = parseNote(text, rel);
    const fm = parsed.frontmatter;
    const rawType = typeof fm.type === "string" ? fm.type.toLowerCase() : "note";
    const type = (NOTE_TYPES.has(rawType) ? rawType : "note") as NoteType;
    const hash = hashText(text);
    const uid = typeof fm.id === "string" ? fm.id : null;
    if (this.hiddenPath(rel)) {
      if (this.db.prepare("SELECT 1 AS x FROM notes WHERE path=?").get(rel)) this.removeNote(rel);
      return { path: rel, uid, type, title: parsed.title, mtime: stat.mtimeMs, size: stat.size, hash, body: parsed.body, fm, fmError: parsed.frontmatterError, tags: parsed.tags };
    }
    const before = this.identity(rel);

    const row = this.db
      .prepare(
        `INSERT INTO notes(path,uid,type,title,mtime,size,hash,body,fm_json,fm_error,tags_json,title_key,raw)
         VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)
         ON CONFLICT(path) DO UPDATE SET uid=excluded.uid,type=excluded.type,title=excluded.title,mtime=excluded.mtime,
           size=excluded.size,hash=excluded.hash,body=excluded.body,fm_json=excluded.fm_json,fm_error=excluded.fm_error,
           tags_json=excluded.tags_json,title_key=excluded.title_key,raw=excluded.raw
         RETURNING rid`,
      )
      .get(
        rel, uid, type, parsed.title, stat.mtimeMs, stat.size, hash, parsed.body,
        JSON.stringify(fm), parsed.frontmatterError ? 1 : 0, JSON.stringify(parsed.tags), normKey(parsed.title), text,
      ) as { rid: number };

    this.db.prepare("DELETE FROM blocks WHERE path=?").run(rel);
    if (type === "block") {
      const range = parsed.frontmatterError ? null : blockRange(fm);
      if (range) this.db.prepare("INSERT INTO blocks(path,start_at,end_at,valid) VALUES(?,?,?,1)").run(rel, range.start, range.end);
      else this.db.prepare("INSERT INTO blocks(path,start_at,end_at,valid) VALUES(?,NULL,NULL,0)").run(rel);
    }

    this.db.prepare("DELETE FROM notes_fts WHERE rowid=?").run(row.rid);

    const refs = mightHaveAttachmentLinks(text) ? extractAttachmentLinks(text, rel) : [];
    if (refs.length || this.attachmentSources.has(rel)) {
      this.db.prepare("DELETE FROM note_attachments WHERE src=?").run(rel);
      const insAttachment = this.db.prepare("INSERT OR IGNORE INTO note_attachments(src,raw,wiki) VALUES(?,?,?)");
      for (const r of refs) insAttachment.run(rel, r.type === "path" ? r.raw : r.target, r.type === "wiki" ? 1 : 0);
      if (refs.length) this.attachmentSources.add(rel);
      else this.attachmentSources.delete(rel);
    }
    this.db
      .prepare("INSERT INTO notes_fts(rowid,title,body,tags) VALUES(?,?,?,?)")
      .run(row.rid, parsed.title, parsed.body, parsed.tags.join(" "));

    this.db.prepare("DELETE FROM links WHERE src=?").run(rel);
    const insLink = this.db.prepare(
      "INSERT INTO links(src,dst_raw,dst_key,anchor,alias,embed) VALUES(?,?,?,?,?,?)",
    );
    for (const l of parsed.links) insLink.run(rel, l.target, normKey(l.target), v(l.anchor), v(l.alias), l.embed ? 1 : 0);

    this.db.prepare("DELETE FROM tags WHERE path=?").run(rel);
    const insTag = this.db.prepare("INSERT INTO tags(path,tag) VALUES(?,?)");
    for (const t of parsed.tags) insTag.run(rel, t);

    this.db.prepare("DELETE FROM names WHERE path=?").run(rel);
    const insName = this.db.prepare("INSERT INTO names(key,path,rank) VALUES(?,?,?)");
    const noExt = rel.replace(/\.md$/i, "");
    const parts = noExt.split("/");
    insName.run(normKey(noExt), rel, 0);
    for (let i = 1; i < parts.length; i++) insName.run(normKey(parts.slice(i).join("/")), rel, 1);
    const aliases = Array.isArray(fm.aliases) ? fm.aliases : typeof fm.aliases === "string" ? [fm.aliases] : [];
    for (const a of aliases) if (typeof a === "string" && a.trim()) insName.run(normKey(a), rel, 2);
    insName.run(normKey(parsed.title), rel, 3);
    this.dirtySrc.add(rel);
    const after = this.identity(rel);
    if (after.signature !== before.signature) for (const k of [...before.keys, ...after.keys]) this.dirtyKeys.add(k);

    this.db.prepare("DELETE FROM tasks WHERE path=?").run(rel);
    if (type === "task") {
      const st = String(fm.status ?? "todo").toLowerCase();
      const status: TaskStatus = (["todo", "doing", "done", "dropped"] as string[]).includes(st) ? (st as TaskStatus) : "todo";
      const prio = Number(fm.priority);
      this.db
        .prepare("INSERT INTO tasks(path,status,project_key,due,priority,done_at,focus) VALUES(?,?,?,?,?,?,?)")
        .run(
          rel, status, v(relationTarget(fm.project) && normKey(relationTarget(fm.project)!)), v(asString(fm.due)),
          Number.isFinite(prio) && prio >= 1 && prio <= 3 ? prio : null, v(asString(fm.done_at)),
          v(asString(fm.parked)),
        );
    }
    return {
      path: rel, uid, type, title: parsed.title, mtime: stat.mtimeMs, size: stat.size, hash,
      body: parsed.body, fm, fmError: parsed.frontmatterError, tags: parsed.tags,
    };
  }

  /** Con qué nombres y tipo se puede enlazar una nota. */
  private identity(rel: string): { keys: string[]; signature: string } {
    const names = this.db.prepare("SELECT key, rank FROM names WHERE path=? ORDER BY key, rank").all(rel) as { key: string; rank: number }[];
    const type = (this.db.prepare("SELECT type FROM notes WHERE path=?").get(rel) as { type: string } | undefined)?.type;
    return { keys: names.map((n) => n.key), signature: JSON.stringify([type, names]) };
  }

  removeNote(rel: string): void {
    this.rev++;
    for (const k of this.identity(rel).keys) this.dirtyKeys.add(k);
    this.dirtySrc.delete(rel);
    const r = this.db.prepare("SELECT rid FROM notes WHERE path=?").get(rel) as { rid: number } | undefined;
    if (r) this.db.prepare("DELETE FROM notes_fts WHERE rowid=?").run(r.rid);
    for (const t of ["notes", "tasks", "tags", "names", "blocks"]) this.db.prepare(`DELETE FROM ${t} WHERE path=?`).run(rel);
    this.db.prepare("DELETE FROM links WHERE src=?").run(rel);
    if (this.attachmentSources.delete(rel)) this.db.prepare("DELETE FROM note_attachments WHERE src=?").run(rel);
    this.db.prepare("UPDATE links SET dst_path=NULL WHERE dst_path=?").run(rel);
  }

  /* ---------- adjuntos de notas (JARV-49) ---------- */

  /** Resuelve las referencias guardadas de una nota o de un conjunto a archivos reales existentes. */
  private resolveStoredAttachmentRefs(notes?: readonly string[]): { src: string; raw: string; wiki: number }[] {
    try {
      if (notes) return this.db.prepare("SELECT src,raw,wiki FROM note_attachments WHERE src IN (SELECT value FROM json_each(?))").all(JSON.stringify([...notes])) as { src: string; raw: string; wiki: number }[];
      return this.db.prepare("SELECT DISTINCT src,raw,wiki FROM note_attachments").all() as { src: string; raw: string; wiki: number }[];
    } catch { return []; }
  }

  /** Rutas de adjuntos enlazados (de unas notas o de todas), resueltas en el momento de comprobar. */
  attachmentPathsForNotes(notes?: readonly string[]): string[] {
    const root = this.vaultRoot;
    if (!root) return [];
    const refs = this.resolveStoredAttachmentRefs(notes);
    const out = new Set<string>();
    let files: string[] | null = null;
    for (const r of refs) {
      if (r.wiki) {
        files ??= listAttachmentFilesSync(root);
        for (const p of resolveWikiAttachment(r.raw, r.src, files)) if (safeRegularFileSync(root, p)) out.add(p);
      } else {
        const found = resolveExistingNoteAttachment(root, r.src, r.raw);
        if (found) out.add(found.path);
      }
    }
    return [...out].sort();
  }

  /** Notas (rutas) que enlazan actualmente a un adjunto concreto, resolviendo las referencias ahora. */
  notesLinkingAttachment(dst: string): string[] {
    const root = this.vaultRoot;
    try {
      const refs = this.db.prepare("SELECT DISTINCT src,raw,wiki FROM note_attachments").all() as { src: string; raw: string; wiki: number }[];
      const out = new Set<string>();
      for (const r of refs) {
        if (r.wiki) {
          if (wikiTargetMatches(r.raw, dst)) out.add(r.src);
        } else if (root) {
          const found = resolveExistingNoteAttachment(root, r.src, r.raw);
          if (found?.path === dst) out.add(r.src);
        } else {
          const relative = resolveRelativeNotePath(r.src, r.raw);
          const rootRel = resolveRootNotePath(r.raw);
          if (relative === dst || rootRel === dst) out.add(r.src);
        }
      }
      return [...out].sort();
    } catch { return []; }
  }

  attachmentMeta(path: string): { hash: string; kind: string; mtime: number; size: number } | null {
    try {
      const r = this.db.prepare("SELECT hash,kind,mtime,size FROM attachments WHERE path=?").get(path) as { hash: string; kind: string; mtime: number; size: number } | undefined;
      return r ?? null;
    } catch { return null; }
  }

  attachmentText(hash: string): string | null {
    try {
      const r = this.db.prepare("SELECT text FROM attachment_texts WHERE hash=?").get(hash) as { text: string } | undefined;
      return r?.text ?? null;
    } catch { return null; }
  }

  /** Guarda la huella de contenido de un adjunto; si cambia, su texto en `attachment_fts` se recalcula. */
  setAttachmentMeta(path: string, hash: string, kind: string, mtime: number, size: number): void {
    const cur = this.attachmentMeta(path);
    if (cur && cur.hash === hash && cur.kind === kind && cur.mtime === mtime && cur.size === size) return;
    this.db
      .prepare(`INSERT INTO attachments(path,hash,kind,mtime,size) VALUES(?,?,?,?,?)
        ON CONFLICT(path) DO UPDATE SET hash=excluded.hash,kind=excluded.kind,mtime=excluded.mtime,size=excluded.size`)
      .run(path, hash, kind, mtime, size);
    this.syncAttachmentFts(path);
  }

  /** Guarda el texto extraído de un contenido (hash) y actualiza el FTS de sus adjuntos (no el cuerpo de las notas). */
  setAttachmentText(hash: string, text: string): void {
    if (this.attachmentText(hash) === text) return;
    this.db.prepare("INSERT INTO attachment_texts(hash,text) VALUES(?,?) ON CONFLICT(hash) DO UPDATE SET text=excluded.text").run(hash, text);
    try {
      const paths = (this.db.prepare("SELECT path FROM attachments WHERE hash=?").all(hash) as { path: string }[]).map((r) => r.path);
      for (const p of paths) this.syncAttachmentFts(p);
    } catch { /* índice antiguo sin estas tablas */ }
  }

  /** Mantiene `attachment_fts` con una fila por adjunto cuyo contenido tiene texto extraído. */
  private syncAttachmentFts(path: string): void {
    try {
      this.db.prepare("DELETE FROM attachment_fts WHERE path=?").run(path);
      const meta = this.attachmentMeta(path);
      if (!meta) return;
      const text = this.attachmentText(meta.hash);
      if (text) this.db.prepare("INSERT INTO attachment_fts(path,text) VALUES(?,?)").run(path, text);
    } catch { /* índice antiguo sin estas tablas */ }
  }

  /** Resuelve todos los enlaces y relaciones contra la tabla de nombres. Idempotente. */
  resolveAll(): void {
    this.rev++;
    this.db.exec(`
      UPDATE links SET dst_path = ${LINK_TARGET} WHERE dst_key <> '';
      UPDATE links SET dst_path = src WHERE dst_key = '';
      UPDATE tasks SET project_path = ${PROJECT_TARGET} WHERE project_key IS NOT NULL;
    `);
    this.dirtyKeys.clear();
    this.dirtySrc.clear();
  }

  /** Como `resolveAll`, pero solo lo que puede haber cambiado desde la última vez. Lo llama `tx` antes de confirmar. */
  private resolveDirty(): void {
    if (!this.dirtyKeys.size && !this.dirtySrc.size) return;
    const keys = JSON.stringify([...this.dirtyKeys]), src = JSON.stringify([...this.dirtySrc]);
    const run = (sql: string, list: string) => this.db.prepare(sql).run(list);
    run(`UPDATE links SET dst_path = ${LINK_TARGET} WHERE dst_key <> '' AND dst_key IN (SELECT value FROM json_each(?))`, keys);
    run(`UPDATE links SET dst_path = ${LINK_TARGET} WHERE dst_key <> '' AND src IN (SELECT value FROM json_each(?))`, src);
    run(`UPDATE links SET dst_path = src WHERE dst_key = '' AND src IN (SELECT value FROM json_each(?))`, src);
    run(`UPDATE tasks SET project_path = ${PROJECT_TARGET} WHERE project_key IN (SELECT value FROM json_each(?))`, keys);
    run(`UPDATE tasks SET project_path = ${PROJECT_TARGET} WHERE project_key IS NOT NULL AND path IN (SELECT value FROM json_each(?))`, src);
    this.dirtyKeys.clear();
    this.dirtySrc.clear();
  }

  /**
   * Repaso completo: compara toda la bóveda (mtime+size) y vuelve a resolver todo. Es la red de seguridad del incremental.
   * `periodic` (los repasos del vigilante): si nada cambió, no toca la base — resolver todo bloquea y reescribe cada enlace.
   */
  async sync(vault: Vault, opts: { periodic?: boolean; onChanges?: (changes: IndexChange[]) => void } = {}): Promise<SyncResult> {
    this.vaultRoot = vault.root;
    const hadNotes = this.count() > 0;
    const files = (await vault.listMarkdown()).filter((f) => !this.hiddenPath(f.path));
    const rows = this.db.prepare("SELECT path,mtime,size,raw IS NULL AS noraw FROM notes").all() as { path: string; mtime: number; size: number; noraw: number }[];
    const known = new Map(rows.map((r) => [r.path, r]));
    const candidates = new Map<string, boolean>();
    for (const f of files) {
      const k = known.get(f.path);
      if (!k || k.mtime !== f.mtimeMs || k.size !== f.size || k.noraw) candidates.set(f.path, false);
      known.delete(f.path);
    }
    // Lo que no salió en la lista se comprueba otra vez: pudo escribirse mientras se listaba.
    for (const gone of known.keys()) candidates.set(gone, true);
    if (opts.periodic && !candidates.size && this.attachmentLinksReady) return { added: 0, updated: 0, removed: 0 };
    const result = await this.apply(vault, candidates, true, opts.onChanges);
    await this.ensureAttachmentLinks(vault, hadNotes);
    return result;
  }

  /** En bases ya existentes (main) rellena referencias de adjuntos una vez sin reconstruir el índice. */
  private async ensureAttachmentLinks(vault: Vault, hadNotes: boolean): Promise<void> {
    if (this.attachmentLinksReady) return;
    if (hadNotes) await this.backfillAttachmentLinks(vault);
    else this.markAttachmentLinksReady();
  }

  /**
   * Pone al día solo esas rutas (notas o carpetas, existan o no): lo que avisa el vigilante del disco.
   * Una nota nombrada se relee siempre y solo se analiza si cambió su contenido; una carpeta, solo lo que cambió dentro.
   */
  async syncPaths(vault: Vault, rels: readonly string[], opts: { onChanges?: (changes: IndexChange[]) => void } = {}): Promise<SyncResult> {
    this.vaultRoot = vault.root;
    const candidates = new Map<string, boolean>();
    const under = this.db.prepare("SELECT path,mtime,size,raw IS NULL AS noraw FROM notes WHERE path = ? OR (path >= ? AND path < ?)");
    const queue = [...new Set(rels)];
    const seen = new Set<string>();
    const listings: Parameters<Vault["locate"]>[1] = new Map();
    for (let rel = queue.pop(); rel !== undefined; rel = queue.pop()) {
      if (seen.has(rel)) continue;
      seen.add(rel);
      try {
        const found = await vault.locate(rel, listings);
        if (found.kind === "file") { candidates.set(rel, true); continue; }
        // «0» es el carácter que sigue a «/»: el rango son las notas de dentro de la carpeta.
        const indexed = new Map((under.all(rel, `${rel}/`, `${rel}0`) as { path: string; mtime: number; size: number; noraw: number }[]).map((r) => [r.path, r]));
        if (found.kind === "none") {
          for (const p of indexed.keys()) candidates.set(p, true);
          if (found.actual) queue.push(found.actual);
          continue;
        }
        for (const f of (await vault.listMarkdown(rel)).filter((x) => !this.hiddenPath(x.path))) {
          const k = indexed.get(f.path);
          if (!k || k.mtime !== f.mtimeMs || k.size !== f.size || k.noraw) candidates.set(f.path, true);
          indexed.delete(f.path);
        }
        for (const p of indexed.keys()) candidates.set(p, true); // ya no salen en la carpeta
      } catch (e) {
        this.onError(rel, e);
      }
    }
    if (!candidates.size && this.attachmentLinksReady) return { added: 0, updated: 0, removed: 0 };
    const hadNotes = this.count() > 0;
    const result = candidates.size ? await this.apply(vault, candidates, false, opts.onChanges) : { added: 0, updated: 0, removed: 0 };
    await this.ensureAttachmentLinks(vault, hadNotes);
    return result;
  }

  /**
   * Lee y aplica los candidatos con el turno de escritura: una lectura anterior a un guardado no puede llegar tarde.
   * `true` = comprobar antes en disco si sigue siendo una nota con ese nombre.
   */
  private apply(vault: Vault, candidates: Map<string, boolean>, full: boolean, onChanges?: (changes: IndexChange[]) => void): Promise<SyncResult> {
    return vault.exclusive(async () => {
      const loaded: { path: string; text: string; mtimeMs: number; size: number }[] = [];
      const gone: string[] = [];
      const listings: Parameters<Vault["locate"]>[1] = new Map();
      for (const [p, verify] of candidates) {
        if (this.hiddenPath(p)) { gone.push(p); continue; }
        try {
          if (verify && (await vault.locate(p, listings)).kind !== "file") { gone.push(p); continue; }
          const r = await vault.read(p);
          loaded.push({ path: p, text: r.text, mtimeMs: r.mtimeMs, size: Buffer.byteLength(r.text) });
        } catch (e) {
          if (e instanceof VaultError && e.code === "not-found") gone.push(p);
          else this.onError(p, e); // se queda lo que había; el repaso completo lo vuelve a intentar
        }
      }
      const result = { added: 0, updated: 0, removed: 0 };
      const changes: IndexChange[] = [];
      this.tx(() => {
        const current = this.db.prepare("SELECT hash,mtime,size,raw FROM notes WHERE path=?");
        const touch = this.db.prepare("UPDATE notes SET mtime=?, size=?, raw=? WHERE path=?");
        for (const p of gone) {
          const row = current.get(p) as { hash: string; mtime: number; size: number; raw: string | null } | undefined;
          if (row) {
            const rawBefore = typeof row.raw === "string" && hashText(row.raw) === row.hash ? row.raw : null;
            changes.push({ kind: "removed", path: p, before: rawBefore, after: null, beforeMtimeMs: row.mtime });
            this.removeNote(p);
            result.removed++;
          }
        }
        for (const l of loaded) {
          const row = current.get(l.path) as { hash: string; mtime: number; size: number; raw: string | null } | undefined;
          if (!row || row.hash !== hashText(l.text)) {
            const rawBefore = row && typeof row.raw === "string" && hashText(row.raw) === row.hash ? row.raw : null;
            changes.push({ kind: row ? "updated" : "added", path: l.path, before: rawBefore, after: l.text, beforeMtimeMs: row?.mtime ?? null });
            this.upsertNote(l.path, l.text, l);
            if (row) result.updated++; else result.added++;
          } else if (row.mtime !== l.mtimeMs || row.size !== l.size || row.raw !== l.text) {
            touch.run(l.mtimeMs, l.size, l.text, l.path);
            result.updated++;
          }
        }
        if (full) this.resolveAll();
      });
      if (changes.length && onChanges) {
        try { onChanges(changes); } catch { /* el historial no rompe el índice */ }
      }
      return result;
    });
  }

  /* ---------- eventos ---------- */

  addEvent(e: EventRow): void {
    this.db.prepare("INSERT INTO events(ts,kind,path,data) VALUES(?,?,?,?)").run(e.ts, e.kind, v(e.path), JSON.stringify(e.data ?? {}));
  }

  clearEvents(): void {
    this.db.exec("DELETE FROM events");
  }

  events(opts: { kinds?: string[]; path?: string; since?: string; limit?: number } = {}): EventRow[] {
    const where: string[] = [];
    const args: (string | number)[] = [];
    if (opts.kinds?.length) { where.push(`kind IN (${opts.kinds.map(() => "?").join(",")})`); args.push(...opts.kinds); }
    if (opts.path) { where.push("path = ?"); args.push(opts.path); }
    if (opts.since) { where.push("ts >= ?"); args.push(opts.since); }
    const sql = `SELECT ts,kind,path,data FROM events ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY ts DESC, id DESC LIMIT ?`;
    args.push(opts.limit ?? 200);
    return (this.db.prepare(sql).all(...args) as { ts: string; kind: string; path: string | null; data: string }[]).map((r) => ({
      ts: r.ts, kind: r.kind, path: r.path, data: JSON.parse(r.data),
    }));
  }

  focusMovedPath(startedAt: string, type: "task" | "project"): string | null {
    const row = this.db.prepare(`SELECT path FROM events
      WHERE kind = 'focus.move' AND ts >= ? AND json_extract(data, '$.startedAt') = ? AND json_extract(data, '$.type') = ?
        AND id > (SELECT max(id) FROM events WHERE kind = 'focus.start' AND ts = ?)
      ORDER BY ts DESC, id DESC LIMIT 1`).get(startedAt, startedAt, type, startedAt);
    return typeof row?.path === "string" ? row.path : null;
  }

  /** Bloques válidos que se solapan con el rango (inicio exclusivo), todos los inválidos y las series con repetición, en orden de ruta. */
  blockRange(fromStart: string, toNext: string): { path: string; valid: boolean }[] {
    const rows = this.db
      .prepare(`SELECT b.path, b.valid FROM blocks b JOIN notes n ON n.path = b.path
        WHERE b.valid=0 OR (b.valid=1 AND ((b.start_at < ? AND b.end_at > ?)
          OR n.fm_json LIKE '%"repeat"%' OR n.fm_json LIKE '%"rrule"%'
          OR n.fm_json LIKE '%"tz"%' OR n.fm_json LIKE '%"timezone"%'))
        ORDER BY b.path`)
      .all(toNext, fromStart) as { path: string; valid: number }[];
    return rows.map((r) => ({ path: r.path, valid: !!r.valid }));
  }

  /**
   * Última actividad de las notas indicadas (o de todas) en una sola pasada: su mtime, el mayor de sus tareas y el de
   * los últimos 500 eventos cuyo `data.project` es la ruta. Mismo resultado que el cálculo nota a nota anterior.
   */
  lastActivity(paths?: readonly string[]): Map<string, string> {
    const filter = paths ? " WHERE path IN (SELECT value FROM json_each(?))" : "";
    const baseArgs = paths ? [JSON.stringify(paths)] : [];
    const base = this.db.prepare(`SELECT path,mtime FROM notes${filter}`).all(...baseArgs) as { path: string; mtime: number }[];
    const out = new Map<string, string>();
    for (const r of base) out.set(r.path, new Date(r.mtime).toISOString());
    if (!out.size) return out;
    const taskFilter = paths ? " AND t.project_path IN (SELECT value FROM json_each(?))" : "";
    const taskRows = this.db
      .prepare(`SELECT t.project_path AS path, max(n.mtime) AS mtime FROM tasks t JOIN notes n ON n.path=t.path
        WHERE t.project_path IS NOT NULL${taskFilter} GROUP BY t.project_path`)
      .all(...baseArgs) as { path: string; mtime: number }[];
    for (const r of taskRows) {
      if (!out.has(r.path)) continue;
      const iso = new Date(r.mtime).toISOString();
      if (iso > out.get(r.path)!) out.set(r.path, iso);
    }
    const events = this.db.prepare("SELECT ts,data FROM events ORDER BY ts DESC, id DESC LIMIT 500").all() as { ts: string; data: string }[];
    const byProject = new Map<string, string>();
    for (const e of events) {
      const project = (JSON.parse(e.data) as { project?: unknown }).project;
      if (typeof project !== "string" || !out.has(project)) continue;
      if (!byProject.has(project) || e.ts > byProject.get(project)!) byProject.set(project, e.ts);
    }
    for (const [path, ts] of byProject) if (ts > out.get(path)!) out.set(path, ts);
    return out;
  }

  /* ---------- lectura ---------- */

  getNote(rel: string): NoteRow | null {
    const r = this.db.prepare("SELECT * FROM notes WHERE path=?").get(rel) as Record<string, unknown> | undefined;
    return r ? this.toNote(r) : null;
  }

  getNoteByUid(uid: string): NoteRow | null {
    const rows = this.db.prepare("SELECT * FROM notes WHERE uid=? LIMIT 2").all(uid) as Record<string, unknown>[];
    return rows.length === 1 ? this.toNote(rows[0]) : null;
  }

  private toNote(r: Record<string, unknown>): NoteRow {
    return {
      path: r.path as string, uid: (r.uid as string) ?? null, type: r.type as NoteType, title: r.title as string,
      mtime: r.mtime as number, size: r.size as number, hash: r.hash as string, body: r.body as string,
      fm: JSON.parse(r.fm_json as string), fmError: !!r.fm_error, tags: JSON.parse(r.tags_json as string),
    };
  }

  listNotes(opts: { type?: NoteType; prefix?: string; limit?: number; excerpt?: boolean; paths?: ReadonlySet<string> } = {}): (Omit<NoteRow, "body" | "fm"> & { excerpt?: string; pinned?: true })[] {
    const where: string[] = [];
    const args: (string | number)[] = [];
    if (opts.type) { where.push("type=?"); args.push(opts.type); }
    if (opts.prefix) { where.push("path LIKE ?"); args.push(opts.prefix.replace(/[%_]/g, "") + "%"); }
    if (opts.paths) { where.push("path IN (SELECT value FROM json_each(?))"); args.push(JSON.stringify([...opts.paths])); }
    args.push(opts.limit ?? 1000);
    const rows = this.db
      .prepare(`SELECT path,uid,type,title,mtime,size,hash,fm_error,tags_json,json_extract(fm_json, '$.icon') AS icon,json_type(fm_json, '$.pinned') AS pinned_type${opts.excerpt ? ", substr(body,1,600) AS head" : ""} FROM notes ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY mtime DESC LIMIT ?`)
      .all(...args) as Record<string, unknown>[];
    return rows.map((r) => ({
      path: r.path as string, uid: (r.uid as string) ?? null, type: r.type as NoteType, title: r.title as string,
      mtime: r.mtime as number, size: r.size as number, hash: r.hash as string, fmError: !!r.fm_error,
      tags: JSON.parse(r.tags_json as string),
      ...(typeof r.icon === "string" && r.icon ? { icon: r.icon } : {}),
      ...(r.pinned_type === "true" ? { pinned: true as const } : {}),
      ...(opts.excerpt ? { excerpt: excerptOf(String(r.head ?? ""), r.title as string) } : {}),
    }));
  }

  /** Todas las notas con su frontmatter, en una sola consulta: la materia prima de las bases de datos. */
  noteRows(types?: readonly NoteType[]): { path: string; title: string; type: NoteType; tags: string[]; mtime: number; size: number; fm: Frontmatter }[] {
    const where = types ? " WHERE type IN (SELECT value FROM json_each(?))" : "";
    const rows = this.db.prepare(`SELECT path,type,title,mtime,size,tags_json,fm_json FROM notes${where} ORDER BY path`)
      .all(...(types ? [JSON.stringify(types)] : [])) as Record<string, unknown>[];
    return rows.map((r) => ({
      path: r.path as string, title: r.title as string, type: r.type as NoteType, mtime: r.mtime as number, size: r.size as number,
      tags: JSON.parse(r.tags_json as string), fm: JSON.parse(r.fm_json as string),
    }));
  }

  count(): number {
    return (this.db.prepare("SELECT count(*) c FROM notes").get() as { c: number }).c;
  }

  tasks(opts: { status?: TaskStatus[]; projectPath?: string; includeParked?: boolean } = {}): TaskRow[] {
    const where: string[] = [];
    const args: string[] = [];
    if (opts.status?.length) { where.push(`t.status IN (${opts.status.map(() => "?").join(",")})`); args.push(...opts.status); }
    if (opts.projectPath) { where.push("t.project_path = ?"); args.push(opts.projectPath); }
    const rows = this.db
      .prepare(
        `SELECT t.*, n.title, n.mtime, n.uid AS uid, p.title AS project_title,
         CASE WHEN instr(n.fm_json, '"repeat":') THEN json_extract(n.fm_json, '$.repeat') END AS repeat_rule,
         CASE WHEN instr(n.fm_json, '"remind":') THEN json_extract(n.fm_json, '$.remind') END AS remind_rule,
         CASE WHEN instr(n.body, '[') THEN n.body END AS checklist FROM tasks t JOIN notes n ON n.path=t.path
         LEFT JOIN notes p ON p.path=t.project_path ${where.length ? "WHERE " + where.join(" AND ") : ""}
         ORDER BY n.mtime DESC`,
      )
      .all(...args) as Record<string, unknown>[];
    return rows.map((r) => ({
      path: r.path as string, title: r.title as string, status: r.status as TaskStatus,
      projectPath: (r.project_path as string) ?? null, projectTitle: (r.project_title as string) ?? null,
      due: (r.due as string) ?? null, priority: (r.priority as number) ?? null, doneAt: (r.done_at as string) ?? null,
      mtime: r.mtime as number, focus: (r.focus as string) ?? null,
      ...(typeof r.uid === "string" && r.uid ? { uid: r.uid } : {}),
      ...taskExtras(r),
    }));
  }

  /** Todas las notas que declaran ese `id`. */
  pathsByUid(uid: string): string[] {
    return (this.db.prepare("SELECT path FROM notes WHERE uid=? ORDER BY path").all(uid) as { path: string }[]).map((r) => r.path);
  }

  backlinks(rel: string): Backlink[] {
    const rows = this.db
      .prepare(
        `SELECT DISTINCT n.path, n.title, n.type, n.body FROM links l JOIN notes n ON n.path=l.src
         WHERE l.dst_path=? AND l.src<>? ORDER BY n.mtime DESC`,
      )
      .all(rel, rel) as { path: string; title: string; type: NoteType; body: string }[];
    const keys = this.keysFor(rel);
    return rows.map((r) => ({ path: r.path, title: r.title, type: r.type, context: contextLine(r.body, keys) }));
  }

  private keysFor(rel: string): Set<string> {
    const ks = (this.db.prepare("SELECT key FROM names WHERE path=?").all(rel) as { key: string }[]).map((x) => x.key);
    return new Set(ks);
  }

  outgoing(rel: string): { target: string; path: string | null; title: string | null }[] {
    const rows = this.db
      .prepare(
        `SELECT DISTINCT l.dst_raw AS target, l.dst_path AS path, n.title FROM links l LEFT JOIN notes n ON n.path=l.dst_path
         WHERE l.src=? AND l.embed=0 AND l.dst_key<>''`,
      )
      .all(rel) as { target: string; path: string | null; title: string | null }[];
    return rows;
  }

  /** Enlaces que no apuntan a ninguna nota (sin incrustaciones). */
  brokenLinks(): { from: string; target: string }[] {
    return this.db
      .prepare(`SELECT DISTINCT src AS "from", dst_raw AS target FROM links WHERE dst_path IS NULL AND embed=0 AND dst_key<>'' ORDER BY src, dst_raw`)
      .all() as { from: string; target: string }[];
  }

  /** Menciones del título en texto plano, sin enlace, en otras notas. */
  unlinkedMentions(rel: string, limit = 10): Backlink[] {
    const n = this.getNote(rel);
    if (!n || n.title.length < 3) return [];
    const hits = this.ftsQuery(`"${n.title.replace(/"/g, "")}"`, limit + 10, ["title", "body"]);
    const linked = new Set(this.backlinks(rel).map((b) => b.path));
    const key = normKey(n.title);
    return hits
      .filter((h) => h.path !== rel && !linked.has(h.path))
      .slice(0, limit)
      .map((h) => ({ path: h.path, title: h.title, type: h.type, context: contextLine(this.getNote(h.path)?.body ?? "", new Set([key])) || h.snippet }));
  }

  /**
   * Notas que tratan lo mismo y aún no están enlazadas (en ningún sentido): se extraen los términos más
   * característicos de la nota (el título pesa más) y se buscan por FTS/bm25. Determinista y sin red.
   */
  related(rel: string, limit = 8): RelatedNote[] {
    const n = this.getNote(rel);
    if (!n) return [];
    const terms = topTerms(n.title, n.body, n.tags, 10);
    if (!terms.length) return [];
    const linked = new Set<string>([rel, ...this.backlinks(rel).map((b) => b.path)]);
    for (const o of this.outgoing(rel)) if (o.path) linked.add(o.path);
    const hits = this.ftsQuery(terms.map((t) => `"${t}"`).join(" OR "), limit + linked.size + 5, ["title", "body", "tags"]);
    const out: RelatedNote[] = [];
    for (const h of hits) {
      if (linked.has(h.path)) continue;
      const other = this.getNote(h.path);
      const words = new Set(normKey(`${h.title} ${other?.body ?? ""} ${(other?.tags ?? []).join(" ")}`).split(/[^a-z0-9ñ]+/));
      const shared = terms.filter((t) => words.has(t));
      if (!shared.length) continue;
      out.push({ path: h.path, title: h.title, type: h.type, snippet: h.snippet, shared });
      if (out.length >= limit) break;
    }
    return out;
  }

  /* ---------- búsqueda ---------- */

  /** Títulos candidatos según el prefil del índice; el orden de `rid` es el de la tabla (el mismo que tenía `titles()`). */
  private titleCandidates(
    qk: string, mode: "contains" | "fuzzy", paths?: ReadonlySet<string>, filter?: { sql: string; args: (string | number)[] },
  ): { path: string; title: string; type: NoteType; key: string }[] {
    const where: string[] = [];
    const args: (string | number)[] = [];
    if (mode === "contains") {
      if (qk) { where.push("instr(n.title_key, ?) > 0"); args.push(qk); }
    } else if (qk) {
      // Cualquier acierto de fuzzyScore contiene qk entero o, si es una subsecuencia, al menos su primera y última letra.
      const chars = [...qk];
      where.push("(instr(n.title_key, ?) > 0 OR (instr(n.title_key, ?) > 0 AND instr(n.title_key, ?) > 0))");
      args.push(qk, chars[0]!, chars[chars.length - 1]!);
    }
    if (paths) { where.push("n.path IN (SELECT value FROM json_each(?))"); args.push(JSON.stringify([...paths])); }
    if (filter?.sql) { where.push(`(${filter.sql})`); args.push(...filter.args); }
    const sql = `SELECT n.path,n.title,n.type,n.title_key AS key FROM notes n ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY n.rid`;
    return this.db.prepare(sql).all(...args) as { path: string; title: string; type: NoteType; key: string }[];
  }

  /** Cuerpos recortados de las coincidencias de título, en una sola consulta. */
  private titleHeads(paths: readonly string[]): Map<string, string> {
    if (!paths.length) return new Map();
    const rows = this.db
      .prepare("SELECT path, substr(body,1,1000) AS head FROM notes WHERE path IN (SELECT value FROM json_each(?))")
      .all(JSON.stringify(paths)) as { path: string; head: string }[];
    return new Map(rows.map((r) => [r.path, r.head]));
  }

  private ftsQuery(
    match: string, limit: number, cols?: string[], paths?: string, filter?: { sql: string; args: (string | number)[] },
  ): SearchHit[] {
    const colFilter = cols ? `{${cols.join(" ")}} : ` : "";
    const where = ["notes_fts MATCH ?"];
    const args: (string | number)[] = [colFilter + match];
    if (paths) { where.push("n.path IN (SELECT value FROM json_each(?))"); args.push(paths); }
    if (filter?.sql) { where.push(`(${filter.sql})`); args.push(...filter.args); }
    try {
      const rows = this.db
        .prepare(
          `SELECT n.path, n.title, n.type, snippet(notes_fts, 1, '«', '»', '…', 14) AS snip, bm25(notes_fts, 10.0, 1.0, 5.0) AS rank
           FROM notes_fts JOIN notes n ON n.rid = notes_fts.rowid
           WHERE ${where.join(" AND ")} ORDER BY rank LIMIT ?`,
        )
        .all(...args, limit) as { path: string; title: string; type: NoteType; snip: string; rank: number }[];
      return rows.map((r) => ({ path: r.path, title: r.title, type: r.type, snippet: plainMarkdown(r.snip), kind: "content", score: -r.rank }));
    } catch {
      return [];
    }
  }

  /**
   * Busca texto extraído de adjuntos en su propio FTS (fuera del cuerpo de las notas) y devuelve las
   * notas que enlazan a esos adjuntos, resolviendo los enlaces ahora y respetando `allowed`/`paths`.
   */
  private attachmentQuery(
    match: string,
    limit: number,
    opts: { paths?: ReadonlySet<string>; pathsJson?: string; filter?: { sql: string; args: (string | number)[] }; allowed?: (path: string) => boolean } = {},
  ): SearchHit[] {
    const out: SearchHit[] = [];
    try {
      const rows = this.db
        .prepare(
          `SELECT path AS attachment, snippet(attachment_fts, 1, '«', '»', '…', 14) AS snip, bm25(attachment_fts) AS rank
           FROM attachment_fts WHERE attachment_fts MATCH ? ORDER BY rank LIMIT ?`,
        )
        .all(`text : ${match}`, Math.max(limit * 25, 200)) as { attachment: string; snip: string; rank: number }[];
      const noteStmt = this.db.prepare("SELECT path,title,type FROM notes WHERE path=?");
      const filterStmt = opts.filter?.sql ? this.db.prepare(`SELECT 1 AS x FROM notes n WHERE n.path=? AND (${opts.filter.sql})`) : null;
      for (const r of rows) {
        if (opts.allowed && !opts.allowed(r.attachment)) continue;
        for (const notePath of this.notesLinkingAttachment(r.attachment)) {
          if (opts.paths && !opts.paths.has(notePath)) continue;
          const note = noteStmt.get(notePath) as { path: string; title: string; type: NoteType } | undefined;
          if (!note) continue;
          if (filterStmt && !filterStmt.get(notePath, ...opts.filter!.args)) continue;
          out.push({
            path: note.path, title: note.title, type: note.type,
            snippet: `Adjunto: ${plainMarkdown(r.snip)}`, kind: "content", score: -r.rank,
          });
          if (out.length >= limit) return out;
        }
      }
    } catch { /* sin índice de adjuntos o consulta FTS inválida */ }
    return out;
  }

  /* ---------- operadores (JARV-52): filtros en SQL con parámetros ---------- */

  /** Condiciones SQL sobre `notes n` para los filtros ya analizados; todo valor de la persona va como parámetro. */
  private filterSql(filters: readonly SearchFilter[], paths?: ReadonlySet<string>): { sql: string; args: (string | number)[] } {
    const conditions: string[] = [];
    const args: (string | number)[] = [];
    for (const f of filters) {
      if (f.kind === "tag") {
        conditions.push("n.path IN (SELECT t.path FROM tags t WHERE kioku_norm(t.tag) = ?)");
        args.push(f.value);
      } else if (f.kind === "path") {
        if (f.value.endsWith(".md")) {
          conditions.push("kioku_norm(n.path) = ?");
          args.push(f.value);
        } else {
          const prefix = `${f.value}/`;
          conditions.push("(substr(kioku_norm(n.path), 1, length(?)) = ? OR kioku_norm(n.path) = ?)");
          args.push(prefix, prefix, `${f.value}.md`);
        }
      } else if (f.kind === "type") {
        conditions.push("n.type = ?");
        args.push(f.value);
      } else {
        // Fecha de la nota: `created` del frontmatter si existe; si no, la última modificación local del archivo.
        conditions.push(`kioku_date(json_extract(n.fm_json, '$.created'), n.mtime) ${f.kind === "before" ? "<" : ">="} ?`);
        args.push(f.value);
      }
    }
    if (paths) {
      conditions.push("n.path IN (SELECT value FROM json_each(?))");
      args.push(JSON.stringify([...paths]));
    }
    return { sql: conditions.join(" AND "), args };
  }

  /** Las frases exactas tienen que aparecer seguidas en algún campo indexado (título, cuerpo o etiquetas). */
  private phraseSql(phrases: ParsedSearchQuery["phrases"]): { sql: string; args: string[] } | null {
    if (!phrases.length) return null;
    const expr = phrases.map((p) => `"${p.value.replace(/"/g, '""')}"`).join(" ");
    return {
      sql: "n.path IN (SELECT n2.path FROM notes_fts JOIN notes n2 ON n2.rid = notes_fts.rowid WHERE notes_fts MATCH ?)",
      args: [expr],
    };
  }

  /** Solo operadores (sin texto ni frases): notas que cumplen los filtros, las modificadas más recientemente primero. */
  private filteredList(filters: readonly SearchFilter[], limit: number, paths?: ReadonlySet<string>): SearchHit[] {
    if (limit <= 0) return [];
    const filter = this.filterSql(filters, paths);
    const rows = this.db
      .prepare(`SELECT n.path,n.title,n.type,substr(n.body,1,1000) AS head FROM notes n ${filter.sql ? "WHERE " + filter.sql : ""} ORDER BY n.mtime DESC, n.path LIMIT ?`)
      .all(...filter.args, limit) as { path: string; title: string; type: NoteType; head: string }[];
    return rows.map((r) => {
      const body = plainMarkdown(r.head);
      return {
        path: r.path, title: r.title, type: r.type,
        snippet: body.length > 140 ? body.slice(0, 139).trimEnd() + "…" : body,
        kind: "title" as const, score: 0,
      };
    });
  }

  /** Operadores y/o frases combinados con el mismo ranking de siempre (título difuso, luego FTS5/bm25). */
  private searchStructured(parsed: ParsedSearchQuery, limit: number, paths?: ReadonlySet<string>, attachmentAllowed?: (path: string) => boolean): SearchHit[] {
    if (limit <= 0) return [];
    const hasText = parsed.text.trim().length > 0;
    const hasPhrases = parsed.phrases.length > 0;
    if (!hasText && !hasPhrases) return this.filteredList(parsed.filters, limit, paths);

    const base = this.filterSql(parsed.filters, paths);
    const phraseFilter = this.phraseSql(parsed.phrases);
    const candidateFilter = phraseFilter
      ? { sql: [base.sql, phraseFilter.sql].filter(Boolean).join(" AND "), args: [...base.args, ...phraseFilter.args] }
      : base;

    const joined = [...parsed.phrases.map((p) => p.value), parsed.text].join(" ").trim();
    const qk = normKey(joined);
    const all = parsed.text.match(/[\p{L}\p{N}_]+/gu) ?? [];
    const meaningful = all.filter((t) => t.length > 1 && !NORM_STOPWORDS.has(normKey(t)));
    const out = new Map<string, SearchHit>();

    const useFuzzy = meaningful.length > 0 || hasPhrases;
    const titleHits: { t: { path: string; title: string; type: NoteType; key: string }; s: number }[] = [];
    for (const t of this.titleCandidates(qk, useFuzzy ? "fuzzy" : "contains", undefined, candidateFilter)) {
      const s = useFuzzy ? fuzzyScore(qk, t.key) : t.key.includes(qk) ? 1 : 0;
      if (s > 0) titleHits.push({ t, s });
    }
    const heads = this.titleHeads(titleHits.map((h) => h.t.path));
    for (const { t, s } of titleHits) {
      const body = plainMarkdown(heads.get(t.path) ?? "");
      out.set(t.path, { path: t.path, title: t.title, type: t.type, snippet: body.length > 140 ? body.slice(0, 139).trimEnd() + "…" : body, kind: "title", score: 1000 + s });
    }

    const phraseExprs = parsed.phrases.map((p) => `"${p.value.replace(/"/g, '""')}"`);
    const termExprs = meaningful.map((t) => `"${t}"*`);
    const addFts = (match: string, discount = 0) => {
      for (const h of this.ftsQuery(match, limit, undefined, undefined, base)) {
        if (!out.has(h.path)) out.set(h.path, discount ? { ...h, score: h.score - discount } : h);
      }
      if (out.size < limit) {
        for (const h of this.attachmentQuery(match, limit, { paths, filter: base, allowed: attachmentAllowed })) {
          if (!out.has(h.path)) out.set(h.path, discount ? { ...h, score: h.score - discount } : h);
        }
      }
    };
    if (phraseExprs.length) {
      if (termExprs.length) {
        addFts([...phraseExprs, ...termExprs].join(" "));
        if (meaningful.length > 1 && out.size < limit) addFts(`${phraseExprs.join(" ")} AND (${termExprs.join(" OR ")})`, 1000);
      } else {
        addFts(phraseExprs.join(" "));
      }
    } else if (termExprs.length) {
      addFts(termExprs.join(" "));
      // Si no todas las palabras aparecen («fontanero cocina precio»), se completa con las notas que tienen alguna,
      // por relevancia (bm25 premia las que tienen más), siempre por debajo de las que las tienen todas.
      if (meaningful.length > 1 && out.size < limit) addFts(termExprs.join(" OR "), 1000);
    }
    return [...out.values()].sort((a, b) => b.score - a.score).slice(0, limit);
  }

  /** Búsqueda combinada: coincidencia difusa de título primero, luego texto completo (FTS5/bm25). */
  search(query: string, limit = 20, paths?: ReadonlySet<string>, opts?: { attachmentAllowed?: (path: string) => boolean }): SearchHit[] {
    const parsed = parseSearchQuery(query);
    if (parsed.filters.length || parsed.phrases.length) return this.searchStructured(parsed, limit, paths, opts?.attachmentAllowed);
    return this.searchPlain(parsed.text, limit, paths, opts?.attachmentAllowed);
  }

  /** La búsqueda anterior a JARV-52, intacta: una consulta sin operadores da exactamente el mismo resultado y orden. */
  private searchPlain(query: string, limit = 20, paths?: ReadonlySet<string>, attachmentAllowed?: (path: string) => boolean): SearchHit[] {
    const q = query.trim();
    if (!q) return [];
    const qk = normKey(q);
    const all = q.match(/[\p{L}\p{N}_]+/gu) ?? [];
    // Ni letras sueltas ni palabras vacías: «<b>hola</b>» busca «hola», y «de la» no busca nada.
    const meaningful = all.filter((t) => t.length > 1 && !NORM_STOPWORDS.has(normKey(t)));
    const out = new Map<string, SearchHit>();
    const pathFilter = paths && JSON.stringify([...paths]);

    const titleHits: { t: { path: string; title: string; type: NoteType; key: string }; s: number }[] = [];
    for (const t of this.titleCandidates(qk, meaningful.length ? "fuzzy" : "contains", paths)) {
      // Sin palabras útiles («C++», «de la») solo cuenta el título que lo contiene tal cual.
      const s = meaningful.length ? fuzzyScore(qk, t.key) : t.key.includes(qk) ? 1 : 0;
      if (s > 0) titleHits.push({ t, s });
    }
    const heads = this.titleHeads(titleHits.map((h) => h.t.path));
    for (const { t, s } of titleHits) {
      const body = plainMarkdown(heads.get(t.path) ?? "");
      out.set(t.path, { path: t.path, title: t.title, type: t.type, snippet: body.length > 140 ? body.slice(0, 139).trimEnd() + "…" : body, kind: "title", score: 1000 + s });
    }
    if (!meaningful.length) return [...out.values()].sort((a, b) => b.score - a.score).slice(0, limit);
    const match = meaningful.map((t) => `"${t}"*`).join(" ");
    for (const h of this.ftsQuery(match, limit, undefined, pathFilter)) if (!out.has(h.path)) out.set(h.path, h);
    for (const h of this.attachmentQuery(match, limit, { paths, pathsJson: pathFilter, allowed: attachmentAllowed })) {
      if (!out.has(h.path)) out.set(h.path, h);
    }
    // Si no todas las palabras aparecen («fontanero cocina precio»), se completa con las notas que tienen alguna,
    // por relevancia (bm25 premia las que tienen más), siempre por debajo de las que las tienen todas.
    if (meaningful.length > 1 && out.size < limit) {
      const orMatch = meaningful.map((t) => `"${t}"*`).join(" OR ");
      for (const h of this.ftsQuery(orMatch, limit, undefined, pathFilter)) {
        if (!out.has(h.path)) out.set(h.path, { ...h, score: h.score - 1000 });
      }
      for (const h of this.attachmentQuery(orMatch, limit, { paths, pathsJson: pathFilter, allowed: attachmentAllowed })) {
        if (!out.has(h.path)) out.set(h.path, { ...h, score: h.score - 1000 });
      }
    }
    return [...out.values()].sort((a, b) => b.score - a.score).slice(0, limit);
  }

  /** Carpetas y etiquetas con su recuento (autocompletado del buscador; el servidor filtra por rol). */
  facets(): { folders: { value: string; count: number }[]; tags: { value: string; count: number }[] } {
    const folders = new Map<string, number>();
    const folderRows = this.db.prepare("SELECT path FROM notes").all() as { path: string }[];
    for (const row of folderRows) {
      const parents = row.path.normalize("NFC").split("/").slice(0, -1);
      if (!parents.length) folders.set("", (folders.get("") ?? 0) + 1);
      let folder = "";
      for (const segment of parents) {
        folder = folder ? `${folder}/${segment}` : segment;
        folders.set(folder, (folders.get(folder) ?? 0) + 1);
      }
    }
    const tagPaths = new Map<string, Set<string>>();
    const tagRows = this.db.prepare("SELECT path,tag FROM tags").all() as { path: string; tag: string }[];
    for (const row of tagRows) {
      const value = row.tag.trim().replace(/^#+/, "").trim().normalize("NFC").toLowerCase();
      if (!value) continue;
      if (!tagPaths.has(value)) tagPaths.set(value, new Set());
      tagPaths.get(value)!.add(row.path);
    }
    const sorted = (values: Map<string, number>) =>
      [...values].sort(([a], [b]) => a.localeCompare(b, "es", { numeric: true })).map(([value, count]) => ({ value, count }));
    return {
      folders: sorted(folders),
      tags: sorted(new Map([...tagPaths].map(([tag, paths]) => [tag, paths.size]))),
    };
  }

  /** Grafo de enlaces resueltos. Con `focus`, solo el vecindario (no dirigido) hasta `depth`; si no, los `max` nodos más conectados. */
  graph(opts: { focus?: string; depth?: number; max?: number; types?: readonly NoteType[]; includeIsolated?: boolean; skip?: (path: string) => boolean } = {}): {
    nodes: { path: string; title: string; type: NoteType; degree: number; icon?: string }[];
    edges: [number, number][];
    total: number;
    isolated: number;
    missing?: "note" | "not-in-graph";
  } {
    const all = this.db.prepare("SELECT path,title,type,json_extract(fm_json, '$.icon') AS icon FROM notes").all() as { path: string; title: string; type: NoteType; icon: string | null }[];
    const typeSet = opts.types ? new Set<NoteType>(opts.types) : null;
    const notes = all.filter((n) => (!opts.skip || !opts.skip(n.path)) && (!typeSet || typeSet.has(n.type))); // lo omitido no cuenta ni como nodo, ni como vecino, ni en los totales
    const raw = this.db
      .prepare("SELECT DISTINCT src, dst_path AS dst FROM links WHERE dst_path IS NOT NULL AND src<>dst_path")
      .all() as { src: string; dst: string }[];
    const known = new Map(notes.map((n) => [n.path, n]));
    const adj = new Map<string, Set<string>>();
    const link = (a: string, b: string) => {
      if (!adj.has(a)) adj.set(a, new Set());
      adj.get(a)!.add(b);
    };
    for (const e of raw) if (known.has(e.src) && known.has(e.dst)) { link(e.src, e.dst); link(e.dst, e.src); }
    const degree = (p: string) => adj.get(p)?.size ?? 0;
    const isolated = notes.filter((n) => degree(n.path) === 0).length;
    if (opts.focus && !known.has(opts.focus)) {
      return {
        nodes: [], edges: [], total: notes.length, isolated,
        missing: all.some((n) => n.path === opts.focus) ? "not-in-graph" : "note",
      };
    }
    let keep: Set<string>;
    if (opts.focus && known.has(opts.focus)) {
      keep = new Set([opts.focus]);
      let frontier = [opts.focus];
      for (let d = 0; d < (opts.depth ?? 1); d++) {
        const next: string[] = [];
        for (const p of frontier) for (const q of adj.get(p) ?? []) if (!keep.has(q)) { keep.add(q); next.push(q); }
        frontier = next;
      }
    } else {
      const pool = opts.includeIsolated ? notes : notes.filter((n) => degree(n.path) > 0);
      keep = new Set(
        pool.sort((a, b) => degree(b.path) - degree(a.path)).slice(0, opts.max ?? 400).map((n) => n.path),
      );
    }
    const list = [...keep];
    const idx = new Map(list.map((p, i) => [p, i]));
    const edges: [number, number][] = [];
    for (const e of raw) {
      const a = idx.get(e.src), b = idx.get(e.dst);
      if (a !== undefined && b !== undefined) edges.push([a, b]);
    }
    return {
      nodes: list.map((p) => {
        const row = known.get(p)!;
        return {
          path: p,
          title: row.title,
          type: row.type,
          degree: degree(p),
          ...(typeof row.icon === "string" && row.icon ? { icon: row.icon } : {}),
        };
      }),
      edges, total: notes.length, isolated,
    };
  }

  /** Resuelve un destino de enlace ("Nombre", "Carpeta/Nombre", alias, título) a una ruta. */
  resolve(target: string): string | null {
    const key = normKey(target.replace(/\.md$/i, ""));
    const r = this.db
      .prepare("SELECT path FROM names WHERE key=? ORDER BY rank, length(path), path LIMIT 1")
      .get(key) as { path: string } | undefined;
    return r?.path ?? null;
  }

  /** Sugerencias de [[enlace]] por título/alias/nombre. */
  suggestLinks(query: string, limit = 8): { path: string; title: string; type: NoteType }[] {
    const qk = normKey(query);
    return this.titleCandidates(qk, "fuzzy")
      .map((t) => ({ t, s: qk ? fuzzyScore(qk, t.key) : 1 }))
      .filter((x) => x.s > 0)
      .sort((a, b) => b.s - a.s || a.t.title.localeCompare(b.t.title))
      .slice(0, limit)
      .map((x) => ({ path: x.t.path, title: x.t.title, type: x.t.type }));
  }
}

/** 0 = sin coincidencia. Mayor = mejor. */
export function fuzzyScore(q: string, target: string): number {
  if (!q) return 0;
  if (target === q) return 100;
  if (target.startsWith(q)) return 80 - Math.min(20, target.length - q.length);
  if (target.split(" ").some((w) => w.startsWith(q))) return 60;
  if (target.includes(q)) return 50;
  if (q.length < 3) return 0;
  // subsecuencia con penalización por huecos
  let ti = 0, gaps = 0, last = -1;
  for (const ch of q) {
    const idx = target.indexOf(ch, ti);
    if (idx < 0) return 0;
    if (last >= 0) gaps += idx - last - 1;
    last = idx;
    ti = idx + 1;
  }
  const s = 30 - gaps;
  return s > 5 ? s : 0;
}

function contextLine(body: string, keys: Set<string>): string {
  for (const line of body.split("\n")) {
    if (!line.includes("[[")) {
      continue;
    }
    for (const m of line.matchAll(/\[\[([^\]|#]*)/g)) {
      if (keys.has(normKey(m[1]))) return line.trim().slice(0, 200);
    }
  }
  // sin enlace (mención sin enlazar): primera línea que contenga la clave
  for (const line of body.split("\n")) {
    const nk = normKey(line);
    for (const k of keys) if (k && nk.includes(k)) return line.trim().slice(0, 200);
  }
  return "";
}
