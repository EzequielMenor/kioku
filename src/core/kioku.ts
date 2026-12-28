// Fachada del producto. Toda la lógica de Kioku vive aquí; servidor, CLI y UI son clientes finos.
import { EventEmitter } from "node:events";
import { existsSync, watch as fsWatch, type FSWatcher } from "node:fs";
import path from "node:path";
import { ActivityLog, type EventKind } from "./activity.ts";
import { MemoryStore } from "../assistant/memory.ts";
import { UndoStore } from "../assistant/undo.ts";
import { RulesProvider, triageInput, type AIProvider } from "./ai.ts";
import { buildPayload, LlmProvider, MAX_CAPTURES, parseLlmConfig, type LlmConfig, type LlmPayload } from "./llm.ts";
import { parseCapture, type ParsedCapture } from "./capture.ts";
import { addDays, diffDays, localDate, localTime } from "./dates.ts";
import { availableColumns, matchesSource, parseDatabase, queryRows, type Column, type DatabaseDef, type DbSource, type PropType, type QueryResult, type View } from "./database.ts";
import { applyDatabaseMetaText, applyRowEditToText, planSchemaOp, SchemaError, type RowEdit, type SchemaOp, type SchemaPlan } from "./database-schema.ts";
import { fuzzyScore, Index, relationTarget, type NoteRow, type NoteType, type SyncResult, type TaskRow, type TaskStatus } from "./index.ts";
import { ulid } from "./ids.ts";
import { Areas } from "./areas.ts";
import { Calendar } from "./calendar-store.ts";
import { parseLocal, taskEstimate } from "./calendar.ts";
import { planDay, slotConflicts, type DayPlan } from "./day-plan.ts";
import { PROFILE_FILE, parseProfile, validateProfile, type Profile } from "./profile.ts";
import { appendToSection, createRenameLinkMapper, normKey, parseNote, planNoteRename, renameFrontmatterKey, RenamePlanError, renderNote, replaceLeadingHeading, rewriteWikilinks, sectionItems, setFrontmatter, splitFrontmatter, type RenameOpts } from "./markdown.ts";
import { ProposalStore, type Op, type Proposal, type ProposalDraft } from "./proposals.ts";
import { hashText, sanitizeFileName, Vault, VaultError, notUtf8 } from "./vault.ts";
import { HistoryStore, type HistoryReadOptions, type HistorySettings, type HistoryVersion } from "./history.ts";
import { rewriteAttachmentRelativePaths, isKiokuAttachmentPath, isAttachmentExtension, mightHaveAttachmentLinks, extractAttachmentLinks, resolveRelativeNotePath, resolveRootNotePath, wikiTargetMatches, decodeMarkdownDestination, type AttachmentKind } from "./attachment-links.ts";
import { attachmentsMentionedIn, linkedAttachments, listAttachmentFilesSync, listCanvasFiles, resolveExistingNoteAttachment, safeRegularFileSync, saveAttachment } from "./attachments.ts";
import { AttachmentIndexer } from "./attachment-indexer.ts";
import type { Extractor } from "../assistant/attachments.ts";
import { DECISIONS_NOTE, DECISIONS_NOTE_TEXT, DECISIONS_SECTION, decisionText } from "./decisions.ts";
import { MEETING_BODY, MEETINGS_FOLDER, meetingFrontmatter, type MeetingInput } from "./meetings.ts";
import { BIBLE_BOOKS } from "./bible.ts";
import { firstDue, formatRepeat, parseRepeat, REPEAT_HELP } from "./repeat.ts";
import { TaskSeries, type RepeatOutcome } from "./task-series.ts";
import { normalizeRemind, parseRemind, postponeTaskSchedule, type PostponeAction } from "./notifications.ts";
import { DEFAULT_TEMPLATES_FOLDER, parseTemplate, parseTemplatesConfig, patchTemplatesConfig, serializeTemplatesConfig, templateProps, TEMPLATES_CONFIG_FILE, type TemplatesConfig } from "./templates.ts";
import { ensureVaultFormat } from "./format.ts";
import { restoreJournalPath } from "./backups.ts";

export const FOLDERS: Record<NoteType, string> = {
  capture: "Bandeja", task: "Tareas", project: "Proyectos", note: "Notas", journal: "Diario", resource: "Recursos", database: "Bases", block: "Calendario", area: "Areas",
};

/** Claves del sistema: ni las filas nuevas ni el asistente pueden fijarlas. */
/** Datos de una tarea creada o editada a mano; fecha `YYYY-MM-DD`, estimación en minutos y proyecto como ruta de su nota. */
export interface TaskInput {
  title: string;
  due?: string | null;
  remind?: string | null;
  estimate?: number | null;
  projectPath?: string | null;
  areaPath?: string | null;
  status?: TaskStatus;
  priority?: number | null;
}

const MAX_TASK_MINUTES = 24 * 60;

/** Los avisos del disco se agrupan: se espera a que paren, pero nunca más de `MAX_WAIT_MS`. */
const DEBOUNCE_MS = 150;
const MAX_WAIT_MS = 1000;
/** Red de seguridad del vigilante: repaso completo al poco de empezar a vigilar y cada cierto tiempo. */
const CATCH_UP_MS = 1000;
// En Linux el vigilante recursivo lo emula Node y puede perder avisos tras renombrar: se repasa más a menudo.
const SWEEP_MS = process.platform === "linux" ? 30_000 : 5 * 60_000;

function taskTitle(value: unknown): string {
  const title = typeof value === "string" ? value.trim() : "";
  if (!title) throw new VaultError("invalid", "Escribí un título");
  if (/[\r\n]/.test(title)) throw new VaultError("invalid", "El título debe ir en una sola línea");
  if (title.length > 200) throw new VaultError("invalid", "El título es demasiado largo (máximo 200 caracteres)");
  return title;
}

function taskDue(value: unknown): string {
  const ok = typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) && localDate(new Date(`${value}T00:00`)) === value;
  if (!ok) throw new VaultError("invalid", "Fecha inválida (YYYY-MM-DD)");
  return value as string;
}

function taskRemind(value: unknown): string {
  const time = normalizeRemind(value);
  if (!time) throw new VaultError("invalid", "Hora de aviso inválida (HH:MM)");
  return time;
}

function taskMinutes(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1 || value > MAX_TASK_MINUTES) {
    throw new VaultError("invalid", `La estimación debe ser un número entero de minutos (1–${MAX_TASK_MINUTES})`);
  }
  return value;
}

export const RESERVED_PROPS: ReadonlySet<string> = new Set(["id", "type", "created"]);

/** Valor escalar o lista de escalares: lo único que una celda puede contener (nunca objetos, que son esquema o vistas). */
export function isPlainValue(v: unknown): boolean {
  const scalar = (x: unknown) => typeof x === "string" || typeof x === "number" || typeof x === "boolean";
  return scalar(v) || (Array.isArray(v) && v.every(scalar));
}

/** Carpeta donde se crean las filas: sin `..`, segmentos vacíos ni ocultos (`.kioku`, `.obsidian`…). */
function rowFolder(folder: string): string {
  const clean = folder.replace(/^\.?\/+|\/+$/g, "");
  const segs = clean.split(/[\\/]/);
  if (!clean || segs.some((x) => x === "" || x.startsWith("."))) throw new VaultError("invalid", `La carpeta de origen «${folder}» no es válida para crear filas`);
  return clean;
}

const rawName = (v: unknown): string | null =>
  typeof v === "object" && v !== null && typeof (v as { name?: unknown }).name === "string" ? (v as { name: string }).name.trim() : null;

export interface CaptureResult {
  kind: ParsedCapture["kind"];
  path: string;
  message: string;
  parked: boolean;
  warnings: string[];
}

export interface FocusState {
  active: boolean;
  id?: string;
  startedAt?: string;
  taskPath?: string | null;
  taskTitle?: string | null;
  projectPath?: string | null;
  projectTitle?: string | null;
}

export interface Suggestion {
  task: TaskRow;
  score: number;
  reasons: string[];
}

export interface ResumeCard {
  project: { path: string; title: string; status: string; pinned?: true };
  idleDays: number | null;
  lastActivity: string | null;
  lastCheckpoint: { ts: string | null; text: string } | null;
  decisions: string[];
  open: TaskRow[];
  touched: { path: string; title: string }[];
}

export interface TrashItem {
  id: string;
  path: string;
  title: string;
  type: string;
  trashedAt: string;
}

export interface TodayView {
  date: string;
  focus: FocusState;
  suggestion: Suggestion | null;
  alternatives: Suggestion[];
  resume: ResumeCard[];
  inbox: { count: number; items: { path: string; title: string }[] };
  overdue: number;
  proposals: number;
}

export interface KiokuOptions {
  root: string;
  now?: () => Date;
  /** Proveedores de IA; por defecto solo reglas locales. */
  providers?: AIProvider[];
  /** Extractor de texto de PDF/imágenes para la búsqueda (por defecto el binario de la app de Mac; `null` = sin OCR). */
  extractAttachment?: Extractor | null;
}

export function scoreTask(
  t: TaskRow,
  ctx: { today: string; hotProjects: Set<string>; dayFocus: Set<string> },
): Suggestion {
  let score = 0;
  const reasons: string[] = [];
  if (t.due) {
    const d = diffDays(ctx.today, t.due);
    if (d < 0) { score += 100; reasons.push(d === -1 ? "venció ayer" : `venció hace ${-d} días`); }
    else if (d === 0) { score += 80; reasons.push("vence hoy"); }
    else if (d <= 3) { score += 40; reasons.push(d === 1 ? "vence mañana" : `vence en ${d} días`); }
    else if (d <= 7) { score += 15; reasons.push("vence esta semana"); }
  }
  if (t.status === "doing") { score += 60; reasons.push("ya la empezaste"); }
  if (ctx.dayFocus.has(t.path)) { score += 50; reasons.push("la elegiste como foco de hoy"); }
  if (t.projectPath && ctx.hotProjects.has(t.projectPath)) { score += 20; reasons.push("proyecto con actividad reciente"); }
  if (t.priority === 1) { score += 30; reasons.push("prioridad alta"); }
  else if (t.priority === 2) { score += 15; reasons.push("prioridad media"); }
  return { task: t, score, reasons };
}

function compareSuggestions(a: Suggestion, b: Suggestion): number {
  return (
    b.score - a.score ||
    (a.task.due ?? "9999").localeCompare(b.task.due ?? "9999") ||
    a.task.title.localeCompare(b.task.title)
  );
}

export const DATABASE_TEMPLATES = ["vacía", "tareas", "proyectos", "libros", "hábitos", "biblia"] as const;
export type DatabaseTemplate = typeof DATABASE_TEMPLATES[number];

export interface CaptureConversion { title?: string; tags?: string[]; due?: string | null; remind?: string | null; repeat?: string | null }

export interface NoteCreateOptions {
  title: string;
  type?: NoteType;
  folder?: string;
  body?: string;
  fm?: Record<string, unknown>;
  parked?: string | null;
  /** Plantilla activa por nombre o ruta (relativa a la carpeta de plantillas o completa). */
  template?: string | null;
  /** Valor de `{{project}}`/`{{proyecto}}`; si falta se deduce de `fm.project`. */
  project?: string | null;
  /** Rutas de plantilla que este llamante no puede ver ni usar (privacidad del móvil o exclusiones del asistente). */
  templateSkip?: (rel: string) => boolean;
  /** Fecha/hora de las variables `{{date}}`/`{{time}}` (p. ej. la fecha de una reunión). */
  templateDate?: string;
  templateTime?: string;
}

export interface TemplatesInfo {
  enabled: boolean;
  folder: string;
  defaults: Record<string, string>;
  templates: { path: string; name: string; relative: string }[];
}

/** Una tarea guardada y, si se repite, lo que ha pasado con su serie. */
export type SavedTask = NoteRow & { repeat?: RepeatOutcome };
const withRepeat = (note: NoteRow, repeat: RepeatOutcome | undefined): SavedTask => (repeat ? { ...note, repeat } : note);

export class Kioku {
  readonly vault: Vault;
  readonly index: Index;
  readonly log: ActivityLog;
  readonly proposals: ProposalStore;
  readonly bus = new EventEmitter();
  readonly providers: AIProvider[];
  readonly areas: Areas;
  readonly calendar: Calendar;
  readonly series: TaskSeries;
  readonly memory: MemoryStore;
  readonly attachmentIndexer: AttachmentIndexer;
  readonly history: HistoryStore;
  readonly now: () => Date;
  /** Avisos de apertura (p. ej. restauración pendiente que solo activa el daemon). */
  readonly openWarnings: string[] = [];
  private watcher: FSWatcher | null = null;
  private syncTimer: NodeJS.Timeout | null = null;
  private sweepTimers: NodeJS.Timeout[] = [];
  private pendingPaths = new Set<string>();
  private pendingSweep = false;
  private pendingSince = 0;
  private syncFailed = false;
  private syncing: Promise<void> = Promise.resolve();
  private lastEditLogged = new Map<string, number>();
  private templatesConfig: TemplatesConfig = { enabled: false, folder: DEFAULT_TEMPLATES_FOLDER, defaults: {} };

  private constructor(opts: KiokuOptions) {
    this.now = opts.now ?? (() => new Date());
    this.vault = new Vault(opts.root);
    this.history = new HistoryStore(this.vault, { now: this.now });
    this.vault.setHistory(this.history);
    this.index = new Index(path.join(this.vault.root, ".kioku", "index.db"), { root: this.vault.root });
    this.attachmentIndexer = new AttachmentIndexer(this.vault, this.index, opts.extractAttachment);
    this.log = new ActivityLog(this.vault, this.index, this.now);
    this.proposals = new ProposalStore(this.vault);
    this.providers = opts.providers ?? [new RulesProvider()];
    this.areas = new Areas(this);
    this.calendar = new Calendar(this, this.now);
    this.series = new TaskSeries(this);
    this.memory = new MemoryStore(path.join(this.vault.root, ".kioku", "memory.db"), { now: this.now });
  }

  static async open(opts: KiokuOptions): Promise<Kioku> {
    // Un proceso que no es el arranque del daemon nunca cambia de bóveda ni aplica migraciones con cambios:
    // avisa y abre la bóveda actual sin tocarla. El daemon lo hace en BackupManager.activatePendingOnDaemonStart.
    const warnings: string[] = [];
    if (existsSync(restoreJournalPath(opts.root))) {
      if (!existsSync(opts.root)) {
        throw new Error("Hay una restauración pendiente y la bóveda no está en su sitio. Arranca el daemon de Kioku en el ordenador principal para activarla; no se ha tocado nada.");
      }
      warnings.push("Hay una restauración pendiente de activar. Reinicia el daemon de Kioku en el ordenador principal; esta orden no ha cambiado la bóveda.");
    }
    await ensureVaultFormat(opts.root, { allowChanges: false });
    const j = new Kioku(opts);
    j.openWarnings.push(...warnings);
    await j.vault.writeInternal("README.txt",
      "Carpeta interna de Kioku. index.db es un índice DERIVADO: se puede borrar y se reconstruye.\n" +
      "memory.db = memoria persistente de Kio (no derivada), log/ = actividad (texto plano), proposals/ = propuestas de IA, trash/ = borrados recuperables.\n" +
      "history/ = historial de versiones por nota (prescindible; no contiene la única copia de nada).\n");
    j.memory.importLegacy(j.vault.root);
    await j.log.reload();
    await j.readTemplatesConfig();
    // Al abrir no se siembran todas las notas (serían 10 000 versiones de golpe): solo un cambio que el índice anterior
    // ya conocía puede recuperar ese texto anterior como una versión nueva del vigilante.
    await j.index.sync(j.vault, { onChanges: (changes) => j.history.onExternal(changes.filter((c) => c.kind !== "added")) });
    // La revisión de adjuntos (huellas, caché, extracción) va en segundo plano: no retrasa el arranque.
    j.queueAttachmentRefresh();
    return j;
  }

  close(): void {
    this.unwatch();
    this.history.close();
    this.attachmentIndexer.close();
    this.index.close();
    this.memory.close();
  }

  today_(): string {
    return localDate(this.now());
  }

  /* ---------------- sincronización con disco ---------------- */

  watch(opts: { catchUpMs?: number; sweepMs?: number } = {}): void {
    if (this.watcher) return;
    this.watcher = fsWatch(this.vault.root, { recursive: true }, (_ev, filename) => this.noticed(filename?.toString() ?? null));
    this.watcher.on("error", (e) => this.index.onError(this.vault.root, e)); // queda el repaso periódico
    // Lo que cambiase entre abrir y vigilar no tendrá aviso.
    this.sweepTimers = [
      setTimeout(() => this.noticed(null), opts.catchUpMs ?? CATCH_UP_MS),
      setInterval(() => this.noticed(null), opts.sweepMs ?? SWEEP_MS),
    ];
    for (const t of this.sweepTimers) t.unref();
  }

  unwatch(): void {
    this.watcher?.close();
    this.watcher = null;
    if (this.syncTimer) clearTimeout(this.syncTimer);
    for (const t of this.sweepTimers) clearTimeout(t);
    this.syncTimer = null;
    this.sweepTimers = [];
    this.pendingPaths.clear();
    this.pendingSweep = false;
  }

  /** Aviso de que algo cambió en el disco, relativo a la raíz. `null` = no se sabe qué: repaso completo. */
  noticed(filename: string | null): void {
    if (!this.watcher) return;
    if (!filename) this.pendingSweep = true;
    else {
      const parts = filename.split(path.sep);
      // `.kioku`, `.obsidian`…: no son notas. Cualquier otra ruta puede ser una nota o una carpeta entera.
      if (parts.some((seg) => seg.startsWith("."))) return;
      this.pendingPaths.add(parts.join("/"));
    }
    this.schedule(DEBOUNCE_MS);
  }

  private schedule(delay: number): void {
    if (this.syncTimer) clearTimeout(this.syncTimer);
    else this.pendingSince = Date.now();
    this.syncTimer = setTimeout(() => this.flush(), Math.max(0, Math.min(delay, this.pendingSince + MAX_WAIT_MS - Date.now())));
  }

  private flush(): void {
    this.syncTimer = null;
    const paths = [...this.pendingPaths], sweep = this.pendingSweep;
    this.pendingPaths.clear();
    this.pendingSweep = false;
    // En serie: dos tandas a la vez leerían el índice mientras la otra lo cambia.
    this.syncing = this.syncing.then(async () => {
      if (!this.watcher) return;
      // Primero las rutas avisadas: el repaso solo mira fecha y tamaño, el aviso obliga a mirar el contenido.
      if (paths.length) {
        this.synced(await this.index.syncPaths(this.vault, paths, { onChanges: (changes) => this.history.onExternal(changes) }));
        this.refreshAfterExternal(paths);
      }
      if (sweep) {
        this.synced(await this.index.sync(this.vault, { periodic: true, onChanges: (changes) => this.history.onExternal(changes) }));
        this.queueAttachmentRefresh();
      }
      this.syncFailed = false;
    }).catch((e) => {
      if (!this.watcher) return; // se cerró a mitad
      this.index.onError(paths.join(", ") || this.vault.root, e);
      for (const p of paths) this.pendingPaths.add(p);
      this.pendingSweep ||= sweep;
      // Un reintento enseguida; si sigue fallando, con el próximo aviso o repaso (sin insistir cada segundo).
      if (!this.syncFailed && !this.syncTimer) this.schedule(MAX_WAIT_MS);
      this.syncFailed = true;
    });
  }

  private synced(r: SyncResult): void {
    if (r.added || r.updated || r.removed) this.bus.emit("change", { kind: "external", ...r });
  }

  /** Tras un aviso externo revisa solo las notas cambiadas; si llegó un adjunto, revisa las referencias pendientes. */
  private refreshAfterExternal(paths: readonly string[]): void {
    const notes = paths.filter((p) => p.toLowerCase().endsWith(".md"));
    if (notes.length) this.queueAttachmentRefresh(notes);
    if (paths.some((p) => isAttachmentExtension(p))) this.queueAttachmentRefresh();
    if (!notes.length && !paths.some((p) => isAttachmentExtension(p))) this.queueAttachmentRefresh();
  }

  /** Revisa los adjuntos enlazados por las notas indicadas (o por todas) sin bloquear la escritura actual. */
  private queueAttachmentRefresh(notes?: readonly string[]): void {
    this.vault.outsideTurn(() => { void this.attachmentIndexer.refresh(notes).catch(() => undefined); });
  }

  async reindex(): Promise<{ notes: number; events: number }> {
    this.index.reset();
    const events = await this.log.reload();
    await this.index.sync(this.vault);
    await this.attachmentIndexer.refresh().catch(() => undefined);
    this.bus.emit("change", { kind: "reindex" });
    return { notes: this.index.count(), events };
  }

  private async reindexPath(rel: string): Promise<NoteRow> {
    // Con turno: una lectura anterior no puede llegar tarde y dejar en el índice un texto ya sustituido.
    return this.vault.exclusive(async () => {
      const r = await this.vault.read(rel);
      return this.index.tx(() => this.index.upsertNote(rel, r.text, { mtimeMs: r.mtimeMs, size: Buffer.byteLength(r.text) }));
    });
  }

  /** Actualiza el índice y avisa de una nota publicada por otra puerta del vault. */
  async notifyNoteChanged(rel: string): Promise<void> {
    await this.reindexPath(rel);
    this.queueAttachmentRefresh([rel]);
    this.changed("note", rel);
  }

  private changed(kind: string, p: string | null): void {
    this.vault.outsideTurn(() => { this.bus.emit("change", { kind, path: p }); });
  }

  /* ---------------- plantillas (D-30) ---------------- */

  /** Lee `.kioku/templates.json` y actualiza qué rutas quedan fuera del índice. Desactivado por defecto. */
  private async readTemplatesConfig(): Promise<void> {
    let raw: string | null = null;
    try { raw = await this.vault.readInternal(TEMPLATES_CONFIG_FILE); } catch { raw = null; }
    this.templatesConfig = parseTemplatesConfig(raw);
    this.index.setHiddenPath((rel) => this.isTemplatePath(rel));
  }

  /** ¿Es una plantilla activa? Solo dentro de la carpeta configurada cuando las plantillas están activadas. */
  isTemplatePath(rel: string): boolean {
    if (!this.templatesConfig.enabled) return false;
    const norm = (s: string) => s.normalize("NFC").toLowerCase().replace(/\\/g, "/").replace(/^\.?\/+/, "");
    const p = norm(rel), folder = norm(this.templatesConfig.folder);
    return p === folder || p.startsWith(`${folder}/`);
  }

  /** Plantillas visibles en disco (nombres y rutas; nunca su contenido). */
  private async templateFiles(): Promise<{ path: string; name: string; relative: string }[]> {
    if (!this.templatesConfig.enabled) return [];
    const folder = this.templatesConfig.folder;
    const depth = folder.split("/").length;
    const files = await this.vault.listMarkdown(folder);
    return files.map((f) => {
      const parts = f.path.split("/");
      return { path: f.path, name: parts[parts.length - 1]!.replace(/\.md$/i, ""), relative: parts.slice(depth).join("/") };
    }).sort((a, b) => a.path.localeCompare(b.path, "es"));
  }

  /** Resuelve una plantilla por ruta completa, relativa a la carpeta o nombre (insensible a mayúsculas/tildes). */
  async resolveTemplatePath(ref: string, skip?: (rel: string) => boolean): Promise<string | null> {
    if (!this.templatesConfig.enabled || typeof ref !== "string") return null;
    const cleanRef = ref.trim().replace(/\\/g, "/").replace(/^\.?\/+/, "").replace(/\.md$/i, "");
    if (!cleanRef || cleanRef.split("/").some((s) => s === ".." || s.startsWith("."))) return null;
    const want = normKey(cleanRef);
    const folder = this.templatesConfig.folder.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
    const matches: { path: string; score: number }[] = [];
    for (const t of await this.templateFiles()) {
      if (skip?.(t.path)) continue;
      const keys = [
        { k: t.path.replace(/\.md$/i, ""), score: 0 },
        { k: t.relative.replace(/\.md$/i, ""), score: 1 },
        { k: t.name, score: 2 },
        { k: `${folder}/${t.relative.replace(/\.md$/i, "")}`, score: 0 },
      ];
      const hit = keys.find((x) => normKey(x.k) === want);
      if (hit) matches.push({ path: t.path, score: hit.score });
    }
    matches.sort((a, b) => a.score - b.score || a.path.localeCompare(b.path));
    return matches[0]?.path ?? null;
  }

  private async findConventionTemplate(key: string, skip?: (rel: string) => boolean): Promise<string | null> {
    const norm = normKey(key);
    const aliases = norm === "journal" ? ["diario", "journal"] : norm === "meeting" ? ["reunion", "meeting"] : norm === "project" ? ["proyecto", "project"] : [];
    if (!aliases.length) return null;
    for (const t of await this.templateFiles()) {
      if (skip?.(t.path)) continue;
      const keys = [normKey(t.name), normKey(t.relative.replace(/\.md$/i, ""))];
      if (keys.some((k) => aliases.includes(k))) return t.path;
    }
    return null;
  }

  private async resolveDefaultTemplate(key: string, skip?: (rel: string) => boolean): Promise<string | null> {
    if (!this.templatesConfig.enabled) return null;
    const want = normKey(key);
    const found = Object.entries(this.templatesConfig.defaults).find(([k]) => normKey(k) === want);
    if (found) return found[1] === null ? null : this.resolveTemplatePath(found[1], skip);
    // Sin valor configurado, una plantilla con el nombre convencional (Diario.md, Reunión.md, Proyecto.md…) sirve de
    // valor por defecto; sigue siendo explícito activar la carpeta de plantillas.
    return this.findConventionTemplate(key, skip);
  }

  /** Plantillas activas y valores por defecto visibles para quien pregunta (`skip` filtra por privacidad/exclusiones). */
  async templatesInfo(skip?: (rel: string) => boolean): Promise<TemplatesInfo> {
    const cfg = this.templatesConfig;
    if (!cfg.enabled) return { enabled: false, folder: cfg.folder, defaults: {}, templates: [] };
    if (skip?.(`${cfg.folder}/__`)) return { enabled: false, folder: "", defaults: {}, templates: [] };
    const all = await this.templateFiles();
    const visible = all.filter((t) => !skip?.(t.path));
    const defaults: Record<string, string> = {};
    for (const [key, ref] of Object.entries(cfg.defaults)) {
      if (ref !== null && await this.resolveTemplatePath(ref, skip)) defaults[key] = ref;
    }
    for (const key of ["journal", "project", "meeting"]) {
      if (key in cfg.defaults) continue;
      const t = await this.findConventionTemplate(key, skip);
      if (t) defaults[key] = t;
    }
    return { enabled: true, folder: cfg.folder, defaults, templates: visible };
  }

  /** Activa, desactiva o cambia la carpeta y valores por defecto; resincroniza el índice (nada se esconde sin este paso). */
  async setTemplatesConfig(patch: unknown): Promise<TemplatesInfo> {
    let next: TemplatesConfig;
    try { next = patchTemplatesConfig(this.templatesConfig, patch); }
    catch (e) { throw new VaultError("invalid", e instanceof Error ? e.message : String(e)); }
    await this.vault.writeInternal(TEMPLATES_CONFIG_FILE, serializeTemplatesConfig(next));
    this.templatesConfig = next;
    this.index.setHiddenPath((rel) => this.isTemplatePath(rel));
    await this.index.sync(this.vault);
    this.changed("reindex", null);
    return this.templatesInfo();
  }

  /** Crea un Markdown de plantilla en la carpeta activa (para gestionarla sin salir de Kioku). */
  async createTemplate(opts: { name: string; body?: string }): Promise<NoteRow> {
    if (!this.templatesConfig.enabled) throw new VaultError("invalid", "Las plantillas no están activadas");
    const raw = typeof opts.name === "string" ? opts.name.trim().replace(/\.md$/i, "") : "";
    if (!raw) throw new VaultError("invalid", "Escribí un nombre para la plantilla");
    const folder = this.templatesConfig.folder;
    return this.writeNew(() => {
      const base = sanitizeFileName(raw);
      const rel = this.vault.uniquePath(`${folder}/${base}.md`);
      const body = typeof opts.body === "string" ? opts.body : "# {{title}}\n\n";
      return { rel, text: body };
    });
  }

  /* ---------------- notas ---------------- */

  /** Metadatos de una plantilla activa para el editor (no está en el índice, pero se abre y se edita como una nota). */
  private templateNote(rel: string, text: string, mtime: number): NoteRow {
    const parsed = parseNote(text, rel);
    const fm = parsed.frontmatter;
    return {
      path: rel, uid: typeof fm.id === "string" ? fm.id : null, type: "note", title: parsed.title,
      mtime, size: Buffer.byteLength(text), hash: hashText(text), body: parsed.body, fm,
      fmError: parsed.frontmatterError, tags: parsed.tags,
    };
  }

  async readNote(rel: string): Promise<{ text: string; hash: string; note: NoteRow | null }> {
    const r = await this.vault.read(rel);
    const indexed = this.index.getNote(rel);
    const note = indexed ?? (this.isTemplatePath(rel) ? this.templateNote(rel, r.text, r.mtimeMs) : null);
    return { text: r.text, hash: r.hash, note };
  }

  async openedNote(rel: string): Promise<void> {
    await this.log.record("note.open", rel);
  }

  /** Guarda desde el editor. Falla con VaultError("conflict") si el archivo cambió fuera. */
  async saveNote(rel: string, text: string, baseHash: string): Promise<{ hash: string; note: NoteRow; repeat?: RepeatOutcome }> {
    const isTemplate = this.isTemplatePath(rel);
    const { result: { hash, note }, repeat } = await this.vault.exclusive(async () => {
      // Con un hash viejo no se toca ninguna serie: la escritura falla por conflicto.
      const cur = await this.vault.read(rel).catch((e) => { if (e instanceof VaultError && e.code === "not-found") return null; throw e; });
      const write = async (final: string) => {
        const { hash } = await this.vault.write(rel, final, baseHash);
        return { hash, note: await this.reindexPath(rel) };
      };
      // Una plantilla es texto de apoyo, no una tarea: guardarla nunca dispara series ni avisos.
      if (isTemplate) return { result: await write(text), repeat: undefined };
      return this.series.write(rel, cur?.hash === baseHash ? cur.text : null, text, write);
    });
    if (!isTemplate) {
      const last = this.lastEditLogged.get(rel) ?? 0;
      if (Date.now() - last > 5 * 60_000) {
        this.lastEditLogged.set(rel, Date.now());
        await this.log.record("note.edit", rel, { project: this.projectOf(note) });
      }
    }
    this.changed("note", rel);
    this.queueAttachmentRefresh([rel]);
    return { hash, note, ...(repeat ? { repeat } : {}) };
  }

  /** Ruta y texto que tendría una nota nueva, sin escribirla (lo usan createNote y las propuestas del asistente). */
  buildNote(opts: {
    title: string; type?: NoteType; folder?: string; body?: string; fm?: Record<string, unknown>; parked?: string | null;
  }): { rel: string; text: string } {
    const type = opts.type ?? "note";
    const title = opts.title.trim() || "Sin título";
    const base = sanitizeFileName(title);
    const rel = this.vault.uniquePath(`${opts.folder ?? FOLDERS[type]}/${base}.md`);
    const fm: Record<string, unknown> = { id: ulid(this.now().getTime()), type };
    if (base !== title) fm.title = title;
    Object.assign(fm, opts.fm ?? {});
    fm.created = this.now().toISOString();
    if (opts.parked) fm.parked = opts.parked;
    return { rel, text: renderNote(fm, opts.body ?? "") };
  }

  /** Como `buildNote`, pero resuelve la plantilla elegida y rellena sus variables y propiedades (D-30). */
  async planNewNote(opts: NoteCreateOptions): Promise<{ rel: string; text: string }> {
    const type = opts.type ?? "note";
    const title = opts.title.trim() || "Sin título";
    if (!opts.template) return this.buildNote({ title, type, folder: opts.folder, body: opts.body, fm: opts.fm, parked: opts.parked });
    const path = await this.resolveTemplatePath(opts.template, opts.templateSkip);
    if (!path) throw new VaultError("not-found", "Plantilla no encontrada");
    const raw = await this.vault.read(path);
    const projectFromFm = opts.fm && typeof opts.fm.project === "string" ? relationTarget(opts.fm.project) : null;
    const parsed = parseTemplate(raw.text, {
      title,
      date: opts.templateDate ?? localDate(this.now()),
      time: opts.templateTime ?? localTime(this.now()),
      project: opts.project ?? projectFromFm ?? null,
    });
    const props = templateProps(parsed.fm);
    const extra = opts.body ?? "";
    const body = extra.trim() ? (parsed.body.trimEnd() ? `${parsed.body.trimEnd()}\n\n${extra}` : extra) : parsed.body;
    const given = opts.fm ?? {};
    // Valores que Kioku fija al crear una tarea o un proyecto: si la plantilla trae otro status, gana Kioku.
    const managed: Record<string, unknown> = {};
    if (type === "task" && !("status" in given)) managed.status = "todo";
    if (type === "project" && !("status" in given)) managed.status = "active";
    return this.buildNote({
      title, type, folder: opts.folder,
      body,
      fm: { ...props, ...managed, ...given },
      parked: opts.parked,
    });
  }

  async createNote(opts: NoteCreateOptions): Promise<NoteRow> {
    return this.writeNew(() => this.planNewNote(opts));
  }

  /** Ruta y texto de una reunión, sin escribir (plantilla de reunión activa si existe). */
  async planMeeting(input: MeetingInput, opts: { template?: string; templateSkip?: (rel: string) => boolean } = {}): Promise<{ rel: string; text: string }> {
    const template = opts.template ?? await this.resolveDefaultTemplate("meeting", opts.templateSkip);
    if (!template) return this.buildNote({ title: input.title, type: "note", folder: MEETINGS_FOLDER, fm: meetingFrontmatter(input), body: MEETING_BODY });
    return this.planNewNote({
      title: input.title, type: "note", folder: MEETINGS_FOLDER, fm: meetingFrontmatter(input),
      template, templateSkip: opts.templateSkip,
      templateDate: input.date, templateTime: input.time,
    });
  }

  /** Reunión: nota en `Meetings/` con fecha, hora y participantes; usa la plantilla de reunión si está activa. */
  async createMeeting(input: MeetingInput, opts: { template?: string; templateSkip?: (rel: string) => boolean } = {}): Promise<NoteRow> {
    return this.writeNew(() => this.planMeeting(input, opts));
  }

  /** Elige el nombre y escribe en el mismo turno: dos altas a la vez con el mismo título no acaban en el mismo fichero. */
  private async writeNew(build: () => { rel: string; text: string } | Promise<{ rel: string; text: string }>): Promise<NoteRow> {
    const note = await this.vault.exclusive(async () => {
      const { rel, text } = await build();
      await this.vault.write(rel, text, null);
      return this.reindexPath(rel);
    });
    this.changed("note", note.path);
    this.queueAttachmentRefresh([note.path]);
    return note;
  }

  /** Cambia propiedades del frontmatter conservando todo lo demás. */
  async setProps(rel: string, props: Record<string, unknown>): Promise<SavedTask> {
    return this.rewrite(rel, (text) => setFrontmatter(text, props));
  }

  /** Cambia una nota a partir de su texto del disco, en un solo turno: dos cambios a la vez se suman en vez de pisarse. */
  private async rewrite(rel: string, fn: (text: string) => string): Promise<SavedTask> {
    const { result, repeat } = await this.vault.exclusive(async () => {
      const cur = await this.vault.read(rel);
      return this.series.write(rel, cur.text, fn(cur.text), async (next) => {
        if (next !== cur.text) await this.vault.write(rel, next, cur.hash);
        return this.reindexPath(rel);
      });
    });
    this.changed("note", rel);
    this.queueAttachmentRefresh([rel]);
    return withRepeat(result, repeat);
  }

  /**
   * Convierte una captura de la Bandeja en tarea o nota y la mueve a su carpeta. Opcional: un título claro (nombre del
   * fichero), etiquetas que se suman a las que tenga y, en tareas, fecha (AAAA-MM-DD). El texto del usuario no se toca.
   */
  async convertCapture(rel: string, kind: "task" | "note", opts: CaptureConversion = {}): Promise<NoteRow> {
    return this.vault.exclusive(async () => {
      const n = this.index.getNote(rel);
      if (!n || n.type !== "capture") throw new VaultError("invalid", "Solo se pueden convertir capturas de la Bandeja");
      const plan = this.planCaptureConversion(rel, kind, opts);
      const cur = await this.vault.read(rel);
      await this.vault.write(rel, plan.rewrite(cur.text), cur.hash);
      await this.vault.move(rel, plan.to);
      this.index.tx(() => { this.index.removeNote(rel); });
      const moved = await this.reindexPath(plan.to);
      await this.log.record("capture.convert", plan.to, { from: rel, kind });
      this.changed("note", plan.to);
      this.queueAttachmentRefresh([plan.to]);
      return moved;
    });
  }

  /** Destino y propiedades de una conversión, sin tocar nada (lo usan la acción y su versión como propuesta). */
  planCaptureConversion(rel: string, kind: "task" | "note", opts: CaptureConversion = {}): { to: string; props: Record<string, unknown>; rewrite(text: string): string } {
    const n = this.index.getNote(rel);
    const props: Record<string, unknown> = kind === "task" ? { type: "task", status: "todo" } : { type: "note" };
    if (opts.due !== undefined && opts.due !== null && opts.due !== "") {
      if (kind !== "task") throw new VaultError("invalid", "Solo las tareas llevan fecha");
      if (!/^\d{4}-\d{2}-\d{2}$/.test(opts.due) || Number.isNaN(Date.parse(opts.due))) throw new VaultError("invalid", "La fecha debe ser AAAA-MM-DD");
      props.due = opts.due;
    }
    if (opts.repeat) {
      if (kind !== "task") throw new VaultError("invalid", "Solo las tareas se repiten");
      const rule = parseRepeat(opts.repeat);
      if (!rule) throw new VaultError("invalid", `No entiendo la repetición «${opts.repeat}». ${REPEAT_HELP}`);
      props.repeat = formatRepeat(rule);
      const due = props.due ?? firstDue(rule, this.today_());
      if (due) props.due = due;
    }
    if (opts.remind) {
      if (kind !== "task") throw new VaultError("invalid", "Solo las tareas llevan hora de aviso");
      const time = normalizeRemind(opts.remind);
      if (!time) throw new VaultError("invalid", "Hora de aviso inválida (HH:MM)");
      if (typeof props.due !== "string") throw new VaultError("invalid", "Para el aviso hace falta una fecha (due)");
      props.remind = time;
    }
    const tags = (opts.tags ?? []).map((t) => t.trim().replace(/^#+/, "")).filter(Boolean).slice(0, 10);
    if (tags.length) {
      const seen = new Set<string>();
      props.tags = [...(n?.tags ?? []), ...tags].filter((t) => { const k = t.normalize("NFC").toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true; });
    }
    const base = opts.title?.trim() ? `${sanitizeFileName(opts.title.trim())}.md` : path.posix.basename(rel);
    // Una captura corta vive solo en el nombre del fichero: si el título cambia, ese texto pasa al cuerpo para no perderlo.
    const original = n?.title ?? path.posix.basename(rel, ".md");
    const renamed = base !== path.posix.basename(rel);
    const to = this.vault.uniquePath(`${FOLDERS[kind]}/${base}`);
    const rewrite = (text: string) => {
      const next = setFrontmatter(text, props);
      const { body } = splitFrontmatter(next);
      if (!renamed || body.includes(original)) text = next;
      else {
        const head = next.slice(0, next.length - body.length);
        text = `${head}${original}\n${body.trim() ? `\n${body.replace(/^\n+/, "")}` : ""}`;
      }
      return to !== rel ? rewriteAttachmentRelativePaths(text, rel, to, (noteRel, raw) => resolveExistingNoteAttachment(this.vault.root, noteRel, raw)) : text;
    };
    return { to, props, rewrite };
  }

  /** Restaura adjuntos que se llevaron a la papelera junto con la última nota borrada en esa ruta (Deshacer del asistente). */
  private async restoreTrashAttachments(noteRel: string): Promise<void> {
    const entry = (await this.vault.listTrash()).find((e) => e.path === noteRel);
    if (!entry) return;
    const meta = await this.vault.readTrashMeta(entry.trashName);
    for (const dep of meta?.attachments ?? []) {
      if (!isKiokuAttachmentPath(dep.path) || safeRegularFileSync(this.vault.root, dep.path)) continue;
      await this.vault.restoreFromTrash(dep.path, dep.trash).catch(() => undefined);
    }
  }

  /**
   * Al restaurar una nota, recupera de la papelera cualquier adjunto que enlace y falte (aunque se hubiera
   * llevado otra nota distinta). Respeta la resolución relativa y luego desde la raíz, y nunca pisa un archivo.
   */
  private async restoreLinkedAttachments(noteRel: string): Promise<void> {
    const text = (await this.vault.read(noteRel).catch(() => null))?.text ?? "";
    if (!mightHaveAttachmentLinks(text)) return;
    const trashed = await this.vault.listTrashedAttachments();
    const latest = new Map<string, { trashName: string; path: string }>();
    for (const e of trashed) if (isKiokuAttachmentPath(e.path)) latest.set(e.path, { trashName: e.trashName, path: e.path });
    if (!latest.size) return;
    const restore = async (candidate: string): Promise<boolean> => {
      if (safeRegularFileSync(this.vault.root, candidate)) return true;
      const entry = latest.get(candidate);
      if (!entry) return false;
      try {
        await this.vault.restoreFromTrash(candidate, entry.trashName);
        latest.delete(candidate);
        return true;
      } catch { return false; }
    };
    for (const ref of extractAttachmentLinks(text, noteRel)) {
      if (ref.type === "path") {
        const decoded = decodeMarkdownDestination(ref.raw);
        const candidates = decoded.startsWith("/")
          ? [resolveRelativeNotePath(noteRel, ref.raw)]
          : [resolveRelativeNotePath(noteRel, ref.raw), resolveRootNotePath(ref.raw)];
        for (const candidate of candidates) {
          if (!candidate || !isKiokuAttachmentPath(candidate)) continue;
          if (await restore(candidate)) break;
        }
      } else {
        for (const candidate of [...latest.keys()]) {
          if (isKiokuAttachmentPath(candidate) && wikiTargetMatches(ref.target, candidate)) await restore(candidate);
        }
      }
    }
  }

  /** Restaura ficheros a un estado anterior (Deshacer del asistente). `text: null` = el fichero no debe existir. */
  async restoreSnapshot(files: { path: string; text: string | null }[]): Promise<void> {
    return this.vault.exclusive(async () => {
      // Primero se quita lo que sobra: si una nota solo cambió de mayúsculas, ambas rutas son el mismo fichero en Mac y
      // quitar después de restaurar se llevaría la nota recién restaurada.
      for (const f of [...files.filter((x) => x.text === null), ...files.filter((x) => x.text !== null)]) {
        if (f.text === null) {
          if (this.vault.existsExact(f.path) && f.path.toLowerCase().endsWith(".md")) await this.trashNoteWithOrphans(f.path);
          else {
            if (this.vault.existsExact(f.path)) await this.vault.trash(f.path);
            this.index.tx(() => { this.index.removeNote(f.path); });
          }
        } else {
          const wasMissing = f.path.toLowerCase().endsWith(".md") && !this.vault.existsExact(f.path);
          if (wasMissing) await this.restoreTrashAttachments(f.path);
          await this.vault.write(f.path, f.text);
          await this.reindexPath(f.path);
          if (wasMissing) await this.restoreLinkedAttachments(f.path);
        }
      }
      for (const f of files) this.changed(f.text === null ? "delete" : "note", f.path);
      this.queueAttachmentRefresh();
    });
  }

  /** Mueve a la papelera la nota y los adjuntos huérfanos de `Adjuntos/` (conservador con menciones en otros .md/.canvas). */
  private async trashNoteWithOrphans(rel: string): Promise<string> {
    let candidates = new Set<string>();
    let uncertain = false;
    try {
      const cur = await this.vault.read(rel);
      const files = listAttachmentFilesSync(this.vault.root);
      for (const p of linkedAttachments(this.vault.root, rel, cur.text, files)) if (isKiokuAttachmentPath(p)) candidates.add(p);
    } catch { uncertain = true; }
    const dest = await this.vault.trash(rel);
    this.index.tx(() => { this.index.removeNote(rel); });
    if (candidates.size && !uncertain) {
      const texts: string[] = [];
      try {
        for (const f of await this.vault.listMarkdown()) {
          if (f.path === rel) continue;
          try { texts.push((await this.vault.read(f.path)).text); }
          catch { uncertain = true; break; }
        }
        if (!uncertain) {
          for (const canvas of await listCanvasFiles(this.vault.root)) {
            try { texts.push((await this.vault.read(canvas)).text); }
            catch { uncertain = true; break; }
          }
        }
      } catch { uncertain = true; }
      if (!uncertain) {
        // Conservador: cualquier aparición del nombre (tal cual o codificado) en otra nota o .canvas impide moverlo.
        const mentioned = attachmentsMentionedIn(texts, [...candidates]);
        const deps: { path: string; trash: string }[] = [];
        for (const p of candidates) {
          if (mentioned.has(p) || !isKiokuAttachmentPath(p) || !safeRegularFileSync(this.vault.root, p)) continue;
          try { deps.push({ path: p, trash: path.posix.basename(await this.vault.trash(p)) }); }
          catch { /* si no se puede mover, se conserva donde está */ }
        }
        if (deps.length) await this.vault.updateTrashMeta(dest, { attachments: deps });
      }
    }
    return dest;
  }

  async deleteNote(rel: string): Promise<string> {
    return this.vault.exclusive(async () => {
      const dest = await this.trashNoteWithOrphans(rel);
      this.changed("delete", rel);
      return dest;
    });
  }

  /** Saca una nota de la papelera (y los adjuntos que enlaza y falten) y la vuelve a indexar. */
  async restoreNote(rel: string, entry?: string): Promise<NoteRow> {
    return this.vault.exclusive(async () => {
      const restored = await this.vault.restoreFromTrash(rel, entry);
      for (const dep of restored.attachments ?? []) {
        if (!isKiokuAttachmentPath(dep.path) || safeRegularFileSync(this.vault.root, dep.path)) continue;
        await this.vault.restoreFromTrash(dep.path, dep.trash).catch(() => undefined);
      }
      await this.restoreLinkedAttachments(rel);
      const note = await this.reindexPath(rel);
      this.changed("note", rel);
      this.queueAttachmentRefresh([rel]);
      return note;
    });
  }

  /* ---------------- historial de versiones (D-31) ---------------- */

  /** Versiones de la nota, de la más reciente a la más antigua. Espera a que termine lo que el historial tenga en cola. */
  async historyList(rel: string, opts: HistoryReadOptions = {}): Promise<HistoryVersion[]> {
    await this.history.idle();
    return this.history.list(rel, opts);
  }

  async historyRead(rel: string, id: number, opts: HistoryReadOptions = {}): Promise<{ version: HistoryVersion; text: string } | null> {
    return this.history.readVersion(rel, id, opts);
  }

  /**
   * Restaurar = escritura normal con el hash actual (conflict si cambió fuera). Guarda el estado actual como versión
   * (para «Deshacer»), no crea notas, no pasa por series de tareas (sin repeticiones ni avisos de más) y conserva el id.
   */
  async restoreHistoryVersion(
    rel: string,
    versionId: number,
    baseHash: string,
    opts: HistoryReadOptions = {},
  ): Promise<{ hash: string; note: NoteRow; previousVersionId: number | null }> {
    if (typeof baseHash !== "string" || !baseHash) throw new VaultError("invalid", "Falta el hash de la nota");
    const found = await this.history.restoreText(rel, versionId, opts);
    if (!found) throw new VaultError("not-found", "La versión no existe");
    const result = await this.vault.exclusive(async () => {
      const cur = await this.vault.read(rel);
      if (cur.hash !== baseHash) throw new VaultError("conflict", "La nota cambió fuera de Kioku: recárgala antes de restaurar");
      // El id actual de la nota nunca se pierde ni se duplica: se mantiene aunque la versión restaurada no lo tuviera.
      const currentId = (() => {
        const id = parseNote(cur.text, rel).frontmatter.id;
        return typeof id === "string" && id ? id : null;
      })();
      let restoredText = found.text;
      const oldId = parseNote(found.text, rel).frontmatter.id;
      const oldIdText = typeof oldId === "string" && oldId ? oldId : null;
      if (currentId !== oldIdText) restoredText = setFrontmatter(found.text, { id: currentId });
      if (cur.text === restoredText) {
        const note = await this.reindexPath(rel);
        return { hash: cur.hash, note, oldHash: null as string | null };
      }
      await this.vault.write(rel, restoredText, cur.hash, { historyKind: "restore" });
      const note = await this.reindexPath(rel);
      this.changed("note", rel);
      this.queueAttachmentRefresh([rel]);
      return { hash: hashText(restoredText), note, oldHash: cur.hash };
    });
    await this.history.idle();
    const previousVersionId = result.oldHash ? this.history.versionIdByHash(rel, result.oldHash) : null;
    return { hash: result.hash, note: result.note, previousVersionId };
  }

  async historySettings(): Promise<HistorySettings> {
    return this.history.settings();
  }

  async setHistoryLimit(bytes: number): Promise<HistorySettings> {
    return this.history.setLimit(bytes);
  }

  async clearHistory(): Promise<HistorySettings> {
    return this.history.clear();
  }

  /** Espera a la cola interna del historial (pruebas y cierre ordenado). */
  async waitForHistory(): Promise<void> {
    await this.history.idle();
  }

  /** Borrado definitivo de una entrada de la papelera: también borra su historial. */
  async purgeTrash(entry: string): Promise<void> {
    await this.vault.purgeFromTrash(entry);
    await this.history.idle();
  }

  /** Vacía la papelera solo con las entradas que la persona vio (borrado definitivo): borra también su historial. */
  async emptyTrash(ids: string[]): Promise<number> {
    const n = await this.vault.emptyTrash(ids);
    await this.history.idle();
    return n;
  }

  /** Papelera para la interfaz: entradas recuperables con su título y tipo deducidos del Markdown guardado. */
  async listTrash(): Promise<TrashItem[]> {
    const entries = await this.vault.listTrash();
    const out: TrashItem[] = [];
    for (const e of entries) {
      const raw = await this.vault.readInternal(`trash/${e.trashName}`).catch(() => null);
      const parsed = raw === null ? null : parseNote(raw, e.path);
      const type = parsed && typeof parsed.frontmatter.type === "string" ? parsed.frontmatter.type : "note";
      out.push({
        id: e.trashName,
        path: e.path,
        title: parsed?.title || path.posix.basename(e.path).replace(/\.md$/i, ""),
        type,
        trashedAt: new Date(e.mtimeMs).toISOString(),
      });
    }
    return out;
  }

  /** Renombra título/archivo o mueve de carpeta comprobando hash y actualizando referencias entrantes. */
  async renameNote(
    rel: string,
    opts: RenameOpts,
    baseHash: string,
  ): Promise<{ path: string; title: string; hash: string; moved: boolean }> {
    return this.vault.exclusive(async () => {
      this.vault.assertUserPath(rel);
      const cur = await this.vault.read(rel);
      if (cur.hash !== baseHash) throw new VaultError("conflict", "La nota ha cambiado en el disco desde que se abrió");
      const parsed = parseNote(cur.text, path.posix.basename(rel));
      const curType = this.index.getNote(rel)?.type;
      if (curType === "block" || curType === "area") {
        throw new VaultError("invalid", "Las actividades y áreas se renombran desde el Calendario");
      }

      let plan;
      try {
        plan = planNoteRename(rel, parsed.title, opts, sanitizeFileName);
      } catch (e) {
        if (e instanceof RenamePlanError) throw new VaultError("invalid", e.message);
        throw e;
      }

      const { destRel, nextTitle, nextBase } = plan;
      const titleChanged = opts.title !== undefined && nextTitle !== parsed.title;
      if (destRel === rel && !titleChanged) {
        return { path: rel, title: parsed.title, hash: cur.hash, moved: false };
      }
      if (destRel !== rel && this.vault.exists(destRel) && !this.vault.isCaseRename(rel, destRel)) {
        throw new VaultError("exists", `Ya existe una nota en ${destRel}`);
      }

      let nextText = cur.text;
      if (!parsed.frontmatterError && titleChanged) {
        nextText = setFrontmatter(nextText, { title: nextTitle });
        nextText = replaceLeadingHeading(nextText, parsed.title, nextTitle);
      }
      if (destRel !== rel) nextText = rewriteAttachmentRelativePaths(nextText, rel, destRel, (noteRel, raw) => resolveExistingNoteAttachment(this.vault.root, noteRel, raw));

      const backlinkPaths = this.index.backlinks(rel).map((b) => b.path);
      const mapper = createRenameLinkMapper(rel, parsed.title, destRel, nextBase, titleChanged ? nextTitle : parsed.title);
      // Antes de escribir nada: si una nota que enlaza aquí no se puede reescribir, renombrar la dejaría con el enlace roto.
      for (const refPath of backlinkPaths) {
        const ref = refPath === rel ? null : await this.vault.read(refPath).catch(() => null);
        if (ref?.lossy && rewriteWikilinks(ref.text, mapper) !== ref.text) throw notUtf8(refPath);
      }
      if (nextText !== cur.text) await this.vault.write(rel, nextText, cur.hash);
      if (destRel !== rel) {
        const focus = curType === "task" || curType === "project" ? this.focusState() : null;
        const targetPath = curType === "task" ? focus?.taskPath : focus?.projectPath;
        await this.vault.move(rel, destRel);
        if (focus?.id && targetPath === rel) {
          await this.log.record("focus.move", destRel, { startedAt: focus.id, type: curType });
        }
      }
      const after = await this.vault.read(destRel);

      const updatedRefs: { path: string; text: string; mtimeMs: number; hash: string }[] = [];
      for (const refPath of backlinkPaths) {
        if (refPath === rel || refPath === destRel) continue;
        const refRead = await this.vault.read(refPath).catch(() => null);
        if (!refRead) continue;
        const rewritten = rewriteWikilinks(refRead.text, mapper);
        if (rewritten === refRead.text) continue;
        try {
          await this.vault.write(refPath, rewritten, refRead.hash);
          const afterRef = await this.vault.read(refPath);
          updatedRefs.push({ path: refPath, text: afterRef.text, mtimeMs: afterRef.mtimeMs, hash: afterRef.hash });
        } catch (e) {
          if (!(e instanceof VaultError && e.code === "conflict")) throw e;
        }
      }

      this.index.tx(() => {
        if (destRel !== rel) this.index.removeNote(rel);
        this.index.upsertNote(destRel, after.text, { mtimeMs: after.mtimeMs, size: Buffer.byteLength(after.text) });
        for (const u of updatedRefs) this.index.upsertNote(u.path, u.text, { mtimeMs: u.mtimeMs, size: Buffer.byteLength(u.text) });
      });
      this.changed("note", destRel);
      this.queueAttachmentRefresh([destRel]);
      return { path: destRel, title: parsed.frontmatterError ? parsed.title : nextTitle, hash: after.hash, moved: destRel !== rel };
    });
  }

  /* ---------------- adjuntos de notas (JARV-49) ---------------- */

  /** Guarda una imagen/PDF en `Adjuntos/` (nombre legible y único) y prepara su texto para la búsqueda. */
  async addAttachment(data: Buffer, name: string): Promise<{ path: string; name: string; kind: AttachmentKind }> {
    const saved = await saveAttachment(this.vault, data, name);
    await this.attachmentIndexer.uploaded(saved.path, saved.hash, saved.kind, saved.mtimeMs, saved.size).catch(() => undefined);
    return { path: saved.path, name: saved.name, kind: saved.kind };
  }

  /** Espera a que terminen la indexación y extracción de adjuntos en segundo plano (pruebas/cierre). */
  async waitForAttachmentIndexing(): Promise<void> {
    await this.attachmentIndexer.idle();
  }

  /* ---------------- bases de datos ---------------- */

  /** Fila de la base: sus notas se leen siempre del índice, que es derivado (borrarlo y reindexar da lo mismo). */
  private databaseDef(rel: string): DatabaseDef {
    const n = this.index.getNote(rel);
    if (!n) throw new VaultError("not-found", "Base de datos no encontrada");
    if (n.type !== "database") throw new VaultError("invalid", "Esa nota no es una base de datos");
    return parseDatabase({ path: n.path, title: n.title, fm: n.fm });
  }

  /** `skip`: filas que quien consulta no debe ver (p. ej. carpetas excluidas del asistente); tampoco se cuentan. */
  listDatabases(opts: { skip?: (path: string) => boolean } = {}): { path: string; title: string; icon?: string; pinned?: true; source: DbSource; rows: number; views: View[]; warnings: string[] }[] {
    const all = this.index.noteRows().filter((r) => !opts.skip?.(r.path) || r.type === "database");
    return all.filter((r) => r.type === "database").map((r) => {
      const def = parseDatabase(r);
      const icon = typeof r.fm.icon === "string" && r.fm.icon ? r.fm.icon : undefined;
      return { path: def.path, title: def.title, ...(icon ? { icon } : {}), ...(r.fm.pinned === true ? { pinned: true as const } : {}), source: def.source, rows: all.filter((x) => matchesSource(def, x)).length, views: def.views, warnings: def.warnings };
    });
  }

  /** `view`: nombre de una vista guardada, o una vista ad hoc (filtros del momento sin guardar). Sin `view`, la primera. */
  queryDatabase(rel: string, view?: string | View, opts: { skip?: (path: string) => boolean } = {}): QueryResult & { database: { path: string; title: string; icon?: string; pinned?: true; source: DbSource; views: View[]; warnings: string[]; available: Column[] } } {
    const def = this.databaseDef(rel);
    const noteRow = this.index.getNote(rel)!;
    const icon = typeof noteRow.fm.icon === "string" && noteRow.fm.icon ? noteRow.fm.icon : undefined;
    let v: View;
    if (view === undefined) v = def.views[0];
    else if (typeof view === "string") {
      const found = def.views.find((x) => x.name === view);
      if (!found) throw new VaultError("not-found", `Vista «${view}» no encontrada`);
      v = found;
    } else v = this.validView(view);
    const rows = this.index.noteRows().filter((r) => !opts.skip?.(r.path) && matchesSource(def, r));
    return { ...queryRows(def, v, rows), database: { path: def.path, title: def.title, ...(icon ? { icon } : {}), ...(noteRow.fm.pinned === true ? { pinned: true as const } : {}), source: def.source, views: def.views, warnings: def.warnings, available: availableColumns(def, rows) } };
  }

  /** Personaliza título, icono y origen de filas (`source`) de una base sin editar el Markdown a mano. */
  async updateDatabaseMeta(
    rel: string,
    opts: { title?: string; icon?: string | null; source?: { folder?: unknown; type?: unknown; tags?: unknown } },
  ): Promise<NoteRow> {
    this.databaseDef(rel);
    return this.rewrite(rel, (text) => {
      try { return applyDatabaseMetaText(text, rel, opts).text; }
      catch (e) { throw e instanceof SchemaError ? new VaultError("invalid", e.message) : e; }
    });
  }

  /** Una vista llegada de fuera (API, asistente) se valida con el mismo parser tolerante: si algo se descartaría, se rechaza. */
  private validView(raw: unknown): View {
    const probe = parseDatabase({ path: "", title: "", fm: { views: [raw] } });
    if (probe.warnings.length || probe.views.length !== 1) throw new VaultError("invalid", probe.warnings[0] ?? "Vista inválida");
    return probe.views[0];
  }

  private databaseTemplate(name: string, t: DatabaseTemplate): { spec: Record<string, unknown>; body: string } {
    const table = (columns: string[], sort: unknown[] = []) => ({ name: "Tabla", kind: "table", columns, filter: [], sort, group: null });
    const board = (name: string, group: string, columns: string[]) => ({ name, kind: "board", columns, filter: [], sort: [], group });
    const byOrder = [{ prop: "Orden", dir: "asc" }];
    const spec: Record<string, unknown> =
      t === "tareas" ? {
        source: { type: "task" },
        properties: { status: { type: "select", options: ["todo", "doing", "done", "dropped"] }, due: { type: "date" }, priority: { type: "number" } },
        views: [table(["title", "status", "due", "priority"]), board("Tablero", "status", ["title", "due"])],
      } : t === "proyectos" ? {
        source: { type: "project" },
        properties: { status: { type: "select", options: ["active", "paused", "done"] } },
        views: [table(["title", "status"]), board("Por estado", "status", ["title"])],
      } : t === "libros" ? {
        source: { folder: "Libros/" },
        properties: { Estado: { type: "select", options: ["Quiero leer", "Leyendo", "Leído"] }, Autor: { type: "text" }, Nota: { type: "number" } },
        views: [table(["title", "Estado", "Autor", "Nota"]), board("Por estado", "Estado", ["title", "Autor"])],
      } : t === "hábitos" ? {
        source: { folder: "Hábitos/" },
        properties: { Hechos: { type: "multi" } },
        views: [{ name: "Semana", kind: "habits", columns: [], filter: [], sort: [], group: null, track: "Hechos" }, table(["title", "Hechos"])],
      } : t === "biblia" ? {
        source: { folder: "Biblia/" },
        properties: { Testamento: { type: "select", options: ["Antiguo", "Nuevo"] }, Capítulos: { type: "number" }, Leídos: { type: "number" }, Orden: { type: "number" } },
        views: [
          { name: "Progreso", kind: "progress", columns: [], filter: [], sort: byOrder, group: "Testamento", track: "Leídos", total: "Capítulos" },
          table(["title", "Testamento", "Leídos", "Capítulos"], byOrder),
        ],
      } : {
        source: { folder: `${sanitizeFileName(name)}/` },
        properties: {},
        views: [table(["title"])],
      };
    const body = t === "hábitos"
      ? `# ${name}\n\nCada hábito es una nota en «Hábitos/». Marca los días tocándolos, o díselo a Kio («hoy hice ejercicio»).\n`
      : t === "biblia"
        ? `# ${name}\n\nUn libro por nota en «Biblia/». Apunta los capítulos leídos tocando el libro, o díselo a Kio («he leído Juan 3»).\n`
        : `# ${name}\n\nBase de datos: las filas son notas Markdown; las vistas se guardan en las propiedades de este fichero.\n`;
    return { spec, body };
  }

  async createDatabase(opts: { name: string; template?: DatabaseTemplate }): Promise<NoteRow> {
    const name = opts.name.trim();
    if (!name) throw new VaultError("invalid", "Ponle un nombre a la base");
    const t = opts.template ?? "vacía";
    if (!DATABASE_TEMPLATES.includes(t)) throw new VaultError("invalid", `Plantilla desconocida: ${String(t)}`);
    if (t === "biblia" && this.index.listNotes({ prefix: "Biblia/", limit: 1 }).length) throw new VaultError("conflict", "Ya tienes los libros de la Biblia en «Biblia/»: abre esa base en vez de crear otra");
    const { spec, body } = this.databaseTemplate(name, t);
    const db = await this.createNote({ title: name, type: "database", fm: spec, body });
    if (t === "biblia") {
      for (const [i, b] of BIBLE_BOOKS.entries()) await this.createRow(db.path, { title: b.name, props: { Testamento: b.testament, Capítulos: b.chapters, Leídos: 0, Orden: i + 1 } });
    }
    return db;
  }

  /**
   * Operaciones equivalentes a create_database (base, filas de plantilla y filas pedidas) sin escribir nada.
   * Se usa para preparar un borrador que solo se aplica si el usuario lo confirma.
   */
  planCreateDatabaseOps(input: {
    name: string; template: DatabaseTemplate; folder?: string;
    properties: Record<string, { type: PropType; options?: string[] }>;
    columns: string[]; boardBy?: string;
    rows: { title: string; props: Record<string, unknown> }[];
  }): Op[] {
    const name = input.name.trim();
    if (!name) throw new VaultError("invalid", "Ponle un nombre a la base");
    const t = input.template;
    if (!DATABASE_TEMPLATES.includes(t)) throw new VaultError("invalid", `Plantilla desconocida: ${String(t)}`);
    if (t === "biblia" && this.index.listNotes({ prefix: "Biblia/", limit: 1 }).length) throw new VaultError("conflict", "Ya tienes los libros de la Biblia en «Biblia/»: abre esa base en vez de crear otra");
    const { spec, body } = this.databaseTemplate(name, t);
    const now = this.now();
    const taken = new Set<string>();
    const take = (rel: string): string => {
      const exists = (p: string) => taken.has(p) || this.vault.exists(p);
      let out = rel;
      if (exists(out)) {
        const ext = path.posix.extname(rel);
        const base = rel.slice(0, rel.length - ext.length);
        let i = 2;
        for (; i < 10_000; i++) { const cand = `${base}-${i}${ext}`; if (!exists(cand)) { out = cand; break; } }
        if (i >= 10_000) throw new VaultError("exists", `Sin nombre libre para ${rel}`);
      }
      taken.add(out);
      return out;
    };
    const title = name.trim() || "Sin título";
    const base = sanitizeFileName(title);
    const dbRel = take(`Bases/${base}.md`);
    const fm: Record<string, unknown> = { id: ulid(now.getTime()), type: "database" };
    if (base !== title) fm.title = title;
    Object.assign(fm, spec);
    fm.created = now.toISOString();
    let dbText = renderNote(fm, body);
    const custom = t === "vacía";
    if (custom || input.folder) {
      const extra: Record<string, unknown> = {};
      if (input.folder) extra.source = { folder: `${input.folder}/` };
      if (custom) {
        extra.properties = Object.fromEntries(Object.entries(input.properties).map(([k, p]) => [k, p.options ? { type: p.type, options: p.options } : { type: p.type }]));
        const views: unknown[] = [{ name: "Tabla", kind: "table", columns: input.columns, filter: [], sort: [], group: null }];
        if (input.boardBy) views.push({ name: `Por ${input.boardBy}`, kind: "board", columns: ["title"], filter: [], sort: [], group: input.boardBy });
        extra.views = views;
      }
      dbText = setFrontmatter(dbText, extra);
    }
    const ops: Op[] = [{ op: "create", path: dbRel, text: dbText }];
    const sourceFolder = input.folder ?? (t === "libros" ? "Libros" : t === "hábitos" ? "Hábitos" : t === "biblia" ? "Biblia" : custom ? sanitizeFileName(name) : undefined);
    const sourceType: "task" | "project" | null = t === "tareas" ? "task" : t === "proyectos" ? "project" : null;
    const rowOp = (titleRaw: string, props: Record<string, unknown>): Op => {
      const rowTitle = titleRaw.trim() || "Sin título";
      const safe = sanitizeFileName(rowTitle);
      const folder = sourceType === "task" ? FOLDERS.task : sourceType === "project" ? FOLDERS.project : (sourceFolder ?? FOLDERS.note);
      const rel = take(`${folder}/${safe}.md`);
      const rowFm: Record<string, unknown> = { id: ulid(now.getTime()), type: sourceType ?? "note" };
      if (safe !== rowTitle) rowFm.title = rowTitle;
      for (const [k, v] of Object.entries(props)) if (!RESERVED_PROPS.has(k) && k !== "title") rowFm[k] = v;
      if (sourceType === "task" && rowFm.status === undefined) rowFm.status = "todo";
      rowFm.created = now.toISOString();
      return { op: "create", path: rel, text: renderNote(rowFm, "") };
    };
    if (t === "biblia") {
      for (const [i, b] of BIBLE_BOOKS.entries()) ops.push(rowOp(b.name, { Testamento: b.testament, Capítulos: b.chapters, Leídos: 0, Orden: i + 1 }));
    }
    for (const r of input.rows) ops.push(rowOp(r.title, r.props ?? {}));
    return ops;
  }

  /** Operaciones equivalentes a edit_database (esquema, vista y retirada de vista) sin escribir nada. */
  async planEditDatabaseOps(
    rel: string,
    input: { schemaOps?: SchemaOp[]; view?: View | null; removeView?: string },
    opts: { skip?: (path: string) => boolean } = {},
  ): Promise<{ ops: Op[]; paths: string[] }> {
    this.databaseDef(rel);
    const cur = await this.vault.read(rel);
    const parsed = parseNote(cur.text, rel);
    if (parsed.frontmatterError) throw new VaultError("invalid", `El frontmatter de «${rel}» no es YAML válido`);
    const originals = new Map<string, { text: string; hash: string }>();
    const overlays = new Map<string, string>();
    originals.set(rel, { text: cur.text, hash: cur.hash });
    let dbText = cur.text;
    let currentFm = parsed.frontmatter;
    for (const op of input.schemaOps ?? []) {
      const { plan } = this.schemaPlan(rel, parsed.title, currentFm, op, opts.skip);
      dbText = setFrontmatter(dbText, { properties: plan.properties, ...(plan.views ? { views: plan.views } : {}) });
      currentFm = { ...currentFm, properties: plan.properties, ...(plan.views ? { views: plan.views } : {}) };
      for (const edit of plan.rowEdits) {
        let currentText = overlays.get(edit.path);
        if (currentText === undefined) {
          const r = await this.vault.read(edit.path);
          if (!originals.has(edit.path)) originals.set(edit.path, { text: r.text, hash: r.hash });
          currentText = r.text;
        }
        overlays.set(edit.path, applyRowEditToText(currentText, edit));
      }
    }
    if (input.view !== undefined && input.view !== null) {
      const v = this.validView(input.view);
      const fm = parseNote(dbText, rel).frontmatter;
      const raw = Array.isArray(fm.views) ? [...fm.views] as unknown[] : [];
      const i = raw.findIndex((x) => rawName(x) === v.name);
      if (i >= 0) raw[i] = v; else raw.push(v);
      dbText = setFrontmatter(dbText, { views: raw.length ? raw : null });
    }
    if (input.removeView !== undefined) {
      const fm = parseNote(dbText, rel).frontmatter;
      const raw = Array.isArray(fm.views) ? [...fm.views] as unknown[] : [];
      const next = raw.filter((x) => rawName(x) !== input.removeView);
      if (next.length === raw.length) throw new VaultError("not-found", `Vista «${input.removeView}» no encontrada`);
      dbText = setFrontmatter(dbText, { views: next.length ? next : null });
    }
    overlays.set(rel, dbText);
    const ops: Op[] = [];
    for (const [p, orig] of originals) {
      const final = overlays.get(p);
      if (final !== undefined && final !== orig.text) ops.push({ op: "update", path: p, before: orig.hash, text: final });
    }
    return { ops, paths: [...originals.keys()] };
  }

  /** Operaciones de renombrar/mover una o varias notas (título, carpeta y enlaces entrantes) sin escribir nada. */
  async planMoveNotesOps(moves: { path: string; title?: string; folder?: string }[]): Promise<Op[]> {
    if (!moves.length) return [];
    const originals = new Map<string, { text: string; hash: string }>();
    const overlays = new Map<string, string | null>();
    const movedTo = new Map<string, string>();
    const readOrig = async (rel: string): Promise<{ text: string; hash: string }> => {
      let o = originals.get(rel);
      if (!o) {
        const r = await this.vault.read(rel);
        o = { text: r.text, hash: r.hash };
        originals.set(rel, o);
      }
      return o;
    };
    const currentText = async (rel: string): Promise<string | null> => {
      if (overlays.has(rel)) return overlays.get(rel)!;
      if (!this.vault.exists(rel)) return null;
      const o = await readOrig(rel);
      return o.text;
    };
    const existsNow = (rel: string): boolean => overlays.has(rel) ? overlays.get(rel)! !== null : this.vault.exists(rel);
    const ops: Op[] = [];
    for (const spec of moves) {
      const curPath = movedTo.get(spec.path) ?? spec.path;
      const orig = await readOrig(curPath);
      const text = await currentText(curPath);
      if (text === null) throw new VaultError("not-found", `No existe: ${curPath}`);
      const relType = this.index.getNote(spec.path)?.type;
      if (relType === "block" || relType === "area") throw new VaultError("invalid", "Las actividades y áreas se renombran desde el Calendario");
      const parsed = parseNote(text, path.posix.basename(curPath));
      let plan;
      try { plan = planNoteRename(curPath, parsed.title, { ...(spec.title !== undefined ? { title: spec.title } : {}), ...(spec.folder !== undefined ? { folder: spec.folder } : {}) }, sanitizeFileName); }
      catch (e) { if (e instanceof RenamePlanError) throw new VaultError("invalid", e.message); throw e; }
      const { destRel, nextTitle, nextBase } = plan;
      const titleChanged = spec.title !== undefined && nextTitle !== parsed.title;
      if (destRel === curPath && !titleChanged) continue;
      if (destRel !== curPath && existsNow(destRel) && !(this.vault.exists(spec.path) && this.vault.isCaseRename(spec.path, destRel))) throw new VaultError("exists", `Ya existe una nota en ${destRel}`);
      let nextText = text;
      if (!parsed.frontmatterError && titleChanged) {
        nextText = setFrontmatter(nextText, { title: nextTitle });
        nextText = replaceLeadingHeading(nextText, parsed.title, nextTitle);
      }
      if (destRel !== curPath) nextText = rewriteAttachmentRelativePaths(nextText, curPath, destRel, (noteRel, raw) => resolveExistingNoteAttachment(this.vault.root, noteRel, raw));
      if (nextText !== text) {
        await readOrig(curPath);
        ops.push({ op: "update", path: curPath, before: orig.hash, text: nextText });
      }
      const refs = [...new Set(this.index.backlinks(spec.path).map((b) => b.path))].filter((p) => p !== spec.path && p !== destRel);
      const mapper = createRenameLinkMapper(spec.path, parsed.title, destRel, nextBase, titleChanged ? nextTitle : parsed.title);
      for (const refPath of refs) {
        const refText = await currentText(refPath);
        if (refText === null) continue;
        const rewritten = rewriteWikilinks(refText, mapper);
        if (rewritten === refText) continue;
        const refOrig = await readOrig(refPath);
        ops.push({ op: "update", path: refPath, before: refOrig.hash, text: rewritten });
        overlays.set(refPath, rewritten);
      }
      if (destRel !== curPath) {
        ops.push({ op: "move", from: curPath, to: destRel, before: orig.hash });
        movedTo.set(curPath, destRel);
        if (spec.path !== curPath) movedTo.set(spec.path, destRel);
        overlays.set(curPath, null);
      }
      overlays.set(destRel, nextText);
    }
    return ops;
  }

  /** Añade o reemplaza (por nombre) una vista. Lo demás del frontmatter —incluidas vistas escritas a mano— se conserva tal cual. */
  async saveView(rel: string, view: View): Promise<NoteRow> {
    this.databaseDef(rel);
    const v = this.validView(view);
    return this.mutateViews(rel, (raw) => {
      const i = raw.findIndex((x) => rawName(x) === v.name);
      if (i >= 0) raw[i] = v; else raw.push(v);
      return raw;
    });
  }

  async deleteView(rel: string, name: string): Promise<NoteRow> {
    this.databaseDef(rel);
    return this.mutateViews(rel, (raw) => {
      const next = raw.filter((x) => rawName(x) !== name);
      if (next.length === raw.length) throw new VaultError("not-found", `Vista «${name}» no encontrada`);
      return next;
    });
  }

  /**
   * Cambia `views` partiendo del texto del fichero (no del índice, que puede ir por detrás de una edición externa)
   * y en serie, para que dos guardados simultáneos no se pisen.
   */
  private mutateViews(rel: string, fn: (raw: unknown[]) => unknown[]): Promise<NoteRow> {
    return this.rewrite(rel, (text) => {
      const views = parseNote(text, rel).frontmatter.views;
      const next = fn(Array.isArray(views) ? [...views] : []);
      return setFrontmatter(text, { views: next.length ? next : null });
    });
  }

  /** Plan de un cambio de esquema sobre el frontmatter `fm` de la base y las filas visibles (no toca disco). */
  private schemaPlan(rel: string, title: string, fm: Record<string, unknown>, op: SchemaOp, skip?: (path: string) => boolean): { plan: SchemaPlan; paths: string[] } {
    const def = parseDatabase({ path: rel, title, fm });
    const rows = this.index.noteRows().filter((r) => !skip?.(r.path) && matchesSource(def, r));
    let plan: SchemaPlan;
    try { plan = planSchemaOp({ properties: fm.properties, views: fm.views }, rows, op); }
    catch (e) { throw e instanceof SchemaError ? new VaultError("invalid", e.message) : e; }
    const paths = [rel, ...new Set(plan.rowEdits.map((e) => e.path).filter((p) => p !== rel))];
    return { plan, paths };
  }

  /** Qué tocaría un cambio de esquema, sin escribir nada. `paths`: la base y luego las filas editadas. */
  planDatabaseEdit(rel: string, op: SchemaOp, opts: { skip?: (path: string) => boolean } = {}): { paths: string[]; summary: string; affected: number } {
    this.databaseDef(rel);
    const n = this.index.getNote(rel)!;
    const { plan, paths } = this.schemaPlan(rel, n.title, n.fm, op, opts.skip);
    return { paths, summary: plan.summary, affected: paths.length - 1 };
  }

  /**
   * Aplica un cambio de esquema a la base y a sus filas como una sola operación: parte del texto del fichero de la base
   * (no del índice), calcula los textos nuevos de TODOS los ficheros antes de escribir ninguno, y si una escritura falla
   * restaura los ya escritos. `expect`: rutas que el cliente vio en la vista previa; si ahora salen otras, no se escribe.
   * `before`: el texto previo de cada fichero que sí se escribió (en orden de escritura).
   */
  async editDatabase(rel: string, op: SchemaOp, opts: { skip?: (path: string) => boolean; expect?: string[] } = {}): Promise<{ note: NoteRow; paths: string[]; summary: string; affected: number; before: Map<string, string | null> }> {
    this.databaseDef(rel);
    return this.vault.exclusive(async () => {
      const cur = await this.vault.read(rel);
      const parsed = parseNote(cur.text, rel);
      if (parsed.frontmatterError) throw new VaultError("invalid", `El frontmatter de «${rel}» no es YAML válido`);
      const { plan, paths } = this.schemaPlan(rel, parsed.title, parsed.frontmatter, op, opts.skip);
      if (opts.expect) {
        const extra = paths.filter((p) => !opts.expect!.includes(p));
        if (extra.length) throw new VaultError("conflict", `La base cambió desde la vista previa: ahora también afectaría a ${extra.join(", ")}`);
      }
      // Todos los textos nuevos, antes de escribir nada.
      const files: { path: string; before: string; hash: string; after: string }[] = [];
      for (const p of paths) {
        const f = p === rel ? cur : await this.vault.read(p);
        let after = f.text;
        try {
          if (p === rel) after = setFrontmatter(after, { properties: plan.properties, ...(plan.views ? { views: plan.views } : {}) });
          for (const e of plan.rowEdits) if (e.path === p) after = this.applyRowEdit(after, e);
        } catch (e) {
          throw new VaultError("invalid", `No se puede editar «${p}»: ${e instanceof Error ? e.message : String(e)}`);
        }
        files.push({ path: p, before: f.text, hash: f.hash, after });
      }
      const written: { path: string; text: string }[] = [];
      try {
        for (const f of files) {
          if (f.after === f.before) continue;
          await this.vault.write(f.path, f.after, f.hash);
          written.push({ path: f.path, text: f.before });
        }
      } catch (e) {
        // Cada fichero se restaura por separado: que uno falle no impide intentar los demás ni oculta el error original.
        const stuck: string[] = [];
        for (const w of written.reverse()) {
          try { await this.restoreSnapshot([w]); } catch { stuck.push(w.path); }
        }
        if (!stuck.length) throw e;
        const msg = e instanceof Error ? e.message : String(e);
        throw new VaultError(e instanceof VaultError ? e.code : "conflict", `No se pudo completar la edición («${msg}») y estas notas no se pudieron restaurar: ${stuck.join(", ")}`);
      }
      let note: NoteRow | undefined;
      for (const f of files) {
        const n = await this.reindexPath(f.path);
        if (f.path === rel) note = n;
        this.changed("note", f.path);
      }
      // Lo que había en cada fichero que se sobrescribió (leído con el hash que protegió la escritura): base exacta para Deshacer.
      return { note: note!, paths, summary: plan.summary, affected: paths.length - 1, before: new Map(written.map((w) => [w.path, w.text])) };
    });
  }

  private applyRowEdit(text: string, e: RowEdit): string {
    return applyRowEditToText(text, e);
  }

  /** Nueva fila: una nota normal en la carpeta/tipo de origen. `id`, `type` y `created` son del sistema y nunca se aceptan. */
  async createRow(rel: string, opts: { title: string; props?: Record<string, unknown> }): Promise<NoteRow> {
    return this.writeNew(() => this.buildRow(rel, opts));
  }

  /** Ruta y texto de la fila sin escribirla (lo usa el asistente para decidir entre aplicar y proponer). */
  buildRow(rel: string, opts: { title: string; props?: Record<string, unknown> }): { rel: string; text: string } {
    const def = this.databaseDef(rel);
    const s = def.source;
    if (s.folder === null && s.type === null && s.tags.length === 0) throw new VaultError("invalid", "La base no tiene origen: no se pueden crear filas");
    const fm: Record<string, unknown> = {};
    for (const [k, val] of Object.entries(opts.props ?? {})) {
      if (RESERVED_PROPS.has(k) || k === "title") continue;
      if (!isPlainValue(val)) throw new VaultError("invalid", `El valor de «${k}» debe ser texto, número, fecha, casilla o lista`);
      fm[k] = val;
    }
    if (s.tags.length && fm.tags === undefined) fm.tags = s.tags;
    if (s.type === "task" && fm.status === undefined) fm.status = "todo";
    return this.buildNote({
      title: opts.title, type: s.type ?? "note", fm,
      folder: s.folder !== null ? rowFolder(s.folder) : FOLDERS[s.type ?? "note"],
    });
  }

  /* ---------------- captura (Quick) ---------------- */

  async capture(input: string, opts: { projectPath?: string | null; natural?: boolean; /** Guardar literal aunque empiece por «recuérdame …». */ literal?: boolean; mobile?: { id: string; tag: string }; /** Identificador de la nota que se cree: reconoce un envío ya guardado. */ id?: string } = {}): Promise<CaptureResult> {
    if (!input.trim()) throw new VaultError("invalid", "Nada que capturar");
    let explicitProject: NoteRow | null = null;
    if (opts.projectPath !== undefined && opts.projectPath !== null) {
      const ref = opts.projectPath;
      const project = typeof ref === "string" && !/[\[\]#|\n\r]/.test(ref) ? this.index.getNote(ref) : null;
      if (project?.type !== "project") throw new VaultError("invalid", "El proyecto no existe o no es válido");
      explicitProject = project;
    }
    const now = this.now();
    const today = localDate(now);
    const p = parseCapture(input, today, opts.natural, now, { reminder: opts.literal !== true });
    if (!p.title) throw new VaultError("invalid", "Nada que capturar");
    const focus = this.focusState();
    const parkedId = focus.active ? focus.id! : null;
    const warnings = p.unparsed.map((u) => `No entendí la fecha «${u}»`);

    if (p.kind === "decision") {
      const proj = explicitProject ?? this.pickProject(p.projectQuery, focus);
      if (!proj) throw new VaultError("invalid", "¿De qué proyecto? Usa @proyecto o inicia un foco");
      await this.addDecision(proj.path, p.text);
      return { kind: "decision", path: proj.path, message: `Decisión añadida a «${proj.title}»`, parked: false, warnings };
    }

    if (p.kind === "task") {
      const proj = explicitProject ?? (p.projectQuery ? this.findProject(p.projectQuery) : focus.active && focus.projectPath ? this.index.getNote(focus.projectPath) : null);
      if (!explicitProject && p.projectQuery && !proj) warnings.push(`No encontré el proyecto «${p.projectQuery}»`);
      const fm: Record<string, unknown> = { status: "todo" };
      if (proj) fm.project = `[[${proj.path.replace(/\.md$/i, "")}]]`;
      const rule = p.repeat ? parseRepeat(p.repeat) : null;
      const due = p.due ?? (rule ? firstDue(rule, today) : null);
      if (due) fm.due = due;
      if (p.remind && due) fm.remind = p.remind;
      if (rule) fm.repeat = formatRepeat(rule);
      if (p.badRepeat) warnings.push(`No entendí la repetición «${p.badRepeat}»: la tarea se guardó sin repetir`);
      if (p.priority) fm.priority = p.priority;
      // Captura desde el iPhone: el id de la operación evita duplicar la tarea si se reenvía.
      if (opts.mobile) fm.id = opts.mobile.id;
      else if (opts.id) fm.id = opts.id;
      const note = await this.createNote({ title: p.title, type: "task", fm, parked: parkedId });
      await this.log.record("capture", note.path, { kind: "task", project: proj?.path ?? null });
      const when = due ? `${due}${p.remind ? ` a las ${p.remind}` : ""}` : "";
      return { kind: "task", path: note.path, message: `Tarea creada${due ? ` para ${when}` : ""}${rule ? ` (se repite ${formatRepeat(rule)})` : ""}`, parked: !!parkedId, warnings };
    }

    const type: NoteType = p.kind === "note" ? "note" : "capture";
    const body = p.text !== p.title ? p.text + "\n" : "";
    const fm = type === "capture" && opts.mobile ? { id: opts.mobile.id, mobile_capture: opts.mobile.tag } : opts.id ? { id: opts.id } : undefined;
    const note = await this.createNote({ title: p.title, type, body, fm, parked: type === "capture" ? parkedId : null });
    await this.log.record("capture", note.path, { kind: p.kind });
    return {
      kind: p.kind, path: note.path, parked: type === "capture" && !!parkedId, warnings,
      message: type === "capture" ? (parkedId ? "Guardado para después del foco" : "Guardado en Bandeja") : "Nota creada",
    };
  }

  /* ---------------- tareas ---------------- */

  /** Propiedades que implica un cambio de estado de tarea (done_at solo al completarla). */
  taskStatusProps(status: TaskStatus): Record<string, unknown> {
    return { status, done_at: status === "done" ? this.now().toISOString() : null };
  }

  async setTaskStatus(rel: string, status: TaskStatus): Promise<SavedTask> {
    const note = await this.setProps(rel, this.taskStatusProps(status));
    await this.log.record("task.status", rel, { status, project: this.projectOf(note) });
    return note;
  }

  /**
   * Crea una tarea con el título tal cual (no pasa por la sintaxis de captura: «mañana», «p1», «#etiqueta» o «@proyecto» son texto).
   * Fecha, estimación (minutos) y proyecto son opcionales; todo se valida antes de escribir.
   */
  async createTask(input: TaskInput): Promise<NoteRow> {
    const title = taskTitle(input.title);
    const props = this.taskProps(input);
    if (props.remind !== undefined && props.remind !== null && (typeof props.due !== "string" || !props.due)) {
      throw new VaultError("invalid", "Para el aviso indica también la fecha (due)");
    }
    const note = await this.createNote({ title, type: "task", fm: { status: "todo", ...props } });
    await this.log.record("capture", note.path, { kind: "task", project: this.projectOf(note) });
    return note;
  }

  /**
   * Edita una tarea en el sitio: solo cambia lo indicado (`null` quita fecha, estimación o proyecto) y conserva el resto del Markdown.
   * Un valor igual al actual no escribe nada; con un `hash` viejo falla sin cambiar el fichero.
   */
  async updateTask(rel: string, changes: Partial<TaskInput>, hash: string): Promise<SavedTask> {
    const note = this.index.getNote(rel);
    if (!note || note.type !== "task" || note.fmError) throw new VaultError("invalid", "No es una tarea válida");
    const props = this.taskProps(changes);
    if (changes.status !== undefined) {
      if (changes.status === note.fm.status) { delete props.status; delete props.done_at; }
      else Object.assign(props, this.taskStatusProps(changes.status));
    }
    if (changes.title !== undefined) props.title = taskTitle(changes.title);
    const current = (key: string) => (note.fm[key] === undefined || note.fm[key] === null ? null : note.fm[key]);
    // Quitar la fecha quita también su aviso; un aviso necesita fecha.
    if ("due" in props && props.due === null && !("remind" in props) && current("remind") !== null) props.remind = null;
    const finalDue = "due" in props ? props.due : current("due");
    if ("remind" in props && props.remind !== null && (typeof finalDue !== "string" || !finalDue)) {
      throw new VaultError("invalid", "Para el aviso indica también la fecha (due)");
    }
    for (const key of ["title", "due", "remind", "estimate", "priority", "area"]) if (key in props && (props[key] ?? null) === (key === "title" ? note.title : current(key))) delete props[key];
    // El mismo proyecto escrito de otra forma (`[[Título]]` de una captura) no cuenta como cambio.
    if ("project" in props && (props.project === null ? !current("project") : this.projectOf(note) === this.index.resolve(relationTarget(props.project) ?? ""))) delete props.project;
    // El hash se exige antes de decidir que no hay nada que escribir: un cambio nulo con un hash viejo también es un conflicto.
    if (typeof hash !== "string" || !hash) throw new VaultError("invalid", "Falta el hash de la tarea");
    const cur = await this.vault.read(rel);
    if (cur.hash !== hash) throw new VaultError("conflict", "La tarea cambió: recargá antes de modificarla");
    if (!Object.keys(props).length) return note;
    let text: string;
    try { text = setFrontmatter(cur.text, props); } catch (e) { throw new VaultError("invalid", (e as Error).message); }
    const saved = await this.saveNote(rel, text, hash);
    return withRepeat(saved.note, saved.repeat);
  }

  /** Fecha y aviso que dejaría posponer una tarea (sin escribir); valida que sea una tarea y que la acción se pueda aplicar. */
  planPostpone(rel: string, action: PostponeAction): { due: string | null; remind?: string | null } {
    const note = this.index.getNote(rel);
    if (!note || note.type !== "task" || note.fmError) throw new VaultError("invalid", "No es una tarea válida");
    const due = typeof note.fm.due === "string" ? note.fm.due : null;
    try { return postponeTaskSchedule(due, parseRemind(note.fm.remind), action, this.now()); }
    catch (e) { throw new VaultError("invalid", e instanceof Error ? e.message : String(e)); }
  }

  /** Posponer mueve fecha y aviso de la tarea; usa el mismo control de conflictos (hash) que cualquier edición. */
  async postponeTask(rel: string, action: PostponeAction, hash: string): Promise<SavedTask> {
    return this.vault.exclusive(async () => {
      const note = this.index.getNote(rel);
      if (!note || note.type !== "task" || note.fmError) throw new VaultError("invalid", "No es una tarea válida");
      if (typeof hash !== "string" || !hash) throw new VaultError("invalid", "Falta el hash de la tarea");
      const cur = await this.vault.read(rel);
      if (cur.hash !== hash) throw new VaultError("conflict", "La tarea cambió: recargá antes de modificarla");
      const fm = parseNote(cur.text, rel).frontmatter;
      const due = typeof fm.due === "string" ? fm.due : null;
      let schedule: { due: string | null; remind?: string | null };
      try { schedule = postponeTaskSchedule(due, parseRemind(fm.remind), action, this.now()); }
      catch (e) { throw new VaultError("invalid", e instanceof Error ? e.message : String(e)); }
      const changes: Partial<TaskInput> = { due: schedule.due };
      if ("remind" in schedule) changes.remind = schedule.remind ?? null;
      return this.updateTask(rel, changes, hash);
    });
  }

  /** Propiedades validadas de fecha, estimación y proyecto (solo las presentes); el título lo trata cada operación. */
  private taskProps(input: Partial<TaskInput>): Record<string, unknown> {
    const props: Record<string, unknown> = {};
    if (input.status !== undefined) {
      if (!["todo", "doing", "done", "dropped"].includes(input.status)) throw new VaultError("invalid", "Estado inválido");
      Object.assign(props, this.taskStatusProps(input.status));
    }
    if (input.priority !== undefined) {
      if (input.priority !== null && ![1, 2, 3].includes(input.priority)) throw new VaultError("invalid", "La prioridad debe ser 1, 2 o 3");
      props.priority = input.priority;
    }
    if (input.areaPath !== undefined) {
      const ref = input.areaPath;
      const area = typeof ref === "string" && !/[\[\]#|\n\r]/.test(ref) ? this.areas.get(ref) : null;
      if (ref !== null && !area) throw new VaultError("invalid", "El área no existe o no es válida");
      props.area = area ? "[[" + area.path.replace(/\.md$/i, "") + "]]" : null;
    }
    if (input.due !== undefined) props.due = input.due === null ? null : taskDue(input.due);
    if (input.remind !== undefined) props.remind = input.remind === null ? null : taskRemind(input.remind);
    if (input.estimate !== undefined) props.estimate = input.estimate === null ? null : taskMinutes(input.estimate);
    if (input.projectPath !== undefined) {
      const ref = input.projectPath;
      const project = typeof ref === "string" && !/[\[\]#|\n\r]/.test(ref) ? this.index.getNote(ref) : null;
      if (ref !== null && project?.type !== "project") throw new VaultError("invalid", "El proyecto no existe o no es válido");
      props.project = project ? "[[" + project.path.replace(/\.md$/i, "") + "]]" : null;
    }
    return props;
  }

  private projectOf(note: NoteRow): string | null {
    if (note.type === "project") return note.path;
    const t = relationTarget(note.fm.project);
    return t ? this.index.resolve(t) : null;
  }

  /* ---------------- proyectos ---------------- */

  findProject(query: string): NoteRow | null {
    const q = normKey(query);
    if (!q) return null;
    let best: { n: NoteRow; s: number } | null = null;
    for (const p of this.index.listNotes({ type: "project", limit: 500 })) {
      const full = this.index.getNote(p.path)!;
      if (full.fm.status === "done") continue;
      const al = Array.isArray(full.fm.aliases) ? full.fm.aliases.map(String) : [];
      const s = Math.max(...[p.title, ...al].map((n) => fuzzyScore(q, normKey(n))));
      if (s > 0 && (!best || s > best.s)) best = { n: full, s };
    }
    return best?.n ?? null;
  }

  private pickProject(query: string | null, focus: FocusState): NoteRow | null {
    if (query) return this.findProject(query);
    if (focus.active && focus.projectPath) return this.index.getNote(focus.projectPath);
    return null;
  }

  /** Ruta y texto de un proyecto, sin escribir (plantilla por tipo de proyecto o la de proyecto si existe). */
  async planProject(title: string, opts: { kind?: string | null; template?: string | null; templateSkip?: (rel: string) => boolean; plainBody?: string } = {}): Promise<{ rel: string; text: string }> {
    const kind = typeof opts.kind === "string" ? opts.kind.trim() : "";
    const fm: Record<string, unknown> = { status: "active", ...(kind ? { kind } : {}) };
    let template: string | null = opts.template ?? null;
    if (!template) {
      template = (kind ? await this.resolveDefaultTemplate(`project:${kind}`, opts.templateSkip) : null)
        ?? await this.resolveDefaultTemplate("project", opts.templateSkip);
    }
    if (!template) {
      return this.buildNote({ title, type: "project", fm, body: opts.plainBody ?? `# ${title}\n\n## Objetivo\n\n## Decisiones\n\n## Bitácora\n` });
    }
    return this.planNewNote({ title, type: "project", fm, template, project: title, templateSkip: opts.templateSkip });
  }

  /** Crea un proyecto; `kind` es su tipo y elige la plantilla `project:<tipo>` si existe (o la de proyecto). */
  async createProject(title: string, opts: { kind?: string | null; template?: string | null; templateSkip?: (rel: string) => boolean; plainBody?: string } = {}): Promise<NoteRow> {
    return this.writeNew(() => this.planProject(title, opts));
  }

  /** Texto resultante de añadir una entrada a «Decisiones» o «Bitácora» (sin escribir). */
  async withEntry(projectPath: string, kind: "decision" | "checkpoint", text: string): Promise<{ before: string; next: string }> {
    const d = this.now();
    const cur = await this.vault.read(projectPath);
    const { fmText, body } = splitFrontmatter(cur.text);
    const [section, item] = kind === "decision" ? ["Decisiones", `${localDate(d)} — ${decisionText(text)}`] : ["Bitácora", `${localDate(d)} ${localTime(d)} — ${text}`];
    return { before: cur.hash, next: (fmText === null ? "" : `---\n${fmText}\n---\n`) + appendToSection(body, section, item) };
  }

  private async writeEntry(projectPath: string, kind: "decision" | "checkpoint", text: string, meta: { sessionId?: string } = {}): Promise<void> {
    await this.vault.exclusive(async () => {
      const { before, next } = await this.withEntry(projectPath, kind, text);
      await this.vault.write(projectPath, next, before);
      await this.reindexPath(projectPath);
    });
    await this.log.record(kind, projectPath, { text, project: projectPath, ...meta });
    this.changed("note", projectPath);
  }

  /** Decisión de un proyecto. `sessionId`: la conversación con Kio de la que sale, para poder volver a ella. */
  async addDecision(projectPath: string, text: string, meta: { sessionId?: string } = {}): Promise<void> {
    await this.writeEntry(projectPath, "decision", decisionText(text), meta);
  }

  /** Texto de `Kio/Decisiones.md` con una decisión general más (sin escribir); `before` es null si la nota aún no existe. */
  async withGeneralDecision(text: string): Promise<{ before: string | null; next: string }> {
    const d = this.now();
    // Se lee en vez de mirar si existe: dentro de un borrador puede estar pendiente de crear.
    const cur = await this.vault.read(DECISIONS_NOTE).catch((e: unknown) => {
      if (e instanceof VaultError && e.code === "not-found") return null;
      throw e;
    });
    const { fmText, body } = splitFrontmatter(cur?.text ?? DECISIONS_NOTE_TEXT);
    const next = (fmText === null ? "" : `---\n${fmText}\n---\n`) + appendToSection(body, DECISIONS_SECTION, `${localDate(d)} ${localTime(d)} — ${decisionText(text)}`);
    return { before: cur?.hash ?? null, next };
  }

  /** Decisión que no es de ningún proyecto: va al registro general `Kio/Decisiones.md` (lo crea si hace falta). */
  async addGeneralDecision(raw: string, meta: { sessionId?: string } = {}): Promise<void> {
    const text = decisionText(raw);
    await this.vault.exclusive(async () => {
      const { before, next } = await this.withGeneralDecision(text);
      await this.vault.write(DECISIONS_NOTE, next, before);
      await this.reindexPath(DECISIONS_NOTE);
    });
    await this.log.record("decision", DECISIONS_NOTE, { text, ...meta });
    this.changed("note", DECISIONS_NOTE);
  }

  async addCheckpoint(projectPath: string, text: string): Promise<void> {
    await this.writeEntry(projectPath, "checkpoint", text);
  }

  projectLastTouch(projectPath: string): string | null {
    return this.index.lastActivity([projectPath]).get(projectPath) ?? null;
  }

  resume(projectPath: string): ResumeCard | null {
    return this.resumeWith(projectPath, this.projectLastTouch(projectPath));
  }

  private resumeWith(projectPath: string, lastActivity: string | null): ResumeCard | null {
    const p = this.index.getNote(projectPath);
    if (!p) return null;
    const bitacora = sectionItems(p.body, "Bitácora");
    let lastCheckpoint: ResumeCard["lastCheckpoint"] = null;
    const lastLine = bitacora[bitacora.length - 1];
    if (lastLine) {
      const m = /^(\d{4}-\d{2}-\d{2}(?:\s\d{2}:\d{2})?)\s+[—-]\s+(.*)$/.exec(lastLine);
      lastCheckpoint = m ? { ts: m[1], text: m[2] } : { ts: null, text: lastLine };
    }
    const decisions = sectionItems(p.body, "Decisiones").slice(-3).reverse();
    const open = this.index
      .tasks({ projectPath, status: ["todo", "doing"] })
      .filter((t) => !this.isParked(t))
      .sort((a, b) => (a.status === "doing" ? -1 : 0) - (b.status === "doing" ? -1 : 0) || (a.due ?? "9999").localeCompare(b.due ?? "9999") || (a.priority ?? 9) - (b.priority ?? 9));
    const related = new Map<string, { path: string; title: string; mtime: number }>();
    const add = (path: string) => {
      const n = this.index.getNote(path);
      if (n && n.type !== "task" && n.path !== projectPath) related.set(path, { path, title: n.title, mtime: n.mtime });
    };
    this.index.backlinks(projectPath).forEach((b) => add(b.path));
    this.index.outgoing(projectPath).forEach((o) => o.path && add(o.path));
    const touched = [...related.values()].sort((a, b) => b.mtime - a.mtime).slice(0, 5).map(({ path, title }) => ({ path, title }));
    const idleDays = lastActivity ? Math.max(0, diffDays(localDate(new Date(lastActivity)), this.today_())) : null;
    return {
      project: { path: p.path, title: p.title, status: String(p.fm.status ?? "active"), ...(p.fm.pinned === true ? { pinned: true as const } : {}) },
      idleDays, lastActivity, lastCheckpoint, decisions, open, touched,
    };
  }

  /* ---------------- foco ---------------- */

  focusState(): FocusState {
    const ev = this.index.events({ kinds: ["focus.start", "focus.end"], limit: 1 })[0];
    if (!ev || ev.kind === "focus.end") return { active: false };
    const d = ev.data as { task?: string | null; project?: string | null; taskUid?: string | null; projectUid?: string | null };
    const task = this.resolveFocusTarget(ev.ts, "task", d.task, d.taskUid);
    const project = this.resolveFocusTarget(ev.ts, "project", d.project, d.projectUid);
    return {
      active: true, id: ev.ts, startedAt: ev.ts,
      taskPath: task?.path ?? null, taskTitle: task?.title ?? null,
      projectPath: project?.path ?? null, projectTitle: project?.title ?? null,
    };
  }

  private resolveFocusTarget(startedAt: string, type: "task" | "project", rel?: string | null, uid?: string | null): NoteRow | null {
    if (!rel) return null;
    // Los focos anteriores y las notas importadas pueden depender solo de la ruta.
    const knownPath = uid ? rel : this.index.focusMovedPath(startedAt, type) ?? rel;
    const current = this.index.getNote(knownPath);
    const note = uid && current?.uid !== uid ? this.index.getNoteByUid(uid) : current;
    return note?.type === type ? note : null;
  }

  private isParked(t: TaskRow): boolean {
    const f = this.focusState();
    return !!t.focus && f.active && t.focus === f.id;
  }

  async startFocus(opts: { taskPath?: string; projectPath?: string }): Promise<FocusState> {
    if (this.focusState().active) throw new VaultError("invalid", "Ya hay una sesión de foco activa");
    let task: NoteRow | null = null;
    let project: string | null = opts.projectPath ?? null;
    if (opts.taskPath) {
      task = this.index.getNote(opts.taskPath);
      if (!task || task.type !== "task") throw new VaultError("not-found", "Tarea no encontrada");
      project = this.projectOf(task);
      if ((task.fm.status ?? "todo") === "todo") task = await this.setTaskStatus(task.path, "doing");
    }
    if (!task && !project) throw new VaultError("invalid", "Elige una tarea o un proyecto");
    await this.log.record("focus.start", task?.path ?? project, {
      task: task?.path ?? null, taskUid: task?.uid ?? null,
      project, projectUid: project ? this.index.getNote(project)?.uid ?? null : null,
    });
    this.changed("focus", null);
    return this.focusState();
  }

  async endFocus(opts: { checkpoint?: string; done?: boolean } = {}): Promise<{ minutes: number }> {
    const f = this.focusState();
    if (!f.active) throw new VaultError("invalid", "No hay foco activo");
    const minutes = Math.max(0, Math.round((this.now().getTime() - new Date(f.startedAt!).getTime()) / 60_000));
    const cp = opts.checkpoint?.trim();
    if (cp && f.projectPath) await this.addCheckpoint(f.projectPath, cp);
    if (opts.done && f.taskPath) await this.setTaskStatus(f.taskPath, "done");
    await this.log.record("focus.end", f.taskPath ?? f.projectPath ?? null, {
      task: f.taskPath ?? null, project: f.projectPath ?? null, minutes, checkpoint: cp ?? null,
    });
    this.changed("focus", null);
    return { minutes };
  }

  /* ---------------- Hoy ---------------- */

  inbox(): NoteRow[] {
    const f = this.focusState();
    return this.index
      .listNotes({ type: "capture", limit: 500 })
      .map((n) => this.index.getNote(n.path)!)
      .filter((n) => !(f.active && n.fm.parked === f.id))
      .sort((a, b) => b.mtime - a.mtime);
  }

  async dayFocusPaths(date: string): Promise<Set<string>> {
    const j = this.index.getNote(`${FOLDERS.journal}/${date}.md`);
    const out = new Set<string>();
    const fm = j?.fm.focus;
    for (const x of Array.isArray(fm) ? fm : fm ? [fm] : []) {
      const t = relationTarget(x);
      const p = t ? this.index.resolve(t) : null;
      if (p) out.add(p);
    }
    return out;
  }

  /** Tareas abiertas que tocan hoy (vencidas, de hoy o elegidas para hoy), la más urgente primero. `doing`: también las que están en curso. */
  private async rankedToday(o: { doing?: boolean } = {}) {
    const date = this.today_();
    const focus = this.focusState();
    const projects = this.index.listNotes({ type: "project", limit: 500 }).filter((p) => {
      const s = this.index.getNote(p.path)!.fm.status;
      return !s || s === "active";
    });
    const cutoff = addDays(date, -2);
    const hot = new Set<string>();
    const touch = this.index.lastActivity(projects.map((p) => p.path));
    for (const p of projects) {
      const t = touch.get(p.path) ?? null;
      if (t && localDate(new Date(t)) >= cutoff) hot.add(p.path);
    }
    const dayFocus = await this.dayFocusPaths(date);
    const parked = (t: TaskRow) => !!focus.active && !!t.focus && t.focus === focus.id;
    const open = this.index.tasks({ status: ["todo", "doing"] }).filter((t) => !parked(t));
    const ranked = open
      .filter((t) => (t.due !== null && t.due <= date) || dayFocus.has(t.path) || (o.doing && t.status === "doing"))
      .map((t) => scoreTask(t, { today: date, hotProjects: hot, dayFocus }))
      .sort(compareSuggestions);
    return { date, focus, projects, touch, open, ranked };
  }

  /** Cómo se organiza el usuario. Se lee en cada uso: es un fichero pequeño y puede cambiar en cualquier momento. */
  async profile(): Promise<Profile> {
    return parseProfile(await this.vault.readInternal(PROFILE_FILE));
  }

  /** Sustituye el perfil entero; lo que no venga queda como «no lo sé». */
  async setProfile(raw: unknown): Promise<Profile> {
    const profile = validateProfile(raw);
    await this.vault.writeInternal(PROFILE_FILE, JSON.stringify(profile, null, 2) + "\n");
    this.changed("profile", null);
    return profile;
  }

  /** Propuesta para repartir las tareas de hoy en los huecos de la agenda. No escribe nada. */
  async dayPlan(o: { skip?: (path: string) => boolean; anyDay?: boolean } = {}): Promise<DayPlan> {
    const profile = await this.profile();
    const { date, ranked } = await this.rankedToday({ doing: true });
    const tasks = ranked.map((r) => r.task)
      .filter((t) => !o.skip?.(t.path) && !(t.projectPath && o.skip?.(t.projectPath)))
      .map((t) => ({ ...t, estimate: taskEstimate(this.index.getNote(t.path)?.fm.estimate) }));
    const schedule = profile.schedule && o.anyDay ? { ...profile.schedule, days: [1, 2, 3, 4, 5, 6, 7] } : profile.schedule;
    return planDay({
      tasks, items: this.calendar.range(date, date).items, now: this.now(),
      ...(schedule ? { schedule } : {}),
      ...(profile.maxTasks !== undefined ? { maxTasks: profile.maxTasks } : {}),
    });
  }

  /** Guarda en el calendario los bloques elegidos del plan, con un solo Deshacer. Si algo cambió desde que se propuso, no escribe nada. */
  async applyDayPlan(date: string, slots: { taskPath: string; start: string; end: string }[]): Promise<{ created: string[]; undoId: string }> {
    return this.vault.exclusive(async () => {
      const changed = (why: string) => new VaultError("conflict", `${why}. No se ha guardado nada: revisa el plan actualizado.`);
      if (date !== this.today_()) throw changed("El plan era de otro día");
      const paths = new Set(slots.map((s) => s.taskPath));
      if (!slots.length || slots.length > 20 || paths.size !== slots.length) throw new VaultError("invalid", "El plan no es válido");
      const now = this.now();
      const items = this.calendar.range(date, date).items;
      const titles = new Map<string, string>();
      for (const s of slots) {
        let start: Date, end: Date;
        try { start = parseLocal(s.start); end = parseLocal(s.end); } catch (e) { throw new VaultError("invalid", (e as Error).message); }
        if (end <= start || !s.start.startsWith(date) || !s.end.startsWith(date)) throw new VaultError("invalid", "Las horas del plan no son válidas");
        if (end <= now) throw changed("Alguna de las horas ya ha pasado");
        const task = this.index.getNote(s.taskPath);
        const status = task?.fm.status ?? "todo";
        if (!task || task.type !== "task" || (status !== "todo" && status !== "doing")) throw changed("Alguna de las tareas ya no está pendiente");
        if (items.some((i) => i.taskPath === s.taskPath)) throw changed(`«${task.title}» ya está en el calendario de hoy`);
        titles.set(s.taskPath, task.title);
      }
      if (slotConflicts(slots, items)) throw changed("La agenda cambió y alguna hora ya está ocupada");

      const undo = new UndoStore(this);
      const created: string[] = [];
      const commit = () => undo.commit({ before: new Map() }, { sessionId: "ui", tool: "day-plan", summary: `Planificar el día (${created.length} ${created.length === 1 ? "bloque" : "bloques"})` }, created);
      try {
        for (const s of slots) created.push((await this.calendar.create({ id: ulid(), title: titles.get(s.taskPath)!, kind: "block", start: s.start, end: s.end, taskPath: s.taskPath })).path);
      } catch (e) {
        if (created.length) await undo.undo((await commit()).id);
        throw e;
      }
      return { created, undoId: (await commit()).id };
    });
  }

  async today(): Promise<TodayView> {
    const { date, focus, projects, touch, open, ranked } = await this.rankedToday();
    const resume = projects
      .sort((a, b) => (touch.get(b.path) ?? "").localeCompare(touch.get(a.path) ?? ""))
      .slice(0, 3)
      .map((p) => this.resumeWith(p.path, touch.get(p.path) ?? null)!)
      .filter(Boolean);
    const inbox = this.inbox();
    return {
      date, focus,
      suggestion: ranked[0] ?? null,
      alternatives: ranked.slice(1, 3),
      resume,
      inbox: { count: inbox.length, items: inbox.slice(0, 3).map((n) => ({ path: n.path, title: n.title })) },
      overdue: open.filter((t) => t.due && t.due < date).length,
      proposals: (await this.proposals.list("pending")).length,
    };
  }

  /* ---------------- diario ---------------- */

  async journal(date = this.today_(), opts: { templateSkip?: (rel: string) => boolean } = {}): Promise<NoteRow> {
    return this.vault.exclusive(async () => {
      const rel = `${FOLDERS.journal}/${date}.md`;
      const ex = this.index.getNote(rel);
      if (ex) return ex;
      const template = await this.resolveDefaultTemplate("journal", opts.templateSkip);
      if (!template) {
        // Sin plantilla: exactamente igual que siempre.
        await this.vault.write(rel, renderNote({ id: ulid(this.now().getTime()), type: "journal", created: this.now().toISOString() }, `# ${date}\n\n`), null);
      } else {
        const raw = await this.vault.read(template);
        const parsed = parseTemplate(raw.text, { title: date, date, time: localTime(this.now()), project: null });
        const fm: Record<string, unknown> = { ...templateProps(parsed.fm) };
        fm.id = ulid(this.now().getTime());
        fm.type = "journal";
        fm.created = this.now().toISOString();
        await this.vault.write(rel, renderNote(fm, parsed.body), null);
      }
      const n = await this.reindexPath(rel);
      this.changed("note", rel);
      return n;
    });
  }

  /* ---------------- propuestas ---------------- */

  /** Genera propuestas de triage para capturas de la Bandeja que aún no tienen una pendiente. */
  async refreshTriage(): Promise<Proposal[]> {
    const pending = await this.proposals.list("pending");
    const have = new Set(pending.map((p) => p.key));
    const captures = this.inbox().filter((c) => !have.has(`triage:${c.path}`));
    if (!captures.length) return [];
    const created: Proposal[] = [];
    for (const prov of this.providers) {
      if (!(await prov.available())) continue;
      const drafts = await prov.proposeTriage(triageInput(this.index, captures));
      for (const d of drafts) {
        if (d.key && have.has(d.key)) continue;
        const p = await this.proposals.create(d, this.now());
        await this.log.record("proposal.created", null, { id: p.id, title: p.title, source: p.source });
        created.push(p);
        if (d.key) have.add(d.key);
      }
      if (created.length) break; // el primer proveedor disponible que aporte, gana
    }
    if (created.length) this.changed("proposals", null);
    return created;
  }

  /* ---------------- IA opcional (modelo real) ---------------- */

  async aiConfig(): Promise<LlmConfig | null> {
    return parseLlmConfig(await this.vault.readInternal("ai.json"));
  }

  async setAiConfig(cfg: LlmConfig | null): Promise<void> {
    if (cfg) await this.vault.writeInternal("ai.json", JSON.stringify(cfg, null, 2) + "\n");
    else await this.vault.writeInternal("ai.json", "");
  }

  /** Capturas que se enviarían ahora (sin propuesta del modelo pendiente), con el payload exacto. */
  private async aiBatch() {
    const cfg = await this.aiConfig();
    if (!cfg) return null;
    const pending = new Set((await this.proposals.list("pending")).filter((p) => p.source.startsWith("llm:")).map((p) => p.key));
    const captures = this.inbox().filter((c) => !pending.has(`triage:${c.path}`)).slice(0, MAX_CAPTURES);
    const payload = buildPayload(cfg, triageInput(this.index, captures));
    return payload ? { cfg, captures, payload } : null;
  }

  /** Lo que se enviaría al modelo ahora mismo, byte a byte. No hace ninguna petición. */
  async aiPreview(): Promise<LlmPayload | null> {
    return (await this.aiBatch())?.payload ?? null;
  }

  /** Envía al modelo SOLO si el payload coincide con el que el usuario vio (`hash`). Devuelve propuestas pendientes. */
  async llmTriage(hash: string, fetchImpl?: typeof fetch): Promise<Proposal[]> {
    const batch = await this.aiBatch();
    if (!batch) throw new VaultError("invalid", "IA no configurada o Bandeja vacía");
    const { cfg, captures, payload } = batch;
    if (payload.hash !== hash) throw new VaultError("conflict", "La Bandeja o la configuración cambió: revisa de nuevo qué se enviaría");
    await this.log.record("ai.request", null, { endpoint: payload.endpoint, model: payload.model, local: payload.local, captures: captures.length, hash });
    const drafts = await new LlmProvider(cfg, fetchImpl).proposeTriage(triageInput(this.index, captures));
    const pending = await this.proposals.list("pending");
    const created: Proposal[] = [];
    for (const d of drafts) {
      for (const old of pending.filter((p) => p.key === d.key && !p.source.startsWith("llm:"))) {
        old.status = "rejected"; old.resolvedAt = this.now().toISOString(); old.error = "Sustituida por la propuesta del modelo";
        await this.proposals.save(old);
        await this.log.record("proposal.rejected", null, { id: old.id, title: old.title, reason: "sustituida por IA" });
      }
      const p = await this.proposals.create(d, this.now());
      await this.log.record("proposal.created", null, { id: p.id, title: p.title, source: p.source });
      created.push(p);
    }
    if (created.length) this.changed("proposals", null);
    return created;
  }

  /** Crea una propuesta pendiente (la usa el asistente cuando una escritura excede su nivel). */
  async createProposal(draft: ProposalDraft): Promise<Proposal> {
    const p = await this.proposals.create(draft, this.now());
    await this.log.record("proposal.created", null, { id: p.id, title: p.title, source: p.source });
    this.changed("proposals", null);
    return p;
  }

  /** Aplica una propuesta: valida TODOS los hashes antes de tocar nada y deja Deshacer para todo el lote. `owner`: el móvil que la confirma en su chat. */
  async applyProposal(id: string, opts: { sessionId?: string; turn?: string; undo?: boolean; owner?: string } = {}): Promise<Proposal> {
    return this.vault.exclusive(async () => {
      const p = await this.proposals.get(id);
      if (!p) throw new VaultError("not-found", "Propuesta no encontrada");
      if (p.status !== "pending") throw new VaultError("invalid", `La propuesta ya está ${p.status}`);

      const touched = new Set<string>();
      const beforeTexts = new Map<string, string | null>();
      const check = async (rel: string, before: string | null) => {
        if (touched.has(rel)) return;
        touched.add(rel);
        let cur: string | null = null;
        let text: string | null = null;
        let lossy = false;
        try { const r = await this.vault.read(rel); cur = r.hash; text = r.text; lossy = !!r.lossy; } catch (e) { if (!(e instanceof VaultError) || e.code !== "not-found") throw e; }
        if (before === null ? cur !== null : cur !== before) {
          throw new VaultError("conflict", `«${rel}» cambió desde que se hizo la propuesta; no se aplica nada`);
        }
        // Tampoco se mueve ni se borra: Deshacer la rehace desde el texto leído, ya sin sus acentos.
        if (lossy) throw notUtf8(rel);
        beforeTexts.set(rel, text);
      };
      try {
        for (const op of p.ops) {
          if (op.op === "create") await check(op.path, null);
          else if (op.op === "move") { await check(op.from, op.before); await check(op.to, null); touched.add(op.to); }
          else await check(op.path, op.before);
        }
        for (const op of p.ops) await this.runOp(op);
      } catch (e) {
        const conflict = e instanceof VaultError && e.code === "conflict";
        if (!conflict) { p.status = "failed"; p.error = (e as Error).message; p.resolvedAt = this.now().toISOString(); await this.proposals.save(p); }
        throw e;
      }
      let undoId: string | undefined;
      if (opts.undo !== false) {
        const rec = await new UndoStore(this, () => opts.owner).commit({ before: beforeTexts }, {
          sessionId: opts.sessionId ?? "ui",
          tool: "proposal",
          summary: p.title,
        });
        undoId = rec.id;
      }
      p.status = "applied";
      p.resolvedAt = this.now().toISOString();
      if (opts.turn) p.confirmedTurn = opts.turn;
      await this.proposals.save(p);
      await this.log.record("proposal.applied", null, { id: p.id, title: p.title, ...(undoId ? { undoId } : {}) });
      this.changed("proposals", null);
      return p;
    });
  }

  /** Actualiza un borrador pendiente (solo mientras siga pendiente). */
  async updateProposal(id: string, patch: { ops?: Op[]; title?: string; rationale?: string; summaries?: string[] }): Promise<Proposal> {
    return this.vault.exclusive(async () => {
      const p = await this.proposals.get(id);
      if (!p) throw new VaultError("not-found", "Propuesta no encontrada");
      if (p.status !== "pending") throw new VaultError("invalid", `La propuesta ya está ${p.status}`);
      if (patch.ops !== undefined) p.ops = patch.ops;
      if (patch.title !== undefined) p.title = patch.title;
      if (patch.rationale !== undefined) p.rationale = patch.rationale;
      if (patch.summaries !== undefined) p.summaries = patch.summaries;
      await this.proposals.save(p);
      this.changed("proposals", null);
      return p;
    });
  }

  /** Marca un borrador como fallido con un motivo (p. ej. el destino cambió al confirmar). */
  async failProposal(id: string, error: string): Promise<Proposal> {
    return this.vault.exclusive(async () => {
      const p = await this.proposals.get(id);
      if (!p) throw new VaultError("not-found", "Propuesta no encontrada");
      if (p.status !== "pending") throw new VaultError("invalid", `La propuesta ya está ${p.status}`);
      p.status = "failed";
      p.error = error;
      p.resolvedAt = this.now().toISOString();
      await this.proposals.save(p);
      await this.log.record("proposal.rejected", null, { id: p.id, title: p.title, error, failed: true });
      this.changed("proposals", null);
      return p;
    });
  }

  private async runOp(op: Op): Promise<void> {
    switch (op.op) {
      case "create":
        await this.vault.write(op.path, op.text, null);
        await this.reindexPath(op.path);
        break;
      case "update": {
        const cur = await this.vault.read(op.path).catch(() => null);
        await this.series.write(op.path, cur?.text ?? null, op.text, (text) => this.vault.write(op.path, text));
        await this.reindexPath(op.path);
        break;
      }
      case "setProp": {
        const cur = await this.vault.read(op.path);
        await this.series.write(op.path, cur.text, setFrontmatter(cur.text, op.props), (text) => this.vault.write(op.path, text));
        await this.reindexPath(op.path);
        break;
      }
      case "move": {
        const cur = await this.vault.read(op.from).catch(() => null);
        if (cur && op.from.toLowerCase().endsWith(".md")) {
          const rewritten = rewriteAttachmentRelativePaths(cur.text, op.from, op.to, (noteRel, raw) => resolveExistingNoteAttachment(this.vault.root, noteRel, raw));
          if (rewritten !== cur.text) await this.vault.write(op.from, rewritten, cur.hash);
        }
        await this.vault.move(op.from, op.to);
        this.index.tx(() => { this.index.removeNote(op.from); });
        await this.reindexPath(op.to);
        this.queueAttachmentRefresh([op.to]);
        break;
      }
      case "trash":
        await this.deleteNote(op.path);
        break;
    }
  }

  async rejectProposal(id: string): Promise<Proposal> {
    return this.vault.exclusive(async () => {
      const p = await this.proposals.get(id);
      if (!p) throw new VaultError("not-found", "Propuesta no encontrada");
      if (p.status !== "pending") throw new VaultError("invalid", `La propuesta ya está ${p.status}`);
      p.status = "rejected";
      p.resolvedAt = this.now().toISOString();
      await this.proposals.save(p);
      await this.log.record("proposal.rejected", null, { id: p.id, title: p.title });
      this.changed("proposals", null);
      return p;
    });
  }

  /** Contexto exacto que se entregaría a un modelo/agente para un proyecto (inspeccionable, sin memoria oculta). */
  contextFor(projectPath: string): { card: ResumeCard; notes: { path: string; title: string; excerpt: string }[] } | null {
    const card = this.resume(projectPath);
    if (!card) return null;
    const notes = card.touched.map((t) => ({
      ...t, excerpt: (this.index.getNote(t.path)?.body ?? "").replace(/\s+/g, " ").trim().slice(0, 400),
    }));
    return { card, notes };
  }

  async record(kind: EventKind, p: string | null, data: Record<string, unknown> = {}) {
    return this.log.record(kind, p, data);
  }
}
