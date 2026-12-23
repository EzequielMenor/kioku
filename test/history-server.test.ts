// JARV-51 · API de historial (D-31): privacidad móvil, restaurar con hash, ajustes y papelera definitiva.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Kioku } from "../src/core/kioku.ts";
import { startServer } from "../src/server/server.ts";
import { loadOrCreateMobileKey } from "../src/server/key.ts";
import { cacheableRead } from "../web/src/sw-rules.ts";
import { tmpVault } from "./helpers.ts";

async function setup(files: Record<string, string> = {}) {
  const { root, cleanup } = tmpVault(files);
  const web = mkdtempSync(path.join(tmpdir(), "kioku-web-"));
  writeFileSync(path.join(web, "index.html"), "<h1>hola</h1>");
  mkdirSync(path.join(root, ".kioku"), { recursive: true });
  writeFileSync(path.join(root, ".kioku", "mobile.json"), JSON.stringify({ exclude: ["Privado/"] }));
  const j = await Kioku.open({ root });
  const srv = await startServer(j, { port: 0, webDir: web });
  const mk = loadOrCreateMobileKey(root);
  const call = async (method: string, p: string, body?: unknown, key = srv.key) => {
    const r = await fetch(srv.url + p, {
      method,
      headers: { "x-kioku-key": key, ...(body === undefined ? {} : { "content-type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await r.text();
    return { status: r.status, text, json: (() => { try { return JSON.parse(text); } catch { return null; } })() as any };
  };
  return { j, srv, mk, call, root, done: async () => { await srv.close(); j.close(); cleanup(); } };
}

test("API historial: lista, lee versión, restaura con hash, conflicto y deshacer", async () => {
  const s = await setup();
  try {
    // Reloj real: dos guardados con cambio producen dos versiones.
    const n = await s.j.createNote({ title: "Api", body: "uno\n" });
    const a = (await s.call("GET", `/api/note?path=${encodeURIComponent(n.path)}`)).json;
    const put = await s.call("PUT", "/api/note", { path: n.path, text: a.text + "dos\n", hash: a.hash });
    assert.equal(put.status, 200);
    const list = await s.call("GET", `/api/note/history?path=${encodeURIComponent(n.path)}`);
    assert.equal(list.status, 200);
    assert.ok(list.json.items.length >= 2);
    const older = list.json.items.find((v: any) => v.hash === a.hash);
    assert.ok(older, "la versión anterior consta con el hash del archivo");
    const version = await s.call("GET", `/api/note/history/version?path=${encodeURIComponent(n.path)}&id=${older.id}`);
    assert.equal(version.status, 200);
    assert.equal(version.json.text, a.text);
    const bad = await s.call("POST", "/api/note/history/restore", { path: n.path, versionId: older.id, hash: "0".repeat(40) });
    assert.equal(bad.status, 409);
    assert.match(readFileSync(path.join(s.root, n.path), "utf8"), /dos/);
    const ok = await s.call("POST", "/api/note/history/restore", { path: n.path, versionId: older.id, hash: put.json.hash });
    assert.equal(ok.status, 200, ok.text);
    assert.equal(readFileSync(path.join(s.root, n.path), "utf8"), a.text);
    assert.ok(ok.json.previousVersionId);
    const undo = await s.call("POST", "/api/note/history/restore", { path: n.path, versionId: ok.json.previousVersionId, hash: ok.json.hash });
    assert.equal(undo.status, 200, undo.text);
    assert.equal(readFileSync(path.join(s.root, n.path), "utf8"), a.text + "dos\n");
    assert.equal((await s.call("GET", `/api/note/history/version?path=${encodeURIComponent(n.path)}&id=999999`)).status, 404);
    assert.equal((await s.call("GET", `/api/note/history?path=${encodeURIComponent("../fuera.md")}`)).status, 400);
  } finally { await s.done(); }
});

test("API historial móvil: lo privado no sale (ni versiones antiguas) y lo escrito en privado queda oculto", async () => {
  const s = await setup();
  try {
    const n = await s.j.createNote({ title: "Móvil api", body: "visible 1\n" });
    let cur = await s.j.readNote(n.path);
    // Versión escrita en carpeta privada.
    const moved = await s.j.renameNote(n.path, { folder: "Privado" }, cur.hash);
    cur = await s.j.readNote(moved.path);
    await s.j.saveNote(moved.path, cur.text + "privada 2\n", cur.hash);
    // Vuelve a carpeta visible y otra versión.
    cur = await s.j.readNote(moved.path);
    const back = await s.j.renameNote(moved.path, { folder: "Notas" }, cur.hash);
    cur = await s.j.readNote(back.path);
    await s.j.saveNote(back.path, cur.text + "visible 3\n", cur.hash);
    await s.j.waitForHistory();

    const full = await s.call("GET", `/api/note/history?path=${encodeURIComponent(back.path)}`);
    assert.equal(full.status, 200);
    const privateVersion = full.json.items.find((v: any) => v.path === "Privado/Móvil api.md");
    assert.ok(privateVersion, "el escritorio ve la versión privada");
    const mobile = await s.call("GET", `/api/note/history?path=${encodeURIComponent(back.path)}`, undefined, s.mk);
    assert.equal(mobile.status, 200);
    assert.ok(!mobile.json.items.some((v: any) => v.id === privateVersion.id), "el móvil no ve la versión escrita en privado");
    assert.doesNotMatch(mobile.text, /Privado\/Móvil/);
    const privateRead = await s.call("GET", `/api/note/history/version?path=${encodeURIComponent(back.path)}&id=${privateVersion.id}`, undefined, s.mk);
    assert.equal(privateRead.status, 404);
    cur = await s.j.readNote(back.path);
    const privateRestore = await s.call("POST", "/api/note/history/restore", { path: back.path, versionId: privateVersion.id, hash: cur.hash }, s.mk);
    assert.equal(privateRestore.status, 404);
    // El móvil sí puede restaurar una versión visible (escritura normal con hash).
    const visibleVersion = mobile.json.items.find((v: any) => v.path === "Notas/Móvil api.md" && v.hash !== cur.hash);
    assert.ok(visibleVersion);
    const mobileRestore = await s.call("POST", "/api/note/history/restore", { path: back.path, versionId: visibleVersion.id, hash: cur.hash }, s.mk);
    assert.equal(mobileRestore.status, 200, mobileRestore.text);

    // Nota que hoy está en privada: ni sus versiones antiguas de cuando era visible salen por el móvil.
    cur = await s.j.readNote(back.path);
    const hidden = await s.j.renameNote(back.path, { folder: "Privado" }, cur.hash);
    await s.j.waitForHistory();
    const hiddenMobile = await s.call("GET", `/api/note/history?path=${encodeURIComponent(hidden.path)}`, undefined, s.mk);
    assert.equal(hiddenMobile.status, 404);
    const hiddenVersion = await s.call("GET", `/api/note/history/version?path=${encodeURIComponent(hidden.path)}&id=${full.json.items[0].id}`, undefined, s.mk);
    assert.equal(hiddenVersion.status, 404);
    const hiddenFull = await s.call("GET", `/api/note/history?path=${encodeURIComponent(hidden.path)}`);
    assert.equal(hiddenFull.status, 200);
    assert.ok(hiddenFull.json.items.length >= 3);
  } finally { await s.done(); }
});

test("API historial: ajustes de límite y borrar historial solo escritorio; la nota sigue intacta", async () => {
  const s = await setup();
  try {
    const n = await s.j.createNote({ title: "Ajuste", body: "texto\n" });
    const a = await s.j.readNote(n.path);
    await s.j.saveNote(n.path, a.text + "más\n", a.hash);
    await s.j.waitForHistory();
    const full = await s.call("GET", "/api/history/settings");
    assert.equal(full.status, 200);
    assert.ok(full.json.usedBytes > 0 && full.json.limitBytes > 0 && full.json.versions >= 1);
    assert.equal((await s.call("GET", "/api/history/settings", undefined, s.mk)).status, 403);
    const put = await s.call("PUT", "/api/history/settings", { limitBytes: 100_000 });
    assert.equal(put.status, 200, put.text);
    assert.equal(put.json.limitBytes, 100_000);
    assert.ok(put.json.usedBytes <= 100_000);
    assert.equal((await s.call("PUT", "/api/history/settings", { limitBytes: 10 }, s.mk)).status, 403);
    assert.equal((await s.call("POST", "/api/history/clear", {}, s.mk)).status, 403);
    const cleared = await s.call("POST", "/api/history/clear", {});
    assert.equal(cleared.status, 200, cleared.text);
    assert.equal(cleared.json.versions, 0);
    assert.match(readFileSync(path.join(s.root, n.path), "utf8"), /texto/);
    assert.equal((await s.call("GET", `/api/note/history?path=${encodeURIComponent(n.path)}`)).json.items.length, 0);
  } finally { await s.done(); }
});

test("API papelera definitiva: borrar y vaciar borran también el historial; el móvil no puede", async () => {
  const s = await setup();
  try {
    const a = await s.j.createNote({ title: "Borrar A", body: "a\n" });
    const b = await s.j.createNote({ title: "Borrar B", body: "b\n" });
    await s.j.waitForHistory();
    const delA = await s.call("POST", "/api/note/delete", { path: a.path });
    assert.equal(delA.status, 200);
    const trashId = path.posix.basename(delA.json.trashed);
    const settingsBefore = (await s.call("GET", "/api/history/settings")).json;
    assert.ok(settingsBefore.versions >= 2);
    assert.equal((await s.call("POST", "/api/trash/delete", { id: trashId }, s.mk)).status, 403);
    assert.equal((await s.call("POST", "/api/trash/empty", { ids: [] }, s.mk)).status, 403);
    const purge = await s.call("POST", "/api/trash/delete", { id: trashId });
    assert.equal(purge.status, 200, purge.text);
    assert.equal(existsSync(path.join(s.root, ".kioku/trash", trashId)), false);
    const otherHistory = await s.call("GET", `/api/note/history?path=${encodeURIComponent(b.path)}`);
    assert.ok(otherHistory.json.items.length > 0, "la otra nota conserva su historial");
    await s.call("POST", "/api/note/delete", { path: b.path });
    const trashB = (await s.call("GET", "/api/trash")).json.items.map((i: any) => i.id);
    const emptied = await s.call("POST", "/api/trash/empty", { ids: trashB });
    assert.equal(emptied.status, 200, emptied.text);
    const settingsAfter = (await s.call("GET", "/api/history/settings")).json;
    assert.equal(settingsAfter.versions, 0);
    assert.equal(settingsAfter.notes, 0);
  } finally { await s.done(); }
});

test("API papelera: vaciar solo borra los ids mostrados; lo que entró después sigue y conserva su historial", async () => {
  const s = await setup();
  try {
    const a = await s.j.createNote({ title: "Visto", body: "a\n" });
    const b = await s.j.createNote({ title: "Tardío", body: "b\n" });
    await s.j.waitForHistory();
    await s.call("POST", "/api/note/delete", { path: a.path });
    const shown = (await s.call("GET", "/api/trash")).json.items.map((i: any) => i.id);
    assert.equal(shown.length, 1);
    // B se borra después de que la lista se pintara en la interfaz.
    await s.call("POST", "/api/note/delete", { path: b.path });
    assert.equal((await s.call("POST", "/api/trash/empty", {})).status, 400);
    const emptied = await s.call("POST", "/api/trash/empty", { ids: shown });
    assert.equal(emptied.status, 200, emptied.text);
    const after = (await s.call("GET", "/api/trash")).json.items;
    assert.equal(after.length, 1);
    assert.equal(after[0].path, b.path, "lo que entró después sigue en la papelera");
    const restore = await s.call("POST", "/api/note/restore", { path: b.path });
    assert.equal(restore.status, 200, restore.text);
    assert.equal((await s.call("GET", `/api/note/history?path=${encodeURIComponent(b.path)}`)).json.items.length >= 1, true);
    const restoredText = readFileSync(path.join(s.root, b.path), "utf8");
    assert.match(restoredText, /b/);
  } finally { await s.done(); }
});

test("service worker: las lecturas del historial nunca se guardan en la caché del teléfono", () => {
  for (const p of ["/api/note/history", "/api/note/history/version", "/api/note/history/restore"]) {
    assert.equal(cacheableRead("GET", p), false, p);
  }
  assert.equal(cacheableRead("GET", "/api/note"), true);
  assert.equal(cacheableRead("GET", "/api/trash"), true);
});
