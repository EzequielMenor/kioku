// Exportar / restaurar / importar. Principio: el origen de una importación es de SOLO LECTURA.
import { spawnSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { chmodSync, closeSync, copyFileSync, existsSync, mkdtempSync, mkdirSync, openSync, promises as fs, renameSync, rmSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { normKey, parseNote } from "./markdown.ts";

function inside(child: string, parent: string): boolean {
  const rel = path.relative(parent, child);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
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

/** Copia de seguridad completa (.tar.gz) sin el índice derivado y con instantánea consistente de memory.db. */
export function exportVault(home: string, dest: string): { bytes: number; warnings: string[] } {
  const h = path.resolve(home);
  const d = path.resolve(dest);
  if (inside(d, h)) throw new Error("El destino no puede estar dentro del vault");
  const base = path.basename(h);
  const warnings: string[] = [];
  const excludes = [
    "--exclude=.kioku/index.db", "--exclude=.kioku/index.db-wal", "--exclude=.kioku/index.db-shm",
    "--exclude=.kioku/memory.db", "--exclude=.kioku/memory.db-wal", "--exclude=.kioku/memory.db-shm", "--exclude=.kioku/memory.db-journal",
    "--exclude=.kioku/device-credentials.json", "--exclude=.kioku/device-credentials.json.*.tmp",
    "--exclude=.kioku/mobile-capture-consent",
    "--exclude=.kioku/runtime.json", "--exclude=.kioku/daemon.log", "--exclude=.kioku/secret", "--exclude=.kioku/secret-mobile", "--exclude=.kioku/secret-companion",
    // Hermes: la memoria y las sesiones viajan; credenciales, cachés y logs no.
    ...["hermes", "hermes-mobile", "hermes-mobile/*"].flatMap((dir) =>
      ["auth.json", "auth.lock", ".env", "config.yaml", "logs", "cache", "image_cache", "audio_cache", "sandboxes"].map((x) => `--exclude=.kioku/${dir}/${x}`)),
    "--exclude=.kioku/docker-runs", "--exclude=.kioku/hermes-initiative",
  ];
  const liveMemoryDb = path.join(h, ".kioku", "memory.db");
  if (!existsSync(liveMemoryDb)) {
    const r = spawnSync("tar", ["-czf", d, ...excludes, "-C", path.dirname(h), base], { encoding: "utf8" });
    if (r.status !== 0) throw new Error(`tar falló: ${r.stderr}`);
    return { bytes: statSync(d).size, warnings };
  }

  const tmp = mkdtempSync(path.join(os.tmpdir(), "kioku-export-"));
  try {
    const tarFile = path.join(tmp, "vault.tar");
    const r1 = spawnSync("tar", ["-cf", tarFile, ...excludes, "-C", path.dirname(h), base], { encoding: "utf8" });
    if (r1.status !== 0) throw new Error(`tar falló: ${r1.stderr}`);

    const snapDir = path.join(tmp, "snap", base, ".kioku");
    mkdirSync(snapDir, { recursive: true });
    const snapDb = path.join(snapDir, "memory.db");
    try {
      const db = new DatabaseSync(liveMemoryDb, { readOnly: true });
      try {
        db.exec("PRAGMA busy_timeout = 3000;");
        db.prepare("VACUUM INTO ?").run(snapDb);
      } finally {
        db.close();
      }
    } catch {
      rmSync(snapDb, { force: true });
      copyFileSync(liveMemoryDb, snapDb);
      warnings.push("No se pudo hacer instantánea consistente de .kioku/memory.db (archivo dañado o ilegible): se incluyó el archivo original sin modificar.");
    }
    chmodSync(snapDb, 0o600);

    const r2 = spawnSync("tar", ["-rf", tarFile, "-C", path.join(tmp, "snap"), path.posix.join(base, ".kioku", "memory.db")], { encoding: "utf8" });
    if (r2.status !== 0) throw new Error(`tar falló: ${r2.stderr}`);

    compressTarFile(tarFile, d);
    return { bytes: statSync(d).size, warnings };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

/** Restaura en una carpeta vacía o inexistente. Nunca sobrescribe. */
export async function restoreVault(archive: string, dest: string): Promise<{ files: number }> {
  const d = path.resolve(dest);
  try {
    const entries = await fs.readdir(d);
    if (entries.length) throw new Error(`El destino no está vacío: ${d}`);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
  }
  const list = spawnSync("tar", ["-tzf", archive], { encoding: "utf8" });
  if (list.status !== 0) throw new Error(`Archivo ilegible: ${list.stderr}`);
  const names = list.stdout.split("\n").filter(Boolean);
  if (names.some((n) => path.isAbsolute(n) || n.split("/").includes(".."))) throw new Error("El archivo contiene rutas inseguras");
  await fs.mkdir(d, { recursive: true });
  const x = spawnSync("tar", ["-xzf", archive, "-C", d, "--strip-components=1", "--no-same-owner"], { encoding: "utf8" });
  if (x.status !== 0) throw new Error(`tar falló: ${x.stderr}`);
  return { files: names.filter((n) => !n.endsWith("/")).length };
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
