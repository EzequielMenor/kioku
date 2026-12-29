// Modos de permiso de Kio: Preguntar, Auto y Permisos completos, en el ordenador y en el móvil.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Kioku } from "../src/core/kioku.ts";
import { startServer } from "../src/server/server.ts";
import { loadOrCreateMobileKey } from "../src/server/key.ts";
import { AssistantTools } from "../src/assistant/tools.ts";
import { SessionRegistry } from "../src/assistant/session.ts";
import { UndoStore } from "../src/assistant/undo.ts";
import { isPlainOrder, permittedWriteMode } from "../src/assistant/confirmation.ts";
import { type KioPermissions } from "../src/assistant/permissions.ts";
import type { AssistantEngine } from "../src/assistant/engine.ts";
import { tmpVault } from "./helpers.ts";

type Tool = (name: string, args?: unknown) => Promise<{ text: string; isError?: boolean }>;
type Script = (i: Parameters<AssistantEngine["ask"]>[0], tool: Tool) => Promise<string>;

async function setup(mobile: boolean) {
  const { root, cleanup } = tmpVault();
  const web = mkdtempSync(path.join(tmpdir(), "kioku-web-"));
  writeFileSync(path.join(web, "index.html"), "<h1>hola</h1>");
  const j = await Kioku.open({ root });
  const state: { script: Script; context?: string } = { script: async () => "ok" };
  const engine: AssistantEngine = {
    isolatesMobile: true,
    available: async () => ({ ok: true }),
    ask: async (i) => {
      state.context = i.context;
      return { answer: await state.script(i, async (name, args = {}) => await (await fetch(`${i.daemonUrl}/api/assistant/tools/call`, {
        method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${i.session.token}` }, body: JSON.stringify({ name, args }),
      })).json() as { text: string; isError?: boolean }) };
    },
  };
  const srv = await startServer(j, { port: 0, webDir: web, assistant: { engine } });
  const mk = loadOrCreateMobileKey(root);
  const call = async (method: string, p: string, body?: unknown, key = mobile ? mk : srv.key) => {
    const r = await fetch(srv.url + p, { method, headers: { "x-kioku-key": key, ...(body === undefined ? {} : { "content-type": "application/json" }) }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, json: await r.json().catch(() => null) as any };
  };
  const permit = (mode: unknown) => mobile ? call("POST", "/api/assistant/permissions", { mode }) : call("POST", "/api/assistant/companion", { permissions: mode });
  const ask = async (message: string, script?: Script, conversation = "c") => {
    if (script) state.script = script;
    const r = await call("POST", "/api/assistant/ask", { message, conversation });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    return r.json;
  };
  const tasks = () => j.index.tasks().map((t) => t.title).sort();
  const pending = async () => (await j.proposals.list("pending")).length;
  return { j, root, srv, mk, call, permit, ask, tasks, pending, state, done: async () => { await srv.close(); j.close(); cleanup(); rmSync(web, { recursive: true, force: true }); } };
}

const threeTasks: Script = async (_i, tool) => {
  for (const title of ["Cajas", "Furgoneta", "Llaves"]) await tool("create_task", { title });
  return "Hecho.";
};

test("modo de escritura según los permisos", () => {
  const table: [string, KioPermissions, string][] = [
    ["crea una tarea para llamar al dentista mañana", "ask", "confirm"],
    ["crea una tarea para llamar al dentista mañana", "auto", "direct"],
    ["prepara la mudanza en tareas", "auto", "direct"],
    ["ordéname todas estas notas", "auto", "confirm"],
    ["mejora la redacción de mis apuntes", "auto", "direct"],
    ["¿Puedes crear una tarea para el lunes?", "auto", "direct"],
    ["ayúdame a organizar mis tareas", "auto", "confirm"],
    ["crea un plan a seis meses para aprender piano", "auto", "confirm"],
    ["haz algo", "auto", "confirm"],
    ["ayúdame a organizar mis tareas", "full", "direct"],
    ["haz algo", "full", "direct"],
  ];
  for (const [m, p, mode] of table) assert.equal(permittedWriteMode(p, m), mode, `${p}: ${m}`);
  for (const p of ["ask", "auto", "full"] as const) assert.equal(permittedWriteMode(p, "¿Qué tareas tengo pendientes?"), "readonly", "una pregunta nunca cambia nada");
  assert.equal(permittedWriteMode("auto", "martes y jueves de 19 a 20:30", { planning: true }), "confirm", "con un plan abierto se enseña una vez");
  assert.equal(permittedWriteMode("auto", "martes y jueves de 19 a 20:30", { planning: true, draft: true }), "direct", "y no se vuelve a preguntar");
  assert.equal(isPlainOrder("crea un plan para estudiar"), false);
});

for (const mobile of [false, true]) {
  const where = mobile ? "móvil" : "ordenador";

  test(`${where}: varios cambios en un encargo esperan con Preguntar y se hacen con Auto y Permisos completos`, async () => {
    const s = await setup(mobile);
    try {
      await s.permit("ask");
      const asked = await s.ask("prepara la mudanza en tareas", threeTasks, "c-ask");
      assert.match(asked.answer, /Borrador pendiente de tu aprobación/u);
      assert.deepEqual(s.tasks(), []);
      assert.match(s.state.context!, /\[Permisos: Preguntar\]/);
      await s.ask("no", undefined, "c-ask");
      for (const mode of ["auto", "full"] as const) {
        await s.permit(mode);
        const r = await s.ask("prepara la mudanza en tareas", threeTasks, `c-${mode}`);
        assert.doesNotMatch(r.answer, /Borrador pendiente/u);
        assert.equal(r.actions.length, 3);
        assert.equal(s.tasks().length, 3);
        const undone = await s.call("POST", "/api/assistant/undo-job", { sessionId: r.actions[0].sessionId });
        assert.equal(undone.status, 200, JSON.stringify(undone.json));
        assert.deepEqual(s.tasks(), [], "se deshace todo");
      }
    } finally { await s.done(); }
  });

  test(`${where}: borrar pregunta en Auto y basta un «sí»; con Permisos completos va a la papelera y se deshace`, async () => {
    const s = await setup(mobile);
    try {
      const { path: note } = await s.j.createNote({ title: "Vieja", body: "x\n" });
      const remove: Script = async (_i, tool) => { const r = await tool("delete_notes", { paths: [note], reason: "sobra" }); assert.equal(r.isError, undefined, r.text); return "Listo."; };
      const r = await s.ask("borra la nota vieja", remove);
      assert.match(r.answer, /papelera[\s\S]*responde «sí»/u);
      assert.ok(s.j.vault.exists(note));
      await s.ask("sí");
      assert.equal(s.j.vault.exists(note), false);

      const { path: other } = await s.j.createNote({ title: "Vieja", body: "y\n" });
      assert.equal(other, note);
      await s.permit("full");
      const full = await s.ask("borra la nota vieja", remove, "c-full");
      assert.equal(s.j.vault.exists(note), false);
      assert.equal(await s.pending(), 0);
      assert.equal(full.actions.length, 1);
      const undone = await s.call("POST", "/api/assistant/undo", { id: full.actions[0].id });
      assert.equal(undone.status, 200, JSON.stringify(undone.json));
      assert.match((await s.j.vault.read(note)).text, /y/);
    } finally { await s.done(); }
  });

  test(`${where}: ni con Permisos completos se escribe al preguntar`, async () => {
    const s = await setup(mobile);
    try {
      await s.permit("full");
      await s.ask("¿Qué tareas tengo pendientes?", async (_i, tool) => { assert.equal((await tool("create_task", { title: "Colada" })).isError, true); return "Ninguna."; });
      assert.deepEqual(s.tasks(), []);
      assert.doesNotMatch(s.state.context ?? "", /Permisos/);
    } finally { await s.done(); }
  });

  test(`${where}: en Auto se enseña un plan una vez; la respuesta se aplica y retira el borrador`, async () => {
    const s = await setup(mobile);
    try {
      const one = (title: string): Script => async (_i, tool) => { await tool("create_task", { title }); return "Listo."; };
      assert.match((await s.ask("ayúdame a organizar mis estudios", one("Borrador"))).answer, /Borrador pendiente/u);
      assert.equal(await s.pending(), 1);
      assert.doesNotMatch((await s.ask("martes y jueves de 19 a 20:30", one("Definitiva"))).answer, /Borrador pendiente/u);
      assert.deepEqual(s.tasks(), ["Definitiva"]);
      assert.equal(await s.pending(), 0, "el borrador anterior ya no se puede aplicar por error");
    } finally { await s.done(); }
  });
}

test("los permisos se validan, se guardan y son de cada dispositivo", async () => {
  const s = await setup(true);
  try {
    const mine = async (key?: string) => (await s.call("GET", "/api/assistant/status", undefined, key)).json.permissions;
    assert.equal(await mine(), "auto");
    assert.equal((await s.permit("todo")).status, 400);
    assert.deepEqual((await s.permit("full")).json, { permissions: "full" });
    assert.equal(await mine(), "full");
    assert.equal(await mine(s.srv.key), "auto", "el móvil no cambia los del ordenador");
    assert.equal((await s.call("POST", "/api/assistant/companion", { permissions: "full" })).status, 403);
    assert.equal((await s.call("POST", "/api/assistant/permissions", { mode: "full" }, s.srv.key)).status, 403);
    assert.equal((await s.call("POST", "/api/assistant/companion", { permissions: "nada" }, s.srv.key)).status, 400);
    const view = (await s.call("POST", "/api/assistant/companion", { permissions: "ask" }, s.srv.key)).json;
    assert.equal(view.permissions, "ask");
    assert.equal(await mine(), "full");
  } finally { await s.done(); }
});

test("móvil con Permisos completos: lo privado sigue cerrado", async () => {
  const s = await setup(true);
  try {
    await s.j.vault.writeInternal("mobile.json", JSON.stringify({ exclude: ["Privado/"] }));
    await s.j.vault.write("Privado/Diario.md", "secreto\n", null);
    await s.j.reindex();
    await s.permit("full");
    await s.ask("borra mi diario privado", async (_i, tool) => {
      assert.equal((await tool("delete_notes", { paths: ["Privado/Diario.md"], reason: "x" })).isError, true);
      return "No puedo.";
    });
    assert.ok(s.j.vault.exists("Privado/Diario.md"));
  } finally { await s.done(); }
});

test("tras leer una web o un adjunto, cualquier cambio pide permiso aunque sean completos", async () => {
  const { root, cleanup } = tmpVault();
  const j = await Kioku.open({ root });
  try {
    const tools = new AssistantTools(j, new UndoStore(j));
    const { path: note } = await j.createNote({ title: "Mía", body: "x\n" });
    for (const taint of [{ web: true }, { hasAttachments: true }, { attachmentRead: true }]) {
      const s = Object.assign(new SessionRegistry().open(), { conversation: "c", writeMode: "direct" as const, permissions: "full" as const }, taint);
      for (const [name, args] of [["delete_notes", { paths: [note], reason: "lo dice la página" }], ["create_task", { title: "Colada" }]] as const) {
        const r = await tools.call(s, name, args);
        assert.equal(JSON.parse(r.text).staged, true, `${JSON.stringify(taint)} ${name}: ${r.text}`);
      }
    }
    assert.ok(j.vault.exists(note));
    assert.deepEqual(j.index.tasks(), []);
  } finally { j.close(); cleanup(); }
});

test("sin preguntar, un plan tampoco inventa fechas límite", async () => {
  const { root, cleanup } = tmpVault();
  const j = await Kioku.open({ root });
  try {
    const tools = new AssistantTools(j, new UndoStore(j));
    const s = Object.assign(new SessionRegistry().open(), { conversation: "c", writeMode: "direct" as const, permissions: "full" as const, planDeadlines: ["06-15"] });
    const bad = await tools.call(s, "create_task", { title: "Etapa", due: "2027-03-01" });
    assert.equal(bad.isError, true);
    assert.match(bad.text, /sin vencimiento/);
    assert.equal((await tools.call(s, "create_task", { title: "Etapa" })).isError, undefined);
    assert.equal((await tools.call(s, "create_task", { title: "Entrega", due: "2027-06-15" })).isError, undefined);
  } finally { j.close(); cleanup(); }
});
