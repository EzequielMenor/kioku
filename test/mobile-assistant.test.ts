// Asistente desde el móvil: mismas herramientas y aprobaciones, pero con la privacidad del móvil ligada a CADA llamada de la sesión.
// Todo con bóvedas temporales, motor falso y las dos claves (completa y móvil); nunca datos reales.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Kioku } from "../src/core/kioku.ts";
import { startServer } from "../src/server/server.ts";
import { loadOrCreateMobileKey, revokeMobileKey } from "../src/server/key.ts";
import { mobileAllowed, mobileProposalVisible, mobileToolText } from "../src/server/mobile.ts";
import type { AssistantEngine, EngineInfo } from "../src/assistant/engine.ts";
import { tmpVault } from "./helpers.ts";

const KEY = "a".repeat(64);
const FM = (extra: string) => `---\nid: 01HX${Math.random().toString(36).slice(2, 8).toUpperCase().padEnd(22, "0")}\ncreated: 2026-10-27T00:00:00.000Z\n${extra}---\n`;
const SEED = {
  "Notas/Publica.md": FM("type: note\n") + "Texto público original.\n",
  "Privado/Secreto.md": FM("type: note\n") + "MARCASECRETA contenido reservado\n",
  "Privado/Proyecto oculto.md": FM("type: project\nstatus: active\n") + "MARCASECRETA proyecto\n",
  "Tareas/Tarea publica.md": FM("type: task\nstatus: todo\n") + "Hacer algo\n",
};

type AskInput = Parameters<AssistantEngine["ask"]>[0];
type Tool = (name: string, args?: unknown) => Promise<{ text: string; isError?: boolean; undoId?: string }>;
type Script = (i: AskInput, tool: Tool) => Promise<string>;

/** Motor falso: ejecuta un guion de llamadas a herramientas con el token de la sesión, como haría el puente MCP. */
function fakeEngine(script: Script, isolatesMobile = true, describe?: () => Promise<EngineInfo>) {
  const asked: { conversation: string; role: string }[] = [];
  const engine: AssistantEngine & { isolatesMobile?: boolean } = {
    describe,
    available: async () => ({ ok: true }),
    ask: async (i) => {
      if (describe) await i.authorizeModel?.(await describe());
      asked.push({ conversation: i.conversation, role: i.session.role });
      const tool: Tool = async (name, args = {}) => (await fetch(`${i.daemonUrl}/api/assistant/tools/call`, {
        method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${i.session.token}` }, body: JSON.stringify({ name, args }),
      })).json() as never;
      return { answer: await script(i, tool) };
    },
  };
  if (isolatesMobile) engine.isolatesMobile = true;
  return { engine, asked };
}

async function setup(opts: { script?: Script; isolates?: boolean; mobileExclude?: string[]; assistantExclude?: string[];
  noEngine?: boolean; organize?: boolean; describe?: () => Promise<EngineInfo> } = {}) {
  const { root, cleanup } = tmpVault(SEED);
  const web = mkdtempSync(path.join(tmpdir(), "kioku-web-"));
  writeFileSync(path.join(web, "index.html"), "<h1>hola</h1>");
  mkdirSync(path.join(root, ".kioku"), { recursive: true });
  const config = (name: string, exclude: string[]) => writeFileSync(path.join(root, ".kioku", name), JSON.stringify({ exclude }));
  config("mobile.json", opts.mobileExclude ?? ["Privado/"]);
  if (opts.assistantExclude) config("assistant.json", opts.assistantExclude);
  const j = await Kioku.open({ root });
  const fake = fakeEngine(opts.script ?? (async () => "ok"), opts.isolates ?? true, opts.describe);
  const srv = await startServer(j, { port: 0, webDir: web, key: KEY, organize: opts.organize,
    assistant: opts.noEngine ? undefined : { engine: fake.engine } });
  const mk = loadOrCreateMobileKey(root);
  const call = async (method: string, p: string, body?: unknown, key: string | null = mk, headers: Record<string, string> = {}) => {
    const r = await fetch(srv.url + p, {
      method, headers: { ...(key ? { "x-kioku-key": key } : {}), ...(body === undefined ? {} : { "content-type": "application/json" }), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await r.text();
    return { status: r.status, text, json: (() => { try { return JSON.parse(text); } catch { return null; } })() as any };
  };
  return { j, srv, root, mk, call, asked: fake.asked, config, done: async () => { await srv.close(); j.close(); cleanup(); } };
}

const ask = (s: Awaited<ReturnType<typeof setup>>, message = "hola", conversation?: string, key: string | null = s.mk) =>
  s.call("POST", "/api/assistant/ask", { message, ...(conversation ? { conversation } : {}) }, key);
const parse = (r: { text: string }) => JSON.parse(r.text);

// ───────── S3: el móvil habla con el asistente y la privacidad viaja con la sesión ─────────

test("captura móvil: el contexto solo identifica la nota abierta si es visible para el móvil y para Kio", async () => {
  const s = await setup({ assistantExclude: ["Tareas/"], script: async (i) => i.context ?? "" });
  try {
    const capture = async (path: string) => (await s.call("POST", "/api/assistant/ask", {
      message: "Ordena esto", surface: "capture", context: { path, route: `/nota/${path}` },
    })).json.answer;
    assert.match(await capture("Notas/Publica.md"), /Notas\/Publica.md/);
    assert.doesNotMatch(await capture("Privado/Secreto.md"), /Privado|Secreto/);
    assert.doesNotMatch(await capture("Tareas/Tarea publica.md"), /Tareas\/Tarea publica/);
    assert.notEqual((await s.call("GET", "/api/assistant/initiative")).status, 200);
  } finally { await s.done(); }
});

test("captura rápida móvil: guarda antes de Kio, deduplica y pide permiso persistente para el modelo externo", async () => {
  let model = "modelo-1";
  const s = await setup({
    organize: true,
    describe: async () => ({ engine: "native", provider: "custom", origin: "https://modelo.example", model, local: false }),
    script: async (i, tool) => {
      const target = /^- (.+\.md)$/m.exec(i.message)?.[1];
      assert.equal(i.session.role, "mobile");
      assert.equal(i.session.origin, "organize");
      assert.equal((await tool("read_note", { path: "Privado/Secreto.md" })).isError, true);
      assert.equal((await tool("convert_capture", { path: target, kind: "task", title: "Llamar a Marta" })).isError, undefined);
      return "Organizado";
    },
  });
  try {
    const capture = (id: string) => s.call("POST", "/api/mobile/quick-capture", { text: "t Llamar a Marta" }, s.mk, { "x-kioku-op": id });
    const organize = () => s.call("POST", "/api/assistant/organize", {}, KEY);
    const consent = (id: string | null) => s.call("POST", "/api/assistant/capture-consent", { model: id });
    assert.equal((await capture("0123456789")).status, 200);
    assert.equal((await capture("0123456789")).status, 200);
    assert.equal(s.j.inbox().length, 1);
    assert.equal(s.asked.length, 0);
    assert.equal((await organize()).json.organized, 0);
    assert.equal(s.j.inbox().length, 1);
    const { captureModel } = (await s.call("GET", "/api/assistant/engine")).json;
    assert.match(captureModel, /^[0-9a-f]{64}$/);
    assert.equal((await consent(captureModel)).status, 200);
    assert.equal((await s.call("GET", "/api/assistant/engine")).json.captureAllowed, true);
    assert.equal((await organize()).json.organized, 1);
    assert.equal(s.j.inbox().length, 0);
    assert.equal((await capture("0123456789")).status, 200);
    assert.equal(s.j.inbox().length, 0, "una respuesta perdida no recrea la captura ya organizada");
    assert.equal((await capture("1123456789")).status, 200);
    model = "modelo-2";
    const changed = (await s.call("GET", "/api/assistant/engine")).json;
    assert.equal(changed.captureAllowed, false);
    assert.equal(changed.captureConsentSaved, true, "se puede retirar el permiso aunque se haya cambiado de modelo");
    const chat = await s.call("POST", "/api/assistant/ask", { message: "Hola", captureAuthorization: captureModel });
    assert.equal(chat.status, 409);
    assert.equal((await consent(captureModel)).status, 409);
    assert.equal((await organize()).json.organized, 0);
    assert.equal((await consent(null)).status, 200);
    model = "modelo-1";
    assert.equal((await organize()).json.organized, 0);
    assert.equal(s.j.inbox().length, 1);
  } finally { await s.done(); }
});

test("móvil: preguntar al asistente funciona y la consulta se identifica como móvil", async () => {
  const s = await setup({ script: async (_i, tool) => { await tool("read_note", { path: "Notas/Publica.md" }); return "Hay una nota pública."; } });
  try {
    const r = await ask(s, "¿qué hay?", "c1");
    assert.equal(r.status, 200);
    assert.equal(r.json.answer, "Hay una nota pública.");
    assert.deepEqual(r.json.reads, ["Notas/Publica.md"]);
    assert.deepEqual(r.json.actions, []);
    assert.equal(s.asked.length, 1);
    assert.equal(s.asked[0].role, "mobile");
    assert.match(s.asked[0].conversation, /^mobile:[0-9a-f]{12}:c1$/, "conversación atada al rol y a la huella de privacidad");
    const st = await s.call("GET", "/api/assistant/status");
    assert.deepEqual([st.status, st.json], [200, { ok: true, permissions: "auto" }]);
  } finally { await s.done(); }
});

test("móvil: el texto llega antes de que termine el motor, sin razonamiento ni acciones provisionales", async () => {
  let finish!: () => void;
  const finished = new Promise<void>((resolve) => { finish = resolve; });
  const s = await setup({ script: async (i, tool) => {
    await tool("search", { query: "TEXTO DE LA BÚSQUEDA" });
    i.onEvent?.({ type: "thinking" }); // El modelo sigue enseguida: la búsqueda no debe perderse en el lote.
    i.onEvent?.({ type: "reasoning", text: "RAZONAMIENTO INTERNO" });
    i.onEvent?.({ type: "delta", text: "Hola, " });
    await finished;
    return "Hola, esta es la respuesta completa.";
  } });
  try {
    const r = await fetch(s.srv.url + "/api/assistant/ask", {
      method: "POST", signal: AbortSignal.timeout(3000),
      headers: { "x-kioku-key": s.mk, "content-type": "application/json", accept: "application/x-ndjson" },
      body: JSON.stringify({ message: "Hola" }),
    });
    assert.match(r.headers.get("content-type") ?? "", /^application\/x-ndjson/);
    const reader = r.body!.getReader();
    const decoder = new TextDecoder();
    let seen = "";
    while (!seen.includes('"type":"delta"')) {
      const { done, value } = await reader.read();
      assert.equal(done, false);
      seen += decoder.decode(value, { stream: true });
    }
    assert.match(seen, /Hola, /);
    const progress = seen.trim().split("\n").filter(Boolean).map((line) => JSON.parse(line));
    assert.ok(progress.some((event) => event.type === "status" && event.label === "Esperando al modelo…"
      && event.activity === "Buscando en tus notas…"), "la espera del modelo conserva la última actividad de Kioku");
    assert.doesNotMatch(seen, /RAZONAMIENTO INTERNO|TEXTO DE LA BÚSQUEDA|actions|sources/);
    finish();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      seen += decoder.decode(value, { stream: true });
    }
    const events = seen.trim().split("\n").map((line) => JSON.parse(line));
    assert.deepEqual(events.at(-1), {
      type: "done", answer: "Hola, esta es la respuesta completa.", reads: [], actions: [],
    });
  } finally { finish(); await s.done(); }
});

test("móvil: la emisión se cierra si la privacidad cambia antes del texto provisional", async () => {
  let updatePrivacy = () => {};
  const s = await setup({ script: async (i, tool) => {
    await tool("read_note", { path: "Notas/Publica.md" });
    updatePrivacy();
    i.onEvent?.({ type: "delta", text: "Texto público original." });
    return "Texto público original.";
  } });
  updatePrivacy = () => s.config("mobile.json", ["Privado/", "Notas/"]);
  try {
    const r = await s.call("POST", "/api/assistant/ask", { message: "Cuéntame la nota" }, s.mk, { accept: "application/x-ndjson" });
    assert.equal(r.status, 200);
    assert.doesNotMatch(r.text, /Texto público|Publica.md/);
    assert.deepEqual(JSON.parse(r.text.trim().split("\n").at(-1)!), { type: "error", status: 409 });
  } finally { await s.done(); }
});

test("móvil: el flujo no entrega el borrador ni el resultado si se revoca durante la consulta", async () => {
  let revoke = () => {};
  const s = await setup({ script: async (i) => {
    revoke();
    i.onEvent?.({ type: "delta", text: "Contenido de una sesión anterior." });
    return "Contenido de una sesión anterior.";
  } });
  revoke = () => { revokeMobileKey(s.root); };
  try {
    const r = await s.call("POST", "/api/assistant/ask", { message: "Hola" }, s.mk, { accept: "application/x-ndjson" });
    assert.equal(r.status, 200);
    assert.doesNotMatch(r.text, /Contenido de una sesión anterior/);
    assert.deepEqual(JSON.parse(r.text.trim().split("\n").at(-1)!), { type: "error", status: 401 });
  } finally { await s.done(); }
});

/** Pregunta en flujo y corta la conexión al llegar el primer progreso, como hace iOS al salir de la app. */
async function askAndLeave(s: Awaited<ReturnType<typeof setup>>, body: object) {
  const leave = new AbortController();
  const r = await fetch(s.srv.url + "/api/assistant/ask", {
    method: "POST", signal: leave.signal, body: JSON.stringify(body),
    headers: { "x-kioku-key": s.mk, "content-type": "application/json", accept: "application/x-ndjson" },
  });
  await r.body!.getReader().read();
  leave.abort();
  await new Promise((done) => setTimeout(done, 60));
}
const settled = async (s: Awaited<ReturnType<typeof setup>>, id: string) => {
  for (let i = 0; i < 100; i++) {
    const c = (await s.call("GET", `/api/assistant/conversation?id=${id}`)).json;
    if (!c.pending) return c;
    await new Promise((done) => setTimeout(done, 20));
  }
  throw new Error("el turno no termina");
};

test("móvil: salir de la app no cancela la respuesta; se recoge después con lo que hizo", async () => {
  let finish!: () => void;
  const gate = new Promise<void>((resolve) => { finish = resolve; });
  let aborted: boolean | undefined;
  const s = await setup({ script: async (i, tool) => {
    await gate;
    await tool("create_task", { title: "Regar" });
    aborted = i.signal?.aborted;
    return "Tarea creada.";
  } });
  try {
    assert.equal((await s.call("GET", "/api/assistant/conversation?id=c1")).status, 404, "sin consulta no hay conversación");
    await askAndLeave(s, { message: "crea tarea: Regar", conversation: "c1", turn: "t-1" });
    const during = (await s.call("GET", "/api/assistant/conversation?id=c1")).json;
    assert.equal(during.pending, true);
    assert.deepEqual(during.messages.map((m: any) => [m.role, m.turn]), [["user", "t-1"]]);
    finish();
    const after = await settled(s, "c1");
    assert.equal(aborted, false);
    assert.deepEqual(after.messages.map((m: any) => [m.role, m.text, m.turn]), [["user", "crea tarea: Regar", "t-1"], ["assistant", "Tarea creada.", "t-1"]]);
    assert.equal(after.messages[1].actions.length, 1);
    assert.equal(s.asked.length, 1);
  } finally { finish(); await s.done(); }
});

test("móvil: si falla a medias, lo que ya hizo se ve junto al error", async () => {
  const s = await setup({ script: async (_i, tool) => { await tool("create_task", { title: "Regar" }); throw new Error("se cayó el modelo"); } });
  try {
    await s.call("POST", "/api/assistant/ask", { message: "crea", conversation: "c1", turn: "t-1" });
    const last = (await settled(s, "c1")).messages.at(-1);
    assert.equal(last.error, true);
    assert.equal(last.actions.length, 1);
  } finally { await s.done(); }
});

test("móvil: sin nadie escuchando, retirar el acceso sigue cancelando el turno", async () => {
  let aborted = false;
  const s = await setup({ script: (i) => new Promise((_resolve, reject) => {
    i.signal!.addEventListener("abort", () => { aborted = true; reject(new Error("Consulta cancelada.")); });
    setTimeout(() => i.onEvent?.({ type: "delta", text: "algo" }), 250);
  }) });
  try {
    await askAndLeave(s, { message: "hola", conversation: "c1" });
    assert.equal(aborted, false);
    revokeMobileKey(s.root);
    for (let i = 0; i < 100 && !aborted; i++) await new Promise((done) => setTimeout(done, 20));
    assert.equal(aborted, true);
  } finally { await s.done(); }
});

test("móvil: Detener cancela solo la consulta de ese móvil, deja lo hecho y se puede deshacer", async () => {
  const s = await setup({ script: async (i, tool) => {
    await tool("create_task", { title: "Antes de parar" });
    await new Promise<never>((_resolve, reject) => {
      if (i.signal?.aborted) return reject(new Error("Consulta cancelada."));
      i.signal?.addEventListener("abort", () => reject(new Error("Consulta cancelada.")), { once: true });
    });
    return "nunca";
  } });
  try {
    const stream = await fetch(s.srv.url + "/api/assistant/ask", {
      method: "POST", headers: { "x-kioku-key": s.mk, "content-type": "application/json", accept: "application/x-ndjson" },
      body: JSON.stringify({ message: "crea tarea y espera", conversation: "c1", turn: "t-1" }),
    });
    for (let i = 0; i < 100 && !s.j.vault.exists("Tareas/Antes de parar.md"); i++) await new Promise((done) => setTimeout(done, 20));
    assert.ok(s.j.vault.exists("Tareas/Antes de parar.md"), "el turno llegó a crear la tarea antes de detenerse");
    const cancel = await s.call("POST", "/api/assistant/cancel-mobile", { conversation: "c1", turn: "t-1" });
    assert.equal(cancel.status, 200);
    assert.equal(cancel.json.cancelled, 1);
    await stream.text();
    const conv = await settled(s, "c1");
    const last = conv.messages.at(-1);
    assert.equal(last.error, true);
    assert.equal(last.stopped, true);
    assert.match(last.text, /detenida/i);
    assert.equal(last.actions.length, 1);
    assert.equal((await s.call("POST", "/api/assistant/undo", { id: last.actions[0].id })).status, 200);
    assert.ok(!s.j.vault.exists("Tareas/Antes de parar.md"), "lo que hizo se deshace desde el móvil");
  } finally { await s.done(); }
});

test("móvil: Detener no cancela consultas de otro móvil, de otra conversación ni las del escritorio", async () => {
  let abortedMobile = 0;
  let abortedDesk = 0;
  let releaseA!: () => void;
  const gateA = new Promise<void>((resolve) => { releaseA = resolve; });
  let releaseDesk!: () => void;
  const gateDesk = new Promise<void>((resolve) => { releaseDesk = resolve; });
  const s = await setup({ script: async (i) => {
    if (i.message === "escritorio") {
      i.signal?.addEventListener("abort", () => { abortedDesk++; }, { once: true });
      await gateDesk;
      return "desde el escritorio";
    }
    return await new Promise<string>((resolve, reject) => {
      const onAbort = () => { abortedMobile++; reject(new Error("Consulta cancelada.")); };
      i.signal?.addEventListener("abort", onAbort, { once: true });
      void gateA.then(() => { i.signal?.removeEventListener("abort", onAbort); resolve("desde el móvil"); });
    });
  } });
  try {
    const stream = await fetch(s.srv.url + "/api/assistant/ask", {
      method: "POST", headers: { "x-kioku-key": s.mk, "content-type": "application/json", accept: "application/x-ndjson" },
      body: JSON.stringify({ message: "móvil", conversation: "c1", turn: "t-1" }),
    });
    assert.equal((await s.call("GET", "/api/assistant/conversation?id=c1")).json.pending, true);
    // Otro móvil emparejado (credencial propia) no la detiene.
    const token = (await s.call("POST", "/api/devices/enrollments", {}, KEY)).json.token as string;
    const redeemed = await fetch(s.srv.url + "/api/devices/redeem", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token, name: "Otro iPhone" }),
    });
    assert.equal(redeemed.status, 201);
    const otherKey = /kioku_key=([^;]+)/.exec(redeemed.headers.get("set-cookie") ?? "")?.[1] ?? "";
    assert.equal((await s.call("POST", "/api/assistant/cancel-mobile", { conversation: "c1", turn: "t-1" }, otherKey)).json.cancelled, 0);
    // La misma clave en otra conversación o con otro turno tampoco.
    assert.equal((await s.call("POST", "/api/assistant/cancel-mobile", { conversation: "c2", turn: "t-1" })).json.cancelled, 0);
    assert.equal((await s.call("POST", "/api/assistant/cancel-mobile", { conversation: "c1", turn: "t-2" })).json.cancelled, 0);
    // La clave completa no usa esta ruta.
    assert.equal((await s.call("POST", "/api/assistant/cancel-mobile", { conversation: "c1" }, KEY)).status, 403);
    await new Promise((done) => setTimeout(done, 40));
    assert.equal(abortedMobile, 0, "sigue trabajando hasta que lo pida su propio móvil");
    // El escritorio tiene una consulta abierta: el móvil no la toca (ni con el mismo nombre de conversación).
    const desk = fetch(s.srv.url + "/api/assistant/ask", {
      method: "POST", headers: { "x-kioku-key": KEY, "content-type": "application/json" },
      body: JSON.stringify({ message: "escritorio", conversation: "solo-mac" }),
    });
    void desk.catch(() => undefined);
    for (let i = 0; i < 100 && s.asked.length < 2; i++) await new Promise((done) => setTimeout(done, 20));
    assert.equal(s.asked.length, 2);
    assert.equal((await s.call("POST", "/api/assistant/cancel-mobile", { conversation: "solo-mac" })).json.cancelled, 0);
    await new Promise((done) => setTimeout(done, 40));
    assert.equal(abortedDesk, 0, "la consulta del escritorio sigue viva");
    releaseDesk();
    const deskReply = await (await desk).json();
    assert.equal(deskReply.answer, "desde el escritorio");
    // Solo su móvil y su turno la detienen.
    assert.equal((await s.call("POST", "/api/assistant/cancel-mobile", { conversation: "c1", turn: "t-1" })).json.cancelled, 1);
    await stream.text();
    releaseA();
    assert.equal(abortedMobile, 1);
    assert.equal((await settled(s, "c1")).messages.at(-1).stopped, true);
  } finally { releaseA(); releaseDesk(); await s.done(); }
});

test("móvil: retomar una conversación guardada sigue el mismo hilo", async () => {
  const s = await setup();
  try {
    await ask(s, "uno", "c1");
    const [{ id }] = (await s.call("GET", "/api/assistant/conversations")).json;
    await ask(s, "dos", id);
    assert.equal(s.asked[1].conversation, s.asked[0].conversation);
    const list = (await s.call("GET", "/api/assistant/conversations")).json;
    assert.deepEqual(list.map((c: any) => [c.id, c.count]), [[id, 4]]);
  } finally { await s.done(); }
});

test("móvil: lo privado no existe para el asistente (buscar, leer, escribir, listar) y nada cambia ni se filtra", async () => {
  const seen: string[] = [];
  const s = await setup({
    script: async (_i, tool) => {
      const out = [
        await tool("search", { query: "MARCASECRETA" }), await tool("read_note", { path: "Privado/Secreto.md" }),
        await tool("append_to_note", { path: "Privado/Secreto.md", text: "intruso" }), await tool("set_props", { path: "Privado/Secreto.md", props: { x: 1 } }),
        await tool("list_notes", {}), await tool("today", {}), await tool("get_project", { path: "Privado/Proyecto oculto.md" }),
        await tool("propose", { title: "Borrar", rationale: "x", ops: [{ op: "trash", path: "Privado/Secreto.md" }] }),
        await tool("neighbors", { path: "Privado/Secreto.md" }),
      ];
      seen.push(...out.map((o) => (o.isError ? "E:" : "ok:") + o.text));
      return "listo";
    },
  });
  try {
    const before = (await s.j.vault.read("Privado/Secreto.md")).text;
    const r = await ask(s);
    assert.equal(r.status, 200);
    assert.deepEqual(seen.map((x) => x.slice(0, 2)), ["ok", "E:", "E:", "E:", "ok", "ok", "E:", "E:", "E:"]);
    assert.doesNotMatch(seen.join("\n") + r.text, /MARCASECRETA|Privado\/Secreto|Proyecto oculto/);
    assert.equal((await s.j.vault.read("Privado/Secreto.md")).text, before, "la nota privada no cambió");
    assert.deepEqual(await s.j.proposals.list(), [], "ni siquiera como propuesta");
    // el mismo servidor, con la clave completa, sí la lee: el filtro es de la sesión, no global
    const full = await s.call("POST", "/api/assistant/ask", { message: "hola" }, KEY);
    assert.equal(full.status, 200);
  } finally { await s.done(); }
});

test("móvil: la exclusión del móvil y la del asistente se suman; escribir en una carpeta privada se rechaza", async () => {
  const results: Record<string, { isError?: boolean; text: string }> = {};
  const s = await setup({
    mobileExclude: ["Tareas/"], assistantExclude: ["Notas/"],
    script: async (i, tool) => {
      const tag = i.session.role;
      results[`${tag}:nota`] = await tool("read_note", { path: "Notas/Publica.md" });
      results[`${tag}:tareaLeer`] = await tool("read_note", { path: "Tareas/Tarea publica.md" });
      results[`${tag}:crear`] = await tool("create_task", { title: "Desde el asistente" });
      return "hecho";
    },
  });
  try {
    assert.equal((await ask(s)).status, 200);
    assert.equal((await s.call("POST", "/api/assistant/ask", { message: "crea una tarea para revisar las notas" }, KEY)).status, 200);
    assert.equal(results["mobile:nota"].isError, true, "la exclusión del asistente también vale en el móvil");
    assert.equal(results["mobile:tareaLeer"].isError, true, "la privada del móvil");
    assert.equal(results["mobile:crear"].isError, true, "crear dentro de una carpeta privada del móvil se rechaza");
    // el escritorio conserva su comportamiento: solo cuenta assistant.json
    assert.equal(results["full:nota"].isError, true);
    assert.equal(results["full:tareaLeer"].isError, undefined);
    assert.equal(results["full:crear"].isError, undefined);
    assert.ok(s.j.vault.exists("Tareas/Desde el asistente.md"), "la creó la sesión de escritorio, no la del móvil");
  } finally { await s.done(); }
});

test("móvil: cambiar privacidad durante una consulta bloquea las herramientas y descarta toda la respuesta", async () => {
  let step = "";
  const s = await setup({
    script: async (_i, tool) => {
      const first = await tool("read_note", { path: "Notas/Publica.md" });
      step = first.isError ? "bloqueada" : "legible";
      s.config("mobile.json", ["Privado/", "Notas/"]);
      const second = await tool("read_note", { path: "Notas/Publica.md" });
      step += second.isError ? "+bloqueada" : "+legible";
      return "fin";
    },
  });
  try {
    const r = await ask(s);
    assert.equal(step, "legible+bloqueada");
    assert.equal(r.status, 409, "se descarta también el texto libre que podría recordar la nota ahora privada");
    assert.doesNotMatch(r.text, /fin|Texto público original/);
  } finally { await s.done(); }
});

test("móvil: una actividad de calendario ligada a un proyecto privado tampoco se lista ni se lee desde el asistente", async () => {
  const out: Record<string, { isError?: boolean; text: string }> = {};
  const s = await setup({
    script: async (i, tool) => {
      const day = (await s.j.today()).date as string;
      out[`${i.session.role}:list`] = await tool("list_events", { from: day, to: day });
      out[`${i.session.role}:read`] = await tool("read_note", { path: "Calendario/oculta-0001.md" });
      return "ok";
    },
  });
  try {
    const day = (await s.j.today()).date as string;
    await s.j.calendar.create({ id: "oculta-0001", title: "Cita reservada", kind: "event", start: `${day}T10:00`, end: `${day}T11:00`, projectPath: "Privado/Proyecto oculto.md" });
    await ask(s);
    await s.call("POST", "/api/assistant/ask", { message: "hola" }, KEY);
    assert.doesNotMatch(out["mobile:list"].text, /Cita reservada|oculta-0001/);
    assert.equal(out["mobile:read"].isError, true);
    assert.match(out["full:list"].text, /Cita reservada/, "el escritorio la sigue viendo");
  } finally { await s.done(); }
});

test("móvil: las conversaciones se atan al rol: el escritorio y el móvil nunca comparten identificador", async () => {
  const s = await setup();
  try {
    await ask(s, "a", "x", KEY);
    await ask(s, "b", "x");
    await ask(s, "c");
    await ask(s, "d", "mobile:x", KEY);
    const [desk, mob, def, deskMobileLike] = s.asked;
    assert.deepEqual([desk, def.role, deskMobileLike], [{ conversation: "x", role: "full" }, "mobile", { conversation: "mobile:x", role: "full" }], "el escritorio conserva sus identificadores tal cual");
    assert.match(mob.conversation, /^mobile:[0-9a-f]{12}:x$/);
    assert.notEqual(mob.conversation, desk.conversation);
    assert.notEqual(mob.conversation, deskMobileLike.conversation, "ni escribiendo «mobile:x» desde el escritorio se cae en la del móvil");
    assert.match(def.conversation, /^mobile:[0-9a-f]{12}:default$/);
    assert.equal(mob.conversation.split(":")[1], def.conversation.split(":")[1], "misma privacidad, mismo espacio");
  } finally { await s.done(); }
});

test("móvil: sin aislamiento del motor o sin asistente configurado, preguntar es un 503 explícito (el escritorio sigue igual)", async () => {
  const noIso = await setup({ isolates: false });
  try {
    const st = await noIso.call("GET", "/api/assistant/status");
    assert.equal(st.json.ok, false);
    assert.match(st.json.reason, /móvil/);
    const r = await ask(noIso);
    assert.equal(r.status, 503);
    assert.deepEqual(noIso.asked, [], "el motor ni se invoca");
    assert.equal((await ask(noIso, "hola", undefined, KEY)).status, 200);
    assert.equal((await noIso.call("GET", "/api/assistant/status", undefined, KEY)).json.ok, true);
  } finally { await noIso.done(); }
  const none = await setup({ noEngine: true });
  try {
    assert.equal((await none.call("GET", "/api/assistant/status")).json.ok, false);
    assert.equal((await ask(none)).status, 503);
  } finally { await none.done(); }
});

test("móvil: un mensaje vacío o un config roto no llegan al motor", async () => {
  const s = await setup();
  try {
    assert.equal((await s.call("POST", "/api/assistant/ask", { message: "   " })).status, 400);
    writeFileSync(path.join(s.root, ".kioku", "mobile.json"), "{roto");
    assert.equal((await ask(s)).status, 503);
    writeFileSync(path.join(s.root, ".kioku", "mobile.json"), JSON.stringify({ exclude: ["Privado/"] }));
    writeFileSync(path.join(s.root, ".kioku", "assistant.json"), "{roto");
    assert.equal((await ask(s)).status, 503);
    assert.deepEqual(s.asked, []);
  } finally { await s.done(); }
});

// ───────── Lo que el móvil sigue sin poder hacer ─────────

test("móvil: memoria, herramientas, borrar recuerdos y configuración siguen prohibidos; el token de una sesión no abre rutas de escritorio", async () => {
  const s = await setup();
  try {
    const sess = s.srv.sessions.open("mobile");
    const bearer = { authorization: `Bearer ${sess.token}` };
    for (const [m, p, b] of [
      ["GET", "/api/assistant/memory"], ["POST", "/api/assistant/memory/delete", { path: "a.md" }],
      ["GET", "/api/assistant/tools/list"], ["POST", "/api/assistant/tools/call", { name: "today", args: {} }],
      ["GET", "/api/ai"], ["POST", "/api/ai/triage", {}], ["POST", "/api/triage", {}], ["POST", "/api/reindex", {}],
    ] as [string, string, unknown?][]) {
      assert.equal((await s.call(m, p, b)).status, 403, `${m} ${p} con clave móvil`);
      assert.equal((await s.call(m, p, b, s.mk, bearer)).status, 403, `${m} ${p} con clave móvil y token`);
    }
    // el token de sesión solo vale en las dos rutas del puente; en otras no hay clave → 401
    assert.equal((await s.call("GET", "/api/today", undefined, null, bearer)).status, 401);
    assert.equal((await s.call("POST", "/api/assistant/undo", { id: "0".repeat(26) }, null, bearer)).status, 401);
    assert.equal((await s.call("GET", "/api/assistant/status", undefined, "b".repeat(64))).status, 401);
  } finally { await s.done(); }
});

// ───────── S4: criticidad, propuestas y deshacer desde el móvil ─────────

test("móvil: una acción crítica queda como propuesta (no se aplica sola), se ve en el móvil y solo cambia al aprobarla", async () => {
  const s = await setup({ script: async (_i, tool) => { const r = await tool("propose", { title: "Descartar la nota", rationale: "Está repetida", ops: [{ op: "trash", path: "Notas/Publica.md" }] }); return r.isError ? r.text : "Propuesta lista."; } });
  try {
    assert.equal((await ask(s)).status, 200);
    assert.ok(s.j.vault.exists("Notas/Publica.md"), "antes de aprobar no se toca nada");
    const list = await s.call("GET", "/api/proposals?status=pending");
    assert.equal(list.status, 200);
    assert.equal(list.json.length, 1);
    assert.equal(list.json[0].title, "Descartar la nota");
    const id = list.json[0].id;
    assert.equal((await s.call("POST", `/api/proposals/${id}/apply`, {})).status, 200);
    assert.ok(!s.j.vault.exists("Notas/Publica.md"), "aprobada: va a la papelera");
    assert.equal((await s.call("GET", "/api/proposals?status=pending")).json.length, 0);
  } finally { await s.done(); }
});

test("móvil: rechazar una propuesta desde el móvil no toca la nota; si la nota cambió, aprobar aborta entera", async () => {
  const s = await setup({ script: async (_i, tool) => { await tool("propose", { title: "Reescribir", rationale: "x", ops: [{ op: "update", path: "Notas/Publica.md", text: "Texto nuevo\n" }] }); return "ok"; } });
  try {
    // Dos conversaciones: en la misma, el segundo borrador sustituiría al primero.
    await s.call("POST", "/api/assistant/ask", { message: "borra la nota pública", conversation: "c1" });
    await s.call("POST", "/api/assistant/ask", { message: "borra la nota pública", conversation: "c2" });
    const [a, b] = (await s.call("GET", "/api/proposals?status=pending")).json as { id: string }[];
    assert.equal((await s.call("POST", `/api/proposals/${a.id}/reject`, {})).status, 200);
    assert.match((await s.j.vault.read("Notas/Publica.md")).text, /Texto público original/);
    const cur = await s.j.vault.read("Notas/Publica.md");
    await s.j.saveNote("Notas/Publica.md", cur.text + "cambio mío\n", cur.hash);
    assert.equal((await s.call("POST", `/api/proposals/${b.id}/apply`, {})).status, 409);
    assert.match((await s.j.vault.read("Notas/Publica.md")).text, /cambio mío/);
    assert.equal((await s.j.proposals.get(b.id))?.status, "pending");
  } finally { await s.done(); }
});

test("móvil: las propuestas del escritorio y las que tocan algo privado no se ven ni se resuelven desde el móvil, sin cambios", async () => {
  const s = await setup({ script: async (_i, tool) => { await tool("propose", { title: "Mover", rationale: "x", ops: [{ op: "move", from: "Notas/Publica.md", to: "Notas/Movida.md" }] }); return "ok"; } });
  try {
    const hash = async (p: string) => (await s.j.vault.read(p)).hash;
    const secret = await s.j.createProposal({ source: "assistant", title: "Descartar MARCASECRETA", rationale: "privada", ops: [{ op: "trash", path: "Privado/Secreto.md", before: await hash("Privado/Secreto.md") }] });
    const desk = await s.j.createProposal({ source: "assistant", title: "Visible pero de escritorio", rationale: "x", ops: [{ op: "trash", path: "Tareas/Tarea publica.md", before: await hash("Tareas/Tarea publica.md") }] });
    await ask(s);
    const list = await s.call("GET", "/api/proposals");
    assert.deepEqual(list.json.map((p: { title: string }) => p.title), ["Mover"]);
    assert.doesNotMatch(list.text, /MARCASECRETA|Privado|escritorio/);
    for (const pr of [secret, desk]) {
      for (const what of ["apply", "reject"]) assert.equal((await s.call("POST", `/api/proposals/${pr.id}/${what}`, {})).status, 404, `${what} ${pr.title}`);
      assert.equal((await s.j.proposals.get(pr.id))?.status, "pending");
    }
    assert.ok(s.j.vault.exists("Privado/Secreto.md") && s.j.vault.exists("Tareas/Tarea publica.md"));
    // la del móvil pasa a tocar algo privado: se esconde y no se aplica
    s.config("mobile.json", ["Privado/", "Notas/"]);
    const mine = (await s.j.proposals.list("pending")).find((p) => p.title === "Mover")!;
    assert.deepEqual((await s.call("GET", "/api/proposals")).json, []);
    assert.equal((await s.call("POST", `/api/proposals/${mine.id}/apply`, {})).status, 404);
    assert.ok(s.j.vault.exists("Notas/Publica.md") && !s.j.vault.exists("Notas/Movida.md"));
    // el escritorio las ve todas
    assert.equal((await s.call("GET", "/api/proposals", undefined, KEY)).json.length, 3);
  } finally { await s.done(); }
});

test("móvil: resolver otra vez una propuesta dice que ya está resuelta y una inexistente responde 404 (contrato de la app nativa)", async () => {
  const s = await setup({ script: async (_i, tool) => { await tool("propose", { title: "Descartar", rationale: "x", ops: [{ op: "trash", path: "Notas/Publica.md" }] }); return "ok"; } });
  try {
    await ask(s);
    const [pr] = (await s.call("GET", "/api/proposals?status=pending")).json as { id: string }[];
    assert.equal((await s.call("POST", `/api/proposals/${pr.id}/reject`, {})).status, 200);
    for (const what of ["apply", "reject"]) {
      const again = await s.call("POST", `/api/proposals/${pr.id}/${what}`, {});
      assert.equal(again.status, 400);
      assert.match(again.json.error, /^La propuesta ya está /);
    }
    assert.equal((await s.call("POST", `/api/proposals/${"0".repeat(26)}/apply`, {})).status, 404);
    assert.ok(s.j.vault.exists("Notas/Publica.md"));
  } finally { await s.done(); }
});

test("móvil: convertir una captura no escribe en una carpeta privada", async () => {
  const s = await setup({ mobileExclude: ["Privado/", "Tareas/"] });
  try {
    const { path: capture } = await s.j.capture("Llamar a Marta", { natural: true });
    const denied = await s.call("POST", "/api/capture/convert", { path: capture, kind: "task" });
    assert.equal(denied.status, 403, denied.text);
    assert.doesNotMatch(denied.text, /Tareas/);
    assert.ok(s.j.vault.exists(capture), "la captura sigue en la Bandeja");
    const note = await s.call("POST", "/api/capture/convert", { path: capture, kind: "note" });
    assert.equal(note.status, 200);
    assert.ok(s.j.vault.exists(note.json.path));
  } finally { await s.done(); }
});

test("móvil: convertir una captura acepta un título para nombrar la tarea o nota", async () => {
  const s = await setup({ mobileExclude: ["Privado/"] });
  try {
    const { path: capture } = await s.j.capture("Llamar a Marta", { natural: true });
    const renamed = await s.call("POST", "/api/capture/convert", { path: capture, kind: "task", title: "Llamar a Marta del dentista" });
    assert.equal(renamed.status, 200, renamed.text);
    assert.equal(renamed.json.path, "Tareas/Llamar a Marta del dentista.md");
    assert.ok(s.j.vault.exists("Tareas/Llamar a Marta del dentista.md"));
    assert.ok(!s.j.vault.exists(capture), "la captura se movió, no se duplicó");
    const text = await s.j.vault.read("Tareas/Llamar a Marta del dentista.md");
    assert.match(text.text, /type: task/);
  } finally { await s.done(); }
});

test("móvil: convertir una captura valida el título opcional", async () => {
  const s = await setup({ mobileExclude: ["Privado/"] });
  try {
    const { path: capture } = await s.j.capture("Pensar en voz alta", { natural: true });
    const tooLong = await s.call("POST", "/api/capture/convert", { path: capture, kind: "note", title: "x".repeat(121) });
    assert.equal(tooLong.status, 400);
    const control = await s.call("POST", "/api/capture/convert", { path: capture, kind: "note", title: "mal\ntítulo" });
    assert.equal(control.status, 400);
    assert.ok(s.j.vault.exists(capture), "la captura sigue en la Bandeja");
  } finally { await s.done(); }
});

test("móvil: el contador de propuestas de «Hoy» solo cuenta las visibles para el móvil", async () => {
  const s = await setup({ script: async (_i, tool) => { await tool("propose", { title: "Mía", rationale: "x", ops: [{ op: "trash", path: "Notas/Publica.md" }] }); return "ok"; } });
  try {
    await s.j.createProposal({ source: "assistant", title: "Ajena", rationale: "x", ops: [{ op: "create", path: "Privado/Nueva.md", text: "x" }] });
    await ask(s);
    assert.equal((await s.call("GET", "/api/today", undefined, KEY)).json.proposals, 2);
    assert.equal((await s.call("GET", "/api/today")).json.proposals, 1);
  } finally { await s.done(); }
});

test("móvil: una acción automática se devuelve sin textos previos, se ve en Actividad y se deshace desde el móvil", async () => {
  const s = await setup({ script: async (_i, tool) => { await tool("append_to_note", { path: "Notas/Publica.md", text: "añadido" }); await tool("create_task", { title: "Tarea nueva" }); return "ok"; } });
  try {
    const r = await s.call("POST", "/api/assistant/ask", { message: "guarda estas dos cosas", surface: "capture" }, s.mk);
    assert.equal(r.json.actions.length, 2);
    assert.doesNotMatch(r.text, /Texto público original/, "la instantánea previa no viaja al móvil");
    for (const a of r.json.actions) assert.ok(a.files.every((f: { beforeText: unknown }) => f.beforeText === null));
    const list = await s.call("GET", "/api/assistant/actions");
    assert.equal(list.status, 200);
    assert.deepEqual(list.json.map((a: { id: string }) => a.id).sort(), r.json.actions.map((a: { id: string }) => a.id).sort());
    assert.doesNotMatch(list.text, /Texto público original/);
    const task = r.json.actions.find((a: { tool: string }) => a.tool === "create_task");
    assert.equal((await s.call("POST", "/api/assistant/undo", { id: task.id })).status, 200);
    assert.ok(!s.j.vault.exists("Tareas/Tarea nueva.md"));
    assert.equal((await s.call("POST", "/api/assistant/undo", { id: task.id })).status, 400, "ya deshecha");
  } finally { await s.done(); }
});

test("móvil: deshacer no pisa cambios posteriores (409) y no alcanza acciones del escritorio ni de carpetas que ya son privadas", async () => {
  let n = 0;
  const s = await setup({ script: async (_i, tool) => { await tool("create_task", { title: `Tarea ${++n}` }); return "ok"; } });
  try {
    const mine = (await ask(s, "crea una tarea para revisar las notas")).json.actions[0];
    const cur = await s.j.vault.read(mine.files[0].path);
    await s.j.saveNote(mine.files[0].path, cur.text + "editada\n", cur.hash);
    assert.equal((await s.call("POST", "/api/assistant/undo", { id: mine.id })).status, 409);
    assert.ok(s.j.vault.exists(mine.files[0].path), "conflicto: nada se pisó");

    const desk = (await ask(s, "crea una tarea para revisar las notas", undefined, KEY)).json.actions[0];
    assert.equal((await s.call("POST", "/api/assistant/undo", { id: desk.id })).status, 404);
    assert.ok(s.j.vault.exists(desk.files[0].path));
    assert.ok(!(await s.call("GET", "/api/assistant/actions")).json.some((a: { id: string }) => a.id === desk.id));

    const third = (await ask(s, "crea una tarea para revisar las notas")).json.actions[0];
    s.config("mobile.json", ["Privado/", "Tareas/"]);
    assert.deepEqual((await s.call("GET", "/api/assistant/actions")).json, []);
    assert.equal((await s.call("POST", "/api/assistant/undo", { id: third.id })).status, 404);
    assert.ok(s.j.vault.exists(third.files[0].path));
    assert.equal((await s.call("POST", "/api/assistant/undo", { id: desk.id }, KEY)).status, 200, "el escritorio sigue pudiendo");
  } finally { await s.done(); }
});

test("móvil: si cambian las exclusiones, la misma conversación pasa a otro espacio (nada se borra); en el escritorio no cambia", async () => {
  const s = await setup();
  try {
    await ask(s, "a", "c1");
    s.config("mobile.json", ["Privado/", "Tareas/"]);
    await ask(s, "b", "c1");
    await ask(s, "c", "c1", KEY);
    await s.call("POST", "/api/assistant/ask", { message: "d", conversation: "c1" }, KEY);
    const [a, b, d1, d2] = s.asked.map((x) => x.conversation);
    assert.notEqual(a, b, "otra privacidad → otro espacio para el motor");
    assert.deepEqual([d1, d2], ["c1", "c1"]);
    // volver a la configuración anterior recupera el espacio anterior: es una huella, no un contador
    s.config("mobile.json", ["Privado/"]);
    await ask(s, "e", "c1");
    assert.equal(s.asked.at(-1)!.conversation, a);
    // las actividades de calendario ocultas no mueven el espacio (cambiarían a cada edición del calendario)
    assert.equal(s.asked.every((x) => x.role === "full" || x.conversation.startsWith("mobile:")), true);
  } finally { await s.done(); }
});

// ───────── Visibilidad de propuestas y resultados: reglas puras ─────────

const prop = (over: Record<string, unknown>) => ({ id: "01".padEnd(26, "0"), createdAt: "", source: "assistant", status: "pending", key: "mobile:mobile-1", title: "t", rationale: "r", ops: [], ...over }) as never;
const resolve = (t: string) => ({ secreto: "Privado/Secreto.md", publica: "Notas/Publica.md" } as Record<string, string>)[t.toLowerCase()] ?? null;

test("propuestas: solo las del móvil, y se esconden si CUALQUIER ruta, texto o enlace toca algo oculto", () => {
  const ex = ["Privado/"];
  const ok = (over: Record<string, unknown>) => mobileProposalVisible(prop(over), ex, resolve);
  assert.equal(ok({ ops: [{ op: "create", path: "Notas/Nueva.md", text: "hola [[Publica]] y [[No existe]]" }] }), true);
  assert.equal(ok({ key: undefined }), false, "sin origen móvil");
  assert.equal(ok({ key: "triage:Bandeja/x.md" }), false);
  for (const ops of [
    [{ op: "move", from: "Notas/A.md", to: "Privado/A.md", before: "h" }], [{ op: "move", from: "Privado/A.md", to: "Notas/A.md", before: "h" }],
    [{ op: "create", path: "Notas/Nueva.md", text: "mira [[Secreto]]" }], [{ op: "create", path: "Notas/Nueva.md", text: "ver Privado/Secreto.md" }],
    [{ op: "setProp", path: "Notas/A.md", before: "h", props: { enlace: "[[Secreto|el secreto]]" } }],
    [{ op: "update", path: "Notas/A.md", before: "h", text: "x" }, { op: "trash", path: "privado/B.md", before: "h" }],
  ]) assert.equal(ok({ ops }), false, JSON.stringify(ops));
  assert.equal(ok({ title: "Sobre Privado/Secreto.md" }), false);
  assert.equal(ok({ rationale: "toca Privado/" }), false);
});

test("herramientas en el móvil: los elementos de lista que nombran algo oculto desaparecen aunque no lleven «path»", () => {
  const ex = ["Privado/"];
  const text = JSON.stringify([{ kind: "move", data: { to: "Privado/x.md" } }, { kind: "capture", data: { text: "hola" } }]);
  assert.deepEqual(JSON.parse(mobileToolText(text, ex)), [{ kind: "capture", data: { text: "hola" } }]);
  assert.equal(mobileToolText("no es json", ex), "no es json");
  assert.deepEqual(JSON.parse(mobileToolText(JSON.stringify({ proposals: 9, x: 1 }), ex, (o) => { o.proposals = 1; })), { proposals: 1, x: 1 });
});

test("lista blanca del móvil: del asistente solo estado, actividad y sus propias conversaciones; preguntar, deshacer y aprobar o descartar propuestas por id", () => {
  const id = "0".repeat(26);
  for (const [m, p] of [["GET", "/api/assistant/status"], ["GET", "/api/assistant/actions"], ["GET", "/api/assistant/conversations"], ["GET", "/api/assistant/conversation"], ["GET", "/api/proposals"], ["POST", "/api/assistant/ask"], ["POST", "/api/assistant/undo"], ["POST", "/api/assistant/cancel-mobile"], ["POST", `/api/proposals/${id}/apply`], ["POST", `/api/proposals/${id}/reject`]]) assert.equal(mobileAllowed(m, p), true, `${m} ${p}`);
  for (const [m, p] of [["GET", "/api/assistant/memory"], ["GET", "/api/assistant/tools/list"], ["GET", "/api/assistant/otra"], ["GET", "/api/assistant/state"], ["POST", "/api/assistant/conversation/new"], ["POST", "/api/assistant/conversation/select"], ["GET", `/api/proposals/${id}`], ["POST", "/api/assistant/tools/call"], ["POST", "/api/assistant/memory/delete"], ["POST", "/api/proposals/corto/apply"], ["POST", `/api/proposals/${id}/borrar`], ["PUT", `/api/proposals/${id}/apply`], ["GET", "/api/ai"]]) assert.equal(mobileAllowed(m, p), false, `${m} ${p}`);
});

test("móvil: si se revoca el emparejamiento durante la consulta, las herramientas y la respuesta dejan de valer", async () => {
  let after: { text?: string; error?: string } = {};
  const s = await setup({
    script: async (_i, tool) => {
      revokeMobileKey(s.root);
      after = (await tool("create_task", { title: "Tras revocar" })) as never;
      return "nunca debería llegar al móvil";
    },
  });
  try {
    const r = await ask(s);
    assert.equal(r.status, 401);
    assert.match(after.error ?? "", /emparejado/);
    assert.ok(!s.j.vault.exists("Tareas/Tras revocar.md"), "ninguna herramienta actuó");
    assert.doesNotMatch(r.text, /nunca/);
  } finally { await s.done(); }
});

test("móvil: lo que Kioku convierte en propuesta también nace como propuesta del móvil (visible y aprobable allí)", async () => {
  const s = await setup({ script: async (_i, tool) => { for (let n = 1; n <= 6; n++) await tool("create_task", { title: `Tarea ${n}` }); await tool("create_note", { title: "Con imagen", body: "![x](https://e.example/a.png)" }); return "ok"; } });
  try {
    const r = await s.call("POST", "/api/assistant/ask", { message: "guarda estas tareas y una nota", surface: "capture" }, s.mk);
    assert.equal(r.json.actions.length, 6, "las seis tareas con Deshacer, sin límite");
    const list = (await s.call("GET", "/api/proposals")).json;
    assert.equal(list.length, 1, "la nota con imagen queda como propuesta del móvil");
    assert.ok(!s.j.vault.exists("Notas/Con imagen.md"));
    assert.equal((await s.call("POST", `/api/proposals/${list[0].id}/apply`, {})).status, 200);
    assert.ok(s.j.vault.exists("Notas/Con imagen.md"));
  } finally { await s.done(); }
});

// ───────── historial: la conversación del móvil se guarda en el Mac y solo el móvil ve las suyas ─────────

test("móvil: la conversación se guarda en el Mac y se puede volver a abrir", async () => {
  const s = await setup({ script: async (_i, tool) => { await tool("read_note", { path: "Notas/Publica.md" }); return "Hay una nota pública."; } });
  try {
    assert.equal((await ask(s, "¿qué hay?", "c1")).status, 200);
    const list = await s.call("GET", "/api/assistant/conversations");
    assert.equal(list.status, 200);
    assert.equal(list.json.length, 1);
    const id = list.json[0].id as string;
    assert.match(id, /^mobile:[0-9a-f]{12}:c1$/);
    assert.equal(list.json[0].title, "¿qué hay?");
    assert.equal(list.json[0].count, 2);
    const conv = await s.call("GET", `/api/assistant/conversation?id=${encodeURIComponent(id)}`);
    assert.equal(conv.status, 200);
    assert.deepEqual(conv.json.messages.map((m: any) => [m.role, m.text]), [["user", "¿qué hay?"], ["assistant", "Hay una nota pública."]]);
    assert.deepEqual(conv.json.messages[1].reads, ["Notas/Publica.md"]);
    // Seguir la misma conversación no crea otra.
    assert.equal((await ask(s, "¿y mañana?", "c1")).status, 200);
    assert.equal((await s.call("GET", "/api/assistant/conversations")).json.length, 1);
    assert.equal((await s.call("GET", `/api/assistant/conversation?id=${encodeURIComponent(id)}`)).json.messages.length, 4);
  } finally { await s.done(); }
});

test("móvil: el historial no trae las del escritorio ni rutas privadas", async () => {
  const s = await setup({ script: async (_i, tool) => { await tool("read_note", { path: "Privado/Secreto.md" }); return "Respuesta."; } });
  try {
    assert.equal((await s.call("POST", "/api/assistant/ask", { message: "Desde el Mac" }, KEY)).status, 200);
    assert.equal((await ask(s, "¿y lo privado?", "c2")).status, 200);
    const mine = await s.call("GET", "/api/assistant/conversations");
    assert.equal(mine.json.length, 1, "el móvil solo ve la suya");
    const conv = await s.call("GET", `/api/assistant/conversation?id=${encodeURIComponent(mine.json[0].id)}`);
    assert.deepEqual(conv.json.messages[1].reads, [], "una ruta privada no viaja en el historial");
    assert.doesNotMatch(conv.text, /MARCASECRETA/);
    // Ni la del escritorio ni una de otra huella de privacidad se abren desde el móvil.
    const desktopId = (await s.call("GET", "/api/assistant/conversation", undefined, KEY)).json.id as string;
    assert.equal((await s.call("GET", `/api/assistant/conversation?id=${encodeURIComponent(desktopId)}`)).status, 404);
    assert.equal((await s.call("GET", `/api/assistant/conversation?id=${encodeURIComponent(`mobile:${"0".repeat(12)}:c2`)}`)).status, 404);
    // El escritorio sí ve las dos.
    assert.equal((await s.call("GET", "/api/assistant/conversations", undefined, KEY)).json.length, 2);
  } finally { await s.done(); }
});

test("móvil: un fallo del motor deja la pregunta y el error en el historial", async () => {
  const s = await setup({ script: async () => { throw new Error("El modelo no responde"); } });
  try {
    const r = await ask(s, "¿qué pasa?", "c3");
    assert.equal(r.status, 502);
    const list = await s.call("GET", "/api/assistant/conversations");
    const conv = await s.call("GET", `/api/assistant/conversation?id=${encodeURIComponent(list.json[0].id)}`);
    assert.deepEqual(conv.json.messages.map((m: any) => [m.role, m.error === true]), [["user", false], ["assistant", true]]);
    assert.match(conv.json.messages[1].text, /El modelo no responde/);
  } finally { await s.done(); }
});
