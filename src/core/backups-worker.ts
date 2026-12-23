// Proceso hijo para copias y restauraciones: exportVault/restoreVault son síncronos y no deben bloquear el daemon.
// Protocolo: JSON por stdin; un único JSON por stdout.
import { createHash } from "node:crypto";
import { closeSync, lstatSync, openSync, promises as fs, readSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { classifyBackupPath, exportVault, isSqliteFile, restoreVault } from "./portability.ts";
import { inspectTarArchive, mergeLimits, sha256File, type ArchiveLimits } from "./tar-safe.ts";

export interface WorkerRequest { cmd: "create" | "inspect" | "preview" | "extract"; args: Record<string, unknown> }
export interface ArchiveMeta { bytes: number; sha256: string; files: number; notes: number; attachments: number; entries: number; totalBytes: number }

function skipForCompare(rel: string): boolean {
  if (rel.startsWith(".kioku/")) {
    // memory.db se compara por firma lógica aparte; el resto sigue la misma clasificación exacta que la copia.
    if (rel === ".kioku/memory.db") return true;
    // El historial de versiones es prescindible: viaja en la copia, pero no cuenta como «cambio» para quien restaura.
    if (rel.startsWith(".kioku/history/")) return true;
    // Archivos auxiliares de una base abierta: van dentro de su instantánea.
    if (/\.(?:db|sqlite3?)-(?:wal|shm|journal)$/.test(rel)) return true;
    return classifyBackupPath(rel.split("/")) !== "include";
  }
  return false;
}

function hashFile(file: string): string {
  const fd = openSync(file, "r");
  try {
    const h = createHash("sha256");
    const buf = Buffer.allocUnsafe(1024 * 1024);
    for (;;) {
      const n = readSync(fd, buf, 0, buf.length, null);
      if (!n) break;
      h.update(buf.subarray(0, n));
    }
    return h.digest("hex");
  } finally { closeSync(fd); }
}

interface ManifestEntry { kind: "notes" | "attachments" | "internal"; hash: string; size: number }

/** Firma lógica de memory.db: la instantánea VACUUM INTO cambia los bytes aunque los recuerdos sean los mismos. */
function memorySignature(file: string): string | null {
  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(file, { readOnly: true });
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'memories_fts%'").all() as { name: string }[];
    const data: Record<string, unknown[]> = {};
    for (const t of tables.sort((a, b) => a.name.localeCompare(b.name))) {
      if (!/^[a-z_]+$/.test(t.name)) continue;
      data[t.name] = db.prepare(`SELECT * FROM "${t.name}" ORDER BY 1`).all();
    }
    return createHash("sha256").update(JSON.stringify(data)).digest("hex");
  } catch {
    return null;
  } finally {
    try { db?.close(); } catch { /* ya cerrada */ }
  }
}

async function manifest(root: string): Promise<Map<string, ManifestEntry>> {
  const out = new Map<string, ManifestEntry>();
  const walk = async (dir: string, rel: string): Promise<void> => {
    for (const e of await fs.readdir(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name);
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) { await walk(full, r); continue; }
      if (!e.isFile()) continue;
      if (skipForCompare(r)) continue;
      const st = await fs.lstat(full);
      const kind: ManifestEntry["kind"] = r.startsWith(".kioku/") ? "internal" : /\.md$/i.test(r) ? "notes" : "attachments";
      // Una instantánea SQLite cambia de bytes y tamaño con los mismos datos: se compara su contenido.
      const sig = kind === "internal" && isSqliteFile(full) ? memorySignature(full) : null;
      out.set(r, sig ? { kind, hash: sig, size: 0 } : { kind, hash: hashFile(full), size: st.size });
    }
  };
  await walk(root, "");
  const mem = path.join(root, ".kioku", "memory.db");
  try {
    if ((await fs.lstat(mem)).isFile()) {
      const sig = memorySignature(mem) ?? hashFile(mem);
      // El tamaño físico de una instantánea SQLite puede variar; se compara la firma lógica.
      out.set(".kioku/memory.db", { kind: "internal", hash: sig, size: 0 });
    }
  } catch { /* sin memoria */ }
  return out;
}

interface WorkerResultCreate { meta: ArchiveMeta; warnings: string[]; symlinks: string[]; omittedSecrets: string[] }

async function createArchive(vaultRoot: string, dest: string): Promise<WorkerResultCreate> {
  const r = exportVault(vaultRoot, dest);
  const listing = await inspectTarArchive(dest);
  const st = lstatSync(dest);
  return {
    meta: { bytes: st.size, sha256: sha256File(dest), files: listing.files, notes: listing.notes, attachments: listing.attachments, entries: listing.entries, totalBytes: listing.totalBytes },
    warnings: r.warnings, symlinks: r.symlinks, omittedSecrets: r.omittedSecrets,
  };
}

async function run(req: WorkerRequest): Promise<unknown> {
  const args = req.args ?? {};
  if (req.cmd === "create") {
    const vaultRoot = String(args.vaultRoot ?? "");
    const dest = String(args.dest ?? "");
    if (!vaultRoot || !dest) throw new Error("Faltan rutas para crear la copia");
    return await createArchive(vaultRoot, dest);
  }
  if (req.cmd === "inspect") {
    const archive = String(args.archive ?? "");
    if (!archive) throw new Error("Falta el archivo de copia");
    const listing = await inspectTarArchive(archive, args.limits as Partial<ArchiveLimits> | undefined);
    const st = lstatSync(archive);
    const meta: ArchiveMeta = { bytes: st.size, sha256: sha256File(archive), files: listing.files, notes: listing.notes, attachments: listing.attachments, entries: listing.entries, totalBytes: listing.totalBytes };
    return { meta, listing: { topLevel: listing.topLevel, skippedLinks: listing.skippedLinks } };
  }
  if (req.cmd === "extract") {
    const archive = String(args.archive ?? "");
    const dest = String(args.dest ?? "");
    if (!archive || !dest) throw new Error("Faltan rutas para extraer la copia");
    const r = await restoreVault(archive, dest, { limits: args.limits as Partial<ArchiveLimits> | undefined });
    return { files: r.files, warnings: r.warnings, skippedLinks: r.skippedLinks };
  }
  if (req.cmd === "preview") {
    const archive = String(args.archive ?? "");
    const vaultRoot = String(args.vaultRoot ?? "");
    if (!archive || !vaultRoot) throw new Error("Faltan rutas para la vista previa");
    const listing = await inspectTarArchive(archive, args.limits as Partial<ArchiveLimits> | undefined);
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "kioku-preview-"));
    try {
      const dest = path.join(tmp, "vista");
      await restoreVault(archive, dest, { limits: mergeLimits(args.limits as Partial<ArchiveLimits> | undefined) });
      // restoreVault deja el contenido sin la carpeta raíz del tar.
      const [cur, restored] = await Promise.all([manifest(vaultRoot), manifest(dest)]);
      const keys = new Set([...cur.keys(), ...restored.keys()]);
      const diff = {
        notes: { added: [] as string[], removed: [] as string[], changed: [] as string[] },
        attachments: { added: [] as string[], removed: [] as string[], changed: [] as string[] },
        internal: { added: [] as string[], removed: [] as string[], changed: [] as string[] },
      };
      for (const k of keys) {
        const a = cur.get(k), b = restored.get(k);
        const kind = b?.kind ?? a!.kind;
        const bucket = diff[kind];
        if (!a) bucket.added.push(k);
        else if (!b) bucket.removed.push(k);
        else if (a.hash !== b.hash || a.size !== b.size) bucket.changed.push(k);
      }
      for (const bucket of Object.values(diff)) for (const arr of Object.values(bucket)) arr.sort();
      const counts = (m: Map<string, ManifestEntry>) => {
        let notes = 0, attachments = 0, internal = 0;
        for (const v of m.values()) {
          if (v.kind === "notes") notes++;
          else if (v.kind === "attachments") attachments++;
          else internal++;
        }
        return { notes, attachments, internal, files: m.size };
      };
      const curCounts = counts(cur), resCounts = counts(restored);
      const samples = {
        added: [...diff.notes.added, ...diff.attachments.added, ...diff.internal.added].slice(0, 20),
        removed: [...diff.notes.removed, ...diff.attachments.removed, ...diff.internal.removed].slice(0, 20),
        changed: [...diff.notes.changed, ...diff.attachments.changed, ...diff.internal.changed].slice(0, 20),
      };
      const changedTotal = (d: typeof diff) => d.notes.added.length + d.notes.removed.length + d.notes.changed.length +
        d.attachments.added.length + d.attachments.removed.length + d.attachments.changed.length +
        d.internal.added.length + d.internal.removed.length + d.internal.changed.length;
      return {
        archive: { bytes: lstatSync(archive).size, files: listing.files, notes: listing.notes, attachments: listing.attachments, totalBytes: listing.totalBytes },
        current: curCounts,
        restored: resCounts,
        changes: {
          notes: { added: diff.notes.added.length, removed: diff.notes.removed.length, changed: diff.notes.changed.length },
          attachments: { added: diff.attachments.added.length, removed: diff.attachments.removed.length, changed: diff.attachments.changed.length },
          internal: { added: diff.internal.added.length, removed: diff.internal.removed.length, changed: diff.internal.changed.length },
          identical: changedTotal(diff) === 0,
          total: changedTotal(diff),
        },
        samples,
      };
    } finally {
      await fs.rm(tmp, { recursive: true, force: true }).catch(() => {});
    }
  }
  throw new Error("Comando de copia desconocido");
}

async function main(): Promise<void> {
  try {
    const raw = await new Promise<string>((resolve, reject) => {
      let data = "";
      process.stdin.setEncoding("utf8");
      process.stdin.on("data", (c) => { data += c; });
      process.stdin.on("end", () => resolve(data));
      process.stdin.on("error", reject);
    });
    const req = JSON.parse(raw) as WorkerRequest;
    const out = await run(req);
    process.stdout.write(JSON.stringify({ ok: true, ...(out as object) }));
  } catch (e) {
    const err = e as Error & { code?: string; status?: number };
    process.stdout.write(JSON.stringify({ ok: false, error: err.message || String(e), code: err.code, status: err.status }));
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) void main();
