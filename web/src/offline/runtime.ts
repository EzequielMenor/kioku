// Pegamento de la capa offline del móvil: abre el almacén local, sincroniza la réplica, envía la cola de
// capturas y expone el estado a la interfaz. La lógica con reglas propias vive en replica/queue/capture.
import { useEffect, useState } from "preact/hooks";
import { ApiError, UNAUTHORIZED_EVENT, api, onChange, setOfflineReader } from "../api.ts";
import { isMobile } from "../role.ts";
import type { ResumeCard } from "../types.ts";
import { isNetworkError, isRetryable, postCapture, submitCapture, type CaptureOptions } from "./capture.ts";
import { openIdbStore } from "./idb-store.ts";
import { CaptureQueue, SendError, backoffMs } from "./queue.ts";
import { makeOfflineReader } from "./reader.ts";
import { syncReplica } from "./replica.ts";
import { MemoryStore, type Draft, type QueuedCapture, type Store, type StoredMutation, type TaskStatus } from "./store.ts";
import { MutationQueue, type MutationInput } from "./mutations.ts";
import { loadMarkdown, materializeTask, requireDurable, sendMobileOperation } from "./mobile-editing.ts";
import type { NoteInfo } from "../types.ts";

export interface OfflineState { online: boolean; pending: number; failed: number; mutations: number; durable: boolean; lastSync: number | null; syncing: boolean }

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;

/** «ahora», «hace 5 min», «hace 2 h», «hace 3 d». Un instante futuro (reloj desajustado) se lee «ahora». */
export function formatAgo(from: number, now: number): string {
  const d = now - from;
  if (d < MIN) return "ahora";
  if (d < HOUR) return `hace ${Math.floor(d / MIN)} min`;
  if (d < DAY) return `hace ${Math.floor(d / HOUR)} h`;
  return `hace ${Math.floor(d / DAY)} d`;
}

// ───────────── estado observable ─────────────

let state: OfflineState = { online: typeof navigator === "undefined" || navigator.onLine !== false, pending: 0, failed: 0, mutations: 0, durable: false, lastSync: null, syncing: false };
const listeners = new Set<() => void>();
function set(patch: Partial<OfflineState>): void {
  state = { ...state, ...patch };
  for (const f of listeners) f();
}

export function useOffline(): OfflineState {
  const [, tick] = useState(0);
  useEffect(() => {
    const f = () => tick((n) => n + 1);
    listeners.add(f);
    return () => { listeners.delete(f); };
  }, []);
  return state;
}

// ───────────── almacén y cola ─────────────

interface Ready { store: Store; queue: CaptureQueue; mutations: MutationQueue; durable: boolean }
let ready: Promise<Ready> | null = null;

/** Abre IndexedDB una sola vez; si el navegador no la ofrece (modo privado…) se trabaja en memoria. */
function ensure(): Promise<Ready> {
  ready ??= (async () => {
    let durable = true;
    const store = await openIdbStore().catch(() => { durable = false; return new MemoryStore(); });
    set({ durable });
    return { store, queue: new CaptureQueue(store), mutations: new MutationQueue(store), durable };
  })();
  return ready;
}

async function refresh(): Promise<void> {
  const { store, queue, mutations } = await ensure();
  const list = await queue.list();
  const operations = await mutations.list();
  set({
    pending: list.filter((c) => c.state === "pending").length,
    failed: list.filter((c) => c.state === "failed").length,
    mutations: operations.filter((o) => o.state !== "applied").length,
    lastSync: (await store.getMeta<number>("lastSync")) ?? null,
  });
}

export async function loadQueue(): Promise<QueuedCapture[]> { return (await ensure()).queue.list(); }
export async function retryCapture(opId: string): Promise<void> { await (await ensure()).queue.retry(opId); await refresh(); void flushQueue(); }
export async function discardCapture(opId: string): Promise<void> { await (await ensure()).queue.discard(opId); await refresh(); }

// Serializa las escrituras del editor por ruta, incluso al cambiar de pantalla.
const pathWrites = new Map<string, Promise<unknown>>();
function serial<T>(path: string, fn: () => Promise<T>): Promise<T> {
  const previous = pathWrites.get(path) ?? Promise.resolve();
  const next = previous.catch(() => {}).then(fn);
  pathWrites.set(path, next);
  void next.finally(() => { if (pathWrites.get(path) === next) pathWrites.delete(path); }).catch(() => {});
  return next;
}
export async function readDraft(path: string): Promise<Draft | undefined> { await pathWrites.get(path)?.catch(() => {}); return (await ensure()).mutations.draft(path); }
export function persistDraft(path: string, text: string, baseHash: string): Promise<void> {
  return serial(path, async () => { const r = await ensure(); requireDurable(r.durable); await r.store.putDraft({ path, text, baseHash, updatedAt: Date.now() }); });
}
export function submitMutation(input: MutationInput): Promise<void> {
  return serial(input.path, async () => { const r = await ensure(); requireDurable(r.durable); await r.mutations.add(input); await refresh(); void flushMutations(); });
}
/** Borra una nota desde el móvil: entra en la cola offline y se envía como operación idempotente. */
export function deleteNote(path: string, knownHash?: string): Promise<void> {
  return serial(path, async () => {
    const r = await ensure(); requireDurable(r.durable);
    const draft = await r.mutations.draft(path);
    let baseHash = knownHash ?? draft?.baseHash;
    if (!baseHash) baseHash = (await r.store.getNote(path))?.hash;
    if (!baseHash) {
      const fresh = await api<NoteInfo>("GET", `/api/note?path=${encodeURIComponent(path)}`);
      baseHash = fresh.hash;
    }
    await r.mutations.add({ kind: "delete", path, baseHash });
    await refresh(); void flushMutations();
  }).then(() => undefined);
}
export async function loadMutations(): Promise<StoredMutation[]> { return (await ensure()).mutations.list(); }
export async function retryMutation(id: string): Promise<void> { await (await ensure()).mutations.retry(id); await refresh(); void flushMutations(); }
export function resetMutationPath(path: string): Promise<void> {
  return serial(path, async () => { await (await ensure()).mutations.resetPath(path); await refresh(); });
}
export async function setTaskStatus(path: string, status: TaskStatus, snapshot?: { text: string; baseHash: string }): Promise<unknown> {
  if (!isMobile()) return api("POST", "/api/task/status", { path, status });
  return serial(path, async () => {
    const r = await ensure(); requireDurable(r.durable);
    const draft = await r.mutations.draft(path);
    const note = snapshot ?? draft ?? await api<NoteInfo>("GET", `/api/note?path=${encodeURIComponent(path)}`).then(n => ({ text: n.text, baseHash: n.hash }));
    await r.mutations.add({ kind: "task", path, text: await materializeTask(note!.text, path, status), baseHash: note!.baseHash, status });
    await refresh(); void flushMutations();
  });
}
let mutationAttempt = 0, mutationTimer = 0;
async function flushMutations(): Promise<{ stopped: boolean; operations: StoredMutation[] }> {
  const r = await ensure();
  clearTimeout(mutationTimer);
  const result = await r.mutations.flush(sendMobileOperation);
  const operations = await r.mutations.list();
  const deleted = [...new Set(operations.filter(o => o.state === "applied" && o.body.kind === "delete").map(o => o.body.path))];
  if (deleted.length) {
    await r.store.deleteNotes(deleted);
    for (const path of deleted) await r.store.deleteDraft(path).catch(() => undefined);
  }
  window.dispatchEvent(new CustomEvent("kioku:mutations", { detail: operations }));
  await refresh();
  if (result.stopped) mutationTimer = window.setTimeout(() => void flushMutations(), backoffMs(mutationAttempt++));
  else mutationAttempt = 0;
  return { stopped: result.stopped, operations };
}

/** Intenta vaciar la cola de ediciones y devuelve las operaciones de una nota: si ya están aplicadas se puede nombrar. */
export async function flushEditsFor(path: string): Promise<StoredMutation[]> {
  let r = await flushMutations();
  // Otra cola ya podía estar enviando sin la última edición: si no se paró por falta de red, se reintenta una vez.
  if (!r.stopped && r.operations.some((o) => o.body.path === path && o.state === "pending")) r = await flushMutations();
  return r.operations.filter((o) => o.body.path === path);
}

let attempt = 0;
let retryTimer = 0;
const scheduleRetry = () => { clearTimeout(retryTimer); retryTimer = window.setTimeout(() => void flushQueue(), backoffMs(attempt++)); };

/** Envía las capturas pendientes por orden; si el envío se corta, vuelve a intentarlo con espera creciente. */
async function flushQueue(): Promise<void> {
  const { queue } = await ensure();
  clearTimeout(retryTimer);
  const r = await queue.flush(async (c) => {
    try { await postCapture(c.text, c.opId, c.natural); set({ online: true }); }
    catch (e) {
      if (isNetworkError(e)) set({ online: false });
      throw new SendError(e instanceof Error ? e.message : String(e), isRetryable(e));
    }
  });
  await refresh();
  if (r.stopped) scheduleRetry(); else attempt = 0;
}

/** Captura desde el móvil: se envía con su `opId`; sin red o con el servidor ocupado queda en la cola. */
export async function submit(text: string, options: CaptureOptions = { natural: true }) {
  const { queue, durable } = await ensure();
  const r = await submitCapture({ post: postCapture, queue, newId: () => crypto.randomUUID() }, text, options);
  if (r.sent) set({ online: true }); else scheduleRetry();
  await refresh();
  return { ...r, durable };
}

// ───────────── sincronización ─────────────

const WARM = ["/api/focus", "/api/today", "/api/tasks", "/api/projects", "/api/inbox", "/api/notes", "/api/graph?max=400"];

/** En la primera visita el worker se activa después de cargar la página: hasta que la controla no guarda nada. */
async function swControlsPage(): Promise<void> {
  const container = navigator.serviceWorker;
  if (!container) return;
  await container.ready.catch(() => undefined);
  if (container.controller) return;
  await new Promise<void>((done) => {
    const timer = window.setTimeout(done, 3000);
    container.addEventListener("controllerchange", () => { clearTimeout(timer); done(); }, { once: true });
  });
}

/** Recorre las pantallas principales para que el service worker tenga su última respuesta guardada. */
async function warm(): Promise<void> {
  await swControlsPage(); // la primera vez, esperar a que el service worker pueda guardarlas
  const ok = (p: string) => api<unknown>("GET", p).catch(() => undefined);
  const results = await Promise.all(WARM.map(ok));
  const projects = results[WARM.indexOf("/api/projects")] as ResumeCard[] | undefined;
  await Promise.all((projects ?? []).map((c) => ok(`/api/project?path=${encodeURIComponent(c.project.path)}`)));
}

export async function syncNow(): Promise<void> {
  if (state.syncing) return;
  const { store } = await ensure();
  set({ syncing: true });
  try {
    await flushMutations();
    const r = await syncReplica(store, (p) => api("GET", p));
    set({ lastSync: r.at, online: true });
    // Si algo dejó de estar visible (borrado o hecho privado), las lecturas guardadas podrían seguir mostrándolo.
    if (r.removed) await caches.delete("kioku-api").catch(() => false);
    await warm();
  } catch (e) {
    if (isNetworkError(e)) set({ online: false });
  } finally {
    set({ syncing: false });
  }
}

const cycle = async () => { await flushQueue(); await syncNow(); };

/** Vacía la réplica y las lecturas guardadas (clave revocada o inválida). Las capturas aún sin enviar se conservan. */
export async function wipeOffline(): Promise<void> {
  clearTimeout(retryTimer);
  clearTimeout(mutationTimer);
  await caches.delete("kioku-api").catch(() => false);
  if (!ready && !isMobile()) return;
  const { store } = await ensure();
  await store.clearReplica();
  await refresh();
}

let started = false;

/** Solo en el móvil: service worker, almacenamiento persistente, lector offline y ciclos de envío y sincronización. */
export function startOffline(): void {
  if (started || !isMobile()) return;
  started = true;
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(() => {});
  void navigator.storage?.persist?.().catch(() => {});
  // El worker sirve la copia cuando no hay servidor y la página no ve el fallo: él nos avisa (ver sw.ts).
  navigator.serviceWorker?.addEventListener("message", (e: MessageEvent) => {
    if (e.data?.kioku === "net") set({ online: !!e.data.online });
  });
  navigator.serviceWorker?.startMessages?.();
  void ensure().then(async ({ store }) => {
    setOfflineReader(makeOfflineReader(store));
    await refresh();
    addEventListener("online", () => { set({ online: true }); void cycle(); });
    addEventListener("offline", () => set({ online: false }));
    let timer = 0;
    onChange(() => { clearTimeout(timer); timer = window.setTimeout(() => void syncNow(), 2000); });
    window.setTimeout(() => void loadMarkdown().catch(() => undefined), 3000); // después de la primera pantalla
    await cycle();
  });
}
