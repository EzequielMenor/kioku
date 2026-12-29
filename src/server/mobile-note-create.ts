// Alta de notas desde el móvil sin conexión: recibo durable por dispositivo y clase de operación.
// El recibo se prepara antes de publicar y la publicación reconoce su copia por inodo, para que perder el acuse no duplique ni pise cambios ajenos.
import { createHash } from "node:crypto";
import { constants as fsConstants, promises as fs, type Stats } from "node:fs";
import path from "node:path";
import { FOLDERS, type Kioku } from "../core/kioku.ts";
import { hashText, INTERNAL_DIR, sanitizeFileName, VaultError } from "../core/vault.ts";

export const MOBILE_NOTE_TITLE_MAX = 300;

export class MobileNoteCreateError extends Error {
  readonly status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

export function mobileNoteCreateErrorStatus(e: unknown): number | null {
  return e instanceof MobileNoteCreateError ? e.status : null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function validMobileNoteOp(value: unknown): string {
  const raw = Array.isArray(value) ? value[0] : value;
  if (typeof raw !== "string" || !UUID.test(raw)) throw new MobileNoteCreateError(400, "x-kioku-op no válido");
  return raw.toLowerCase();
}

export type MobileNoteReceipt = { outcome: "applied"; path: string; hash: string; text: string };

type StoredReceipt = {
  fingerprint: string;
  base: string;
  target: string;
  text: string;
  hash: string;
  complete: boolean;
};

type Input = { owner: string; opId: string; title: string; body: string };
type Visible = (rel: string) => boolean;

const resultOf = (r: StoredReceipt): MobileNoteReceipt => ({ outcome: "applied", path: r.target, hash: r.hash, text: r.text });

const fingerprintOf = (title: string, body: string) =>
  createHash("sha256").update(JSON.stringify(["mobile-note-create", title, body])).digest("hex");

const errCode = (e: unknown) => (e as NodeJS.ErrnoException).code;

export class MobileNoteCreates {
  private readonly j: Kioku;
  constructor(j: Kioku) { this.j = j; }

  /** Un turno de escritura por alta: mismo id en paralelo devuelve el mismo recibo y títulos iguales no se pisan. */
  create(input: Input, visible: Visible, authorized: () => boolean): Promise<MobileNoteReceipt> {
    return this.j.vault.exclusive(() => {
      if (!authorized()) throw new MobileNoteCreateError(401, "El iPhone ya no está vinculado");
      return this.execute(input, visible);
    });
  }

  private receiptFile(owner: string, opId: string): string {
    return `mobile-note-create/${owner}/${opId}.json`;
  }

  private internalPath(rel: string): string {
    return path.join(this.j.vault.root, INTERNAL_DIR, ...rel.split("/"));
  }

  /** lstat sin seguir enlaces en ninguna parte de la ruta interna: un symlink nunca sirve para leer ni escribir recibos. */
  private async internalLstat(rel: string): Promise<Stats | null> {
    let current = this.j.vault.root;
    const parts = [INTERNAL_DIR, ...rel.split("/")];
    for (const [i, part] of parts.entries()) {
      current = path.join(current, part);
      let st: Stats;
      try { st = await fs.lstat(current); }
      catch (e) { if (errCode(e) === "ENOENT") return null; throw e; }
      if (st.isSymbolicLink()) throw new MobileNoteCreateError(400, "Ruta no permitida");
      const last = i === parts.length - 1;
      if (!last && !st.isDirectory()) throw new MobileNoteCreateError(400, "Ruta no permitida");
      if (last) return st;
    }
    return null;
  }

  private async ensureInternalDir(relDir: string): Promise<void> {
    let current = this.j.vault.root;
    for (const part of [INTERNAL_DIR, ...relDir.split("/").filter(Boolean)]) {
      current = path.join(current, part);
      let st: Stats;
      try { st = await fs.lstat(current); }
      catch (e) {
        if (errCode(e) !== "ENOENT") throw e;
        try { await fs.mkdir(current, { mode: 0o700 }); }
        catch (err) { if (errCode(err) !== "EEXIST") throw err; }
        st = await fs.lstat(current);
      }
      if (st.isSymbolicLink() || !st.isDirectory()) throw new MobileNoteCreateError(400, "Ruta no permitida");
    }
  }

  private async readReceipt(file: string): Promise<string | null> {
    const info = await this.internalLstat(file);
    if (!info) return null;
    if (!info.isFile()) throw new MobileNoteCreateError(400, "Ruta no permitida");
    try {
      const fh = await fs.open(this.internalPath(file), fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW);
      try {
        const st = await fh.stat();
        if (!st.isFile()) throw new MobileNoteCreateError(400, "Ruta no permitida");
        return await fh.readFile("utf8");
      } finally { await fh.close(); }
    } catch (e) {
      if (e instanceof MobileNoteCreateError) throw e;
      if (errCode(e) === "ENOENT") return null;
      if (errCode(e) === "ELOOP") throw new MobileNoteCreateError(400, "Ruta no permitida");
      throw e;
    }
  }

  private async writeReceipt(file: string, receipt: StoredReceipt): Promise<void> {
    await this.ensureInternalDir(path.posix.dirname(file));
    const existing = await this.internalLstat(file);
    if (existing && !existing.isFile()) throw new MobileNoteCreateError(400, "Ruta no permitida");
    await this.j.vault.writeInternal(file, JSON.stringify(receipt));
    await fs.chmod(this.internalPath(file), 0o600);
  }

  private async removeStage(publishOwner: string): Promise<void> {
    const rel = `mobile-operations/${publishOwner}.stage`;
    try {
      const info = await this.internalLstat(rel);
      if (!info?.isFile()) return;
      await fs.unlink(this.internalPath(rel));
    } catch { /* el recibo completo ya basta para no repetir; si no se puede borrar, se queda */ }
  }

  private async safePath(rel: string): Promise<void> {
    let current = this.j.vault.root;
    const parts = rel.split("/");
    for (const [i, part] of parts.entries()) {
      current = path.join(current, part);
      try {
        const st = await fs.lstat(current);
        if (st.isSymbolicLink() || (i < parts.length - 1 && !st.isDirectory())) {
          throw new MobileNoteCreateError(400, "Ruta no permitida");
        }
      } catch (e) {
        if (errCode(e) === "ENOENT") return;
        throw e;
      }
    }
  }

  private async occupied(rel: string): Promise<boolean> {
    try { await fs.lstat(this.j.vault.abs(rel)); return true; }
    catch (e) {
      if (errCode(e) === "ENOENT") return false;
      throw e;
    }
  }

  private async nextTarget(base: string, visible: Visible): Promise<string> {
    const ext = path.posix.extname(base);
    const stem = base.slice(0, base.length - ext.length);
    for (let n = 2; n < 10_000; n++) {
      const candidate = `${stem}-${n}${ext}`;
      if (await this.occupied(candidate)) continue;
      if (!visible(candidate)) throw new MobileNoteCreateError(403, "Esa carpeta es privada y no se toca desde el móvil");
      return candidate;
    }
    throw new VaultError("exists", "Sin nombre libre para la nota");
  }

  private async execute(input: Input, visible: Visible): Promise<MobileNoteReceipt> {
    const { owner, opId, title, body } = input;
    const fingerprint = fingerprintOf(title, body);
    const file = this.receiptFile(owner, opId);
    const publishOwner = createHash("sha256").update(`mobile-note-create:${owner}:${opId}`).digest("hex");
    let receipt: StoredReceipt | null = null;
    const raw = await this.readReceipt(file);
    if (raw !== null) {
      receipt = JSON.parse(raw) as StoredReceipt;
      if (receipt.fingerprint !== fingerprint) throw new MobileNoteCreateError(400, "Identificador de operación reutilizado con otros datos");
      if (!visible(receipt.target)) throw new MobileNoteCreateError(403, "Esa carpeta es privada y no se toca desde el móvil");
      if (receipt.complete) {
        await this.removeStage(publishOwner);
        return resultOf(receipt);
      }
    }

    if (!receipt) {
      // Un enlace preparado sin recibo tampoco permite distinguir si la nota llegó a publicarse: no se crea nada nuevo.
      if (await this.internalLstat(`mobile-operations/${publishOwner}.stage`)) {
        throw new MobileNoteCreateError(409, "No se pudo confirmar si la nota llegó a crearse. Comprueba en el Mac antes de volver a intentarlo.");
      }
      const planned = this.j.buildNote({ title, type: "note", body });
      if (!visible(planned.rel)) throw new MobileNoteCreateError(403, "Esa carpeta es privada y no se toca desde el móvil");
      await this.safePath(planned.rel);
      receipt = {
        fingerprint,
        base: `${FOLDERS.note}/${sanitizeFileName(title)}.md`,
        target: planned.rel,
        text: planned.text,
        hash: hashText(planned.text),
        complete: false,
      };
      await this.writeReceipt(file, receipt);
    }

    if (!visible(receipt.target)) throw new MobileNoteCreateError(403, "Esa carpeta es privada y no se toca desde el móvil");
    await this.safePath(receipt.target);

    // writeExclusive guarda su enlace preparado aquí. Si ya tiene otro enlace, la nota se publicó aunque el recibo no se completara:
    // no se recrea (borrada o movida) ni se sobrescribe (cambiada fuera).
    // Si el enlace preparado sigue con un solo enlace, no se distingue una caída justo antes de publicar de un borrado/sustitución
    // posterior: no se publica ni se escribe; se pide comprobar el Mac y se conserva el recibo.
    const stageInfo = await this.internalLstat(`mobile-operations/${publishOwner}.stage`);
    if (stageInfo) {
      if (!stageInfo.isFile()) throw new MobileNoteCreateError(400, "Copia preparada inválida");
      if (stageInfo.nlink > 1) {
        try {
          const target = await fs.lstat(this.j.vault.abs(receipt.target));
          if (target.isFile() && !target.isSymbolicLink() && target.dev === stageInfo.dev && target.ino === stageInfo.ino) {
            await this.j.notifyNoteChanged(receipt.target);
          }
        } catch (e) {
          if (errCode(e) !== "ENOENT") throw e;
        }
        receipt.complete = true;
        await this.writeReceipt(file, receipt);
        await this.removeStage(publishOwner);
        return resultOf(receipt);
      }
      throw new MobileNoteCreateError(409, "No se pudo confirmar si la nota llegó a crearse. Comprueba en el Mac antes de volver a intentarlo.");
    }

    for (let attempts = 0; ; attempts++) {
      await fs.mkdir(path.dirname(this.j.vault.abs(receipt.target)), { recursive: true });
      try {
        await this.j.vault.writeExclusive(receipt.target, receipt.text, publishOwner);
        break;
      } catch (e) {
        if (!(e instanceof VaultError && e.code === "exists") || attempts >= 9997) throw e;
        const next = await this.nextTarget(receipt.base, visible);
        receipt.target = next;
        await this.writeReceipt(file, receipt);
        await this.safePath(next);
      }
    }

    await this.j.notifyNoteChanged(receipt.target);
    receipt.complete = true;
    await this.writeReceipt(file, receipt);
    await this.removeStage(publishOwner);
    return resultOf(receipt);
  }
}
