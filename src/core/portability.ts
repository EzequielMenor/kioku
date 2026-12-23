// Exportar / restaurar / importar. Principio: el origen de una importación es de SOLO LECTURA.
import { spawnSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { chmodSync, closeSync, copyFileSync, existsSync, lstatSync, mkdtempSync, mkdirSync, openSync, promises as fs, readSync, readdirSync, renameSync, rmSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { normKey, parseNote } from "./markdown.ts";
import { ArchiveError, extractTarArchive, mergeLimits, TarWriterSync, type ArchiveLimits } from "./tar-safe.ts";

function inside(child: string, parent: string): boolean {
  const rel = path.relative(parent, child);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

/**
 * Regla de D-33 para archivos desconocidos del primer nivel de `.kioku/`: entran en la copia salvo que su
 * nombre parezca secreto. Nunca se aplica dentro de las carpetas de datos conocidas.
 */
export function looksSecretInternal(name: string): boolean {
  const norm = name.normalize("NFC").toLowerCase();
  if (!norm) return false;
  if (norm === ".env" || norm.startsWith(".env.") || norm === ".envrc") return true;
  if (norm === "auth.json" || norm === "auth.lock") return true;
  if (/\.(pem|key|p12|pfx|keystore)$/.test(norm)) return true;
  if (norm.endsWith(".lock")) return true;
  return /(^|[-_.\s])(secret|secrets|credential|credentials|token|tokens|password|passwd|apikey|api[-_]key|private[-_]?key|vapid)([-_.\s]|$)/.test(norm);
}

/** Comprime en streaming un archivo .tar existente a .tar.gz mediante proceso externo (soporta archivos > 2 GiB sin cargarlos en RAM). */
export function compressTarFile(src: string, dest: string): void {
  const d = path.resolve(dest);
  mkdirSync(path.dirname(d), { recursive: true });
  const stage = path.join(path.dirname(d), `.${path.basename(d)}.${process.pid}.${Date.now()}.tmp`);
  const outFd = openSync(stage, "w", 0o600);
  let r: ReturnType<typeof spawnSync>;
  try {
    r = spawnSync("gzip", ["-n", "-c", src], { stdio: ["ignore", outFd, "pipe"], encoding: "utf8" });
  } finally {
    closeSync(outFd);
  }
  if (r.status !== 0) {
    rmSync(stage, { force: true });
    throw new Error(`gzip falló: ${r.stderr || r.error?.message || `código ${String(r.status)}`}`);
  }
  renameSync(stage, d);
}

const KNOWN_TOP_FILES = new Set([
  "README.txt", "format.json", "templates.json", "assistant.json", "assistant-model.json", "assistant-web.json",
  "model-recents.json", "ai.json", "mobile.json", "notifications.json", "companion.json", "initiative.json",
  "ops.json", "remote-host.json", "routines.json", "kio-links.json",
]);
const EXCLUDED_TOP_TREES = new Set(["format-backups", "docker-runs", "hermes-initiative", "mobile-capture-consent"]);
const EXCLUDED_TOP_FILES = new Set(["index.db", "index.db-wal", "index.db-shm", "memory.db", "memory.db-wal", "memory.db-shm", "memory.db-journal", "runtime.json", "daemon.log", "companion.log", "companion-overlay.pid", "update-check.json"]);
const SECRET_TOP_FILES = new Set(["secret", "secret-mobile", "secret-companion", "device-credentials.json", "vapid.json", "push-subscriptions.json"]);
const KNOWN_DATA_TOPS = new Set([
  "trash", "log", "proposals", "conversations", "attachments", "attachment-texts", "skills", "history",
  "repeats", "undo", "native", "native-mobile", "mobile-operations", "hermes", "hermes-mobile",
]);
const HERMES_SECRET_FILES = new Set(["auth.json", "auth.lock", ".env", "config.yaml"]);
const HERMES_EXCLUDED_DIRS = new Set(["logs", "cache", "image_cache", "audio_cache", "sandboxes"]);

type BackupClass = "include" | "exclude" | "secret";

/** Clasificación exacta (sin patrones glob) de una ruta relativa a la bóveda para la copia de D-33. */
export function classifyBackupPath(relParts: readonly string[]): BackupClass {
  if (relParts[0] !== ".kioku" || relParts.length === 1) return "include";
  const p = relParts.slice(1);
  const top = p[0]!;
  if (EXCLUDED_TOP_TREES.has(top)) return "exclude";
  if (SECRET_TOP_FILES.has(top) || top.startsWith("device-credentials.json.")) return "secret";
  if (p.length === 1) {
    if (EXCLUDED_TOP_FILES.has(top)) return "exclude";
    if (KNOWN_TOP_FILES.has(top) || /^notify-.+\.json$/.test(top)) return "include";
    // Desconocido en el primer nivel de .kioku: solo aquí se aplica la heurística de secreto.
    return looksSecretInternal(top) ? "secret" : "include";
  }
  if (top === "hermes" || top === "hermes-mobile") {
    const rest = p.slice(1);
    if (HERMES_SECRET_FILES.has(rest[0]!)) return "secret";
    if (HERMES_EXCLUDED_DIRS.has(rest[0]!)) return "exclude";
    if (top === "hermes-mobile" && rest.length >= 2) {
      if (HERMES_SECRET_FILES.has(rest[1]!)) return "secret";
      if (HERMES_EXCLUDED_DIRS.has(rest[1]!)) return "exclude";
    }
    return "include";
  }
  // Dentro de carpetas de datos conocidas (trash, log, proposals, conversations, attachments, attachment-texts,
  // skills, history, repeats, undo, native, native-mobile, mobile-operations…) nunca se aplica la heurística:
  // un archivo llamado «token» o «password» es dato del usuario y entra en la copia.
  if (KNOWN_DATA_TOPS.has(top)) return "include";
  // Carpeta desconocida del primer nivel con nombre que parece secreto: se omite entera; si no, entra normal.
  return looksSecretInternal(top) ? "secret" : "include";
}

export function isSqliteFile(file: string): boolean {
  try {
    const fd = openSync(file, "r");
    try {
      const buf = Buffer.alloc(16);
      const n = readSync(fd, buf, 0, 16, 0);
      return n === 16 && buf.toString("ascii") === "SQLite format 3\0";
    } finally { closeSync(fd); }
  } catch { return false; }
}

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function snapshotDirEntries(dir: string, rel: string, out: { rel: string; full: string; dir: boolean }[], warnings: string[]): void {
  let entries;
  try { entries = readdirSync(dir, { withFileTypes: true }); }
  catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return;
    warnings.push(`No se pudo leer la carpeta de la bóveda ${rel || "."}: ${errText(e)}. Se omite de esta copia.`);
    return;
  }
  entries.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
  for (const e of entries) {
    const childRel = rel ? `${rel}/${e.name}` : e.name;
    const full = path.join(dir, e.name);
    if (e.isSymbolicLink()) { out.push({ rel: childRel, full, dir: false }); continue; }
    if (e.isDirectory()) {
      out.push({ rel: childRel, full, dir: true });
      snapshotDirEntries(full, childRel, out, warnings);
    } else out.push({ rel: childRel, full, dir: false });
  }
}

/** Copia de seguridad completa (.tar.gz) sin índice derivado, sin secretos y con instantáneas de las SQLite vivas. */
export function exportVault(home: string, dest: string): { bytes: number; warnings: string[]; symlinks: string[]; omittedSecrets: string[] } {
  const h = path.resolve(home);
  const d = path.resolve(dest);
  if (inside(d, h)) throw new Error("El destino no puede estar dentro del vault");
  const base = path.basename(h);
  const warnings: string[] = [];
  const symlinks: string[] = [];
  const omittedSecrets: string[] = [];
  const entries: { rel: string; full: string; dir: boolean }[] = [];
  snapshotDirEntries(h, "", entries, warnings);
  const liveMemoryDb = path.join(h, ".kioku", "memory.db");
  const tmp = mkdtempSync(path.join(os.tmpdir(), "kioku-export-"));
  let writer: TarWriterSync | null = null;
  try {
    const snapPaths = new Map<string, { path: string; mode: number; mtimeMs: number }>();
    const snapshotSqlite = (livePath: string, label: string, mode: number, mtimeMs: number): void => {
      const snap = path.join(tmp, `db-${snapPaths.size}.sqlite`);
      try {
        const db = new DatabaseSync(livePath, { readOnly: true });
        try {
          db.exec("PRAGMA busy_timeout = 3000;");
          db.prepare("VACUUM INTO ?").run(snap);
        } finally { db.close(); }
      } catch (e) {
        rmSync(snap, { force: true });
        copyFileSync(livePath, snap);
        warnings.push(`No se pudo hacer instantánea consistente de ${label} (archivo dañado, ocupado o ilegible): se incluyó el archivo original sin modificar. ${errText(e)}`);
      }
      chmodSync(snap, 0o600);
      snapPaths.set(label, { path: snap, mode: (mode & 0o777) | 0o600, mtimeMs });
    };
    if (existsSync(liveMemoryDb)) {
      let st;
      try { st = lstatSync(liveMemoryDb); } catch { st = null; }
      if (st?.isFile()) snapshotSqlite(liveMemoryDb, ".kioku/memory.db", 0o600, st.mtimeMs);
      else warnings.push("No se pudo leer .kioku/memory.db: se omite de esta copia.");
    }
    // Cualquier otra base SQLite dentro de .kioku (history.db, la de Hermes…) se congela con VACUUM INTO.
    const sqliteRels = new Set<string>();
    if (snapPaths.has(".kioku/memory.db")) sqliteRels.add(".kioku/memory.db");
    for (const item of entries) {
      if (item.dir || !item.rel.startsWith(".kioku/")) continue;
      const cls = classifyBackupPath(item.rel.split("/"));
      if (cls !== "include") continue;
      if (/-(wal|shm|journal)$/.test(item.rel)) continue;
      let st;
      try { st = lstatSync(item.full); } catch { continue; }
      if (!st.isFile() || st.isSymbolicLink()) continue;
      if (!isSqliteFile(item.full)) continue;
      sqliteRels.add(item.rel);
      snapshotSqlite(item.full, item.rel, st.mode, st.mtimeMs);
    }
    const sidecarSkips = new Set<string>();
    for (const rel of sqliteRels) for (const suffix of ["-wal", "-shm", "-journal"]) sidecarSkips.add(`${rel}${suffix}`);

    const tarFile = path.join(tmp, "vault.tar");
    writer = new TarWriterSync(tarFile);
    const rootSt = statSync(h);
    writer.addDirectory(`${base}/`, (rootSt.mode & 0o777) | 0o700, rootSt.mtimeMs / 1000);
    for (const item of entries) {
      const cls = classifyBackupPath(item.rel.split("/"));
      if (cls === "exclude") continue;
      if (cls === "secret") { omittedSecrets.push(item.rel); continue; }
      if (sqliteRels.has(item.rel) || sidecarSkips.has(item.rel)) continue;
      let st;
      try { st = lstatSync(item.full); }
      catch (e) {
        if ((e as NodeJS.ErrnoException).code === "ENOENT") continue;
        warnings.push(`No se pudo leer ${item.rel}: ${errText(e)}. Se omite de esta copia.`);
        continue;
      }
      if (st.isSymbolicLink()) { symlinks.push(item.rel); continue; }
      if (item.dir) {
        writer.addDirectory(`${base}/${item.rel}/`, (st.mode & 0o777) | 0o700, st.mtimeMs / 1000);
      } else if (st.isFile()) {
        let lastErr: unknown = null;
        let done = false;
        for (let attempt = 1; attempt <= 3 && !done; attempt++) {
          let cur;
          try { cur = lstatSync(item.full); }
          catch (e) {
            if ((e as NodeJS.ErrnoException).code === "ENOENT") { done = true; break; }
            lastErr = e; continue;
          }
          if (cur.isSymbolicLink()) { symlinks.push(item.rel); done = true; break; }
          if (!cur.isFile()) { warnings.push(`Se omitió una entrada especial de la bóveda: ${item.rel}`); done = true; break; }
          const mark = writer.position();
          try {
            writer.addFileFromPath(`${base}/${item.rel}`, item.full, {
              size: cur.size, mode: (cur.mode & 0o777) | 0o600, mtimeSec: cur.mtimeMs / 1000,
            });
            done = true;
            lastErr = null;
          } catch (e) {
            writer.rollback(mark);
            lastErr = e;
            if ((e as NodeJS.ErrnoException).code === "ENOENT") { done = true; lastErr = null; break; }
            // Archivo que encoge/cambia o fallo pasajero: se reintenta con su tamaño actual.
          }
        }
        if (!done && lastErr) warnings.push(`No se pudo incluir ${item.rel} tras reintentar: ${errText(lastErr)}. Se omite de esta copia.`);
      } else {
        warnings.push(`Se omitió una entrada especial de la bóveda: ${item.rel}`);
      }
    }
    for (const [rel, snap] of snapPaths) {
      const st = statSync(snap.path);
      writer.addFileFromPath(`${base}/${rel}`, snap.path, {
        size: st.size, mode: snap.mode, mtimeSec: snap.mtimeMs / 1000,
      });
    }
    writer.finish();
    writer = null;
    if (symlinks.length) {
      warnings.push(`Se omitieron ${symlinks.length} enlace(s) simbólico(s) de la bóveda (no se copian): ${symlinks.join(", ")}.`);
    }
    if (omittedSecrets.length) {
      warnings.push(`No se incluyeron ${omittedSecrets.length} archivo(s) por parecer secretos o ser credenciales conocidas: ${omittedSecrets.join(", ")}.`);
    }
    compressTarFile(tarFile, d);
    return { bytes: statSync(d).size, warnings, symlinks, omittedSecrets };
  } catch (e) {
    writer?.abort();
    throw e;
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

/** Restaura en una carpeta vacía o inexistente. Nunca sobrescribe. Los enlaces se omiten con aviso. */
export async function restoreVault(archive: string, dest: string, opts: { limits?: Partial<ArchiveLimits> } = {}): Promise<{ files: number; warnings: string[]; skippedLinks: string[]; renamed: { from: string; to: string }[] }> {
  const d = path.resolve(dest);
  const a = path.resolve(archive);
  const limits = mergeLimits(opts.limits);
  try {
    const entries = await fs.readdir(d);
    if (entries.length) throw new Error(`El destino no está vacío: ${d}`);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
  }
  const parent = path.dirname(d);
  await fs.mkdir(parent, { recursive: true });
  const stage = await fs.mkdtemp(path.join(parent, ".kioku-restore-"));
  try {
    let listing;
    try { listing = await extractTarArchive(a, stage, limits); }
    catch (e) { if (e instanceof ArchiveError) throw new Error(e.message); throw e; }
    // Comprobación de verdad tras extraer: recuento y tamaño de cada archivo extraído (con sus nombres finales).
    let fileCount = 0;
    const walk = async (dir: string): Promise<void> => {
      for (const e of await fs.readdir(dir, { withFileTypes: true })) {
        const full = path.join(dir, e.name);
        if (e.isSymbolicLink()) throw new Error("El archivo extraído contiene un enlace simbólico");
        if (e.isDirectory()) await walk(full);
        else if (e.isFile()) fileCount++;
        else throw new Error("El archivo extraído contiene una entrada especial");
      }
    };
    await walk(stage);
    if (fileCount !== listing.files) throw new Error(`La extracción no coincide con el archivo (${fileCount} archivos de ${listing.files})`);
    let total = 0;
    for (const [rel, size] of listing.sizes) {
      let st;
      try { st = await fs.lstat(path.join(stage, rel)); } catch { throw new Error(`La extracción no coincide con el archivo: ${rel}`); }
      if (!st.isFile() || st.size !== size) throw new Error(`La extracción no coincide con el archivo: ${rel}`);
      total += st.size;
    }
    if (total > limits.maxTotalBytes) throw new Error("El archivo descomprimido supera el tamaño máximo permitido");
    let destExists = true;
    try { await fs.lstat(d); } catch { destExists = false; }
    if (destExists) {
      const entries = await fs.readdir(d);
      if (entries.length) throw new Error(`El destino no está vacío: ${d}`);
      await fs.rmdir(d);
    }
    await fs.rename(stage, d);
    const skippedLinks = [...new Set(listing.skippedLinks)];
    const renamed = listing.renamed ?? [];
    const warnings: string[] = [];
    if (skippedLinks.length) warnings.push(`Se omitieron ${skippedLinks.length} enlace(s) de la copia antigua (no se crean ni se siguen): ${skippedLinks.join(", ")}.`);
    if (renamed.length) warnings.push(`Se renombraron ${renamed.length} archivo(s) al restaurar porque el disco de destino no distingue mayúsculas o acentos: ${renamed.map((r) => `${r.from} → ${r.to}`).join(", ")}.`);
    return { files: listing.files, warnings, skippedLinks, renamed };
  } catch (e) {
    await fs.rm(stage, { recursive: true, force: true }).catch(() => {});
    throw e;
  }
}

export interface ImportReport {
  source: string;
  notes: number;
  attachments: number;
  alreadyThere: number;
  brokenLinks: { from: string; target: string }[];
  applied: boolean;
}

/**
 * Copia un vault de Obsidian a `Notas/Importado/` dentro de Kioku.
 * Garantías: el origen solo se LEE (readdir/readFile/copyFile-origen); no se toca .obsidian;
 * los archivos se copian byte a byte (sin reescribir enlaces); nunca se pisa un archivo existente.
 */
export async function importObsidian(src: string, home: string, apply: boolean): Promise<ImportReport> {
  const s = path.resolve(src);
  const h = path.resolve(home);
  if (inside(h, s) || inside(s, h)) throw new Error("El origen y el vault de Kioku no pueden estar anidados");
  const st = await fs.stat(s).catch(() => null);
  if (!st?.isDirectory()) throw new Error(`No existe la carpeta: ${s}`);

  const files: string[] = [];
  const walk = async (dir: string) => {
    for (const e of await fs.readdir(dir, { withFileTypes: true })) {
      if (e.name.startsWith(".")) continue; // .obsidian, .trash, .git…
      const full = path.join(dir, e.name);
      if (e.isDirectory()) await walk(full);
      else if (e.isFile()) files.push(path.relative(s, full));
    }
  };
  await walk(s);

  const known = new Set<string>();
  const mdTexts = new Map<string, string>();
  for (const f of files.filter((x) => x.toLowerCase().endsWith(".md"))) {
    const text = await fs.readFile(path.join(s, f), "utf8");
    mdTexts.set(f, text);
    const noExt = f.replace(/\.md$/i, "").split(path.sep).join("/");
    known.add(normKey(noExt));
    known.add(normKey(noExt.split("/").pop()!));
    const al = parseNote(text, f).frontmatter.aliases;
    for (const a of Array.isArray(al) ? al : typeof al === "string" ? [al] : []) known.add(normKey(String(a)));
  }
  for (const f of files) known.add(normKey(path.basename(f)));

  const broken: ImportReport["brokenLinks"] = [];
  for (const [f, text] of mdTexts) {
    for (const l of parseNote(text, f).links) {
      if (l.target && !known.has(normKey(l.target.replace(/\.md$/i, "")))) broken.push({ from: f, target: l.target });
    }
  }

  let notes = 0, attachments = 0, there = 0;
  for (const f of files) {
    const destRel = path.join("Notas", "Importado", f);
    const dest = path.join(h, destRel);
    const exists = await fs.stat(dest).then(() => true, () => false);
    if (exists) { there++; continue; }
    if (f.toLowerCase().endsWith(".md")) notes++; else attachments++;
    if (apply) {
      await fs.mkdir(path.dirname(dest), { recursive: true });
      await fs.copyFile(path.join(s, f), dest, 1 /* COPYFILE_EXCL */);
      const stt = await fs.stat(path.join(s, f));
      await fs.utimes(dest, stt.atime, stt.mtime);
    }
  }
  return { source: s, notes, attachments, alreadyThere: there, brokenLinks: broken, applied: apply };
}
