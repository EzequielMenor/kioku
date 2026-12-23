// Copias automáticas, rotación verificada, restauración segura y preferencia local por ordenador (D-33).
import { spawn, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { constants as fsConstants, existsSync, readFileSync } from "node:fs";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { ensureVaultFormat, FORMAT_VERSION, FormatError, hasPendingFormatChanges, readVaultFormat } from "./format.ts";

export const INDEX_FILE = "kioku-copias.json";
export const INDEX_MARKER = "kioku-backups";
export const PREF_VERSION = 1;
/** Tope de copias marcadas con aviso (por anomalía): nunca se tocan las copias buenas para hacerle sitio. */
export const MAX_ANOMALY_BACKUPS = 3;

export const RETENTION = [
  { tier: "daily", label: "Diarias", keep: 7 },
  { tier: "weekly", label: "Semanales", keep: 4 },
  { tier: "monthly", label: "Mensuales", keep: 6 },
] as const;

export type RetentionTier = (typeof RETENTION)[number]["tier"];

const STAMP = "(\\d{4}-\\d{2}-\\d{2}T\\d{2}-\\d{2}-\\d{2}-\\d{3}Z)";
export const DAILY_BACKUP_RE = new RegExp(`^kioku-copia-${STAMP}\\.tar\\.gz$`);
export const PRERESTORE_BACKUP_RE = new RegExp(`^kioku-anterior-${STAMP}\\.tar\\.gz$`);

export type BackupKind = "daily" | "pre-restore";

export interface BackupEntry {
  name: string;
  kind: BackupKind;
  createdAt: string;
  size: number;
  notes: number;
  attachments: number;
  files: number;
  sha256: string;
  createdBy: "kioku";
  warning?: string | null;
  /** Avisos no bloqueantes (enlaces omitidos, secretos excluidos). No convierten la copia en anómala. */
  notices?: string[];
}

interface BackupIndexFile {
  marker: typeof INDEX_MARKER;
  version: 1;
  backups: BackupEntry[];
}

export interface RestoreNotice {
  completedAt: string;
  previousDir: string;
  previousBytes: number;
  howToRecover: string;
}

export interface PendingRestoreInfo {
  backupName: string | null;
  createdAt: string | null;
  preRestoreBackupName: string | null;
  restoredDir: string;
  phase: "prepared" | "old-moved";
}

export interface BackupPrefs {
  version: typeof PREF_VERSION;
  /** Id estable y aleatorio de esta bóveda en este ordenador (no viaja dentro de la bóveda). */
  vaultId?: string | null;
  folder: string | null;
  enabledAt: string | null;
  lastSuccessAt: string | null;
  lastAttemptAt: string | null;
  lastError: string | null;
  lastWarning: string | null;
  restoreNotice?: RestoreNotice | null;
}

export interface ForeignBackups {
  folder: string;
  entries: BackupEntry[];
}

export interface UnverifiedBackup {
  name: string;
  kind: BackupKind;
  createdAt: string;
  size: number | null;
  error: string;
}

export interface BackupStatus {
  configured: boolean;
  running: boolean;
  folder: string | null;
  /** Subcarpeta propia de esta bóveda/ordenador dentro de la carpeta elegida. */
  backupFolder: string | null;
  folderAvailable: boolean;
  folderError: string | null;
  lastSuccessAt: string | null;
  lastAttemptAt: string | null;
  lastError: string | null;
  lastWarning: string | null;
  stale: boolean;
  staleDays: number;
  staleMessage: string | null;
  retention: { tier: RetentionTier; label: string; keep: number }[];
  backups: BackupEntry[];
  foreignBackups: ForeignBackups[];
  unverifiedBackups: UnverifiedBackup[];
  pendingRestore: boolean;
  pendingRestoreInfo: PendingRestoreInfo | null;
  restoreNotice: RestoreNotice | null;
}

export class BackupError extends Error {
  status: number;
  code?: string;
  constructor(status: number, message: string, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export const backupSizeText = (bytes: number): string => {
  if (!Number.isFinite(bytes) || bytes < 0) return "—";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
};

export function stampUtc(date: Date): string {
  const iso = date.toISOString();
  const ms = iso.slice(20, 23);
  return `${iso.slice(0, 10)}T${iso.slice(11, 19).replaceAll(":", "-")}-${ms}Z`;
}

export function backupFileName(kind: BackupKind, date: Date): string {
  const stamp = stampUtc(date);
  return kind === "daily" ? `kioku-copia-${stamp}.tar.gz` : `kioku-anterior-${stamp}.tar.gz`;
}

export function matchesBackupPattern(name: string): BackupKind | null {
  if (DAILY_BACKUP_RE.test(name)) return "daily";
  if (PRERESTORE_BACKUP_RE.test(name)) return "pre-restore";
  return null;
}

/** Configuración propia de este ordenador (fuera de la bóveda y nunca expuesta al móvil). */
export function machineConfigDir(userHome = os.homedir(), env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string {
  const override = env.KIOKU_MACHINE_HOME?.trim();
  if (override) return path.resolve(override);
  if (platform === "darwin") return path.join(userHome, "Library", "Application Support", "Kioku");
  const xdg = env.XDG_CONFIG_HOME;
  return path.join(xdg && path.isAbsolute(xdg) ? xdg : path.join(userHome, ".config"), "kioku");
}

export function backupPrefsPathFor(vaultRoot: string, userHome = os.homedir(), env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string {
  const id = createHash("sha256").update(path.resolve(vaultRoot)).digest("hex").slice(0, 20);
  return path.join(machineConfigDir(userHome, env, platform), "backups", `${id}.json`);
}

/** Hora de inicio real del proceso (para distinguir reutilización de PID tras un corte). */
export function processStartTime(pid: number): string | null {
  try {
    const r = spawnSync("ps", ["-p", String(pid), "-o", "lstart="], { encoding: "utf8", timeout: 1500 });
    if (r.status !== 0) return null;
    const text = (r.stdout ?? "").trim();
    return text || null;
  } catch { return null; }
}

export function processStartToken(pid: number): string | null {
  const start = processStartTime(pid);
  return start ? createHash("sha1").update(start).digest("hex").slice(0, 12) : null;
}

/** ¿Sigue vivo ese pid y es el mismo proceso (misma hora de inicio)? */
export function sameProcessAlive(pid: number, recordedProcStart?: unknown): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); } catch (e) { if ((e as NodeJS.ErrnoException).code !== "EPERM") return false; }
  if (typeof recordedProcStart === "string" && recordedProcStart) {
    const current = processStartTime(pid);
    return !!current && current === recordedProcStart;
  }
  return true;
}

function hostTag(hostname = os.hostname()): string {
  return hostname.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 24) || "mac";
}

function folderLabelPart(value: string, max: number, fallback: string): string {
  const clean = value.normalize("NFC").replace(/[\\/:*?"<>|\u0000-\u001f]+/g, "-").replace(/\s+/g, " ").trim().replace(/^\.+/, "").slice(0, max).trim();
  return clean || fallback;
}

/** Nombre legible de la subcarpeta propia de una bóveda en un ordenador. */
export function vaultBackupFolderName(vaultRoot: string, vaultId: string, hostname = os.hostname()): string {
  const v = folderLabelPart(path.basename(path.resolve(vaultRoot)), 40, "kioku");
  const h = folderLabelPart(hostname.split(".")[0] || hostname, 24, "mac");
  return `${v}-${h}-${vaultId}`;
}

/** Marca de propietario en nombres temporales propios: ordenador, pid y hora de inicio del proceso. */
export function backupTempMarker(): string {
  const start = processStartTime(process.pid);
  const token = start ? createHash("sha1").update(start).digest("hex").slice(0, 12) : "unknown";
  return `k${hostTag()}.p${process.pid}.s${token}`;
}

function prefsDefault(): BackupPrefs {
  return { version: PREF_VERSION, vaultId: null, folder: null, enabledAt: null, lastSuccessAt: null, lastAttemptAt: null, lastError: null, lastWarning: null, restoreNotice: null };
}

function parseRestoreNotice(raw: unknown): RestoreNotice | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  if (typeof o.completedAt !== "string" || typeof o.previousDir !== "string" || typeof o.previousBytes !== "number" || !Number.isFinite(o.previousBytes) || typeof o.howToRecover !== "string") return null;
  return { completedAt: o.completedAt, previousDir: o.previousDir, previousBytes: Math.max(0, Math.floor(o.previousBytes)), howToRecover: o.howToRecover };
}

async function readPrefsFile(file: string): Promise<BackupPrefs> {
  let text: string;
  try { text = await fs.readFile(file, "utf8"); } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return prefsDefault();
    throw new BackupError(500, `No se pudo leer la configuración de copias: ${(e as Error).message}`);
  }
  try {
    const raw = JSON.parse(text) as Partial<BackupPrefs>;
    if (!raw || raw.version !== PREF_VERSION) throw new Error("versión desconocida");
    const strOrNull = (v: unknown) => (typeof v === "string" ? v : null);
    return {
      version: PREF_VERSION,
      vaultId: typeof raw.vaultId === "string" && /^[0-9a-f]{8,32}$/.test(raw.vaultId) ? raw.vaultId : null,
      folder: typeof raw.folder === "string" && raw.folder ? raw.folder : null,
      enabledAt: strOrNull(raw.enabledAt),
      lastSuccessAt: strOrNull(raw.lastSuccessAt),
      lastAttemptAt: strOrNull(raw.lastAttemptAt),
      lastError: strOrNull(raw.lastError),
      lastWarning: strOrNull(raw.lastWarning),
      restoreNotice: parseRestoreNotice(raw.restoreNotice),
    };
  } catch (e) {
    throw new BackupError(409, `La configuración de copias de este ordenador está dañada (${(e as Error).message}); no se ha cambiado nada.`);
  }
}

async function writePrefsFile(file: string, prefs: BackupPrefs): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.${Date.now()}.${randomUUID().slice(0, 6)}.tmp`;
  try {
    await fs.writeFile(tmp, JSON.stringify(prefs, null, 2) + "\n", { encoding: "utf8", mode: 0o600 });
    await fs.rename(tmp, file);
  } catch (e) {
    await fs.rm(tmp, { force: true }).catch(() => {});
    throw e;
  }
}

function entryValid(e: unknown): e is BackupEntry {
  if (!e || typeof e !== "object" || Array.isArray(e)) return false;
  const o = e as Record<string, unknown>;
  if (typeof o.name !== "string" || matchesBackupPattern(o.name) === null) return false;
  if (o.kind !== "daily" && o.kind !== "pre-restore") return false;
  if (matchesBackupPattern(o.name) !== o.kind) return false;
  if (typeof o.createdAt !== "string" || Number.isNaN(Date.parse(o.createdAt))) return false;
  for (const k of ["size", "notes", "attachments", "files"]) {
    if (typeof o[k] !== "number" || !Number.isInteger(o[k]) || (o[k] as number) < 0) return false;
  }
  if (typeof o.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(o.sha256)) return false;
  if (o.createdBy !== "kioku") return false;
  if (o.warning !== undefined && o.warning !== null && typeof o.warning !== "string") return false;
  if (o.notices !== undefined && (!Array.isArray(o.notices) || o.notices.some((n) => typeof n !== "string"))) return false;
  return true;
}

/** Lee el índice de copias de una carpeta. Ausente = sin copias; dañado = error sin tocar nada. */
export async function readBackupIndex(folder: string): Promise<BackupEntry[]> {
  const file = path.join(folder, INDEX_FILE);
  let text: string;
  try { text = await fs.readFile(file, "utf8"); } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw new BackupError(409, `No se pudo leer el índice de copias: ${(e as Error).message}`);
  }
  let raw: unknown;
  try { raw = JSON.parse(text); } catch {
    throw new BackupError(409, `El índice de copias de la carpeta está dañado (${INDEX_FILE}); no se borrará ni cambiará ningún archivo hasta revisarlo.`);
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new BackupError(409, `El índice de copias de la carpeta no tiene el formato esperado (${INDEX_FILE}).`);
  const o = raw as Partial<BackupIndexFile>;
  if (o.marker !== INDEX_MARKER || o.version !== 1 || !Array.isArray(o.backups)) {
    throw new BackupError(409, `El índice de copias de la carpeta no lo creó esta versión de Kioku (${INDEX_FILE}); no se tocará ningún archivo.`);
  }
  if (o.backups.some((e) => !entryValid(e))) throw new BackupError(409, `El índice de copias contiene entradas inválidas (${INDEX_FILE}); no se tocará ningún archivo.`);
  return o.backups.map((e) => ({ ...e }));
}

async function writeBackupIndex(folder: string, entries: BackupEntry[]): Promise<void> {
  const file = path.join(folder, INDEX_FILE);
  const tmp = path.join(folder, `.${INDEX_FILE}.${backupTempMarker()}.${randomUUID().slice(0, 6)}.tmp`);
  const data: BackupIndexFile = { marker: INDEX_MARKER, version: 1, backups: entries };
  try {
    await fs.writeFile(tmp, JSON.stringify(data, null, 2) + "\n", { encoding: "utf8", mode: 0o600 });
    await fs.rename(tmp, file);
  } catch (e) {
    await fs.rm(tmp, { force: true }).catch(() => {});
    throw e;
  }
}

/* ───────── rotación ───────── */

function localDateKey(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function localWeekKey(d: Date): string {
  const local = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const offset = (local.getDay() + 6) % 7; // lunes = inicio de semana
  local.setDate(local.getDate() - offset);
  return localDateKey(local);
}

function localMonthKey(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

/**
 * Qué copias diarias se conservan: 7 días, 4 semanas y 6 meses (unión de los más recientes de cada tramo).
 * Función pura para poder probar la tabla de rotación.
 */
export function retentionKeepNames(entries: readonly BackupEntry[]): Set<string> {
  const daily = entries
    .filter((e) => e.kind === "daily" && !e.warning && DAILY_BACKUP_RE.test(e.name))
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt) || b.name.localeCompare(a.name));
  const keep = new Set<string>();
  const pick = (n: number, keyOf: (d: Date) => string) => {
    const seen = new Set<string>();
    for (const e of daily) {
      if (seen.size >= n) break;
      const k = keyOf(new Date(e.createdAt));
      if (seen.has(k)) continue;
      seen.add(k);
      keep.add(e.name);
    }
  };
  const limits = Object.fromEntries(RETENTION.map((r) => [r.tier, r.keep])) as Record<RetentionTier, number>;
  pick(limits.daily, localDateKey);
  pick(limits.weekly, localWeekKey);
  pick(limits.monthly, localMonthKey);
  return keep;
}

/* ───────── rutas/carpetas ───────── */

function normalizeForCompare(p: string, platform: NodeJS.Platform): string {
  const n = path.resolve(p).normalize("NFC");
  return platform === "darwin" || platform === "win32" ? n.toLowerCase() : n;
}

function isInsidePath(child: string, parent: string): boolean {
  const rel = path.relative(parent, child);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

async function canonicalPath(p: string): Promise<string> {
  const abs = path.resolve(p);
  let probe = abs;
  const tail: string[] = [];
  for (;;) {
    try {
      const real = await fs.realpath(probe);
      return path.join(real, ...tail);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT" && (e as NodeJS.ErrnoException).code !== "ENOTDIR") throw e;
      const parent = path.dirname(probe);
      if (parent === probe) throw e;
      tail.unshift(path.basename(probe));
      probe = parent;
    }
  }
}

export interface FolderCheckOptions {
  create: boolean;
  platform?: NodeJS.Platform;
  userHome?: string;
  vaultRoot: string;
}

/** Valida la carpeta de copias: absoluta, fuera de la bóveda y la bóveda fuera de ella, sin crear volúmenes desmontados. */
export async function resolveBackupFolder(input: string, opts: FolderCheckOptions): Promise<string> {
  const platform = opts.platform ?? process.platform;
  const userHome = opts.userHome ?? os.homedir();
  let value = typeof input === "string" ? input.trim() : "";
  if (!value || value.includes("\0")) throw new BackupError(400, "Escribe una ruta de carpeta válida para las copias.");
  if (value === "~") value = userHome;
  else if (value.startsWith("~/")) value = path.join(userHome, value.slice(2));
  if (!path.isAbsolute(value)) throw new BackupError(400, "La carpeta de copias debe ser una ruta absoluta (por ejemplo, /Volumes/Disco/Kioku).");
  const abs = path.resolve(value);

  // Un disco externo desmontado no se debe crear en /Volumes: se comprueba el volumen antes de hacer nada.
  if (platform === "darwin" && (abs === "/Volumes" || abs.startsWith("/Volumes/"))) {
    const rest = abs.slice("/Volumes/".length);
    const volName = rest.split("/")[0];
    if (!volName) throw new BackupError(400, "Esa no es una carpeta válida dentro de /Volumes.");
    const vol = path.join("/Volumes", volName);
    try {
      const st = await fs.stat(vol);
      if (!st.isDirectory()) throw new Error("no es carpeta");
    } catch {
      throw new BackupError(503, `El disco externo no está montado (no existe ${vol}). Conecta el disco o elige otra carpeta; no se ha creado nada.`, "folder-unavailable");
    }
  }

  let existed = false;
  try {
    const lst = await fs.lstat(abs);
    if (lst.isDirectory() || (lst.isSymbolicLink() && (await fs.stat(abs)).isDirectory())) existed = true;
    else throw new BackupError(400, `La ruta de copias no es una carpeta: ${abs}`);
  } catch (e) {
    if (e instanceof BackupError) throw e;
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") {
      throw new BackupError(400, `No se puede comprobar la carpeta de copias (${abs}): ${(e as Error).message}`);
    }
  }
  if (!existed) {
    if (!opts.create) throw new BackupError(503, `La carpeta de copias no está disponible (¿disco desconectado?): ${abs}. No se ha creado nada.`, "folder-unavailable");
    const parent = path.dirname(abs);
    let pst;
    try { pst = await fs.stat(parent); } catch { throw new BackupError(400, `No existe la carpeta padre de ${abs}; créala primero (no se crean carpetas intermedias por si el disco no está montado).`); }
    if (!pst.isDirectory()) throw new BackupError(400, `La ruta padre de las copias no es una carpeta: ${parent}`);
    try { await fs.mkdir(abs, { mode: 0o700 }); }
    catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw new BackupError(400, `No se pudo crear la carpeta de copias ${abs}: ${(e as Error).message}`);
    }
  }

  // Comprobación de anidamiento con rutas reales y también con las rutas tal cual (enlaces simbólicos y APFS sin mayúsculas).
  const vaultAbs = path.resolve(opts.vaultRoot);
  const [folderLex, vaultLex, folderCanon, vaultCanon] = await Promise.all([
    Promise.resolve(normalizeForCompare(abs, platform)),
    Promise.resolve(normalizeForCompare(vaultAbs, platform)),
    canonicalPath(abs).then((p) => normalizeForCompare(p, platform)),
    canonicalPath(vaultAbs).then((p) => normalizeForCompare(p, platform)),
  ]);
  for (const [f, v] of [[folderLex, vaultLex], [folderCanon, vaultCanon]]) {
    if (isInsidePath(f, v) || isInsidePath(v, f)) {
      throw new BackupError(400, "La carpeta de copias no puede estar dentro de la bóveda, ni la bóveda dentro de la carpeta de copias.");
    }
  }

  try { await fs.access(abs, fsConstants.W_OK); }
  catch { throw new BackupError(403, `No hay permisos para escribir en la carpeta de copias: ${abs}`); }
  return abs;
}

/* ───────── espacio y trabajo en segundo plano ───────── */

export type WorkerCommand = "create" | "inspect" | "preview" | "extract";
export interface ArchiveMeta { bytes: number; sha256: string; files: number; notes: number; attachments: number; entries: number; totalBytes: number }
export interface WorkerFailure extends Error { code?: string; status?: number }

const WORKER = path.join(import.meta.dirname, "backups-worker.ts");

/** Ejecuta el proceso hijo de copias (no bloquea el bucle de eventos del daemon). */
export function runBackupWorker<T>(cmd: WorkerCommand, args: Record<string, unknown>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const child = spawn(process.execPath, ["--no-warnings", WORKER], { stdio: ["pipe", "pipe", "pipe"], env: { ...process.env, LC_ALL: "C" } });
    let out = "", err = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (d) => { out += d; });
    child.stderr.on("data", (d) => { err += d; });
    child.on("error", (e) => reject(Object.assign(new Error(`No se pudo iniciar el proceso de copia: ${e.message}`), { code: "worker" })));
    child.on("close", (code) => {
      let parsed: { ok?: boolean; error?: string; code?: string; status?: number } | null = null;
      try { parsed = JSON.parse(out) as { ok?: boolean; error?: string; code?: string; status?: number }; } catch { /* salida ilegible */ }
      const res = parsed as { ok?: boolean; error?: string; code?: string; status?: number } | null;
      if (!res) {
        reject(Object.assign(new Error(err.trim() || `El proceso de copia terminó sin respuesta (código ${code ?? "?"}).`), { code: "worker" }));
        return;
      }
      if (!res.ok) {
        reject(Object.assign(new Error(res.error || "Falló el proceso de copia"), { code: res.code, status: res.status }));
        return;
      }
      resolve(res as unknown as T);
    });
    child.stdin.end(JSON.stringify({ cmd, args }));
  });
}

export async function measureVaultBytes(vaultRoot: string): Promise<number> {
  const skipTop = new Set(["format-backups"]);
  let total = 0;
  const walk = async (dir: string, rel: string): Promise<void> => {
    let entries;
    try { entries = await fs.readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) {
        if (rel === ".kioku" && skipTop.has(e.name)) continue;
        await walk(full, r);
      } else if (e.isFile()) {
        if (rel === ".kioku" && (e.name.startsWith("index.db") || e.name === "format-backups")) continue;
        try { total += (await fs.lstat(full)).size; } catch { /* desapareció mientras se medía */ }
      }
    }
  };
  await walk(vaultRoot, "");
  return total;
}

export async function freeBytesAt(folder: string): Promise<number> {
  const st = await fs.statfs(folder);
  return Number(st.bsize) * Number(st.bavail);
}

export interface BackupDeps {
  runWorker?: <T>(cmd: WorkerCommand, args: Record<string, unknown>) => Promise<T>;
  measureVault?: (vaultRoot: string) => Promise<number>;
  freeBytes?: (folder: string) => Promise<number>;
  now?: () => Date;
}

export interface BackupManagerOptions {
  vaultRoot: string;
  prefsPath?: string;
  prefsRoot?: string;
  deps?: BackupDeps;
  platform?: NodeJS.Platform;
  userHome?: string;
  /** Cada cuánto se revisa si toca la copia diaria y cuántos días sin copia correcta avisan. */
  intervalMs?: number;
  retryMs?: number;
  staleDays?: number;
  lockStaleMs?: number;
}

export interface PreparedRestore {
  backupName: string;
  restoredDir: string;
  previousDir: string;
  preRestoreBackupName: string | null;
  journalPath: string;
  warnings?: string[];
}

interface RestoreJournal {
  version: 1;
  root: string;
  restoredDir: string;
  previousDir: string;
  backupName: string;
  preRestoreBackupName: string | null;
  createdAt: string;
  phase: "prepared" | "old-moved";
}

export function restoreJournalPath(vaultRoot: string): string {
  const root = path.resolve(vaultRoot);
  return path.join(path.dirname(root), `.${path.basename(root)}.kioku-restauracion.json`);
}

function friendlyBackupError(e: unknown, verb: "crear" | "leer" | "restaurar" = "crear"): BackupError {
  if (e instanceof BackupError) return e;
  const raw = e instanceof Error ? e.message : String(e);
  const code = (e as NodeJS.ErrnoException).code;
  if (code === "EDEADLK" || (e as { errno?: number }).errno === -11 || /deadlock|dataless|Resource temporarily unavailable/i.test(raw)) {
    return new BackupError(503,
      "No se pudo leer la bóveda porque iCloud Drive dejó archivos solo en la nube (sin descargar). En Finder, haz clic derecho sobre la carpeta de la bóveda y elige «Mantener descargado», o muévela a una carpeta local. No se ha creado ninguna copia a medias.",
      "cloud-dataless");
  }
  if (code === "ENOSPC" || code === "EDQUOT" || /no space left|disk full/i.test(raw)) {
    return new BackupError(507, `No hay espacio suficiente en la carpeta de copias para ${verb} la copia. No se ha dejado ninguna copia a medias.`, "space");
  }
  if (code === "EACCES" || code === "EPERM") {
    return new BackupError(403, `Sin permisos para ${verb} la copia en esa carpeta. No se ha dejado ninguna copia a medias.`, "permission");
  }
  if (code === "ENOENT" || code === "ENOTDIR" || code === "EIO") {
    return new BackupError(503, `La carpeta de copias no está disponible (¿disco desconectado?): ${raw}. No se ha creado nada.`, "folder-unavailable");
  }
  return new BackupError(500, `No se pudo ${verb} la copia: ${raw}`, "failed");
}

export class BackupManager {
  readonly vaultRoot: string;
  readonly prefsPath: string;
  private readonly prefsRoot: string;
  private readonly deps: Required<Pick<BackupDeps, "runWorker" | "measureVault" | "freeBytes" | "now">>;
  private readonly platform: NodeJS.Platform;
  private readonly userHome: string;
  private readonly intervalMs: number;
  private readonly retryMs: number;
  private readonly staleDays: number;
  private readonly lockStaleMs: number;
  private running = false;
  private reconcilePromise: Promise<void> | null = null;
  private vaultIdCache: string | null = null;
  private unverified: UnverifiedBackup[] = [];
  private timer: NodeJS.Timeout | null = null;
  private firstTimer: NodeJS.Timeout | null = null;

  constructor(opts: BackupManagerOptions) {
    this.vaultRoot = path.resolve(opts.vaultRoot);
    this.prefsRoot = opts.prefsRoot ?? (opts.prefsPath ? path.dirname(opts.prefsPath) : machineConfigDir(opts.userHome, process.env, opts.platform));
    this.prefsPath = opts.prefsPath ?? path.join(this.prefsRoot, "backups", `${createHash("sha256").update(this.vaultRoot).digest("hex").slice(0, 20)}.json`);
    this.platform = opts.platform ?? process.platform;
    this.userHome = opts.userHome ?? os.homedir();
    this.deps = {
      runWorker: opts.deps?.runWorker ?? runBackupWorker,
      measureVault: opts.deps?.measureVault ?? measureVaultBytes,
      freeBytes: opts.deps?.freeBytes ?? freeBytesAt,
      now: opts.deps?.now ?? (() => new Date()),
    };
    this.intervalMs = opts.intervalMs ?? 60_000;
    this.retryMs = opts.retryMs ?? 15 * 60_000;
    this.staleDays = opts.staleDays ?? 2;
    this.lockStaleMs = opts.lockStaleMs ?? 6 * 3_600_000;
  }

  isRunning(): boolean { return this.running; }

  private now(): Date { return this.deps.now(); }

  private async readPrefs(): Promise<BackupPrefs> {
    const p = await readPrefsFile(this.prefsPath);
    if (p.vaultId && /^[0-9a-f]{8,32}$/.test(p.vaultId)) { this.vaultIdCache = p.vaultId; return p; }
    const id = this.vaultIdCache && /^[0-9a-f]{8,32}$/.test(this.vaultIdCache) ? this.vaultIdCache : randomUUID().replaceAll("-", "").slice(0, 12);
    this.vaultIdCache = id;
    const withId: BackupPrefs = { ...p, vaultId: id };
    await writePrefsFile(this.prefsPath, withId).catch(() => { /* si no se puede guardar, se mantiene en memoria de este proceso */ });
    return withId;
  }
  private async writePrefs(prefs: BackupPrefs): Promise<void> {
    if (prefs.vaultId) this.vaultIdCache = prefs.vaultId;
    else if (this.vaultIdCache) prefs = { ...prefs, vaultId: this.vaultIdCache };
    await writePrefsFile(this.prefsPath, prefs);
  }

  /** Id estable de esta bóveda en este ordenador (para la subcarpeta propia y /api/health). */
  async vaultId(): Promise<string> {
    const prefs = await this.readPrefs();
    return prefs.vaultId!;
  }

  private lockPath(): string { return `${this.prefsPath}.lock`; }

  /** Bloqueo entre procesos (nunca dos copias a la vez, ni del daemon ni de otro proceso). */
  private async acquireFileLock(token: string): Promise<() => Promise<void>> {
    const file = this.lockPath();
    await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const fh = await fs.open(file, "wx", 0o600);
        try { await fh.writeFile(JSON.stringify({ pid: process.pid, procStart: processStartTime(process.pid), token, startedAt: this.now().toISOString() })); } finally { await fh.close(); }
        return async () => {
          try {
            const raw = JSON.parse(await fs.readFile(file, "utf8")) as { token?: unknown };
            if (raw.token === token) await fs.rm(file, { force: true });
          } catch { /* ya no está */ }
        };
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
        let stale = false;
        try {
          const raw = JSON.parse(await fs.readFile(file, "utf8")) as { pid?: unknown; startedAt?: unknown; procStart?: unknown };
          const age = typeof raw.startedAt === "string" ? this.now().getTime() - Date.parse(raw.startedAt) : Infinity;
          const pid = typeof raw.pid === "number" ? raw.pid : NaN;
          const hasStart = typeof raw.procStart === "string" && raw.procStart !== "";
          // Sin hora de inicio del proceso no se puede distinguir un PID reutilizado: se considera viejo.
          const alive = hasStart && sameProcessAlive(pid, raw.procStart);
          stale = !alive;
        } catch { stale = true; }
        if (stale && attempt === 0) {
          await fs.rm(file, { force: true }).catch(() => {});
          continue;
        }
        throw new BackupError(409, "Ya hay una copia o restauración en curso en esta bóveda. Espera a que termine.", "busy");
      }
    }
    throw new BackupError(409, "Ya hay una copia o restauración en curso en esta bóveda. Espera a que termine.", "busy");
  }

  private async rootFolderForUse(prefs: BackupPrefs, create: boolean): Promise<string> {
    if (!prefs.folder) throw new BackupError(400, "Las copias automáticas están apagadas: elige una carpeta en Ajustes.", "not-configured");
    try {
      return await resolveBackupFolder(prefs.folder, { create, platform: this.platform, userHome: this.userHome, vaultRoot: this.vaultRoot });
    } catch (e) { throw friendlyBackupError(e); }
  }

  /** Subcarpeta propia (nombre legible de bóveda y ordenador + sufijo del id); se conserva si ya existe. */
  private async ownSubfolderName(rootFolder: string, vaultId: string): Promise<string> {
    try {
      const entries = await fs.readdir(rootFolder, { withFileTypes: true });
      const found = entries.find((e) => e.isDirectory() && !e.isSymbolicLink() && e.name.endsWith(`-${vaultId}`))?.name;
      if (found) return found;
    } catch { /* root aún no existe o no se puede listar */ }
    return vaultBackupFolderName(this.vaultRoot, vaultId);
  }

  private async folderForUse(prefs: BackupPrefs, create: boolean): Promise<string> {
    const root = await this.rootFolderForUse(prefs, create);
    const vaultId = prefs.vaultId && /^[0-9a-f]{8,32}$/.test(prefs.vaultId) ? prefs.vaultId : await this.vaultId();
    const sub = await this.ownSubfolderName(root, vaultId);
    const actual = path.join(root, sub);
    try {
      return await resolveBackupFolder(actual, { create, platform: this.platform, userHome: this.userHome, vaultRoot: this.vaultRoot });
    } catch (e) { throw friendlyBackupError(e); }
  }

  async configure(folderInput: string | null): Promise<BackupStatus> {
    if (this.running) throw new BackupError(409, "Hay una copia en curso; espera a que termine para cambiar la carpeta.");
    const prefs = await this.readPrefs();
    if (folderInput === null || (typeof folderInput === "string" && !folderInput.trim())) {
      await this.writePrefs({ ...prefs, folder: null, enabledAt: null, lastError: null, lastWarning: null });
      return await this.status();
    }
    const rootFolder = await resolveBackupFolder(String(folderInput), { create: true, platform: this.platform, userHome: this.userHome, vaultRoot: this.vaultRoot });
    const vaultId = prefs.vaultId!;
    const sub = await this.ownSubfolderName(rootFolder, vaultId);
    const folder = await resolveBackupFolder(path.join(rootFolder, sub), { create: true, platform: this.platform, userHome: this.userHome, vaultRoot: this.vaultRoot });
    // Si la subcarpeta propia ya tiene un índice dañado o ajeno, no se adopta.
    await readBackupIndex(folder);
    const changed = prefs.folder !== rootFolder;
    const nowIso = this.now().toISOString();
    const next: BackupPrefs = changed
      ? { ...prefsDefault(), vaultId, folder: rootFolder, enabledAt: nowIso, restoreNotice: prefs.restoreNotice ?? null }
      : { ...prefs, vaultId, folder: rootFolder, enabledAt: prefs.enabledAt ?? nowIso };
    await this.writePrefs(next);
    return await this.status();
  }

  private async listForeignBackups(rootFolder: string, prefs: BackupPrefs): Promise<ForeignBackups[]> {
    const ownName = await this.ownSubfolderName(rootFolder, prefs.vaultId ?? await this.vaultId());
    let entries;
    try { entries = await fs.readdir(rootFolder, { withFileTypes: true }); } catch { return []; }
    const out: ForeignBackups[] = [];
    for (const e of entries) {
      if (!e.isDirectory() || e.isSymbolicLink() || e.name === ownName || e.name.startsWith(".")) continue;
      const folder = path.join(rootFolder, e.name);
      let list: BackupEntry[];
      try { list = await readBackupIndex(folder); } catch { continue; }
      const existing: BackupEntry[] = [];
      for (const item of list) {
        try {
          const st = await fs.lstat(path.join(folder, item.name));
          if (st.isFile() && !st.isSymbolicLink()) existing.push(item);
        } catch { /* ausente */ }
      }
      if (existing.length) out.push({ folder: e.name, entries: existing.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt)) });
    }
    return out.sort((a, b) => a.folder.localeCompare(b.folder));
  }

  private async reconcileFolderLocked(folderArg?: string, prefsArg?: BackupPrefs): Promise<{ registered: string[]; removed: string[] }> {
    const prefs = prefsArg ?? await this.readPrefs();
    if (!prefs.folder) return { registered: [], removed: [] };
    const folder = folderArg ?? await this.folderForUse(prefs, false);
    const entries = await readBackupIndex(folder);
    const names = await fs.readdir(folder);
    const registered: string[] = [];
    const removed: string[] = [];
    const unverified: UnverifiedBackup[] = [];
    const ownTempRe = /^\.{1,2}kioku-(?:(?:copia|anterior)-|copias\.json\.).*\.tmp$/;
    const markerRe = /\.k([a-z0-9-]+)\.p(\d+)\.s([0-9a-f]{12}|unknown)\./;
    const myHost = hostTag();
    for (const name of names) {
      if (ownTempRe.test(name)) {
        const full = path.join(folder, name);
        let st;
        try { st = await fs.lstat(full); } catch { continue; }
        if (!st.isFile() || st.isSymbolicLink()) continue;
        const m = markerRe.exec(name);
        if (!m || m[1] !== myHost) continue; // sin marca de este ordenador: puede ser de otro Mac; no se toca
        const pid = Number(m[2]);
        const token = m[3]!;
        let live = false;
        if (token === "unknown") live = sameProcessAlive(pid);
        else {
          const cur = processStartToken(pid);
          live = !!cur && cur === token && sameProcessAlive(pid, processStartTime(pid));
        }
        if (live) continue;
        const ageMs = this.now().getTime() - st.mtimeMs;
        if (ageMs < 24 * 3_600_000) continue;
        try { await fs.rm(full, { force: true }); removed.push(name); } catch { /* no se pudo borrar */ }
        continue;
      }
      const kind = matchesBackupPattern(name);
      if (!kind || entries.some((e) => e.name === name)) continue;
      const full = path.join(folder, name);
      let st;
      try { st = await fs.lstat(full); } catch { continue; }
      if (!st.isFile() || st.isSymbolicLink()) continue;
      const stampMatch = (kind === "daily" ? DAILY_BACKUP_RE : PRERESTORE_BACKUP_RE).exec(name);
      const stamp = stampMatch?.[1] ?? "";
      const t = /^(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z$/.exec(stamp);
      const createdAt = t ? `${t[1]}T${t[2]}:${t[3]}:${t[4]}.${t[5]}Z` : new Date(st.mtimeMs).toISOString();
      try {
        const inspected = await this.deps.runWorker<{ meta: ArchiveMeta }>("inspect", { archive: full });
        const meta = inspected?.meta;
        if (!meta || typeof meta.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(meta.sha256)) throw new Error("metadatos inválidos");
        if (Number.isNaN(Date.parse(createdAt))) throw new Error("fecha inválida");
        entries.push({
          name, kind, createdAt, size: meta.bytes, notes: meta.notes, attachments: meta.attachments,
          files: meta.files, sha256: meta.sha256, createdBy: "kioku",
        });
        registered.push(name);
      } catch (e) {
        // NUNCA se borra un .tar.gz con nombre definitivo: se deja y se muestra como no comprobado.
        unverified.push({ name, kind, createdAt, size: Number.isInteger(st.size) ? st.size : null, error: e instanceof Error ? e.message : String(e) });
      }
    }
    this.unverified = unverified.sort((a, b) => a.name.localeCompare(b.name));
    if (registered.length) {
      entries.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
      await writeBackupIndex(folder, entries);
    }
    return { registered, removed };
  }

  private async ensureReconciled(): Promise<void> {
    if (this.running) return;
    if (!this.reconcilePromise) {
      this.reconcilePromise = (async () => {
        try {
          let prefs: BackupPrefs;
          try { prefs = await this.readPrefs(); } catch { return; }
          if (!prefs.folder) return;
          await this.runWithLock(async () => { await this.reconcileFolderLocked(); });
        } catch { /* se reintenta en el próximo estado/uso */ }
        finally { this.reconcilePromise = null; }
      })();
    }
    await this.reconcilePromise;
  }

  async status(): Promise<BackupStatus> {
    try { await this.ensureReconciled(); } catch { /* no debe impedir ver el estado */ }
    const prefs = await this.readPrefs();
    let pendingRestoreInfo: PendingRestoreInfo | null = null;
    if (existsSync(restoreJournalPath(this.vaultRoot))) {
      try {
        const j = validateJournal(JSON.parse(readFileSync(restoreJournalPath(this.vaultRoot), "utf8")), this.vaultRoot);
        pendingRestoreInfo = { backupName: j.backupName ?? null, createdAt: j.createdAt ?? null, preRestoreBackupName: j.preRestoreBackupName ?? null, restoredDir: j.restoredDir, phase: j.phase };
      } catch { /* diario ilegible: se avisa con pendingRestore=true sin detalles */ }
    }
    let folderAvailable = false, folderError: string | null = null, backupFolder: string | null = null;
    let backups: BackupEntry[] = [];
    let foreignBackups: ForeignBackups[] = [];
    if (prefs.folder) {
      let rootFolder: string | null = null;
      try {
        rootFolder = await resolveBackupFolder(prefs.folder, { create: false, platform: this.platform, userHome: this.userHome, vaultRoot: this.vaultRoot });
      } catch (e) {
        folderError = friendlyBackupError(e, "leer").message;
      }
      if (rootFolder) {
        try { foreignBackups = await this.listForeignBackups(rootFolder, prefs); } catch { /* se listan si se pueden leer */ }
        try {
          const folder = await this.folderForUse(prefs, false);
          backupFolder = folder;
          folderAvailable = true;
          const entries = await readBackupIndex(folder);
          const existing: BackupEntry[] = [];
          for (const e of entries) {
            try {
              const st = await fs.lstat(path.join(folder, e.name));
              if (st.isFile() && !st.isSymbolicLink()) existing.push(e);
            } catch { /* archivo ausente: no se lista */ }
          }
          backups = existing.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
        } catch (e) {
          folderError = friendlyBackupError(e, "leer").message;
        }
      }
    }
    const nowMs = this.now().getTime();
    const ref = prefs.lastSuccessAt ? Date.parse(prefs.lastSuccessAt) : prefs.enabledAt ? Date.parse(prefs.enabledAt) : nowMs;
    const elapsed = Math.max(0, nowMs - ref);
    const stale = !!prefs.folder && Number.isFinite(elapsed) && elapsed >= this.staleDays * 86_400_000;
    const days = Math.floor(elapsed / 86_400_000);
    const staleMessage = stale
      ? (prefs.lastSuccessAt
        ? `Llevas ${days} ${days === 1 ? "día" : "días"} sin una copia correcta de la bóveda. Revisa la carpeta de copias y el último error.`
        : `Llevas ${days} ${days === 1 ? "día" : "días"} sin ninguna copia correcta de la bóveda.`)
      : null;
    return {
      configured: !!prefs.folder,
      running: this.running,
      folder: prefs.folder,
      backupFolder,
      folderAvailable,
      folderError,
      lastSuccessAt: prefs.lastSuccessAt,
      lastAttemptAt: prefs.lastAttemptAt,
      lastError: prefs.lastError,
      lastWarning: prefs.lastWarning,
      stale,
      staleDays: this.staleDays,
      staleMessage,
      retention: RETENTION.map((r) => ({ tier: r.tier, label: r.label, keep: r.keep })),
      backups,
      foreignBackups,
      unverifiedBackups: this.unverified,
      pendingRestore: existsSync(restoreJournalPath(this.vaultRoot)),
      pendingRestoreInfo,
      restoreNotice: prefs.restoreNotice ?? null,
    };
  }

  /** Crea una copia verificada (y rota si es diaria y no hay anomalía). Requiere el bloqueo ya tomado. */
  private async createBackupLocked(kind: BackupKind, rotate: boolean, allowAnomaly: boolean): Promise<{ entry: BackupEntry; rotated: string[]; warning: string | null }> {
    const prefs = await this.readPrefs();
    const folder = await this.folderForUse(prefs, false);
    // Recoge copias huérfanas o temporales propios antes de indexar/rotar.
    await this.reconcileFolderLocked(folder, prefs);
    const entries = await readBackupIndex(folder);
    const now = this.now();
    let name = backupFileName(kind, now);
    for (let i = 0; i < 50; i++) {
      if (!entries.some((e) => e.name === name) && !existsSync(path.join(folder, name))) break;
      name = backupFileName(kind, new Date(now.getTime() + i + 1));
    }
    if (existsSync(path.join(folder, name))) throw new BackupError(409, "Ya existe una copia con ese nombre; espera un segundo y vuelve a intentarlo.");

    try {
      const required = await this.deps.measureVault(this.vaultRoot);
      let free: number;
      try { free = await this.deps.freeBytes(folder); } catch (e) {
        throw new BackupError(503, `No se pudo comprobar el espacio libre en la carpeta de copias: ${(e as Error).message}`);
      }
      const margin = 1024 * 1024;
      if (free < required + margin) {
        throw new BackupError(507,
          `No hay espacio suficiente en la carpeta de copias: quedan ${backupSizeText(free)} y la bóveda ocupa ${backupSizeText(required)} (se necesita margen adicional). No se ha creado ninguna copia; libera espacio o elige otra carpeta.`,
          "space");
      }

      const temp = path.join(folder, `.${name}.${backupTempMarker()}.${randomUUID().slice(0, 8)}.tmp`);
      let finalPath: string | null = null;
      let committed = false;
      try {
        const created = await this.deps.runWorker<{ meta: ArchiveMeta; warnings?: string[]; symlinks?: string[]; omittedSecrets?: string[] }>("create", { vaultRoot: this.vaultRoot, dest: temp });
        const meta = created?.meta;
        if (!meta || typeof meta.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(meta.sha256) || !Number.isInteger(meta.bytes) || meta.bytes <= 0) {
          throw new BackupError(500, "El proceso de copia devolvió un resultado inválido; no se ha publicado la copia.");
        }
        const tempStat = await fs.lstat(temp).catch(() => null);
        if (!tempStat || !tempStat.isFile() || tempStat.isSymbolicLink() || tempStat.size !== meta.bytes) {
          throw new BackupError(500, "La copia temporal no tiene el tamaño esperado; se ha descartado y las copias anteriores siguen intactas.");
        }
        const notices = (created.warnings ?? []).filter((w): w is string => typeof w === "string" && w.trim() !== "");

        let anomalyWarning: string | null = null;
        if (!allowAnomaly && kind === "daily") {
          const lastGood = entries
            .filter((e) => e.kind === "daily" && !e.warning)
            .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))[0];
          if (lastGood && ((lastGood.notes > 0 && (meta.notes === 0 || meta.notes <= lastGood.notes * 0.5)) ||
                           (lastGood.size > 0 && meta.bytes <= lastGood.size * 0.5))) {
            anomalyWarning = `La copia nueva parece incompleta o la bóveda se ha vaciado de repente (${meta.notes} notas, ${backupSizeText(meta.bytes)}; la última buena tenía ${lastGood.notes} notas, ${backupSizeText(lastGood.size)}). No se ha borrado ninguna copia anterior. Revisa la bóveda o marca esta copia como correcta si borraste notas a propósito.`;
            // Como mucho una copia con aviso por día: si ya existe, no se acumula otra.
            const todayKey = localDateKey(now);
            const existing = entries.find((e) => e.kind === "daily" && !!e.warning && localDateKey(new Date(e.createdAt)) === todayKey);
            if (existing) {
              await fs.rm(temp, { force: true }).catch(() => {});
              await this.writePrefs({
                ...prefs, lastAttemptAt: now.toISOString(),
                lastSuccessAt: prefs.lastSuccessAt ?? existing.createdAt,
                lastWarning: existing.warning ?? anomalyWarning, lastError: null,
              }).catch(() => {});
              return { entry: existing, rotated: [], warning: existing.warning ?? anomalyWarning };
            }
          }
        }

        finalPath = path.join(folder, name);
        await fs.rename(temp, finalPath);
        const inspected = await this.deps.runWorker<{ meta: ArchiveMeta }>("inspect", { archive: finalPath });
        const m2 = inspected?.meta;
        const finalStat = await fs.lstat(finalPath).catch(() => null);
        if (!m2 || !finalStat || !finalStat.isFile() || finalStat.isSymbolicLink() ||
            m2.sha256 !== meta.sha256 || m2.bytes !== meta.bytes || m2.notes !== meta.notes || m2.attachments !== meta.attachments ||
            m2.files !== meta.files || m2.entries !== meta.entries || m2.totalBytes !== meta.totalBytes || finalStat.size !== meta.bytes) {
          await fs.rm(finalPath, { force: true }).catch(() => {});
          finalPath = null;
          throw new BackupError(500, "La copia nueva no superó la comprobación tras escribirla (hash o recuento distintos). Se ha descartado; las copias anteriores no se han tocado.", "verify");
        }

        const entry: BackupEntry = {
          name, kind, createdAt: now.toISOString(), size: meta.bytes, notes: meta.notes, attachments: meta.attachments,
          files: meta.files, sha256: meta.sha256, createdBy: "kioku",
          ...(anomalyWarning ? { warning: anomalyWarning } : {}),
          ...(notices.length ? { notices } : {}),
        };

        // Primero se registra la copia nueva (si falla el índice, se quita solo la nueva).
        const registered = [entry, ...entries.filter((e) => e.name !== name)];
        try { await writeBackupIndex(folder, registered); }
        catch {
          await fs.rm(finalPath, { force: true }).catch(() => {});
          finalPath = null;
          throw new BackupError(500, "No se pudo registrar la copia en el índice de la carpeta; se ha descartado la copia nueva y las anteriores siguen intactas.");
        }
        committed = true;

        const rotated: string[] = [];
        const deleteOwned = async (list: BackupEntry[], remaining: BackupEntry[]): Promise<void> => {
          for (const e of list) {
            const target = path.join(folder, e.name);
            if (path.dirname(target) !== folder || !DAILY_BACKUP_RE.test(path.basename(target))) continue;
            if (e.createdBy !== "kioku") continue;
            try {
              const st = await fs.lstat(target);
              if (!st.isFile() || st.isSymbolicLink()) continue;
              await fs.rm(target, { force: true });
              rotated.push(e.name);
              const idx = remaining.findIndex((x) => x.name === e.name);
              if (idx >= 0) remaining.splice(idx, 1);
            } catch { /* si no se puede borrar, se conserva y queda en el índice */ }
          }
        };
        if (kind === "daily") {
          if (anomalyWarning) {
            // Tope de copias marcadas: solo se retiran copias anómalas antiguas, nunca las buenas.
            const remaining = [...registered];
            const anomalies = registered
              .filter((e) => e.kind === "daily" && !!e.warning && DAILY_BACKUP_RE.test(e.name) && e.name !== name)
              .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
            if (anomalies.length >= MAX_ANOMALY_BACKUPS) {
              await deleteOwned(anomalies.slice(MAX_ANOMALY_BACKUPS - 1), remaining);
              if (rotated.length) await writeBackupIndex(folder, remaining).catch(() => {});
            }
          } else if (rotate) {
            const keep = retentionKeepNames(registered);
            const drop = registered.filter((e) => e.kind === "daily" && !e.warning && DAILY_BACKUP_RE.test(e.name) && e.createdBy === "kioku" && e.name !== name && !keep.has(e.name));
            if (drop.length) {
              const remaining = [...registered];
              await deleteOwned(drop, remaining);
              if (rotated.length) await writeBackupIndex(folder, remaining).catch(() => {});
            }
          }
        }

        const nowIso = now.toISOString();
        const nextPrefs: BackupPrefs = kind === "daily"
          // Una copia verificada (aunque esté marcada con aviso) cuenta como último intento correcto para no
          // repetir el bucle cada 15 minutos ni dejar «sin copia» para siempre; el aviso sigue visible.
          ? { ...prefs, lastAttemptAt: nowIso, lastSuccessAt: nowIso, lastWarning: anomalyWarning, lastError: null }
          : { ...prefs, lastAttemptAt: nowIso };
        await this.writePrefs(nextPrefs).catch(() => { /* la copia ya está verificada y registrada */ });
        const combinedWarning = [anomalyWarning, ...notices].filter(Boolean).join(" ") || null;
        return { entry, rotated, warning: combinedWarning };
      } catch (e) {
        await fs.rm(temp, { force: true }).catch(() => {});
        if (!committed && finalPath) await fs.rm(finalPath, { force: true }).catch(() => {});
        throw e;
      }
    } catch (e) {
      const err = friendlyBackupError(e, "crear");
      try {
        const latest = await this.readPrefs();
        await this.writePrefs({ ...latest, lastAttemptAt: now.toISOString(), lastError: err.message });
      } catch { /* si tampoco se puede guardar el estado, el error se devuelve igualmente */ }
      throw err;
    }
  }

  private async runWithLock<T>(fn: () => Promise<T>): Promise<T> {
    if (this.running) throw new BackupError(409, "Ya hay una copia o restauración en curso. Espera a que termine.", "busy");
    this.running = true;
    try {
      const release = await this.acquireFileLock(randomUUID());
      try { return await fn(); } finally { await release(); }
    } finally {
      this.running = false;
    }
  }

  async runBackupNow(): Promise<{ entry: BackupEntry; rotated: string[]; warning: string | null; status: BackupStatus }> {
    const r = await this.runWithLock(async () => await this.createBackupLocked("daily", true, false));
    return { ...r, status: await this.status() };
  }

  /** ¿Toca la copia diaria? También si el Mac estuvo dormido a la hora prevista. */
  async runIfDue(nowOverride?: Date): Promise<{ ran: boolean; reason?: string; error?: string }> {
    if (this.running) return { ran: false, reason: "running" };
    let prefs: BackupPrefs;
    try { prefs = await this.readPrefs(); } catch { return { ran: false, reason: "prefs" }; }
    if (!prefs.folder) return { ran: false, reason: "disabled" };
    const now = nowOverride ?? this.now();
    const today = localDateKey(now);
    const lastSuccess = prefs.lastSuccessAt ? localDateKey(new Date(prefs.lastSuccessAt)) : null;
    if (lastSuccess === today) return { ran: false, reason: "done-today" };
    const lastAttempt = prefs.lastAttemptAt ? new Date(prefs.lastAttemptAt) : null;
    if (lastAttempt && localDateKey(lastAttempt) === today && now.getTime() - lastAttempt.getTime() < this.retryMs) {
      return { ran: false, reason: "retry-later" };
    }
    try {
      await this.runBackupNow();
      return { ran: true };
    } catch (e) {
      return { ran: false, reason: "failed", error: e instanceof Error ? e.message : String(e) };
    }
  }

  start(): void {
    if (this.timer) return;
    void this.ensureReconciled();
    this.timer = setInterval(() => { void this.runIfDue(); }, this.intervalMs);
    this.timer.unref();
    this.firstTimer = setTimeout(() => { void this.runIfDue(); }, 4000);
    this.firstTimer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    if (this.firstTimer) clearTimeout(this.firstTimer);
    this.timer = null;
    this.firstTimer = null;
  }

  /** Marca una copia anómala como referencia correcta (botón «Es correcto, usar esta como referencia»). */
  async acceptReference(name: string): Promise<{ entry: BackupEntry; status: BackupStatus }> {
    if (!name || name.includes("/") || name.includes("\\") || name.includes("..") || matchesBackupPattern(name) === null) {
      throw new BackupError(400, "Nombre de copia no válido.");
    }
    const entry = await this.runWithLock(async () => {
      const prefs = await this.readPrefs();
      const folder = await this.folderForUse(prefs, false);
      const entries = await readBackupIndex(folder);
      const idx = entries.findIndex((e) => e.name === name);
      if (idx < 0) throw new BackupError(404, "Esa copia no está en el índice de la carpeta.");
      const cur = entries[idx]!;
      if (cur.kind !== "daily" || !cur.warning) throw new BackupError(400, "Esa copia no está marcada con aviso; no hace falta marcarla como referencia.");
      const updated: BackupEntry = { ...cur };
      delete updated.warning;
      const next = [...entries];
      next[idx] = updated;
      await writeBackupIndex(folder, next);
      const latest = await this.readPrefs();
      await this.writePrefs({ ...latest, lastWarning: null }).catch(() => {});
      return updated;
    });
    return { entry, status: await this.status() };
  }

  async dismissRestoreNotice(): Promise<BackupStatus> {
    const prefs = await this.readPrefs();
    await this.writePrefs({ ...prefs, restoreNotice: null });
    return await this.status();
  }

  /** Quita a mano una copia propia con nombre definitivo que no se pudo comprobar. */
  async removeUnverified(name: string): Promise<BackupStatus> {
    if (!name || name.includes("/") || name.includes("\\") || name.includes("..") || matchesBackupPattern(name) === null) {
      throw new BackupError(400, "Nombre de copia no válido.");
    }
    await this.runWithLock(async () => {
      const prefs = await this.readPrefs();
      const folder = await this.folderForUse(prefs, false);
      const entries = await readBackupIndex(folder);
      if (entries.some((e) => e.name === name)) throw new BackupError(409, "Esa copia está registrada en el índice; no se quita como no comprobada.");
      const full = path.join(folder, name);
      if (path.dirname(full) !== folder) throw new BackupError(400, "Ruta de copia fuera de la carpeta.");
      const st = await fs.lstat(full).catch(() => null);
      if (!st) throw new BackupError(404, "Esa copia ya no está en la carpeta.");
      if (!st.isFile() || st.isSymbolicLink()) throw new BackupError(400, "La copia no es un archivo normal.");
      await fs.rm(full, { force: true });
      this.unverified = this.unverified.filter((u) => u.name !== name);
    });
    return await this.status();
  }

  async cancelPendingRestore(): Promise<BackupStatus> {
    const r = await this.runWithLock(async () => { await cancelPendingRestore(this.vaultRoot); });
    void r;
    return await this.status();
  }

  /** ¿Hay un daemon vivo sirviendo ESTA bóveda en este momento? (runtime con pid+hora real y /api/health con este id) */
  async daemonLive(): Promise<boolean> {
    const internal = path.join(this.vaultRoot, ".kioku");
    const runtimeFile = path.join(internal, "runtime.json");
    if (!existsSync(runtimeFile)) return false;
    return await daemonAnswersForVault(runtimeFile, await this.vaultId());
  }

  /**
   * Solo en el arranque del daemon: comprueba que no hay otro proceso vivo usando la bóveda (runtime.json + cerrojo),
   * completa o revierte la restauración pendiente y aplica las migraciones de formato con cambios.
   */
  async activatePendingOnDaemonStart(): Promise<RestoreNotice | null> {
    const root = this.vaultRoot;
    const journalPath = restoreJournalPath(root);
    const pendingRestore = existsSync(journalPath);
    let pendingChanges = false;
    try { pendingChanges = await hasPendingFormatChanges(root); } catch { pendingChanges = false; }
    // Si no hay restauración ni migración con cambios pendientes, nada de copias/cerrojos puede impedir arrancar.
    if (!pendingRestore && !pendingChanges) return null;
    if (!existsSync(root)) {
      if (pendingRestore) {
        throw new BackupError(409, "Hay una restauración pendiente pero la carpeta de la bóveda no está en su sitio. Restaura desde la copia en una carpeta válida o recupera la carpeta anterior.", "root-missing");
      }
      return null;
    }
    const internal = path.join(root, ".kioku");
    const runtimeFile = path.join(internal, "runtime.json");
    const vaultId = await this.vaultId();
    if (await daemonAnswersForVault(runtimeFile, vaultId)) return null;
    const lockPath = existsSync(internal) ? path.join(internal, "vault-switch.lock") : path.join(path.dirname(root), `.${path.basename(root)}.kioku-switch.lock`);
    let release: () => Promise<void>;
    try {
      release = await acquireVaultSwitchLock(lockPath, this.lockStaleMs, () => this.now());
    } catch (e) {
      // Con una restauración pendiente que no se puede completar, el daemon arranca con la bóveda actual intacta y avisa.
      if (pendingRestore) return null;
      throw e;
    }
    try {
      if (await daemonAnswersForVault(runtimeFile, vaultId)) return null;
      let notice: RestoreNotice | null = null;
      if (pendingRestore) {
        try {
          const rec = await recoverPendingRestore(root);
          if (rec.recovered && rec.action === "switched") {
            const previousDir = rec.previousDir ?? "";
            const previousBytes = previousDir ? await dirSize(previousDir).catch(() => 0) : 0;
            const prefs = await this.readPrefs();
            notice = {
              completedAt: this.now().toISOString(),
              previousDir,
              previousBytes,
              howToRecover: previousDir
                ? `La bóveda anterior no se borra: quedó en ${previousDir}. Para recuperarla, renombra esa carpeta y ábrela con KIOKU_HOME=<carpeta>, o copia sus notas a la bóveda actual.`
                : "No había una bóveda anterior que conservar.",
            };
            await this.writePrefs({ ...prefs, restoreNotice: notice, lastError: null });
          }
        } catch (e) {
          // Restauración pendiente que no se puede completar: no se toca la bóveda actual; se avisa y se sigue arrancando.
          if (!existsSync(root)) {
            throw new BackupError(409, `No se pudo completar la restauración pendiente y la carpeta de la bóveda no está en su sitio: ${e instanceof Error ? e.message : String(e)}`, "root-missing");
          }
          notice = null;
        }
      }
      if (pendingChanges) await ensureVaultFormat(root, { allowChanges: true });
      return notice;
    } finally {
      await release();
    }
  }

  /* ───────── vista previa y restauración ───────── */

  private async locateEntry(name: string, sourceFolder?: string): Promise<{ folder: string; entry: BackupEntry; archive: string; entries: BackupEntry[] }> {
    if (!name || name.includes("/") || name.includes("\\") || name.includes("..") || matchesBackupPattern(name) === null) {
      throw new BackupError(400, "Nombre de copia no válido.");
    }
    const prefs = await this.readPrefs();
    let folder: string;
    if (sourceFolder) {
      if (typeof sourceFolder !== "string" || !sourceFolder || /[/\\\0]/.test(sourceFolder) || sourceFolder === "." || sourceFolder === "..") {
        throw new BackupError(400, "Subcarpeta de copias no válida.");
      }
      const root = await this.rootFolderForUse(prefs, false);
      const ownSub = await this.ownSubfolderName(root, prefs.vaultId ?? await this.vaultId());
      if (sourceFolder === ownSub) {
        folder = await this.folderForUse(prefs, false);
      } else {
        const candidate = path.join(root, sourceFolder);
        if (path.dirname(candidate) !== root) throw new BackupError(400, "Ruta de copia fuera de la carpeta.");
        let st;
        try { st = await fs.lstat(candidate); } catch { throw new BackupError(404, "Esa carpeta de copias no existe."); }
        if (!st.isDirectory() || st.isSymbolicLink()) throw new BackupError(400, "Esa carpeta de copias no es una carpeta normal.");
        folder = candidate;
      }
    } else {
      folder = await this.folderForUse(prefs, false);
    }
    const entries = await readBackupIndex(folder);
    const entry = entries.find((e) => e.name === name);
    if (!entry) throw new BackupError(404, "Esa copia no está en el índice de la carpeta.");
    const archive = path.join(folder, name);
    let st;
    try { st = await fs.lstat(archive); } catch { throw new BackupError(404, "El archivo de esa copia ya no está en la carpeta."); }
    if (!st.isFile() || st.isSymbolicLink()) throw new BackupError(400, "La copia no es un archivo normal.");
    if (path.dirname(archive) !== folder) throw new BackupError(400, "Ruta de copia fuera de la carpeta.");
    return { folder, entry, archive, entries };
  }

  private async verifyArchiveMatchesEntry(archive: string, entry: BackupEntry): Promise<ArchiveMeta> {
    let inspected: { meta: ArchiveMeta };
    try { inspected = await this.deps.runWorker<{ meta: ArchiveMeta }>("inspect", { archive }); }
    catch (e) {
      throw new BackupError(409, `La copia está dañada, cambió desde que se creó o no se puede abrir (${e instanceof Error ? e.message : String(e)}); no se ha restaurado nada.`, "verify");
    }
    const m = inspected?.meta;
    if (!m || m.sha256 !== entry.sha256 || m.bytes !== entry.size) {
      throw new BackupError(409, "La copia está dañada o cambió desde que se creó; no se ha restaurado nada.", "verify");
    }
    return m;
  }

  async previewRestore(name: string, sourceFolder?: string): Promise<Record<string, unknown>> {
    const { entry, archive } = await this.locateEntry(name, sourceFolder);
    const meta = await this.verifyArchiveMatchesEntry(archive, entry);
    const preview = await this.deps.runWorker<Record<string, unknown>>("preview", { archive, vaultRoot: this.vaultRoot });
    return {
      ...preview,
      backup: entry,
      meta,
      rePairNotice: "Al restaurar se restablecen los datos de la copia sin secretos: tendrás que volver a emparejar los móviles y volver a añadir los calendarios externos (viven fuera de la bóveda y no se copian). Antes se guardará una copia verificada de la bóveda actual y se restaurará en una carpeta nueva; la bóveda actual no se toca hasta reiniciar Kioku.",
    };
  }

  /**
   * Prepara una restauración: copia verificada de lo actual, extracción a carpeta nueva y diario para activar al reiniciar.
   * No modifica la bóveda activa. Devuelve los datos de la restauración preparada.
   */
  async prepareRestore(name: string, confirm: unknown, sourceFolder?: string): Promise<{ prepared: PreparedRestore; entry: BackupEntry; preRestoreBackup: BackupEntry | null; status: BackupStatus }> {
    if (confirm !== true) throw new BackupError(400, "Confirma que quieres restaurar esta copia.");
    const r = await this.runWithLock(async () => {
      const { entry, archive } = await this.locateEntry(name, sourceFolder);
      const meta = await this.verifyArchiveMatchesEntry(archive, entry);

      // Formato: no se restaura una copia de una versión más nueva de Kioku.
      const journalPath = restoreJournalPath(this.vaultRoot);
      if (existsSync(journalPath)) throw new BackupError(409, "Ya hay una restauración pendiente. Reinicia Kioku para completarla antes de preparar otra.");
      const base = path.basename(this.vaultRoot);
      const parent = path.dirname(this.vaultRoot);
      const stamp = stampUtc(this.now());
      const preparedDir = path.join(parent, `.${base}.restaurado-${stamp}`);
      const previousDir = path.join(parent, `.${base}.anterior-${stamp}`);
      if (existsSync(preparedDir) || existsSync(previousDir)) throw new BackupError(409, "Ya existe una carpeta de restauración con ese nombre; espera un segundo y vuelve a intentarlo.");

      // 1) Copia verificada de lo que hay ahora (si la bóveda actual existe), antes de extraer nada.
      let preRestoreBackup: BackupEntry | null = null;
      if (existsSync(this.vaultRoot)) {
        const pre = await this.createBackupLocked("pre-restore", false, true);
        preRestoreBackup = pre.entry;
      }

      let extracted = false;
      try {
        // 2) Extracción segura a una carpeta hermana nueva (valida rutas, enlaces, dispositivos y tamaños).
        const ex = await this.deps.runWorker<{ files: number; warnings?: string[] }>("extract", { archive, dest: preparedDir });
        extracted = true;
        if (!ex || ex.files !== meta.files) {
          throw new BackupError(500, "La extracción no coincide con el archivo de la copia; no se ha cambiado la bóveda actual.");
        }
        const restoreWarnings = (ex.warnings ?? []).filter((w): w is string => typeof w === "string" && w !== "");
        let format;
        try { format = await readVaultFormat(preparedDir); }
        catch (e) { throw new BackupError(409, e instanceof FormatError ? e.message : `La copia restaurada tiene un formato ilegible: ${(e as Error).message}`); }
        if (format.format.version > FORMAT_VERSION) {
          throw new BackupError(409,
            `La copia procede de una versión más nueva de Kioku (formato ${format.format.version}; esta admite hasta el ${FORMAT_VERSION}). No se ha cambiado la bóveda actual; actualiza Kioku antes de restaurarla.`);
        }
        // Comprobación de verdad de la carpeta extraída: recuento de archivos y tamaños.
        let fileCount = 0, totalSize = 0;
        const walk = async (dir: string): Promise<void> => {
          for (const e of await fs.readdir(dir, { withFileTypes: true })) {
            const full = path.join(dir, e.name);
            if (e.isSymbolicLink()) throw new BackupError(409, "La copia restaurada contiene un enlace simbólico; no se activa.");
            if (e.isDirectory()) await walk(full);
            else if (e.isFile()) { fileCount++; totalSize += (await fs.lstat(full)).size; }
            else throw new BackupError(409, "La copia restaurada contiene una entrada especial; no se activa.");
          }
        };
        await walk(preparedDir);
        if (fileCount !== meta.files || totalSize !== meta.totalBytes) {
          throw new BackupError(500, "La carpeta restaurada no coincide con el archivo de la copia; no se ha cambiado la bóveda actual.");
        }

        // 3) Diario junto a la bóveda: al arrancar se completa el cambio, o se conserva la anterior si se interrumpió.
        const journal: RestoreJournal = {
          version: 1, root: this.vaultRoot, restoredDir: preparedDir, previousDir,
          backupName: name, preRestoreBackupName: preRestoreBackup?.name ?? null,
          createdAt: this.now().toISOString(), phase: "prepared",
        };
        const jtmp = `${journalPath}.${process.pid}.${Date.now()}.tmp`;
        try {
          await fs.writeFile(jtmp, JSON.stringify(journal, null, 2) + "\n", { encoding: "utf8", mode: 0o600 });
          await fs.rename(jtmp, journalPath);
        } catch (e) {
          await fs.rm(jtmp, { force: true }).catch(() => {});
          throw new BackupError(500, `No se pudo escribir el diario de restauración: ${(e as Error).message}. No se ha cambiado la bóveda actual.`);
        }
        return {
          prepared: { backupName: name, restoredDir: preparedDir, previousDir, preRestoreBackupName: preRestoreBackup?.name ?? null, journalPath, ...(restoreWarnings.length ? { warnings: restoreWarnings } : {}) },
          entry, preRestoreBackup,
        };
      } catch (e) {
        if (extracted || existsSync(preparedDir)) {
          // Solo se limpia la carpeta nueva que creó esta operación; la bóveda actual no se toca.
          if (path.basename(preparedDir).startsWith(`.${base}.restaurado-`)) await fs.rm(preparedDir, { recursive: true, force: true }).catch(() => {});
        }
        throw e instanceof BackupError ? e : friendlyBackupError(e, "restaurar");
      }
    });
    return { ...r, status: await this.status() };
  }
}

/* ───────── cerrojo de la bóveda, runtime, avisos y cancelación ───────── */

function readRuntimeInfo(file: string): { pid: number; port: number; vaultId?: string; procStart?: string } | null {
  try {
    const raw = JSON.parse(readFileSync(file, "utf8")) as { pid?: unknown; port?: unknown; vaultId?: unknown; procStart?: unknown };
    if (typeof raw.pid !== "number" || !Number.isInteger(raw.pid) || raw.pid <= 0) return null;
    if (typeof raw.port !== "number" || !Number.isInteger(raw.port) || raw.port <= 0 || raw.port > 65535) return null;
    return {
      pid: raw.pid, port: raw.port,
      ...(typeof raw.vaultId === "string" ? { vaultId: raw.vaultId } : {}),
      ...(typeof raw.procStart === "string" ? { procStart: raw.procStart } : {}),
    };
  } catch { return null; }
}

/** ¿Responde en su puerto el daemon de runtime.json y es ESTA bóveda? (pid+hora de inicio y /api/health) */
async function daemonAnswersForVault(runtimeFile: string, vaultId: string): Promise<boolean> {
  const rt = readRuntimeInfo(runtimeFile);
  if (!rt) return false;
  if (!sameProcessAlive(rt.pid, rt.procStart)) return false;
  if (rt.vaultId && rt.vaultId !== vaultId) return false;
  try {
    const res = await fetch(`http://127.0.0.1:${rt.port}/api/health?vault=1`, { signal: AbortSignal.timeout(800) });
    if (!res.ok) return false;
    const body = await res.json() as { ok?: unknown; vaultId?: unknown };
    return body?.ok === true && body.vaultId === vaultId;
  } catch { return false; }
}

async function acquireVaultSwitchLock(file: string, staleMs: number, now: () => Date): Promise<() => Promise<void>> {
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const token = randomUUID();
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fh = await fs.open(file, "wx", 0o600);
      try { await fh.writeFile(JSON.stringify({ pid: process.pid, procStart: processStartTime(process.pid), token, startedAt: now().toISOString() })); } finally { await fh.close(); }
      return async () => {
        try {
          const raw = JSON.parse(await fs.readFile(file, "utf8")) as { token?: unknown };
          if (raw.token === token) await fs.rm(file, { force: true });
        } catch { /* ya no está */ }
      };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      let stale = false;
      try {
        const raw = JSON.parse(await fs.readFile(file, "utf8")) as { pid?: unknown; startedAt?: unknown; procStart?: unknown };
        const age = typeof raw.startedAt === "string" ? now().getTime() - Date.parse(raw.startedAt) : Infinity;
        const pid = typeof raw.pid === "number" ? raw.pid : NaN;
        const hasStart = typeof raw.procStart === "string" && raw.procStart !== "";
        // Los cerrojos nuevos llevan pid + hora de inicio del proceso; sin ella no se puede verificar el PID.
        const alive = hasStart && sameProcessAlive(pid, raw.procStart);
        stale = !alive;
      } catch { stale = true; }
      if (stale && attempt === 0) { await fs.rm(file, { force: true }).catch(() => {}); continue; }
      throw new BackupError(409, "Ya hay otro proceso de Kioku cambiando o migrando esta bóveda. No se ha tocado nada.", "vault-in-use");
    }
  }
  throw new BackupError(409, "No se pudo tomar el cerrojo de la bóveda; no se ha tocado nada.", "vault-in-use");
}

async function dirSize(dir: string): Promise<number> {
  let total = 0;
  const walk = async (d: string): Promise<void> => {
    let entries;
    try { entries = await fs.readdir(d, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const full = path.join(d, e.name);
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) await walk(full);
      else if (e.isFile()) { try { total += (await fs.lstat(full)).size; } catch { /* desapareció */ } }
    }
  };
  await walk(dir);
  return total;
}

/** Cancela una restauración preparada que aún no se activó; nunca borra la bóveda activa. */
export async function cancelPendingRestore(vaultRoot: string): Promise<{ cancelled: boolean }> {
  const root = path.resolve(vaultRoot);
  const journalPath = restoreJournalPath(root);
  let raw: unknown;
  try { raw = JSON.parse(readFileSync(journalPath, "utf8")); }
  catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") throw new BackupError(400, "No hay ninguna restauración pendiente.", "no-pending");
    throw new BackupError(500, `No se pudo leer el diario de restauración: ${(e as Error).message}`);
  }
  let j: RestoreJournal;
  try { j = validateJournal(raw, root); }
  catch (e) { throw new BackupError(409, e instanceof Error ? e.message : String(e)); }
  const isDir = async (p: string) => !!await fs.lstat(p).then((s) => s.isDirectory(), () => false);
  const rootOk = await isDir(root);
  const restoredOk = await isDir(j.restoredDir);
  const previousOk = await isDir(j.previousDir);
  if (j.phase === "prepared") {
    if (previousOk) throw new BackupError(409, "El diario de restauración está en un estado inesperado; no se ha tocado nada.");
    if (rootOk && restoredOk) {
      await fs.rm(j.restoredDir, { recursive: true, force: true });
      await fs.rm(journalPath, { force: true });
      return { cancelled: true };
    }
    if (!rootOk && !previousOk && restoredOk) {
      await fs.rm(j.restoredDir, { recursive: true, force: true });
      await fs.rm(journalPath, { force: true });
      return { cancelled: true };
    }
    if (rootOk && !restoredOk) {
      await fs.rm(journalPath, { force: true });
      return { cancelled: true };
    }
    throw new BackupError(409, "No se pudo cancelar la restauración en este estado; no se ha tocado nada.");
  }
  if (j.phase === "old-moved") {
    if (rootOk && previousOk && !restoredOk) {
      throw new BackupError(409, "La restauración ya se completó y la bóveda anterior está apartada; no hay nada que cancelar.", "already-completed");
    }
    if (!rootOk && previousOk) {
      await fs.rename(j.previousDir, root);
      if (restoredOk) await fs.rm(j.restoredDir, { recursive: true, force: true }).catch(() => {});
      await fs.rm(journalPath, { force: true });
      return { cancelled: true };
    }
    throw new BackupError(409, "No se pudo cancelar la restauración en este estado; no se ha tocado nada.");
  }
  throw new BackupError(409, "Estado de restauración desconocido; no se ha tocado nada.");
}

/* ───────── recuperación del cambio de bóveda al arrancar ───────── */

export interface RestoreRecoveryResult { recovered: boolean; action: "none" | "switched" | "rolled-back" | "cleaned"; previousDir?: string }

function validateJournal(raw: unknown, root: string): RestoreJournal {
  const o = raw as Partial<RestoreJournal> | null;
  const absRoot = path.resolve(root);
  const base = path.basename(absRoot);
  const parent = path.dirname(absRoot);
  if (!o || typeof o !== "object" || o.version !== 1 || typeof o.root !== "string" || path.resolve(o.root) !== absRoot) {
    throw new Error("El diario de restauración no corresponde a esta bóveda; no se ha tocado nada.");
  }
  for (const k of ["restoredDir", "previousDir"] as const) {
    const v = o[k];
    if (typeof v !== "string" || path.dirname(path.resolve(v)) !== parent) throw new Error(`Ruta insegura en el diario de restauración (${k}).`);
    const bn = path.basename(path.resolve(v));
    const prefix = k === "restoredDir" ? `.${base}.restaurado-` : `.${base}.anterior-`;
    if (!bn.startsWith(prefix)) throw new Error(`Carpeta inesperada en el diario de restauración (${k}).`);
  }
  if (o.phase !== "prepared" && o.phase !== "old-moved") throw new Error("Fase desconocida en el diario de restauración.");
  return o as RestoreJournal;
}

async function writeJournalAtomic(file: string, j: RestoreJournal): Promise<void> {
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(j, null, 2) + "\n", { encoding: "utf8", mode: 0o600 });
  await fs.rename(tmp, file);
}

/**
 * Completa o revierte un cambio de bóveda pendiente. Lo llama `BackupManager.activatePendingOnDaemonStart`
 * (solo el arranque del daemon) y no debe invocarse desde otros comandos.
 * Si se interrumpió a mitad, deja la bóveda anterior intacta o completa el cambio ya verificado.
 */
export async function recoverPendingRestore(vaultRoot: string): Promise<RestoreRecoveryResult> {
  const root = path.resolve(vaultRoot);
  const base = path.basename(root);
  const parent = path.dirname(root);
  const journalPath = restoreJournalPath(root);
  let raw: unknown;
  try {
    // lstat primero: si el diario no existe no se lee nada (importante con archivos de la bóveda sin descargar).
    await fs.lstat(journalPath);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return { recovered: false, action: "none" };
    throw new Error(`No se pudo comprobar el diario de restauración pendiente (${journalPath}): ${(e as Error).message}. No se ha tocado nada.`);
  }
  try { raw = JSON.parse(readFileSync(journalPath, "utf8")); }
  catch (e) {
    throw new Error(`No se pudo leer el diario de restauración pendiente (${journalPath}): ${(e as Error).message}. No se ha tocado nada.`);
  }
  const j = validateJournal(raw, root);
  const exists = async (p: string) => !!await fs.lstat(p).then((s) => s.isDirectory(), () => false);
  const rootOk = await exists(root);
  const restoredOk = await exists(j.restoredDir);
  const previousOk = await exists(j.previousDir);

  // Un intento anterior pudo dejar la bóveda anterior apartada con el nuevo ya en su sitio: se conserva el nuevo y la anterior.
  if (rootOk && previousOk && !restoredOk && j.phase === "old-moved") {
    await fs.rm(journalPath, { force: true });
    return { recovered: true, action: "cleaned", previousDir: j.previousDir };
  }
  // Si la bóveda anterior está apartada pero la raíz falta, se devuelve la anterior (nunca se pierde).
  if (!rootOk && previousOk) {
    await fs.rename(j.previousDir, root);
    if (restoredOk) await fs.rm(j.restoredDir, { recursive: true, force: true }).catch(() => {});
    await fs.rm(journalPath, { force: true });
    return { recovered: true, action: "rolled-back" };
  }
  // Estado preparado y verificado: se completa el cambio que el usuario confirmó.
  if (j.phase === "prepared" && rootOk && restoredOk && !previousOk) {
    await fs.rename(root, j.previousDir);
    const moved: RestoreJournal = { ...j, phase: "old-moved" };
    try { await writeJournalAtomic(journalPath, moved); } catch { /* si falla el diario, se decide por lo que hay en disco */ }
    try {
      await fs.rename(j.restoredDir, root);
    } catch (e) {
      // Vuelta atrás: la bóveda anterior sigue intacta.
      await fs.rename(j.previousDir, root).catch(() => {});
      await fs.rm(journalPath, { force: true }).catch(() => {});
      throw new Error(`No se pudo activar la bóveda restaurada; se ha conservado la anterior: ${(e as Error).message}`);
    }
    await fs.rm(journalPath, { force: true }).catch(() => {});
    return { recovered: true, action: "switched", previousDir: j.previousDir };
  }
  // Restauración de una bóveda que ya no existía (borrada): se activa la copia restaurada verificada.
  if (j.phase === "prepared" && !rootOk && !previousOk && restoredOk) {
    await fs.rename(j.restoredDir, root);
    await fs.rm(journalPath, { force: true }).catch(() => {});
    return { recovered: true, action: "switched" };
  }
  // Preparación a medias: no se activa nada; la anterior sigue intacta y se limpia lo temporal.
  if (rootOk && !previousOk) {
    if (restoredOk) await fs.rm(j.restoredDir, { recursive: true, force: true }).catch(() => {});
    await fs.rm(journalPath, { force: true });
    return { recovered: true, action: "rolled-back" };
  }
  if (!rootOk && !previousOk) {
    throw new Error(`La bóveda no está en ${root} y la restauración pendiente no tiene una copia anterior válida (${j.previousDir}). No se ha tocado nada; revisa los archivos antes de continuar.`);
  }
  throw new Error("El diario de restauración está en un estado inesperado; no se ha tocado nada. Revisa el archivo junto a la bóveda.");
}
