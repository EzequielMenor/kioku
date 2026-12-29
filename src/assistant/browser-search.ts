// Búsquedas con el navegador de la app del Mac: el daemon no sabe pintar páginas y los buscadores no responden bien a un
// programa sin navegador. La app pide trabajo (petición larga), busca en una vista web oculta y devuelve lo que encontró.
// Las palabras buscadas solo viajan por esa petición, nunca por el flujo de eventos que ven otros clientes.
import { randomUUID } from "node:crypto";

export interface BrowserHit { title?: unknown; url?: unknown; snippet?: unknown }
export interface BrowserResult { engine: string; hits: BrowserHit[] }
interface Job { id: string; query: string; settle(r: BrowserResult | null): void }

const ENGINES = new Set(["DuckDuckGo", "Bing"]);

export class BrowserSearch {
  private waiting: ((job: Job | null) => void)[] = [];
  private queue: Job[] = [];
  private active = new Map<string, Job>();
  /** Última vez que se despidió a la app sin trabajo: vuelve a preguntar enseguida. */
  private released = 0;
  private o: { waitMs: number; jobMs: number };

  constructor(o: { waitMs?: number; jobMs?: number } = {}) { this.o = { waitMs: o.waitMs ?? 25_000, jobMs: o.jobMs ?? 20_000 }; }

  /** Hay una app esperando trabajo o haciéndolo. */
  ready(): boolean { return this.waiting.length > 0 || this.active.size > 0 || Date.now() - this.released < 2000; }

  search(query: string, signal?: AbortSignal): Promise<BrowserResult> {
    return new Promise((resolve, reject) => {
      const id = randomUUID();
      const end = (r: BrowserResult | null) => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", cancel);
        this.active.delete(id);
        this.queue = this.queue.filter((j) => j.id !== id);
        if (r?.hits.length) resolve(r); else reject(new Error("el navegador no ha encontrado resultados"));
      };
      const cancel = () => end(null);
      const timer = setTimeout(cancel, this.o.jobMs);
      const job: Job = { id, query, settle: end };
      if (signal?.aborted) return cancel();
      signal?.addEventListener("abort", cancel, { once: true });
      const worker = this.waiting.shift();
      if (worker) { this.active.set(id, job); worker(job); } else this.queue.push(job);
    });
  }

  /** La app espera aquí hasta que haya algo que buscar (o `null`, y vuelve a preguntar). */
  next(signal: AbortSignal): Promise<{ id: string; query: string } | null> {
    this.released = 0;
    const queued = this.queue.shift();
    if (queued) { this.active.set(queued.id, queued); return Promise.resolve({ id: queued.id, query: queued.query }); }
    return new Promise((resolve) => {
      const take = (job: Job | null) => {
        clearTimeout(timer);
        signal.removeEventListener("abort", leave);
        this.waiting = this.waiting.filter((w) => w !== take);
        resolve(job && { id: job.id, query: job.query });
      };
      const leave = () => take(null);
      const timer = setTimeout(() => { this.released = Date.now(); leave(); }, this.o.waitMs);
      if (signal.aborted) return leave();
      signal.addEventListener("abort", leave, { once: true });
      this.waiting.push(take);
    });
  }

  /** Resultado de una búsqueda; una que ya no se espera se ignora. */
  finish(raw: unknown): void {
    const r = raw as { id?: unknown; engine?: unknown; hits?: unknown } | null;
    if (!r || typeof r !== "object" || typeof r.id !== "string") return;
    const job = this.active.get(r.id);
    if (!job) return;
    const ok = typeof r.engine === "string" && ENGINES.has(r.engine) && Array.isArray(r.hits);
    job.settle(ok ? { engine: r.engine as string, hits: (r.hits as unknown[]).filter((h): h is BrowserHit => !!h && typeof h === "object").slice(0, 20) } : null);
  }
}
