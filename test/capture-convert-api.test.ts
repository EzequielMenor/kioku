// Convertir una captura desde la web: mismo contrato que iOS, sin duplicados al reintentar, Deshacer y
// privacidad del móvil. Vault y claves temporales; nunca el usuario real.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Kioku } from "../src/core/kioku.ts";
import { startServer } from "../src/server/server.ts";
import { loadOrCreateMobileKey } from "../src/server/key.ts";
import { tmpVault } from "./helpers.ts";

const KEY = "b".repeat(64);
const OP = "3f2a9c1e-5b7d-4e8a-9c01-0a1b2c3d4e5f";

async function setup(opts: { exclude?: string[] } = {}) {
  const { root, cleanup } = tmpVault();
  const web = mkdtempSync(path.join(tmpdir(), "kioku-web-"));
  writeFileSync(path.join(web, "index.html"), "<h1>hola</h1>");
  mkdirSync(path.join(root, ".kioku"), { recursive: true });
  writeFileSync(path.join(root, ".kioku", "mobile.json"), JSON.stringify({ exclude: opts.exclude ?? ["Privado/"] }));
  const j = await Kioku.open({ root });
  const srv = await startServer(j, { port: 0, webDir: web, key: KEY });
  const mk = loadOrCreateMobileKey(root);
  const call = async (method: string, p: string, body?: unknown, key: string | null = KEY, headers: Record<string, string> = {}) => {
    const r = await fetch(srv.url + p, {
      method, redirect: "manual",
      headers: { ...(key ? { "x-kioku-key": key } : {}), ...(body === undefined ? {} : { "content-type": "application/json" }), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: r.status, text: await r.text(), get json() { try { return JSON.parse(this.text); } catch { return null; } } };
  };
  const capture = async (text = "Llamar a Marta") => (await j.capture(text, { natural: true })).path;
  return { j, srv, mk, call, capture, done: async () => { await srv.close(); j.close(); cleanup(); } };
}

test("convertir captura sin cabecera mantiene el contrato de iOS y se puede deshacer", async () => {
  const s = await setup();
  try {
    const capture = await s.capture();
    const r = await s.call("POST", "/api/capture/convert", { path: capture, kind: "task" });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.path, "Tareas/Llamar a Marta.md");
    assert.ok(s.j.vault.exists("Tareas/Llamar a Marta.md"));
    assert.ok(!s.j.vault.exists(capture), "la captura se movió, no se duplicó");
    assert.match(r.json.undoId, /^[0-9A-Z]{26}$/);
    const u = await s.call("POST", "/api/assistant/undo", { id: r.json.undoId });
    assert.equal(u.status, 200, u.text);
    assert.ok(s.j.vault.exists(capture), "la captura vuelve a la Bandeja");
    assert.ok(!s.j.vault.exists("Tareas/Llamar a Marta.md"), "la nota creada se retira");
    assert.equal(s.j.inbox().length, 1);
  } finally {
    await s.done();
  }
});

test("reintentar con el mismo x-kioku-op no duplica la conversión y devuelve el mismo cuerpo", async () => {
  const s = await setup();
  try {
    const capture = await s.capture();
    const { hash } = await s.j.readNote(capture);
    const body = { path: capture, kind: "task", title: "Llamar a Marta del dentista", hash };
    const a = await s.call("POST", "/api/capture/convert", body, KEY, { "x-kioku-op": OP });
    assert.equal(a.status, 200, a.text);
    assert.equal(a.json.path, "Tareas/Llamar a Marta del dentista.md");
    // El reintento llega cuando la captura ya no existe y con el hash viejo: debe devolver lo ya hecho, no fallar ni duplicar.
    const b = await s.call("POST", "/api/capture/convert", body, KEY, { "x-kioku-op": OP });
    assert.equal(b.status, 200, b.text);
    assert.equal(b.text, a.text);
    assert.equal(s.j.index.listNotes({ type: "task" }).filter((n) => n.title === "Llamar a Marta del dentista").length, 1);
    assert.ok(!s.j.vault.exists(capture), "la captura sigue fuera de la Bandeja");
    // Otro op sin hash (como iOS) hace una conversión nueva y falla porque la captura ya no existe (sin duplicar).
    const c = await s.call("POST", "/api/capture/convert", { path: capture, kind: "task", title: "Llamar a Marta del dentista" }, KEY, { "x-kioku-op": "4f2a9c1e-5b7d-4e8a-9c01-0a1b2c3d4e60" });
    assert.equal(c.status, 400, c.text);
    assert.ok(!s.j.vault.exists(capture));
  } finally {
    await s.done();
  }
});

test("reintentar sin cabecera no duplica: la captura ya movida da 400 y no toca la nota creada", async () => {
  const s = await setup();
  try {
    const capture = await s.capture();
    const a = await s.call("POST", "/api/capture/convert", { path: capture, kind: "note" });
    assert.equal(a.status, 200, a.text);
    const b = await s.call("POST", "/api/capture/convert", { path: capture, kind: "note" });
    assert.equal(b.status, 400, b.text);
    assert.equal(s.j.index.listNotes({ type: "note" }).filter((n) => n.path === a.json.path).length, 1);
  } finally {
    await s.done();
  }
});

test("x-kioku-op inválido da 400 y no convierte; sin cabecera sigue funcionando", async () => {
  const s = await setup();
  try {
    const capture = await s.capture();
    const bad = await s.call("POST", "/api/capture/convert", { path: capture, kind: "task" }, KEY, { "x-kioku-op": "../x" });
    assert.equal(bad.status, 400, bad.text);
    assert.ok(s.j.vault.exists(capture), "la captura sigue en la Bandeja");
    assert.equal(s.j.inbox().length, 1);
  } finally {
    await s.done();
  }
});

test("si la captura cambió o ya no existe, no se convierte y avisa del conflicto", async () => {
  const s = await setup();
  try {
    const capture = await s.capture();
    const { text, hash } = await s.j.readNote(capture);
    await s.j.vault.write(capture, text + "\nCambio fuera de Kioku\n");
    const changed = await s.call("POST", "/api/capture/convert", { path: capture, kind: "task", title: "Mi título", hash });
    assert.equal(changed.status, 409, changed.text);
    assert.equal(changed.json.code, "conflict");
    assert.match(changed.json.error, /cambió/i);
    assert.ok(s.j.vault.exists(capture), "la captura cambiada sigue en la Bandeja");
    assert.equal(s.j.inbox().length, 1);

    const other = await s.capture("Otra idea");
    const otherRead = await s.j.readNote(other);
    await s.j.vault.trash(other);
    const gone = await s.call("POST", "/api/capture/convert", { path: other, kind: "note", title: "Mi título", hash: otherRead.hash });
    assert.equal(gone.status, 404, gone.text);
    assert.match(gone.json.error, /ya no existe/i);
  } finally {
    await s.done();
  }
});

test("si la nota creada se modificó después, Deshacer avisa y no la borra", async () => {
  const s = await setup();
  try {
    const capture = await s.capture("Idea con texto");
    const r = await s.call("POST", "/api/capture/convert", { path: capture, kind: "note", title: "Idea guardada" });
    assert.equal(r.status, 200, r.text);
    const created = r.json.path;
    const cur = await s.j.readNote(created);
    await s.j.vault.write(created, cur.text + "\nUna edición mía\n");
    const u = await s.call("POST", "/api/assistant/undo", { id: r.json.undoId });
    assert.equal(u.status, 409, u.text);
    assert.match(u.json.error, /cambió después/i);
    assert.ok(s.j.vault.exists(created), "la nota modificada no se borra");
    assert.match((await s.j.readNote(created)).text, /Una edición mía/);
  } finally {
    await s.done();
  }
});

test("móvil: convertir nunca escribe en una carpeta privada; la nota visible se deshace desde el móvil", async () => {
  const s = await setup({ exclude: ["Privado/", "Tareas/"] });
  try {
    const capture = await s.capture();
    const denied = await s.call("POST", "/api/capture/convert", { path: capture, kind: "task", title: "Tarea privada" }, s.mk);
    assert.equal(denied.status, 403, denied.text);
    assert.doesNotMatch(denied.text, /Tareas/);
    assert.ok(s.j.vault.exists(capture), "la captura sigue en la Bandeja");
    assert.equal(s.j.index.listNotes({ type: "task" }).length, 0);

    const note = await s.call("POST", "/api/capture/convert", { path: capture, kind: "note", title: "Nota pública" }, s.mk, { "x-kioku-op": OP });
    assert.equal(note.status, 200, note.text);
    assert.equal(note.json.path, "Notas/Nota pública.md");
    assert.ok(s.j.vault.exists("Notas/Nota pública.md"));
    assert.ok(!s.j.vault.exists(capture));

    const undo = await s.call("POST", "/api/assistant/undo", { id: note.json.undoId }, s.mk);
    assert.equal(undo.status, 200, undo.text);
    assert.ok(s.j.vault.exists(capture), "la captura vuelve a la Bandeja desde el móvil");
    assert.ok(!s.j.vault.exists("Notas/Nota pública.md"));
  } finally {
    await s.done();
  }
});

test("móvil: no puede deshacer una conversión hecha en el escritorio ni alcanzar lo que ahora es privado", async () => {
  const s = await setup({ exclude: ["Privado/"] });
  try {
    const desktopCapture = await s.capture("Desde el escritorio");
    const desk = await s.call("POST", "/api/capture/convert", { path: desktopCapture, kind: "task" }, KEY);
    assert.equal(desk.status, 200, desk.text);
    const blocked = await s.call("POST", "/api/assistant/undo", { id: desk.json.undoId }, s.mk);
    assert.equal(blocked.status, 404, blocked.text);
    assert.ok(s.j.vault.exists(desk.json.path));

    const mobileCapture = await s.capture("Desde el móvil");
    const mine = await s.call("POST", "/api/capture/convert", { path: mobileCapture, kind: "note", title: "Visible" }, s.mk);
    assert.equal(mine.status, 200, mine.text);
    writeFileSync(path.join(s.j.vault.root, ".kioku", "mobile.json"), JSON.stringify({ exclude: ["Privado/", "Notas/"] }));
    const hidden = await s.call("POST", "/api/assistant/undo", { id: mine.json.undoId }, s.mk);
    assert.equal(hidden.status, 404, hidden.text);
    assert.ok(s.j.vault.exists(mine.json.path), "lo que ahora es privado no se toca");
    assert.ok(!s.j.vault.exists(mobileCapture), "ni se restaura en una Bandeja que sigue visible sin tocar la nota privada");

    const deskUndo = await s.call("POST", "/api/assistant/undo", { id: desk.json.undoId }, KEY);
    assert.equal(deskUndo.status, 200, deskUndo.text);
  } finally {
    await s.done();
  }
});
