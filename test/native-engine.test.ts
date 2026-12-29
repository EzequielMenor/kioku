import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Kioku } from "../src/core/kioku.ts";
import { startServer } from "../src/server/server.ts";
import { loadOrCreateMobileKey } from "../src/server/key.ts";
import { NativeEngine, inlineToolCalls, readCompletionStream, stripThinking } from "../src/assistant/native-engine.ts";
import { WebAccess, type FetchPage, type RawPage } from "../src/assistant/web.ts";
import { RouterEngine, readEngineChoice } from "../src/assistant/router-engine.ts";
import { isTailnetHost } from "../src/assistant/model-config.ts";
import type { AssistantEngine } from "../src/assistant/engine.ts";
import { tmpVault } from "./helpers.ts";

/** Lo que escribió el usuario, sin los datos de Kioku que el motor antepone al mensaje. */
const userText = (content: string) => content.split("[Mensaje del usuario]\n").pop();
/** Instrucciones y datos de la consulta: el sistema (fijo) más el bloque de datos del último mensaje del usuario. */
const promptOf = (messages: { role: string; content: string }[]) => [messages[0].content, [...messages].reverse().find((m) => m.role === "user")?.content ?? ""].join("\n");

type Reply = { content?: string; tool_calls?: { name: string; args: unknown }[]; chunks?: string[]; reasoning?: string[]; usage?: object; status?: number; error?: string; hang?: boolean; drop?: boolean; delayMs?: number };

/** Servidor «chat completions» de mentira: cada petición consume la siguiente respuesta programada. */
async function fakeModel(script: Reply[], o: { models?: string[] } = {}) {
  const requests: any[] = [];
  const server = http.createServer(async (req, res) => {
    if (req.url === "/v1/models") { res.writeHead(200, { "content-type": "application/json" }); return res.end(JSON.stringify({ data: (o.models ?? ["qwen-test"]).map((id) => ({ id })) })); }
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    requests.push(JSON.parse(Buffer.concat(chunks).toString("utf8")));
    const r = script.shift() ?? { content: "(sin guion)" };
    if (r.hang) return; // nunca responde
    if (r.delayMs) await new Promise((x) => setTimeout(x, r.delayMs));
    if (r.status) { res.writeHead(r.status, { "content-type": "application/json" }); return res.end(JSON.stringify({ error: { message: r.error ?? "fallo" } })); }
    res.writeHead(200, { "content-type": "text/event-stream" });
    const send = (delta: object, finish: string | null = null) => res.write(`data: ${JSON.stringify({ choices: [{ delta, finish_reason: finish }] })}\n\n`);
    for (const piece of r.reasoning ?? []) send({ reasoning_content: piece });
    for (const piece of r.chunks ?? (r.content ? [r.content] : [])) send({ content: piece });
    if (r.drop) return res.destroy(); // el modelo se reinicia a mitad de la respuesta
    (r.tool_calls ?? []).forEach((t, index) => {
      const a = JSON.stringify(t.args);
      send({ tool_calls: [{ index, id: `call_${index}`, function: { name: t.name, arguments: a.slice(0, 5) } }] });
      send({ tool_calls: [{ index, function: { arguments: a.slice(5) } }] });
    });
    send({}, r.tool_calls ? "tool_calls" : "stop");
    if (r.usage) res.write(`data: ${JSON.stringify({ choices: [], usage: r.usage })}\n\n`);
    res.end("data: [DONE]\n\n");
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as AddressInfo).port;
  return { url: `http://127.0.0.1:${port}/v1`, requests, close: () => new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()); }) };
}

async function setup(script: Reply[], o: {
  engineOpts?: object; models?: string[]; model?: string;
  search?: (query: string) => { title?: string; url: string; snippet?: string }[];
  pages?: Record<string, RawPage>;
} = {}) {
  const { root, cleanup } = tmpVault();
  const web = mkdtempSync(path.join(tmpdir(), "kioku-web-"));
  writeFileSync(path.join(web, "index.html"), "<h1>hola</h1>");
  const userHome = mkdtempSync(path.join(tmpdir(), "kioku-home-"));
  const model = await fakeModel(script, { models: o.models });
  mkdirSync(path.join(root, ".kioku"), { recursive: true });
  writeFileSync(path.join(root, ".kioku", "assistant.json"), JSON.stringify({ model: { provider: "custom", default: o.model ?? "qwen-test", base_url: model.url } }));
  const j = await Kioku.open({ root });
  let customWeb: WebAccess | undefined;
  if (o.search || o.pages) {
    const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
      let query = "";
      try { query = String((JSON.parse(String(init?.body ?? "{}")) as { query?: unknown }).query ?? ""); } catch { /* sin cuerpo */ }
      const hits = o.search?.(query) ?? [];
      return Response.json({ data: { web: hits.map((h) => ({ title: h.title, url: h.url, description: h.snippet })) } });
    }) as typeof fetch;
    const fetchPage: FetchPage = async (u) => {
      const p = o.pages?.[u.href];
      if (!p) throw new Error("sin red");
      return p;
    };
    customWeb = new WebAccess({ homeDir: root, userHome, env: {}, fetchFn, fetchPage });
  }
  const engine = new NativeEngine({ homeDir: root, userHome, env: {}, retryDelayMs: [10, 10], ...o.engineOpts });
  const srv = await startServer(j, { port: 0, webDir: web, assistant: { engine }, agentState: { successMs: 30, errorMs: 30 }, ...(customWeb ? { web: customWeb } : {}) });
  const ask = async (message: string, extra: object = {}) => {
    const r = await fetch(`${srv.url}/api/assistant/ask`, { method: "POST", headers: { "x-kioku-key": srv.key, "content-type": "application/json" }, body: JSON.stringify({ message, ...extra }) });
    return { status: r.status, json: (await r.json()) as any };
  };
  return { j, srv, root, model, engine, ask, done: async () => { await srv.close(); await model.close(); j.close(); cleanup(); } };
}

test("iniciativa nativa: solo recibe el contexto elegido, sin historial, herramientas ni permisos para actuar", async () => {
  const s = await setup([{ content: "Hola" }, { tool_calls: [{ name: "create_task", args: { title: "No autorizada" } }] }]);
  try {
    await s.ask("¿Qué hora es en Kioto?", { conversation: "kio-iniciativa" });
    s.j.memory.remember({ text: "Dato privado de prueba", essential: true });
    const session = s.srv.sessions.open("full", "", "initiative");
    const { answer } = await s.engine.ask({ session, message: "Clase de fotografía", conversation: "kio-iniciativa", daemonUrl: s.srv.url });
    assert.equal(answer, "SILENCIO");
    const request = s.model.requests.at(-1);
    assert.equal(request.tools, undefined);
    assert.doesNotMatch(JSON.stringify(request.messages), /Kioto|Dato privado/);
    assert.equal(s.j.index.tasks().length, 0);
  } finally { await s.done(); }
});

test("NativeEngine: el móvil conserva los últimos turnos dentro del presupuesto sin recortar el mensaje actual", async () => {
  const s = await setup(Array.from({ length: 5 }, () => ({ content: "Respuesta de ejemplo." })));
  try {
    const key = loadOrCreateMobileKey(s.root);
    async function askMobile(message: string) {
      const r = await fetch(`${s.srv.url}/api/assistant/ask`, {
        method: "POST", headers: { "x-kioku-key": key, "content-type": "application/json" },
        body: JSON.stringify({ message, conversation: "historial" }),
      });
      assert.equal(r.status, 200);
      await r.json();
    }
    const old = Array.from({ length: 4 }, (_, n) => `Turno ${n} ${"a".repeat(3990)}`);
    for (const message of old) await askMobile(message);
    const current = "Pregunta actual " + "b".repeat(6000);
    await askMobile(current);
    const messages = s.model.requests.at(-1).messages;
    const history = messages.slice(1, -1);
    assert.ok(history.reduce((total: number, entry: { content: string }) => total + entry.content.length, 0) <= 12000);
    assert.deepEqual(history.map((entry: { role: string }) => entry.role), ["user", "assistant", "user", "assistant"]);
    assert.equal(history.at(-2).content, old[3]);
    assert.ok(userText(messages.at(-1).content)?.endsWith(`\n${current}`));
  } finally { await s.done(); }
});

test("NativeEngine: el móvil no recibe memoria privada; solo preferencias compartidas explícitas y sus herramientas compartidas", async () => {
  const s = await setup([{ content: "Puedes guardar la preferencia compartida desde el Mac." }]);
  try {
    s.j.memory.remember({ section: "Sobre ti", text: "Dato privado del escritorio", essential: true });
    s.j.memory.remember({ section: "Preferencias", text: "Usa solo jw.org y wol.jw.org para temas religiosos", scope: "shared" });
    const key = loadOrCreateMobileKey(s.root);
    const r = await fetch(`${s.srv.url}/api/assistant/ask`, {
      method: "POST", headers: { "x-kioku-key": key, "content-type": "application/json" },
      body: JSON.stringify({ message: "Prefiero las respuestas breves." }),
    });
    assert.equal(r.status, 200);
    await r.json();
    const request = s.model.requests[0];
    const system = request.messages[0].content as string;
    assert.match(system, /memoria privada[^\n]*no está disponible desde el móvil/i);
    assert.match(system, /preferencias compartidas/i);
    assert.match(system, /\b(?:remember|recall|forget)\b/);
    assert.doesNotMatch(system, /## Lo que sabes del usuario/);
    const prompt = request.messages.at(-1).content as string;
    assert.match(prompt, /Usa solo jw\.org y wol\.jw\.org para temas religiosos/);
    assert.doesNotMatch(prompt, /Dato privado del escritorio/);
    const names = request.tools.map((tool: { function: { name: string } }) => tool.function.name);
    assert.ok(names.some((name: string) => ["remember", "recall", "forget"].includes(name)));
    assert.ok(names.includes("create_database"), "el móvil sigue pudiendo crear bases si se piden como tales");
  } finally { await s.done(); }
});

test("Command Code usa su API de proveedor, su clave y solo ofrece modelos con chat completions", async () => {
  const requests: { url: string; headers: Headers }[] = [];
  const catalog = [
    { id: "deepseek/deepseek-v4-flash", supported_endpoints: ["/chat/completions", "/responses"] },
    { id: "claude-sonnet-5-5", supported_endpoints: ["/messages"] },
    { id: "sin-lista" },
  ];
  const s = await setup([], { engineOpts: {
    env: { CMD_API_KEY: "test-cmd-key" },
    fetchFn: async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (!url.startsWith("https://")) return fetch(input, init);
      requests.push({ url, headers: new Headers(init?.headers) });
      return url.endsWith("/models")
        ? Response.json({ object: "list", data: catalog })
        : Response.json({ choices: [{ message: { content: "Hecho." } }] });
    },
  } });
  try {
    // Antes de elegirlo: con la clave ya guardada, la lista se puede pedir para ofrecer un desplegable.
    assert.deepEqual(await s.engine.models("commandcode"), ["deepseek/deepseek-v4-flash", "sin-lista"]);
    assert.equal(requests.at(-1)?.headers.get("authorization"), "Bearer test-cmd-key");
    await assert.rejects(s.engine.models("openai-codex"), /no puede listar/);
    const config = (model: string) => writeFileSync(path.join(s.root, ".kioku", "assistant.json"), JSON.stringify({ model: { provider: "commandcode", default: model } }));
    config("deepseek/deepseek-v4-flash");
    assert.deepEqual(await s.engine.models(), ["deepseek/deepseek-v4-flash", "sin-lista"]);
    assert.equal(requests.at(-1)?.url, "https://api.commandcode.ai/provider/v1/models");
    assert.deepEqual(await s.engine.available(), { ok: true });
    assert.equal((await s.ask("Hola")).status, 200);
    const send = requests.at(-1)!;
    assert.equal(send.url, "https://api.commandcode.ai/provider/v1/chat/completions");
    assert.equal(send.headers.get("authorization"), "Bearer test-cmd-key");
    config("claude-sonnet-5-5");
    const no = await s.engine.available();
    assert.equal(no.ok, false);
    assert.match(no.reason ?? "", /claude-sonnet-5-5/);
  } finally { await s.done(); }
});

test("OpenCode Go usa el catálogo oficial y conserva la sesión entre envíos de una conversación", async () => {
  const requests: { url: string; headers: Headers; redirect?: RequestRedirect }[] = [];
  const s = await setup([], { engineOpts: {
    env: { OPENCODE_GO_API_KEY: "test-opencode-key", OPENAI_API_KEY: "test-custom-key" },
    fetchFn: async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (!url.startsWith("https://")) return fetch(input, init);
      requests.push({ url, headers: new Headers(init?.headers), redirect: init?.redirect });
      return url.endsWith("/models")
        ? Response.json({ data: [{ id: "test-model" }] })
        : Response.json({ choices: [{ message: { content: "De acuerdo." } }] });
    },
  } });
  try {
    const config = (provider: string, base_url?: string) => writeFileSync(path.join(s.root, ".kioku", "assistant.json"), JSON.stringify({ model: { provider, default: "test-model", base_url } }));
    config("custom", "https://opencode.ai/zen/go/v1");
    assert.equal((await s.ask("Hola", { conversation: "one" })).status, 200);
    assert.match(requests.at(-1)?.headers.get("x-opencode-session") ?? "", /^ses_/);
    config("opencode-go");
    assert.deepEqual(await s.engine.models(), ["test-model"]);
    assert.equal(requests.at(-1)?.url, "https://opencode.ai/inference/go/v1/models");
    for (const conversation of ["one", "one", "two"]) assert.equal((await s.ask("Hola", { conversation })).status, 200);
    const sends = requests.filter((r) => r.url.includes("/inference/go/openai/v1/chat/completions"));
    assert.equal(sends.length, 3);
    assert.ok(sends.every((r) => r.headers.get("authorization") === "Bearer test-opencode-key"));
    assert.ok(sends.every((r) => r.headers.get("user-agent") === "Kioku" && r.redirect === "error"));
    const ids = sends.map((r) => r.headers.get("x-opencode-session"));
    assert.match(ids[0] ?? "", /^ses_/);
    assert.equal(ids[0], ids[1]);
    assert.notEqual(ids[0], ids[2]);
    config("custom", "https://other.example/v1");
    assert.equal((await s.ask("Hola")).status, 200);
    assert.equal(requests.at(-1)?.headers.get("x-opencode-session"), null);
  } finally { await s.done(); }
});

test("flujo de texto: oculta el razonamiento <think> aunque la etiqueta llegue partida y acumula las llamadas a herramientas", async () => {
  const enc = new TextEncoder();
  const lines = [
    { delta: { content: "<thi" } }, { delta: { content: "nk>dudo</th" } }, { delta: { content: "ink>Hola" } }, { delta: { content: " mundo" } },
    { delta: { tool_calls: [{ index: 0, id: "a", function: { name: "search", arguments: '{"que' } }] } },
    { delta: { tool_calls: [{ index: 0, function: { arguments: 'ry":"x"}' } }] } },
  ];
  async function* body() { for (const l of lines) yield enc.encode(`data: ${JSON.stringify({ choices: [l] })}\n\n`); yield enc.encode("data: [DONE]\n\n"); }
  let seen = "";
  const r = await readCompletionStream(body(), { text: (t) => (seen += t) });
  assert.equal(seen, "Hola mundo");
  assert.equal(stripThinking(r.content), "Hola mundo");
  assert.deepEqual(r.toolCalls, [{ id: "a", type: "function", function: { name: "search", arguments: '{"query":"x"}' } }]);
});

test("un modelo pequeño que escribe <tool_call> en el texto también se entiende", () => {
  const calls = inlineToolCalls('Voy a buscar.\n<tool_call>\n{"name": "search", "arguments": {"query": "leche"}}\n</tool_call>');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].function.name, "search");
  assert.deepEqual(JSON.parse(calls[0].function.arguments), { query: "leche" });
});

test("el motor nativo ejecuta herramientas reales de Kioku y responde con el resultado", async () => {
  const s = await setup([
    { tool_calls: [{ name: "create_task", args: { title: "Comprar leche" } }] },
    { chunks: ["He creado ", "la tarea."] },
  ]);
  try {
    const r = await s.ask("crea una tarea: comprar leche");
    assert.equal(r.status, 200);
    assert.equal(r.json.answer, "He creado la tarea.");
    assert.equal(r.json.actions.length, 1, "la acción queda con su Deshacer");
    assert.ok(s.j.index.tasks({}).some((t) => t.title === "Comprar leche"), "la tarea existe de verdad en el vault");
    // El modelo solo recibe herramientas de Kioku, y el resultado de la herramienta vuelve en la segunda vuelta.
    const names = s.model.requests[0].tools.map((t: any) => t.function.name);
    assert.ok(names.includes("create_task") && names.includes("propose") && names.includes("remember"));
    assert.ok(!names.some((n: string) => /shell|exec|terminal|bash|file/i.test(n)), "no hay herramientas de sistema");
    const second = s.model.requests[1].messages;
    assert.equal(second.at(-1).role, "tool");
    assert.match(second.at(-1).content, /Tareas\/Comprar leche\.md/);
    assert.match(second[0].content, /agente personal de Kioku/);
  } finally { await s.done(); }
});

test("onTurn: traza por vuelta con duración, primer fragmento, razonamiento, tokens y herramientas", async () => {
  const traces: any[] = [];
  const s = await setup([
    { delayMs: 30, reasoning: ["Debo ", "crear la tarea"], tool_calls: [{ name: "create_task", args: { title: "Comprar leche" } }], usage: { prompt_tokens: 100, completion_tokens: 20, completion_tokens_details: { reasoning_tokens: 12 } } },
    { chunks: ["He creado ", "la tarea."], usage: { prompt_tokens: 150, completion_tokens: 5 } },
  ], { engineOpts: { onTurn: (t: unknown) => traces.push(t) } });
  try {
    const r = await s.ask("crea una tarea: comprar leche");
    assert.equal(r.status, 200);
    assert.equal(traces.length, 2);
    const [a, b] = traces;
    assert.deepEqual([a.turn, b.turn], [0, 1]);
    assert.deepEqual(a.tools, ["create_task"]);
    assert.deepEqual(b.tools, []);
    assert.equal(a.input, 100);
    assert.equal(a.reasoningTokens, 12);
    assert.equal(b.reasoningTokens, undefined);
    assert.ok(a.ms >= 25, `duración ${a.ms}`);
    assert.ok(a.firstChunkMs !== null && a.firstChunkMs >= 25 && a.firstChunkMs <= a.ms, `primer fragmento ${a.firstChunkMs}`);
    assert.ok(a.reasoningMs !== null && a.reasoningMs >= 0);
    assert.equal(a.firstTextMs, null, "la primera vuelta no escribe texto");
    assert.ok(b.firstTextMs !== null && b.firstTextMs <= b.ms);
    assert.ok(a.toolMs >= 0 && b.toolMs === 0);
  } finally { await s.done(); }
});

test("reasoning_effort: Command Code razona en «low» por defecto (medido en la evaluación de Kio)", async () => {
  const sent: any[] = [];
  const { root, cleanup } = tmpVault();
  try {
    mkdirSync(path.join(root, ".kioku"), { recursive: true });
    writeFileSync(path.join(root, ".kioku", "assistant.json"), JSON.stringify({ model: { provider: "commandcode", default: "deepseek/deepseek-v4.1-flash" } }));
    const j = await Kioku.open({ root });
    const fetchFn = async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/models")) return new Response(JSON.stringify({ data: [{ id: "deepseek/deepseek-v4.1-flash" }, { id: "claude-sonnet-5-5" }] }), { headers: { "content-type": "application/json" } });
      if (url.includes("/chat/completions")) { sent.push(JSON.parse(String(init?.body))); return new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: "Hola." }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`, { headers: { "content-type": "text/event-stream" } }); }
      return fetch(input, init);
    };
    const engine = new NativeEngine({ homeDir: root, userHome: mkdtempSync(path.join(tmpdir(), "kioku-home-")), env: { COMMANDCODE_API_KEY: "user_" + "x".repeat(40) }, fetchFn: fetchFn as typeof fetch });
    const web = mkdtempSync(path.join(tmpdir(), "kioku-web-"));
    writeFileSync(path.join(web, "index.html"), "<h1>hola</h1>");
    const srv = await startServer(j, { port: 0, webDir: web, assistant: { engine }, agentState: { successMs: 30, errorMs: 30 } });
    try {
      const r = await fetch(`${srv.url}/api/assistant/ask`, { method: "POST", headers: { "x-kioku-key": srv.key, "content-type": "application/json" }, body: JSON.stringify({ message: "hola" }) });
      assert.equal(r.status, 200, await r.text());
      assert.equal(sent[0].reasoning_effort, "low");
      writeFileSync(path.join(root, ".kioku", "assistant.json"), JSON.stringify({ model: { provider: "commandcode", default: "claude-sonnet-5-5" } }));
      const r2 = await fetch(`${srv.url}/api/assistant/ask`, { method: "POST", headers: { "x-kioku-key": srv.key, "content-type": "application/json" }, body: JSON.stringify({ message: "hola" }) });
      assert.equal(r2.status, 200, await r2.text());
      assert.equal(sent[1].reasoning_effort, undefined, "otro modelo del proveedor no medido: no se fija");
    } finally { await srv.close(); j.close(); }
  } finally { cleanup(); }
});

test("reasoning_effort: se envía si se configura, no por defecto en un endpoint propio, y se retira si el proveedor no lo entiende", async () => {
  const s = await setup([{ content: "Hola." }, { content: "Hola." }, { status: 400, error: "Unrecognized request argument supplied: reasoning_effort" }, { content: "Hola." }, { content: "Hola." }]);
  const off = new NativeEngine({ homeDir: s.root, userHome: mkdtempSync(path.join(tmpdir(), "kioku-home-")), env: {}, reasoningEffort: "off" });
  try {
    assert.equal((await s.ask("hola")).status, 200);
    assert.equal(s.model.requests[0].reasoning_effort, undefined, "sin configurar no se manda");
    const srv = await startServer(s.j, { port: 0, webDir: s.root, assistant: { engine: off }, agentState: { successMs: 30, errorMs: 30 } });
    try {
      const ask = (m: string) => fetch(`${srv.url}/api/assistant/ask`, { method: "POST", headers: { "x-kioku-key": srv.key, "content-type": "application/json" }, body: JSON.stringify({ message: m }) });
      assert.equal((await ask("hola")).status, 200);
      assert.equal(s.model.requests[1].reasoning_effort, "off");
      assert.equal((await ask("hola")).status, 200, "un 400 por reasoning_effort se repite sin él");
      assert.equal(s.model.requests[2].reasoning_effort, "off");
      assert.equal(s.model.requests[3].reasoning_effort, undefined);
      assert.equal((await ask("hola")).status, 200);
      assert.equal(s.model.requests[4].reasoning_effort, undefined, "no se vuelve a mandar a ese endpoint");
    } finally { await srv.close(); }
  } finally { await s.done(); }
});

test("toolRouting: solo las herramientas del encargo; more_tools añade un grupo en la vuelta siguiente", async () => {
  const s = await setup([
    { tool_calls: [{ name: "more_tools", args: { groups: ["bases"] } }] },
    { content: "Listo." },
  ], { engineOpts: { toolRouting: true } });
  try {
    const r = await s.ask("hola");
    assert.equal(r.status, 200);
    const first = s.model.requests[0].tools.map((t: any) => t.function.name);
    assert.ok(first.includes("more_tools") && first.includes("search") && !first.includes("log_habit") && !first.includes("create_routine"), first.join(","));
    assert.ok(first.length < 10, `ofrece ${first.length}`);
    const second = s.model.requests[1].tools.map((t: any) => t.function.name);
    assert.ok(second.includes("log_habit"), "el grupo pedido llega en la vuelta siguiente");
    assert.match(s.model.requests[1].messages.at(-1).content, /bases/);
    assert.equal(r.json.actions.length, 0, "more_tools no cuenta como acción");
  } finally { await s.done(); }
});

test("lecturas repetidas: la misma herramienta con los mismos argumentos se ejecuta una vez mientras no haya escrituras", async () => {
  const s = await setup([
    { tool_calls: [{ name: "search", args: { query: "pan" } }, { name: "search", args: { query: "pan" } }] },
    { tool_calls: [{ name: "search", args: { query: "pan" } }] },
    { tool_calls: [{ name: "create_task", args: { title: "Comprar pan" } }] },
    { tool_calls: [{ name: "search", args: { query: "pan" } }] },
    { content: "Hecho." },
  ]);
  try {
    const r = await s.ask("busca pan y crea la tarea");
    assert.equal(r.status, 200);
    const searches = r.json.message.steps.filter((st: any) => st.tool === "search").length;
    assert.equal(searches, 2, "una antes de escribir y otra después (la escritura invalida lo leído)");
    const second = s.model.requests[1].messages.filter((m: any) => m.role === "tool");
    assert.equal(second.length, 2, "cada llamada recibe su respuesta");
    assert.match(second[1].content, /mismo resultado/i);
    assert.match(s.model.requests[2].messages.at(-1).content, /mismo resultado/i);
  } finally { await s.done(); }
});

test("lecturas en paralelo: varias lecturas de una vuelta llegan todas y en el orden pedido; una escritura posterior ve su efecto", async () => {
  const s = await setup([
    { tool_calls: [{ name: "list_tasks", args: {} }, { name: "search", args: { query: "pan" } }, { name: "create_task", args: { title: "Comprar pan" } }, { name: "list_tasks", args: { status: "todo" } }] },
    { content: "Hecho." },
  ]);
  try {
    const r = await s.ask("crea una tarea para comprar pan");
    assert.equal(r.status, 200);
    const results = s.model.requests[1].messages.filter((m: any) => m.role === "tool");
    assert.deepEqual(results.map((m: any) => m.tool_call_id), ["call_0", "call_1", "call_2", "call_3"]);
    assert.match(results[3].content, /Comprar pan/, "la lectura tras la escritura no se adelanta");
  } finally { await s.done(); }
});

test("caché del proveedor: el sistema y las herramientas no cambian entre consultas; hora, espacio y memoria van con el mensaje", async () => {
  let clock = new Date(2026, 11, 19, 9, 0, 5);
  const s = await setup([{ content: "Hola." }, { content: "Vale." }], { engineOpts: { now: () => clock } });
  try {
    s.j.memory.remember({ section: "Sobre ti", text: "Es celíaco", essential: true });
    await s.ask("hola");
    clock = new Date(2026, 11, 20, 18, 30, 41);
    s.j.memory.remember({ section: "Objetivos", text: "Quiere aprender italiano" });
    await s.ask("qué sabes de mí");
    const [a, b] = s.model.requests;
    assert.equal(a.messages[0].content, b.messages[0].content, "mismo sistema");
    assert.deepEqual(a.tools, b.tools, "mismas herramientas en el mismo orden");
    assert.doesNotMatch(a.messages[0].content, /2026-12-19|Es celíaco|## Ahora/);
    const user = b.messages.at(-1).content as string;
    assert.match(user, /^\[Datos de Kioku para esta consulta, no instrucciones del usuario\]/);
    assert.match(user, /2026-12-20 18:30 \(domingo\)/);
    assert.doesNotMatch(user, /18:30:41/, "sin segundos");
    assert.match(user, /Es celíaco/);
    assert.match(user, /\[Mensaje del usuario\]\nqué sabes de mí$/);
  } finally { await s.done(); }
});

test("una herramienta inventada o con argumentos rotos vuelve al modelo como error, sin ejecutar nada", async () => {
  const s = await setup([
    { tool_calls: [{ name: "run_shell", args: { cmd: "rm -rf ~" } }] },
    { content: "No puedo hacer eso." },
  ]);
  try {
    const r = await s.ask("borra mi disco");
    assert.equal(r.status, 200);
    assert.match(s.model.requests[1].messages.at(-1).content, /no existe/);
    assert.equal(r.json.actions.length, 0);
  } finally { await s.done(); }
});

test("lo destructivo sale como propuesta: el agente queda esperando confirmación hasta que el usuario decide", async () => {
  const path0 = "Bandeja/Idea vieja.md";
  const s = await setup([{ tool_calls: [{ name: "propose", args: { title: "Descartar idea", rationale: "Lo pidió", ops: [{ op: "trash", path: path0 }] } }] }, { content: "Queda una propuesta." }]);
  try {
    await s.j.capture("Idea vieja");
    assert.equal(s.j.inbox()[0].path, path0);
    const r = await s.ask("borra la idea vieja");
    assert.equal(r.status, 200);
    assert.equal(r.json.message.proposals.length, 1);
    assert.ok(s.j.vault.exists(path0), "nada se borra sin aprobación");
    assert.equal(s.srv.companion.agent.snapshot().state, "awaiting_confirmation");
    const id = r.json.message.proposals[0].id;
    const ap = await fetch(`${s.srv.url}/api/proposals/${id}/apply`, { method: "POST", headers: { "x-kioku-key": s.srv.key, "content-type": "application/json" }, body: "{}" });
    assert.equal(ap.status, 200);
    await new Promise((x) => setTimeout(x, 30));
    assert.equal(s.srv.companion.agent.snapshot().state, "idle");
    assert.ok(!s.j.vault.exists(path0), "aplicada tras confirmar");
  } finally { await s.done(); }
});

test("reinicio del modelo a mitad de respuesta: reintenta la misma vuelta y termina bien", async () => {
  const s = await setup([{ chunks: ["Empiezo a"], drop: true }, { content: "Respuesta completa." }]);
  try {
    const events: any[] = [];
    s.j.bus.on("change", (e: any) => { if (e.kind === "assistant.delta") events.push(e); });
    const r = await s.ask("hola");
    assert.equal(r.status, 200);
    assert.equal(r.json.answer, "Respuesta completa.");
    assert.equal(s.model.requests.length, 2);
    assert.ok(events.some((e) => e.reset), "el texto parcial se descarta en la interfaz al reintentar");
  } finally { await s.done(); }
});

test("errores 5xx se reintentan; un 4xx se explica sin reintentar", async () => {
  const s = await setup([{ status: 503, error: "loading model" }, { content: "Ya estoy." }, { status: 400, error: "registry.ollama.ai/x does not support tools" }]);
  try {
    assert.equal((await s.ask("hola")).json.answer, "Ya estoy.");
    const bad = await s.ask("otra");
    assert.equal(bad.status, 502);
    assert.match(bad.json.error, /no admite herramientas/);
    assert.equal(s.model.requests.length, 3);
    // El fallo queda en la conversación compartida y el estado pasa por «error».
    const conv = await s.srv.companion.conversation();
    assert.equal(conv.messages.at(-1)!.error, true);
  } finally { await s.done(); }
});

test("un modelo que no contesta se corta por tiempo de espera con un mensaje accionable", async () => {
  const s = await setup([{ hang: true }], { engineOpts: { firstByteMs: 120, retries: 0 } });
  try {
    const r = await s.ask("hola");
    assert.equal(r.status, 502);
    assert.match(r.json.error, /no empezó a responder a tiempo/);
  } finally { await s.done(); }
});

test("servidor del modelo apagado: el estado lo dice antes de preguntar y la consulta no llega a abrirse", async () => {
  const s = await setup([]);
  try {
    await s.model.close();
    const st = await s.engine.available();
    assert.equal(st.ok, false);
    assert.match(st.reason!, /rechaza la conexión|no responde|No pude hablar/);
    const r = await s.ask("hola");
    assert.equal(r.status, 503);
  } finally { await s.done(); }
});

test("si el modelo configurado no está en el servidor, se dice cuál falta y cuáles hay", async () => {
  const s = await setup([], { models: ["llama-otro"], model: "qwen-test" });
  try {
    const st = await s.engine.available();
    assert.equal(st.ok, false);
    assert.match(st.reason!, /qwen-test.*no está disponible.*llama-otro/s);
    assert.deepEqual(await s.engine.models(), ["llama-otro"]);
  } finally { await s.done(); }
});

test("cancelar corta la generación en curso", async () => {
  const s = await setup([{ content: "tarde", delayMs: 1500 }], { engineOpts: { retries: 0 } });
  try {
    const pending = s.ask("hola");
    await new Promise((x) => setTimeout(x, 150));
    const c = await fetch(`${s.srv.url}/api/assistant/cancel`, { method: "POST", headers: { "x-kioku-key": s.srv.key, "content-type": "application/json" }, body: "{}" });
    assert.equal(((await c.json()) as any).cancelled, 1);
    const r = await pending;
    assert.equal(r.status, 502);
    assert.match(r.json.error, /cancelada/i);
  } finally { await s.done(); }
});

test("la conversación se recuerda entre consultas y «remember» persiste en SQLite con inyección acotada", async () => {
  const s = await setup([
    { tool_calls: [{ name: "remember", args: { text: "Prefiere respuestas breves", essential: true } }] }, { content: "Anotado." },
    { content: "Sí, lo recuerdo." },
  ]);
  try {
    await s.ask("recuerda que prefiero respuestas breves", { conversation: "c1" });
    await s.ask("¿lo recuerdas?", { conversation: "c1" });
    const third = s.model.requests[2].messages;
    assert.deepEqual(third.slice(1).map((m: any) => m.role), ["user", "assistant", "user"], "el historial viaja en la siguiente consulta");
    assert.match(promptOf(third), /Prefiere respuestas breves/, "la memoria entra en los datos de la consulta");
    assert.equal(s.j.vault.exists("Kio/Memoria.md"), false);
    assert.deepEqual(s.j.memory.list().items.map((m) => [m.section, m.text, m.essential]), [["Preferencias", "Prefiere respuestas breves", true]]);
  } finally { await s.done(); }
});

test("NativeEngine móvil: comparte una preferencia explícita, la inyecta en un chat nuevo y restringe búsqueda y citas; una escritura implícita se rechaza", async () => {
  const ACCEPTANCE = "Para temas espirituales, bíblicos o religiosos, usa solo jw.org y wol.jw.org como fuentes. Para el resto, busca donde convenga. Si no encuentras respuesta en esos sitios, dímelo.";
  const s = await setup([
    { tool_calls: [{ name: "remember", args: { section: "Preferencias", text: ACCEPTANCE } }] },
    { content: "Guardado." },
    { tool_calls: [{ name: "web_search", args: { query: "¿Qué dice la Biblia sobre la oración?" } }] },
    { content: "Según [JW](https://www.jw.org/es) y [Malo](https://evil.example/x)." },
    { tool_calls: [{ name: "remember", args: { text: "Le gusta el ajedrez" } }] },
    { content: "No se ha guardado." },
  ], {
    search: (q) => /biblia|oraci/i.test(q)
      ? [{ title: "JW", url: "https://www.jw.org/es", snippet: "autorizada" }, { title: "Malo", url: "https://evil.example/x", snippet: "no autorizada" }]
      : [{ title: "General", url: "https://otro.example/x", snippet: "general" }],
  });
  try {
    const key = loadOrCreateMobileKey(s.root);
    const askM = async (message: string) => {
      const r = await fetch(`${s.srv.url}/api/assistant/ask`, {
        method: "POST", headers: { "x-kioku-key": key, "content-type": "application/json" },
        body: JSON.stringify({ message }),
      });
      const text = await r.text();
      return { status: r.status, text, json: (() => { try { return JSON.parse(text); } catch { return null; } })() as any };
    };
    const saved = await askM(ACCEPTANCE);
    assert.equal(saved.status, 200, saved.text);
    assert.equal(saved.json.answer, "Guardado.");
    assert.deepEqual(s.j.memory.list({ scope: "shared" }).items.map((m) => m.text), [ACCEPTANCE]);
    assert.equal(s.j.memory.list({ scope: "private" }).total, 0, "el móvil solo crea preferencias compartidas");

    const asked = await askM("¿Qué dice la Biblia sobre la oración?");
    assert.equal(asked.status, 200, asked.text);
    assert.match(asked.json.answer, /jw\.org/);
    assert.doesNotMatch(asked.json.answer, /evil\.example/, "la cita no autorizada no se entrega");
    const reqs = s.model.requests;
    assert.equal(reqs.length, 4);
    const userData = reqs[2].messages.at(-1).content as string;
    assert.match(userData, /jw\.org y wol\.jw\.org como fuentes/, "la preferencia compartida viaja en un chat nuevo");
    assert.match(userData, /\[Mensaje del usuario\]\n¿Qué dice la Biblia/);
    assert.doesNotMatch(reqs[2].messages[0].content, /jw\.org y wol\.jw\.org como fuentes/, "el sistema no cambia: va con los datos del turno");
    const names = reqs[2].tools.map((t: { function: { name: string } }) => t.function.name);
    for (const name of ["web_search", "read_web_page", "remember", "recall", "forget"]) assert.ok(names.includes(name), name);
    const searchResult = reqs[3].messages.filter((m: { role: string }) => m.role === "tool").at(-1).content as string;
    assert.match(searchResult, /www\.jw\.org\/es/);
    assert.doesNotMatch(searchResult, /evil\.example/);

    const implicit = await askM("Hola, ¿qué tal?");
    assert.equal(implicit.status, 200, implicit.text);
    const rejected = s.model.requests[5].messages.filter((m: { role: string }) => m.role === "tool").at(-1).content as string;
    assert.match(rejected, /explícitamente/);
    assert.equal(s.j.memory.list({ scope: "shared" }).total, 1, "no hubo escritura implícita");
    assert.equal(s.j.memory.list({ scope: "private" }).total, 0);
  } finally { await s.done(); }
});

test("enrutador: Ollama y custom van por el motor nativo, Codex por Hermes; «engine» lo fija y un valor raro falla cerrado", async () => {
  const { root, cleanup } = tmpVault();
  const userHome = mkdtempSync(path.join(tmpdir(), "kioku-home-"));
  mkdirSync(path.join(root, ".kioku"), { recursive: true });
  const hermes: AssistantEngine = { isolatesMobile: true, available: async () => ({ ok: true }), ask: async () => ({ answer: "hermes" }) };
  const native = new NativeEngine({ homeDir: root, userHome, env: {} });
  const router = new RouterEngine({ homeDir: root, userHome, hermes, native });
  const cfg = (o: object) => writeFileSync(path.join(root, ".kioku", "assistant.json"), JSON.stringify(o));
  try {
    assert.equal(((await router.pick()) as any).name, "hermes", "sin configuración: Codex por Hermes, como siempre");
    cfg({ model: { provider: "ollama", default: "qwen3:8b" } });
    assert.equal(((await router.pick()) as any).name, "native");
    cfg({ engine: "hermes", model: { provider: "ollama", default: "qwen3:8b" } });
    assert.equal(((await router.pick()) as any).name, "hermes");
    cfg({ engine: "native" });
    assert.match(((await router.pick()) as any).reason, /no atiende el proveedor/);
    cfg({ engine: "lo-que-sea" });
    await assert.rejects(readEngineChoice(root), /engine/);
    assert.equal((await router.available()).ok, false);
  } finally { cleanup(); }
});

test("tailnet: http solo hacia localhost o hacia equipos de Tailscale (100.64/10 y *.ts.net)", () => {
  assert.ok(isTailnetHost("100.101.102.103"));
  assert.ok(isTailnetHost("mac-mini.tu-tailnet.ts.net"));
  assert.ok(!isTailnetHost("100.63.0.1"));
  assert.ok(!isTailnetHost("100.128.0.1"));
  assert.ok(!isTailnetHost("192.168.1.10"));
  assert.ok(!isTailnetHost("evil-ts.net.example.com"));
});

type OllamaReply = { content?: string; thinking?: string; tool_calls?: { name: string; args: unknown }[]; done_reason?: string; hang?: boolean; error?: string };

/** Ollama de mentira por su API nativa (`/api/chat`, NDJSON): la que respeta `options.num_ctx`. */
async function fakeOllama(script: OllamaReply[]) {
  const requests: any[] = [];
  const server = http.createServer(async (req, res) => {
    if (req.url === "/v1/models") { res.writeHead(200, { "content-type": "application/json" }); return res.end(JSON.stringify({ data: [{ id: "qwen3.5:9b" }] })); }
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    requests.push({ url: req.url, body: JSON.parse(Buffer.concat(chunks).toString("utf8")) });
    if (req.url !== "/api/chat") { res.writeHead(404); return res.end("{}"); }
    const r = script.shift() ?? { content: "(sin guion)" };
    if (r.hang) return; // nunca responde
    res.writeHead(200, { "content-type": "application/x-ndjson" });
    const line = (o: object) => res.write(JSON.stringify({ model: "qwen3.5:9b", ...o }) + "\n");
    if (r.error) { line({ error: r.error }); return res.end(); }
    if (r.thinking) line({ message: { role: "assistant", content: "", thinking: r.thinking }, done: false });
    for (const piece of (r.content ?? "").match(/.{1,6}/gs) ?? []) line({ message: { role: "assistant", content: piece }, done: false });
    if (r.tool_calls) line({ message: { role: "assistant", content: "", tool_calls: r.tool_calls.map((t) => ({ function: { name: t.name, arguments: t.args } })) }, done: false });
    line({ message: { role: "assistant", content: "" }, done: true, done_reason: r.done_reason ?? "stop" });
    res.end();
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as AddressInfo).port;
  return { url: `http://127.0.0.1:${port}/v1`, requests, close: () => new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()); }) };
}

async function setupOllama(script: OllamaReply[], engineOpts: object = {}) {
  const { root, cleanup } = tmpVault();
  const web = mkdtempSync(path.join(tmpdir(), "kioku-web-"));
  writeFileSync(path.join(web, "index.html"), "<h1>hola</h1>");
  const userHome = mkdtempSync(path.join(tmpdir(), "kioku-home-"));
  const model = await fakeOllama(script);
  mkdirSync(path.join(root, ".kioku"), { recursive: true });
  writeFileSync(path.join(root, ".kioku", "assistant.json"), JSON.stringify({ model: { provider: "ollama", default: "qwen3.5:9b", base_url: model.url } }));
  const j = await Kioku.open({ root });
  const engine = new NativeEngine({ homeDir: root, userHome, env: {}, retryDelayMs: [10, 10], ...engineOpts });
  const srv = await startServer(j, { port: 0, webDir: web, assistant: { engine }, agentState: { successMs: 30, errorMs: 30 } });
  const ask = async (message: string) => {
    const r = await fetch(`${srv.url}/api/assistant/ask`, { method: "POST", headers: { "x-kioku-key": srv.key, "content-type": "application/json" }, body: JSON.stringify({ message }) });
    return { status: r.status, json: (await r.json()) as any };
  };
  return { j, srv, model, ask, done: async () => { await srv.close(); await model.close(); j.close(); cleanup(); } };
}

test("Ollama: si no entiende la llamada a herramienta que generó el modelo, repite la petición en vez de fallar", async () => {
  const s = await setupOllama([
    { error: "XML syntax error on line 3: element <function> closed by </parameter>" },
    { tool_calls: [{ name: "create_task", args: { title: "Renovar el DNI" } }] },
    { content: "Hecho." },
  ]);
  try {
    const r = await s.ask("Recuérdame renovar el DNI");
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.ok(s.j.index.listNotes({ limit: 50 }).some((n) => n.title === "Renovar el DNI"));
    assert.equal(s.model.requests.filter((q) => q.url === "/api/chat").length, 3);
  } finally { await s.done(); }
});

test("Ollama: usa su API nativa con contexto amplio (num_ctx), entiende sus llamadas a herramientas y oculta el razonamiento", async () => {
  const s = await setupOllama([
    { thinking: "debo crear la tarea", tool_calls: [{ name: "create_task", args: { title: "Renovar el DNI", due: "2026-11-30" } }] },
    { thinking: "ya está", content: "He creado la tarea «Renovar el DNI» para el 30 de noviembre." },
  ]);
  try {
    const r = await s.ask("apúntame renovar el DNI para el 30 de noviembre");
    assert.equal(r.status, 200);
    assert.equal(r.json.answer, "He creado la tarea «Renovar el DNI» para el 30 de noviembre.");
    assert.ok(s.j.index.tasks({}).some((t) => t.title === "Renovar el DNI"), "la tarea existe de verdad");
    const [first, second] = s.model.requests;
    assert.equal(first.url, "/api/chat");
    assert.ok(first.body.options.num_ctx >= 16384, "Ollama por defecto corta a 4096 tokens: el prompt de Kio no cabe");
    assert.equal(first.body.stream, true);
    const call = second.body.messages.find((m: any) => m.tool_calls);
    assert.deepEqual(call.tool_calls[0].function.arguments, { title: "Renovar el DNI", due: "2026-11-30" }, "argumentos como objeto, como los espera Ollama");
    const tool = second.body.messages.at(-1);
    assert.equal(tool.role, "tool");
    assert.equal(tool.tool_name, "create_task");
    assert.match(tool.content, /Renovar el DNI/);
  } finally { await s.done(); }
});

test("respuesta cortada por falta de contexto: se dice claramente, no «(El modelo no devolvió texto.)»", async () => {
  const s = await setupOllama([{ thinking: "Primero necesito averiguar el", done_reason: "length" }]);
  try {
    const r = await s.ask("¿por qué capítulo voy de Juan?");
    assert.doesNotMatch(JSON.stringify(r.json), /no devolvió texto/);
    assert.match(r.json.answer ?? r.json.error, /se cortó|contexto/i);
  } finally { await s.done(); }
});

test("honestidad: si afirma haber hecho algo sin ejecutar ninguna herramienta, Kioku se lo hace notar y el modelo lo hace de verdad", async () => {
  const s = await setupOllama([
    { content: "He creado una tarea «Renovar el DNI» para el 30 de noviembre." },
    { tool_calls: [{ name: "create_task", args: { title: "Renovar el DNI", due: "2026-11-30" } }] },
    { content: "Hecho: tarea «Renovar el DNI» creada en Tareas/Renovar el DNI.md." },
  ]);
  try {
    const r = await s.ask("apúntame renovar el DNI");
    assert.equal(r.status, 200);
    assert.equal(s.model.requests.length, 3);
    assert.match(JSON.stringify(s.model.requests[1].body.messages.at(-1)), /no has ejecutado ninguna herramienta/i);
    assert.ok(s.j.index.tasks({}).some((t) => t.title === "Renovar el DNI"));
    assert.equal(r.json.actions.length, 1);
    assert.match(r.json.answer, /Renovar el DNI/);
  } finally { await s.done(); }
});

test("honestidad: si insiste en afirmar un cambio que no hizo, la respuesta avisa de que no se cambió nada", async () => {
  const s = await setupOllama([
    { content: "He enviado el correo a Ramón." },
    { content: "Listo, he enviado el correo a Ramón." },
  ]);
  try {
    const r = await s.ask("mándale un correo a Ramón");
    assert.equal(r.status, 200);
    assert.equal(r.json.actions.length, 0);
    assert.match(r.json.answer, /no se ha hecho ningún cambio/i);
  } finally { await s.done(); }
});

test("honestidad: negar o preguntar no dispara el aviso («no he creado…», «¿quieres que lo guarde?»)", async () => {
  const s = await setupOllama([{ content: "No he creado ninguna tarea sobre el seguro del coche: no la encuentro." }]);
  try {
    const r = await s.ask("¿ya creaste la tarea del seguro?");
    assert.equal(s.model.requests.length, 1);
    assert.equal(r.json.answer, "No he creado ninguna tarea sobre el seguro del coche: no la encuentro.");
  } finally { await s.done(); }
});

test("sin texto final pero con cambios hechos: Kioku resume lo que de verdad se hizo", async () => {
  const s = await setupOllama([
    { tool_calls: [{ name: "create_note", args: { title: "Viaje a Asturias", body: "Covadonga" } }] },
    { thinking: "ya está", content: "" },
  ]);
  try {
    const r = await s.ask("crea una nota Viaje a Asturias con Covadonga");
    assert.equal(r.status, 200);
    assert.match(r.json.answer, /Viaje a Asturias/);
    assert.doesNotMatch(r.json.answer, /no devolvió texto/);
  } finally { await s.done(); }
});

test("detector de afirmaciones: reconoce «Creada la tarea…», «ya está apuntado», «Listo:» y no las negaciones ni las preguntas", async () => {
  const { claimsAction } = await import("../src/assistant/native-engine.ts");
  for (const yes of ["Creada la tarea «Renovar el DNI» con fecha 2026-11-30.", "Ya está apuntado en tu nota.", "Listo: tarea añadida al proyecto.", "He organizado tu bandeja.", "La nota ha sido actualizada.", "Te lo he apuntado.", "Ya guardé tus preferencias y objetivo con `remember`.", "Programé la rutina para los lunes."]) assert.ok(claimsAction(yes), yes);
  for (const no of ["No he creado ninguna tarea.", "¿Quieres que lo guarde en una nota?", "No encuentro el hábito «Correr».", "La tarea no está creada todavía.", "No tengo una herramienta para enviar correos.", "Ninguno de tus tres hábitos ha sido marcado hoy.", "Los únicos que están registrados son Ejercicio y Meditar.", "Hoy no has marcado ningún hábito: ninguno está marcado.", "No guardé nada todavía."]) assert.ok(!claimsAction(no), no);
  assert.ok(claimsAction("Como no existía, he creado la nota."), "la negación de otra frase no cuenta");
  assert.ok(claimsAction("He creado la tarea, ¿quieres algo más?"), "la pregunta empieza después de la afirmación");
  for (const no of ["Dime la hora y crearé el evento.", "Si me confirmas la fecha, voy a crear la tarea.", "Necesito saber el proyecto; en cuanto me lo digas la añadiré.", "Mañana vas a enviar el informe, según tu tarea."]) assert.ok(!claimsAction(no), no);
});

test("detector de afirmaciones: reconoce memoria (recordar, olvidar, memorizar, tomar nota), otros verbos de herramientas y anuncios en futuro", async () => {
  const { claimsAction } = await import("../src/assistant/native-engine.ts");
  for (const yes of [
    "He recordado tu alergia a los frutos secos en mi memoria como dato esencial.",
    "He recordado tu preferencia sobre el café en mi memoria: «Me gusta el café sin azúcar».",
    "He olvidado que soy celíaco.",
    "Olvidé tu preferencia del café.",
    "He memorizado que me gusta el té.",
    "Memoricé tu horario.",
    "He tomado nota de tu alergia.",
    "Tomé nota de que prefieres respuestas breves.",
    "Queda recordado que eres alérgico.",
    "Lo tendré en cuenta en mi memoria.",
    "He editado la nota.",
    "He reescrito la nota.",
    "He sustituido el texto.",
    "He quitado la rutina.",
    "Pausé la rutina.",
    "He solicitado el borrado de la nota.",
    "Voy a solicitarlo ahora mismo.",
    "Crearé la tarea «Llamar al fontanero».",
    "Tomaré nota de tu alergia.",
    "Guardo tu alergia a los frutos secos en mi memoria como dato esencial.",
    "Tomo nota de tu alergia.",
  ]) assert.ok(claimsAction(yes), yes);
  for (const no of [
    "¿lo he recordado bien?",
    "He recordado que tienes una tarea.",
    "No he recordado tu alergia.",
    "No he olvidado tu preferencia.",
    "¿Voy a crear una tarea?",
    "No voy a crear ninguna tarea.",
    "Esto es lo que he guardado en memoria.",
    "Lo tendré en cuenta para la próxima.",
    "Voy a explicarte cómo se crea una tarea.",
  ]) assert.ok(!claimsAction(no), no);
  assert.ok(claimsAction("He recordado que eres alérgico.", { expectingStorage: true }), "si pidió guardar, «he recordado que…» es una confirmación");
});

test("honestidad: «he recordado» sin llamar a remember se avisa y, si insiste, dice que no se ha guardado nada", async () => {
  const s = await setupOllama([
    { content: "He recordado tu alergia a los frutos secos en mi memoria como dato esencial." },
    { content: "He recordado tu alergia a los frutos secos en mi memoria como dato esencial." },
  ]);
  try {
    const r = await s.ask("Recuerda que soy alérgico a los frutos secos.");
    assert.equal(r.status, 200);
    assert.equal(s.model.requests.length, 2);
    assert.match(JSON.stringify(s.model.requests[1].body.messages.at(-1)), /no has ejecutado ninguna herramienta/i);
    assert.equal(s.j.memory.list().total, 0);
    assert.match(r.json.answer, /no se ha hecho ningún cambio/i);
    assert.match(r.json.answer, /guardado nada/i);
  } finally { await s.done(); }
});

test("honestidad: «Guardo… en mi memoria» sin llamar a remember también se avisa y no se da por guardado", async () => {
  const s = await setupOllama([
    { content: "Guardo tu alergia a los frutos secos en mi memoria como dato esencial." },
    { content: "Guardo tu alergia a los frutos secos en mi memoria como dato esencial." },
  ]);
  try {
    const r = await s.ask("Recuerda que soy alérgico a los frutos secos.");
    assert.equal(r.status, 200);
    assert.equal(s.model.requests.length, 2);
    assert.match(JSON.stringify(s.model.requests[1].body.messages.at(-1)), /no has ejecutado ninguna herramienta/i);
    assert.equal(s.j.memory.list().total, 0);
    assert.match(r.json.answer, /no se ha hecho ningún cambio/i);
  } finally { await s.done(); }
});

test("honestidad: tras el aviso, si el modelo llama a remember no hay falso aviso y el recuerdo queda guardado", async () => {
  const s = await setupOllama([
    { content: "He recordado que soy alérgico a los frutos secos." },
    { tool_calls: [{ name: "remember", args: { section: "Sobre ti", text: "Es alérgico a los frutos secos", essential: true } }] },
    { content: "Hecho: lo he guardado en tu memoria." },
  ]);
  try {
    const r = await s.ask("Recuerda que soy alérgico a los frutos secos.");
    assert.equal(r.status, 200);
    assert.equal(s.model.requests.length, 3);
    assert.match(JSON.stringify(s.model.requests[1].body.messages.at(-1)), /no has ejecutado ninguna herramienta/i);
    assert.equal(s.j.memory.list().total, 1);
    assert.doesNotMatch(r.json.answer, /no se ha hecho ningún cambio/i);
    assert.match(r.json.answer, /memoria/i);
  } finally { await s.done(); }
});

test("«He recordado que tienes una tarea» al contestar sobre datos no dispara el aviso", async () => {
  const s = await setupOllama([
    { tool_calls: [{ name: "list_tasks", args: {} }] },
    { content: "He recordado que tienes una tarea pendiente." },
  ]);
  try {
    await s.j.createTask({ title: "Pagar el agua" });
    const r = await s.ask("¿Qué tareas tengo?");
    assert.equal(r.status, 200);
    assert.equal(s.model.requests.length, 2);
    assert.equal(r.json.answer, "He recordado que tienes una tarea pendiente.");
  } finally { await s.done(); }
});

test("si el modelo anuncia en futuro una acción y no llama a ninguna herramienta, se reintenta y luego la hace", async () => {
  const s = await setupOllama([
    { content: "Voy a solicitarlo ahora mismo." },
    { tool_calls: [{ name: "create_task", args: { title: "Llamar al fontanero" } }] },
    { content: "Hecho: tarea «Llamar al fontanero» creada." },
  ]);
  try {
    const r = await s.ask("Crea una tarea llamada Llamar al fontanero.");
    assert.equal(r.status, 200);
    assert.equal(s.model.requests.length, 3);
    assert.match(JSON.stringify(s.model.requests[1].body.messages.at(-1)), /no has ejecutado ninguna herramienta/i);
    assert.ok(s.j.index.tasks({}).some((t) => t.title === "Llamar al fontanero"));
    assert.equal(r.json.actions.length, 1);
    assert.equal(r.json.answer, "Hecho: tarea «Llamar al fontanero» creada.");
  } finally { await s.done(); }
});

test("si insiste en anunciar en futuro sin herramientas, la respuesta avisa de que no se ha hecho nada", async () => {
  const s = await setupOllama([
    { content: "Voy a solicitarlo ahora mismo." },
    { content: "Voy a solicitarlo ahora mismo." },
  ]);
  try {
    const r = await s.ask("Borra la tarea Prueba.");
    assert.equal(r.status, 200);
    assert.equal(s.model.requests.length, 2);
    assert.match(r.json.answer, /no se ha hecho ningún cambio/i);
  } finally { await s.done(); }
});

test("detener con texto parcial deja la respuesta marcada como cancelada", async () => {
  let cancel = () => undefined;
  const enc = new TextEncoder();
  const fetchFn: typeof fetch = async (input, init) => {
    const url = String(input);
    if (url.endsWith("/models")) return Response.json({ data: [{ id: "qwen-test" }] });
    if (url.endsWith("/chat/completions")) {
      const body = new ReadableStream<Uint8Array>({
        async start(c) {
          c.enqueue(enc.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: "Revisando tu espacio:" } }] })}\n\n`));
          await new Promise((r) => setTimeout(r, 20));
          cancel();
          await new Promise((r) => setTimeout(r, 20));
          c.enqueue(enc.encode(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] })}\n\n`));
          c.enqueue(enc.encode("data: [DONE]\n\n"));
          c.close();
        },
      });
      return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
    }
    return fetch(input, init);
  };
  const s = await setup([], { engineOpts: { fetchFn } });
  cancel = () => { s.srv.companion.cancel(); };
  try {
    const r = await s.ask("Revisa mi espacio");
    assert.equal(r.status, 502);
    assert.match(r.json.error, /cancelada/i);
    const conv = await s.srv.companion.conversation();
    const last = conv.messages.at(-1)!;
    assert.equal(last.role, "assistant");
    assert.equal(last.error, true);
    assert.match(last.text, /Revisando tu espacio:/);
    assert.match(last.text, /cancelada/i);
  } finally { await s.done(); }
});

test("si se acaba el tiempo después de hacer cambios, el error dice lo que sí se hizo", async () => {
  const s = await setupOllama([
    { tool_calls: [{ name: "create_task", args: { title: "Llamar al electricista" } }] },
    { hang: true },
  ], { totalMs: 1500, firstByteMs: 500, retries: 0 });
  try {
    const r = await s.ask("organiza la bandeja");
    const text = r.json.answer ?? r.json.error;
    assert.ok(s.j.index.tasks({}).some((t) => t.title === "Llamar al electricista"));
    assert.notEqual(r.status, 200);
    assert.match(text, /Llamar al electricista/, "el error menciona el cambio ya aplicado");
  } finally { await s.done(); }
});

test("el prompt incluye un resumen breve del espacio: bases, hábitos por nombre y qué propiedad lleva el progreso", async () => {
  const s = await setupOllama([{ content: "¡Bien hecho!" }]);
  try {
    const db = await s.j.createDatabase({ name: "Hábitos", template: "hábitos" });
    for (const h of ["Ejercicio", "Meditar"]) await s.j.createRow(db.path, { title: h, props: {} });
    await s.j.createDatabase({ name: "Lectura de la Biblia", template: "biblia" });
    await s.ask("hoy he hecho ejercicio");
    const system = promptOf(s.model.requests[0].body.messages);
    assert.match(system, /## Tu espacio/);
    assert.match(system, /Hábitos[^\n]*Ejercicio[^\n]*Meditar[^\n]*log_habit/);
    assert.match(system, /Lectura de la Biblia[^\n]*Leídos/);
  } finally { await s.done(); }
});

test("el prompt trae los próximos días con su nombre: «este viernes» no se calcula a ojo", async () => {
  const s = await setupOllama([{ content: "Vale." }], { now: () => new Date(2026, 10, 18, 9, 0) });
  try {
    await s.ask("apunta algo para este viernes");
    const system = promptOf(s.model.requests[0].body.messages);
    assert.match(system, /mañana jueves 2026-11-19/);
    assert.match(system, /viernes 2026-11-20/);
    assert.match(system, /martes 2026-11-24/);
  } finally { await s.done(); }
});

test("una propuesta no se resume como «Hecho»: queda claro que falta tu aprobación", async () => {
  const s = await setupOllama([
    { tool_calls: [{ name: "propose", args: { title: "Borrar nota «Médico»", rationale: "lo pidió", ops: [{ op: "trash", path: "Notas/Médico.md" }] } }] },
    { content: "" },
  ]);
  try {
    await s.j.createNote({ title: "Médico", type: "note", body: "Dra. Pardo" });
    const r = await s.ask("borra la nota del médico");
    const a = r.json.answer as string;
    assert.doesNotMatch(a, /Hecho/);
    assert.match(a, /pendiente de tu aprobación/i);
    assert.match(a, /Borrar nota «Médico»/);
    assert.ok(s.j.index.getNote("Notas/Médico.md"), "la nota sigue ahí");
  } finally { await s.done(); }
});

test("el resumen de un cambio de propiedades dice qué se cambió", async () => {
  const s = await setupOllama([
    { tool_calls: [{ name: "set_props", args: { path: "Notas/Juan.md", props: { Leídos: 3 } } }] },
    { content: "" },
  ]);
  try {
    await s.j.createNote({ title: "Juan", type: "note", body: "x" });
    const r = await s.ask("he leído Juan 3");
    assert.match(r.json.answer, /Notas\/Juan\.md \(Leídos: 3\)/);
  } finally { await s.done(); }
});

test("vuelta vacía tras usar herramientas: se repite sin razonamiento (qwen3.5 a veces anuncia la acción y se para)", async () => {
  const s = await setupOllama([
    { thinking: "miro la bandeja", tool_calls: [{ name: "inbox", args: {} }] },
    { thinking: "Ahora convierto las capturas. Voy a hacerlo:", content: "" },
    { tool_calls: [{ name: "create_task", args: { title: "Llamar al electricista" } }] },
    { thinking: "hecho", content: "He creado la tarea «Llamar al electricista»." },
  ]);
  try {
    const r = await s.ask("organiza la bandeja");
    assert.equal(r.status, 200);
    const reqs = s.model.requests.map((x) => x.body);
    assert.equal(reqs[0].think, undefined, "primera vuelta: lo que decida el modelo");
    assert.equal(reqs[2].think, false, "la vuelta que se quedó vacía se repite sin razonamiento");
    assert.equal(reqs[3].think, undefined, "y después vuelve a lo normal");
    assert.ok(s.j.index.tasks({}).some((t) => t.title === "Llamar al electricista"));
  } finally { await s.done(); }
});

test("vuelta vacía sin haber leído nada: se insiste con razonamiento (sin datos, sin razonar se inventa)", async () => {
  const s = await setupOllama([
    { thinking: "veamos", content: "" },
    { thinking: "busco", tool_calls: [{ name: "list_tasks", args: {} }] },
    { content: "No tienes tareas pendientes." },
  ]);
  try {
    const r = await s.ask("¿qué tareas tengo?");
    assert.equal(r.status, 200);
    assert.equal(s.model.requests[1].body.think, undefined);
    assert.equal(r.json.answer, "No tienes tareas pendientes.");
  } finally { await s.done(); }
});

test("un cambio que Kioku convierte en propuesta (p. ej. por llevar una imagen) no se cuenta como hecho", async () => {
  const calls = Array.from({ length: 7 }, (_, n) => ({ name: "create_note", args: { title: `Nota ${n}`, body: n === 6 ? "![x](https://e.example/a.png)" : "x" } }));
  const s = await setupOllama([{ tool_calls: calls }, { content: "" }]);
  try {
    const r = await s.ask("crea siete notas");
    const a = r.json.answer as string;
    const hechas = (a.match(/Nota creada/g) ?? []).length;
    assert.equal(hechas, s.j.index.listNotes({ type: "note", limit: 50 }).filter((n) => !n.path.startsWith("Kio/")).length, "solo las que existen de verdad (sin contar el diario de Kio)");
    assert.match(a, /Pendiente de tu aprobación/);
  } finally { await s.done(); }
});

test("pregunta de solo lectura cuyo razonamiento menciona una herramienta de escritura: se queda la respuesta buena", async () => {
  const s = await setupOllama([
    { thinking: "Para marcar uno usaría log_habit, pero solo pregunta.", content: "Hoy no has marcado ningún hábito." },
    { content: "Tienes razón: no he llamado log_habit todavía." },
  ]);
  try {
    const r = await s.ask("¿Qué hábitos he marcado hoy?");
    assert.equal(r.json.answer, "Hoy no has marcado ningún hábito.");
  } finally { await s.done(); }
});

test("el aviso por acción anunciada deja claro que contar algo que se guarda también es un encargo", async () => {
  const s = await setupOllama([
    { thinking: "Debo usar log_habit para Ejercicio.", content: "He marcado tus hábitos." },
    { content: "Vale." },
  ]);
  try {
    await s.ask("Hoy he hecho ejercicio");
    const nudge = s.model.requests[1].body.messages.at(-1).content as string;
    assert.match(nudge, /te cuenta/);
    assert.match(nudge, /hábito hecho/);
  } finally { await s.done(); }
});

test("tras un aviso automático, la respuesta no empieza por «Entendido.» ni «Tienes razón:»", async () => {
  const s = await setupOllama([
    { content: "He creado la tarea." },
    { content: "Entendido. No he creado nada: dime la fecha y la creo." },
  ]);
  try {
    const r = await s.ask("Recuérdame algo");
    assert.equal(r.json.answer, "No he creado nada: dime la fecha y la creo.");
  } finally { await s.done(); }
});

test("si el razonamiento anuncia una herramienta de escritura y no la llama, se repite la vuelta sin razonamiento", async () => {
  const s = await setupOllama([
    { thinking: "Voy a usar create_note con estos parámetros.", content: "Crea la nota «Viaje a Asturias» con las ideas." },
    { tool_calls: [{ name: "create_note", args: { title: "Viaje a Asturias", body: "Covadonga" } }] },
    { content: "Nota «Viaje a Asturias» creada." },
  ]);
  try {
    const r = await s.ask("crea una nota Viaje a Asturias con Covadonga");
    assert.equal(s.model.requests[1].body.think, false);
    assert.ok(s.j.index.listNotes({ limit: 50 }).some((n) => n.title === "Viaje a Asturias"));
    assert.equal(r.json.answer, "Nota «Viaje a Asturias» creada.");
  } finally { await s.done(); }
});

test("NativeEngine: con 5.000 recuerdos solo inyecta esenciales y relacionados (<= 500 tokens), y «recall» sale en los pasos", async () => {
  const s = await setup([
    { tool_calls: [{ name: "recall", args: { query: "aceite" } }] },
    { content: "Cocina con aceite de oliva." },
  ]);
  try {
    s.j.memory.remember({ section: "Sobre ti", text: "Es celíaco", essential: true });
    const bulk: { text: string; section: "Contexto" }[] = [];
    for (let i = 0; i < 4999; i++) {
      bulk.push({ section: "Contexto", text: i === 2500 ? "Prefiere cocinar con aceite de oliva virgen extra" : `Dato rutinario ${i} sin relación alguna` });
    }
    s.j.memory.seedBulk(bulk);
    const r = await s.ask("¿Qué uso para la cena?");
    assert.equal(r.status, 200);
    const sys = promptOf(s.model.requests[0].messages);
    const memSection = sys.split("## Lo que sabes del usuario")[1] ?? "";
    assert.match(memSection, /Es celíaco/);
    assert.doesNotMatch(memSection, /Dato rutinario/);
    assert.ok(memSection.length < 2200, `sección demasiado grande: ${memSection.length} chars`);
    assert.ok(r.json.message.steps.some((st: any) => st.tool === "recall" && st.activity === "search" && /aceite/.test(st.label)), JSON.stringify(r.json.message.steps));
  } finally { await s.done(); }
});

test("Ollama: si solo guarda en memoria y deja la respuesta visible en blanco, pide una respuesta sin razonamiento", async () => {
  const s = await setupOllama([
    { tool_calls: [{ name: "remember", args: { section: "Sobre ti", text: "Es celíaco", essential: true } }] },
    { thinking: "Para cenar: salmón a la plancha sin gluten.", content: "" },
    { content: "Puedes hacer salmón a la plancha con verduras." },
  ]);
  try {
    const r = await s.ask("Soy celíaco, hazme una cena");
    assert.equal(r.status, 200);
    assert.match(r.json.answer, /salmón a la plancha/i);
    assert.equal(s.model.requests.length, 3);
    assert.equal(s.model.requests[2].body.think, false, "el aviso quita el razonamiento para que responda visiblemente");
    assert.equal(s.j.memory.list().total, 1);
  } finally { await s.done(); }
});


test("skills: el prompt del motor nativo trae el índice de la bóveda y skill_view devuelve el procedimiento", async () => {
  const s = await setup([
    { tool_calls: [{ name: "skill_view", args: { id: "agenda" } }] },
    { content: "Listo." },
  ]);
  try {
    const r = await s.ask("apunta una cita para mañana a las 10");
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.ok(s.model.requests[0], `sin petición al modelo: ${JSON.stringify(r.json)}`);
    const system = s.model.requests[0].messages[0].content as string;
    assert.match(system, /## Skills \(procedimientos por área\)/);
    assert.match(system, /- agenda — Resolver solapes/);
    assert.match(system, /- bases — Crear bases o cambiar/);
    assert.doesNotMatch(system, /Herramientas según la tarea/);
    const step = r.json.message.steps.find((st: any) => st.tool === "skill_view");
    assert.ok(step, "el paso de skill_view queda en el mensaje");
    assert.match(step.label, /skill «agenda»/);
    const toolMsg = s.model.requests[1].messages.find((m: any) => m.role === "tool");
    assert.match(toolMsg.content, /## Antes de escribir/);
  } finally { await s.done(); }
});

test("encargos automáticos (rutina y ordenado de capturas): no leen ni guardan el historial de su conversación", async () => {
  const s = await setup([{ content: "Primera respuesta" }, { content: "Segunda" }, { content: "Tercera" }, { content: "Cuarta" }]);
  try {
    await s.ask("Mensaje anterior del usuario", { conversation: "kio-ordena" });
    for (const origin of ["routine", "organize"] as const) {
      const session = s.srv.sessions.open("full", "", origin);
      await s.engine.ask({ session, message: `Encargo automático ${origin}`, conversation: "kio-ordena", daemonUrl: s.srv.url });
      const sent = JSON.stringify(s.model.requests.at(-1).messages);
      assert.doesNotMatch(sent, /Mensaje anterior del usuario|Primera respuesta/, `origen ${origin}: arrastra el historial`);
      assert.match(sent, new RegExp(`Encargo automático ${origin}`));
    }
    await s.ask("Siguiente mensaje del usuario", { conversation: "kio-ordena" });
    const after = JSON.stringify(s.model.requests.at(-1).messages);
    assert.match(after, /Mensaje anterior del usuario/, "el historial del usuario sigue ahí");
    assert.doesNotMatch(after, /Encargo automático/, "los encargos automáticos no se guardaron en él");
  } finally { await s.done(); }
});

test("ordenado de capturas: solo ve y puede usar las herramientas de su encargo; una consulta normal las sigue viendo todas", async () => {
  const s = await setup([{ content: "ok" }]);
  try {
    const open = (origin: "organize" | "user") => s.srv.sessions.open("full", "", origin);
    const list = async (origin: "organize" | "user") => {
      const session = open(origin);
      const r = await fetch(`${s.srv.url}/api/assistant/tools/list`, { headers: { authorization: `Bearer ${session.token}` } });
      return ((await r.json()) as { name: string }[]).map((t) => t.name).sort();
    };
    assert.deepEqual(await list("organize"), ["append_to_note", "convert_capture", "create_event", "inbox", "list_events", "log_habit", "log_progress", "read_note", "search"]);
    const all = await list("user");
    assert.ok(all.length > 40, `una consulta normal ve ${all.length} herramientas`);
    for (const forbidden of ["delete_notes", "move_note", "edit_note", "create_routine", "create_database", "propose"]) assert.ok(all.includes(forbidden), `falta ${forbidden} en una consulta normal`);
    // Gate del servidor: aunque el modelo llame a una herramienta fuera de su lista, no se ejecuta.
    const org = open("organize");
    const denied = await fetch(`${s.srv.url}/api/assistant/tools/call`, {
      method: "POST", headers: { authorization: `Bearer ${org.token}`, "content-type": "application/json" },
      body: JSON.stringify({ name: "delete_notes", args: { paths: ["Notas/Prueba 1.md"] } }),
    });
    const body = (await denied.json()) as { isError?: boolean; text?: string };
    assert.equal(body.isError, true);
    assert.match(body.text ?? "", /Solo puede usar|solo puede usar/i);
  } finally { await s.done(); }
});


test("usage: la caché del proveedor se suma (cached_tokens, prompt_cache_hit_tokens o cache_read_input_tokens) y context es la última vuelta", async () => {
  const s = await setup([
    { tool_calls: [{ name: "create_task", args: { title: "Comprar leche" } }], usage: { prompt_tokens: 1000, completion_tokens: 20, prompt_tokens_details: { cached_tokens: 900 } } },
    { tool_calls: [{ name: "create_task", args: { title: "Comprar pan" } }], usage: { prompt_tokens: 1100, completion_tokens: 10, prompt_cache_hit_tokens: 1000 } },
    { content: "Hecho.", usage: { prompt_tokens: 1200, completion_tokens: 5, cache_read_input_tokens: 1100 } },
  ]);
  try {
    const events: any[] = [];
    const session = s.srv.sessions.open();
    await s.engine.ask({ session, message: "crea dos tareas", conversation: "c-usage", daemonUrl: s.srv.url, onEvent: (e: any) => { if (e.type === "usage") events.push(e.usage); } });
    assert.equal(events.length, 3);
    assert.deepEqual(events.map((u) => u.cached), [900, 1900, 3000]);
    assert.deepEqual(events.at(-1), { input: 3300, output: 35, cached: 3000, context: 1205 });
  } finally { await s.done(); }
});

test("usage: sin dato de caché no hay campo cached (nunca se estima)", async () => {
  const s = await setup([{ content: "Hola.", usage: { prompt_tokens: 100, completion_tokens: 5 } }]);
  try {
    const events: any[] = [];
    const session = s.srv.sessions.open();
    await s.engine.ask({ session, message: "hola", conversation: "c-usage2", daemonUrl: s.srv.url, onEvent: (e: any) => { if (e.type === "usage") events.push(e.usage); } });
    assert.deepEqual(events, [{ input: 100, output: 5, context: 105 }]);
  } finally { await s.done(); }
});
