// Lectura y escritura de tar(.gz) en streaming sin depender de `tar -tv`:
// se leen/emiten las cabeceras de 512 bytes directamente (ustar, PAX y GNU L/K) para conservar
// nombres con tildes, emoji, espacios, barras invertidas, comillas, saltos de línea y rutas largas.
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream, closeSync, ftruncateSync, lstatSync, openSync, readSync, writeSync } from "node:fs";
import { promises as fs } from "node:fs";
import { once } from "node:events";
import path from "node:path";
import { createGunzip, createGzip } from "node:zlib";

export interface ArchiveLimits {
  maxEntries: number;
  maxEntryBytes: number;
  maxTotalBytes: number;
  maxNameLength: number;
}

export const DEFAULT_ARCHIVE_LIMITS: ArchiveLimits = {
  maxEntries: 2_000_000,
  maxEntryBytes: 8 * 1024 ** 3,
  maxTotalBytes: 50 * 1024 ** 3,
  maxNameLength: 16 * 1024,
};

export class ArchiveError extends Error {
  code: "unsafe" | "invalid" | "too-large";
  constructor(code: ArchiveError["code"], message: string) {
    super(message);
    this.code = code;
  }
}

export interface ArchiveListing {
  topLevel: string;
  entries: number;
  files: number;
  dirs: number;
  notes: number;
  attachments: number;
  totalBytes: number;
  sizes: Map<string, number>;
  /** Enlaces simbólicos o duros encontrados: no se crean ni se siguen; se omiten con aviso. */
  skippedLinks: string[];
  /** Nombres que se cambiaron al extraer porque el disco de destino no distingue mayúsculas/acentos. */
  renamed: { from: string; to: string }[];
}

export function mergeLimits(partial?: Partial<ArchiveLimits>): ArchiveLimits {
  return { ...DEFAULT_ARCHIVE_LIMITS, ...(partial ?? {}) };
}

/** SHA-256 en streaming (sin cargar el archivo en memoria). */
export function sha256File(file: string): string {
  const fd = openSync(file, "r");
  try {
    const hash = createHash("sha256");
    const buf = Buffer.allocUnsafe(1024 * 1024);
    for (;;) {
      const n = readSync(fd, buf, 0, buf.length, null);
      if (!n) break;
      hash.update(buf.subarray(0, n));
    }
    return hash.digest("hex");
  } finally {
    closeSync(fd);
  }
}

/* ───────── lector por bloques ───────── */

class ByteReader {
  private iterator: AsyncIterator<Buffer>;
  private chunks: Buffer[] = [];
  private offset = 0;
  private waiting = 0;
  private ended = false;

  constructor(stream: AsyncIterable<unknown>) {
    this.iterator = stream[Symbol.asyncIterator]() as AsyncIterator<Buffer>;
  }

  private async fill(n: number): Promise<void> {
    while (this.waiting < n && !this.ended) {
      const next = await this.iterator.next();
      if (next.done) { this.ended = true; break; }
      const value = next.value as Buffer | Uint8Array;
      const b = Buffer.isBuffer(value) ? value : Buffer.from(value);
      if (!b.length) continue;
      this.chunks.push(b);
      this.waiting += b.length;
    }
  }

  async read(n: number): Promise<Buffer | null> {
    if (n === 0) return Buffer.alloc(0);
    await this.fill(n);
    if (this.waiting < n) return null;
    const out = Buffer.allocUnsafe(n);
    let filled = 0;
    while (filled < n) {
      const first = this.chunks[0]!;
      const avail = first.length - this.offset;
      const take = Math.min(avail, n - filled);
      first.copy(out, filled, this.offset, this.offset + take);
      this.offset += take;
      filled += take;
      this.waiting -= take;
      if (this.offset === first.length) { this.chunks.shift(); this.offset = 0; }
    }
    return out;
  }

  async skip(n: number): Promise<boolean> {
    let rem = n;
    while (rem > 0) {
      await this.fill(1);
      if (this.waiting < 1) return false;
      const first = this.chunks[0]!;
      const avail = first.length - this.offset;
      const take = Math.min(avail, rem);
      this.offset += take;
      this.waiting -= take;
      rem -= take;
      if (this.offset === first.length) { this.chunks.shift(); this.offset = 0; }
    }
    return true;
  }

  async copyTo(handle: import("node:fs/promises").FileHandle, n: number): Promise<void> {
    let rem = n;
    while (rem > 0) {
      await this.fill(1);
      if (this.waiting < 1) throw new ArchiveError("invalid", "El archivo de copia está cortado o incompleto.");
      const first = this.chunks[0]!;
      const avail = first.length - this.offset;
      const take = Math.min(avail, rem);
      await handle.write(first, this.offset, take, null);
      this.offset += take;
      this.waiting -= take;
      rem -= take;
      if (this.offset === first.length) { this.chunks.shift(); this.offset = 0; }
    }
  }

  /** Consume el resto hasta EOF (verifica el CRC/cola de gzip). */
  async drain(): Promise<void> {
    this.chunks = [];
    this.offset = 0;
    this.waiting = 0;
    while (!this.ended) {
      const next = await this.iterator.next();
      if (next.done) this.ended = true;
    }
  }
}

/* ───────── cabeceras tar ───────── */

function isZeroBlock(b: Buffer): boolean {
  for (let i = 0; i < 512; i++) if (b[i] !== 0) return false;
  return true;
}

function parseNumeric(field: Buffer, what: string): number {
  if (field.length && (field[0]! & 0x80)) {
    let value = 0;
    const negative = !!(field[0]! & 0x40);
    for (let i = 1; i < field.length; i++) {
      if (value > Number.MAX_SAFE_INTEGER / 256) throw new ArchiveError("too-large", `Número desmedido en ${what}.`);
      value = value * 256 + field[i]!;
    }
    if (negative) value = -value;
    if (value < 0 || !Number.isSafeInteger(value)) throw new ArchiveError("too-large", `Número inválido en ${what}.`);
    return value;
  }
  let s = "";
  for (let i = 0; i < field.length; i++) {
    const c = field[i]!;
    if (c === 0 || c === 0x20) {
      if (!s) continue;
      break;
    }
    if (c < 48 || c > 55) throw new ArchiveError("invalid", `Número inválido en ${what}.`);
    s += String(c - 48);
  }
  if (!s) return 0;
  if (s.length > 16) throw new ArchiveError("too-large", `Número desmedido en ${what}.`);
  return parseInt(s, 8);
}

function readString(buf: Buffer): string {
  let end = buf.indexOf(0);
  if (end < 0) end = buf.length;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(buf.subarray(0, end));
  } catch {
    throw new ArchiveError("invalid", "El archivo contiene un nombre que no es UTF-8 válido.");
  }
}

function readStringRaw(buf: Buffer): Buffer {
  const end = buf.indexOf(0);
  return buf.subarray(0, end < 0 ? buf.length : end);
}

function checksumValid(block: Buffer): boolean {
  let stored = 0;
  let any = false;
  for (let i = 148; i < 156; i++) {
    const c = block[i]!;
    if (c === 0 || c === 0x20) { if (any) break; continue; }
    if (c < 48 || c > 55) return false;
    stored = stored * 8 + (c - 48);
    any = true;
  }
  if (!any) return false;
  let unsigned = 0;
  for (let i = 0; i < 512; i++) unsigned += i >= 148 && i < 156 ? 0x20 : block[i]!;
  if (unsigned === stored) return true;
  let signed = 0;
  for (let i = 0; i < 512; i++) {
    let v = i >= 148 && i < 156 ? 0x20 : block[i]!;
    if (v >= 128) v -= 256;
    signed += v;
  }
  return signed === stored;
}

function parsePax(data: Buffer): Record<string, string> {
  const out: Record<string, string> = {};
  let pos = 0;
  while (pos < data.length) {
    const space = data.indexOf(0x20, pos);
    if (space < 0) break;
    const lenStr = data.subarray(pos, space).toString("ascii");
    if (!/^\d+$/.test(lenStr)) throw new ArchiveError("invalid", "Cabecera PAX inválida.");
    const len = Number(lenStr);
    if (!Number.isInteger(len) || len <= space - pos + 1 || pos + len > data.length) throw new ArchiveError("invalid", "Cabecera PAX inválida.");
    const rec = data.subarray(space + 1, pos + len);
    if (rec[rec.length - 1] !== 0x0a) throw new ArchiveError("invalid", "Cabecera PAX inválida.");
    const kv = rec.subarray(0, rec.length - 1);
    const eq = kv.indexOf(0x3d);
    if (eq <= 0) throw new ArchiveError("invalid", "Cabecera PAX inválida.");
    let key: string, value: string;
    try {
      key = new TextDecoder("utf-8", { fatal: true }).decode(kv.subarray(0, eq));
      value = new TextDecoder("utf-8", { fatal: true }).decode(kv.subarray(eq + 1));
    } catch { throw new ArchiveError("invalid", "Cabecera PAX con texto inválido."); }
    out[key] = value;
    pos += len;
  }
  return out;
}

function payloadBlocks(size: number): number {
  return Math.ceil(size / 512) * 512;
}

const CANONICAL_KEY = (rel: string): string => rel.normalize("NFC").toLowerCase();

function validateRelName(shown: string, parts: string[]): void {
  if (!shown || shown.includes("\0")) throw new ArchiveError("unsafe", "El archivo contiene una ruta inválida.");
  if (shown.startsWith("/")) throw new ArchiveError("unsafe", `El archivo contiene rutas absolutas: ${shown}`);
  if (shown.length > 16 * 1024) throw new ArchiveError("unsafe", "El archivo contiene una ruta desmedida.");
  if (parts.some((p) => p === "" || p === "." || p === "..")) {
    throw new ArchiveError("unsafe", `El archivo contiene rutas inseguras: ${shown}`);
  }
}

async function openGunzip(archive: string): Promise<{ reader: ByteReader; file: ReturnType<typeof createReadStream>; gunzip: ReturnType<typeof createGunzip> }> {
  let st;
  try { st = lstatSync(archive); } catch { throw new ArchiveError("invalid", "No existe el archivo de copia."); }
  if (!st.isFile() || st.isSymbolicLink()) throw new ArchiveError("unsafe", "La copia no es un archivo normal.");
  const file = createReadStream(archive);
  const gunzip = createGunzip();
  file.on("error", (e) => gunzip.destroy(e));
  file.pipe(gunzip);
  return { reader: new ByteReader(gunzip as AsyncIterable<Buffer>), file, gunzip };
}

const PAX_KEYS = new Set(["path", "linkpath", "size", "mtime"]);

interface ParseOptions {
  limits?: Partial<ArchiveLimits>;
  extractTo?: string;
}

async function parseArchive(archive: string, opts: ParseOptions = {}): Promise<ArchiveListing> {
  const limits = mergeLimits(opts.limits);
  const { reader, file, gunzip } = await openGunzip(archive);
  const sizes = new Map<string, number>();
  const exactSeen = new Set<string>();
  const dirRemap = new Map<string, string>();
  const skippedLinks: string[] = [];
  const skippedPrefixes: string[] = [];
  const renamed: { from: string; to: string }[] = [];
  let topLevel = "";
  let entries = 0, files = 0, dirs = 0, notes = 0, attachments = 0, totalBytes = 0;
  let pendingPax: Record<string, string> = {};
  let gnuName: string | null = null;
  let gnuLink: string | null = null;

  const remapRel = (rel: string): string => {
    let bestFrom = "";
    let bestTo = "";
    for (const [from, to] of dirRemap) {
      if (from.length > bestFrom.length && (rel === from || rel.startsWith(`${from}/`))) { bestFrom = from; bestTo = to; }
    }
    if (!bestFrom) return rel;
    return rel === bestFrom ? bestTo : bestTo + rel.slice(bestFrom.length);
  };
  const altName = (rel: string, n: number): string => {
    const slash = rel.lastIndexOf("/");
    const dir = slash >= 0 ? rel.slice(0, slash + 1) : "";
    const base = slash >= 0 ? rel.slice(slash + 1) : rel;
    const dot = base.lastIndexOf(".");
    const stem = dot > 0 ? base.slice(0, dot) : base;
    const ext = dot > 0 ? base.slice(dot) : "";
    return `${dir}${stem} (${n})${ext}`;
  };
  const ensureParent = async (rel: string): Promise<string> => {
    const dir = path.dirname(rel);
    if (dir && dir !== ".") await fs.mkdir(path.join(opts.extractTo!, dir), { recursive: true, mode: 0o755 });
    return path.join(opts.extractTo!, rel);
  };

  try {
    for (;;) {
      const block = await reader.read(512);
      if (!block) break;
      if (isZeroBlock(block)) break;
      if (!checksumValid(block)) throw new ArchiveError("invalid", "El archivo de copia tiene una cabecera tar dañada (checksum).");
      const type = String.fromCharCode(block[156]! || 0x30);
      const headerSize = parseNumeric(block.subarray(124, 136), "tamaño");
      const mode = parseNumeric(block.subarray(100, 108), "modo");
      const headerMtime = parseNumeric(block.subarray(136, 148), "fecha");

      if (type === "x" || type === "g" || type === "L" || type === "K") {
        if (headerSize > 4 * 1024 * 1024) throw new ArchiveError("too-large", "Cabecera extendida tar desmedida.");
        const data = await reader.read(headerSize);
        if (!data) throw new ArchiveError("invalid", "El archivo de copia está cortado en una cabecera extendida.");
        const pad = payloadBlocks(headerSize) - headerSize;
        if (pad && !await reader.skip(pad)) throw new ArchiveError("invalid", "El archivo de copia está cortado.");
        if (type === "x") {
          const pax = parsePax(data);
          for (const [k, v] of Object.entries(pax)) if (PAX_KEYS.has(k)) pendingPax[k] = v;
        } else if (type === "L") {
          gnuName = readString(data);
        } else if (type === "K") {
          gnuLink = readString(data);
        }
        continue;
      }

      let size = headerSize;
      if (pendingPax.size !== undefined) {
        if (!/^\d+$/.test(pendingPax.size)) throw new ArchiveError("invalid", "Tamaño PAX inválido.");
        size = Number(pendingPax.size);
        if (!Number.isSafeInteger(size) || size < 0) throw new ArchiveError("too-large", "Tamaño PAX desmedido.");
      }
      if (size > limits.maxEntryBytes) throw new ArchiveError("too-large", `El archivo contiene un archivo demasiado grande (${size} bytes).`);
      totalBytes += size;
      if (totalBytes > limits.maxTotalBytes) throw new ArchiveError("too-large", `El archivo descomprimido supera el tamaño máximo permitido (${limits.maxTotalBytes} bytes).`);
      entries++;
      if (entries > limits.maxEntries) throw new ArchiveError("too-large", `El archivo tiene demasiados elementos (más de ${limits.maxEntries}).`);

      let name: string;
      if (pendingPax.path !== undefined) name = pendingPax.path;
      else if (gnuName !== null) name = gnuName;
      else {
        const magic = block.subarray(257, 263).toString("latin1");
        const nameBytes = readStringRaw(block.subarray(0, 100));
        const prefixBytes = magic.startsWith("ustar") ? readStringRaw(block.subarray(345, 500)) : Buffer.alloc(0);
        const full = prefixBytes.length ? Buffer.concat([prefixBytes, Buffer.from("/"), nameBytes]) : nameBytes;
        try { name = new TextDecoder("utf-8", { fatal: true }).decode(full); }
        catch { throw new ArchiveError("invalid", "El archivo contiene un nombre que no es UTF-8 válido."); }
      }
      const linkname = pendingPax.linkpath ?? gnuLink ?? readString(block.subarray(157, 257));
      const mtime = pendingPax.mtime !== undefined ? Number(pendingPax.mtime) : headerMtime;
      if (!Number.isFinite(mtime)) throw new ArchiveError("invalid", "Fecha PAX inválida.");
      pendingPax = {};
      gnuName = null;
      gnuLink = null;

      const dir = type === "5";
      let shown = name;
      if (dir && shown.endsWith("/")) shown = shown.slice(0, -1);
      const parts = shown.split("/");
      validateRelName(shown, parts);
      if (!topLevel) topLevel = parts[0]!;
      else if (parts[0] !== topLevel) throw new ArchiveError("unsafe", "El archivo no tiene una única carpeta raíz.");
      const relParts = parts.slice(1);
      const rel = relParts.join("/");
      if (relParts.length === 0 && !dir) throw new ArchiveError("unsafe", `El archivo contiene un archivo sin carpeta raíz: ${shown}`);
      if (!rel) { /* raíz del archivo */ }
      else if (exactSeen.has(rel)) throw new ArchiveError("invalid", `El archivo contiene una ruta duplicada: ${rel}`);
      else exactSeen.add(rel);

      if (type === "1" || type === "2") {
        // Enlaces: se omiten siempre; nunca se crean ni se siguen (compatibilidad con copias antiguas).
        if (rel) {
          skippedLinks.push(rel);
          skippedPrefixes.push(rel);
        }
        void linkname;
        if (!await reader.skip(payloadBlocks(size))) throw new ArchiveError("invalid", "El archivo de copia está cortado.");
        continue;
      }
      if (type === "3" || type === "4") {
        throw new ArchiveError("unsafe", `El archivo contiene dispositivos (no se permite): ${shown}`);
      }
      if (type !== "0" && type !== "7" && type !== "5") {
        throw new ArchiveError("unsafe", `El archivo contiene una entrada especial no permitida (tipo de entrada ${type}): ${shown}`);
      }
      const underSkippedLink = !!rel && skippedPrefixes.some((p) => rel === p || rel.startsWith(`${p}/`));

      if (dir) {
        if (size && !await reader.skip(payloadBlocks(size))) throw new ArchiveError("invalid", "El archivo de copia está cortado.");
        if (underSkippedLink) continue;
        dirs++;
        if (opts.extractTo && rel) {
          let mapped = remapRel(rel);
          let n = 1;
          for (;;) {
            try {
              const full = await ensureParent(mapped);
              await fs.mkdir(full, { mode: 0o755 });
              break;
            } catch (e) {
              const code = (e as NodeJS.ErrnoException).code;
              if (code === "EEXIST") {
                const full = path.join(opts.extractTo!, mapped);
                const st = await fs.lstat(full).catch(() => null);
                if (st && st.isDirectory() && !st.isSymbolicLink()) {
                  const wantBase = path.posix.basename(mapped);
                  const parentFull = path.dirname(full);
                  const actual = (await fs.readdir(parentFull).catch(() => [] as string[])).find((n) => n.normalize("NFC").toLowerCase() === wantBase.normalize("NFC").toLowerCase());
                  if (actual === undefined || actual === wantBase) break; // misma carpeta (implícita o repetida)
                  // Otra carpeta que solo difiere en mayúsculas/acentos: se conserva con nombre alternativo.
                }
                n++;
                mapped = altName(remapRel(rel), n);
                continue;
              }
              throw e;
            }
          }
          if (mapped !== remapRel(rel)) {
            dirRemap.set(rel, mapped);
            renamed.push({ from: rel, to: mapped });
          }
        }
        continue;
      }

      if (underSkippedLink) {
        skippedLinks.push(rel);
        if (!await reader.skip(payloadBlocks(size))) throw new ArchiveError("invalid", "El archivo de copia está cortado.");
        continue;
      }

      files++;
      if (rel && relParts[0]!.toLowerCase() !== ".kioku") {
        const last = relParts[relParts.length - 1]!;
        if (last.toLowerCase().endsWith(".md")) notes++;
        else attachments++;
      }
      if (rel) sizes.set(rel, size);
      if (rel && !opts.extractTo) sizes.set(rel, size);

      if (opts.extractTo) {
        const mapped = remapRel(rel);
        let finalRel = mapped;
        let fh: import("node:fs/promises").FileHandle | null = null;
        for (let n = 2; ; n++) {
          try {
            const full = await ensureParent(finalRel);
            fh = await fs.open(full, "wx", 0o600);
            break;
          } catch (e) {
            const code = (e as NodeJS.ErrnoException).code;
            if (code === "EEXIST" || code === "EISDIR") {
              finalRel = altName(mapped, n);
              if (n > 10_000) throw new ArchiveError("invalid", `Sin nombre alternativo para ${rel}`);
              continue;
            }
            throw e;
          }
        }
        if (finalRel !== mapped) renamed.push({ from: rel, to: finalRel });
        try {
          await reader.copyTo(fh!, size);
          await fh!.close();
          const modeOut = ((mode & 0o777) | 0o600) & 0o777;
          const full = path.join(opts.extractTo, finalRel);
          await fs.chmod(full, modeOut).catch(() => undefined);
          if (Number.isFinite(mtime)) await fs.utimes(full, mtime, mtime).catch(() => undefined);
          sizes.set(finalRel, size);
        } catch (e) {
          await fh?.close().catch(() => undefined);
          throw e;
        }
      } else if (!await reader.skip(size)) {
        throw new ArchiveError("invalid", "El archivo de copia está cortado.");
      }
      const pad = payloadBlocks(size) - size;
      if (pad && !await reader.skip(pad)) throw new ArchiveError("invalid", "El archivo de copia está cortado.");
    }
    await reader.drain();
  } catch (e) {
    if (e instanceof ArchiveError) throw e;
    const msg = e instanceof Error ? e.message : String(e);
    throw new ArchiveError("invalid", `El archivo de copia está dañado o no se puede abrir: ${msg}`);
  } finally {
    file.destroy();
    gunzip.destroy();
  }
  return { topLevel, entries, files, dirs, notes, attachments, totalBytes, sizes, skippedLinks, renamed };
}

/** Lista y valida un .tar.gz sin extraer. Los enlaces se devuelven en `skippedLinks`. */
export async function inspectTarArchive(archive: string, partialLimits?: Partial<ArchiveLimits>): Promise<ArchiveListing> {
  return await parseArchive(archive, { limits: partialLimits });
}

/** Extrae un .tar.gz en una carpeta ya creada y vacía: omite enlaces con aviso, nunca crea dispositivos ni sigue enlaces. */
export async function extractTarArchive(archive: string, dest: string, partialLimits?: Partial<ArchiveLimits>): Promise<ArchiveListing> {
  return await parseArchive(archive, { limits: partialLimits, extractTo: dest });
}

/* ───────── escritura tar (ustar + PAX) ───────── */

function octal(value: number, width: number): Buffer {
  const s = Math.max(0, Math.floor(value)).toString(8);
  if (s.length > width - 1) return Buffer.alloc(0);
  return Buffer.from(s.padStart(width - 1, "0") + "\0", "ascii");
}

function paxRecord(key: string, value: string): Buffer {
  const kv = Buffer.concat([Buffer.from(`${key}=`, "utf8"), Buffer.from(value, "utf8")]);
  let total = kv.length + 2;
  for (;;) {
    const digits = String(total).length;
    const next = digits + 1 + kv.length + 1;
    if (next === total) return Buffer.concat([Buffer.from(`${total} `), kv, Buffer.from("\n")]);
    total = next;
  }
}

function buildTarHeader(name: string, type: string, size: number, mode: number, mtimeSec: number): Buffer {
  const b = Buffer.alloc(512);
  const nameBytes = Buffer.from(name, "utf8");
  if (nameBytes.length >= 100) {
    let cut = 0;
    while (cut < nameBytes.length && cut < 99 && nameBytes[cut]! < 0x80) cut++;
    nameBytes.subarray(0, cut).copy(b, 0);
    if (!cut) b.write("PAXENTRY", 0, "ascii");
  } else {
    nameBytes.copy(b, 0);
  }
  const modeField = octal(mode, 8);
  if (modeField.length) modeField.copy(b, 100); else b.write("0000644\0", 100, "ascii");
  b.write("0000000\0", 108, "ascii");
  b.write("0000000\0", 116, "ascii");
  const sizeField = octal(size, 12);
  if (sizeField.length) sizeField.copy(b, 124);
  const mtimeField = octal(mtimeSec, 12);
  if (mtimeField.length) mtimeField.copy(b, 136); else b.write("00000000000\0", 136, "ascii");
  b.fill(0x20, 148, 156);
  b.write(type, 156, 1, "ascii");
  b.fill(0x20, 157, 257);
  b.write("ustar\0", 257, "ascii");
  b.write("00", 263, "ascii");
  b.write("0000000\0", 329, "ascii"); // devmajor
  b.write("0000000\0", 337, "ascii"); // devminor
  // El prefijo ustar (345..500) debe quedar relleno de ceros: se usa solo si se parte la ruta.
  let sum = 0;
  for (let i = 0; i < 512; i++) sum += b[i]!;
  b.write(sum.toString(8).padStart(6, "0") + "\0 ", 148, "ascii");
  return b;
}

function headerRecords(name: string, size: number, mtimeSec: number): { records: string[]; headerName: string; headerSize: number; headerMtime: number } {
  const records: string[] = [];
  const needsPath = Buffer.byteLength(name, "utf8") >= 100 || name.includes("\n") || name.includes("\r");
  if (needsPath) records.push(`path=${name}`);
  if (!octal(size, 12).length) records.push(`size=${size}`);
  const frac = Number.isFinite(mtimeSec) && (mtimeSec < 0 || Math.abs(mtimeSec - Math.round(mtimeSec)) > 1e-9);
  if (frac) records.push(`mtime=${mtimeSec.toFixed(6).replace(/0+$/, "").replace(/\.$/, "")}`);
  return {
    records,
    headerName: needsPath ? "PAXENTRY" : name,
    headerSize: records.some((r) => r.startsWith("size=")) ? 0 : size,
    headerMtime: Number.isFinite(mtimeSec) && mtimeSec > 0 ? Math.floor(mtimeSec) : 0,
  };
}

function buildPaxBlocks(records: string[], mtimeSec: number, counter: number): Buffer[] {
  const data = Buffer.concat(records.map((r) => {
    const eq = r.indexOf("=");
    return paxRecord(r.slice(0, eq), r.slice(eq + 1));
  }));
  const blocks: Buffer[] = [];
  blocks.push(buildTarHeader(`PaxHeaders/${counter}`, "x", data.length, 0o644, mtimeSec));
  blocks.push(data);
  const pad = payloadBlocks(data.length) - data.length;
  if (pad) blocks.push(Buffer.alloc(pad));
  return blocks;
}

export interface TarWriterFileOptions {
  mode?: number;
  mtimeSec?: number;
  size: number;
}

async function writeAllSync(fd: number, buf: Buffer): Promise<void> {
  let off = 0;
  while (off < buf.length) off += writeSync(fd, buf, off, buf.length - off);
}

/** Escritor tar.gz asíncrono (streaming). */
export class TarWriter {
  private gzip: ReturnType<typeof createGzip>;
  private out: ReturnType<typeof createWriteStream>;
  private done: Promise<void>;
  private paxCounter = 0;
  private finished = false;

  constructor(dest: string) {
    this.gzip = createGzip();
    this.out = createWriteStream(dest, { mode: 0o600 });
    this.done = new Promise<void>((resolve, reject) => {
      let settled = false;
      const fail = (e: Error) => { if (!settled) { settled = true; reject(e); } };
      this.gzip.on("error", fail);
      this.out.on("error", fail);
      this.out.on("close", () => { if (!settled) { settled = true; resolve(); } });
      this.gzip.pipe(this.out);
    });
  }

  private async writeBlock(buf: Buffer): Promise<void> {
    if (!this.gzip.write(buf)) await Promise.race([once(this.gzip, "drain"), this.done]);
  }

  private async writeHeaderAndMeta(name: string, type: string, size: number, mode: number, mtimeSec: number): Promise<void> {
    const { records, headerName, headerSize, headerMtime } = headerRecords(name, size, mtimeSec);
    if (records.length) for (const b of buildPaxBlocks(records, headerMtime, this.paxCounter++)) await this.writeBlock(b);
    await this.writeBlock(buildTarHeader(headerName, type, headerSize, mode, headerMtime));
  }

  async addDirectory(name: string, mode = 0o755, mtimeSec = Math.floor(Date.now() / 1000)): Promise<void> {
    await this.writeHeaderAndMeta(name.endsWith("/") ? name : `${name}/`, "5", 0, mode, mtimeSec);
  }

  async addFileFromPath(name: string, source: string, opts: TarWriterFileOptions): Promise<void> {
    const size = opts.size;
    await this.writeHeaderAndMeta(name, "0", size, opts.mode ?? 0o644, opts.mtimeSec ?? Math.floor(Date.now() / 1000));
    const fh = await fs.open(source, "r");
    try {
      const buf = Buffer.allocUnsafe(256 * 1024);
      let rem = size;
      while (rem > 0) {
        const want = Math.min(buf.length, rem);
        const { bytesRead } = await fh.read(buf, 0, want, null);
        if (!bytesRead) throw new ArchiveError("invalid", `El archivo cambió durante la copia: ${source}`);
        await this.writeBlock(bytesRead === buf.length ? buf : buf.subarray(0, bytesRead));
        rem -= bytesRead;
      }
      const pad = payloadBlocks(size) - size;
      if (pad) await this.writeBlock(Buffer.alloc(pad));
    } finally {
      await fh.close().catch(() => undefined);
    }
  }

  async finish(): Promise<void> {
    if (this.finished) return;
    this.finished = true;
    await this.writeBlock(Buffer.alloc(1024));
    this.gzip.end();
    await this.done;
  }

  async abort(): Promise<void> {
    if (this.finished) return;
    this.finished = true;
    this.gzip.destroy();
    this.out.destroy();
    await this.done.catch(() => undefined);
  }
}

/** Escritor tar sin comprimir síncrono: exportVault lo comprime después con gzip en streaming. */
export class TarWriterSync {
  private fd: number;
  private written = 0;
  private paxCounter = 0;
  private finished = false;

  constructor(dest: string) {
    this.fd = openSync(dest, "w", 0o600);
  }

  private writeBlock(buf: Buffer): void {
    let off = 0;
    while (off < buf.length) {
      const n = writeSync(this.fd, buf, off, buf.length - off, this.written);
      off += n;
      this.written += n;
    }
  }

  /** Posición actual del tar sin comprimir (para deshacer una entrada fallida). */
  position(): number { return this.written; }

  rollback(pos: number): void {
    if (this.finished) return;
    ftruncateSync(this.fd, pos);
    this.written = pos;
  }

  private writeHeaderAndMeta(name: string, type: string, size: number, mode: number, mtimeSec: number): void {
    const { records, headerName, headerSize, headerMtime } = headerRecords(name, size, mtimeSec);
    if (records.length) for (const b of buildPaxBlocks(records, headerMtime, this.paxCounter++)) this.writeBlock(b);
    this.writeBlock(buildTarHeader(headerName, type, headerSize, mode, headerMtime));
  }

  addDirectory(name: string, mode = 0o755, mtimeSec = Math.floor(Date.now() / 1000)): void {
    this.writeHeaderAndMeta(name.endsWith("/") ? name : `${name}/`, "5", 0, mode, mtimeSec);
  }

  addFileFromPath(name: string, source: string, opts: TarWriterFileOptions): void {
    const size = opts.size;
    const mtimeSec = opts.mtimeSec ?? Math.floor(Date.now() / 1000);
    this.writeHeaderAndMeta(name, "0", size, opts.mode ?? 0o644, mtimeSec);
    const srcFd = openSync(source, "r");
    try {
      const buf = Buffer.allocUnsafe(256 * 1024);
      let rem = size;
      while (rem > 0) {
        const want = Math.min(buf.length, rem);
        const got = readSync(srcFd, buf, 0, want, null);
        if (!got) throw new ArchiveError("invalid", `El archivo cambió durante la copia: ${source}`);
        this.writeBlock(got === buf.length ? buf : buf.subarray(0, got));
        rem -= got;
      }
      const pad = payloadBlocks(size) - size;
      if (pad) this.writeBlock(Buffer.alloc(pad));
    } finally {
      closeSync(srcFd);
    }
  }

  finish(): void {
    if (this.finished) return;
    this.finished = true;
    this.writeBlock(Buffer.alloc(1024));
    closeSync(this.fd);
  }

  abort(): void {
    if (this.finished) return;
    this.finished = true;
    try { closeSync(this.fd); } catch { /* ya cerrado */ }
  }
}
