// JARV-46: aviso por tarea (fecha + hora en el frontmatter), un solo programador, posponer y repeticiones.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createDecipheriv, createECDH, hkdfSync } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Kioku } from "../src/core/kioku.ts";
import { parseNote } from "../src/core/markdown.ts";
import {
  DEFAULT_NOTIFY_CONFIG, POSTPONE_ACTIONS, dueNotifications, normalizeRemind, parsePostponeAction, parseRemind,
  postponeTaskSchedule, type Notification, type NotifyTask,
} from "../src/core/notifications.ts";
import { Notifier, type Channel } from "../src/server/notifier.ts";
import { PushStore, pushChannel } from "../src/server/webpush.ts";
import { startServer } from "../src/server/server.ts";
import { loadOrCreateMobileKey } from "../src/server/key.ts";
import { AssistantTools } from "../src/assistant/tools.ts";
import { SessionRegistry } from "../src/assistant/session.ts";
import { UndoStore } from "../src/assistant/undo.ts";
import { NativeEngine } from "../src/assistant/native-engine.ts";
import { addDays, localDate } from "../src/core/dates.ts";
import { parseCapture } from "../src/core/capture.ts";
import { tmpVault } from "./helpers.ts";

const at = (s: string) => new Date(s);
const task = (o: Partial<NotifyTask> = {}): NotifyTask => ({ path: "Tareas/Llamar.md", title: "Llamar a Ana", due: "2026-12-24", status: "todo", ...o });
const run = (now: string, o: { tasks?: NotifyTask[]; fired?: string[]; visible?: (p: string) => boolean } = {}) =>
  dueNotifications({ now: at(now), events: [], tasks: o.tasks ?? [task({ remind: "09:00" })], fired: new Set(o.fired ?? []), config: DEFAULT_NOTIFY_CONFIG, visible: o.visible });

test("recordatorio: suena a su hora local, una sola vez y con las cuatro acciones de posponer", () => {
  const reminders = (now: string, o: { fired?: string[] } = {}) => run(now, o).filter((n) => n.kind === "reminder");
  assert.equal(reminders("2026-12-24T08:59:59").length, 0);
  const n = reminders("2026-12-24T09:00:00");
  assert.equal(n.length, 1);
  assert.equal(n[0].title, "Llamar a Ana");
  assert.match(n[0].body, /09:00/);
  assert.deepEqual(n[0].paths, ["Tareas/Llamar.md"]);
  assert.deepEqual(n[0].actions?.map((a) => a.action), ["1h", "tomorrow", "next-week", "someday"]);
  assert.deepEqual(POSTPONE_ACTIONS.map((a) => a.label), ["Posponer 1 h", "Mañana", "La semana que viene", "Algún día"]);
  assert.equal(reminders("2026-12-24T09:01:00", { fired: [n[0].id] }).length, 0);
  assert.equal(reminders("2026-12-24T10:00:00", { fired: [n[0].id] }).length, 0);
});

test("recordatorio: tarea hecha o descartada no avisa; sin recordatorio no aparece ningún aviso nuevo", () => {
  for (const status of ["done", "dropped"]) assert.equal(run("2026-12-24T09:00:00", { tasks: [task({ remind: "09:00", status })] }).length, 0);
  const plain = run("2026-12-24T09:00:00", { tasks: [task({ due: "2026-12-24" })] });
  assert.equal(plain.some((n) => n.kind === "reminder"), false);
  assert.equal(plain.length, 1, "solo el resumen de siempre");
  assert.equal(plain[0].kind, "digest");
});

test("recordatorio: privado no sale para el canal que no lo ve, ni su título", () => {
  const visible = (p: string) => !p.startsWith("Privado/");
  const tasks = [task({ path: "Privado/Secreta.md", title: "Título oculto", remind: "09:00" }), task({ remind: "09:00" })];
  const n = run("2026-12-24T09:00:00", { tasks, visible });
  assert.equal(n.filter((x) => x.kind === "reminder").length, 1);
  assert.doesNotMatch(JSON.stringify(n), /Título oculto|Secreta/);
  assert.equal(run("2026-12-24T09:00:00", { tasks: [tasks[0]], visible }).some((x) => x.kind === "reminder"), false);
});

test("recordatorio: si el Mac estaba dormido se recupera una vez; varios atrasados se agrupan y los de más de 24 h no avisan", () => {
  const one = run("2026-12-24T11:30:00").filter((n) => n.kind === "reminder");
  assert.equal(one.length, 1);
  assert.match(one[0].body, /atrasado/i);
  const later = run("2026-12-24T11:30:00", { fired: [one[0].id] });
  assert.equal(later.some((n) => n.kind === "reminder"), false, "no se repite");
  const many = run("2026-12-24T11:30:00", {
    tasks: [task({ remind: "09:00" }), task({ path: "Tareas/A.md", title: "A", remind: "09:00" }), task({ path: "Tareas/B.md", title: "B", remind: "09:00" })],
  });
  assert.equal(many.filter((n) => n.kind === "reminder").length, 1, "una sola notificación, sin avalancha");
  assert.match(many.find((n) => n.kind === "reminder")!.body, /A/);
  assert.equal(many.find((n) => n.kind === "reminder")!.ids?.length, 3);
  assert.equal(run("2026-12-25T10:00:00").some((n) => n.kind === "reminder"), false, "más de 24 h tarde no avisa");
});

test("recordatorio: la hora y la zona no duplican (mismo id tras cambiar el reloj) y la forma del frontmatter se valida", () => {
  assert.equal(parseRemind("9:00"), "09:00", "al leer admite las mismas formas que al escribir");
  assert.equal(parseRemind("09:05"), "09:05");
  assert.equal(parseRemind("24:00"), null);
  assert.equal(parseRemind("9"), null);
  assert.equal(normalizeRemind("09:00"), "09:00");
  assert.equal(normalizeRemind("9:00"), "09:00");
  assert.equal(normalizeRemind("29:00"), null);
  const first = run("2026-12-24T09:00:00").find((n) => n.kind === "reminder")!;
  assert.equal(run("2026-12-24T08:58:00", { fired: [first.id] }).some((n) => n.kind === "reminder"), false, "atrasar el reloj no repite");
});

test("posponer: 1 h desde ahora (o desde el aviso si aún no llegó), mañana, la semana que viene y algún día", () => {
  const now = new Date(2026, 11, 23, 10, 0, 0);
  assert.deepEqual(postponeTaskSchedule("2026-12-23", "09:00", "1h", now), { due: "2026-12-23", remind: "11:00" });
  assert.deepEqual(postponeTaskSchedule("2026-12-23", "12:00", "1h", now), { due: "2026-12-23", remind: "13:00" });
  assert.deepEqual(postponeTaskSchedule("2026-12-23", "09:00", "tomorrow", now), { due: "2026-12-24" });
  assert.deepEqual(postponeTaskSchedule("2026-12-23", "09:00", "next-week", now), { due: "2026-12-30" });
  assert.deepEqual(postponeTaskSchedule("2026-12-23", "09:00", "someday", now), { due: null, remind: null });
  assert.deepEqual(postponeTaskSchedule("2026-12-23", null, "tomorrow", now), { due: "2026-12-24" });
  assert.throws(() => postponeTaskSchedule("2026-12-23", null, "1h", now), /aviso/);
  assert.equal(parsePostponeAction("tomorrow"), "tomorrow");
  assert.equal(parsePostponeAction("mañana"), "tomorrow");
  assert.equal(parsePostponeAction("1 hora"), "1h");
  assert.equal(parsePostponeAction(" semana que viene "), "next-week");
  assert.equal(parsePostponeAction("algun dia"), "someday");
  assert.equal(parsePostponeAction("otra cosa"), null);
});

async function setupClock(start = "2026-12-23T10:00:00", files: Record<string, string> = {}) {
  const v = tmpVault(files);
  const clock = { t: new Date(start).getTime() };
  const j = await Kioku.open({ root: v.root, now: () => new Date(clock.t) });
  const sent: Notification[] = [];
  const ch: Channel = { name: "fake", enabled: () => true, visible: () => true, send: async (n) => { sent.push(n); } };
  return { v, j, sent, ch, at: (s: string) => { clock.t = new Date(s).getTime(); }, close: () => { j.close(); v.cleanup(); } };
}

test("núcleo y notificador: «recuérdame» con fecha y hora crea la tarea con aviso y suena una vez, también tras reiniciar", async () => {
  const s = await setupClock();
  try {
    const note = await s.j.createTask({ title: "Llamar a Ana", due: "2026-12-24", remind: "9:00" });
    assert.equal(note.fm.remind, "09:00");
    assert.equal(s.j.index.tasks()[0].remind, "09:00");
    await assert.rejects(s.j.createTask({ title: "Sin fecha", remind: "09:00" }), /fecha/);
    await assert.rejects(s.j.createTask({ title: "Hora mala", due: "2026-12-24", remind: "25:00" }), /aviso|hora/i);
    const n = new Notifier(s.j, [s.ch], () => new Date("2026-12-24T08:59:00"));
    await n.tick();
    assert.equal(s.sent.length, 0);
    const due = new Notifier(s.j, [s.ch], () => new Date("2026-12-24T09:00:00"));
    await due.tick();
    await due.tick();
    assert.equal(s.sent.filter((n) => n.kind === "reminder").length, 1);
    assert.equal(s.sent.find((n) => n.kind === "reminder")?.title, "Llamar a Ana");
    await new Notifier(s.j, [s.ch], () => new Date("2026-12-24T09:05:00")).tick();
    assert.equal(s.sent.filter((n) => n.kind === "reminder").length, 1, "reintentar o reiniciar no repite");
  } finally { s.close(); }
});

test("núcleo y notificador: hecha, descartada o borrada no avisa; Deshacer/reabrir lo recupera", async () => {
  const s = await setupClock("2026-12-24T08:00:00");
  try {
    const one = await s.j.createTask({ title: "Hecha", due: "2026-12-24", remind: "09:00" });
    await s.j.setTaskStatus(one.path, "done");
    const two = await s.j.createTask({ title: "Descartada", due: "2026-12-24", remind: "09:00" });
    await s.j.setTaskStatus(two.path, "dropped");
    const three = await s.j.createTask({ title: "Borrada", due: "2026-12-24", remind: "09:00" });
    await s.j.deleteNote(three.path);
    await new Notifier(s.j, [s.ch], () => new Date("2026-12-24T09:00:00")).tick();
    assert.equal(s.sent.length, 0, "ninguna de las tres avisa");
    await s.j.setTaskStatus(one.path, "todo");
    await s.j.setTaskStatus(two.path, "todo");
    await s.j.restoreNote(three.path);
    await new Notifier(s.j, [s.ch], () => new Date("2026-12-24T09:00:00")).tick();
    assert.equal(s.sent.filter((n) => n.kind === "reminder").length, 3, "reabrir y restaurar las recupera");
  } finally { s.close(); }
});

test("repetición: la siguiente hereda el aviso relativo a su nuevo vencimiento y la hecha no avisa", async () => {
  const s = await setupClock("2026-12-23T12:00:00");
  try {
    const t = await s.j.createTask({ title: "Regar", due: "2026-12-23", remind: "09:00", });
    await s.j.setProps(t.path, { repeat: "cada semana" });
    const done = await s.j.setTaskStatus(t.path, "done");
    assert.equal(done.repeat?.next?.due, "2026-12-30");
    const next = parseNote((await s.j.vault.read(done.repeat!.next!.path)).text, done.repeat!.next!.path);
    assert.equal(next.frontmatter.remind, "09:00");
    assert.equal(next.frontmatter.due, "2026-12-30");
    const sent: Notification[] = [];
    const ch: Channel = { name: "fake", enabled: () => true, visible: () => true, send: async (n) => { sent.push(n); } };
    await new Notifier(s.j, [ch], () => new Date("2026-12-23T09:00:00")).tick();
    assert.equal(sent.length, 0, "la completada no avisa");
    await new Notifier(s.j, [ch], () => new Date("2026-12-30T09:00:00")).tick();
    assert.equal(sent.filter((n) => n.kind === "reminder").length, 1);
    assert.equal(sent.find((n) => n.kind === "reminder")?.title, "Regar");
  } finally { s.close(); }
});

test("posponer: mueve fecha y aviso con control de conflictos y sin perder el resto del texto", async () => {
  const s = await setupClock("2026-12-23T10:00:00");
  try {
    const t = await s.j.createTask({ title: "Llamar", due: "2026-12-23", remind: "09:00" });
    await s.j.setProps(t.path, { custom: "conservar", body: undefined });
    const cur = await s.j.vault.read(t.path);
    const next = await s.j.postponeTask(t.path, "1h", cur.hash);
    assert.deepEqual([next.fm.due, next.fm.remind, next.fm.custom], ["2026-12-23", "11:00", "conservar"]);
    const after = await s.j.readNote(t.path);
    await assert.rejects(s.j.postponeTask(t.path, "tomorrow", cur.hash), /cambió/);
    assert.equal((await s.j.readNote(t.path)).text, after.text, "un conflicto no escribe");
    const tomorrow = await s.j.postponeTask(t.path, "tomorrow", after.hash);
    assert.deepEqual([tomorrow.fm.due, tomorrow.fm.remind], ["2026-12-24", "11:00"]);
    const week = await s.j.postponeTask(t.path, "next-week", (await s.j.readNote(t.path)).hash);
    assert.deepEqual([week.fm.due, week.fm.remind], ["2026-12-30", "11:00"]);
    const someday = await s.j.postponeTask(t.path, "someday", (await s.j.readNote(t.path)).hash);
    assert.deepEqual([someday.fm.due, someday.fm.remind], [undefined, undefined]);
    const plain = await s.j.createTask({ title: "Sin aviso", due: "2026-12-23" });
    await assert.rejects(s.j.postponeTask(plain.path, "1h", (await s.j.readNote(plain.path)).hash), /aviso/);
    const moved = await s.j.postponeTask(plain.path, "tomorrow", (await s.j.readNote(plain.path)).hash);
    assert.deepEqual([moved.fm.due, moved.fm.remind], ["2026-12-24", undefined]);
  } finally { s.close(); }
});

test("API: posponer usa hash (409/400), funciona desde el móvil y respeta lo privado", async () => {
  const v = tmpVault();
  const web = mkdtempSync(path.join(tmpdir(), "kioku-rem-web-"));
  writeFileSync(path.join(web, "index.html"), "<h1>x</h1>");
  mkdirSync(path.join(v.root, ".kioku"), { recursive: true });
  writeFileSync(path.join(v.root, ".kioku", "mobile.json"), JSON.stringify({ exclude: ["Privado/"] }));
  const clock = { t: new Date("2026-12-23T10:00:00").getTime() };
  const j = await Kioku.open({ root: v.root, now: () => new Date(clock.t) });
  const KEY = "f".repeat(64);
  const srv = await startServer(j, { port: 0, webDir: web, key: KEY });
  const mk = loadOrCreateMobileKey(v.root);
  const call = async (method: string, p: string, body?: unknown, key = KEY) => {
    const r = await fetch(srv.url + p, { method, headers: { ...(key ? { "x-kioku-key": key } : {}), ...(body === undefined ? {} : { "content-type": "application/json" }) }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, text: await r.text(), get json() { try { return JSON.parse(this.text); } catch { return null; } } };
  };
  try {
    const made = await call("POST", "/api/task/create", { title: "Llamar", due: "2026-12-23", remind: "9:00" });
    assert.equal(made.status, 200, made.text);
    const rel = made.json.path as string;
    const note = j.index.getNote(rel)!;
    assert.equal(note.fm.remind, "09:00");
    const stale = "0".repeat(64);
    const bad = await call("POST", "/api/task/postpone", { path: rel, action: "tomorrow", hash: stale });
    assert.equal(bad.status, 409, bad.text);
    const invalid = await call("POST", "/api/task/postpone", { path: rel, action: "raro", hash: made.json.hash });
    assert.equal(invalid.status, 400, invalid.text);
    const missing = await call("POST", "/api/task/postpone", { path: rel, action: "tomorrow" });
    assert.equal(missing.status, 400, missing.text);
    const ok = await call("POST", "/api/task/postpone", { path: rel, action: "1h", hash: made.json.hash }, mk);
    assert.equal(ok.status, 200, ok.text);
    assert.deepEqual([ok.json.due, ok.json.remind], ["2026-12-23", "11:00"]);
    await j.vault.write("Privado/Oculta.md", "---\ntype: task\nstatus: todo\ndue: 2026-12-24\nremind: '09:00'\n---\n");
    await j.notifyNoteChanged("Privado/Oculta.md");
    const privHash = (await call("GET", "/api/note?path=" + encodeURIComponent("Privado/Oculta.md"))).json.hash;
    const priv = await call("POST", "/api/task/postpone", { path: "Privado/Oculta.md", action: "tomorrow", hash: privHash }, mk);
    assert.equal(priv.status, 403, priv.text);
  } finally { await srv.close(); j.close(); v.cleanup(); rmSync(web, { recursive: true, force: true }); }
});

test("Kio: create_task y set_props guardan el aviso, postpone_task lo mueve y Deshacer lo revierte", async () => {
  const s = await setupClock("2026-12-23T10:00:00");
  try {
    const undo = new UndoStore(s.j);
    const tools = new AssistantTools(s.j, undo);
    const sess = new SessionRegistry().open();
    const call = async (name: string, args: unknown) => {
      const r = await tools.call(sess, name, args);
      return { ...r, json: r.isError ? null : JSON.parse(r.text) };
    };
    const made = await call("create_task", { title: "Llamar a Ana", due: "2026-12-24", remind: "9:00" });
    assert.ok(!made.isError, made.text);
    const path = made.json.path as string;
    assert.deepEqual([s.j.index.getNote(path)!.fm.due, s.j.index.getNote(path)!.fm.remind], ["2026-12-24", "09:00"]);
    const bad = await call("create_task", { title: "Mala", remind: "09:00" });
    assert.equal(bad.isError, true);
    assert.match(bad.text, /fecha/i);
    const badTime = await call("create_task", { title: "Mala", due: "2026-12-24", remind: "9:99" });
    assert.equal(badTime.isError, true);
    const set = await call("set_props", { path, props: { remind: "8:30" } });
    assert.ok(!set.isError, set.text);
    assert.equal(s.j.index.getNote(path)!.fm.remind, "08:30");
    const moved = await call("postpone_task", { path, action: "tomorrow" });
    assert.ok(!moved.isError, moved.text);
    assert.deepEqual([moved.json.due, moved.json.remind], ["2026-12-24", "08:30"]);
    const undone = await undo.undo(moved.undoId!);
    assert.equal(s.j.index.getNote(path)!.fm.remind, "08:30");
    assert.equal(undone.summary.includes("Posponer"), true);
    const first = await call("postpone_task", { path, action: "1h" });
    assert.deepEqual([first.json.due, first.json.remind], ["2026-12-24", "09:30"]);
    const all = await call("list_tasks", {});
    assert.equal(all.json.find((t: { path: string }) => t.path === path).remind, "09:30");
  } finally { s.close(); }
});

test("móvil: el push de una tarea privada no sale; el de la visible lleva acciones de posponer", async () => {
  const s = await setupClock("2026-12-23T08:00:00");
  try {
    const store = await PushStore.open(s.v.root);
    const ua = createECDH("prime256v1"); ua.generateKeys();
    const auth = Buffer.alloc(16, 9);
    await store.add({ endpoint: "https://web.push.apple.com/ok", keys: { p256dh: ua.getPublicKey().toString("base64url"), auth: auth.toString("base64url") } });
    const calls: Buffer[] = [];
    const fetcher = (async (_url: string, init: { body: Buffer }) => { calls.push(init.body); return { status: 201 }; }) as unknown as typeof fetch;
    const ch = pushChannel(s.j, store, { fetch: fetcher, exclude: async () => ["Privado/"] });
    // Tarea privada real en la carpeta excluida del móvil.
    await s.j.vault.write("Privado/Oculta.md", "---\ntype: task\nstatus: todo\ndue: 2026-12-23\nremind: '09:00'\n---\nTítulo oculto SECRETO\n");
    await s.j.notifyNoteChanged("Privado/Oculta.md");
    const ok = await s.j.createTask({ title: "Llamar a Ana", due: "2026-12-23", remind: "09:00" });
    const n = new Notifier(s.j, [ch], () => new Date("2026-12-23T09:00:00"), () => undefined);
    await n.tick();
    const payloads = calls.map((body) => {
      const salt = body.subarray(0, 16), idlen = body[20], asPub = body.subarray(21, 21 + idlen), ct = body.subarray(21 + idlen);
      const ikm = Buffer.from(hkdfSync("sha256", ua.computeSecret(asPub), auth, Buffer.concat([Buffer.from("WebPush: info\0"), ua.getPublicKey(), asPub]), 32));
      const cek = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16));
      const nonce = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: nonce\0"), 12));
      const d = createDecipheriv("aes-128-gcm", cek, nonce); d.setAuthTag(ct.subarray(ct.length - 16));
      const plain = Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()]);
      return JSON.parse(plain.subarray(0, plain.lastIndexOf(2)).toString());
    });
    assert.equal(payloads.filter((p) => p.kind === "reminder").length, 1, "solo sale el aviso de la tarea visible");
    assert.doesNotMatch(JSON.stringify(payloads), /SECRETO|Título oculto/);
    const payload = payloads.find((p) => p.kind === "reminder");
    assert.equal(payload.title, "Llamar a Ana");
    assert.deepEqual(payload.paths, [ok.path]);
    assert.deepEqual(payload.actions.map((a: { action: string }) => a.action), ["1h", "tomorrow", "next-week", "someday"]);
  } finally { s.close(); }
});

test("Kio con Ollama simulado: «recuérdame mañana a las 9 llamar a Ana» crea la tarea con aviso", async () => {
  const mock = spawn(process.execPath, [path.join(import.meta.dirname, "..", "scripts", "mock-ollama.mjs"), "0"], { stdio: ["ignore", "pipe", "inherit"] });
  const { root, cleanup } = tmpVault();
  const web = mkdtempSync(path.join(tmpdir(), "kioku-rem-mock-"));
  const userHome = mkdtempSync(path.join(tmpdir(), "kioku-rem-home-"));
  try {
    const base = await new Promise<string>((ok, ko) => {
      mock.stdout.on("data", (d: Buffer) => { const m = /http:\/\/127\.0\.0\.1:(\d+)/.exec(String(d)); if (m) ok(`http://127.0.0.1:${m[1]}/v1`); });
      mock.on("exit", () => ko(new Error("el simulador no arrancó")));
    });
    writeFileSync(path.join(web, "index.html"), "<h1>hola</h1>");
    mkdirSync(path.join(root, ".kioku"), { recursive: true });
    writeFileSync(path.join(root, ".kioku", "assistant.json"), JSON.stringify({ model: { provider: "ollama", default: "qwen3.5:9b", base_url: base } }));
    const j = await Kioku.open({ root });
    const engine = new NativeEngine({ homeDir: root, userHome, env: {} });
    const srv = await startServer(j, { port: 0, webDir: web, assistant: { engine }, agentState: { successMs: 30, errorMs: 30 } });
    try {
      const r = await fetch(`${srv.url}/api/assistant/ask`, { method: "POST", headers: { "x-kioku-key": srv.key, "content-type": "application/json" }, body: JSON.stringify({ message: "recuérdame mañana a las 9 llamar a Ana", surface: "capture" }) });
      assert.equal(r.status, 200);
      const tasks = j.index.tasks();
      assert.equal(tasks.length, 1);
      assert.match(tasks[0].title, /llamar a Ana/i);
      assert.equal(tasks[0].due, addDays(localDate(new Date()), 1));
      assert.equal(tasks[0].remind, "09:00");
      const fm = j.index.getNote(tasks[0].path)!.fm;
      assert.equal(fm.remind, "09:00");
    } finally { await srv.close(); j.close(); }
  } finally { mock.kill(); cleanup(); rmSync(web, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); rmSync(userHome, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); }
});

test("recordatorio: en otra zona horaria mantiene el mismo id local y el registro evita repetir entre usos", () => {
  const url = new URL("../src/core/notifications.ts", import.meta.url).href;
  const code = `import { dueNotifications, DEFAULT_NOTIFY_CONFIG } from ${JSON.stringify(url)};
    const now = new Date(2026, 11, 24, 9, 0, 0);
    const n = dueNotifications({ now, events: [], tasks: [{ path: "Tareas/Llamar.md", title: "Llamar a Ana", due: "2026-12-24", status: "todo", remind: "09:00" }], fired: new Set(), config: { ...DEFAULT_NOTIFY_CONFIG, digestHour: 23 } });
    console.log(JSON.stringify(n.map((x) => [x.kind, x.id])));`;
  const runTz = (tz: string) => {
    const r = spawnSync(process.execPath, ["--input-type=module", "-e", code], { env: { ...process.env, TZ: tz }, encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout.trim()) as [string, string][];
  };
  const madrid = runTz("Europe/Madrid"), ny = runTz("America/New_York");
  assert.deepEqual(madrid, [["reminder", "task:Tareas/Llamar.md:2026-12-24T09:00"]]);
  assert.deepEqual(ny, madrid, "mismo id local en ambas zonas");
});

test("recordatorio: con varios móviles suscritos cada uno recibe una vez y no se repite al reintentar", async () => {
  const s = await setupClock("2026-12-23T08:00:00");
  try {
    await s.j.vault.writeInternal("notifications.json", JSON.stringify({ digestHour: 23 }));
    const store = await PushStore.open(s.v.root);
    const ua = createECDH("prime256v1"); ua.generateKeys();
    const keys = { p256dh: ua.getPublicKey().toString("base64url"), auth: Buffer.alloc(16, 5).toString("base64url") };
    await store.add({ endpoint: "https://web.push.apple.com/uno", keys });
    await store.add({ endpoint: "https://web.push.apple.com/dos", keys });
    let calls = 0;
    const fetcher = (async () => { calls++; return { status: 201 }; }) as unknown as typeof fetch;
    const ch = pushChannel(s.j, store, { fetch: fetcher, exclude: async () => [] });
    await s.j.createTask({ title: "Llamar", due: "2026-12-23", remind: "09:00" });
    const n = new Notifier(s.j, [ch], () => new Date("2026-12-23T09:00:00"), () => undefined);
    await n.tick();
    assert.equal(calls, 2, "una vez por dispositivo suscrito");
    await n.tick();
    assert.equal(calls, 2, "reintentar no repite en ningún dispositivo");
  } finally { s.close(); }
});

test("revisión 1: al renombrar o mover no se repite el aviso ya gastado (id del frontmatter único)", async () => {
  const s = await setupClock("2026-12-23T08:00:00");
  try {
    const t = await s.j.createTask({ title: "Llamar a Ana", due: "2026-12-23", remind: "09:00" });
    assert.equal(t.fm.id, s.j.index.tasks()[0].uid);
    const ledgerPath = "notify-fake.json";
    const n1 = new Notifier(s.j, [s.ch], () => new Date("2026-12-23T09:00:00"));
    await n1.tick();
    assert.equal(s.sent.filter((x) => x.kind === "reminder").length, 1);
    assert.ok(await s.j.vault.readInternal(ledgerPath));
    const renamed = await s.j.renameNote(t.path, { title: "Llamar a Ana mañana", folder: "Otras" }, (await s.j.vault.read(t.path)).hash);
    assert.notEqual(renamed.path, t.path);
    await new Notifier(s.j, [s.ch], () => new Date("2026-12-23T10:30:00")).tick();
    assert.equal(s.sent.filter((x) => x.kind === "reminder").length, 1, "renombrar no vuelve a avisar como atrasado");
  } finally { s.close(); }
});

test("revisión 1: dos tareas copiadas con el mismo id avisan las dos (id único solo cuando lo es)", () => {
  const a = task({ path: "Tareas/A.md", title: "A", uid: "MISMOID", remind: "09:00" });
  const b = task({ path: "Tareas/B.md", title: "B", uid: "MISMOID", remind: "09:00" });
  const n = run("2026-12-24T09:00:00", { tasks: [a, b] }).filter((x) => x.kind === "reminder");
  assert.equal(n.length, 2);
  assert.notEqual(n[0].id, n[1].id);
  assert.equal(new Set(n.flatMap((x) => x.paths)).size, 2);
  const unique = run("2026-12-24T09:00:00", { tasks: [{ ...a, uid: "UNICO" }] }).filter((x) => x.kind === "reminder");
  assert.match(unique[0].id, /UNICO/);
});

test("revisión 2: remind escrito a mano como 9:00 (sin comillas o con ellas) avisa y se normaliza al leer", async () => {
  assert.equal(parseRemind("9:00"), "09:00");
  assert.equal(parseRemind(" 9:05 "), "09:05");
  const s = await setupClock("2026-12-23T08:00:00");
  try {
    const v = tmpVault({ "Tareas/Manana.md": "---\ntype: task\nstatus: todo\ndue: 2026-12-24\nremind: 9:00\n---\nLlamar a Ana\n" });
    const j = await Kioku.open({ root: v.root, now: () => new Date("2026-12-23T08:00:00") });
    const sent: Notification[] = [];
    const ch: Channel = { name: "fake", enabled: () => true, visible: () => true, send: async (n) => { sent.push(n); } };
    try {
      await new Notifier(j, [ch], () => new Date("2026-12-24T09:00:00")).tick();
      assert.equal(sent.filter((n) => n.kind === "reminder").length, 1, "remind: 9:00 sin comillas avisa");
    } finally { j.close(); v.cleanup(); }
    void s;
  } finally { s.close(); }
});

test("revisión 3: cambio de hora en Europe/Madrid: 02:30 inexistente en marzo y repetido en octubre avisan una sola vez", () => {
  const url = new URL("../src/core/notifications.ts", import.meta.url).href;
  const runRange = (due: string, start: string, end: string) => {
    const code = `import { dueNotifications, DEFAULT_NOTIFY_CONFIG } from ${JSON.stringify(url)};
      const due = ${JSON.stringify(due)}, start = Date.parse(${JSON.stringify(start)}), end = Date.parse(${JSON.stringify(end)});
      const fired = new Set(); const hits = [];
      for (let t = start; t <= end; t += 60_000) {
        const now = new Date(t);
        const n = dueNotifications({ now, events: [], tasks: [{ path: "Tareas/X.md", title: "X", due, status: "todo", remind: "02:30", uid: "DST1" }], fired, config: { ...DEFAULT_NOTIFY_CONFIG, digestHour: 23 } });
        for (const x of n) if (x.kind === "reminder") { hits.push(now.toISOString()); for (const id of x.ids ?? [x.id]) fired.add(id); }
      }
      console.log(JSON.stringify(hits));`;
    const r = spawnSync(process.execPath, ["--input-type=module", "-e", code], { env: { ...process.env, TZ: "Europe/Madrid" }, encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout.trim()) as string[];
  };
  const spring = runRange("2026-03-29", "2026-03-29T00:00:00Z", "2026-03-29T03:00:00Z");
  const autumn = runRange("2026-10-25", "2026-10-24T23:00:00Z", "2026-10-25T03:00:00Z");
  assert.equal(spring.length, 1, `marzo: ${spring.join(",")}`);
  assert.equal(autumn.length, 1, `octubre: ${autumn.join(",")}`);
});

test("revisión 4: «recuérdame …» en Captura rápida crea tarea con aviso sin Kio; el resto no cambia", async () => {
  const phrase = "recuérdame mañana a las 9 llamar a Ana";
  const p = parseCapture(phrase, "2026-12-23", true);
  assert.deepEqual([p.kind, p.title, p.due, p.remind], ["task", "llamar a Ana", "2026-12-24", "09:00"]);
  const p2 = parseCapture(phrase, "2026-12-23", false);
  assert.deepEqual([p2.kind, p2.title, p2.due, p2.remind], ["task", "llamar a Ana", "2026-12-24", "09:00"]);
  const bad = parseCapture("recuérdame mañana a las 25 llamar a Ana", "2026-12-23", true);
  assert.equal(bad.kind, "capture");
  assert.equal(bad.remind, undefined);
  assert.equal(bad.text, "recuérdame mañana a las 25 llamar a Ana");
  const noTime = parseCapture("recuérdame mañana llamar a Ana", "2026-12-23", true);
  assert.equal(noTime.kind, "capture");
  assert.equal(noTime.remind, undefined);
  const prefix = parseCapture("t Llamar a Ana mañana a las 9", "2026-12-23", false);
  assert.deepEqual([prefix.kind, prefix.title, prefix.due, prefix.remind], ["task", "Llamar a Ana mañana a las 9", null, undefined]);
  const literal = parseCapture("t también literal", "2026-12-23", true);
  assert.deepEqual([literal.kind, literal.title], ["capture", "t también literal"]);

  const s = await setupClock("2026-12-23T10:00:00");
  try {
    const r = await s.j.capture(phrase, { natural: true });
    assert.equal(r.kind, "task");
    const fm = s.j.index.getNote(r.path)!.fm;
    assert.deepEqual([fm.due, fm.remind, s.j.index.getNote(r.path)!.title], ["2026-12-24", "09:00", "llamar a Ana"]);
  } finally { s.close(); }
});

test("revisión 4: la misma captura desde el iPhone crea la tarea con aviso una sola vez y, si Tareas es privada, cae literal en Bandeja", async () => {
  const v = tmpVault();
  const web = mkdtempSync(path.join(tmpdir(), "kioku-rem-mobile-"));
  writeFileSync(path.join(web, "index.html"), "<h1>x</h1>");
  mkdirSync(path.join(v.root, ".kioku"), { recursive: true });
  writeFileSync(path.join(v.root, ".kioku", "mobile.json"), JSON.stringify({ exclude: ["Privado/"] }));
  const j = await Kioku.open({ root: v.root, now: () => new Date("2026-12-23T10:00:00") });
  const srv = await startServer(j, { port: 0, webDir: web, key: "a".repeat(64) });
  const mk = loadOrCreateMobileKey(v.root);
  const call = async (text: string, op: string) => fetch(`${srv.url}/api/mobile/quick-capture`, {
    method: "POST", headers: { "content-type": "application/json", "x-kioku-key": mk, "x-kioku-op": op }, body: JSON.stringify({ text }),
  });
  const apiCapture = async (text: string, op: string) => fetch(`${srv.url}/api/capture`, {
    method: "POST", headers: { "content-type": "application/json", "x-kioku-key": mk, "x-kioku-op": op }, body: JSON.stringify({ text, natural: true }),
  });
  try {
    const phrase = "recuérdame mañana a las 9 llamar a Ana";
    const first = await call(phrase, "aaaaaaaa-0001");
    assert.equal(first.status, 200);
    assert.deepEqual(await first.json(), { ok: true }, "la app publicada solo espera {ok:true}");
    assert.equal((await call(phrase, "aaaaaaaa-0001")).status, 200);
    assert.equal(j.index.tasks().length, 1, "reintentar con el mismo opId no duplica");
    const t = j.index.tasks()[0];
    assert.deepEqual([t.title, t.due, t.remind], ["llamar a Ana", "2026-12-24", "09:00"]);
    assert.ok(t.uid, "la tarea guarda el id de la operación móvil");
    writeFileSync(path.join(v.root, ".kioku", "mobile.json"), JSON.stringify({ exclude: ["Privado/", "Tareas/"] }));
    const literal = await call("recuérdame mañana a las 9 comprar pan", "aaaaaaaa-0002");
    assert.equal(literal.status, 200, "si Tareas es privada se guarda literal en Bandeja, no 403");
    assert.equal(j.index.tasks().length, 1, "no se crea tarea en Tareas privada");
    const cap = j.inbox().find((n) => n.title.includes("comprar pan"));
    assert.ok(cap, "la captura literal queda en Bandeja");
    const webCap = await apiCapture("recuérdame mañana a las 9 llamar a Luis", "aaaaaaaa-0003");
    assert.equal(webCap.status, 200, "Captura rápida móvil tampoco rechaza");
    assert.equal((await webCap.json()).kind, "capture");
    assert.equal(j.index.tasks().length, 1);
    // La Bandeja privada sí mantiene el 403 que ya existía.
    writeFileSync(path.join(v.root, ".kioku", "mobile.json"), JSON.stringify({ exclude: ["Bandeja/"] }));
    assert.equal((await call("recuérdame mañana a las 9 llamar a Luis", "aaaaaaaa-0004")).status, 403);
  } finally { await srv.close(); j.close(); v.cleanup(); rmSync(web, { recursive: true, force: true }); }
});

test("revisión 2.1: varias líneas con contenido en «recuérdame …» quedan literales, no aplastadas en el título", () => {
  const text = "recuérdame mañana a las 9 llamar a Ana\n\nTraer el informe\n- uno\n- dos";
  const now = new Date(2026, 11, 23, 8, 0);
  for (const natural of [true, false]) {
    const p = parseCapture(text, "2026-12-23", natural, now);
    assert.equal(p.kind, "capture", String(natural));
    assert.equal(p.text, text, String(natural));
    assert.equal(p.title, "recuérdame mañana a las 9 llamar a Ana");
    assert.equal(p.due, null);
    assert.equal(p.remind, undefined);
  }
  const simple = parseCapture("recuérdame mañana a las 9 llamar a Ana\n", "2026-12-23", true, now);
  assert.equal(simple.kind, "task", "una sola línea con contenido sí se entiende");
});

test("revisión 2.2: repetición con «recuérdame» usa extractRepeat y la primera fecha; si no se entiende, literal", () => {
  const now = new Date(2026, 11, 23, 8, 0); // miércoles 23
  const p = parseCapture("recuérdame cada lunes a las 9 sacar basura", "2026-12-23", true, now);
  assert.deepEqual([p.kind, p.title, p.repeat, p.due, p.remind], ["task", "sacar basura", "cada lunes", "2026-12-28", "09:00"]);
  const p2 = parseCapture("recuérdame cada lunes a las 9 sacar basura", "2026-12-23", false, now);
  assert.deepEqual([p2.kind, p2.title, p2.repeat, p2.due, p2.remind], ["task", "sacar basura", "cada lunes", "2026-12-28", "09:00"]);
  const badText = "recuérdame cada quincena a las 9 sacar basura";
  const bad = parseCapture(badText, "2026-12-23", true, now);
  assert.equal(bad.kind, "capture");
  assert.equal(bad.text, badText);
  assert.equal(bad.repeat, undefined);
  assert.equal(bad.remind, undefined);
});

test("revisión 2.3: una hora ya pasada queda literal (reloj antes y después), también con repetición futura", async () => {
  const phrase = "recuérdame a las 9 llamar a Ana";
  const before = parseCapture(phrase, "2026-12-23", true, new Date(2026, 11, 23, 8, 0));
  assert.deepEqual([before.kind, before.due, before.remind], ["task", "2026-12-23", "09:00"]);
  const after = parseCapture(phrase, "2026-12-23", true, new Date(2026, 11, 23, 22, 0));
  assert.equal(after.kind, "capture");
  assert.equal(after.text, phrase);
  assert.equal(after.remind, undefined);
  const repeatLate = parseCapture("recuérdame cada lunes a las 9 sacar basura", "2026-12-23", true, new Date(2026, 11, 23, 22, 0));
  assert.deepEqual([repeatLate.kind, repeatLate.due, repeatLate.remind], ["task", "2026-12-28", "09:00"], "la repetición futura sigue valiendo");

  const early = await setupClock("2026-12-23T08:00:00");
  try {
    const r = await early.j.capture(phrase, { natural: true });
    assert.equal(r.kind, "task");
    assert.deepEqual([early.j.index.getNote(r.path)!.fm.due, early.j.index.getNote(r.path)!.fm.remind], ["2026-12-23", "09:00"]);
  } finally { early.close(); }
  const late = await setupClock("2026-12-23T22:00:00");
  try {
    const r = await late.j.capture(phrase, { natural: true });
    assert.equal(r.kind, "capture");
    assert.equal(late.j.index.tasks().length, 0);
    assert.equal(late.j.inbox().length, 1);
    assert.equal(late.j.inbox()[0].title, phrase);
    assert.equal(r.message.includes("Bandeja"), true);
  } finally { late.close(); }
});

test("revisión 2.5: posponer con remind inválido escrito a mano no lo borra en mañana/semana; algún día y Deshacer en la UI", async () => {
  const s = await setupClock("2026-12-23T10:00:00");
  try {
    const t = await s.j.createNote({ title: "Rara", type: "task", fm: { status: "todo", due: "2026-12-23", remind: "9am" } });
    const cur = await s.j.vault.read(t.path);
    const tomorrow = await s.j.postponeTask(t.path, "tomorrow", cur.hash);
    assert.deepEqual([tomorrow.fm.due, tomorrow.fm.remind], ["2026-12-24", "9am"]);
    const week = await s.j.postponeTask(t.path, "next-week", (await s.j.vault.read(t.path)).hash);
    assert.deepEqual([week.fm.due, week.fm.remind], ["2026-12-30", "9am"]);
    const some = await s.j.postponeTask(t.path, "someday", (await s.j.vault.read(t.path)).hash);
    assert.equal(some.fm.due, undefined);
    assert.equal(some.fm.remind, undefined);
    await assert.rejects(s.j.postponeTask(t.path, "1h", (await s.j.vault.read(t.path)).hash), /aviso/);
  } finally { s.close(); }
});

test("revisión 6: la app publicada de iPhone acepta {ok:true} de quick-capture y reenviar no duplica", async () => {
  const swift = readFileSync(path.join(import.meta.dirname, "..", "ios/Kioku/Connection/KiokuChangeTransport.swift"), "utf8");
  const fn = swift.slice(swift.indexOf("func postQuickCapture"), swift.indexOf("// MARK: privado"));
  assert.match(fn, /struct Ack: Decodable \{ let ok: Bool \}/);
  assert.match(fn, /Ack\.self/);
  assert.doesNotMatch(fn, /\bkind\b/, "la app no exige kind en la respuesta");
});

test("revisión 6: las acciones de posponer son para una versión futura de iOS, no para la 0.4.0", () => {
  for (const f of [
    "src/core/notifications.ts", "src/server/webpush.ts",
    "docs/design/02-TRD-architecture.md", "docs/design/10-task-reminders.md", "docs/validation.md",
  ]) {
    const text = readFileSync(path.join(import.meta.dirname, "..", f), "utf8");
    assert.doesNotMatch(text, /iOS 0\.4\.0/i, f);
  }
  assert.match(readFileSync(path.join(import.meta.dirname, "..", "docs/design/10-task-reminders.md"), "utf8"), /versi[oó]n futura de iOS/i);
  assert.match(readFileSync(path.join(import.meta.dirname, "..", "src/core/notifications.ts"), "utf8"), /versi[oó]n futura de iOS/i);
});

test("una repetición cuya hora de hoy ya pasó empieza en la siguiente fecha de la regla", () => {
  const now = new Date(2026, 11, 23, 16, 0); // miércoles 23
  const first = (text: string) => { const p = parseCapture(text, "2026-12-23", true, now); return [p.kind, p.title, p.due, p.remind, p.repeat]; };
  assert.deepEqual(first("recuérdame cada día a las 8 tomar la pastilla"), ["task", "tomar la pastilla", "2026-12-24", "08:00", "cada día"]);
  assert.deepEqual(first("recuérdame cada día a las 20 tomar la pastilla"), ["task", "tomar la pastilla", "2026-12-23", "20:00", "cada día"]);
  assert.deepEqual(first("recuérdame cada miércoles a las 8 ir al mercado"), ["task", "ir al mercado", "2026-12-30", "08:00", "cada miércoles"]);
});
