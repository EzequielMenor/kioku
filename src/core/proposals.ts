// Propuestas: la ÚNICA vía por la que IA o automatizaciones modifican el vault.
// Cada operación lleva el hash "before": si el archivo cambió, la propuesta se aborta entera.
import type { Vault } from "./vault.ts";
import { ulid } from "./ids.ts";
import { setFrontmatter } from "./markdown.ts";

export type Op =
  | { op: "create"; path: string; text: string }
  | { op: "update"; path: string; before: string; text: string }
  | { op: "setProp"; path: string; before: string; props: Record<string, unknown> }
  | { op: "move"; from: string; to: string; before: string }
  | { op: "trash"; path: string; before: string };

export type ProposalStatus = "pending" | "applied" | "rejected" | "failed";

export interface Proposal {
  id: string;
  createdAt: string;
  source: string; // "rules" | "llm:<modelo>" | …
  status: ProposalStatus;
  title: string;
  rationale: string;
  /** Clave de deduplicación (p. ej. "triage:Bandeja/x.md"). */
  key?: string;
  /** Conversación en la que nació un borrador pendiente de confirmación (solo borradores del asistente). */
  conversation?: string;
  /** Resúmenes de las acciones preparadas en el borrador, en orden. */
  summaries?: string[];
  /** Turno del móvil con el que se confirmó la propuesta (idempotencia). */
  confirmedTurn?: string;
  ops: Op[];
  resolvedAt?: string;
  error?: string;
}

export type ProposalDraft = Omit<Proposal, "id" | "createdAt" | "status">;

/** Cómo quedarían las notas con estas operaciones. Las movidas o borradas quedan fuera: sobre ellas no se acumula. */
export async function pendingTexts(ops: Op[], read: (path: string) => Promise<string>): Promise<Map<string, string>> {
  const texts = new Map<string, string>();
  for (const op of ops) {
    if (op.op === "create" || op.op === "update") texts.set(op.path, op.text);
    else if (op.op === "setProp") {
      const base = texts.get(op.path) ?? await read(op.path).catch(() => null); // si ya no está, lo dirá la comprobación al aplicar
      if (base !== null) texts.set(op.path, setFrontmatter(base, op.props));
    }
    else texts.delete(op.op === "move" ? op.from : op.path);
  }
  return texts;
}

/**
 * Añade operaciones a un borrador. Un `update` calculado sobre lo pendiente ya incluye lo anterior de esa nota: lo sustituye
 * y conserva el primer hash, para que un cambio hecho por fuera siga abortando el lote.
 */
export function mergeOps(current: Op[], added: Op[]): Op[] {
  let out = [...current];
  for (const op of added) {
    if (op.op !== "update") {
      if (!out.some((o) => JSON.stringify(o) === JSON.stringify(op))) out.push(op);
      continue;
    }
    const same = out.filter((o) => (o.op === "move" ? o.from === op.path || o.to === op.path : o.path === op.path));
    const first = same[0];
    if (!first || first.op === "move" || same.some((o) => o.op === "move" || o.op === "trash")) { out.push(op); continue; }
    const merged: Op = first.op === "create" ? { ...first, text: op.text } : { op: "update", path: op.path, before: (first as { before: string }).before, text: op.text };
    out = out.flatMap((o) => (o === first ? [merged] : same.includes(o) ? [] : [o]));
  }
  return out;
}

export class ProposalStore {
  private vault: Vault;

  constructor(vault: Vault) {
    this.vault = vault;
  }

  async create(draft: ProposalDraft, now: Date): Promise<Proposal> {
    const p: Proposal = { ...draft, id: ulid(now.getTime()), createdAt: now.toISOString(), status: "pending" };
    await this.save(p);
    return p;
  }

  async save(p: Proposal): Promise<void> {
    await this.vault.writeInternal(`proposals/${p.id}.json`, JSON.stringify(p, null, 2) + "\n");
  }

  async get(id: string): Promise<Proposal | null> {
    if (!/^[0-9A-Z]{26}$/.test(id)) return null;
    const t = await this.vault.readInternal(`proposals/${id}.json`);
    return t ? (JSON.parse(t) as Proposal) : null;
  }

  async list(status?: ProposalStatus): Promise<Proposal[]> {
    const out: Proposal[] = [];
    for (const f of await this.vault.listInternal("proposals")) {
      if (!f.endsWith(".json")) continue;
      try {
        const p = JSON.parse((await this.vault.readInternal(`proposals/${f}`)) ?? "") as Proposal;
        if (!status || p.status === status) out.push(p);
      } catch { /* archivo ilegible: se ignora */ }
    }
    return out.sort((a, b) => a.id.localeCompare(b.id));
  }
}
