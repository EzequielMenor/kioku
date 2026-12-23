// API de copias: solo rol completo en localhost, preferencia local, copiar, vista previa y restauración preparada.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import http from "node:http";
import { Kioku } from "../src/core/kioku.ts";
import { BackupManager, restoreJournalPath } from "../src/core/backups.ts";
import { startServer } from "../src/server/server.ts";
import { loadOrCreateMobileKey } from "../src/server/key.ts";

const KEY = "d".repeat(64);

async function setup(opts: { allowedHosts?: string[] } = {}) {
  const base = mkdtempSync(path.join(tmpdir(), "kioku-backup-api-"));
  const root = path.join(base, "boveda");
  const folder = path.join(base, "copias");
  mkdirSync(path.join(root, "Notas"), { recursive: true });
  writeFileSync(path.join(root, "Notas/A.md"), "# A\n\ncontenido\n");
  const web = path.join(base, "web");
  mkdirSync(web, { recursive: true });
  writeFileSync(path.join(web, "index.html"), "<h1>hola</h1>");
  const j = await Kioku.open({ root });
  const manager = new BackupManager({ vaultRoot: root, prefsPath: path.join(base, "machine", "prefs.json") });
  let restoredPrepared: unknown = null;
  let restartCalls = 0;
  const srv = await startServer(j, {
    port: 0, webDir: web, key: KEY, backups: manager, allowedHosts: opts.allowedHosts,
    onRestorePrepared: (p) => { restoredPrepared = p; restartCalls++; },
  });
  const call = async (method: string, p: string, body?: unknown, key: string | null = KEY) => {
    const r = await fetch(srv.url + p, {
      method,
      headers: { ...(key ? { "x-kioku-key": key } : {}), ...(body === undefined ? {} : { "content-type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await r.text();
    return { status: r.status, text, json: (() => { try { return JSON.parse(text); } catch { return null; } })() as any };
  };
  const rawGet = (p: string, host: string, key: string = KEY) => new Promise<{ status: number; body: string }>((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port: srv.port, path: p, method: "GET", headers: { host, "x-kioku-key": key } }, (r) => {
      let body = "";
      r.on("data", (d) => { body += d; });
      r.on("end", () => resolve({ status: r.statusCode!, body }));
    });
    req.on("error", reject);
    req.end();
  });
  return {
    base, root, folder, manager, j, srv, call, rawGet,
    getRestoredPrepared: () => restoredPrepared,
    getRestartCalls: () => restartCalls,
    done: async () => { await srv.close(); j.close(); rmSync(base, { recursive: true, force: true }); },
  };
}

test("API copias: solo el rol completo en el propio ordenador (móvil y host remoto reciben 403)", async () => {
  const host = "kioku.ejemplo.ts.net";
  const s = await setup({ allowedHosts: [host] });
  try {
    const mk = loadOrCreateMobileKey(s.root);
    assert.equal((await s.call("GET", "/api/backups", undefined, mk)).status, 403);
    assert.equal((await s.call("PUT", "/api/backups/config", { folder: s.folder }, mk)).status, 403);
    assert.equal((await s.call("GET", "/api/backups", undefined, null)).status, 401);
    // Host remoto permitido por Tailscale pero con la clave completa: rol completo pero no es el propio Mac.
    const remote = await s.rawGet("/api/backups", host);
    assert.equal(remote.status, 403, remote.body);
    assert.match(remote.body, /ordenador principal/);
  } finally { await s.done(); }
});

test("API copias: configurar, copiar, vista previa con cambios, confirmación y restauración preparada (sin reiniciar en la prueba)", async () => {
  const s = await setup();
  try {
    const s0 = await s.call("GET", "/api/backups");
    assert.equal(s0.status, 200);
    assert.equal(s0.json.configured, false);
    assert.equal((await s.call("POST", "/api/backups/run", {})).status, 400, "apagadas hasta elegir carpeta");

    assert.equal((await s.call("PUT", "/api/backups/config", { folder: 123 })).status, 400);
    const configured = await s.call("PUT", "/api/backups/config", { folder: s.folder });
    assert.equal(configured.status, 200, configured.text);
    assert.equal(configured.json.configured, true);
    assert.equal(configured.json.folder, s.folder);
    assert.equal(existsSync(s.folder), true);

    const run = await s.call("POST", "/api/backups/run", {});
    assert.equal(run.status, 200, run.text);
    assert.equal(run.json.ok, true);
    assert.equal(run.json.entry.kind, "daily");
    assert.match(run.json.entry.name, /^kioku-copia-/);
    const name = run.json.entry.name as string;

    const st = await s.call("GET", "/api/backups");
    assert.equal(st.json.backups.length, 1);
    assert.equal(st.json.backups[0].name, name);
    assert.equal(st.json.backups[0].notes >= 1, true);
    assert.equal(st.json.retention.length, 3);

    const pSame = await s.call("GET", `/api/backups/preview?name=${encodeURIComponent(name)}`);
    assert.equal(pSame.status, 200, pSame.text);
    assert.equal(pSame.json.changes.identical, true);
    assert.match(pSame.json.rePairNotice, /volver a emparejar los móviles/i);
    assert.equal((await s.call("GET", "/api/backups/preview?name=../secreto")).status, 400);

    // Cambiar la bóveda actual para que la vista previa muestre cambios.
    const r = await s.call("POST", "/api/note/create", { title: "Nueva actual", type: "note", body: "solo actual\n" });
    assert.equal(r.status, 200, r.text);
    const pDiff = await s.call("GET", `/api/backups/preview?name=${encodeURIComponent(name)}`);
    assert.equal(pDiff.status, 200);
    assert.equal(pDiff.json.changes.identical, false);
    assert.ok(pDiff.json.changes.notes.removed >= 1);

    assert.equal((await s.call("POST", "/api/backups/restore", { name, confirm: false })).status, 400);
    const restore = await s.call("POST", "/api/backups/restore", { name, confirm: true });
    assert.equal(restore.status, 200, restore.text);
    assert.equal(restore.json.ok, true);
    assert.equal(restore.json.restarting, true);
    assert.equal(restore.json.preRestoreBackup.kind, "pre-restore");
    assert.equal(typeof restore.json.prepared.journalPath, "string");
    // El callback de reinicio se dispara tras responder (en la prueba solo observa).
    for (let i = 0; i < 30 && s.getRestartCalls() === 0; i++) await new Promise((r) => setTimeout(r, 50));
    assert.equal(s.getRestartCalls(), 1, "se avisa al daemon para reiniciar y activar la restauración");
    const st2 = await s.call("GET", "/api/backups");
    assert.equal(st2.json.pendingRestore, true);
    assert.equal(st2.json.pendingRestoreInfo?.backupName, name);
    assert.equal(st2.json.pendingRestoreInfo?.phase, "prepared");
    assert.equal(typeof st2.json.pendingRestoreInfo?.restoredDir, "string");

    // Reiniciar ahora desde el aviso: vuelve a pedir el reinicio al daemon.
    const restart = await s.call("POST", "/api/backups/restart", {});
    assert.equal(restart.status, 200, restart.text);
    assert.equal(restart.json.restarting, true);
    for (let i = 0; i < 30 && s.getRestartCalls() < 2; i++) await new Promise((r) => setTimeout(r, 50));
    assert.equal(s.getRestartCalls(), 2);

    // Cancelar restauración: elimina la copia preparada y el diario sin tocar la bóveda actual.
    assert.equal(existsSync(restoreJournalPath(s.root)), true);
    const cancel = await s.call("POST", "/api/backups/cancel", {});
    assert.equal(cancel.status, 200, cancel.text);
    assert.equal(cancel.json.status.pendingRestore, false);
    assert.equal(existsSync(restoreJournalPath(s.root)), false);
    assert.equal(existsSync(path.join(s.root, "Notas", "A.md")), true);
    assert.equal(existsSync(path.join(s.root, "Notas", "Nueva actual.md")), true, "la bóveda actual sigue intacta");
    assert.equal((await s.call("POST", "/api/backups/cancel", {})).status, 400);

    // Aviso de restauración completada y descartarlo.
    const notice = { completedAt: new Date().toISOString(), previousDir: path.join(s.base, ".boveda.anterior-x"), previousBytes: 1234, howToRecover: "renombra esa carpeta y ábrela con KIOKU_HOME=<carpeta>" };
    mkdirSync(path.join(s.base, "machine"), { recursive: true });
    const prefsFile = path.join(s.base, "machine", "prefs.json");
    const prefs = JSON.parse(existsSync(prefsFile) ? (await import("node:fs")).readFileSync(prefsFile, "utf8") : "{\"version\":1}");
    writeFileSync(prefsFile, JSON.stringify({ ...prefs, restoreNotice: notice }));
    const withNotice = await s.call("GET", "/api/backups");
    assert.equal(withNotice.json.restoreNotice?.previousDir, notice.previousDir);
    const clear = await s.call("POST", "/api/backups/notice/dismiss", {});
    assert.equal(clear.status, 200);
    assert.equal(clear.json.status.restoreNotice, null);

    // Copia definitiva ilegible: aparece como no comprobada y solo se quita a mano por API.
    const actual = (await s.manager.status()).backupFolder!;
    const badName = "kioku-copia-2026-12-09T10-00-00-000Z.tar.gz";
    writeFileSync(path.join(actual, badName), "no es un tar");
    const u = await s.call("GET", "/api/backups");
    assert.equal(u.json.unverifiedBackups.some((x: { name: string }) => x.name === badName), true);
    assert.equal((await s.call("POST", "/api/backups/remove-unverified", { name: badName })).status, 200);
    assert.equal(existsSync(path.join(actual, badName)), false);

    // /api/health con ?vault devuelve el id estable de esta bóveda (para reconocer al daemon vivo de verdad).
    const health = await s.call("GET", "/api/health?vault=1", undefined, null);
    assert.equal(health.status, 200);
    assert.equal(health.json.ok, true);
    assert.equal(typeof health.json.vaultId, "string");
    assert.equal(health.json.vaultId, await s.manager.vaultId());
  } finally { await s.done(); }
});
