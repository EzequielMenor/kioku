// Texto de los adjuntos de notas para la búsqueda: se extrae en segundo plano (PDF/OCR con el binario
// de la app de Mac, reutilizado de Kio), una vez por contenido (hash SHA-256) y sin bloquear el índice.
// Sin app/OCR disponible no falla: simplemente no hay texto del adjunto.
import { createHash } from "node:crypto";
import { appExtractor, type Extractor } from "../assistant/attachments.ts";
import { detectAttachmentType, MAX_ATTACHMENT_TEXT_CHARS, MAX_NOTE_ATTACHMENT_BYTES, type AttachmentKind } from "./attachment-links.ts";
import { attachmentKindByExtension, safeFileStat } from "./attachments.ts";
import type { Index } from "./index.ts";
import type { Vault } from "./vault.ts";

const CACHE_DIR = "attachment-texts";
const MAX_EXTRACTION_FAILURES = 3;

const cleanText = (text: string): string =>
  text.replace(/\r\n?/g, "\n").replace(/\0/g, "").trim().slice(0, MAX_ATTACHMENT_TEXT_CHARS);

export class AttachmentIndexer {
  private vault: Vault;
  private index: Index;
  private extractor: Extractor | null;
  private closed = false;
  private refreshes: Promise<void> = Promise.resolve();
  private extracting: Promise<void> = Promise.resolve();
  private queued = new Map<string, string>();
  /** Hashes ya intentados en este proceso: un fallo no se reintenta en bucle hasta el próximo arranque. */
  private attempted = new Set<string>();

  constructor(vault: Vault, index: Index, extractor?: Extractor | null) {
    this.vault = vault;
    this.index = index;
    this.extractor = extractor === undefined ? appExtractor() : extractor;
  }

  close(): void {
    this.closed = true;
  }

  /** Fase rápida y sin OCR: registra huellas, carga textos ya cacheados y encola lo que falte. */
  refresh(notes?: readonly string[]): Promise<void> {
    const run = this.refreshes.then(() => this.refreshNow(notes));
    this.refreshes = run.catch(() => undefined);
    return run;
  }

  private async refreshNow(notes?: readonly string[]): Promise<void> {
    if (this.closed) return;
    let paths: string[];
    try { paths = this.index.attachmentPathsForNotes(notes); } catch { return; }
    for (const rel of paths) {
      if (this.closed) return;
      try {
        const inferred = attachmentKindByExtension(rel);
        if (!inferred) continue;
        const st = await safeFileStat(this.vault.root, rel);
        if (this.closed) return;
        if (!st) continue;
        const meta = this.index.attachmentMeta(rel);
        if (meta && meta.hash && meta.mtime === st.mtimeMs && meta.size === st.size) {
          if (await this.loadCached(meta.hash)) continue;
          this.schedule(rel, meta.hash, meta.kind === "pdf" ? "pdf" : "image");
          continue;
        }
        const file = await this.vault.readBinary(rel, MAX_NOTE_ATTACHMENT_BYTES);
        if (this.closed) return;
        const type = detectAttachmentType(file.data);
        if (!type) continue;
        const hash = createHash("sha256").update(file.data).digest("hex");
        this.index.setAttachmentMeta(rel, hash, type.kind, file.mtimeMs, file.size);
        if (await this.loadCached(hash)) continue;
        this.schedule(rel, hash, type.kind);
      } catch { /* adjunto ilegible o desaparecido: no rompe el índice */ }
      // Poco a poco: cede el bucle entre adjuntos para no bloquear el arranque ni las peticiones.
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
  }

  /** Un adjunto recién subido: registra su huella y prepara su texto desde la caché o en segundo plano. */
  async uploaded(rel: string, hash: string, kind: AttachmentKind, mtimeMs: number, size: number): Promise<void> {
    if (this.closed) return;
    try {
      this.index.setAttachmentMeta(rel, hash, kind, mtimeMs, size);
      if (await this.loadCached(hash)) return;
      this.schedule(rel, hash, kind);
    } catch { /* sin índice disponible */ }
  }

  /** ¿Hay texto en caché para este contenido? Si existe (aunque sea vacío), lo aplica y devuelve `true`. */
  private async loadCached(hash: string): Promise<boolean> {
    if (this.closed) return false;
    if (this.index.attachmentText(hash) !== null) return true;
    const cached = await this.vault.readInternal(`${CACHE_DIR}/${hash}.txt`).catch(() => null);
    if (cached === null || this.closed) return false;
    this.index.setAttachmentText(hash, cleanText(cached));
    return true;
  }

  private async failureCount(hash: string): Promise<number> {
    const raw = await this.vault.readInternal(`${CACHE_DIR}/${hash}.fail`).catch(() => null);
    const n = raw === null ? 0 : Number.parseInt(raw, 10);
    return Number.isFinite(n) && n > 0 ? n : 0;
  }

  private schedule(path: string, hash: string, kind: "pdf" | "image"): void {
    if (this.closed || !this.extractor) return;
    if (this.index.attachmentText(hash) !== null) return;
    if (this.attempted.has(hash) || this.queued.has(hash)) return;
    this.queued.set(hash, path);
    const run = this.extracting.then(async () => {
      const queuedPath = this.queued.get(hash);
      if (queuedPath === undefined) return;
      this.queued.delete(hash);
      if (this.closed || this.attempted.has(hash)) return;
      this.attempted.add(hash);
      const existing = await this.vault.readInternal(`${CACHE_DIR}/${hash}.txt`).catch(() => null);
      if (existing !== null) {
        if (!this.closed) this.index.setAttachmentText(hash, cleanText(existing));
        return;
      }
      if (await this.failureCount(hash) >= MAX_EXTRACTION_FAILURES) return;
      let text = "";
      try {
        const abs = this.vault.abs(queuedPath);
        const r = await this.extractor!(abs, kind);
        text = cleanText(String(r.text ?? ""));
      } catch {
        // Fallo pasajero (tiempo agotado, app actualizándose): no se guarda vacío; se reintenta en otro arranque con límite.
        if (this.closed) return;
        const count = await this.failureCount(hash);
        await this.vault.writeInternal(`${CACHE_DIR}/${hash}.fail`, String(count + 1)).catch(() => undefined);
        return;
      }
      if (this.closed) return;
      try {
        await this.vault.writeInternal(`${CACHE_DIR}/${hash}.txt`, text);
        await this.vault.removeInternal(`${CACHE_DIR}/${hash}.fail`).catch(() => undefined);
        this.index.setAttachmentText(hash, text);
      } catch { /* si se cerró mientras tanto, se volverá a extraer */ }
    });
    this.extracting = run.catch(() => undefined);
  }

  /** Espera a que terminen las extracciones ya encoladas (pruebas y cierre ordenado). */
  async idle(): Promise<void> {
    for (;;) {
      const before = this.extracting;
      await this.refreshes;
      await before;
      if (this.extracting === before) return;
    }
  }
}
