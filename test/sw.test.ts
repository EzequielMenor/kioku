import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";

// Entorno mínimo de un service worker: `self` registra los manejadores y `caches` es un mapa en memoria.
type Handler = (e: any) => void;
const handlers: Record<string, Handler> = {};
const store = new Map<string, Map<string, Response>>();
const key = (r: Request | string) => (typeof r === "string" ? new URL(r, "https://x").pathname + new URL(r, "https://x").search : new URL(r.url).pathname + new URL(r.url).search);
const fakeCaches = {
  async keys() { return [...store.keys()]; },
  async delete(n: string) { return store.delete(n); },
  async open(n: string) {
    if (!store.has(n)) store.set(n, new Map());
    const m = store.get(n)!;
    return {
      async addAll(urls: string[]) { for (const u of urls) m.set(key(u), new Response("shell:" + u)); },
      async put(r: Request, res: Response) { if (failPut) throw new Error("QuotaExceededError"); m.set(key(r), res); },
      async delete(r: Request) { return m.delete(key(r)); },
      async match(r: Request | string) { return m.get(key(r))?.clone(); },
    };
  },
  async match(r: Request | string, o?: { cacheName?: string }) {
    for (const [n, m] of store) if (!o?.cacheName || o.cacheName === n) { const h = m.get(key(r)); if (h) return h.clone(); }
    return undefined;
  },
};
let skipped = false, claimed = false, failPut = false;
const messages: unknown[] = [];
const waits: Promise<unknown>[] = [];
Object.assign(globalThis, {
  self: { addEventListener: (t: string, h: Handler) => { handlers[t] = h; }, skipWaiting: async () => { skipped = true; }, clients: { claim: async () => { claimed = true; }, matchAll: async () => [{ postMessage: (m: unknown) => { messages.push(m); } }] }, location: { origin: "https://x" } },
  caches: fakeCaches,
  __BUILD_ID__: "nuevo",
  __PRECACHE__: ["/", "/app.js"],
});
await import("../web/src/sw.ts");

const realFetch = globalThis.fetch;
beforeEach(() => { store.clear(); messages.length = 0; waits.length = 0; skipped = claimed = false; failPut = false; globalThis.fetch = realFetch; });

const run = async (type: string, e: Record<string, unknown> = {}) => {
  let p: Promise<unknown> | undefined;
  handlers[type]({ ...e, waitUntil: (x: Promise<unknown>) => { p = x; } });
  await p;
};
const doFetch = async (url: string, init: RequestInit & { mode?: string } = {}) => {
  const req = new Request("https://x" + url, init);
  let out: Promise<Response> | undefined;
  handlers.fetch({ request: req, respondWith: (x: Promise<Response>) => { out = x; }, waitUntil: (p: Promise<unknown>) => { waits.push(p); } });
  return out;
};
const settle = () => Promise.all(waits);

test("install: precarga el shell de este build y toma el control", async () => {
  await run("install");
  assert.deepEqual([...store.get("kioku-shell-nuevo")!.keys()].sort(), ["/", "/app.js"]);
  assert.equal(skipped, true);
});

test("activate: borra las cachés de shell antiguas y deja la actual y la de la API", async () => {
  for (const n of ["kioku-shell-viejo", "kioku-shell-nuevo", "kioku-api", "otra-cosa"]) store.set(n, new Map());
  await run("activate");
  assert.deepEqual([...store.keys()].sort(), ["kioku-api", "kioku-shell-nuevo", "otra-cosa"]);
  assert.equal(claimed, true);
});

test("lecturas: con red guarda copia; sin red sirve la última copia", async () => {
  globalThis.fetch = (async () => new Response('{"a":1}', { status: 200 })) as typeof fetch;
  assert.equal(await (await doFetch("/api/today"))!.text(), '{"a":1}');
  globalThis.fetch = (async () => { throw new TypeError("Failed to fetch"); }) as typeof fetch;
  assert.equal(await (await doFetch("/api/today"))!.text(), '{"a":1}');
  await assert.rejects(doFetch("/api/tasks")!.then((p) => p), TypeError);
});

test("un 401 en una lectura borra la caché de la API", async () => {
  store.set("kioku-api", new Map([["/api/today", new Response("x")]]));
  globalThis.fetch = (async () => new Response("{}", { status: 401 })) as typeof fetch;
  const res = await (await doFetch("/api/today"))!;
  assert.equal(res.status, 401);
  assert.equal(store.has("kioku-api"), false);
});

test("lo que no es shell ni lectura cacheable no se intercepta (escrituras, eventos, otro origen)", async () => {
  assert.equal(await doFetch("/api/capture", { method: "POST", body: "{}" }), undefined);
  assert.equal(await doFetch("/api/events"), undefined);
  let called = false;
  handlers.fetch({ request: new Request("https://otro.example/app.js"), respondWith: () => { called = true; } });
  assert.equal(called, false);
});

test("shell: se sirve de la caché del build y, sin red, la navegación devuelve el index guardado", async () => {
  await run("install");
  globalThis.fetch = (async () => { throw new TypeError("Failed to fetch"); }) as typeof fetch;
  assert.equal(await (await doFetch("/app.js"))!.text(), "shell:/app.js");
  const nav = new Request("https://x/", { headers: {} });
  Object.defineProperty(nav, "mode", { value: "navigate" });
  let out: Promise<Response> | undefined;
  handlers.fetch({ request: nav, respondWith: (x: Promise<Response>) => { out = x; } });
  assert.equal(await (await out!).text(), "shell:/");
});

test("shell: un estático no precacheado (fragmento, bot-fury) se cachea al pedirlo y sirve sin red después", async () => {
  await run("install");
  globalThis.fetch = (async (req: RequestInfo | URL) => new Response("net:" + new URL(req instanceof Request ? req.url : String(req)).pathname)) as typeof fetch;
  assert.equal(await (await doFetch("/chunks/calendar-ABC123.js"))!.text(), "net:/chunks/calendar-ABC123.js");
  assert.equal(await (await doFetch("/bot-fury.js"))!.text(), "net:/bot-fury.js");
  await settle();
  globalThis.fetch = (async () => { throw new TypeError("Failed to fetch"); }) as typeof fetch;
  assert.equal(await (await doFetch("/chunks/calendar-ABC123.js"))!.text(), "net:/chunks/calendar-ABC123.js");
  assert.equal(await (await doFetch("/bot-fury.js"))!.text(), "net:/bot-fury.js");
});

test("shell: si guardar en la caché falla (sin espacio), la respuesta de red se sirve igual y el fallo de put se ignora", async () => {
  await run("install");
  failPut = true;
  globalThis.fetch = (async () => new Response("net:ok", { status: 200 })) as typeof fetch;
  const res = await doFetch("/chunk-sin-espacio.js");
  assert.equal(await (await res)!.text(), "net:ok");
  await settle();
  assert.equal(store.get("kioku-shell-nuevo")!.has("/chunk-sin-espacio.js"), false, "el fallo de put no deja copia ni rompe la respuesta");
});

test("shell: un estático no visitado que da 404 no se cachea; sin red falla en vez de devolver el index", async () => {
  await run("install");
  globalThis.fetch = (async () => new Response("no", { status: 404 })) as typeof fetch;
  assert.equal((await (await doFetch("/chunk-desaparecido.js"))!)?.status, 404);
  assert.equal(store.get("kioku-shell-nuevo")!.has("/chunk-desaparecido.js"), false);
  globalThis.fetch = (async () => { throw new TypeError("Failed to fetch"); }) as typeof fetch;
  await assert.rejects(Promise.resolve(doFetch("/chunk-desaparecido.js")).then((p) => p!), TypeError);
});

test("avisa a la página de si el servidor contesta o si se sirvió la copia (la copia le oculta el fallo de red)", async () => {
  globalThis.fetch = (async () => new Response("{}", { status: 200 })) as typeof fetch;
  await (await doFetch("/api/today"))!.text();
  assert.deepEqual(messages.at(-1), { kioku: "net", online: true });
  globalThis.fetch = (async () => { throw new TypeError("Failed to fetch"); }) as typeof fetch;
  await (await doFetch("/api/today"))!.text();
  assert.deepEqual(messages.at(-1), { kioku: "net", online: false });
});

test("una lectura que pasa a 404 (nota hecha privada) borra su copia y no se sirve sin red", async () => {
  globalThis.fetch = (async () => new Response("MARCASECRETA", { status: 200 })) as typeof fetch;
  await (await doFetch("/api/note?path=X.md"))!.text();
  globalThis.fetch = (async () => new Response("{}", { status: 404 })) as typeof fetch;
  assert.equal((await (await doFetch("/api/note?path=X.md"))!).status, 404);
  globalThis.fetch = (async () => { throw new TypeError("Failed to fetch"); }) as typeof fetch;
  await assert.rejects(Promise.resolve(doFetch("/api/note?path=X.md")).then((p) => p), TypeError);
});
