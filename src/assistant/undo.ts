// Deshacer de las acciones automáticas del asistente: instantánea previa en texto plano + hash posterior
// para notas, e instantánea + huella editable para recuerdos en memory.db.
// Solo se deshace si NADA del grupo cambió desde la acción (si no, avisa y no pisa nada).
import type { Kioku } from "../core/kioku.ts";
import { ulid } from "../core/ids.ts";
import { KEPT } from "../core/task-series.ts";
import { parseNote } from "../core/markdown.ts";
import { hashText, VaultError } from "../core/vault.ts";
import { MemoryError, memoryStateHash, normMemory, type MemoryRecord, type MemorySection } from "./memory.ts";

export { memoryStateHash };
export type MemoryUndoSnapshot = MemoryRecord;

export interface MemoryUndoEntry {
  id: string;
  before: MemoryUndoSnapshot | null;
  after: MemoryUndoSnapshot | null;
  afterHash: string | null;
}

export interface UndoRecord {
  id: string;
  ts: string;
  sessionId: string;
  tool: string;
  summary: string;
  files: UndoFile[];
  memories?: MemoryUndoEntry[];
  /** Fecha en que se deshizo (si ya se hizo). */
  undone?: string;
  /** Solo en la respuesta de deshacer: lo que no se ha tocado porque lo habías cambiado. */
  warnings?: string[];
}

export interface UndoFile {
  path: string;
  beforeText: string | null;
  afterHash: string | null;
  /** Repetición que Kioku creó o retiró por su cuenta (D-25): si la cambiaste, se deja y se avisa en vez de bloquear. */
  repeat?: true;
  uid?: string;
}

export interface Snapshot {
  before: Map<string, string | null>;
  beforeMemories?: Map<string, MemoryUndoSnapshot | null>;
}

/**
 * Todo va en el turno de escritura de la bóveda. Quien registre una acción debe hacer foto, acción y `commit` dentro de un mismo
 * `vault.exclusive`: si no, una edición ajena que caiga en medio quedaría apuntada como de la acción y Deshacer la pisaría.
 */
export class UndoStore {
  private j: Kioku;
  private lastMs = 0;
  private sessionOwner: (sessionId: string) => string | undefined;

  /** `sessionOwner`: huella del dispositivo móvil que abrió la sesión; se guarda aparte del registro, que viaja al cliente. */
  constructor(j: Kioku, sessionOwner: (sessionId: string) => string | undefined = () => undefined) {
    this.j = j;
    this.sessionOwner = sessionOwner;
  }

  /** Dispositivo móvil que hizo la acción, o null si no consta (escritorio, tareas en segundo plano o versiones anteriores). */
  ownerOf(id: string): Promise<string | null> {
    return this.j.vault.readInternal(`undo/${id}.owner`);
  }

  /** Foto de los ficheros y recuerdos ANTES de actuar (los que no existen quedan como null). */
  async capture(paths: string[], memoryIds: string[] = []): Promise<Snapshot> {
    const before = new Map<string, string | null>();
    for (const p of paths) before.set(p, this.j.vault.exists(p) ? (await this.j.vault.read(p)).text : null);
    const beforeMemories = new Map<string, MemoryUndoSnapshot | null>();
    for (const id of memoryIds) beforeMemories.set(id, this.j.memory.getById(id));
    return { before, beforeMemories };
  }

  /** Registra lo ocurrido tras actuar. `extra` / `extraMemories`: elementos nuevos que la acción pudo crear. */
  commit(
    snap: Snapshot,
    meta: { sessionId: string; tool: string; summary: string },
    extra: string[] = [],
    extraMemories: string[] = [],
  ): Promise<UndoRecord> {
    return this.j.vault.exclusive(async () => {
      const sides = this.j.vault.sideEffectsThisTurn();
      const before = new Map(snap.before);
      for (const [p, text] of sides) if (!before.has(p)) before.set(p, text);
      for (const p of extra) if (!before.has(p)) before.set(p, null);
      const files: UndoRecord["files"] = [];
      for (const [path, beforeText] of before) {
        const afterHash = this.j.vault.existsExact(path) ? (await this.j.vault.read(path)).hash : null;
        const unchanged = beforeText === null ? afterHash === null : afterHash === hashText(beforeText);
        const gone = sides.get(path);
        const uid = sides.has(path) ? this.j.index.getNote(path)?.uid ?? (gone ? parseNote(gone, path).frontmatter.id as string | undefined : undefined) : undefined;
        if (!unchanged) files.push({ path, beforeText, afterHash, ...(sides.has(path) ? { repeat: true as const, ...(uid ? { uid } : {}) } : {}) });
      }

      const beforeMems = new Map(snap.beforeMemories);
      for (const id of extraMemories) if (!beforeMems.has(id)) beforeMems.set(id, null);
      const memories: MemoryUndoEntry[] = [];
      for (const [id, beforeMem] of beforeMems) {
        const after = this.j.memory.getById(id);
        const beforeH = memoryStateHash(beforeMem);
        const afterH = memoryStateHash(after);
        if (beforeH !== afterH) memories.push({ id, before: beforeMem, after, afterHash: afterH });
      }

      const ms = Math.max(Date.now(), this.lastMs + 1);
      this.lastMs = ms;
      const rec: UndoRecord = {
        id: ulid(ms),
        ts: new Date(ms).toISOString(),
        ...meta,
        files,
        ...(memories.length ? { memories } : {}),
      };
      const owner = this.sessionOwner(meta.sessionId);
      if (owner) await this.j.vault.writeInternal(`undo/${rec.id}.owner`, owner); // antes que el registro: si este existe, su dueño también
      await this.j.vault.writeInternal(`undo/${rec.id}.json`, JSON.stringify(rec, null, 2) + "\n");
      return rec;
    });
  }

  async list(limit = 50): Promise<UndoRecord[]> {
    return (await this.all()).sort((a, b) => b.id.localeCompare(a.id)).slice(0, limit);
  }

  /**
   * Deshace un trabajo entero (todas las acciones de una sesión del asistente) en una operación atómica:
   * comprueba solo el último `afterHash` de cada fichero y recuerdo, valida el estado final (sin falsos
   * conflictos por estados intermedios) y restaura el estado previo al trabajo de una sola vez.
   */
  undoSession(sessionId: string): Promise<UndoRecord[]> {
    return this.j.vault.exclusive(async () => {
      const recs = (await this.all()).filter((r) => r.sessionId === sessionId && !r.undone).sort((a, b) => b.id.localeCompare(a.id));
      if (!recs.length) throw new VaultError("not-found", "No hay nada que deshacer de ese trabajo");

      const latestFiles = new Map<string, string | null>();
      const finalFiles = new Map<string, string | null>();
      const series = new Map<string, UndoFile>();
      const latestMems = new Map<string, string | null>();
      const finalMems = new Map<string, MemoryUndoSnapshot | null>();
      for (const r of recs) {
        for (const f of r.files) {
          if (!latestFiles.has(f.path)) latestFiles.set(f.path, f.afterHash);
          finalFiles.set(f.path, f.beforeText);
          if (f.repeat) series.set(f.path, f);
        }
        for (const m of r.memories ?? []) {
          if (!latestMems.has(m.id)) latestMems.set(m.id, m.afterHash);
          finalMems.set(m.id, m.before);
        }
      }

      if (latestMems.size && !this.j.memory.isAvailable()) {
        throw new VaultError("conflict", this.j.memory.unavailableReason ?? "La memoria de Kio no está disponible ahora mismo");
      }

      const warnings: string[] = [];
      for (const [p, f] of series) {
        const kept = await this.changedByYou({ ...f, beforeText: finalFiles.get(p) ?? null, afterHash: latestFiles.get(p) ?? null });
        if (kept === null) continue;
        latestFiles.delete(p);
        finalFiles.delete(p);
        if (kept) warnings.push(kept);
      }

      for (const [p, afterHash] of latestFiles) {
        const now = this.j.vault.existsExact(p) ? (await this.j.vault.read(p)).hash : null;
        if (now !== afterHash) throw new VaultError("conflict", `«${p}» cambió después del trabajo: no se deshace para no pisar tus cambios`);
      }
      for (const [id, afterHash] of latestMems) {
        const cur = this.j.memory.getById(id);
        if (memoryStateHash(cur) !== afterHash) {
          throw new VaultError("conflict", "La memoria de Kio cambió después del trabajo: no se deshace para no pisar tus cambios");
        }
      }

      this.assertFinalMemoryState(finalMems);

      const fileSnapshots = [...finalFiles.entries()].map(([path, text]) => ({ path, text }));
      const memRestores = [...finalMems.entries()].map(([id, before]) => ({ id, before }));
      const memExpected = [...latestMems.entries()].map(([id, afterHash]) => ({ id, afterHash }));

      await this.applyAtomic(fileSnapshots, memRestores, memExpected);
      for (const [p, f] of series) if (f.uid && finalFiles.has(p)) await this.j.series.reverted(f.uid, p, finalFiles.get(p)!);

      const nowIso = new Date().toISOString();
      for (const r of recs) {
        r.undone = nowIso;
        await this.j.vault.writeInternal(`undo/${r.id}.json`, JSON.stringify(r, null, 2) + "\n");
        await this.j.log.record("ai.undo", null, {
          id: r.id,
          tool: r.tool,
          summary: undoLogSummary(r),
          files: r.files.map((f) => f.path),
          ...(r.memories?.length ? { memories: r.memories.map((m) => m.id) } : {}),
        });
      }
      if (warnings.length) recs[0].warnings = warnings;
      return recs;
    });
  }

  /**
   * Una repetición que ya no está como la dejó la acción: null = sigue igual y se revierte; texto = aviso de que se conserva;
   * "" = la quitaste tú y no hay nada que hacer.
   */
  private async changedByYou(f: UndoFile): Promise<string | null> {
    const exists = this.j.vault.existsExact(f.path);
    const now = exists ? (await this.j.vault.read(f.path)).hash : null;
    const linked = f.beforeText === null && exists && this.j.index.backlinks(f.path).length > 0;
    if (now === f.afterHash && !linked) return null;
    return exists || (f.uid && this.j.index.pathsByUid(f.uid).length) ? KEPT : "";
  }

  private assertFinalMemoryState(finalMems: Map<string, MemoryUndoSnapshot | null>): void {
    if (!finalMems.size) return;
    const live = this.j.memory.allLive().filter((r) => !finalMems.has(r.id));
    const finalNorms = new Set(live.map((r) => r.norm));
    const essentials: { text: string; section: MemorySection }[] = live
      .filter((r) => r.essential)
      .map((r) => ({ text: r.text, section: r.section }));

    for (const b of finalMems.values()) {
      if (!b) continue;
      const n = normMemory(b.text);
      if (finalNorms.has(n)) {
        throw new VaultError("conflict", `Ya existe otro recuerdo igual a «${b.text}»: no se deshace para no pisar tus cambios`);
      }
      finalNorms.add(n);
      if (b.essential) essentials.push({ text: b.text, section: b.section });
    }
    const err = this.j.memory.checkEssentials(essentials);
    if (err) throw new VaultError("conflict", `${err} No se deshace para no romper el límite.`);
  }

  private async applyAtomic(
    fileSnapshots: { path: string; text: string | null }[],
    memRestores: { id: string; before: MemoryUndoSnapshot | null }[],
    memExpected: { id: string; afterHash: string | null }[],
  ): Promise<void> {
    const preUndoFiles: { path: string; text: string | null }[] = [];
    if (fileSnapshots.length) {
      if (memRestores.length) {
        for (const f of fileSnapshots) {
          preUndoFiles.push({ path: f.path, text: this.j.vault.existsExact(f.path) ? (await this.j.vault.read(f.path)).text : null });
        }
      }
      await this.j.restoreSnapshot(fileSnapshots);
    }

    if (memRestores.length) {
      try {
        this.j.memory.restore(memRestores, memExpected);
      } catch (e) {
        if (preUndoFiles.length) await this.j.restoreSnapshot(preUndoFiles).catch(() => undefined);
        if (e instanceof MemoryError && e.code === "conflict") {
          throw new VaultError("conflict", e.message);
        }
        throw e;
      }
      this.j.vault.outsideTurn(() => { this.j.bus.emit("change", { kind: "assistant.memory" }); });
    }
  }

  private async all(): Promise<UndoRecord[]> {
    const out: UndoRecord[] = [];
    for (const f of await this.j.vault.listInternal("undo")) {
      if (!f.endsWith(".json")) continue;
      try { out.push(JSON.parse((await this.j.vault.readInternal(`undo/${f}`)) ?? "") as UndoRecord); } catch { /* ilegible: se ignora */ }
    }
    return out;
  }

  undo(id: string): Promise<UndoRecord> {
    return this.j.vault.exclusive(async () => {
      const text = /^[0-9A-Z]{26}$/.test(id) ? await this.j.vault.readInternal(`undo/${id}.json`) : null;
      if (!text) throw new VaultError("not-found", "Acción no encontrada");
      const rec = JSON.parse(text) as UndoRecord;
      if (rec.undone) throw new VaultError("invalid", "Esa acción ya está deshecha");

      const files: UndoFile[] = [], warnings: string[] = [];
      for (const f of rec.files) {
        const kept = f.repeat ? await this.changedByYou(f) : null;
        if (kept === null) files.push(f);
        else if (kept) warnings.push(kept);
      }
      for (const f of files) {
        const now = this.j.vault.existsExact(f.path) ? (await this.j.vault.read(f.path)).hash : null;
        if (now !== f.afterHash) throw new VaultError("conflict", `«${f.path}» cambió después de la acción: no se deshace para no pisar tus cambios`);
      }

      const mems = rec.memories ?? [];
      if (mems.length && !this.j.memory.isAvailable()) {
        throw new VaultError("conflict", this.j.memory.unavailableReason ?? "La memoria de Kio no está disponible ahora mismo");
      }
      for (const m of mems) {
        const cur = this.j.memory.getById(m.id);
        if (memoryStateHash(cur) !== m.afterHash) {
          throw new VaultError("conflict", "Ese recuerdo cambió después de la acción: no se deshace para no pisar tus cambios");
        }
      }
      this.assertFinalMemoryState(new Map(mems.map((m) => [m.id, m.before])));

      await this.applyAtomic(
        files.map((f) => ({ path: f.path, text: f.beforeText })),
        mems.map((m) => ({ id: m.id, before: m.before })),
        mems.map((m) => ({ id: m.id, afterHash: m.afterHash })),
      );
      for (const f of files) if (f.repeat && f.uid) await this.j.series.reverted(f.uid, f.path, f.beforeText);

      rec.undone = new Date().toISOString();
      await this.j.vault.writeInternal(`undo/${rec.id}.json`, JSON.stringify(rec, null, 2) + "\n");
      await this.j.log.record("ai.undo", null, {
        id: rec.id,
        tool: rec.tool,
        summary: undoLogSummary(rec),
        files: rec.files.map((f) => f.path),
        ...(mems.length ? { memories: mems.map((m) => m.id) } : {}),
      });
      return warnings.length ? { ...rec, warnings } : rec;
    });
  }
}

/** Evita guardar el contenido de recuerdos en el registro de actividad (texto plano accesible vía `recent_activity`). */
function undoLogSummary(r: UndoRecord): string {
  if (!r.memories?.length) return r.summary;
  const memLabel = r.tool === "forget" || r.tool === "memory.forget" ? "Olvidar recuerdo" : "Cambio en memoria";
  if (!r.files.length) return memLabel;
  const filesLabel = r.files.length === 1 ? r.files[0].path : `${r.files.length} archivos`;
  return `${filesLabel} (${memLabel})`;
}
