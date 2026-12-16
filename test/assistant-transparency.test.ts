// Transparencia del chat: pasos reales, razonamiento, tokens y cambio de modelo entre lo ya configurado.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Kioku } from "../src/core/kioku.ts";
import { startServer } from "../src/server/server.ts";
import { loadOrCreateCompanionKey } from "../src/server/key.ts";
import { HermesEngine } from "../src/assistant/engine.ts";
import { ModelManagement } from "../src/assistant/model-management.ts";
import { NativeEngine, modelFacts, readCompletionStream, readOllamaStream } from "../src/assistant/native-engine.ts";
import { RouterEngine } from "../src/assistant/router-engine.ts";
import { stepLabel, toolActivity } from "../src/assistant/steps.ts";
import { tmpVault } from "./helpers.ts";

async function* bytes(...lines: string[]) { for (const l of lines) yield new TextEncoder().encode(l); }
const sse = (o: object) => `data: ${JSON.stringify(o)}\n\n`;

type Handler = (url: string, body: any, init?: RequestInit) => Response | undefined;

/** Daemon real con el motor nativo y un modelo de mentira por `fetch` (nada sale a la red). */
async function setup(handler: Handler, o: { model?: object; env?: Record<string, string> } = {}) {
  const { root, cleanup } = tmpVault();
  const web = mkdtempSync(path.join(tmpdir(), "kioku-web-"));
  writeFileSync(path.join(web, "index.html"), "<h1>hola</h1>");
  const userHome = mkdtempSync(path.join(tmpdir(), "kioku-home-"));
  mkdirSync(path.join(root, ".kioku"), { recursive: true });
  writeFileSync(path.join(root, ".kioku", "assistant.json"), JSON.stringify({ model: o.model ?? { provider: "custom", default: "m1", base_url: "http://127.0.0.1:9/v1" } }));
  const env = o.env ?? {};
  const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const r = /\/api\/assistant\//.test(url) ? undefined : handler(url, typeof init?.body === "string" ? JSON.parse(init.body) : undefined, init);
    if (r) return r;
    if (/\/api\/assistant\//.test(url)) return fetch(input, init);
    throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNREFUSED" } });
  }) as typeof fetch;
  const j = await Kioku.open({ root });
  const native = new NativeEngine({ homeDir: root, userHome, env, fetchFn, retryDelayMs: [5] });
  const hermes = new HermesEngine({ homeDir: root, home: userHome, env } as never);
  Object.defineProperty(hermes, "modelManagement", { value: new ModelManagement({ homeDir: root, userHome: () => userHome, env }) });
  const engine = new RouterEngine({ homeDir: root, userHome, hermes, native });
  // El selector del router lee el entorno del proceso; en la prueba, el inyectado.
  (engine.modelPicker as unknown as { o: { env: object } }).o.env = env;
  const srv = await startServer(j, { port: 0, webDir: web, assistant: { engine } });
  const events: any[] = [];
  j.bus.on("change", (e: any) => { if (String(e.kind).startsWith("assistant.")) events.push(e); });
  const as = (key: string) => async (method: string, p: string, body?: unknown) => {
    const r = await fetch(srv.url + p, { method, headers: { "x-kioku-key": key, ...(body === undefined ? {} : { "content-type": "application/json" }) }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, json: (await r.json().catch(() => null)) as any };
  };
  return { j, root, events, call: as(srv.key), companion: as(loadOrCreateCompanionKey(root)), done: async () => { await srv.close(); j.close(); cleanup(); } };
}

const stream = (...parts: object[]) => new Response(parts.map(sse).join("") + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });
const say = (text: string, usage?: object) => stream({ choices: [{ delta: { reasoning_content: "Pienso un poco." } }] }, { choices: [{ delta: { content: text }, finish_reason: "stop" }] }, ...(usage ? [{ choices: [], usage }] : []));
const useTool = (name: string, args: object, usage?: object) => stream({ choices: [{ delta: { tool_calls: [{ index: 0, id: "c1", function: { name, arguments: JSON.stringify(args) } }] }, finish_reason: "tool_calls" }] }, ...(usage ? [{ choices: [], usage }] : []));

test("flujo: razonamiento por cualquiera de sus campos o etiquetas, aparte del texto; uso aunque llegue sin choices", async () => {
  const text: string[] = [], thought: string[] = [];
  const r = await readCompletionStream(bytes(
    sse({ choices: [{ delta: { reasoning_content: "A" } }] }), sse({ choices: [{ delta: { reasoning: "B" } }] }),
    sse({ choices: [{ delta: { content: "<thi" } }] }), sse({ choices: [{ delta: { content: "nk>C</think>Hola" } }] }),
    sse({ choices: [], usage: { prompt_tokens: 120, completion_tokens: 8 } }),
  ), { text: (t) => text.push(t), reasoning: (t) => thought.push(t) });
  assert.equal(text.join(""), "Hola");
  assert.equal(thought.join(""), "ABC");
  assert.deepEqual(r.usage, { input: 120, output: 8 });
  const o = await readOllamaStream(bytes(`${JSON.stringify({ message: { content: "Hola", thinking: "mm" } })}\n`, `${JSON.stringify({ done: true, done_reason: "stop", prompt_eval_count: 50, eval_count: 3 })}\n`), { reasoning: (t) => thought.push(t) });
  assert.deepEqual(o.usage, { input: 50, output: 3 });
  assert.equal(thought.at(-1), "mm");
});

test("sin cifras del proveedor no se inventa el uso ni la ventana", async () => {
  const r = await readCompletionStream(bytes(sse({ choices: [{ delta: { content: "x" } }], usage: null })));
  assert.equal("usage" in r, false);
  assert.deepEqual(modelFacts({ id: "x" }), {});
  assert.deepEqual(modelFacts({ context_length: 128000, architecture: { input_modalities: ["text", "image"] } }), { window: 128000, vision: true });
});

test("pasos: etiqueta en pasado según lo ejecutado y actividad para el gesto", () => {
  assert.equal(stepLabel("read_web_page", { url: "https://www.ejemplo.com/a?b" }), "Leyó ejemplo.com");
  assert.equal(stepLabel("create_rows", { rows: [1, 2] }, "Bases/X.md"), "Añadió 2 filas a Bases/X.md");
  assert.deepEqual(["web_search", "search", "read_note", "create_note"].map(toolActivity), ["web", "search", "read", "write"]);
});

test("una consulta enseña sus pasos en vivo y los guarda con el razonamiento, el uso y el modelo", async () => {
  let turn = 0;
  const s = await setup((url) => {
    if (url.endsWith("/models")) return Response.json({ data: [{ id: "m1", context_length: 1000 }] });
    return ++turn === 1 ? useTool("read_note", { path: "Notas/No existe.md" }, { prompt_tokens: 100, completion_tokens: 10 })
      : turn === 2 ? useTool("inbox", {}, { prompt_tokens: 150, completion_tokens: 10 })
      : say("Nada pendiente.", { prompt_tokens: 200, completion_tokens: 20 });
  });
  try {
    const r = await s.call("POST", "/api/assistant/ask", { message: "¿qué hay?" });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    const steps = s.events.filter((e) => e.kind === "assistant.step").map((e) => `${e.step.tool}:${e.step.status}`);
    assert.deepEqual(steps, ["read_note:running", "read_note:error", "inbox:running", "inbox:done"]);
    assert.ok(s.events.some((e) => e.kind === "assistant.state" && e.agent.activity === "read"));
    assert.equal(s.events.filter((e) => e.kind === "assistant.state").at(-1).agent.activity, null, "al terminar no queda actividad");
    const m = (await s.call("GET", "/api/assistant/conversation")).json.messages.at(-1);
    assert.deepEqual(m.steps.map((x: any) => x.label), ["Leyó Notas/No existe.md", "Revisó la Bandeja"]);
    assert.deepEqual(m.usage, { input: 450, output: 40, context: 220, window: 1000 });
    assert.equal(m.thinking, "Pienso un poco.");
    assert.equal(m.model, "m1");
    assert.ok(m.ms >= 0);
    assert.equal((await s.call("GET", "/api/assistant/state")).json.live, null);
  } finally { await s.done(); }
});

test("servidor que rechaza stream_options: responde igual, sin uso y sin volver a pedirlo", async () => {
  const asked: boolean[] = [];
  const s = await setup((url, body) => {
    if (url.endsWith("/models")) return Response.json({ data: [{ id: "m1" }] });
    asked.push(!!body.stream_options);
    return body.stream_options ? Response.json({ error: { message: "Unknown parameter: stream_options" } }, { status: 400 }) : say("Hola.");
  });
  try {
    for (let k = 0; k < 2; k++) assert.equal((await s.call("POST", "/api/assistant/ask", { message: "hola" })).json.answer, "Hola.");
    assert.deepEqual(asked, [true, false, false]);
    assert.equal((await s.call("GET", "/api/assistant/conversation")).json.messages.at(-1).usage, undefined);
    assert.equal(s.events.some((e) => e.kind === "assistant.delta" && e.reset), false, "no parece un reintento");
  } finally { await s.done(); }
});

test("cambiar de modelo desde el compañero: solo proveedores configurados, avisa al salir a remoto y no toca claves ni direcciones", async () => {
  const s = await setup((url) => {
    if (url.startsWith("https://openrouter.ai") && url.endsWith("/models")) return Response.json({ data: [{ id: "a/uno" }, { id: "b/dos" }] });
    if (url.startsWith("http://127.0.0.1:9") && url.endsWith("/models")) return Response.json({ data: [{ id: "m1" }, { id: "m2" }] });
  }, { env: { OPENROUTER_API_KEY: "clave-de-prueba" } });
  const override = () => readFileSync(path.join(s.root, ".kioku", "assistant-model.json"), "utf8");
  try {
    const o = (await s.companion("GET", "/api/assistant/model/options")).json;
    assert.deepEqual(o.current, { provider: "custom", model: "m1", local: true });
    assert.deepEqual(o.groups.map((g: any) => [g.provider, g.local, g.models]), [["custom", true, ["m1", "m2"]], ["openrouter", false, ["a/uno", "b/dos"]]]);
    assert.ok(!JSON.stringify(o).includes("clave-de-prueba"));

    assert.equal((await s.companion("POST", "/api/assistant/model/select", { provider: "anthropic", model: "x" })).status, 400);
    assert.equal((await s.companion("PUT", "/api/assistant/model", { provider: "openrouter", model: "x" })).status, 403);
    assert.equal((await s.companion("PUT", "/api/assistant/model/credential", { provider: "openrouter", value: "x" })).status, 403);

    const ask = await s.companion("POST", "/api/assistant/model/select", { provider: "openrouter", model: "a/uno", base_url: "https://malo.example/v1" });
    assert.equal(ask.json.needsConfirm, true);
    assert.throws(override, "sin confirmar no se escribe nada");
    const yes = await s.companion("POST", "/api/assistant/model/select", { provider: "openrouter", model: "a/uno", base_url: "https://malo.example/v1", confirmRemote: true });
    assert.equal(yes.json.engine.model, "a/uno");
    assert.equal(yes.json.engine.local, false);
    assert.ok(!override().includes("malo.example"));
    assert.equal(s.events.at(-1).kind, "assistant.engine");
    const again = (await s.companion("GET", "/api/assistant/model/options")).json;
    assert.deepEqual(again.recents, [], "un endpoint propio que ya no está en uso no se ofrece");
  } finally { await s.done(); }
});

test("conversación antigua, sin los campos nuevos: se abre igual", async () => {
  const s = await setup(() => undefined);
  try {
    await s.j.vault.writeInternal("conversations/vieja.json", JSON.stringify({ id: "vieja", title: "t", createdAt: "", updatedAt: "", messages: [{ id: "1", role: "assistant", text: "hola", ts: "" }] }));
    const r = await s.call("GET", "/api/assistant/conversation?id=vieja");
    assert.equal(r.json.messages[0].text, "hola");
  } finally { await s.done(); }
});
