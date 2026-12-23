// Historial de versiones por nota (D-31). Vive solo en `.kioku/history/`: es prescindible y nunca guarda la única copia
// de nada. Los blobs se comprimen con gzip, direccionados por SHA-256 y sin duplicar; el linaje sobrevive a mover,
// renombrar, borrar (papelera) y restaurar. El procesado es síncrono y por turnos cortos para poder vaciar la cola al
// cerrar (con tope de tiempo) sin bloquear el proceso; cualquier fallo del historial se traga.
import { createHash, randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { gzipSync, gunzipSync } from "node:zlib";
import { isExcludedPath, parseAssistantConfig } from "../assistant/policy.ts";
import { localDate } from "./dates.ts";
import { hashText, type Vault } from "./vault.ts";

export const HISTORY_DEFAULT_LIMIT = 200 * 1024 * 1024;
const MINUTE = 60_000;
const FIVE_MIN = 5 * MINUTE;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const WEEK = 7 * DAY;
const LARGE_REDUCTION_KEEP_MS = 30 * DAY;
const COMPACT_MIN = 1000; // límite mínimo razonable (1 KB) para pruebas internas
const CLOSE_BUDGET_MS = 2000; // tope al vaciar la cola en close()
const SLICE_MS = 6; // trabajo máximo seguido antes de ceder el turno
const RETRY_MS = 500;
const SCHEDULE_MS = 30; // procesar después de que el guardado haya respondido
const BUSY_RETRY_MS = 25;
const HISTORY_CORRUPT_NAME = "history.db.corrupto";

export interface HistoryVersion {
  id: number;
  ts: string;
  tsMs: number;
  hash: string;
  size: number;
  kind: string;
  /** Ruta que tenía la nota cuando se escribió esta versión (para privacidad del móvil). */
  path: string;
  /** Era carpeta privada para el móvil en ese momento. */
  private: boolean;
}

export interface HistorySettings {
  enabled: boolean;
  usedBytes: number;
  limitBytes: number;
  versions: number;
  notes: number;
  /** Si la base estaba dañada y se reinició: cuándo se apartó la corrupta y se creó otra. */
  restartedAt?: string;
}

export interface HistoryReadOptions {
  mobile?: boolean;
  exclude?: string[];
}

/** Un cambio detectado por el índice (escrutinio del vigilante o repaso). */
export interface ExternalChange {
  kind: "added" | "updated" | "removed";
  path: string;
  before: string | null;
  after: string | null;
  beforeMtimeMs?: number | null;
}

type Event =
  | { type: "write"; path: string; before: string | null; after: string; kind?: string; ts: number; beforeMtimeMs: number | null }
  | { type: "move"; from: string; to: string; ts: number }
  | { type: "trash"; path: string; entry: string; ts: number }
  | { type: "restore"; path: string; entry: string; ts: number }
  | { type: "purge"; entries: string[] }
  | { type: "clear" }
  | { type: "external"; changes: ExternalChange[]; ts: number };

const DDL = `
PRAGMA busy_timeout = 5000;
CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS notes(
  path TEXT PRIMARY KEY, lineage TEXT NOT NULL, uid TEXT, updated INTEGER NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS notes_uid ON notes(uid);
CREATE TABLE IF NOT EXISTS versions(
  seq INTEGER PRIMARY KEY AUTOINCREMENT, lineage TEXT NOT NULL, ts INTEGER NOT NULL, hash TEXT NOT NULL,
  vhash TEXT NOT NULL DEFAULT '', size INTEGER NOT NULL, gz_size INTEGER NOT NULL, path TEXT NOT NULL,
  private INTEGER NOT NULL DEFAULT 0, kind TEXT NOT NULL DEFAULT 'save', keep_until INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS versions_order ON versions(lineage, ts, seq);
CREATE INDEX IF NOT EXISTS versions_hash ON versions(hash);
CREATE INDEX IF NOT EXISTS versions_vhash ON versions(vhash);
CREATE TABLE IF NOT EXISTS blobs(hash TEXT PRIMARY KEY, size INTEGER NOT NULL, gz_size INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS trashed(entry TEXT PRIMARY KEY, path TEXT NOT NULL, lineage TEXT NOT NULL, uid TEXT);
`;

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
const nowMs = () => performance.now();

/** Identidad de la nota en el frontmatter (`id`), sin analizar el cuerpo entero. */
function uidOf(text: string): string | null {
  const fm = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text)?.[1] ?? "";
  const m = /^\s*id:\s*([^\s#]+)\s*$/m.exec(fm);
  return m ? m[1]!.replace(/^["']|["']$/g, "") : null;
}

/** ¿Vaciar una nota grande? texto anterior >= 200 caracteres y el nuevo queda en la mitad o menos. */
export function isLargeReduction(before: string, after: string): boolean {
  return before.length >= 200 && after.length <= before.length / 2;
}

function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function isCorruptionError(e: unknown): boolean {
  const any = e as { errcode?: number; code?: string | number; message?: string } | null;
  const code = typeof any?.errcode === "number" ? any.errcode : typeof any?.code === "number" ? any.code : null;
  if (code === 11 || code === 26) return true; // SQLITE_CORRUPT / SQLITE_NOTADB
  return /not a database|malformed|corrupt|enotadb|sqlite_corrupt/i.test(`${any?.message ?? ""} ${any?.code ?? ""} ${String(e)}`);
}

function isBusyError(e: unknown): boolean {
  const any = e as { errcode?: number; code?: string | number; message?: string } | null;
  const code = typeof any?.errcode === "number" ? any.errcode : typeof any?.code === "number" ? any.code : null;
  if (code === 5 || code === 6) return true; // SQLITE_BUSY / SQLITE_LOCKED
  return /database is locked|database table is locked|sqlite_busy|sqlite_locked/i.test(`${any?.message ?? ""} ${String(e)}`);
}

export class HistoryStore {
  readonly dir: string;
  private readonly vault: Vault;
  private readonly now: () => Date;
  private db: DatabaseSync | null = null;
  private enabled = false;
  private closed = false;
  private pending: Event[] = [];
  private scheduleHandle: NodeJS.Timeout | null = null;
  private scheduled = false;
  private retryTimer: NodeJS.Timeout | null = null;
  private bgTimer: NodeJS.Timeout | null = null;
  private bgActive = false;
  private bgQueue: string[] | null = null;
  /** Contenidos que ya no usa ninguna versión: su fila sigue en `blobs` hasta borrar el archivo, así un corte no deja restos. */
  private readonly orphans = new Set<string>();
  private orphanTimer: NodeJS.Timeout | null = null;
  private orphansSeeded = false;
  private readonly blobsDir: string;
  private readonly dbPath: string;
  private uncheckedBytes = 0;
  private eventsSinceCheck = 0;
  private readonly blobDirsReady = new Set<string>();
  private unavailableReason = "";

  constructor(vault: Vault, opts: { now?: () => Date } = {}) {
    this.vault = vault;
    this.now = opts.now ?? (() => new Date());
    this.dir = path.join(vault.root, ".kioku", "history");
    this.blobsDir = path.join(this.dir, "blobs");
    this.dbPath = path.join(this.dir, "history.db");
    this.open();
  }

  /* ---------------- apertura, WAL y recuperación de base dañada ---------------- */

  private connect(file: string): DatabaseSync {
    const db = new DatabaseSync(file);
    try {
      db.exec("PRAGMA busy_timeout = 5000; PRAGMA page_size = 1024;");
      try {
        db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;");
      } catch (e) {
        if (isCorruptionError(e)) throw e;
        // Algunas carpetas gestionadas por iCloud no admiten WAL: se usa el diario clásico, sin tocar la integridad.
        try { db.exec("PRAGMA journal_mode = DELETE; PRAGMA synchronous = NORMAL;"); } catch { /* seguir: DDL dirá si está dañada */ }
      }
      db.exec(DDL);
      const cols = db.prepare("PRAGMA table_info(versions)").all() as { name: string }[];
      if (!cols.some((c) => c.name === "keep_until")) db.exec("ALTER TABLE versions ADD COLUMN keep_until INTEGER NOT NULL DEFAULT 0");
      try {
        for (const f of [file, `${file}-wal`, `${file}-shm`]) if (existsSync(f)) chmodSync(f, 0o600);
      } catch { /* sistemas sin permisos POSIX */ }
      // Los eventos se procesan fuera del guardado; un bloqueo breve se reintenta, nunca frena al guardado.
      try { db.exec("PRAGMA busy_timeout = 100;"); } catch { /* ignorar */ }
      return db;
    } catch (e) {
      try { db.close(); } catch { /* ignorar */ }
      throw e;
    }
  }

  private ensureDirs(): void {
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    mkdirSync(this.blobsDir, { recursive: true, mode: 0o700 });
    try { chmodSync(this.dir, 0o700); chmodSync(this.blobsDir, 0o700); } catch { /* sistemas sin permisos POSIX */ }
  }

  private open(): void {
    try {
      this.ensureDirs();
    } catch (e) {
      this.failToOpen(e, false);
      return;
    }
    try {
      this.db = this.connect(this.dbPath);
      this.enabled = true;
      this.unavailableReason = "";
      return;
    } catch (e) {
      if (isCorruptionError(e)) {
        this.quarantineAndRecreate();
        return;
      }
      this.failToOpen(e, false);
    }
  }

  private failToOpen(e: unknown, corrupted: boolean): void {
    this.db = null;
    this.enabled = false;
    this.unavailableReason = errorText(e);
    if (!this.closed) this.scheduleRetry();
    if (!corrupted) {
      // No se aparta nada: permisos, bloqueo o disco son fallos transitorios que se reintentan más tarde.
    }
  }

  /** Aparta una única vez la base corrupta (nombre fijo, sin acumular), crea otra y anota cuándo se reinició. */
  private quarantineAndRecreate(): void {
    try { this.db?.close(); } catch { /* ignorar */ }
    this.db = null;
    try {
      const corrupt = path.join(this.dir, HISTORY_CORRUPT_NAME);
      rmSync(corrupt, { force: true });
      if (existsSync(this.dbPath)) renameSync(this.dbPath, corrupt);
      for (const suffix of ["-wal", "-shm", "-journal"]) rmSync(`${this.dbPath}${suffix}`, { force: true });
      // Los blobs de la base perdida ya no tienen dueño; se limpian para no ocupar espacio sin referencia.
      try {
        for (const entry of readdirSync(this.blobsDir)) rmSync(path.join(this.blobsDir, entry), { recursive: true, force: true });
        this.blobDirsReady.clear();
      } catch { /* ignorar */ }
      const db = this.connect(this.dbPath);
      this.db = db;
      this.enabled = true;
      this.unavailableReason = "";
      const iso = this.now().toISOString();
      try { db.prepare("INSERT OR REPLACE INTO meta(key,value) VALUES('corrupted_reset_at',?)").run(iso); } catch { /* ignorar */ }
      try { chmodSync(this.dbPath, 0o600); } catch { /* ignorar */ }
      if (this.pending.length) this.schedule();
    } catch (e) {
      this.failToOpen(e, true);
    }
  }

  private retryOpenNow(): void {
    if (this.closed || this.enabled || this.db) return;
    try {
      this.ensureDirs();
      const db = this.connect(this.dbPath);
      this.db = db;
      this.enabled = true;
      this.unavailableReason = "";
      if (this.pending.length) this.schedule();
    } catch (e) {
      if (isCorruptionError(e)) this.quarantineAndRecreate();
      else this.failToOpen(e, false);
    }
  }

  private scheduleRetry(): void {
    if (this.closed || this.retryTimer || this.enabled) return;
    this.retryTimer = setTimeout(() => { this.retryTimer = null; this.retryOpenNow(); }, RETRY_MS);
    this.retryTimer.unref?.();
  }

  /* ---------------- ganchos de la puerta de escritura ---------------- */

  /** Texto anterior/nuevo y fecha real del anterior de una escritura ya realizada. No lanza nunca. */
  onWrite(rel: string, before: string | null, after: string, kind?: string, beforeMtimeMs?: number | null): void {
    this.pushEvent({ type: "write", path: rel, before, after, ...(kind ? { kind } : {}), ts: this.now().getTime(), beforeMtimeMs: beforeMtimeMs ?? null });
  }

  onMove(from: string, to: string): void {
    if (from !== to) this.pushEvent({ type: "move", from, to, ts: this.now().getTime() });
  }

  onTrash(pathRel: string, entry: string): void {
    this.pushEvent({ type: "trash", path: pathRel, entry, ts: this.now().getTime() });
  }

  onRestore(pathRel: string, entry: string): void {
    this.pushEvent({ type: "restore", path: pathRel, entry, ts: this.now().getTime() });
  }

  onPurge(entries: string[]): void {
    if (entries.length) this.pushEvent({ type: "purge", entries });
  }

  onEmptyTrash(entries: string[]): void {
    if (entries.length) this.pushEvent({ type: "purge", entries });
  }

  onClear(): void {
    this.pushEvent({ type: "clear" });
  }

  onExternal(changes: ExternalChange[]): void {
    // Una cola de eventos pequeños: miles de cambios de golpe (sincronizador, git) no ocupan el proceso de un tirón.
    // Las desapariciones van juntas y primero, para que un alta con el mismo id o contenido recupere su linaje.
    const ts = this.now().getTime();
    const removed = changes.filter((c) => c.kind === "removed");
    if (removed.length) this.pushEvent({ type: "external", changes: removed.map((c) => ({ ...c, before: null })), ts });
    for (const c of changes) if (c.kind !== "removed") this.pushEvent({ type: "external", changes: [c], ts });
  }

  private pushEvent(ev: Event): void {
    if (this.closed) return;
    this.pending.push(ev);
    if (this.pending.length > 100_000) this.pending.splice(0, this.pending.length - 100_000);
    if (!this.enabled) { this.scheduleRetry(); return; }
    this.schedule();
  }

  private schedule(delay = SCHEDULE_MS): void {
    if (this.closed || this.scheduled || !this.enabled || !this.db) return;
    this.scheduled = true;
    this.scheduleHandle = setTimeout(() => {
      this.scheduleHandle = null;
      this.scheduled = false;
      if (this.closed) return;
      this.drainSlice();
    }, delay);
    this.scheduleHandle.unref?.();
  }

  private drainSlice(): void {
    if (!this.db) return;
    const start = nowMs();
    while (this.pending.length && nowMs() - start < SLICE_MS) {
      const ev = this.pending.shift()!;
      if (!this.processOne(ev)) {
        this.schedule(BUSY_RETRY_MS);
        return;
      }
    }
    if (this.pending.length) this.schedule();
    else this.scheduleBackgroundCompact();
  }

  /** Espera a que se terminen las tareas pendientes (pruebas, lecturas y restauraciones) y deja el límite al día. */
  async idle(): Promise<void> {
    if (this.closed) return;
    if (!this.enabled) this.retryOpenNow();
    while (this.enabled && this.db && this.pending.length) {
      const start = nowMs();
      while (this.pending.length && nowMs() - start < SLICE_MS) {
        const ev = this.pending.shift()!;
        if (!this.processOne(ev)) { await new Promise<void>((resolve) => setTimeout(resolve, BUSY_RETRY_MS)); break; }
      }
      if (this.pending.length && nowMs() - start < SLICE_MS) continue;
      if (this.pending.length) await new Promise<void>((resolve) => setImmediate(resolve));
    }
    if (this.enabled && this.db) {
      this.pruneIfNeeded();
      while (!this.closed && !this.cleanOrphans(SLICE_MS)) await new Promise<void>((resolve) => setImmediate(resolve));
      this.scheduleBackgroundCompact();
    }
  }

  /** Termina lo pendiente antes de cerrar; con un tope de tiempo razonable para un apagado. */
  close(budgetMs = CLOSE_BUDGET_MS): void {
    if (this.closed) return;
    this.closed = true;
    if (this.scheduleHandle) { clearTimeout(this.scheduleHandle); this.scheduleHandle = null; }
    this.scheduled = false;
    if (this.bgTimer) { clearTimeout(this.bgTimer); this.bgTimer = null; }
    if (this.retryTimer) { clearTimeout(this.retryTimer); this.retryTimer = null; }
    if (this.orphanTimer) { clearTimeout(this.orphanTimer); this.orphanTimer = null; }
    this.bgActive = false;
    this.bgQueue = null;
    const db = this.db;
    if (db) {
      const start = nowMs();
      while (this.pending.length && nowMs() - start < budgetMs) {
        const ev = this.pending.shift()!;
        if (!this.processOne(ev)) break;
      }
      this.cleanOrphans(Math.max(0, budgetMs - (nowMs() - start)));
      try { db.exec("PRAGMA wal_checkpoint(TRUNCATE);"); } catch { /* ignorar */ }
      try { db.close(); } catch { /* ignorar */ }
    }
    this.db = null;
    this.enabled = false;
  }

  /* ---------------- procesamiento en serie (síncrono, por turnos cortos) ---------------- */

  private processOne(ev: Event): boolean {
    const db = this.db;
    if (!db) return false;
    try {
      if (ev.type === "write") this.processWrite(ev);
      else if (ev.type === "external") this.processExternal(ev.changes, ev.ts);
      else if (ev.type === "move") this.mappingMove(ev.from, ev.to, ev.ts);
      else if (ev.type === "trash") this.mappingTrash(ev.path, ev.entry);
      else if (ev.type === "restore") this.mappingRestore(ev.path, ev.entry, ev.ts);
      else if (ev.type === "purge") this.dropTrashed(ev.entries);
      else if (ev.type === "clear") this.clearNow();
      return true;
    } catch (e) {
      if (isBusyError(e)) {
        // Base bloqueada por otro proceso: no es corrupción; el evento vuelve a la cola para reintentarlo.
        if (!this.closed) this.pending.unshift(ev);
        return false;
      }
      if (isCorruptionError(e) && !this.closed) {
        // La base se dañó en marcha: se aparta una vez, se crea otra y se reintenta este mismo evento.
        this.quarantineAndRecreate();
        if (this.db) {
          try {
            if (ev.type === "write") this.processWrite(ev);
            else if (ev.type === "external") this.processExternal(ev.changes, ev.ts);
            else if (ev.type === "move") this.mappingMove(ev.from, ev.to, ev.ts);
            else if (ev.type === "trash") this.mappingTrash(ev.path, ev.entry);
            else if (ev.type === "restore") this.mappingRestore(ev.path, ev.entry, ev.ts);
            else if (ev.type === "purge") this.dropTrashed(ev.entries);
            else if (ev.type === "clear") this.clearNow();
            return true;
          } catch { /* un fallo del historial no propaga */ }
        }
      }
      // Un error puntual del historial (permisos, disco, bloqueo) no se propaga ni rompe la cadena.
      return true;
    }
  }

  private exclusions(): string[] | null {
    try {
      const raw = readFileSync(path.join(this.vault.root, ".kioku", "mobile.json"), "utf8");
      return parseAssistantConfig(raw).exclude;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
      return null; // configuración ilegible: fallar cerrado (marcar privado)
    }
  }

  private isPrivateAt(pathRel: string, exclude: string[] | null): number {
    return exclude === null || isExcludedPath(pathRel, exclude) ? 1 : 0;
  }

  /** Linaje activo para `pathRel`; si no hay, lo crea (o recupera uno inactivo con el mismo `id`). */
  private ensureLineage(pathRel: string, text: string, opts: { allowAdoptUid?: boolean; adoptHash?: boolean; sameFile?: boolean; ts?: number } = {}): { lineage: string; created: boolean } {
    const db = this.db!;
    const uid = uidOf(text);
    const row = db.prepare("SELECT lineage, uid, active FROM notes WHERE path=?").get(pathRel) as { lineage: string; uid: string | null; active: number } | undefined;
    const now = opts.ts ?? this.now().getTime();
    if (row && row.active === 1) {
      // Mismo id o id añadido/quitado: sigue siendo la misma nota. Dos ids distintos = otra nota en la misma ruta.
      if (row.uid && uid && row.uid !== uid) return this.createLineage(pathRel, uid, now);
      if (uid && uid !== row.uid) db.prepare("UPDATE notes SET uid=?, updated=? WHERE path=?").run(uid, now, pathRel);
      else db.prepare("UPDATE notes SET updated=? WHERE path=?").run(now, pathRel);
      return { lineage: row.lineage, created: false };
    }
    // `sameFile`: Kioku acaba de sobrescribir ese mismo archivo (p. ej. una nota oculta del índice por la carpeta de plantillas).
    if (row && row.active === 0 && ((uid && row.uid && uid === row.uid) || (opts.sameFile && !(uid && row.uid)))) {
      db.prepare("UPDATE notes SET active=1, updated=? WHERE path=?").run(now, pathRel);
      return { lineage: row.lineage, created: false };
    }
    if (opts.allowAdoptUid !== false && uid) {
      const other = db.prepare("SELECT lineage FROM notes WHERE uid=? AND active=0 AND path<>? ORDER BY updated DESC LIMIT 1").get(uid, pathRel) as { lineage: string } | undefined;
      if (other) {
        db.prepare("DELETE FROM notes WHERE path=?").run(pathRel);
        db.prepare("INSERT INTO notes(path,lineage,uid,updated,active) VALUES(?,?,?,?,1)").run(pathRel, other.lineage, uid, now);
        return { lineage: other.lineage, created: false };
      }
    }
    // Mover fuera de Kioku sin `id`: si el contenido es exactamente la última versión de un linaje que desapareció, es la misma nota.
    if (opts.adoptHash) {
      try {
        const hash = sha256(text);
        const matches = db.prepare(`
          SELECT n.path, n.lineage, n.uid FROM notes n WHERE n.active=0 AND
          (SELECT v.hash FROM versions v WHERE v.lineage=n.lineage ORDER BY v.ts DESC, v.seq DESC LIMIT 1) = ?
        `).all(hash) as { path: string; lineage: string; uid: string | null }[];
        if (matches.length === 1) {
          const only = matches[0]!;
          db.prepare("DELETE FROM notes WHERE path=?").run(only.path);
          db.prepare("DELETE FROM notes WHERE path=?").run(pathRel);
          db.prepare("INSERT INTO notes(path,lineage,uid,updated,active) VALUES(?,?,?,?,1)").run(pathRel, only.lineage, only.uid ?? uid, now);
          return { lineage: only.lineage, created: false };
        }
      } catch { /* sin adopción por contenido */ }
    }
    return this.createLineage(pathRel, uid, now);
  }

  private createLineage(pathRel: string, uid: string | null, now: number): { lineage: string; created: true } {
    const db = this.db!;
    const lineage = randomBytes(8).toString("hex");
    db.prepare("INSERT OR REPLACE INTO notes(path,lineage,uid,updated,active) VALUES(?,?,?,?,1)").run(pathRel, lineage, uid, now);
    return { lineage, created: true };
  }

  private processWrite(ev: Extract<Event, { type: "write" }>): void {
    if (!this.db) return;
    if (ev.before === ev.after) {
      if (ev.before === null) {
        const { lineage, created } = this.ensureLineage(ev.path, ev.after, { ts: ev.ts });
        if (created) {
          const exclude = this.exclusions();
          this.recordPair(lineage, ev.path, null, ev.after, "create", ev.kind ?? "create", ev.ts, null, exclude);
        }
      }
      return;
    }
    const { lineage, created } = this.ensureLineage(ev.path, ev.after, { ts: ev.ts, sameFile: ev.before !== null });
    const exclude = this.exclusions();
    const kindAfter = ev.kind ?? (created && ev.before === null ? "create" : "save");
    this.recordPair(lineage, ev.path, ev.before, ev.after, "save", kindAfter, ev.ts, ev.beforeMtimeMs ?? null, exclude);
    this.compactLineage(lineage, ev.ts);
    this.maybePrune();
  }

  private processExternal(changes: ExternalChange[], ts: number): void {
    const db = this.db;
    if (!db) return;
    const exclude = this.exclusions();
    // Primero las desapariciones: el linaje queda inactivo para que un alta con el mismo id o contenido pueda recuperarlo.
    for (const c of changes) {
      if (c.kind !== "removed") continue;
      db.prepare("UPDATE notes SET active=0, updated=? WHERE path=? AND active=1").run(ts, c.path);
    }
    for (const c of changes) {
      if (c.kind === "removed" || c.after === null) continue;
      const before = c.kind === "updated" ? c.before : null;
      if (c.kind === "updated" && before !== null && before === c.after) continue;
      const { lineage, created } = this.ensureLineage(c.path, c.after, { ts, adoptHash: true });
      const kindAfter = created && before === null ? "create" : "external";
      this.recordPair(lineage, c.path, before, c.after, "external", kindAfter, ts, c.beforeMtimeMs ?? null, exclude);
      this.compactLineage(lineage, ts);
    }
    this.maybePrune();
  }

  /**
   * Registra un cambio A→B. A lleva la fecha real en que se escribió su archivo (mtime anterior o del índice),
   * acotada para quedar siempre después de la última versión del linaje y antes de la nueva. Si B es una reducción
   * grande, A se conserva 30 días. Deduplica por contenido y protege el último estado.
   */
  private recordPair(
    lineage: string,
    pathRel: string,
    before: string | null,
    after: string,
    kindBefore: string,
    kindAfter: string,
    eventTs: number,
    beforeMtimeMs: number | null,
    exclude: string[] | null,
  ): void {
    const db = this.db!;
    const latest = db.prepare("SELECT seq, hash, ts, keep_until FROM versions WHERE lineage=? ORDER BY ts DESC, seq DESC LIMIT 1").get(lineage) as
      | { seq: number; hash: string; ts: number; keep_until: number }
      | undefined;
    const beforeHash = before !== null ? sha256(before) : null;
    const needBefore = before !== null && beforeHash !== latest?.hash;
    let newTs = eventTs;
    if (latest) {
      const minNew = latest.ts + (needBefore ? 2 : 1);
      if (newTs < minNew) newTs = minNew;
    }
    const protectUntil = before !== null && isLargeReduction(before, after) ? eventTs + LARGE_REDUCTION_KEEP_MS : 0;
    if (before !== null) {
      if (needBefore) {
        let prevTs = beforeMtimeMs !== null && Number.isFinite(beforeMtimeMs) && beforeMtimeMs > 0 ? Math.floor(beforeMtimeMs) : newTs - 1;
        if (latest) prevTs = Math.max(prevTs, latest.ts + 1);
        prevTs = Math.min(prevTs, newTs - 1);
        this.recordContent(lineage, pathRel, before, kindBefore, prevTs, exclude, protectUntil);
      } else if (protectUntil) {
        this.recordContent(lineage, pathRel, before, kindBefore, latest?.ts ?? eventTs - 1, exclude, protectUntil);
      }
    }
    this.recordContent(lineage, pathRel, after, kindAfter, newTs, exclude, 0);
  }

  private mappingMove(from: string, to: string, ts: number): void {
    if (!this.db) return;
    const db = this.db!;
    const row = db.prepare("SELECT lineage, uid FROM notes WHERE path=? AND active=1").get(from) as { lineage: string; uid: string | null } | undefined;
    if (!row) return;
    const target = db.prepare("SELECT lineage FROM notes WHERE path=?").get(to) as { lineage: string } | undefined;
    if (target && target.lineage !== row.lineage) db.prepare("DELETE FROM notes WHERE path=?").run(to);
    db.prepare("DELETE FROM notes WHERE path=?").run(from);
    db.prepare("INSERT INTO notes(path,lineage,uid,updated,active) VALUES(?,?,?,?,1)").run(to, row.lineage, row.uid, ts);
  }

  private mappingTrash(pathRel: string, entry: string): void {
    if (!this.db) return;
    const db = this.db!;
    const row = db.prepare("SELECT lineage, uid, active FROM notes WHERE path=?").get(pathRel) as { lineage: string; uid: string | null; active: number } | undefined;
    if (!row || row.active !== 1) return;
    db.prepare("INSERT OR REPLACE INTO trashed(entry,path,lineage,uid) VALUES(?,?,?,?)").run(entry, pathRel, row.lineage, row.uid);
    db.prepare("DELETE FROM notes WHERE path=?").run(pathRel);
  }

  private mappingRestore(pathRel: string, entry: string, ts: number): void {
    if (!this.db) return;
    const db = this.db!;
    const tr = db.prepare("SELECT lineage, uid FROM trashed WHERE entry=?").get(entry) as { lineage: string; uid: string | null } | undefined;
    if (!tr) return; // historial no tenía esta nota: la primera escritura posterior la registrará
    db.prepare("DELETE FROM notes WHERE path=?").run(pathRel);
    db.prepare("INSERT INTO notes(path,lineage,uid,updated,active) VALUES(?,?,?,?,1)").run(pathRel, tr.lineage, tr.uid, ts);
    db.prepare("DELETE FROM trashed WHERE entry=?").run(entry);
  }

  private dropTrashed(entries: string[]): void {
    const db = this.db;
    if (!db) return;
    const lineages: string[] = [];
    const hashes: string[] = [];
    for (const entry of entries) {
      const row = db.prepare("SELECT lineage FROM trashed WHERE entry=?").get(entry) as { lineage: string } | undefined;
      if (row) lineages.push(row.lineage);
      db.prepare("DELETE FROM trashed WHERE entry=?").run(entry);
    }
    if (!lineages.length) return;
    const hashesStmt = db.prepare("SELECT DISTINCT hash FROM versions WHERE lineage=?");
    for (const l of lineages) for (const h of hashesStmt.all(l) as { hash: string }[]) hashes.push(h.hash);
    const del = db.prepare("DELETE FROM versions WHERE lineage=?");
    for (const l of lineages) del.run(l);
    db.prepare("DELETE FROM notes WHERE lineage IN (SELECT value FROM json_each(?))").run(JSON.stringify(lineages));
    this.dropBlobCandidates(hashes);
    this.pruneIfNeeded();
  }

  private recordContent(lineage: string, pathRel: string, text: string, kind: string, ts: number, exclude: string[] | null, keepUntil: number): number | null {
    const db = this.db!;
    const hash = sha256(text);
    const latest = db.prepare("SELECT seq, hash, keep_until FROM versions WHERE lineage=? ORDER BY ts DESC, seq DESC LIMIT 1").get(lineage) as
      | { seq: number; hash: string; keep_until: number }
      | undefined;
    if (latest && latest.hash === hash) {
      if (keepUntil > latest.keep_until) db.prepare("UPDATE versions SET keep_until=? WHERE seq=?").run(keepUntil, latest.seq);
      return latest.seq;
    }
    const blob = this.ensureBlob(hash, text);
    if (!blob) return null;
    if (blob.fresh) this.uncheckedBytes += blob.gzSize;
    const isPrivate = this.isPrivateAt(pathRel, exclude);
    const info = db
      .prepare("INSERT INTO versions(lineage,ts,hash,vhash,size,gz_size,path,private,kind,keep_until) VALUES(?,?,?,?,?,?,?,?,?,?)")
      .run(lineage, ts, hash, hashText(text), blob.size, blob.gzSize, pathRel, isPrivate, kind, keepUntil);
    return Number(info.lastInsertRowid);
  }

  private blobPath(hash: string): string {
    return path.join(this.blobsDir, hash.slice(0, 2), `${hash}.gz`);
  }

  private ensureBlob(hash: string, text: string): { size: number; gzSize: number; fresh: boolean } | null {
    const db = this.db;
    if (!db) return null;
    const file = this.blobPath(hash);
    let known: { size: number; gz_size: number } | undefined;
    try { known = db.prepare("SELECT size, gz_size FROM blobs WHERE hash=?").get(hash) as { size: number; gz_size: number } | undefined; } catch { known = undefined; }
    if (known && existsSync(file)) return { size: known.size, gzSize: known.gz_size, fresh: false };
    try {
      const raw = Buffer.from(text, "utf8");
      const packed = gzipSync(raw);
      const dir = path.dirname(file);
      if (!this.blobDirsReady.has(dir)) {
        mkdirSync(dir, { recursive: true, mode: 0o700 });
        this.blobDirsReady.add(dir);
      }
      const tmp = `${file}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
      writeFileSync(tmp, packed, { mode: 0o600 });
      renameSync(tmp, file);
      try { chmodSync(file, 0o600); } catch { /* ignorar */ }
      db.prepare("INSERT OR REPLACE INTO blobs(hash,size,gz_size) VALUES(?,?,?)").run(hash, raw.length, packed.length);
      return { size: raw.length, gzSize: packed.length, fresh: !known };
    } catch {
      return null;
    }
  }

  /* ---------------- compactación y límite ---------------- */

  private compactLineage(lineage: string, now: number): void {
    const db = this.db;
    if (!db) return;
    const rows = db.prepare("SELECT seq, ts, hash, keep_until FROM versions WHERE lineage=? ORDER BY ts DESC, seq DESC").all(lineage) as
      { seq: number; ts: number; hash: string; keep_until: number }[];
    if (rows.length <= 1) return;
    const dropped = this.dropVersions(rows, now);
    if (dropped.length) this.dropBlobCandidates(dropped);
  }

  /** La primera de cada tramo (la más reciente del tramo) se conserva; la última versión siempre. */
  private dropVersions(rows: { seq: number; ts: number; hash: string; keep_until: number }[], now: number): string[] {
    const db = this.db;
    if (!db || rows.length <= 1) return [];
    const keep = new Set<number>();
    const buckets = new Set<string>();
    rows.forEach((v, index) => {
      const age = Math.max(0, now - v.ts);
      const bucket = age < FIVE_MIN ? null
        : age < HOUR ? `m:${Math.floor(v.ts / MINUTE)}`
        : age < DAY ? `h:${Math.floor(v.ts / HOUR)}`
        : age < 30 * DAY ? `d:${localDate(new Date(v.ts))}`
        : `w:${Math.floor(v.ts / WEEK)}`;
      const firstInBucket = bucket === null || !buckets.has(bucket);
      if (bucket !== null) buckets.add(bucket);
      if (index === 0 || v.keep_until > now || firstInBucket) keep.add(v.seq);
    });
    const drop = rows.filter((v) => !keep.has(v.seq));
    if (!drop.length) return [];
    const del = db.prepare("DELETE FROM versions WHERE seq=?");
    db.exec("BEGIN");
    try {
      for (const v of drop) del.run(v.seq);
      db.exec("COMMIT");
    } catch {
      try { db.exec("ROLLBACK"); } catch { /* ignorar */ }
      return [];
    }
    return [...new Set(drop.map((v) => v.hash))];
  }

  /** Compacta el resto de linajes en segundo plano, por lotes cortos y cediendo el turno. */
  private scheduleBackgroundCompact(): void {
    if (this.closed || !this.enabled || !this.db || this.bgTimer || this.bgActive) return;
    this.bgTimer = setTimeout(() => { this.bgTimer = null; this.startBackgroundCompact(); }, 15);
    this.bgTimer.unref?.();
  }

  private startBackgroundCompact(): void {
    if (this.closed || !this.enabled || !this.db || this.pending.length) return;
    this.bgActive = true;
    if (!this.orphansSeeded) {
      // Una vez por sesión: lo que un corte dejó a medio borrar.
      this.orphansSeeded = true;
      try {
        this.dropBlobCandidates((this.db.prepare("SELECT hash FROM blobs WHERE NOT EXISTS (SELECT 1 FROM versions v WHERE v.hash = blobs.hash)").all() as { hash: string }[]).map((r) => r.hash));
      } catch { /* ocupada: la próxima sesión */ }
    }
    let lineages: string[] = [];
    try {
      lineages = (this.db.prepare("SELECT lineage FROM versions GROUP BY lineage HAVING count(*) > 1").all() as { lineage: string }[]).map((r) => r.lineage);
    } catch { lineages = []; }
    this.bgQueue = lineages;
    this.backgroundStep();
  }

  private backgroundStep(): void {
    if (this.closed || !this.db) { this.bgActive = false; this.bgQueue = null; return; }
    if (this.pending.length) {
      this.bgTimer = setTimeout(() => { this.bgTimer = null; this.backgroundStep(); }, 25);
      this.bgTimer.unref?.();
      return;
    }
    const start = nowMs();
    const now = this.now().getTime();
    const queue = this.bgQueue;
    while (queue && queue.length && nowMs() - start < SLICE_MS) {
      const lineage = queue.shift()!;
      this.compactLineage(lineage, now);
    }
    if (queue && queue.length) {
      this.bgTimer = setTimeout(() => { this.bgTimer = null; this.backgroundStep(); }, 0);
      this.bgTimer.unref?.();
    } else {
      this.bgActive = false;
      this.bgQueue = null;
    }
  }

  /** Lo que ocupa el historial. `live`: solo lo que quedará tras borrar lo ya descartado (para decidir la poda). */
  private usageBytes(live = false): number {
    const db = this.db;
    if (!db) return 0;
    let used = 0;
    try {
      const where = live && this.orphans.size ? " WHERE EXISTS (SELECT 1 FROM versions v WHERE v.hash = blobs.hash)" : "";
      used += Number((db.prepare(`SELECT COALESCE(SUM(gz_size),0) AS n FROM blobs${where}`).get() as { n: number }).n);
    } catch { /* ignorar */ }
    if (live) {
      const pages = this.pages();
      if (pages) {
        try { used += statSync(`${this.dbPath}-shm`).size; } catch { /* sin WAL */ }
        return used + (pages.total - pages.free) * pages.size;
      }
    }
    for (const f of [this.dbPath, `${this.dbPath}-wal`, `${this.dbPath}-shm`, `${this.dbPath}-journal`]) {
      try { used += statSync(f).size; } catch { /* no existe */ }
    }
    return used;
  }

  private pages(): { total: number; free: number; size: number } | null {
    const read = (name: string) => Number(Object.values(this.db!.prepare(`PRAGMA ${name}`).get() as Record<string, unknown>)[0]);
    try { return { total: read("page_count"), free: read("freelist_count"), size: read("page_size") }; } catch { return null; }
  }

  private limitBytes(): number {
    const db = this.db;
    if (!db) return HISTORY_DEFAULT_LIMIT;
    try {
      const row = db.prepare("SELECT value FROM meta WHERE key='limit_bytes'").get() as { value: string } | undefined;
      const n = row ? Number(row.value) : NaN;
      return Number.isFinite(n) && n >= COMPACT_MIN ? Math.floor(n) : HISTORY_DEFAULT_LIMIT;
    } catch {
      return HISTORY_DEFAULT_LIMIT;
    }
  }

  private maybePrune(): void {
    this.eventsSinceCheck++;
    const limit = this.limitBytes();
    if (this.uncheckedBytes < Math.max(256 * 1024, limit / 20) && this.eventsSinceCheck < 2048) return;
    this.uncheckedBytes = 0;
    this.eventsSinceCheck = 0;
    this.pruneIfNeeded();
  }

  private pruneIfNeeded(): void {
    const db = this.db;
    if (!db) return;
    const limit = this.limitBytes();
    // Al pasar el límite se baja un 10 % más: así la limpieza (que reescribe la base) es rara y no se repite en cada guardado.
    const target = Math.floor(limit * 0.9);
    let guard = 0;
    try { db.exec("PRAGMA wal_checkpoint(TRUNCATE);"); } catch { /* ocupado */ }
    const gap = this.pages(); // el hueco libre de la base también ocupa disco
    if (this.usageBytes(true) + (gap ? gap.free * gap.size : 0) <= limit) return;
    while (this.usageBytes(true) > target && guard++ < 12) {
      let rows: { seq: number; lineage: string; hash: string; gz_size: number; ts: number }[];
      try {
        rows = db.prepare(`
          SELECT seq, lineage, hash, gz_size, ts FROM versions ORDER BY ts ASC, seq ASC
        `).all() as { seq: number; lineage: string; hash: string; gz_size: number; ts: number }[];
      } catch { break; }
      if (!rows.length) break;
      const remaining = new Map<string, number>();
      for (const r of rows) remaining.set(r.lineage, (remaining.get(r.lineage) ?? 0) + 1);
      const refs = new Map<string, number>();
      for (const r of rows) refs.set(r.hash, (refs.get(r.hash) ?? 0) + 1);
      const excess = this.usageBytes(true) - target;
      let freed = 0;
      const drop: typeof rows = [];
      const droppedSeqs = new Set<number>();
      for (const phase of [1, 2]) {
        for (const r of rows) {
          if (droppedSeqs.has(r.seq)) continue;
          const count = remaining.get(r.lineage) ?? 0;
          if (phase === 1 && count <= 1) continue;
          if (phase === 2 && count > 1) continue;
          if (count <= 0) continue;
          drop.push(r);
          droppedSeqs.add(r.seq);
          remaining.set(r.lineage, count - 1);
          const left = (refs.get(r.hash) ?? 0) - 1;
          refs.set(r.hash, left);
          if (left <= 0) freed += r.gz_size;
          if (freed >= excess) break;
        }
        if (freed >= excess) break;
      }
      if (!drop.length) break;
      const del = db.prepare("DELETE FROM versions WHERE seq=?");
      db.exec("BEGIN");
      try {
        for (const r of drop) del.run(r.seq);
        db.exec("COMMIT");
      } catch {
        try { db.exec("ROLLBACK"); } catch { /* ignorar */ }
        break;
      }
      this.dropBlobCandidates(drop.map((r) => r.hash));
      db.prepare("DELETE FROM notes WHERE lineage NOT IN (SELECT DISTINCT lineage FROM versions)").run();
      db.prepare("DELETE FROM trashed WHERE lineage NOT IN (SELECT DISTINCT lineage FROM versions)").run();
    }
    // Reescribir la base bloquea: solo si se ha quedado con mucho hueco o si ese hueco hace pasar del límite.
    const pages = this.pages();
    if (pages && (pages.free > pages.total / 4 || this.usageBytes(true) + pages.free * pages.size > limit)) try { db.exec("VACUUM"); } catch { /* ocupado: otra poda lo repetirá */ }
    try { db.exec("PRAGMA wal_checkpoint(TRUNCATE);"); } catch { /* ocupado */ }
  }

  /** Apunta los hashes que quizá ya no use nadie; sus archivos se borran después, en turnos cortos. */
  private dropBlobCandidates(candidates: Iterable<string>): void {
    for (const hash of candidates) this.orphans.add(hash);
    this.scheduleOrphans();
  }

  private scheduleOrphans(): void {
    if (this.closed || this.orphanTimer || !this.orphans.size) return;
    this.orphanTimer = setTimeout(() => {
      this.orphanTimer = null;
      if (!this.closed && !this.cleanOrphans(SLICE_MS)) this.scheduleOrphans();
    }, 5);
    this.orphanTimer.unref?.();
  }

  /** Borra archivos sin uso durante `budgetMs`; devuelve si terminó. Mira el índice versions(hash), nunca todos los blobs. */
  private cleanOrphans(budgetMs: number): boolean {
    const db = this.db;
    if (!db || !this.orphans.size) return true;
    const start = nowMs();
    try {
      const used = db.prepare("SELECT 1 AS x FROM versions WHERE hash=? LIMIT 1");
      const drop = db.prepare("DELETE FROM blobs WHERE hash=?");
      for (const hash of this.orphans) {
        if (nowMs() - start >= budgetMs) return false;
        if (!used.get(hash)) {
          rmSync(this.blobPath(hash), { force: true });
          drop.run(hash);
        }
        this.orphans.delete(hash);
      }
      db.exec("PRAGMA wal_checkpoint(TRUNCATE);");
    } catch { return true; /* base ocupada o disco: se reintenta con la próxima limpieza */ }
    return true;
  }

  /* ---------------- lectura ---------------- */

  private activeLineage(pathRel: string): string | null {
    const db = this.db;
    if (!db) return null;
    const row = db.prepare("SELECT lineage FROM notes WHERE path=? AND active=1").get(pathRel) as { lineage: string } | undefined;
    return row?.lineage ?? null;
  }

  private versionVisible(v: { private: number; path: string }, opts: HistoryReadOptions, currentPath: string): boolean {
    if (!opts.mobile) return true;
    const exclude = opts.exclude ?? [];
    if (isExcludedPath(currentPath, exclude)) return false;
    if (v.private) return false;
    if (isExcludedPath(v.path, exclude)) return false;
    return true;
  }

  list(pathRel: string, opts: HistoryReadOptions = {}): HistoryVersion[] {
    const db = this.db;
    if (!db) return [];
    if (opts.mobile && isExcludedPath(pathRel, opts.exclude ?? [])) return [];
    const lineage = this.activeLineage(pathRel);
    if (!lineage) return [];
    // Al listar una nota se compacta solo su linaje; el resto queda para el compactador en segundo plano.
    this.compactLineage(lineage, this.now().getTime());
    const rows = db
      .prepare("SELECT seq,ts,vhash AS hash,size,kind,path,private FROM versions WHERE lineage=? ORDER BY ts DESC, seq DESC")
      .all(lineage) as { seq: number; ts: number; hash: string; size: number; kind: string; path: string; private: number }[];
    this.scheduleBackgroundCompact();
    return rows
      .filter((v) => this.versionVisible(v, opts, pathRel))
      .map((v) => ({ id: v.seq, ts: new Date(v.ts).toISOString(), tsMs: v.ts, hash: v.hash, size: v.size, kind: v.kind, path: v.path, private: !!v.private }));
  }

  async readVersion(pathRel: string, id: number, opts: HistoryReadOptions = {}): Promise<{ version: HistoryVersion; text: string } | null> {
    const db = this.db;
    if (!db) return null;
    if (opts.mobile && isExcludedPath(pathRel, opts.exclude ?? [])) return null;
    const lineage = this.activeLineage(pathRel);
    if (!lineage) return null;
    this.compactLineage(lineage, this.now().getTime());
    const row = db
      .prepare("SELECT seq,ts,hash,vhash AS vhash,size,kind,path,private FROM versions WHERE seq=? AND lineage=?")
      .get(id, lineage) as { seq: number; ts: number; hash: string; vhash: string; size: number; kind: string; path: string; private: number } | undefined;
    if (!row || !this.versionVisible(row, opts, pathRel)) return null;
    try {
      const text = gunzipSync(readFileSync(this.blobPath(row.hash))).toString("utf8");
      this.scheduleBackgroundCompact();
      return {
        version: { id: row.seq, ts: new Date(row.ts).toISOString(), tsMs: row.ts, hash: row.vhash, size: row.size, kind: row.kind, path: row.path, private: !!row.private },
        text,
      };
    } catch {
      return null;
    }
  }

  /** Texto de una versión para restaurar. */
  async restoreText(pathRel: string, id: number, opts: HistoryReadOptions = {}): Promise<{ version: HistoryVersion; text: string } | null> {
    await this.idle();
    return this.readVersion(pathRel, id, opts);
  }

  /* ---------------- ajustes y limpieza ---------------- */

  private restartedAt(): string | undefined {
    const db = this.db;
    if (!db) return undefined;
    try {
      const row = db.prepare("SELECT value FROM meta WHERE key='corrupted_reset_at'").get() as { value: string } | undefined;
      return typeof row?.value === "string" && row.value ? row.value : undefined;
    } catch { return undefined; }
  }

  async settings(): Promise<HistorySettings> {
    await this.idle();
    const db = this.db;
    const restarted = this.restartedAt();
    if (!db) return { enabled: false, usedBytes: 0, limitBytes: HISTORY_DEFAULT_LIMIT, versions: 0, notes: 0, ...(restarted ? { restartedAt: restarted } : {}) };
    let versions = 0, notes = 0;
    try {
      versions = Number((db.prepare("SELECT count(*) AS n FROM versions").get() as { n: number }).n);
      notes = Number((db.prepare("SELECT count(*) AS n FROM notes WHERE active=1").get() as { n: number }).n);
    } catch { /* ignorar */ }
    return { enabled: true, usedBytes: this.usageBytes(), limitBytes: this.limitBytes(), versions, notes, ...(restarted ? { restartedAt: restarted } : {}) };
  }

  async setLimit(bytes: number): Promise<HistorySettings> {
    await this.idle();
    const db = this.db;
    if (!db) return this.settings();
    if (!Number.isFinite(bytes) || bytes < COMPACT_MIN) throw new Error(`El límite debe ser al menos ${COMPACT_MIN} bytes`);
    db.prepare("INSERT OR REPLACE INTO meta(key,value) VALUES('limit_bytes',?)").run(String(Math.floor(bytes)));
    this.pruneIfNeeded();
    return this.settings();
  }

  async clear(): Promise<HistorySettings> {
    await this.idle();
    this.clearNow();
    return this.settings();
  }

  private clearNow(): void {
    const db = this.db;
    if (!db) return;
    for (const table of ["versions", "notes", "trashed", "blobs"]) {
      try { db.exec(`DELETE FROM ${table}`); } catch { /* ignorar */ }
    }
    try { db.exec("DELETE FROM meta WHERE key NOT IN ('limit_bytes','corrupted_reset_at')"); } catch { /* ignorar */ }
    try {
      this.blobDirsReady.clear();
      for (const entry of readdirSync(this.blobsDir)) rmSync(path.join(this.blobsDir, entry), { recursive: true, force: true });
    } catch { /* ignorar */ }
    try { db.exec("PRAGMA wal_checkpoint(TRUNCATE);"); } catch { /* ignorar */ }
    try { db.exec("VACUUM"); } catch { /* ignorar */ }
    try { db.exec("PRAGMA wal_checkpoint(TRUNCATE);"); } catch { /* ignorar */ }
  }

  /** ID de la última versión registrada para la ruta con un hash dado (para «Deshacer» tras restaurar). */
  versionIdByHash(pathRel: string, hash: string): number | null {
    const db = this.db;
    if (!db) return null;
    const lineage = this.activeLineage(pathRel);
    if (!lineage) return null;
    const row = db.prepare("SELECT seq FROM versions WHERE lineage=? AND vhash=? ORDER BY ts DESC, seq DESC LIMIT 1").get(lineage, hash) as { seq: number } | undefined;
    return row?.seq ?? null;
  }

  /** Existe la ruta y tiene linaje activo (lo usa la API antes de leer). */
  hasActive(pathRel: string): boolean {
    return this.activeLineage(pathRel) !== null;
  }
}
