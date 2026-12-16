// Qué enlaces de una nota puede abrir Kio. Los de tus notas, sí; los que haya podido componer él (con texto de otras
// notas dentro, por ejemplo), no. Por eso se apunta cada nota que escribe y qué enlaces eran legítimos en ese momento.
import type { Vault } from "../core/vault.ts";
import { urlKey, urlsIn } from "./web.ts";

const FILE = "kio-links.json";
/** Igual que en el disco del Mac: «Notas/X.md» y «notas/x.md» son la misma nota. */
const keyOf = (p: string): string => p.normalize("NFC").toLowerCase();

export class LinkLedger {
  private vault: Vault;
  private notes: Map<string, string[]> | null = null;
  /** Registro ilegible: ante la duda, ninguna nota da enlaces. */
  private broken = false;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(vault: Vault) { this.vault = vault; }

  private async load(): Promise<Map<string, string[]>> {
    if (this.notes) return this.notes;
    const out = new Map<string, string[]>();
    try {
      const text = await this.vault.readInternal(FILE);
      if (text !== null) {
        const v = JSON.parse(text) as { notes?: unknown };
        if (!v.notes || typeof v.notes !== "object") throw new Error("formato");
        for (const [k, urls] of Object.entries(v.notes)) out.set(k, Array.isArray(urls) ? urls.filter((u) => typeof u === "string") : []);
      }
    } catch { this.broken = true; }
    return (this.notes = out);
  }

  /** Enlaces de esta nota que Kio puede abrir. `Kio/` (memoria y diario) la escribe siempre él. */
  async linksIn(path: string, text: string): Promise<string[]> {
    await this.queue;
    const notes = await this.load();
    if (this.broken) return [];
    const k = keyOf(path), found = urlsIn(text), ok = notes.get(k);
    if (ok) { const set = new Set(ok); return found.filter((u) => set.has(u)); }
    return k.startsWith("kio/") ? [] : found;
  }

  /**
   * Antes de que Kio escriba (o proponga escribir) en estas notas: siguen valiendo los enlaces que ya tenían y los del texto
   * nuevo que la consulta ya conocía. Lo demás queda fuera para siempre, aunque la nota se relea otro día.
   */
  async written(paths: string[], args: unknown, seen: ReadonlySet<string>): Promise<void> {
    if (!paths.length) return;
    const keep = new Set(urlsIn(flatText(args)).filter((u) => seen.has(u)));
    for (const p of new Set(paths)) if (this.vault.exists(p)) for (const u of await this.linksIn(p, (await this.vault.read(p)).text)) keep.add(u);
    const run = this.queue.then(async () => {
      const notes = await this.load();
      if (this.broken) return;
      let changed = false;
      for (const k of new Set(paths.map(keyOf))) {
        const next = [...new Set([...(notes.get(k) ?? []), ...keep])].slice(-300);
        if (notes.has(k) && next.length === notes.get(k)!.length && next.every((u, i) => u === notes.get(k)![i])) continue;
        notes.set(k, next);
        changed = true;
      }
      if (changed) await this.vault.writeInternal(FILE, JSON.stringify({ notes: Object.fromEntries(notes) }) + "\n");
    });
    this.queue = run.catch(() => undefined);
    await run;
  }
}

/** Todos los textos de unos argumentos, separados: sin los escapes de JSON, que se comerían el final de una dirección. */
function flatText(v: unknown): string {
  if (typeof v === "string") return v;
  if (v && typeof v === "object") return Object.values(v).map(flatText).join("\n");
  return "";
}

/** De un texto que escribe Kio, solo las direcciones que ya conocía. */
export const knownLinks = (text: string, seen: ReadonlySet<string>): string[] => urlsIn(text).filter((u) => seen.has(urlKey(u) ?? ""));
