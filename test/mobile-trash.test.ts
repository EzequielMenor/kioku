// JARV-78: papelera, restaurar y «Deshacer todo» desde el móvil. Todo se decide en el servidor.
// Bóvedas temporales, motor falso y claves de prueba; nunca datos reales.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Kioku } from "../src/core/kioku.ts";
import { startServer } from "../src/server/server.ts";
import { UndoStore } from "../src/assistant/undo.ts";
import { loadOrCreateMobileKey, revokeMobileKey } from "../src/server/key.ts";
import type { AssistantEngine } from "../src/assistant/engine.ts";
import { tmpVault } from "./helpers.ts";

const KEY = "a".repeat(64);
let serial = 0;
const FM = (extra: string) => `---\nid: 01J${String(++serial).padStart(23, "0")}\ncreated: 2026-10-27T00:00:00.000Z\n${extra}---\n`;
const SEED = {
  "Notas/Publica.md": FM("type: note\n") + "Texto público original.\n",
  "Notas/Otra.md": FM("type: note\n") + "Otra original.\n",
  "Privado/Secreto.md": FM("type: note\n") + "MARCASECRETA contenido reservado\n",
  "Privado/Proyecto oculto.md": FM("type: project\nstatus: active\n") + "MARCASECRETA proyecto\n",
};

type AskInput = Parameters<AssistantEngine["ask"]>[0];
type Tool = (name: string, args?: unknown) => Promise<{ text: string; isError?: boolean; undoId?: string }>;
type Script = (i: AskInput, tool: Tool) => Promise<string>;

/** Dos cambios en un mismo turno (la captura escribe directo). */
const twoWrites: Script = async (_i, tool) => {
  for (const [p, text] of [["Notas/Publica.md", "uno"], ["Notas/Otra.md", "dos"]]) {
    const r = await tool("append_to_note", { path: p, text });
    assert.ok(!r.isError, r.text);
  }
  return "hecho";
};

async function setup(script: Script = twoWrites) {
  const { root, cleanup } = tmpVault(SEED);
  const web = mkdtempSync(path.join(tmpdir(), "kioku-web-"));
  writeFileSync(path.join(web, "index.html"), "<h1>hola</h1>");
  mkdirSync(path.join(root, ".kioku"), { recursive: true });
  const config = (name: string, exclude: string[]) => writeFileSync(path.join(root, ".kioku", name), JSON.stringify({ exclude }));
  config("mobile.json", ["Privado/"]);
  const j = await Kioku.open({ root });
  const state = { script };
  const engine: AssistantEngine & { isolatesMobile: boolean } = {
    isolatesMobile: true,
    available: async () => ({ ok: true }),
    ask: async (i) => {
      const tool: Tool = async (name, args = {}) => (await fetch(`${i.daemonUrl}/api/assistant/tools/call`, {
        method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${i.session.token}` }, body: JSON.stringify({ name, args }),
      })).json() as never;
      return { answer: await state.script(i, tool) };
    },
  };
  let srv = await startServer(j, { port: 0, webDir: web, key: KEY, assistant: { engine } });
  const mk = loadOrCreateMobileKey(root);
  const call = async (method: string, p: string, body?: unknown, key: string | null = mk) => {
    const r = await fetch(srv.url + p, {
      method, headers: { ...(key ? { "x-kioku-key": key } : {}), ...(body === undefined ? {} : { "content-type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await r.text();
    return { status: r.status, text, json: (() => { try { return JSON.parse(text); } catch { return null; } })() as any };
  };
  /** Otro iPhone, emparejado con su propia credencial. */
  const pair = async () => {
    const invite = (await call("POST", "/api/devices/enrollments", {}, KEY)).json;
    const r = await fetch(srv.url + "/api/devices/redeem", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token: invite.token, name: "Otro" }) });
    return /kioku_key=([0-9a-f]{64})/.exec(r.headers.get("set-cookie") ?? "")![1];
  };
  const ask = (key = mk, extra: Record<string, unknown> = { surface: "capture" }) => call("POST", "/api/assistant/ask", { message: "Apunta estas dos cosas", ...extra }, key);
  const read = (rel: string) => readFileSync(path.join(root, rel), "utf8");
  return {
    j, root, mk, call, pair, ask, read, config, state,
    restart: async () => { await srv.close(); srv = await startServer(j, { port: 0, webDir: web, key: KEY, assistant: { engine } }); },
    done: async () => { await srv.close(); j.close(); cleanup(); rmSync(web, { recursive: true, force: true }); },
  };
}

const appended = (s: Awaited<ReturnType<typeof setup>>) => /uno/.test(s.read("Notas/Publica.md")) && /dos/.test(s.read("Notas/Otra.md"));
const restored = (s: Awaited<ReturnType<typeof setup>>) => s.read("Notas/Publica.md") === SEED["Notas/Publica.md"] && s.read("Notas/Otra.md") === SEED["Notas/Otra.md"];
const jobOf = async (s: Awaited<ReturnType<typeof setup>>, key?: string) => {
  const r = await s.ask(key);
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.actions.length, 2, r.text);
  return r.json.actions[0].sessionId as string;
};
const undoJob = (s: Awaited<ReturnType<typeof setup>>, sessionId: unknown, key?: string) => s.call("POST", "/api/assistant/undo-job", { sessionId }, key ?? s.mk);

/* ───────── Deshacer todo ───────── */

test("móvil, como lo hace la app: varios cambios quedan en borrador, se confirman y «Deshacer todo» los revierte", async () => {
  const s = await setup();
  try {
    await s.call("POST", "/api/assistant/permissions", { mode: "ask" });
    const drafted = await s.ask(s.mk, {}); // sin surface: "capture", como el chat de la app
    assert.equal(drafted.status, 200, drafted.text);
    assert.deepEqual(drafted.json.actions, []);
    assert.ok(restored(s), "el borrador no cambia nada");
    const confirmed = await s.call("POST", "/api/assistant/ask", { message: "sí, aplica" });
    assert.equal(confirmed.status, 200, confirmed.text);
    assert.ok(appended(s));
    assert.deepEqual(confirmed.json.actions.map((a: any) => a.jobUndo), [true], confirmed.text);
    assert.deepEqual(confirmed.json.actions[0].files.map((f: any) => f.path).sort(), ["Notas/Otra.md", "Notas/Publica.md"]);
    assert.doesNotMatch(confirmed.text, /owner|digest/);
    const sessionId = confirmed.json.actions[0].sessionId;

    const other = await s.pair();
    const theirs = (await s.call("GET", "/api/assistant/actions", undefined, other)).json;
    assert.ok(theirs.every((a: any) => !a.jobUndo), "otro móvil no lo ve como suyo");
    assert.equal((await undoJob(s, sessionId, other)).status, 404);
    assert.ok(appended(s));

    assert.equal((await undoJob(s, sessionId)).status, 200);
    assert.ok(restored(s));
  } finally { await s.done(); }
});

test("lo confirmado en el escritorio o aplicado desde Propuestas se queda sin dispositivo dueño", async () => {
  const s = await setup();
  try {
    const owners = async () => Promise.all((await new UndoStore(s.j).list(10)).map((r) => new UndoStore(s.j).ownerOf(r.id)));
    await s.call("POST", "/api/assistant/companion", { permissions: "ask" }, KEY);
    await s.call("POST", "/api/assistant/permissions", { mode: "ask" });
    await s.ask(KEY, {});
    await s.call("POST", "/api/assistant/ask", { message: "sí, aplica" }, KEY);
    assert.ok(appended(s), "confirmado desde el chat del escritorio");
    await s.ask(s.mk, {});
    const [pending] = await s.j.proposals.list("pending");
    assert.equal((await s.call("POST", `/api/proposals/${pending.id}/apply`, {})).status, 200);
    assert.deepEqual(await owners(), [null, null]);
    for (const a of (await s.call("GET", "/api/assistant/actions")).json) assert.ok(!a.jobUndo);
  } finally { await s.done(); }
});

test("móvil: deshace el turno entero de este dispositivo, también tras reiniciar, y repetirlo no cambia nada", async () => {
  const s = await setup();
  try {
    const reply = await s.ask();
    assert.deepEqual(reply.json.actions.map((a: any) => a.jobUndo), [true, true]);
    assert.doesNotMatch(reply.text, /owner|digest|MARCASECRETA/);
    const sessionId = reply.json.actions[0].sessionId;
    const listed = (await s.call("GET", "/api/assistant/actions")).json;
    assert.deepEqual(listed.map((a: any) => a.jobUndo), [true, true]);
    assert.ok(appended(s));
    await s.restart();
    const first = await undoJob(s, sessionId);
    assert.equal(first.status, 200, first.text);
    assert.equal(first.json.undone.length, 2);
    assert.ok(first.json.undone.every((a: any) => a.undone && a.files.every((f: any) => f.beforeText === null)));
    assert.ok(restored(s));
    // Respuesta perdida: el reintento confirma lo mismo sin tocar nada.
    writeFileSync(path.join(s.root, "Notas/Publica.md"), SEED["Notas/Publica.md"] + "después\n");
    const again = await undoJob(s, sessionId);
    assert.equal(again.status, 200);
    assert.deepEqual(again.json.undone.map((a: any) => a.id).sort(), first.json.undone.map((a: any) => a.id).sort());
    assert.match(s.read("Notas/Publica.md"), /después/);
    assert.deepEqual((await s.call("GET", "/api/assistant/actions")).json.map((a: any) => a.jobUndo), [undefined, undefined]);
  } finally { await s.done(); }
});

test("móvil: nunca deshace un trabajo de otro móvil ni del escritorio", async () => {
  const s = await setup();
  try {
    const other = await s.pair();
    const mine = await jobOf(s);
    const seen = (await s.call("GET", "/api/assistant/actions", undefined, other)).json;
    assert.ok(seen.length === 2 && seen.every((a: any) => a.jobUndo === undefined), "otro móvil no recibe el botón");
    assert.equal((await undoJob(s, mine, other)).status, 404);
    assert.ok(appended(s));

    const desktop = await s.call("POST", "/api/assistant/ask", { message: "Apunta estas dos cosas", surface: "capture" }, KEY);
    assert.equal(desktop.status, 200, desktop.text);
    const theirs = desktop.json.actions[0].sessionId;
    assert.match(theirs, /^[0-9a-f]{16}$/);
    const before = s.read("Notas/Publica.md");
    assert.equal((await undoJob(s, theirs)).status, 404);
    assert.equal((await undoJob(s, "ui")).status, 404);
    assert.equal((await undoJob(s, `mobile-${theirs}`)).status, 404);
    assert.equal(s.read("Notas/Publica.md"), before);
    // El escritorio sigue deshaciendo lo suyo como antes.
    assert.equal((await s.call("POST", "/api/assistant/undo-job", { sessionId: theirs }, KEY)).status, 200);

    revokeMobileKey(s.root);
    assert.equal((await undoJob(s, mine)).status, 401);
  } finally { await s.done(); }
});

test("móvil: si una sola acción del trabajo ya no es visible o no consta como suya, no se deshace nada", async () => {
  const s = await setup();
  try {
    const sessionId = await jobOf(s);
    for (const [name, exclude] of [["mobile.json", ["Privado/", "Notas/Otra.md"]], ["assistant.json", ["Notas/Otra.md"]]] as const) {
      s.config(name, [...exclude]);
      const r = await undoJob(s, sessionId);
      assert.equal(r.status, 404, name);
      assert.doesNotMatch(r.text, /Otra|Privado/);
      assert.ok(appended(s), name);
      assert.ok((await s.call("GET", "/api/assistant/actions")).json.every((a: any) => a.jobUndo === undefined));
      s.config(name, name === "mobile.json" ? ["Privado/"] : []);
    }
    // Una acción registrada sin dispositivo (versiones anteriores) bloquea el trabajo entero.
    const dir = path.join(s.root, ".kioku", "undo");
    const owner = readdirSync(dir).filter((f) => f.endsWith(".owner")).sort()[0];
    const digest = readFileSync(path.join(dir, owner), "utf8");
    rmSync(path.join(dir, owner));
    assert.equal((await undoJob(s, sessionId)).status, 404);
    assert.ok(appended(s));
    writeFileSync(path.join(dir, owner), digest);
    assert.equal((await undoJob(s, sessionId)).status, 200);
    assert.ok(restored(s));
  } finally { await s.done(); }
});

test("móvil: un trabajo con recuerdos, o que sigue en marcha, no se deshace; una nota editada después tampoco", async () => {
  const s = await setup();
  try {
    let during = 0;
    s.state.script = async (i, tool) => {
      await twoWrites(i, tool);
      during = (await undoJob(s, i.session.id)).status;
      return "hecho";
    };
    const sessionId = await jobOf(s);
    assert.equal(during, 409);
    assert.ok(appended(s));
    writeFileSync(path.join(s.root, "Notas/Otra.md"), s.read("Notas/Otra.md") + "mía\n");
    const r = await undoJob(s, sessionId);
    assert.equal(r.status, 409, r.text);
    assert.match(r.json.error, /Notas\/Otra\.md/);
    assert.match(s.read("Notas/Publica.md"), /uno/, "todo o nada");

    s.state.script = async (i, tool) => {
      await tool("append_to_note", { path: "Notas/Publica.md", text: "tres" });
      const undo = JSON.parse(readFileSync(path.join(s.root, ".kioku", "undo", readdirSync(path.join(s.root, ".kioku", "undo")).filter((f) => f.endsWith(".json")).sort().at(-1)!), "utf8"));
      const id = "01J" + "Z".repeat(23);
      writeFileSync(path.join(s.root, ".kioku", "undo", `${id}.json`), JSON.stringify({ ...undo, id, files: [], memories: [{ id: "recuerdo", before: null, after: null, afterHash: null }] }));
      writeFileSync(path.join(s.root, ".kioku", "undo", `${id}.owner`), readFileSync(path.join(s.root, ".kioku", "undo", `${undo.id}.owner`), "utf8"));
      assert.equal(undo.sessionId, i.session.id);
      return "hecho";
    };
    const withMemory = (await s.ask()).json.actions[0];
    assert.equal(withMemory.jobUndo, undefined);
    assert.equal((await undoJob(s, withMemory.sessionId)).status, 404);
    assert.match(s.read("Notas/Publica.md"), /tres/);
  } finally { await s.done(); }
});

test("móvil: no restaura con Deshacer todo una actividad que ahora cuelga de algo privado", async () => {
  const s = await setup();
  try {
    const created = await s.j.calendar.create({ id: "01J" + "B".repeat(23), title: "Cita", kind: "block", start: "2026-12-23T10:00", end: "2026-12-23T11:00" });
    s.state.script = async (i, tool) => { await twoWrites(i, tool); return "hecho"; };
    const sessionId = await jobOf(s);
    // Una acción del mismo trabajo cuya versión anterior apuntaba a un proyecto hoy privado.
    const dir = path.join(s.root, ".kioku", "undo");
    const file = readdirSync(dir).filter((f) => f.endsWith(".json")).sort()[0];
    const rec = JSON.parse(readFileSync(path.join(dir, file), "utf8"));
    const before = s.read(created.path).replace("type: block\n", "type: block\nproject: \"[[Proyecto oculto]]\"\n");
    rec.files.push({ path: created.path, beforeText: before, afterHash: (await s.j.vault.read(created.path)).hash });
    writeFileSync(path.join(dir, file), JSON.stringify(rec));
    assert.equal((await undoJob(s, sessionId)).status, 404);
    assert.ok(appended(s));
    assert.doesNotMatch(s.read(created.path), /Proyecto oculto/);
  } finally { await s.done(); }
});

/* ───────── Papelera ───────── */

const trash = async (s: Awaited<ReturnType<typeof setup>>, key?: string) => s.call("GET", "/api/trash", undefined, key ?? s.mk);
const restore = (s: Awaited<ReturnType<typeof setup>>, body: unknown) => s.call("POST", "/api/note/restore", body);

test("móvil: la papelera enseña solo lo visible, sin nombres ni recuentos de lo privado", async () => {
  const s = await setup();
  try {
    await s.j.deleteNote("Notas/Publica.md");
    await s.j.deleteNote("Privado/Secreto.md");
    // Actividad de calendario que cuelga de un proyecto privado: oculta aunque su carpeta no lo sea.
    mkdirSync(path.join(s.root, "Calendario"), { recursive: true });
    writeFileSync(path.join(s.root, "Calendario/oculta.md"), FM("type: block\ndate: 2026-12-23\nproject: \"[[Proyecto oculto]]\"\n") + "# MARCASECRETA cita\n");
    await s.j.reindex();
    await s.j.deleteNote("Calendario/oculta.md");
    // Copia sin metadatos fiables: su carpeta no se puede saber con seguridad.
    writeFileSync(path.join(s.root, ".kioku/trash/2026-01-01T00-00-00-000Z__Privado__antigua.md"), "MARCASECRETA\n");
    writeFileSync(path.join(s.root, ".kioku/trash/2026-01-01T00-00-00-001Z__Notas__antigua.md"), "vieja\n");

    const r = await trash(s);
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(r.json.items.map((i: any) => i.path), ["Notas/Publica.md"]);
    assert.deepEqual(Object.keys(r.json), ["items"]);
    assert.doesNotMatch(r.text, /Privado|Secreto|MARCASECRETA|oculta|antigua/);
    assert.match(r.json.items[0].hash, /^[0-9a-f]{40}$/);
    assert.match(r.json.items[0].trashedAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    // El escritorio sigue viendo todo.
    assert.equal((await trash(s, KEY)).json.items.length, 5);
    // Lo que pasó a privado desaparece de la lista y no se restaura.
    s.config("mobile.json", ["Privado/", "Notas/"]);
    assert.deepEqual((await trash(s)).json.items, []);
    const item = (await trash(s, KEY)).json.items.find((i: any) => i.path === "Notas/Publica.md");
    assert.equal((await restore(s, { path: item.path, id: item.id })).status, 403);
    assert.equal(existsSync(path.join(s.root, "Notas/Publica.md")), false);

    assert.equal((await s.call("GET", "/api/trash/otra")).status, 403);
    revokeMobileKey(s.root);
    assert.equal((await trash(s)).status, 401);
  } finally { await s.done(); }
});

test("móvil: restaura la copia elegida; el reintento es seguro y el destino ocupado no se pisa", async () => {
  const s = await setup();
  try {
    const rel = "Notas/Publica.md";
    await s.j.deleteNote(rel);
    await new Promise((r) => setTimeout(r, 5));
    writeFileSync(path.join(s.root, rel), "segunda versión\n");
    await s.j.reindex();
    await s.j.deleteNote(rel);
    const items = (await trash(s)).json.items;
    assert.equal(items.length, 2);
    const older = items[1];
    const ok = await restore(s, { path: rel, id: older.id, hash: older.hash });
    assert.equal(ok.status, 200, ok.text);
    assert.equal(s.read(rel), SEED[rel]);
    assert.ok(s.j.index.getNote(rel), "queda indexada");
    // Respuesta perdida: el reintento la da por restaurada sin tocar nada.
    assert.equal((await restore(s, { path: rel, id: older.id, hash: older.hash })).status, 200);
    assert.equal((await restore(s, { path: rel, id: older.id, hash: "0".repeat(40) })).status, 404);
    // Destino ocupado: ni se pisa ni se renombra; la copia sigue en la papelera.
    const busy = await restore(s, { path: rel, id: items[0].id, hash: items[0].hash });
    assert.equal(busy.status, 409, busy.text);
    assert.match(busy.json.error, /sigue en la papelera/);
    assert.equal(s.read(rel), SEED[rel]);
    assert.deepEqual((await trash(s)).json.items.map((i: any) => i.id), [items[0].id]);
  } finally { await s.done(); }
});

test("móvil: restaurar no cruza a lo privado (ids ajenos, nombres ambiguos, actividades ocultas y enlaces simbólicos)", async () => {
  const s = await setup();
  try {
    await s.j.deleteNote("Privado/Secreto.md");
    const secret = (await trash(s, KEY)).json.items[0];
    // «Privado__Secreto.md» en la raíz produce el mismo nombre de copia que «Privado/Secreto.md».
    for (const body of [{ path: "Privado__Secreto.md" }, { path: "Privado__Secreto.md", id: secret.id }, { path: "Notas/Publica.md", id: secret.id }]) {
      const r = await restore(s, body);
      assert.equal(r.status, 404, JSON.stringify(body) + r.text);
      assert.doesNotMatch(r.text, /Privado\/|MARCASECRETA/);
    }
    assert.equal(existsSync(path.join(s.root, "Privado__Secreto.md")), false);
    assert.equal((await restore(s, { path: "Privado/Secreto.md", id: secret.id })).status, 403);
    assert.equal((await trash(s, KEY)).json.items.length, 1);

    // Una carpeta visible que ahora es un enlace a lo privado.
    mkdirSync(path.join(s.root, "Enlace"), { recursive: true });
    writeFileSync(path.join(s.root, "Enlace/nota.md"), "visible\n");
    await s.j.reindex();
    await s.j.deleteNote("Enlace/nota.md");
    rmSync(path.join(s.root, "Enlace"), { recursive: true });
    symlinkSync(path.join(s.root, "Privado"), path.join(s.root, "Enlace"));
    assert.equal((await restore(s, { path: "Enlace/nota.md" })).status, 404);
    assert.equal(existsSync(path.join(s.root, "Privado/nota.md")), false);
    assert.deepEqual((await trash(s)).json.items, []);
  } finally { await s.done(); }
});
