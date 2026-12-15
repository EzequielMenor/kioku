// Deshacer de las acciones automáticas del asistente: instantánea previa en texto plano + hash posterior.
// Solo se deshace si NADA del grupo cambió desde la acción (si no, avisa y no pisa nada).
import type { Kioku } from "../core/kioku.ts";
import { ulid } from "../core/ids.ts";
import { hashText, VaultError } from "../core/vault.ts";

export interface UndoRecord {
  id: string;
  ts: string;
  sessionId: string;
  tool: string;
  summary: string;
  files: { path: string; beforeText: string | null; afterHash: string | null }[];
  /** Fecha en que se deshizo (si ya se hizo). */
  undone?: string;
}

export interface Snapshot {
  before: Map<string, string | null>;
}

export class UndoStore {
  private j: Kioku;
  private lastMs = 0;

  constructor(j: Kioku) {
    this.j = j;
  }

  /** Foto de los ficheros ANTES de actuar (los que no existen quedan como null). */
  async capture(paths: string[]): Promise<Snapshot> {
    const before = new Map<string, string | null>();
    for (const p of paths) before.set(p, this.j.vault.exists(p) ? (await this.j.vault.read(p)).text : null);
    return { before };
  }

  /** Registra lo ocurrido tras actuar. `extra`: rutas nuevas que la acción pudo crear (p. ej. el destino de un movimiento). */
  async commit(snap: Snapshot, meta: { sessionId: string; tool: string; summary: string }, extra: string[] = []): Promise<UndoRecord> {
    const before = new Map(snap.before);
    for (const p of extra) if (!before.has(p)) before.set(p, null);
    const files: UndoRecord["files"] = [];
    for (const [path, beforeText] of before) {
      const afterHash = this.j.vault.existsExact(path) ? (await this.j.vault.read(path)).hash : null;
      const unchanged = beforeText === null ? afterHash === null : afterHash === hashText(beforeText);
      if (!unchanged) files.push({ path, beforeText, afterHash });
    }
    const ms = Math.max(Date.now(), this.lastMs + 1);
    this.lastMs = ms;
    const rec: UndoRecord = { id: ulid(ms), ts: new Date(ms).toISOString(), ...meta, files };
    await this.j.vault.writeInternal(`undo/${rec.id}.json`, JSON.stringify(rec, null, 2) + "\n");
    return rec;
  }

  async list(limit = 50): Promise<UndoRecord[]> {
    return (await this.all()).sort((a, b) => b.id.localeCompare(a.id)).slice(0, limit);
  }

  /**
   * Deshace un trabajo entero (todas las acciones de una sesión del asistente), de la última a la primera.
   * Antes comprueba que ningún fichero cambió después del trabajo: si uno cambió, no toca nada.
   */
  async undoSession(sessionId: string): Promise<UndoRecord[]> {
    const recs = (await this.all()).filter((r) => r.sessionId === sessionId && !r.undone).sort((a, b) => b.id.localeCompare(a.id));
    if (!recs.length) throw new VaultError("not-found", "No hay nada que deshacer de ese trabajo");
    const latest = new Map<string, string | null>();
    for (const r of recs) for (const f of r.files) if (!latest.has(f.path)) latest.set(f.path, f.afterHash);
    for (const [p, afterHash] of latest) {
      const now = this.j.vault.existsExact(p) ? (await this.j.vault.read(p)).hash : null;
      if (now !== afterHash) throw new VaultError("conflict", `«${p}» cambió después del trabajo: no se deshace para no pisar tus cambios`);
    }
    const out: UndoRecord[] = [];
    for (const r of recs) out.push(await this.undo(r.id));
    return out;
  }

  private async all(): Promise<UndoRecord[]> {
    const out: UndoRecord[] = [];
    for (const f of await this.j.vault.listInternal("undo")) {
      if (!f.endsWith(".json")) continue;
      try { out.push(JSON.parse((await this.j.vault.readInternal(`undo/${f}`)) ?? "") as UndoRecord); } catch { /* ilegible: se ignora */ }
    }
    return out;
  }

  async undo(id: string): Promise<UndoRecord> {
    const text = /^[0-9A-Z]{26}$/.test(id) ? await this.j.vault.readInternal(`undo/${id}.json`) : null;
    if (!text) throw new VaultError("not-found", "Acción no encontrada");
    const rec = JSON.parse(text) as UndoRecord;
    if (rec.undone) throw new VaultError("invalid", "Esa acción ya está deshecha");
    for (const f of rec.files) {
      const now = this.j.vault.existsExact(f.path) ? (await this.j.vault.read(f.path)).hash : null;
      if (now !== f.afterHash) throw new VaultError("conflict", `«${f.path}» cambió después de la acción: no se deshace para no pisar tus cambios`);
    }
    await this.j.restoreSnapshot(rec.files.map((f) => ({ path: f.path, text: f.beforeText })));
    rec.undone = new Date().toISOString();
    await this.j.vault.writeInternal(`undo/${rec.id}.json`, JSON.stringify(rec, null, 2) + "\n");
    await this.j.log.record("ai.undo", null, { id: rec.id, tool: rec.tool, summary: rec.summary, files: rec.files.map((f) => f.path) });
    return rec;
  }
}
