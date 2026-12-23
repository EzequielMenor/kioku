import { test } from "node:test";
import assert from "node:assert/strict";
import { api, onChange } from "../web/src/api.ts";

async function captured(call: () => Promise<unknown>): Promise<RequestInit & { url: string }> {
  const real = globalThis.fetch;
  let seen: (RequestInit & { url: string }) | undefined;
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    seen = { ...init, url };
    return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  try { await call(); } finally { globalThis.fetch = real; }
  return seen!;
}

test("api web: un POST sin cuerpo (aplicar/descartar propuesta, revisar bandeja) igualmente envía JSON", async () => {
  const r = await captured(() => api("POST", "/api/proposals/abc/apply"));
  assert.equal(new Headers(r.headers).get("content-type"), "application/json");
  assert.equal(r.body, "{}");
});

test("api web: un POST con cuerpo lo serializa tal cual y un GET no manda cuerpo ni content-type", async () => {
  const post = await captured(() => api("POST", "/api/capture", { text: "hola" }));
  assert.equal(post.body, JSON.stringify({ text: "hola" }));
  const get = await captured(() => api("GET", "/api/today"));
  assert.equal(get.body, undefined);
  assert.equal(new Headers(get.headers).get("content-type"), null);
});

test("api web: una sola conexión SSE comparte los cambios entre todos los suscriptores de la página", () => {
  const g = globalThis as Record<string, unknown>;
  const prev = g.EventSource;
  class FakeEventSource {
    url: string;
    onmessage: ((m: { data: string }) => void) | null = null;
    onerror: (() => void) | null = null;
    closed = false;
    constructor(url: string) { this.url = url; opened.push(this); }
    close() { this.closed = true; }
  }
  const opened: FakeEventSource[] = [];
  g.EventSource = FakeEventSource;
  const a: string[] = [], b: string[] = [];
  try {
    const offA = onChange((e) => a.push(e.path ?? ""));
    const offB = onChange((e) => b.push(e.path ?? ""));
    assert.equal(opened.length, 1, "una sola conexión para toda la página");
    assert.equal(opened[0].url, "/api/events");
    opened[0].onmessage?.({ data: JSON.stringify({ kind: "note", path: "Notas/A.md" }) });
    assert.deepEqual([a, b], [["Notas/A.md"], ["Notas/A.md"]]);
    offA();
    assert.equal(opened[0].closed, false, "sigue abierta mientras quede un suscriptor");
    offB();
    assert.equal(opened[0].closed, true, "se cierra al quedarse sin suscriptores");
  } finally {
    if (prev === undefined) delete g.EventSource; else g.EventSource = prev;
  }
});
