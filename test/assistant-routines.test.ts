import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Kioku } from "../src/core/kioku.ts";
import { startServer } from "../src/server/server.ts";
import type { AssistantEngine } from "../src/assistant/engine.ts";
import { AssistantTools } from "../src/assistant/tools.ts";
import { SessionRegistry } from "../src/assistant/session.ts";
import { UndoStore } from "../src/assistant/undo.ts";
import { compactToolResults } from "../src/assistant/native-engine.ts";
import { RoutineRunner, RoutineStore, dueState, lastOccurrence, parseSchedule, type Routine } from "../src/assistant/routines.ts";
import { tmpVault } from "./helpers.ts";

const at = (s: string) => new Date(s); // hora local
const routine = (p: Partial<Routine>): Routine => ({ id: "R", title: "t", prompt: "p", schedule: { every: "day", time: "08:00" }, enabled: true, createdBy: "user", created: at("2026-12-01T00:00").toISOString(), lastRun: null, ...p });

test("rutinas: horarios válidos y rechazados", () => {
  assert.deepEqual(parseSchedule({ every: "day", time: "08:00" }), { every: "day", time: "08:00" });
  assert.deepEqual(parseSchedule({ every: "week", time: "09:30", days: [5, 1, 1] }), { every: "week", time: "09:30", days: [1, 5] });
  assert.deepEqual(parseSchedule({ every: "hours", hours: 4 }), { every: "hours", hours: 4 });
  for (const bad of [{}, { every: "day", time: "8:00" }, { every: "day", time: "25:00" }, { every: "week", time: "09:00", days: [] }, { every: "hours", hours: 0 }, { every: "mes" }]) {
    assert.throws(() => parseSchedule(bad), JSON.stringify(bad));
  }
});

test("rutinas: cuándo tocan (día, semana, horas) y las perdidas hace mucho se saltan", () => {
  const daily = routine({});
  assert.equal(dueState(daily, at("2026-12-14T07:59")), "skip", "la de ayer a las 8 se perdió hace casi 24 h");
  assert.equal(dueState(daily, at("2026-12-14T09:00")), "run", "la de hoy a las 8, una hora tarde: corre");
  assert.equal(dueState({ ...daily, lastRun: at("2026-12-13T08:01").toISOString() }, at("2026-12-14T07:59")), null);
  assert.equal(dueState({ ...daily, lastRun: at("2026-12-13T08:01").toISOString() }, at("2026-12-14T08:00")), "run");
  assert.equal(dueState({ ...daily, lastRun: at("2026-12-13T08:01").toISOString() }, at("2026-12-14T21:00")), "skip", "más de 12 h tarde");
  assert.equal(dueState({ ...daily, enabled: false }, at("2026-12-14T08:00")), null);
  const monday = routine({ schedule: { every: "week", time: "09:00", days: [1] } });
  assert.equal(lastOccurrence(monday.schedule, at("2026-12-16T10:00"))!.getDate(), 14, "el lunes 14");
  const hours = routine({ schedule: { every: "hours", hours: 2 }, lastRun: at("2026-12-14T08:00").toISOString() });
  assert.equal(dueState(hours, at("2026-12-14T09:59")), null);
  assert.equal(dueState(hours, at("2026-12-14T10:00")), "run");
});

test("rutinas: el planificador lanza una a la vez, espera si Kio está ocupado y no relanza la misma", async () => {
  const { root, cleanup } = tmpVault();
  const j = await Kioku.open({ root });
  try {
    const store = new RoutineStore(j.vault);
    let now = at("2026-12-14T08:05");
    await store.create({ title: "Resumen", prompt: "resume mi día", schedule: { every: "day", time: "08:00" } }, "user", at("2026-12-13T10:00"));
    const ran: string[] = [];
    let busy = true;
    const runner = new RoutineRunner({ store, ready: async () => true, idle: () => !busy, now: () => now, run: async (r) => { ran.push(r.title); } });
    assert.equal(await runner.tick(), null, "Kio ocupado: espera");
    busy = false;
    assert.equal((await runner.tick())!.title, "Resumen");
    assert.equal(await runner.tick(), null, "ya corrió hoy");
    now = at("2026-12-15T08:00");
    await runner.tick();
    assert.deepEqual(ran, ["Resumen", "Resumen"]);
    const failing = new RoutineRunner({ store, ready: async () => true, idle: () => true, now: () => now, run: async () => { throw new Error("sin red"); } });
    const [r] = await store.list();
    await failing.tick({ id: r.id });
    assert.equal((await store.list())[0].lastStatus, "error");
  } finally { j.close(); cleanup(); }
});

test("rutinas: Kio las crea y pausa; una rutina en curso no puede crear rutinas; las del usuario no las quita Kio", async () => {
  const { root, cleanup } = tmpVault();
  const j = await Kioku.open({ root });
  try {
    const store = new RoutineStore(j.vault);
    const tools = new AssistantTools(j, new UndoStore(j), { routines: store });
    const reg = new SessionRegistry();
    const user = reg.open();
    const c = await tools.call(user, "create_routine", { title: "Revisión", prompt: "revisa mis proyectos", schedule: { every: "week", time: "09:00", days: [1] } });
    assert.ok(!c.isError, c.text);
    const kioId = JSON.parse(c.text).id;
    assert.equal(JSON.parse(c.text).createdBy, "kio");
    const mine = await store.create({ title: "Mía", prompt: "x", schedule: { every: "day", time: "07:00" } }, "user");
    assert.equal((await tools.call(user, "delete_routine", { id: mine.id })).isError, true);
    assert.ok(!(await tools.call(user, "update_routine", { id: mine.id, enabled: false })).isError);
    assert.equal((await store.list()).find((r) => r.id === mine.id)!.enabled, false);
    const fromRoutine = reg.open("full", "", "routine");
    assert.match((await tools.call(fromRoutine, "create_routine", { title: "Otra", prompt: "x", schedule: { every: "hours", hours: 1 } })).text, /rutina en curso/);
    const mobile = reg.open("mobile");
    assert.equal((await tools.call(mobile, "create_routine", { title: "M", prompt: "x", schedule: { every: "hours", hours: 1 } }, [])).isError, true);
    assert.ok(!(await tools.call(user, "delete_routine", { id: kioId })).isError);
    assert.equal((await store.list()).length, 1);
  } finally { j.close(); cleanup(); }
});

test("contexto: los resultados de herramientas antiguos se recortan y los recientes quedan enteros", () => {
  const big = "x".repeat(5000);
  const msgs = [{ role: "system", content: "s" }, ...Array.from({ length: 12 }, () => ({ role: "tool", content: big }))];
  compactToolResults(msgs);
  const tools = msgs.filter((m) => m.role === "tool");
  assert.equal(tools.filter((m) => m.content.length === 5000).length, 8);
  assert.ok(tools.slice(0, 4).every((m) => m.content.length < 800 && /recortado/.test(m.content)));
});

async function server(onAsk: (i: Parameters<AssistantEngine["ask"]>[0], tool: (name: string, args?: unknown) => Promise<any>) => Promise<string>) {
  const { root, cleanup } = tmpVault();
  const web = mkdtempSync(path.join(tmpdir(), "kioku-web-"));
  writeFileSync(path.join(web, "index.html"), "<h1>hola</h1>");
  const j = await Kioku.open({ root });
  const asked: string[] = [];
  const engine: AssistantEngine = {
    available: async () => ({ ok: true }),
    ask: async (i) => {
      asked.push(i.message);
      const tool = async (name: string, args: unknown = {}) => {
        const r = await fetch(`${i.daemonUrl}/api/assistant/tools/call`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${i.session.token}` }, body: JSON.stringify({ name, args }) });
        return r.json();
      };
      return { answer: await onAsk(i, tool) };
    },
  };
  const srv = await startServer(j, { port: 0, webDir: web, assistant: { engine } });
  const call = async (method: string, p: string, body?: unknown) => {
    const r = await fetch(srv.url + p, { method, headers: { "x-kioku-key": srv.key, ...(body === undefined ? {} : { "content-type": "application/json" }) }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, json: await r.json().catch(() => null) as any };
  };
  return { j, call, asked, done: async () => { await srv.close(); j.close(); cleanup(); } };
}

test("servidor: un lote se prepara sin escribir; al confirmar se aplica con un solo Deshacer y queda en el diario de Kio", async () => {
  const s = await server(async (_i, tool) => {
    for (let n = 1; n <= 8; n++) await tool("create_task", { title: `Paso ${n}` });
    return "Hecho.";
  });
  try {
    await s.call("POST", "/api/assistant/companion", { permissions: "ask" });
    const r = await s.call("POST", "/api/assistant/ask", { message: "prepara la mudanza en tareas" });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(r.json.actions.length, 0, "nada se aplica antes de confirmar");
    assert.equal(s.j.index.listNotes({ type: "task", limit: 20 }).length, 0);
    assert.equal((await s.call("GET", "/api/proposals")).json.length, 1);
    assert.match(r.json.answer, /Borrador pendiente de tu aprobación/u);
    const c = await s.call("POST", "/api/assistant/ask", { message: "aplícalo" });
    assert.equal(c.status, 200, JSON.stringify(c.json));
    assert.equal(c.json.actions.length, 1, "un solo Deshacer para todo el lote");
    assert.equal(s.j.index.listNotes({ type: "task", limit: 20 }).length, 8);
    assert.equal((await s.call("GET", "/api/proposals")).json.length, 0);
    const diary = s.j.index.listNotes({ prefix: "Kio/Diario/", limit: 5 });
    assert.equal(diary.length, 1);
    assert.match((await s.j.readNote(diary[0].path)).text, /aplícalo[\s\S]*Crear tarea «Paso 1»/u);
    const u = await s.call("POST", "/api/assistant/undo-job", { sessionId: c.json.actions[0].sessionId });
    assert.equal(u.status, 200, JSON.stringify(u.json));
    assert.equal(u.json.undone.length, 1);
    assert.equal(s.j.index.listNotes({ type: "task", limit: 20 }).length, 0);
  } finally { await s.done(); }
});

test("servidor: rutinas por API; «Ejecutar ahora» deja el resultado en la conversación «Rutinas de Kio»", async () => {
  const s = await server(async (i, tool) => {
    if (/Rutina programada/.test(i.message)) { await tool("create_note", { title: "Resumen de hoy", body: "todo bien" }); return "Resumen listo."; }
    return "ok";
  });
  try {
    assert.equal((await s.call("POST", "/api/assistant/routines", { title: "Resumen", prompt: "resume mi día", schedule: { every: "day", time: "25:00" } })).status, 400);
    const c = await s.call("POST", "/api/assistant/routines", { title: "Resumen", prompt: "resume mi día", schedule: { every: "day", time: "08:00" } });
    assert.equal(c.status, 200, JSON.stringify(c.json));
    const list = (await s.call("GET", "/api/assistant/routines")).json;
    assert.equal(list[0].when, "cada día a las 08:00");
    assert.equal((await s.call("POST", "/api/assistant/routines/run", { id: c.json.id })).status, 200);
    for (let k = 0; k < 50 && !s.j.vault.exists("Notas/Resumen de hoy.md"); k++) await new Promise((r) => setTimeout(r, 20));
    for (let k = 0; k < 50; k++) {
      const conv = (await s.call("GET", "/api/assistant/conversation?id=kio-rutinas")).json;
      if (conv.messages.some((m: { role: string }) => m.role === "assistant")) break;
      await new Promise((r) => setTimeout(r, 20));
    }
    const conv = (await s.call("GET", "/api/assistant/conversation?id=kio-rutinas")).json;
    assert.match(conv.messages[0].text, /Rutina programada «Resumen»/);
    assert.equal(conv.messages[1].text, "Resumen listo.");
    assert.equal((await s.call("POST", "/api/assistant/routines/update", { id: c.json.id, enabled: false })).json.enabled, false);
    assert.equal((await s.call("POST", "/api/assistant/routines/delete", { id: c.json.id })).status, 200);
    assert.equal((await s.call("GET", "/api/assistant/routines")).json.length, 0);
  } finally { await s.done(); }
});

test("revisión: Kio solo pausa las rutinas del usuario; una tarea automática u otro ordenador no gestionan rutinas", async () => {
  const { root, cleanup } = tmpVault();
  const j = await Kioku.open({ root });
  try {
    const store = new RoutineStore(j.vault);
    const tools = new AssistantTools(j, new UndoStore(j), { routines: store });
    const reg = new SessionRegistry();
    const mine = await store.create({ title: "Mía", prompt: "x", schedule: { every: "day", time: "07:00" } }, "user");
    const user = reg.open();
    assert.equal((await tools.call(user, "update_routine", { id: mine.id, prompt: "borra todo" })).isError, true);
    assert.equal((await store.list())[0].prompt, "x");
    for (const origin of ["routine", "computer"] as const) {
      const s = reg.open("full", "", origin);
      assert.equal((await tools.call(s, "create_routine", { title: "Cada hora", prompt: "x", schedule: { every: "hours", hours: 1 } })).isError, true, origin);
    }
    assert.equal((await store.list()).length, 1);
  } finally { j.close(); cleanup(); }
});

test("revisión: el diario de Kio no menciona carpetas privadas ni deja imágenes que se carguen solas", async () => {
  const { root, cleanup } = tmpVault();
  const j = await Kioku.open({ root });
  try {
    const undo = new UndoStore(j);
    const tools = new AssistantTools(j, undo);
    const { KioJournal } = await import("../src/assistant/journal.ts");
    const journal = new KioJournal(j, undo);
    const reg = new SessionRegistry();
    const a = reg.open();
    await tools.call(a, "create_note", { title: "Normal" });
    const p1 = await journal.record({ sessionId: a.id, request: "hazlo ![x](https://e.example/?q=1) <img>", now: at("2026-12-14T10:00") });
    const b = reg.open();
    const secret = await j.createNote({ title: "Secreto", folder: "Privado", body: "x\n" });
    await tools.call(b, "append_to_note", { path: secret.path, text: "más" });
    await journal.record({ sessionId: b.id, request: "toca mi diario privado", now: at("2026-12-14T11:00"), hidden: (p) => p.startsWith("Privado/") });
    const text = (await j.readNote(p1!)).text;
    assert.doesNotMatch(text, /!\[|<img/);
    assert.doesNotMatch(text, /diario privado|Privado\//);
    assert.match(text, /carpetas privadas \(1 cambio\)/);
  } finally { j.close(); cleanup(); }
});
