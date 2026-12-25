// Acceso al disco. Única puerta de escritura: todo pasa por aquí.
// Garantías: nunca se sale de la raíz, escritura atómica, detección de conflictos, borrado = papelera.
import { AsyncLocalStorage } from "node:async_hooks";
import { isUtf8 } from "node:buffer";
import { createHash, randomUUID } from "node:crypto";
import { promises as fs, readdirSync, statSync, type Dirent, type Stats } from "node:fs";
import path from "node:path";

export class VaultError extends Error {
  code: "outside-root" | "conflict" | "exists" | "not-found" | "invalid" | "not-materialized";
  constructor(code: VaultError["code"], message: string) {
    super(message);
    this.code = code;
  }
}

/**
 * iCloud (y otros proveedores) pueden dejar archivos "dataless": solo metadatos, sin contenido.
 * Leerlos falla con EDEADLK (-11) y en macOS el mensaje no dice nada útil; se traduce aquí.
 */
const NOT_MATERIALIZED_HINT = "El archivo está solo en la nube (iCloud lo vació de este Mac): abre la carpeta en Finder para descargarlo, o mueve la bóveda fuera de Documentos/Escritorio.";

export function isNotMaterialized(e: unknown): boolean {
  const err = e as NodeJS.ErrnoException;
  return err?.code === "EDEADLK" || err?.errno === -11;
}

function translateReadError(e: unknown, what: string): unknown {
  if (isNotMaterialized(e)) return new VaultError("not-materialized", `No puedo leer ${what}: ${NOT_MATERIALIZED_HINT}`);
  return e;
}

/** Reescribir un archivo que no está en UTF-8 cambiaría sus acentos por «�» para siempre: se avisa y no se toca. */
export const notUtf8 = (rel: string): VaultError =>
  new VaultError("invalid", `«${rel}» no está guardada en UTF-8 y Kioku no la cambia para no estropear sus acentos. Ábrela con otro editor y guárdala como UTF-8.`);

export interface FileInfo {
  path: string; // relativa, con "/"
  mtimeMs: number;
  size: number;
}

/** Qué hay en una ruta, visto como lo ve `listMarkdown`. */
export interface Located {
  kind: "file" | "dir" | "none";
  /** Con qué nombre está de verdad cuando el disco no distingue mayúsculas o acentos y la ruta pedida es solo una variante. */
  actual?: string;
}

export interface ReadResult {
  text: string;
  hash: string;
  mtimeMs: number;
  /** No está en UTF-8: el texto lleva «�» donde había otra cosa. Se puede leer, pero no reescribir. */
  lossy?: true;
}

/** Ganchos del historial (D-31): el único enganche está aquí, en la puerta de escritura. Nunca pueden romper una escritura. */
export interface VaultHistoryHook {
  onWrite?(rel: string, before: string | null, after: string, kind?: string, beforeMtimeMs?: number | null): void;
  onMove?(from: string, to: string): void;
  onTrash?(rel: string, entry: string): void;
  onRestore?(rel: string, entry: string): void;
  onPurge?(entries: string[]): void;
  onEmptyTrash?(entries: string[]): void;
}

export const INTERNAL_DIR = ".kioku";

export function hashText(text: string): string {
  return createHash("sha1").update(text).digest("hex");
}

export class Vault {
  readonly root: string;

  constructor(root: string) {
    this.root = path.resolve(root);
  }

  private turns: Promise<unknown> = Promise.resolve();
  private readonly turn = new AsyncLocalStorage<{ open: boolean; created: Set<string>; sides: Map<string, string | null> } | undefined>();
  private historyHook: VaultHistoryHook | null = null;

  /** Conecta el historial (después de construir el vault). */
  setHistory(hook: VaultHistoryHook | null): void {
    this.historyHook = hook;
  }

  private notifyHistory(fn: (h: VaultHistoryHook) => void): void {
    const h = this.historyHook;
    if (!h) return;
    try { fn(h); } catch { /* el historial nunca hace fallar una escritura */ }
  }

  /**
   * Turno de escritura de la bóveda: lo que se lee, decide y escribe dentro de `fn` no se mezcla con otra escritura de Kioku.
   * Es reentrante (dentro se puede llamar a `write`, `move`…). No esperes dentro a trabajo lanzado fuera que también escriba
   * notas: se esperarían mutuamente. Obsidian y otros programas no pasan por aquí; para ellos sigue estando el hash.
   */
  exclusive<T>(fn: () => Promise<T>): Promise<T> {
    if (this.turn.getStore()?.open) return fn();
    const run = async (): Promise<T> => {
      const held = { open: true, created: new Set<string>(), sides: new Map<string, string | null>() };
      // Lo que se lance dentro y siga vivo después hereda el contexto: al cerrarlo, vuelve a pedir turno como los demás.
      try { return await this.turn.run(held, fn); } finally { held.open = false; }
    };
    const result = this.turns.then(run);
    this.turns = result.catch(() => undefined);
    return result;
  }

  private readonly pending = new AsyncLocalStorage<ReadonlyMap<string, string>>();

  /**
   * Dentro de `fn`, `read` devuelve estos textos como si ya estuvieran guardados: así cada cambio de un borrador se calcula
   * sobre los anteriores. No escribe nada; el hash sigue siendo el del disco, que es lo que se comprueba al aplicar.
   */
  withPending<T>(texts: ReadonlyMap<string, string>, fn: () => Promise<T>): Promise<T> {
    return this.pending.run(texts, fn);
  }

  /** Rutas que no existían y se han ocupado en el turno actual (aunque la operación haya fallado a medias). */
  createdThisTurn(): string[] {
    return [...(this.turn.getStore()?.created ?? [])];
  }

  /** Nota que Kioku crea o retira por su cuenta dentro de un turno (series de tareas), con su texto anterior: Deshacer la incluye. */
  noteSideEffect(rel: string, before: string | null): void {
    const sides = this.turn.getStore()?.sides;
    if (sides && !sides.has(rel)) sides.set(rel, before);
  }

  sideEffectsThisTurn(): ReadonlyMap<string, string | null> {
    return this.turn.getStore()?.sides ?? new Map();
  }

  /** Ejecuta `fn` sin el turno actual (avisos a terceros: si escriben, que esperen su turno). */
  outsideTurn(fn: () => void): void {
    this.turn.run(undefined, fn);
  }

  /** Resuelve una ruta relativa garantizando que queda dentro de la raíz. */
  abs(rel: string): string {
    if (typeof rel !== "string" || rel.includes("\0")) throw new VaultError("invalid", "Ruta inválida");
    const normalized = rel.replaceAll("\\", "/");
    if (path.isAbsolute(normalized)) throw new VaultError("outside-root", `Ruta absoluta no permitida: ${rel}`);
    const full = path.resolve(this.root, normalized);
    if (full !== this.root && !full.startsWith(this.root + path.sep)) {
      throw new VaultError("outside-root", `Ruta fuera del vault: ${rel}`);
    }
    return full;
  }

  rel(full: string): string {
    return path.relative(this.root, full).split(path.sep).join("/");
  }

  /** Las notas del usuario nunca viven dentro de .kioku/. */
  assertUserPath(rel: string): void {
    const top = rel.replaceAll("\\", "/").split("/")[0];
    if (top === INTERNAL_DIR) throw new VaultError("invalid", "Ruta reservada para uso interno");
  }

  exists(rel: string): boolean {
    try {
      statSync(this.abs(rel));
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Como `exists`, pero con el nombre tal cual: en discos que no distinguen mayúsculas (Mac, Windows), si solo hay
   * «Génesis.md», `exists("GÉNESIS.md")` es cierto y esto no.
   */
  existsExact(rel: string): boolean {
    if (!this.exists(rel)) return false;
    const full = this.abs(rel);
    const name = path.basename(full).normalize("NFC");
    return readdirSync(path.dirname(full)).some((n) => n.normalize("NFC") === name);
  }

  /** `to` es el mismo fichero que `from` con otras mayúsculas (disco que no las distingue): renombrar no pisa nada. */
  isCaseRename(from: string, to: string): boolean {
    const key = (p: string) => p.normalize("NFC").toLowerCase();
    if (from === to || key(from) !== key(to)) return false;
    try {
      const a = statSync(this.abs(from)), b = statSync(this.abs(to));
      return a.ino === b.ino && a.dev === b.dev;
    } catch { return false; }
  }

  async read(rel: string): Promise<ReadResult> {
    const pending = this.pending.getStore()?.get(rel);
    if (pending !== undefined) {
      const disk = this.exists(rel) ? await this.readDisk(rel) : null;
      return { text: pending, hash: disk?.hash ?? hashText(pending), mtimeMs: disk?.mtimeMs ?? 0 };
    }
    return this.readDisk(rel);
  }

  private async readDisk(rel: string): Promise<ReadResult> {
    try {
      const full = this.abs(rel);
      const [raw, st] = await Promise.all([fs.readFile(full), fs.stat(full)]);
      const text = raw.toString("utf8");
      return { text, hash: hashText(text), mtimeMs: st.mtimeMs, ...(isUtf8(raw) ? {} : { lossy: true as const }) };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") throw new VaultError("not-found", `No existe: ${rel}`);
      throw translateReadError(e, rel);
    }
  }

  /**
   * Escritura atómica (tmp + rename).
   * expectHash: hash que el llamante leyó. `null` = el archivo NO debe existir. `undefined` = sin comprobación.
   */
  async write(rel: string, text: string, expectHash?: string | null, opts: { historyKind?: string } = {}): Promise<{ hash: string }> {
    return this.exclusive(async () => {
      this.assertUserPath(rel);
      const full = this.abs(rel);
      let before: string | null = null;
      let beforeMtimeMs: number | null = null;
      let lossy = false;
      if (expectHash !== undefined) {
        let current: string | null = null;
        try {
          const [raw, st] = await Promise.all([fs.readFile(full), fs.stat(full)]);
          lossy = !isUtf8(raw);
          before = raw.toString("utf8");
          current = hashText(before);
          beforeMtimeMs = st.mtimeMs;
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
        }
        if (expectHash === null && current !== null) throw new VaultError("exists", `Ya existe: ${rel}`);
        if (expectHash !== null && current !== expectHash) {
          throw new VaultError("conflict", `El archivo cambió fuera de Kioku: ${rel}`);
        }
      } else {
        // Sin comprobación de hash, el historial necesita el texto anterior y su fecha real: si no se puede leer, se guarda sin versión previa.
        try {
          const [raw, st] = await Promise.all([fs.readFile(full), fs.stat(full)]);
          lossy = !isUtf8(raw);
          before = raw.toString("utf8");
          beforeMtimeMs = st.mtimeMs;
        } catch { before = null; beforeMtimeMs = null; }
      }
      if (lossy) throw notUtf8(rel);
      const isNew = !this.exists(rel);
      await this.writeRaw(full, text);
      if (isNew) this.turn.getStore()?.created.add(rel);
      const old = isNew ? null : before;
      this.notifyHistory((h) => h.onWrite?.(rel, old, text, opts.historyKind, isNew ? null : beforeMtimeMs));
      return { hash: hashText(text) };
    });
  }

  /** Publica sin reemplazar; el enlace interno conserva la prueba de propiedad para reintentos. */
  async writeExclusive(rel: string, text: string, owner: string): Promise<{ hash: string }> {
    return this.exclusive(async () => {
      this.assertUserPath(rel);
      if (!/^[0-9a-f-]{8,64}$/i.test(owner)) throw new VaultError("invalid", "Identificador inválido");
      const full = this.abs(rel);
      const internal = this.abs(INTERNAL_DIR);
      const dir = this.abs(`${INTERNAL_DIR}/mobile-operations`);
      for (const folder of [internal, dir]) {
        await fs.mkdir(folder, { recursive: true });
        const st = await fs.lstat(folder);
        if (!st.isDirectory() || st.isSymbolicLink()) throw new VaultError("invalid", "Directorio interno inválido");
      }
      const stage = path.join(dir, `${owner}.stage`);
      const tmp = path.join(dir, `${owner}.${randomUUID()}.tmp`);
      await fs.writeFile(tmp, text, { encoding: "utf8", flag: "wx", mode: 0o600 });
      try {
        try { await fs.link(tmp, stage); }
        catch (e) { if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e; }
      } finally { await fs.unlink(tmp); }
      const staged = await fs.lstat(stage);
      if (!staged.isFile() || staged.isSymbolicLink() || hashText(await fs.readFile(stage, "utf8")) !== hashText(text)) {
        throw new VaultError("invalid", "Copia preparada inválida");
      }
      let created = false;
      try { await fs.link(stage, full); this.turn.getStore()?.created.add(rel); created = true; }
      catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
        const existing = await fs.lstat(full);
        if (!existing.isFile() || existing.isSymbolicLink() || existing.dev !== staged.dev || existing.ino !== staged.ino) {
          throw new VaultError("exists", `Ya existe: ${rel}`);
        }
      }
      if (created) this.notifyHistory((h) => h.onWrite?.(rel, null, text));
      return { hash: hashText(text) };
    });
  }

  /** Rutas de usuario seguras para adjuntos: relativas, sin `..`, ocultos ni enlaces simbólicos. */
  assertSafeUserRel(rel: string): string[] {
    if (typeof rel !== "string" || !rel || rel.includes("\\") || rel.includes("\0")) throw new VaultError("invalid", "Ruta inválida");
    this.assertUserPath(rel);
    const segs = rel.split("/");
    if (segs.some((part) => !part || part === "." || part === ".." || part.startsWith("."))) throw new VaultError("invalid", "Ruta no permitida");
    return segs;
  }

  /**
   * Lee un archivo binario sin seguir enlaces simbólicos ni aceptar `..`, con tope de tamaño.
   * Para adjuntos y su extracción; las notas de texto siguen usando `read`.
   */
  async readBinary(rel: string, maxBytes = 50_000_000): Promise<{ data: Buffer; mtimeMs: number; size: number }> {
    const segs = this.assertSafeUserRel(rel);
    let current = this.root;
    let st: Stats | null = null;
    for (const [i, part] of segs.entries()) {
      current = path.join(current, part);
      try {
        st = await fs.lstat(current);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "ENOENT") throw new VaultError("not-found", `No existe: ${rel}`);
        throw translateReadError(e, rel);
      }
      if (st.isSymbolicLink()) throw new VaultError("invalid", "Ruta no permitida");
      if (i < segs.length - 1 ? !st.isDirectory() : !st.isFile()) throw new VaultError("not-found", `No existe: ${rel}`);
    }
    if (!st) throw new VaultError("not-found", `No existe: ${rel}`);
    if (st.size > maxBytes) throw new VaultError("invalid", "El archivo es demasiado grande");
    try {
      const data = await fs.readFile(current);
      return { data, mtimeMs: st.mtimeMs, size: st.size };
    } catch (e) {
      throw translateReadError(e, rel);
    }
  }

  /**
   * Escritura binaria atómica y exclusiva (nunca pisa un archivo existente) dentro de la bóveda,
   * sin seguir enlaces simbólicos ni aceptar `..`. No entra en `createdThisTurn` (no es una nota de texto).
   */
  async writeBinaryExclusive(rel: string, data: Uint8Array): Promise<void> {
    return this.exclusive(async () => {
      const segs = this.assertSafeUserRel(rel);
      const full = this.abs(rel);
      const parentSegs = segs.slice(0, -1);
      let current = this.root;
      for (const part of parentSegs) {
        current = path.join(current, part);
        try {
          const st = await fs.lstat(current);
          if (st.isSymbolicLink() || !st.isDirectory()) throw new VaultError("invalid", "Ruta no permitida");
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
          try { await fs.mkdir(current, { mode: 0o755 }); }
          catch (err) {
            if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
            const st = await fs.lstat(current);
            if (st.isSymbolicLink() || !st.isDirectory()) throw new VaultError("invalid", "Ruta no permitida");
          }
        }
      }
      try {
        await fs.lstat(full);
        throw new VaultError("exists", `Ya existe: ${rel}`);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
      }
      const tmp = path.join(path.dirname(full), `.${path.basename(full)}.${randomUUID()}.tmp`);
      try {
        await fs.writeFile(tmp, data, { flag: "wx", mode: 0o644 });
        try {
          await fs.link(tmp, full);
        } catch (e) {
          const code = (e as NodeJS.ErrnoException).code;
          if (code === "EEXIST") throw new VaultError("exists", `Ya existe: ${rel}`);
          // exFAT y algunas unidades de red no admiten enlaces duros: creación exclusiva que tampoco pisa nada.
          let created = false;
          try {
            const fh = await fs.open(full, "wx", 0o644);
            created = true;
            try { await fh.writeFile(data); } finally { await fh.close(); }
          } catch (err) {
            if (created) await fs.unlink(full).catch(() => undefined);
            if ((err as NodeJS.ErrnoException).code === "EEXIST") throw new VaultError("exists", `Ya existe: ${rel}`);
            throw e;
          }
        }
      } finally {
        await fs.unlink(tmp).catch(() => undefined);
      }
    });
  }

  private async writeRaw(full: string, text: string): Promise<void> {
    await fs.mkdir(path.dirname(full), { recursive: true });
    const tmp = `${full}.${process.pid}.${Date.now()}.${randomUUID().slice(0, 8)}.tmp`;
    await fs.writeFile(tmp, text, "utf8");
    await fs.rename(tmp, full);
  }

  /** Escritura en el área interna (.kioku/…): índice, log, propuestas. */
  async writeInternal(rel: string, text: string): Promise<void> {
    await this.writeRaw(this.abs(`${INTERNAL_DIR}/${rel}`), text);
  }

  async appendInternal(rel: string, line: string): Promise<void> {
    const full = this.abs(`${INTERNAL_DIR}/${rel}`);
    await fs.mkdir(path.dirname(full), { recursive: true });
    await fs.appendFile(full, line, "utf8");
  }

  async readInternal(rel: string): Promise<string | null> {
    try {
      return await fs.readFile(this.abs(`${INTERNAL_DIR}/${rel}`), "utf8");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw translateReadError(e, `${INTERNAL_DIR}/${rel}`);
    }
  }

  async listInternal(dir: string): Promise<string[]> {
    try {
      return await fs.readdir(this.abs(`${INTERNAL_DIR}/${dir}`));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw e;
    }
  }

  /** Borra un fichero del área interna (no toca las notas del usuario). */
  async removeInternal(rel: string): Promise<void> {
    await fs.rm(this.abs(`${INTERNAL_DIR}/${rel}`), { force: true });
  }

  /** Mueve a .kioku/trash/ (el borrado definitivo es aparte: `purgeFromTrash`). Devuelve la ruta en la papelera. */
  async trash(rel: string, extra?: Record<string, unknown>): Promise<string> {
    return this.exclusive(async () => {
      this.assertUserPath(rel);
      const src = this.abs(rel);
      const stamp = new Date().toISOString().replace(/[:.]/g, "-");
      const dest = `${INTERNAL_DIR}/trash/${stamp}__${rel.replaceAll("/", "__")}`;
      await fs.mkdir(path.dirname(this.abs(dest)), { recursive: true });
      await fs.rename(src, this.abs(dest));
      // Metadatos junto a la entrada: la ruta original puede contener «__» y la heurística de nombres sería ambigua.
      await fs.writeFile(this.abs(`${dest}.json`), JSON.stringify({ path: rel, at: stamp, ...(extra ?? {}) }), { encoding: "utf8", mode: 0o600 }).catch(() => undefined);
      this.notifyHistory((h) => h.onTrash?.(rel, path.posix.basename(dest)));
      return dest;
    });
  }

  /** Añade datos a los metadatos de una entrada de la papelera (p. ej. los adjuntos que se llevó una nota). */
  async updateTrashMeta(trashRel: string, patch: Record<string, unknown>): Promise<void> {
    return this.exclusive(async () => {
      const prefix = `${INTERNAL_DIR}/trash/`;
      if (!trashRel.startsWith(prefix) || trashRel.slice(prefix.length).includes("/") || trashRel.slice(prefix.length).includes("..")) {
        throw new VaultError("invalid", "Entrada de papelera inválida");
      }
      const metaPath = this.abs(`${trashRel}.json`);
      let current: Record<string, unknown> = {};
      try { current = JSON.parse(await fs.readFile(metaPath, "utf8")) as Record<string, unknown>; } catch { /* sin metadatos previos */ }
      const tmp = `${metaPath}.${randomUUID().slice(0, 8)}.tmp`;
      await fs.writeFile(tmp, JSON.stringify({ ...current, ...patch }), { encoding: "utf8", mode: 0o600 });
      await fs.rename(tmp, metaPath);
    });
  }

  /** Adjuntos en la papelera (no salen en `listTrash`, que es solo de notas); se recuperan al restaurar su nota. */
  async listTrashedAttachments(): Promise<{ trashName: string; path: string; mtimeMs: number }[]> {
    const dir = this.abs(`${INTERNAL_DIR}/trash`);
    let names: string[];
    try { names = await fs.readdir(dir); } catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return []; throw e; }
    const out: { trashName: string; path: string; mtimeMs: number }[] = [];
    for (const name of names) {
      if (name.endsWith(".json") || name.toLowerCase().endsWith(".md")) continue;
      const meta = await this.readTrashMeta(name);
      if (!meta?.path || meta.path.toLowerCase().endsWith(".md")) continue;
      if (meta.path.split("/").some((s) => !s || s === ".." || s.startsWith("."))) continue;
      const full = path.join(dir, name);
      let st;
      try { st = await fs.lstat(full); } catch { continue; }
      if (st.isFile() && !st.isSymbolicLink()) out.push({ trashName: name, path: meta.path, mtimeMs: st.mtimeMs });
    }
    return out.sort((a, b) => a.trashName.localeCompare(b.trashName));
  }

  async readTrashMeta(trashName: string): Promise<{ path?: string; attachments?: { path: string; trash: string }[] } | null> {
    if (!trashName || trashName.includes("/") || trashName.includes("..")) return null;
    try {
      const parsed = JSON.parse(await fs.readFile(this.abs(`${INTERNAL_DIR}/trash/${trashName}.json`), "utf8")) as { path?: unknown; attachments?: unknown };
      const attachments = Array.isArray(parsed.attachments)
        ? parsed.attachments.filter((a): a is { path: string; trash: string } =>
          !!a && typeof a === "object" && typeof (a as { path?: unknown }).path === "string" && typeof (a as { trash?: unknown }).trash === "string")
        : undefined;
      return { ...(typeof parsed.path === "string" ? { path: parsed.path } : {}), ...(attachments ? { attachments } : {}) };
    } catch { return null; }
  }

  /** Entradas de la papelera, de la más reciente a la más antigua. Las copias antiguas sin metadatos se leen como antes. */
  async listTrash(): Promise<{ trashName: string; path: string; mtimeMs: number; meta: boolean }[]> {
    const dir = this.abs(`${INTERNAL_DIR}/trash`);
    let names: string[];
    try { names = await fs.readdir(dir); }
    catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return []; throw e; }
    const old = /^(\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z)__(.+)\.md$/i;
    const out: { trashName: string; path: string; mtimeMs: number; meta: boolean }[] = [];
    for (const name of names) {
      const m = old.exec(name);
      if (!m) continue;
      const full = path.join(dir, name);
      let st;
      try { st = await fs.stat(full); } catch { continue; }
      if (!st.isFile()) continue;
      let rel = m[2].replaceAll("__", "/");
      let known = false; // la ruta original consta en los metadatos; deducida del nombre, `a__b.md` y `a/b.md` se confunden
      const meta = await fs.readFile(path.join(dir, `${name}.json`), "utf8").catch(() => null);
      if (meta) {
        try {
          const parsed = JSON.parse(meta) as { path?: unknown };
          if (typeof parsed.path === "string" && parsed.path && !parsed.path.split("/").some((s) => s === ".." || s.startsWith("."))) { rel = parsed.path; known = true; }
        } catch { /* metadatos rotos: se usa la ruta deducida */ }
      }
      out.push({ trashName: name, path: rel, mtimeMs: st.mtimeMs, meta: known });
    }
    return out.sort((a, b) => b.mtimeMs - a.mtimeMs || b.trashName.localeCompare(a.trashName));
  }

  /**
   * Devuelve a su sitio la última copia de `rel` que está en la papelera, o la copia `entry` (un `trashName` de `listTrash`).
   * Falla si ya hay algo en `rel` o si no hay copia.
   */
  async restoreFromTrash(rel: string, entry?: string): Promise<{ path: string; attachments?: { path: string; trash: string }[] }> {
    return this.exclusive(async () => {
      this.assertUserPath(rel);
      if (this.exists(rel)) throw new VaultError("exists", `Ya existe: ${rel}`);
      const suffix = `__${rel.replaceAll("/", "__")}`;
      const dir = this.abs(`${INTERNAL_DIR}/trash`);
      const names = (await fs.readdir(dir).catch(() => [] as string[])).filter((n) => n.endsWith(suffix) && !n.slice(0, -suffix.length).includes("__")).sort();
      const last = entry === undefined ? names[names.length - 1] : names.find((n) => n === entry);
      if (!last) throw new VaultError("not-found", "No hay copia en la papelera");
      const meta = await this.readTrashMeta(last);
      await fs.mkdir(path.dirname(this.abs(rel)), { recursive: true });
      await fs.rename(path.join(dir, last), this.abs(rel));
      await fs.rm(path.join(dir, `${last}.json`), { force: true }).catch(() => undefined);
      this.turn.getStore()?.created.add(rel);
      this.notifyHistory((h) => h.onRestore?.(rel, last));
      return { path: rel, ...(meta?.attachments?.length ? { attachments: meta.attachments } : {}) };
    });
  }

  async move(from: string, to: string): Promise<void> {
    return this.exclusive(async () => {
      this.assertUserPath(from);
      this.assertUserPath(to);
      if (this.exists(to) && !this.isCaseRename(from, to)) throw new VaultError("exists", `Ya existe: ${to}`);
      await fs.mkdir(path.dirname(this.abs(to)), { recursive: true });
      await fs.rename(this.abs(from), this.abs(to));
      this.turn.getStore()?.created.add(to);
      this.notifyHistory((h) => h.onMove?.(from, to));
    });
  }

  private assertTrashEntry(name: string): void {
    if (!name || name.includes("/") || name.includes("\\") || name.includes("..") || name.startsWith(".")) {
      throw new VaultError("invalid", "Entrada de papelera inválida");
    }
  }

  /**
   * Borra entradas concretas de la papelera. Nunca toca adjuntos que otra entrada que sigue en la papelera tenga apuntados.
   * `strict`: si la única entrada pedida ya no existe, responde `not-found` (borrado individual desde la interfaz).
   */
  private async removeTrashEntries(entries: string[], strict: boolean): Promise<{ removed: number; purged: string[] }> {
    const dir = this.abs(`${INTERNAL_DIR}/trash`);
    let present: string[];
    try { present = await fs.readdir(dir); } catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") present = []; else throw e; }
    const presentSet = new Set(present);
    const selected = [...new Set(entries)];
    for (const name of selected) this.assertTrashEntry(name);
    if (strict && selected.length === 1 && !presentSet.has(selected[0]!)) throw new VaultError("not-found", "No existe en la papelera");
    const chosen = selected.filter((name) => presentSet.has(name));
    const chosenSet = new Set(chosen);
    const notesInTrash = await this.listTrash();
    const keptAttachments = new Set<string>();
    const keptTexts: string[] = [];
    for (const e of notesInTrash) {
      if (chosenSet.has(e.trashName)) continue;
      const meta = await this.readTrashMeta(e.trashName);
      for (const dep of meta?.attachments ?? []) if (dep?.trash) keptAttachments.add(dep.trash);
      const raw = await this.readInternal(`trash/${e.trashName}`).catch(() => null);
      if (raw !== null) keptTexts.push(raw.normalize("NFC").toLowerCase());
    }
    const deps = new Map<string, string>();
    let removed = 0;
    for (const name of chosen) {
      const meta = await this.readTrashMeta(name);
      for (const dep of meta?.attachments ?? []) if (dep?.trash) deps.set(dep.trash, dep.path);
      try {
        await fs.unlink(path.join(dir, name));
        removed++;
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "ENOENT") continue;
        throw e;
      }
      await fs.rm(path.join(dir, `${name}.json`), { force: true }).catch(() => undefined);
    }
    for (const [dep, depPath] of deps) {
      if (keptAttachments.has(dep)) continue;
      if (!dep || dep.includes("/") || dep.includes("\\") || dep.includes("..") || dep.startsWith(".")) continue;
      // Si otra nota que sigue en la papelera menciona el adjunto en su texto, no se borra aunque no lo tenga en sus metadatos.
      const base = path.posix.basename(depPath).normalize("NFC").toLowerCase();
      const fullPath = depPath.normalize("NFC").toLowerCase();
      if (keptTexts.some((t) => t.includes(base) || t.includes(fullPath))) continue;
      await fs.unlink(path.join(dir, dep)).catch(() => undefined);
      await fs.rm(path.join(dir, `${dep}.json`), { force: true }).catch(() => undefined);
    }
    return { removed, purged: chosen };
  }

  /** Borrado definitivo de una entrada de la papelera (también sus adjuntos huérfanos y, por gancho, su historial). */
  async purgeFromTrash(trashName: string): Promise<void> {
    return this.exclusive(async () => {
      this.assertTrashEntry(trashName);
      if (!trashName.toLowerCase().endsWith(".md")) throw new VaultError("invalid", "Entrada de papelera inválida");
      const { purged } = await this.removeTrashEntries([trashName], true);
      this.notifyHistory((h) => h.onPurge?.(purged));
    });
  }

  /** Borrado definitivo de las entradas indicadas (las que la persona vio); las entradas nuevas que llegaron después se conservan. */
  async purgeTrashEntries(entries: string[]): Promise<number> {
    return this.exclusive(async () => {
      for (const name of entries) {
        this.assertTrashEntry(name);
        if (!name.toLowerCase().endsWith(".md")) throw new VaultError("invalid", "Entrada de papelera inválida");
      }
      const { removed, purged } = await this.removeTrashEntries(entries, false);
      this.notifyHistory((h) => h.onPurge?.(purged));
      return removed;
    });
  }

  /** Vacía la papelera solo con los ids mostrados (nunca borra lo que entró después de abrir la lista). */
  async emptyTrash(ids: string[]): Promise<number> {
    return this.purgeTrashEntries(ids);
  }

  /** Devuelve `rel` si está libre; si no, añade -2, -3… antes de la extensión. */
  uniquePath(rel: string): string {
    if (!this.exists(rel)) return rel;
    const ext = path.posix.extname(rel);
    const base = rel.slice(0, rel.length - ext.length);
    for (let i = 2; i < 10_000; i++) {
      const cand = `${base}-${i}${ext}`;
      if (!this.exists(cand)) return cand;
    }
    throw new VaultError("exists", `Sin nombre libre para ${rel}`);
  }

  /**
   * Nota (`file`), carpeta (`dir`) o nada bajo `rel` con ese nombre exacto; ocultos y enlaces simbólicos cuentan como nada.
   * `listings` reutiliza las carpetas ya leídas al localizar muchas rutas seguidas.
   */
  async locate(rel: string, listings = new Map<string, Promise<Map<string, Dirent>>>()): Promise<Located> {
    const parts = rel.split("/");
    if (parts.some((p) => p === "" || p.startsWith("."))) return { kind: "none" };
    const absent = (e: unknown) => ["ENOENT", "ENOTDIR"].includes((e as NodeJS.ErrnoException).code ?? "");
    let stat: Stats;
    try { stat = await fs.lstat(this.abs(rel)); }
    catch (e) { if (absent(e)) return { kind: "none" }; throw e; }
    if (!stat.isDirectory() && !(stat.isFile() && rel.toLowerCase().endsWith(".md"))) return { kind: "none" };
    let dir = this.root;
    for (const [i, part] of parts.entries()) {
      let listing = listings.get(dir);
      if (!listing) {
        listing = fs.readdir(dir, { withFileTypes: true }).then((all) => new Map(all.map((e) => [e.name, e])));
        listings.set(dir, listing);
      }
      let entries: Map<string, Dirent>;
      try { entries = await listing; }
      catch (e) { if (absent(e)) return { kind: "none" }; throw e; }
      const entry = entries.get(part);
      if (!entry) {
        const fold = (s: string) => s.normalize("NFC").toLowerCase();
        const variant = [...entries.keys()].find((n) => fold(n) === fold(part));
        return variant ? { kind: "none", actual: [...parts.slice(0, i), variant, ...parts.slice(i + 1)].join("/") } : { kind: "none" };
      }
      if (i < parts.length - 1 ? !entry.isDirectory() : !(entry.isDirectory() || entry.isFile())) return { kind: "none" };
      dir = path.join(dir, part);
    }
    return { kind: stat.isDirectory() ? "dir" : "file" };
  }

  /** Lista todos los .md del usuario bajo `sub` (ignora directorios ocultos como .obsidian y .kioku). */
  async listMarkdown(sub = ""): Promise<FileInfo[]> {
    const out: FileInfo[] = [];
    const walk = async (dir: string): Promise<void> => {
      let entries;
      try {
        entries = await fs.readdir(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const e of entries) {
        if (e.name.startsWith(".")) continue;
        const full = path.join(dir, e.name);
        if (e.isDirectory()) await walk(full);
        else if (e.isFile() && e.name.toLowerCase().endsWith(".md")) {
          let st;
          try { st = await fs.stat(full); }
          catch (err) { if ((err as NodeJS.ErrnoException).code === "ENOENT") continue; throw err; } // desapareció mientras se listaba
          out.push({ path: this.rel(full), mtimeMs: st.mtimeMs, size: st.size });
        }
      }
    };
    await walk(sub ? this.abs(sub) : this.root);
    return out.sort((a, b) => a.path.localeCompare(b.path));
  }
}

/** Nombre de archivo seguro y legible (estilo Obsidian: conserva acentos y espacios). */
export function sanitizeFileName(title: string, max = 80): string {
  const s = title
    .replace(/[\\/:*?"<>|#^[\]]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^\.+/, "")
    .slice(0, max)
    .trim();
  return s || "Sin título";
}
