import { SendError } from "./queue.ts";
import { reconcileTaskAcknowledgement, taskStatusFromText } from "./mobile-editing.ts";
import type { Draft, MutationBody, MutationResult, Store, StoredMutation } from "./store.ts";
export type { Draft, MutationBody, MutationResult, StoredMutation, TaskStatus } from "./store.ts";
export type MutationInput = MutationBody extends infer B ? B extends MutationBody ? Omit<B, "opId"> : never : never;
export type MutationTransport = (body: MutationBody) => Promise<MutationResult>;
export interface FlushResult { sent: number; conflicts: number; failed: number; stopped: boolean }

/** Durable snapshots. The transport maps HTTP 409 mobile-conflict to a conflict result. */
export class MutationQueue {
  private flushing: Promise<FlushResult> | null = null;
  private adding: Promise<void> = Promise.resolve();
  private store: Store;
  private newId: () => string;
  private statusOf: (text: string, path: string) => Promise<unknown>;
  constructor(store: Store, newId: () => string = () => crypto.randomUUID(), statusOf: (text: string, path: string) => Promise<unknown> = taskStatusFromText) {
    this.store = store; this.newId = newId; this.statusOf = statusOf;
  }

  add(input: MutationInput, opId = this.newId()): Promise<StoredMutation> {
    const work = this.adding.then(async () => {
      const all = await this.store.mutations();
      if (all.some(o => o.body.opId === opId)) throw new Error("duplicate operation id");
      const previous = all.filter(o => o.body.path === input.path).at(-1);
      const createdAt = Math.max(Date.now(), ...all.map(o => o.createdAt + 1));
      const body = { ...input, opId } as MutationBody;
      // A snapshot can have been captured before an acknowledgement but added afterwards.
      // Only follow the current chain, never unrelated historical operations; a deletion is terminal.
      let linked = !!previous && previous.state !== "applied" && previous.body.kind !== "delete";
      let ancestor = previous;
      const seen = new Set<string>();
      while (!linked && ancestor && !seen.has(ancestor.body.opId) && ancestor.body.kind !== "delete") {
        seen.add(ancestor.body.opId);
        linked = input.baseHash === ancestor.body.baseHash || input.baseHash === ancestor.result?.hash;
        ancestor = ancestor.predecessor ? all.find(o => o.body.opId === ancestor!.predecessor) : undefined;
      }
      const op: StoredMutation = { body, createdAt, predecessor: linked ? previous?.body.opId : undefined, attempted: false, state: "pending" };
      if (body.kind === "delete") await this.store.putMutation(op);
      else await this.store.putMutationWithDraft(op, { path: input.path, text: body.text, baseHash: input.baseHash, updatedAt: createdAt });
      return op;
    });
    this.adding = work.then(() => {}, () => {});
    return work;
  }

  list(): Promise<StoredMutation[]> { return this.store.mutations(); }
  draft(path: string): Promise<Draft | undefined> { return this.store.getDraft(path); }
  async overlay(path: string): Promise<Draft | undefined> { return this.draft(path); }
  flush(send: MutationTransport): Promise<FlushResult> {
    if (!this.flushing) this.flushing = this.run(send).finally(() => { this.flushing = null; });
    return this.flushing;
  }

  private async run(send: MutationTransport): Promise<FlushResult> {
    await this.adding;
    const ids = (await this.store.mutations()).map(o => o.body.opId);
    let sent = 0, conflicts = 0, failed = 0;
    for (const id of ids) {
      const all = await this.store.mutations();
      let op = all.find(o => o.body.opId === id);
      if (!op || op.state !== "pending") continue;
      const previousText = op.body.kind === "delete" ? "" : op.body.text;
      if (op.predecessor) {
        const prior = all.find(o => o.body.opId === op!.predecessor);
        if (!prior || prior.state !== "applied" || !prior.result) continue;
        if (!op.attempted) {
          if (op.body.kind === "delete") op = { ...op, body: { ...op.body, baseHash: prior.result.hash } };
          else {
            let text = op.body.text;
            try {
              const status = prior.body.kind === "task"
                ? prior.body.status
                : prior.result.text ? await this.statusOf(prior.result.text, prior.body.path) : undefined;
              if (status === "done" && prior.result.text) text = await reconcileTaskAcknowledgement(op.body.text, prior.result.text, "done");
            } catch (e) {
              // Falta el fragmento que lee el YAML: la edición sigue pendiente y se reintenta, como sin red.
              if (e instanceof SendError && e.retryable) return { sent, conflicts, failed, stopped: true };
              throw e;
            }
            op = { ...op, body: { ...op.body, text, baseHash: prior.result.hash } };
          }
        }
      }
      if (!op.attempted) {
        op = { ...op, attempted: true };
        if (op.body.kind === "delete") await this.store.putMutation(op);
        else await this.store.prepareMutation(op, previousText);
      }
      let result: MutationResult;
      try { result = await send(structuredClone(op.body)); }
      catch (e) {
        if (e instanceof SendError && !e.retryable) {
          await this.store.putMutation({ ...op, state: "failed", error: e.message });
          failed++; continue;
        }
        return { sent, conflicts, failed, stopped: true };
      }
      await this.store.acknowledgeMutation({ ...op, state: result.outcome, result });
      if (result.outcome === "applied") sent++; else conflicts++;
    }
    return { sent, conflicts, failed, stopped: false };
  }

  async resetPath(path: string): Promise<void> {
    if (this.flushing) throw new Error("No se puede restablecer durante el envío");
    const work = this.adding.then(() => this.store.clearLocalPath(path));
    this.adding = work.then(() => {}, () => {});
    await work;
  }

  async retry(opId: string): Promise<void> {
    const op = (await this.list()).find(o => o.body.opId === opId);
    if (!op || op.state !== "failed") return;
    const { error: _error, ...rest } = op;
    await this.store.putMutation({ ...rest, state: "pending" });
  }
  async discard(opId: string): Promise<void> {
    if (this.flushing) throw new Error("cannot discard during flush");
    await this.adding;
    const all = await this.list();
    if (all.some(o => o.predecessor === opId)) throw new Error("operation has dependents");
    await this.store.deleteMutation(opId);
  }
}
