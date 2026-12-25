export class ApiError extends Error {
  status: number;
  code?: string;
  constructor(status: number, message: string, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/** Se dispara cuando el daemon rechaza la petición por falta de clave (la página no se abrió con `kioku open`). */
export const UNAUTHORIZED_EVENT = "kioku:unauthorized";

type OfflineReader = (path: string) => Promise<unknown | undefined>;
let offlineReader: OfflineReader | null = null;

type DemoApiHandler = <T>(method: "GET" | "POST" | "PUT" | "DELETE", path: string, body?: unknown, headers?: Record<string, string>) => Promise<T>;
type DemoEventSubscriber = (cb: (e: ChangeEvent) => void) => () => void;
let demoApiHandler: DemoApiHandler | null = null;
let demoEventSubscriber: DemoEventSubscriber | null = null;
const activeChangeCallbacks = new Set<(e: ChangeEvent) => void>();
let sharedSse: EventSource | null = null;
let sseRetryTimer = 0;
let demoUnsubscribe: (() => void) | null = null;

/** Lector de respaldo para GET cuando no hay red (réplica local). `null` lo quita. */
export function setOfflineReader(fn: OfflineReader | null): void { offlineReader = fn; }

/** Un solo EventSource para toda la página: cada pestaña abre una conexión SSE, no una por suscriptor. */
function closeSse(): void {
  clearTimeout(sseRetryTimer);
  sseRetryTimer = 0;
  sharedSse?.close();
  sharedSse = null;
}

function connectSse(): void {
  if (sharedSse || sseRetryTimer || demoEventSubscriber || typeof EventSource === "undefined" || !activeChangeCallbacks.size) return;
  const es = new EventSource("/api/events");
  sharedSse = es;
  es.onmessage = (m) => {
    let ev: ChangeEvent;
    try { ev = JSON.parse(m.data) as ChangeEvent; } catch { return; }
    for (const cb of activeChangeCallbacks) {
      try { cb(ev); } catch { /* ignorar */ }
    }
  };
  es.onerror = () => {
    if (sharedSse === es) sharedSse = null;
    es.close();
    if (demoEventSubscriber || !activeChangeCallbacks.size) return;
    clearTimeout(sseRetryTimer);
    sseRetryTimer = window.setTimeout(() => { sseRetryTimer = 0; connectSse(); }, 1500) as unknown as number;
  };
}

/** Conecta o desconecta el motor de demostración en el navegador (Vercel / portfolio). */
export function setDemoTransport(apiFn: DemoApiHandler | null, eventFn: DemoEventSubscriber | null = null): void {
  demoApiHandler = apiFn;
  demoEventSubscriber = eventFn;
  demoUnsubscribe?.();
  demoUnsubscribe = null;
  closeSse();
  if (eventFn) {
    demoUnsubscribe = eventFn((ev) => {
      for (const cb of activeChangeCallbacks) {
        try { cb(ev); } catch { /* ignorar */ }
      }
    });
  } else if (!apiFn) {
    // De vuelta a Kioku real: reabre el SSE de los suscriptores que siguen vivos y refresca sus datos.
    connectSse();
    const refresh: ChangeEvent = { kind: "reindex", path: null };
    for (const cb of activeChangeCallbacks) {
      try { cb(refresh); } catch { /* ignorar */ }
    }
  }
}

export async function api<T>(method: "GET" | "POST" | "PUT" | "DELETE", path: string, body?: unknown, headers?: Record<string, string>): Promise<T> {
  if (demoApiHandler) return demoApiHandler<T>(method, path, body, headers);
  // El daemon exige JSON en toda escritura: un POST sin datos (aplicar propuesta…) envía `{}`.
  const payload = method === "GET" ? undefined : JSON.stringify(body ?? {});
  let r: Response;
  try {
    r = await fetch(path, {
      method,
      headers: payload === undefined && !headers ? undefined : { ...(payload === undefined ? {} : { "content-type": "application/json" }), ...headers },
      body: payload,
    });
  } catch (e) {
    // Sin red: las lecturas pueden salir de la réplica local; las escrituras nunca.
    if (method === "GET" && offlineReader) {
      const local = await offlineReader(path).catch(() => undefined);
      if (local !== undefined) return local as T;
    }
    throw e;
  }
  const data = await r.json().catch(() => ({}));
  if (!r.ok) {
    if (r.status === 401) window.dispatchEvent(new Event(UNAUTHORIZED_EVENT));
    throw new ApiError(r.status, data.error ?? `Error ${r.status}`, data.code);
  }
  return data as T;
}

/** Guarda una imagen o un PDF como adjunto de una nota, en crudo. */
export async function uploadNoteAttachment(data: Blob, name: string): Promise<{ path: string; name: string; kind: "image" | "pdf" }> {
  if (demoApiHandler) throw new Error("En la demostración no se pueden añadir archivos");
  const r = await fetch("/api/attachment", {
    method: "POST",
    headers: { "content-type": "application/octet-stream", "x-file-name": encodeURIComponent(name || "Adjunto") },
    body: data,
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    if (r.status === 401) window.dispatchEvent(new Event(UNAUTHORIZED_EVENT));
    throw new ApiError(r.status, j.error ?? `Error ${r.status}`, j.code);
  }
  return j;
}

/** Pasa un archivo a Kio, en crudo. */
export async function uploadAttachment(data: Blob, name: string): Promise<{ id: string; name: string; kind: "text" | "pdf" | "image" | "selection" }> {
  if (demoApiHandler) throw new Error("En la demostración no se pueden pasar archivos");
  const r = await fetch("/api/assistant/attachments", { method: "POST", headers: { "content-type": "application/octet-stream", "x-file-name": encodeURIComponent(name) }, body: data });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new ApiError(r.status, j.error ?? `Error ${r.status}`, j.code);
  return j;
}

export interface ChangeEvent { kind: string; path?: string | null; route?: string; tool?: string; level?: string; result?: unknown }

/** Suscripción a cambios del vault (SSE) con reconexión, o en memoria en modo Demo. */
export function onChange(cb: (e: ChangeEvent) => void): () => void {
  activeChangeCallbacks.add(cb);
  if (!demoEventSubscriber) connectSse();
  return () => {
    activeChangeCallbacks.delete(cb);
    if (!activeChangeCallbacks.size) closeSse();
  };
}

export function lsGet(key: string): string | null {
  try { return localStorage.getItem(key); } catch { return null; }
}
export function lsSet(key: string, value: string): void {
  try { localStorage.setItem(key, value); } catch { /* sin almacenamiento */ }
}
