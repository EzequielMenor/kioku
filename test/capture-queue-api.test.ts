// Captura rápida de escritorio (JARV-91): el servidor encola en disco y responde al instante; Kio atiende después.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Kioku } from "../src/core/kioku.ts";
import { startServer } from "../src/server/server.ts";
import { NO_TEXT, type AskInput, type AssistantEngine } from "../src/assistant/engine.ts";
import { loadOrCreateMobileKey } from "../src/server/key.ts";
import { UndoStore } from "../src/assistant/undo.ts";
import { FakeEngine } from "../src/assistant/fake-engine.ts";
import { tmpVault } from "./helpers.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const KEY = "c".repeat(64);
const OP = "3f2a9c1e-5b7d-4e8a-9c01-0a1b2c3d4e5f";

async function until(cond: () => boolean, ms = 3000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error("Tiempo de espera agotado");
    await sleep(5);
  }
}

function makeEngine(ask: (i: AskInput, tool: (name: string, args?: unknown) => Promise<any>) => Promise<string> | string, available = async () => ({ ok: true })): AssistantEngine {
  return {
    available,
    describe: async () => ({ engine: "fake", provider: "prueba", model: "m", origin: null, local: true }),
    ask: async (i) => {
      const tool = async (name: string, args: unknown = {}) => {
        const r = await fetch(`${i.daemonUrl}/api/assistant/tools/call`, {
          method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${i.session.token}` }, body: JSON.stringify({ name, args }),
        });
        return r.json();
      };
      return { answer: await ask(i, tool) };
    },
  };
}

interface SetupOptions {
  root?: string;
  engine?: AssistantEngine;
  assistant?: boolean;
  capture?: { notify?: (n: any) => void | Promise<void>; desktopNotifications?: boolean };
  onResult?: (r: any) => void;
}

async function setup(o: SetupOptions = {}) {
  const vault = o.root ? { root: o.root, cleanup: () => undefined } : tmpVault();
  const web = mkdtempSync(path.join(tmpdir(), "kioku-cap-web-"));
  writeFileSync(path.join(web, "index.html"), "<h1>ok</h1>");
  const j = await Kioku.open({ root: vault.root });
  const results: any[] = [];
  j.bus.on("change", (ev: any) => {
    if (ev.kind === "capture.result") { results.push(ev.result); o.onResult?.(ev.result); }
  });
  const engine = o.assistant === false ? undefined : (o.engine ?? new FakeEngine());
  const srv = await startServer(j, {
    port: 0, webDir: web, key: KEY,
    ...(engine ? { assistant: { engine } } : {}),
    ...(o.capture ? { capture: o.capture } : {}),
  });
  const call = async (method: string, p: string, body?: unknown, key: string | null = KEY, headers: Record<string, string> = {}) => {
    const r = await fetch(srv.url + p, {
      method, redirect: "manual",
      headers: { ...(key ? { "x-kioku-key": key } : {}), ...(body === undefined ? {} : { "content-type": "application/json" }), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await r.text();
    return { status: r.status, headers: r.headers, text, get json() { try { return JSON.parse(text); } catch { return null; } } };
  };
  const done = async () => { await srv.close(); j.close(); if (!o.root) vault.cleanup(); rmSync(web, { recursive: true, force: true }); };
  return { j, srv, call, results, root: vault.root, done };
}

async function waitResult(s: { results: any[] }, n = 1): Promise<any> {
  await until(() => s.results.length >= n);
  return s.results[n - 1];
}

test("captura/ask: responde {queued:true,id} al instante aunque el modelo tarde, y luego emite done con path y Deshacer", async () => {
  let release!: () => void;
  const waiting = new Promise<void>((r) => { release = r; });
  let availableStarted!: () => void;
  const availStarted = new Promise<void>((r) => { availableStarted = r; });
  const s = await setup({
    engine: makeEngine(async (i, tool) => {
      const r = await tool("create_task", { title: "Llamar al dentista" });
      assert.equal(r.isError, undefined);
      return "He creado la tarea.";
    }, async () => { availableStarted(); await waiting; return { ok: true }; }),
  });
  try {
    const t0 = Date.now();
    const r = await s.call("POST", "/api/capture/ask", { text: "mueve el dentista al martes", context: { route: "/calendario" } });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.queued, true);
    assert.ok(r.json.id);
    assert.ok(Date.now() - t0 < 1000, "no espera al modelo");
    await availStarted;
    assert.equal(s.results.length, 0, "aún no ha terminado");
    release();
    const out = await waitResult(s);
    assert.equal(out.id, r.json.id);
    assert.equal(out.conversation, `captura-${r.json.id}`);
    assert.equal(out.status, "done");
    assert.equal(out.path, "Tareas/Llamar al dentista.md");
    assert.equal(out.undoIds.length, 1);
    assert.match(out.text, /Crear tarea|crear tarea/i);
    assert.ok(s.j.vault.exists(out.path));
    const u = await s.call("POST", "/api/assistant/undo", { id: out.undoIds[0] });
    assert.equal(u.status, 200, u.text);
    assert.ok(!s.j.vault.exists(out.path), "Deshacer revierte la acción");
  } finally { await s.done(); }
});

test("captura/ask: varias en orden, de una en una; reintentar con el mismo x-kioku-op no duplica", async () => {
  let current = 0, max = 0;
  const seen: string[] = [];
  const start = new Map<string, () => void>();
  const s = await setup({
    engine: makeEngine(async (i) => {
      seen.push(i.message);
      current++; max = Math.max(max, current);
      if (i.message === "primera") await new Promise<void>((r) => start.set("primera", r));
      await sleep(15);
      current--;
      return "Hecho.";
    }),
  });
  try {
    const a = await s.call("POST", "/api/capture/ask", { text: "primera" });
    const b = await s.call("POST", "/api/capture/ask", { text: "segunda" });
    const retry = await s.call("POST", "/api/capture/ask", { text: "repetida" }, KEY, { "x-kioku-op": OP });
    assert.equal(retry.json.queued, true);
    const again = await s.call("POST", "/api/capture/ask", { text: "repetida" }, KEY, { "x-kioku-op": OP });
    assert.equal(again.text, retry.text, "misma respuesta al repetir la operación");
    await until(() => start.has("primera"));
    await sleep(30);
    assert.deepEqual(seen, ["primera"], "la segunda no empieza hasta acabar la primera");
    start.get("primera")!();
    await waitResult(s, 3);
    assert.deepEqual(seen, ["primera", "segunda", "repetida"]);
    assert.equal(max, 1);
    assert.equal(s.j.index.events({ kinds: ["ai.request"] }).length, 3, "la repetida no lanzó otro turno");
    assert.ok(a.json.id !== b.json.id);
  } finally { await s.done(); }
});

test("captura/ask: una pregunta de Kio acaba en reply y la conversación se ve en la lista", async () => {
  const s = await setup({ engine: makeEngine(async () => "¿Lo aplico?") });
  try {
    const r = await s.call("POST", "/api/capture/ask", { text: "cambia el plan" });
    const out = await waitResult(s);
    assert.equal(out.status, "reply");
    assert.equal(out.conversation, `captura-${r.json.id}`);
    assert.match(out.text, /¿Lo aplico\?/);
    assert.deepEqual(out.undoIds, []);
    const list = (await s.call("GET", "/api/assistant/conversations")).json;
    assert.ok(list.some((c: any) => c.id === out.conversation), "reply se ve en la lista");
    const conv = await s.call("GET", `/api/assistant/conversation?id=${encodeURIComponent(out.conversation)}`);
    assert.equal(conv.status, 200);
    assert.equal(conv.json.messages[0].text, "cambia el plan");
    assert.equal(conv.json.messages[1].text, "¿Lo aplico?");
  } finally { await s.done(); }
});

test("captura/ask: sin modelo guarda literal en «Sin organizar» y emite saved", async () => {
  const s = await setup({ engine: makeEngine(async () => "no", async () => ({ ok: false })) });
  try {
    const r = await s.call("POST", "/api/capture/ask", { text: "Llamar a Marta" });
    assert.equal(r.json.queued, true);
    const out = await waitResult(s);
    assert.equal(out.status, "saved");
    assert.equal(out.text, "Kio no pudo atenderla. Tu texto está en «Sin organizar».");
    assert.ok(out.path && s.j.vault.exists(out.path));
    assert.equal(s.j.index.getNote(out.path!)?.title, "Llamar a Marta");
    const list = (await s.call("GET", "/api/assistant/conversations")).json;
    assert.ok(!list.some((c: any) => c.id === out.conversation), "saved no aparece en la lista");
  } finally { await s.done(); }
});

test("captura/ask: fallo sin acciones guarda literal una sola vez; fallo con acciones es interrupted sin duplicar", async () => {
  const s = await setup({ engine: makeEngine(async (i, tool) => {
    if (i.message.includes("sin acción")) throw new Error("motor caído");
    await tool("create_task", { title: "Tarea a medias" });
    throw new Error("se cortó a medias");
  }) });
  try {
    await s.call("POST", "/api/capture/ask", { text: "falla sin acción" });
    const a = await waitResult(s, 1);
    assert.equal(a.status, "saved");
    const captures = s.j.inbox().filter((n) => n.title.includes("falla sin acción"));
    assert.equal(captures.length, 1);

    await s.call("POST", "/api/capture/ask", { text: "falla con acción" });
    const b = await waitResult(s, 2);
    assert.equal(b.status, "interrupted");
    assert.equal(b.undoIds.length, 1);
    assert.equal(b.path, "Tareas/Tarea a medias.md");
    assert.equal(s.j.index.listNotes({ type: "task" }).filter((t) => t.title === "Tarea a medias").length, 1);
    assert.equal(s.j.inbox().filter((n) => n.title.includes("falla con acción")).length, 0, "no se guardó otra captura");
    const list = (await s.call("GET", "/api/assistant/conversations")).json;
    assert.ok(list.some((c: any) => c.id === b.conversation), "interrupted se ve en la lista");
    const conv = await s.call("GET", `/api/assistant/conversation?id=${encodeURIComponent(b.conversation)}`);
    assert.ok(conv.json.messages.some((m: any) => m.error === true && /se cortó a medias/.test(m.text)));
  } finally { await s.done(); }
});

test("captura/ask: varias acciones se deshacen en orden inverso; rutinas y memoria sin Deshacer también cuentan como acción", async () => {
  const s = await setup({ engine: makeEngine(async (i, tool) => {
    if (i.message === "dos acciones") {
      await tool("create_task", { title: "Primera" });
      await tool("create_note", { title: "Segunda" });
      return "Hecho todo.";
    }
    if (i.message === "rutina") {
      const r = await tool("create_routine", { title: "Revisar", prompt: "Revisa la bandeja", schedule: { every: "day", time: "08:00" } });
      assert.equal(r.isError, undefined, JSON.stringify(r));
      return "Rutina creada.";
    }
    if (i.message === "rutina falla") {
      await tool("create_routine", { title: "A medias", prompt: "Revisa", schedule: { every: "day", time: "09:00" } });
      throw new Error("se cortó después");
    }
    if (i.message === "memoria") {
      const r = await tool("remember", { text: "Es celíaco", section: "Sobre ti" });
      assert.equal(r.isError, undefined, JSON.stringify(r));
      return "Recordado.";
    }
    return "ok";
  }) });
  try {
    await s.call("POST", "/api/capture/ask", { text: "dos acciones" });
    const a = await waitResult(s, 1);
    assert.equal(a.status, "done");
    assert.equal(a.undoIds.length, 2, "las dos acciones quedan para Deshacer");
    assert.equal(a.path, "Tareas/Primera.md", "la nota de la primera acción");
    assert.match(a.text, /Primera/i);
    assert.match(a.text, /Segunda/i);
    // La última acción primero: deshacer la nota y luego la tarea funciona y se queda limpio.
    assert.equal((await s.call("POST", "/api/assistant/undo", { id: a.undoIds[0] })).status, 200);
    assert.ok(!s.j.vault.exists("Notas/Segunda.md"));
    assert.equal((await s.call("POST", "/api/assistant/undo", { id: a.undoIds[1] })).status, 200);
    assert.ok(!s.j.vault.exists("Tareas/Primera.md"));

    await s.call("POST", "/api/capture/ask", { text: "rutina" });
    const b = await waitResult(s, 2);
    assert.equal(b.status, "done", "crear una rutina es una acción aunque no tenga Deshacer");
    assert.deepEqual(b.undoIds, []);
    assert.match(b.text, /Crear rutina «Revisar»/);
    assert.equal((await s.srv.companion.conversations.get(b.conversation))?.messages.at(-1)?.role, "assistant");

    await s.call("POST", "/api/capture/ask", { text: "rutina falla" });
    const c = await waitResult(s, 3);
    assert.equal(c.status, "interrupted", "falló después de escribir sin registro de Deshacer");
    assert.deepEqual(c.undoIds, []);
    assert.equal(s.j.inbox().filter((n) => n.title.includes("rutina falla")).length, 0, "no se guarda otra captura");

    await s.call("POST", "/api/capture/ask", { text: "memoria" });
    const d = await waitResult(s, 4);
    assert.equal(d.status, "done");
    assert.equal(d.undoIds.length, 1);
    assert.equal(d.path, null);
    assert.match(d.text, /Recordar: Es celíaco/);
    assert.equal(s.j.memory.list().items.length, 1);
    assert.equal((await s.call("POST", "/api/assistant/undo", { id: d.undoIds[0] })).status, 200);
    assert.equal(s.j.memory.list().items.length, 0);
  } finally { await s.done(); }
});

test("captura/ask: foco activo guarda literal {queued:false}; sin asistente también", async () => {
  const s = await setup({ engine: makeEngine(async () => "no debería llamarse") });
  try {
    const proj = await s.j.createProject("Tesis");
    await s.call("POST", "/api/focus/start", { projectPath: proj.path });
    const r = await s.call("POST", "/api/capture/ask", { text: "Idea durante el foco" });
    assert.equal(r.status, 200);
    assert.equal(r.json.queued, false);
    assert.equal(r.json.result.kind, "capture");
    assert.equal(r.json.result.parked, true);
    assert.ok(s.j.vault.exists(r.json.result.path));
    await s.call("POST", "/api/focus/end", { done: false });
  } finally { await s.done(); }

  const s2 = await setup({ assistant: false });
  try {
    const r = await s2.call("POST", "/api/capture/ask", { text: "Sin asistente" });
    assert.equal(r.json.queued, false);
    assert.equal(r.json.result.kind, "capture");
    assert.ok(s2.j.vault.exists(r.json.result.path));
  } finally { await s2.done(); }
});

test("captura/ask: reinicio con pendientes los atiende; uno en marcha no se vuelve a pedir (sin acciones → saved, con acciones → interrupted)", async () => {
  const v = tmpVault();
  mkdirSync(path.join(v.root, ".kioku"), { recursive: true });
  writeFileSync(path.join(v.root, ".kioku", "capture-queue.json"), JSON.stringify({ jobs: [
    { id: "pend", text: "pendiente", conversation: "captura-pend", createdAt: 1, state: "queued" },
  ] }));
  let asked = 0;
  const s = await setup({ root: v.root, engine: makeEngine(async (_i, tool) => {
    asked++;
    const r = await tool("create_task", { title: "Desde reinicio" });
    assert.equal(r.isError, undefined);
    return "Hecho.";
  }) });
  try {
    const out = await waitResult(s);
    assert.equal(out.id, "pend");
    assert.equal(out.status, "done");
    assert.equal(asked, 1);
    assert.equal(JSON.parse(readFileSync(path.join(v.root, ".kioku", "capture-queue.json"), "utf8")).jobs.length, 0);
  } finally { await s.done(); v.cleanup(); }

  // Turno en marcha sin acciones → saved, sin llamar al modelo.
  const v2 = tmpVault();
  mkdirSync(path.join(v2.root, ".kioku"), { recursive: true });
  writeFileSync(path.join(v2.root, ".kioku", "capture-queue.json"), JSON.stringify({ jobs: [
    { id: "run0", text: "en marcha sin nada", conversation: "captura-run0", createdAt: 1, state: "running", sessionId: "s-viejo" },
  ] }));
  let calls = 0;
  const s2 = await setup({ root: v2.root, engine: makeEngine(async () => { calls++; return "no"; }) });
  try {
    const out = await waitResult(s2);
    assert.equal(out.status, "saved");
    assert.equal(calls, 0);
    assert.ok(out.path && s2.j.vault.exists(out.path));
  } finally { await s2.done(); v2.cleanup(); }

  // Turno en marcha con acciones → interrupted, mensaje de error en la conversación y nada repetido.
  const v3 = tmpVault();
  const j0 = await Kioku.open({ root: v3.root });
  const undo = new UndoStore(j0);
  const snap = await undo.capture(["Tareas/Ya hecha.md"]);
  await j0.createNote({ title: "Ya hecha", type: "task" });
  const rec = await undo.commit(snap, { sessionId: "s-viejo", tool: "create_task", summary: "Crear tarea «Ya hecha»" }, ["Tareas/Ya hecha.md"]);
  j0.close();
  mkdirSync(path.join(v3.root, ".kioku"), { recursive: true });
  writeFileSync(path.join(v3.root, ".kioku", "capture-queue.json"), JSON.stringify({ jobs: [
    { id: "run1", text: "en marcha con cambios", conversation: "captura-run1", createdAt: 1, state: "running", sessionId: "s-viejo" },
  ] }));
  let calls3 = 0;
  const s3 = await setup({ root: v3.root, engine: makeEngine(async () => { calls3++; return "no"; }) });
  try {
    const out = await waitResult(s3);
    assert.equal(out.status, "interrupted");
    assert.equal(calls3, 0);
    assert.deepEqual(out.undoIds, [rec.id]);
    assert.equal(out.path, "Tareas/Ya hecha.md");
    assert.equal(s3.j.index.listNotes({ type: "task" }).filter((t) => t.title === "Ya hecha").length, 1);
    const conv = await s3.call("GET", "/api/assistant/conversation?id=captura-run1");
    assert.ok(conv.json.messages.some((m: any) => m.error === true && /cerró a medias/i.test(m.text)), "añade el error de Kio");
    const list = (await s3.call("GET", "/api/assistant/conversations")).json;
    assert.ok(list.some((c: any) => c.id === "captura-run1"), "interrupted se ve en la lista");
  } finally { await s3.done(); v3.cleanup(); }
});

test("captura/ask: lista de chats oculta en curso/done/saved, muestra reply/interrupted y vuelve a verse si el usuario escribe; JSON roto se aparta", async () => {
  let release!: () => void;
  const wait = new Promise<void>((r) => { release = r; });
  const s = await setup({ engine: makeEngine(async (i) => {
    if (i.message === "en curso") await wait;
    return i.message === "pregunta" ? "¿Qué prefieres?" : "Hecho.";
  }) });
  try {
    const r1 = await s.call("POST", "/api/capture/ask", { text: "en curso" });
    await until(() => s.j.index.events({ kinds: ["ai.request"] }).length === 1);
    let list = (await s.call("GET", "/api/assistant/conversations")).json;
    assert.ok(!list.some((c: any) => c.id === `captura-${r1.json.id}`), "en curso oculta");
    release();
    await waitResult(s);

    const r2 = await s.call("POST", "/api/capture/ask", { text: "pregunta" });
    await waitResult(s, 2);
    list = (await s.call("GET", "/api/assistant/conversations")).json;
    assert.ok(list.some((c: any) => c.id === `captura-${r2.json.id}`), "reply visible");

    // Una oculta (done) sigue abriéndose y se puede buscar; si el usuario escribe, pasa a verse.
    const doneConv = `captura-${r1.json.id}`;
    assert.equal((await s.call("GET", `/api/assistant/conversation?id=${encodeURIComponent(doneConv)}`)).status, 200);
    await s.srv.companion.conversations.append(doneConv, { role: "user", text: "sigo hablando" });
    list = (await s.call("GET", "/api/assistant/conversations")).json;
    assert.ok(list.some((c: any) => c.id === doneConv), "al escribir vuelve a verse");
    const found = await s.srv.companion.conversations.search("sigo hablando", { exclude: [] });
    assert.ok(found.some((c) => c.id === doneConv));

    // El filtro va antes del límite.
    await s.srv.companion.conversations.setHidden(doneConv, true);
    const onlyRecent = await s.srv.companion.conversations.list(2);
    assert.ok(!onlyRecent.some((c) => c.id === doneConv));
  } finally { await s.done(); }

  // JSON roto: no impide arrancar y se aparta con otro nombre.
  const v = tmpVault();
  mkdirSync(path.join(v.root, ".kioku"), { recursive: true });
  writeFileSync(path.join(v.root, ".kioku", "capture-queue.json"), "{ roto");
  const s2 = await setup({ root: v.root, engine: makeEngine(async () => "ok") });
  try {
    const r = await s2.call("POST", "/api/capture/ask", { text: "tras roto" });
    assert.equal(r.status, 200, r.text);
    await waitResult(s2);
    const files = readdirSync(path.join(v.root, ".kioku")).filter((f) => f.startsWith("capture-queue.broken-"));
    assert.equal(files.length, 1);
    assert.equal(readFileSync(path.join(v.root, ".kioku", files[0]), "utf8"), "{ roto");
  } finally { await s2.done(); v.cleanup(); }
});

test("captura/ask: móvil 403 y sin evento; capture.result solo llega a SSE full", async () => {
  const s = await setup({ engine: makeEngine(async () => "¿Lo aplico?") });
  const mk = loadOrCreateMobileKey(s.root);
  const streams: { events: any[]; close: () => void }[] = [];
  const open = async (key: string) => {
    const ac = new AbortController();
    const res = await fetch(s.srv.url + "/api/events", { headers: { "x-kioku-key": key }, signal: ac.signal });
    assert.equal(res.status, 200);
    const events: any[] = [];
    const reader = res.body!.getReader();
    const dec = new TextDecoder();
    let buf = "";
    (async () => {
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += dec.decode(value, { stream: true });
          let i;
          while ((i = buf.indexOf("\n\n")) >= 0) {
            const chunk = buf.slice(0, i);
            buf = buf.slice(i + 2);
            for (const line of chunk.split("\n")) if (line.startsWith("data: ")) events.push(JSON.parse(line.slice(6)));
          }
        }
      } catch { /* cerrado */ }
    })();
    const stream = { events, close: () => ac.abort() };
    streams.push(stream);
    return stream;
  };
  try {
    const desktop = await open(KEY);
    const mobile = await open(mk);
    await sleep(20);
    const denied = await s.call("POST", "/api/capture/ask", { text: "desde iPhone" }, mk);
    assert.equal(denied.status, 403, denied.text);
    assert.equal(s.j.inbox().length, 0);
    const r = await s.call("POST", "/api/capture/ask", { text: "desde escritorio" });
    assert.equal(r.status, 200);
    await waitResult(s);
    await until(() => desktop.events.some((e) => e.kind === "capture.result"));
    await sleep(40);
    assert.ok(!mobile.events.some((e) => e.kind === "capture.result"), "el móvil nunca recibe capture.result");
  } finally {
    for (const st of streams) st.close();
    await s.done();
  }
});

test("captura/ask: otro ordenador desvinculado (o tras reinicio sin su clave en memoria) guarda literal sin pasar por Kio", async () => {
  let releaseAsk!: () => void;
  const block = new Promise<void>((r) => { releaseAsk = r; });
  let engineStarted!: () => void;
  const started = new Promise<void>((r) => { engineStarted = r; });
  const s = await setup({ engine: makeEngine(async (i) => {
    if (i.message === "ocupa") {
      engineStarted();
      await new Promise<void>((resolve, reject) => {
        if (i.signal?.aborted) return reject(new Error("cancelado"));
        i.signal?.addEventListener("abort", () => reject(new Error("cancelado")), { once: true });
        void block.then(resolve);
      });
    }
    return "Hecho.";
  }) });
  try {
    const enrolled = await s.call("POST", "/api/devices/enrollments", { access: "computer" });
    assert.equal(enrolled.status, 201);
    const { token } = enrolled.json;
    const redeemed = await s.call("POST", "/api/devices/redeem", { token, name: "Omarchy" }, null);
    assert.equal(redeemed.status, 201);
    const cookie = redeemed.headers.get("set-cookie")!.split(";")[0];
    const deviceId = redeemed.json.id as string;

    // Kio ocupado con otra consulta: el trabajo queda en espera.
    const busy = s.call("POST", "/api/assistant/ask", { message: "ocupa", conversation: "otro" });
    await started;
    const r = await s.call("POST", "/api/capture/ask", { text: "desde Omarchy" }, null, { cookie });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.queued, true);
    // Se desvincula antes de que Kio quede libre.
    assert.equal((await s.call("DELETE", `/api/devices/${deviceId}`, {})).status, 200);
    releaseAsk();
    await busy;
    const out = await waitResult(s);
    assert.equal(out.status, "saved");
    assert.match(out.text, /Sin organizar/);
    assert.equal(s.j.inbox().filter((n) => n.title.includes("desde Omarchy")).length, 1);
  } finally { await s.done(); }

  // Tras reiniciar, la clave de otro ordenador no está en memoria → literal aunque siga vinculado.
  const v = tmpVault();
  mkdirSync(path.join(v.root, ".kioku"), { recursive: true });
  writeFileSync(path.join(v.root, ".kioku", "capture-queue.json"), JSON.stringify({ jobs: [
    { id: "pc2", text: "desde otro tras reinicio", conversation: "captura-pc2", createdAt: 1, state: "queued", computer: true },
  ] }));
  let calls = 0;
  const s2 = await setup({ root: v.root, engine: makeEngine(async () => { calls++; return "no"; }) });
  try {
    const out = await waitResult(s2);
    assert.equal(out.status, "saved");
    assert.equal(calls, 0);
    assert.equal(s2.j.inbox().filter((n) => n.title.includes("desde otro tras reinicio")).length, 1);
  } finally { await s2.done(); v.cleanup(); }
});

test("captura/ask: aviso de escritorio inyectable, con preferencia y sin avisar si Kioku está en primer plano; un fallo no afecta", async () => {
  const sent: any[] = [];
  let fail = false, broken = 0;
  const s = await setup({
    engine: makeEngine(async (i) => i.message === "pregunta" ? "¿Elige una?" : "Hecho."),
    capture: { notify: async (n) => { if (fail) { broken++; throw new Error("sin avisos"); } sent.push(n); } },
  });
  try {
    await s.call("POST", "/api/capture/ask", { text: "pregunta" });
    await waitResult(s);
    await until(() => sent.length === 1);
    assert.equal(sent[0].title, "Kio");
    assert.match(sent[0].body, /Tiene una respuesta para ti:.*¿Elige una\?/);

    // Preferencia de avisos de escritorio apagada.
    await s.j.vault.writeInternal("notifications.json", JSON.stringify({ desktop: false }));
    await s.call("POST", "/api/capture/ask", { text: "sin aviso" });
    await waitResult(s, 2);
    await sleep(30);
    assert.equal(sent.length, 1, "respeta notifications.json");

    // Un fallo del aviso no afecta a la captura.
    await s.j.vault.writeInternal("notifications.json", JSON.stringify({ desktop: true }));
    fail = true;
    await s.call("POST", "/api/capture/ask", { text: "aviso roto" });
    const out = await waitResult(s, 3);
    assert.equal(out.status, "reply");
    await until(() => broken === 1); // el aviso sale después del resultado

    // Si Kioku está en primer plano no se avisa.
    fail = false;
    await s.call("POST", "/api/assistant/companion/presence", { id: "web-1", focused: true });
    await s.call("POST", "/api/capture/ask", { text: "en primer plano" });
    await waitResult(s, 4);
    await sleep(30);
    assert.equal(sent.length, 1, "no avisa con la web en primer plano");
  } finally { await s.done(); }
});

test("captura/ask: tras un corte al guardar, reconoce la nota por su identificador y no la confunde con otra parecida", async () => {
  const vault = tmpVault();
  const id = "01JFZ0000000000000000CAP01";
  const seed = await Kioku.open({ root: vault.root });
  await seed.capture("Comprar leche", { natural: true });
  const mine = await seed.capture("Comprar leche y pan", { natural: true, id });
  await seed.vault.writeInternal("capture-queue.json", JSON.stringify({ jobs: [
    { id: id.toLowerCase(), text: "Comprar leche y pan", conversation: "captura-a", createdAt: 1, state: "saving" },
    { id: "01jfz0000000000000000cap02", text: "Comprar leche", conversation: "captura-b", createdAt: 2, state: "saving" },
  ] }));
  seed.close();
  const s = await setup({ root: vault.root });
  try {
    await waitResult(s, 2);
    assert.equal(s.results[0].path, mine.path, "la que ya estaba escrita no se repite");
    assert.equal(s.j.inbox().length, 3, "la otra sí se guarda aunque ya hubiera una igual");
  } finally { await s.done(); vault.cleanup(); }
});

test("captura/ask: si empiezas un foco mientras espera, se guarda para después sin que Kio actúe", async () => {
  const asked: string[] = [];
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  const s = await setup({ engine: makeEngine(async (i) => { asked.push(i.message); await gate; return "De acuerdo, lo tengo."; }) });
  try {
    await s.call("POST", "/api/capture/ask", { text: "primera" });
    await until(() => asked.length === 1);
    await s.call("POST", "/api/capture/ask", { text: "segunda" });
    const task = await s.j.createTask({ title: "Concentrarme" });
    assert.equal((await s.call("POST", "/api/focus/start", { taskPath: task.path })).status, 200);
    release();
    await waitResult(s, 2);
    assert.deepEqual(asked, ["primera"]);
    assert.equal(s.results[1].status, "saved");
    assert.ok(s.j.index.getNote(s.results[1].path)?.fm.parked, "aparcada hasta terminar el foco");
  } finally { await s.done(); }
});

test("captura/ask: una respuesta vacía del modelo deja el texto en «Sin organizar»", async () => {
  const s = await setup({ engine: makeEngine(() => NO_TEXT) });
  try {
    await s.call("POST", "/api/capture/ask", { text: "Llamar a Marta", context: { route: "/hoy" } });
    await until(() => s.results.length === 1);
    assert.equal(s.results[0].status, "saved");
    assert.match(s.results[0].path, /Llamar a Marta\.md$/);
  } finally { await s.done(); }
});
