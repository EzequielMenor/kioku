// Versión de formato de la bóveda (`.kioku/format.json`) y migraciones explícitas e idempotentes.
// Regla conservadora: si la bóveda viene de una versión más nueva, no se escribe nada y se explica qué hacer.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, promises as fs, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

export const FORMAT_FILE = "format.json";
export const INTERNAL_DIR_NAME = ".kioku";
export const FORMAT_VERSION = 1;

export interface VaultFormat {
  version: number;
  migrations: string[];
}

export interface MigrationContext {
  root: string;
  internalDir: string;
  lstat(rel: string): Promise<import("node:fs").Stats | null>;
  readText(rel: string): Promise<string | null>;
  writeText(rel: string, text: string): Promise<void>;
  writeBytes(rel: string, data: Uint8Array): Promise<void>;
  remove(rel: string): Promise<void>;
}

export interface FormatMigration {
  id: string;
  /** Versión de formato a la que lleva esta migración (consecutiva: 1, 2, 3…). */
  toVersion: number;
  /** Si toca datos/estado de la bóveda: antes se guarda una copia automática de `.kioku/`. */
  changes: boolean;
  description: string;
  up(ctx: MigrationContext): Promise<void>;
}

/** Registro ordenado de migraciones. La versión 1 es solo la marca inicial: no cambia datos. */
export const MIGRATIONS: FormatMigration[] = [
  {
    id: "001-formato-inicial",
    toVersion: 1,
    changes: false,
    description: "Marca la bóveda con el formato 1 sin modificar notas ni datos internos",
    async up() { /* nada que convertir: las bóvedas anteriores ya son compatibles */ },
  },
];

export type FormatErrorCode = "invalid" | "newer" | "gap" | "backup-failed" | "migration-failed" | "daemon-only";

export class FormatError extends Error {
  code: FormatErrorCode;
  constructor(code: FormatErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

function parseFormat(text: string, where: string): VaultFormat {
  let raw: unknown;
  try { raw = JSON.parse(text); } catch {
    throw new FormatError("invalid", `${where} no es JSON válido: corrígelo o restaura una copia antes de abrir la bóveda; no se ha modificado nada.`);
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new FormatError("invalid", `${where} no tiene el formato esperado; no se ha modificado nada.`);
  }
  const o = raw as { version?: unknown; migrations?: unknown };
  if (typeof o.version !== "number" || !Number.isInteger(o.version) || o.version < 0) {
    throw new FormatError("invalid", `${where} tiene una versión de formato inválida; no se ha modificado nada.`);
  }
  if (o.migrations !== undefined && (!Array.isArray(o.migrations) || o.migrations.some((x) => typeof x !== "string"))) {
    throw new FormatError("invalid", `${where} tiene un registro de migraciones inválido; no se ha modificado nada.`);
  }
  return { version: o.version, migrations: Array.isArray(o.migrations) ? o.migrations as string[] : [] };
}

/** Lee `.kioku/format.json` sin escribir. Sin archivo = anterior a la primera versión (versión 0). */
export async function readVaultFormat(root: string): Promise<{ exists: boolean; format: VaultFormat }> {
  const file = path.join(path.resolve(root), INTERNAL_DIR_NAME, FORMAT_FILE);
  let st;
  try { st = await fs.lstat(file); } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return { exists: false, format: { version: 0, migrations: [] } };
    throw e;
  }
  if (!st.isFile() || st.isSymbolicLink()) throw new FormatError("invalid", `${file} no es un archivo normal; no se ha modificado nada.`);
  const text = readFileSync(file, "utf8");
  return { exists: true, format: parseFormat(text, ".kioku/format.json") };
}

function contextFor(root: string): MigrationContext {
  const r = path.resolve(root);
  const internal = path.join(r, INTERNAL_DIR_NAME);
  const resolveInternal = (rel: string): string => {
    const clean = rel.replaceAll("\\\\", "/");
    if (!clean || path.isAbsolute(clean) || clean.split("/").some((s) => s === "..")) {
      throw new FormatError("invalid", `Ruta interna inválida: ${rel}`);
    }
    const full = path.resolve(internal, clean);
    if (full !== internal && !full.startsWith(internal + path.sep)) throw new FormatError("invalid", `Ruta fuera de .kioku: ${rel}`);
    return full;
  };
  const atomic = async (full: string, data: string | Uint8Array): Promise<void> => {
    await fs.mkdir(path.dirname(full), { recursive: true });
    const tmp = `${full}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`;
    await fs.writeFile(tmp, data);
    await fs.rename(tmp, full);
  };
  return {
    root: r,
    internalDir: internal,
    async lstat(rel) { try { return await fs.lstat(resolveInternal(rel)); } catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return null; throw e; } },
    async readText(rel) { try { return await fs.readFile(resolveInternal(rel), "utf8"); } catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return null; throw e; } },
    async writeText(rel, text) { await atomic(resolveInternal(rel), text); },
    async writeBytes(rel, data) { await atomic(resolveInternal(rel), data); },
    async remove(rel) { await fs.rm(resolveInternal(rel), { force: true }); },
  };
}

function timestamp(d: Date): string {
  return d.toISOString().replace(/[:.]/g, "-");
}

/** Copia verificada de `.kioku/` antes de una migración con cambios. Devuelve la ruta del archivo. */
export async function backupInternalState(root: string, fromVersion: number, toVersion: number, now = new Date()): Promise<string> {
  const r = path.resolve(root);
  const internal = path.join(r, INTERNAL_DIR_NAME);
  const dir = path.join(internal, "format-backups");
  const name = `format-v${fromVersion}-a-v${toVersion}-${timestamp(now)}.tar.gz`;
  const dest = path.join(dir, name);
  try {
    await fs.mkdir(dir, { recursive: true });
    const tmp = path.join(dir, `.${name}.${process.pid}.${Date.now()}.tmp`);
    try {
      // Se excluye la propia carpeta de copias para no anidar tar.gz y el índice derivado.
      const t = spawnSync("tar", ["-czf", tmp, "--exclude=.kioku/format-backups", "--exclude=.kioku/index.db", "--exclude=.kioku/index.db-wal", "--exclude=.kioku/index.db-shm", "-C", r, ".kioku"], { encoding: "utf8" });
      if (t.status !== 0) throw new Error(t.stderr || "tar falló");
      const check = spawnSync("tar", ["-tzf", tmp], { encoding: "utf8" });
      if (check.status !== 0 || !check.stdout.trim()) throw new Error("la copia no se pudo leer");
      await fs.rename(tmp, dest);
      return dest;
    } catch (e) {
      await fs.rm(tmp, { force: true }).catch(() => {});
      throw e;
    }
  } catch (e) {
    throw new FormatError("backup-failed",
      `No se pudo guardar la copia automática del estado interno antes de migrar (${e instanceof Error ? e.message : String(e)}). ` +
      "No se ha migrado nada. Comprueba el espacio libre y los permisos de .kioku y vuelve a abrir Kioku.");
  }
}

/** Restaura `.kioku/` desde la copia previa a una migración fallida, conservando la propia copia. */
async function rollbackInternalState(root: string, backupFile: string): Promise<void> {
  const r = path.resolve(root);
  const internal = path.join(r, INTERNAL_DIR_NAME);
  if (!existsSync(backupFile)) throw new Error("la copia previa a la migración ya no existe");
  const stage = `${internal}.rollback-${process.pid}-${Date.now()}`;
  const failed = `${internal}.fallido-${process.pid}-${Date.now()}`;
  try {
    await fs.mkdir(stage, { recursive: true });
    const x = spawnSync("tar", ["-xzf", backupFile, "-C", stage, "--no-same-owner"], { encoding: "utf8" });
    if (x.status !== 0) throw new Error(x.stderr || "no se pudo extraer la copia previa");
    const restored = path.join(stage, INTERNAL_DIR_NAME);
    if (!existsSync(restored)) throw new Error("la copia previa no contiene .kioku");
    // La carpeta de copias de formato se conserva para no perder el diagnóstico ni otras copias.
    const oldBackups = path.join(internal, "format-backups");
    if (existsSync(oldBackups)) await fs.cp(oldBackups, path.join(restored, "format-backups"), { recursive: true, force: true });
    await fs.rename(internal, failed);
    try {
      await fs.rename(restored, internal);
    } catch (e) {
      await fs.rename(failed, internal).catch(() => {});
      throw e;
    }
    await fs.rm(failed, { recursive: true, force: true }).catch(() => {});
  } finally {
    await fs.rm(stage, { recursive: true, force: true }).catch(() => {});
  }
}

export interface EnsureFormatOptions {
  migrations?: FormatMigration[];
  /** Versión actual que entiende este código (por defecto FORMAT_VERSION). Solo se cambia en pruebas. */
  formatVersion?: number;
  now?: () => Date;
  /** Por defecto true en la API de bajo nivel; Kioku.open y los demás comandos pasan false: solo el daemon aplica cambios. */
  allowChanges?: boolean;
}

/** ¿Hay alguna migración con cambios pendiente? Sin cambios no hay nada que solo el daemon deba hacer. */
export async function hasPendingFormatChanges(root: string, opts: Pick<EnsureFormatOptions, "migrations" | "formatVersion"> = {}): Promise<boolean> {
  try {
    const { format } = await readVaultFormat(root);
    const current = opts.formatVersion ?? FORMAT_VERSION;
    if (format.version >= current) return false;
    const migrations = [...(opts.migrations ?? MIGRATIONS)].sort((a, b) => a.toVersion - b.toVersion);
    return migrations.some((m) => m.toVersion > format.version && m.toVersion <= current && m.changes);
  } catch {
    return false;
  }
}

/**
 * Comprueba y, si hace falta, aplica las migraciones en orden antes de abrir la bóveda.
 * Sin `.kioku/format.json` se considera versión 0 («anterior a la primera versión»).
 */
export async function ensureVaultFormat(root: string, opts: EnsureFormatOptions = {}): Promise<{ version: number; migrated: boolean }> {
  const r = path.resolve(root);
  const migrations = [...(opts.migrations ?? MIGRATIONS)].sort((a, b) => a.toVersion - b.toVersion);
  const current = opts.formatVersion ?? FORMAT_VERSION;
  const now = opts.now ?? (() => new Date());
  const { exists, format } = await readVaultFormat(r);

  if (format.version > current) {
    throw new FormatError("newer",
      `Esta bóveda la escribió una versión más nueva de Kioku (formato ${format.version}; esta versión entiende hasta el ${current}). ` +
      "No se ha modificado nada. Actualiza Kioku a la última versión para abrirla, o restaura una copia anterior desde Ajustes.");
  }

  const pending = migrations.filter((m) => m.toVersion > format.version);
  for (const [i, m] of pending.entries()) {
    const expected = format.version + i + 1;
    if (m.toVersion !== expected) {
      throw new FormatError("gap",
        `No hay una migración de formato para pasar de la versión ${expected - 1} a la ${expected}; no se ha modificado nada. Actualiza Kioku o restaura una copia.`);
    }
  }
  const target = pending.length ? pending[pending.length - 1].toVersion : format.version;
  if (target !== current) {
    throw new FormatError("gap",
      `No hay migraciones de formato hasta la versión ${current} (se llegarían a la ${target}); no se ha modificado nada.`);
  }
  if (!pending.length && exists && format.version === current) return { version: format.version, migrated: false };

  let backupFile: string | null = null;
  if (pending.some((m) => m.changes)) {
    if (opts.allowChanges === false) {
      throw new FormatError("daemon-only",
        "Esta bóveda necesita una migración de formato con cambios; solo la aplica el arranque del daemon de Kioku. " +
        "No se ha modificado nada: abre o reinicia Kioku en el ordenador principal para aplicarla.");
    }
    backupFile = await backupInternalState(r, format.version, target, now());
  }

  const ctx = contextFor(r);
  const applied = [...format.migrations];
  try {
    for (const m of pending) {
      await m.up(ctx);
      if (!applied.includes(m.id)) applied.push(m.id);
    }
    const next: VaultFormat = { version: target, migrations: applied };
    const internal = path.join(r, INTERNAL_DIR_NAME);
    const file = path.join(internal, FORMAT_FILE);
    await fs.mkdir(internal, { recursive: true });
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(next, null, 2) + "\n", "utf8");
    await fs.rename(tmp, file);
    return { version: target, migrated: true };
  } catch (e) {
    let detail = e instanceof Error ? e.message : String(e);
    if (backupFile) {
      try {
        await rollbackInternalState(r, backupFile);
        detail += " Se restauró el estado interno anterior a la migración.";
      } catch (re) {
        detail += ` Además falló la restauración automática (${re instanceof Error ? re.message : String(re)}); la copia previa está en ${backupFile}.`;
      }
    }
    throw new FormatError("migration-failed",
      `Falló una migración de formato (${detail}). No se ha dejado la bóveda a medias; Kioku no la abrirá hasta resolverlo.`);
  }
}
