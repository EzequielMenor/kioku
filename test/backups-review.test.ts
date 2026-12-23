// Revisión JARV-57: nombres difíciles (tar propio), colisiones NFC/mayúsculas, PAX/GNU, huérfanos y cerrojo.
import { test } from "node:test";
import assert from "node:assert/strict";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, truncateSync, utimesSync, writeFileSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import http from "node:http";
import { spawn } from "node:child_process";
import { gzipSync } from "node:zlib";
import { DatabaseSync } from "node:sqlite";
import { Kioku } from "../src/core/kioku.ts";
import { backupTempMarker, BackupManager, BackupError, INDEX_FILE, processStartTime, restoreJournalPath, type BackupEntry } from "../src/core/backups.ts";
import { exportVault, restoreVault } from "../src/core/portability.ts";
import { DEFAULT_ARCHIVE_LIMITS } from "../src/core/tar-safe.ts";
import { tmpVault } from "./helpers.ts";

function machine(): { dir: string; cleanup: () => void } {
  const dir = mkdtempSync(path.join(tmpdir(), "kioku-review-machine-"));
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

function tarHeader(name: string, type = "0", size = 0, link = ""): Buffer {
  const b = Buffer.alloc(512);
  b.write(name, 0, 100, "utf8");
  b.write(type === "5" ? "0000755\0" : "0000644\0", 100, "ascii");
  b.write("0000000\0", 108, "ascii");
  b.write("0000000\0", 116, "ascii");
  b.write(size.toString(8).padStart(11, "0") + "\0", 124, "ascii");
  b.write(Math.floor(Date.now() / 1000).toString(8).padStart(11, "0") + "\0", 136, "ascii");
  b.fill(0x20, 148, 156);
  b.write(type, 156, 1, "ascii");
  if (link) b.write(link, 157, 100, "utf8");
  b.write("ustar\0", 257, "ascii");
  b.write("00", 263, "ascii");
  let sum = 0;
  for (let i = 0; i < 512; i++) sum += b[i]!;
  b.write(sum.toString(8).padStart(6, "0") + "\0 ", 148, "ascii");
  return b;
}

function makeTarGz(entries: { headerName: string; type?: string; body?: string; size?: number }[]): Buffer {
  const parts: Buffer[] = [];
  for (const e of entries) {
    const body = e.body === undefined ? Buffer.alloc(0) : Buffer.from(e.body, "utf8");
    const size = e.size ?? body.length;
    parts.push(tarHeader(e.headerName, e.type ?? "0", size));
    if (body.length) {
      parts.push(body);
      const pad = (512 - (body.length % 512)) % 512;
      if (pad) parts.push(Buffer.alloc(pad));
    }
  }
  parts.push(Buffer.alloc(512), Buffer.alloc(512));
  return gzipSync(Buffer.concat(parts));
}

test("tar propio: tildes, NFD, emoji, nombres raros, largos, salto de línea, bóveda con tildes y enlaces omitidos", async () => {
  const base = mkdtempSync(path.join(tmpdir(), "kioku-review-names-"));
  const root = path.join(base, "Bóveda ñ");
  const mach = machine();
  try {
    const j = await Kioku.open({ root });
    j.close();
    const names = [
      "Reunión con Íñigo.md", "Cumpleaños 🎂.md", "Cafe\u0301.md", "C: disco.md", "a\\b.md", "[x] *.md",
      "'comillas\" $HOME.md", " espacio.md", "final .md", "línea\nnueva.md", `${"n".repeat(150)}.md`,
      `${"ñ".repeat(80)}.md`,
    ];
    mkdirSync(path.join(root, "Notas"), { recursive: true });
    const expected = new Map<string, string>();
    for (const n of names) {
      const content = `contenido de ${n}`;
      writeFileSync(path.join(root, "Notas", n), content);
      expected.set(path.join("Notas", n).normalize("NFC"), content);
    }
    // Ruta completa de más de 255 bytes con carpetas y nombre con tilde.
    const deep = path.join("Notas", "Carpeta ñ ".repeat(12).trim(), "Subcarpeta ñ ".repeat(12).trim());
    mkdirSync(path.join(root, deep), { recursive: true });
    writeFileSync(path.join(root, deep, "Nota profunda ñ.md"), "profunda");
    expected.set(path.join(deep, "Nota profunda ñ.md").normalize("NFC"), "profunda");
    // Archivos desconocidos en el primer nivel con * y [ no deben excluir otros.
    mkdirSync(path.join(root, ".kioku"), { recursive: true });
    for (const f of ["a[1].txt", "a1.txt", "b*estrella.json", "bXestrella.json", "oculto-normal.txt", "oculto-secret.txt"]) {
      writeFileSync(path.join(root, ".kioku", f), `dato ${f}`);
    }
    // Enlaces simbólicos (a carpeta externa y a archivo) se omiten con aviso.
    const outside = path.join(base, "fuera");
    mkdirSync(outside, { recursive: true });
    writeFileSync(path.join(outside, "x.md"), "x");
    symlinkSync(outside, path.join(root, "Enlace"));
    symlinkSync(path.join(root, "Notas", "Reunión con Íñigo.md"), path.join(root, "Enlace archivo"));

    const archive = path.join(base, "copia.tar.gz");
    const ex = exportVault(root, archive);
    assert.deepEqual(ex.symlinks.sort(), ["Enlace", "Enlace archivo"]);
    assert.match(ex.warnings.join("\n"), /Enlace/);
    assert.match(ex.warnings.join("\n"), /Enlace archivo/);
    assert.deepEqual(ex.omittedSecrets, [".kioku/oculto-secret.txt"]);
    assert.match(ex.warnings.join("\n"), /oculto-secret\.txt/);

    const dest = path.join(base, "restaurada");
    const r = await restoreVault(archive, dest);
    assert.equal(r.skippedLinks.length, 0);
    assert.equal(existsSync(path.join(dest, "Enlace")), false);
    assert.equal(existsSync(path.join(dest, "Enlace archivo")), false);
    const gotFiles: string[] = [];
    const walk = (dir: string, rel: string) => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, e.name);
        const rr = rel ? `${rel}/${e.name}` : e.name;
        if (e.isDirectory()) walk(full, rr); else gotFiles.push(rr);
      }
    };
    walk(dest, "");
    for (const [relNfc, content] of expected) {
      const got = gotFiles.find((g) => g.normalize("NFC") === relNfc);
      assert.ok(got, `falta ${JSON.stringify(relNfc)}: ${JSON.stringify(gotFiles)}`);
      assert.equal(readFileSync(path.join(dest, got!), "utf8"), content);
    }
    for (const f of ["a[1].txt", "a1.txt", "b*estrella.json", "bXestrella.json", "oculto-normal.txt"]) {
      assert.equal(existsSync(path.join(dest, ".kioku", f)), true, `debe estar .kioku/${f}`);
    }
    assert.equal(existsSync(path.join(dest, ".kioku", "oculto-secret.txt")), false);

    // También a través del gestor: el aviso con nombres queda en la copia.
    const m = new BackupManager({ vaultRoot: root, prefsPath: path.join(mach.dir, "prefs.json") });
    await m.configure(path.join(base, "copias"));
    const run = await m.runBackupNow();
    assert.ok(run.warning);
    assert.match(run.warning!, /Enlace/);
    assert.ok(run.entry.notices?.some((n) => n.includes("Enlace")));
  } finally { mach.cleanup(); rmSync(base, { recursive: true, force: true }); }
});

test("tar: NFC/NFD o mayúsculas se conservan al extraer con nombre alternativo si el disco no las distingue", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "kioku-review-collide-"));
  try {
    const cases = [
      [{ headerName: "v/Notas/Café.md", body: "a" }, { headerName: "v/Notas/Cafe\u0301.md", body: "b" }],
      [{ headerName: "v/Notas/Nota.md", body: "a" }, { headerName: "v/Notas/nota.md", body: "b" }],
    ];
    for (const [i, entries] of cases.entries()) {
      const archive = path.join(dir, `col-${i}.tar.gz`);
      writeFileSync(archive, makeTarGz([
        { headerName: "v/", type: "5" }, { headerName: "v/Notas/", type: "5" },
        { headerName: entries[0]!.headerName, body: entries[0]!.body },
        { headerName: entries[1]!.headerName, body: entries[1]!.body },
      ]));
      const dest = path.join(dir, `dest-${i}`);
      const r = await restoreVault(archive, dest);
      const files = readdirSync(path.join(dest, "Notas"));
      assert.equal(r.files, 2);
      assert.equal(files.length, 2, "se conservan los dos archivos");
      const contents = files.map((f) => readFileSync(path.join(dest, "Notas", f), "utf8")).sort();
      assert.deepEqual(contents, ["a", "b"]);
      if (files.some((f) => /\(2\)/.test(f))) assert.match(r.warnings.join("\n"), /renombraron/i);
    }
    // Un duplicado exacto del mismo nombre sí es un archivo inválido.
    const dup = path.join(dir, "dup.tar.gz");
    writeFileSync(dup, makeTarGz([{ headerName: "v/", type: "5" }, { headerName: "v/Notas/", type: "5" }, { headerName: "v/Notas/Nota.md", body: "a" }, { headerName: "v/Notas/Nota.md", body: "b" }]));
    const dupDest = path.join(dir, "dest-dup");
    await assert.rejects(() => restoreVault(dup, dupDest), /ruta duplicada/i);
    assert.equal(existsSync(dupDest), false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("tar: lee nombres largos GNU L/K y omite el enlace con aviso", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "kioku-review-gnu-"));
  try {
    const longName = "v/Notas/" + "n".repeat(130) + ".md";
    const longLink = "/" + "destino/largo/".repeat(10);
    const archive = path.join(dir, "gnu.tar.gz");
    writeFileSync(archive, makeTarGz([
      { headerName: "v/", type: "5" },
      { headerName: "v/Notas/", type: "5" },
      { headerName: "././@LongLink", type: "L", body: longName + "\0" },
      { headerName: "truncado", type: "0", body: "contenido" },
      { headerName: "././@LongLink", type: "K", body: longLink + "\0" },
      { headerName: "v/EnlaceGNU", type: "2", body: "" },
    ]));
    const dest = path.join(dir, "dest");
    const r = await restoreVault(archive, dest);
    assert.equal(r.files, 1);
    assert.equal(readFileSync(path.join(dest, "Notas", "n".repeat(130) + ".md"), "utf8"), "contenido");
    assert.equal(existsSync(path.join(dest, "EnlaceGNU")), false);
    assert.deepEqual(r.skippedLinks, ["EnlaceGNU"]);
    assert.match(r.warnings.join("\n"), /EnlaceGNU/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("copias: recoge copias huérfanas válidas, no borra nunca definitivas ilegibles y solo quita .tmp propios viejos sin proceso", async () => {
  const v = tmpVault({ "Notas/A.md": "# A\n" });
  const mach = machine();
  const folder = path.join(mach.dir, "copias");
  try {
    const j = await Kioku.open({ root: v.root });
    await j.createNote({ title: "Hola", body: "contenido\n" });
    j.close();
    const prefsPath = path.join(mach.dir, "prefs.json");
    const m1 = new BackupManager({ vaultRoot: v.root, prefsPath });
    await m1.configure(folder);
    const actual = (await m1.status()).backupFolder!;
    const first = await m1.runBackupNow();
    const original = path.join(actual, first.entry.name);
    const orphanName = "kioku-copia-2026-12-02T10-00-00-000Z.tar.gz";
    copyFileSync(original, path.join(actual, orphanName));
    const invalidName = "kioku-copia-2026-12-03T10-00-00-000Z.tar.gz";
    writeFileSync(path.join(actual, invalidName), "no es un tar");
    const host = /^k([^.]+)\./.exec(backupTempMarker())![1]!;
    const oldDeadTemp = `.kioku-copia-2026-12-03T10-00-00-000Z.tar.gz.k${host}.p999999.sdeadbeefdead.12345678.tmp`;
    const oldLiveTemp = `.kioku-copia-2026-12-03T10-00-00-000Z.tar.gz.${backupTempMarker()}.12345678.tmp`;
    const oldUnknownTemp = ".kioku-copia-2026-12-03T10-00-00-000Z.tar.gz.12345678.tmp";
    const oldIndexDeadTemp = `.kioku-copias.json.k${host}.p999999.sdeadbeefdead.abcd.tmp`;
    for (const n of [oldDeadTemp, oldLiveTemp, oldUnknownTemp, oldIndexDeadTemp, ".otro.tmp"]) {
      writeFileSync(path.join(actual, n), "temporal");
      utimesSync(path.join(actual, n), new Date(2020, 0, 1), new Date(2020, 0, 1));
    }
    const recentDeadTemp = `.kioku-copia-2026-12-03T10-00-00-000Z.tar.gz.k${host}.p999999.sdeadbeefdead.87654321.tmp`;
    writeFileSync(path.join(actual, recentDeadTemp), "reciente");

    const m2 = new BackupManager({ vaultRoot: v.root, prefsPath });
    const st = await m2.status();
    const idx = JSON.parse(readFileSync(path.join(actual, INDEX_FILE), "utf8")) as { backups: BackupEntry[] };
    assert.ok(idx.backups.some((e) => e.name === orphanName && e.createdBy === "kioku" && e.notes >= 1), "la copia huérfana válida se registra");
    assert.equal(st.backups.some((b) => b.name === orphanName), true);
    assert.equal(existsSync(path.join(actual, invalidName)), true, "una copia definitiva ilegible no se borra nunca");
    assert.equal(st.unverifiedBackups.some((u) => u.name === invalidName && /EAGAIN|no es un tar|dañado/i.test(u.error)), true, "se muestra como no comprobada");
    assert.equal(existsSync(path.join(actual, oldDeadTemp)), false, ".tmp propio viejo sin proceso se limpia");
    assert.equal(existsSync(path.join(actual, oldIndexDeadTemp)), false, "índice temporal propio viejo sin proceso se limpia");
    assert.equal(existsSync(path.join(actual, oldLiveTemp)), true, ".tmp de proceso vivo se conserva aunque sea viejo");
    assert.equal(existsSync(path.join(actual, oldUnknownTemp)), true, ".tmp sin marca de este ordenador no se toca");
    assert.equal(existsSync(path.join(actual, recentDeadTemp)), true, ".tmp reciente se conserva");
    assert.equal(existsSync(path.join(actual, ".otro.tmp")), true, "un temporal ajeno no se toca");
    assert.equal(existsSync(original), true);
    await m2.removeUnverified(invalidName);
    assert.equal(existsSync(path.join(actual, invalidName)), false, "se puede quitar a mano");
  } finally { mach.cleanup(); v.cleanup(); }
});

test("copias: el cerrojo real y el daemon vivo impiden activar; un runtime viejo no bloquea y la pendiente no tumba el arranque", async () => {
  const v = tmpVault({ "Notas/A.md": "# A\n" });
  const mach = machine();
  const folder = path.join(mach.dir, "copias");
  let health: http.Server | undefined;
  try {
    const j = await Kioku.open({ root: v.root });
    await j.createNote({ title: "Nueva", body: "n\n" });
    j.close();
    const m = new BackupManager({ vaultRoot: v.root, prefsPath: path.join(mach.dir, "prefs.json") });
    await m.configure(folder);
    const b = await m.runBackupNow();
    await m.prepareRestore(b.entry.name, true);
    assert.equal(existsSync(restoreJournalPath(v.root)), true);
    // Cerrojo de cambio con pid + hora de inicio reales de este proceso.
    const lockFile = path.join(v.root, ".kioku", "vault-switch.lock");
    writeFileSync(lockFile, JSON.stringify({ pid: process.pid, procStart: processStartTime(process.pid), token: "x", startedAt: new Date().toISOString() }));
    assert.equal(await m.activatePendingOnDaemonStart(), null, "con el cerrojo vivo arranca la bóveda actual intacta y avisa");
    assert.equal(existsSync(restoreJournalPath(v.root)), true);
    assert.equal(existsSync(path.join(v.root, "Notas", "Nueva.md")), true, "la bóveda actual sigue intacta");
    // Cerrojo con pid vivo pero hora de inicio que no coincide (PID reutilizado): no bloquea.
    writeFileSync(lockFile, JSON.stringify({ pid: process.pid, procStart: "Thu Jan  1 00:00:00 1970", token: "x", startedAt: new Date().toISOString() }));
    // Runtime con pid vivo y puerto que no responde: runtime viejo, no bloquea y completa la restauración.
    writeFileSync(path.join(v.root, ".kioku", "runtime.json"), JSON.stringify({ pid: process.pid, port: 1, startedAt: new Date().toISOString() }));
    const notice = await m.activatePendingOnDaemonStart();
    assert.ok(notice);
    assert.equal(existsSync(restoreJournalPath(v.root)), false);

    // Ahora una restauración pendiente con un daemon vivo de ESTA bóveda (health responde con su vaultId).
    const b2 = await m.runBackupNow();
    await m.prepareRestore(b2.entry.name, true);
    const vaultId = await m.vaultId();
    health = http.createServer((req, res) => {
      if (req.url === "/api/health?vault=1") { res.setHeader("content-type", "application/json"); res.end(JSON.stringify({ ok: true, vaultId })); }
      else { res.statusCode = 404; res.end("{}"); }
    });
    await new Promise<void>((r) => health!.listen(0, "127.0.0.1", r));
    const port = (health.address() as { port: number }).port;
    writeFileSync(path.join(v.root, ".kioku", "runtime.json"), JSON.stringify({ pid: process.pid, port, procStart: processStartTime(process.pid), vaultId, startedAt: new Date().toISOString() }));
    assert.equal(await m.activatePendingOnDaemonStart(), null, "con daemon vivo de la misma bóveda no se cambia nada");
    assert.equal(existsSync(restoreJournalPath(v.root)), true);
    await new Promise<void>((r) => health!.close(() => r())); health = undefined;
    rmSync(path.join(v.root, ".kioku", "runtime.json"), { force: true });
    await new Promise((r) => setTimeout(r, 20));
    const notice2 = await m.activatePendingOnDaemonStart();
    assert.ok(notice2);

    // Sin nada pendiente, un runtime con cualquier pid (aunque exista) no impide arrancar.
    writeFileSync(path.join(v.root, ".kioku", "runtime.json"), JSON.stringify({ pid: 1, port: 1, startedAt: "2020-01-01T00:00:00Z" }));
    assert.equal(await m.activatePendingOnDaemonStart(), null);
  } finally {
    if (health) await new Promise<void>((r) => health!.close(() => r()));
    mach.cleanup(); v.cleanup();
  }
});

test("copias: cada bóveda tiene id y subcarpeta propios; con la misma carpeta no se mezclan y una copia ajena se restaura sin adoptarla", async () => {
  const base = mkdtempSync(path.join(tmpdir(), "kioku-review-shared-"));
  try {
    const rootA = path.join(base, "A", "Kioku"); mkdirSync(path.join(rootA, "Notas"), { recursive: true });
    const rootB = path.join(base, "B", "Kioku"); mkdirSync(path.join(rootB, "Notas"), { recursive: true });
    for (let i = 0; i < 20; i++) writeFileSync(path.join(rootA, "Notas", `a${i}.md`), `a${i}`);
    writeFileSync(path.join(rootB, "Notas", "b.md"), "b");
    const shared = path.join(base, "copias");
    const now = new Date("2026-12-01T10:00:00Z");
    const mA = new BackupManager({ vaultRoot: rootA, prefsPath: path.join(base, "A", "prefs.json"), deps: { now: () => now } });
    const mB = new BackupManager({ vaultRoot: rootB, prefsPath: path.join(base, "B", "prefs.json"), deps: { now: () => now } });
    await mA.configure(shared);
    await mB.configure(shared);
    const idA = await mA.vaultId();
    const idB = await mB.vaultId();
    assert.notEqual(idA, idB);
    const folderA = (await mA.status()).backupFolder!;
    const folderB = (await mB.status()).backupFolder!;
    assert.notEqual(path.basename(folderA), path.basename(folderB));
    assert.ok(path.basename(folderA).includes(path.basename(rootA)) && path.basename(folderA).endsWith(idA));
    const aBackup = await mA.runBackupNow();
    for (let d = 2; d <= 6; d++) {
      const m = new BackupManager({ vaultRoot: rootA, prefsPath: path.join(base, "A", "prefs.json"), deps: { now: () => new Date(`2026-12-0${d}T10:00:00Z`) } });
      await m.runBackupNow();
    }
    const b1 = await mB.runBackupNow();
    const stB = await mB.status();
    assert.equal(stB.backups.every((e) => e.notes === 1), true, "B solo enseña sus propias copias");
    assert.equal(stB.backups.length, 1);
    assert.equal(stB.foreignBackups.length, 1, "B lista la subcarpeta de A como de otro ordenador");
    assert.equal(stB.foreignBackups[0]!.entries.length, 6);
    assert.equal(readdirSync(folderA).filter((f) => f.endsWith(".tar.gz")).length, 6, "las copias de A siguen intactas");
    assert.equal(stB.lastWarning, null, "sin falsas anomalías por copias ajenas");

    // Restaurar una copia de A desde B (sin adoptar la carpeta ni el índice de A).
    const beforeAIndex = readFileSync(path.join(folderA, INDEX_FILE), "utf8");
    const preview = await mB.previewRestore(aBackup.entry.name, path.basename(folderA)) as { changes: { notes: { removed: number } } };
    assert.ok(preview.changes.notes.removed >= 1);
    const prepared = await mB.prepareRestore(aBackup.entry.name, true, path.basename(folderA));
    assert.ok(prepared.preRestoreBackup, "la copia previa va a la subcarpeta propia de B");
    assert.equal(path.dirname(path.join((await mB.status()).backupFolder!, prepared.preRestoreBackup!.name)), (await mB.status()).backupFolder);
    assert.equal(readFileSync(path.join(folderA, INDEX_FILE), "utf8"), beforeAIndex, "el índice de A no se toca");
    assert.equal(existsSync(path.join(folderB, INDEX_FILE)), true);
    const folderBIndexBefore = readFileSync(path.join(folderB, INDEX_FILE), "utf8");
    const notice = await mB.activatePendingOnDaemonStart();
    assert.ok(notice);
    assert.equal(await mB.vaultId(), idB, "el id de B no cambia ni se comparte con A");
    assert.equal(readFileSync(path.join(folderB, INDEX_FILE), "utf8"), folderBIndexBefore, "no se adopta la copia ajena");
    assert.equal(existsSync(path.join(rootB, "Notas", "b.md")), false, "la bóveda restaurada es la de A");
    assert.equal(readdirSync(path.join(rootB, "Notas")).length, 20);
  } finally { rmSync(base, { recursive: true, force: true }); }
});

test("SQLite vivas dentro de .kioku: instantánea VACUUM INTO, sin -wal/-shm y con integridad tras escrituras concurrentes", async () => {
  const v = tmpVault();
  const mach = machine();
  try {
    const j = await Kioku.open({ root: v.root });
    j.close();
    const dir = path.join(v.root, ".kioku", "history"); mkdirSync(dir, { recursive: true });
    const db = new DatabaseSync(path.join(dir, "history.db"));
    try {
      db.exec("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; CREATE TABLE t(a INTEGER); INSERT INTO t VALUES (1),(2),(3)");
      const m = new BackupManager({ vaultRoot: v.root, prefsPath: path.join(mach.dir, "prefs.json") });
      await m.configure(path.join(mach.dir, "copias"));
      const actual = (await m.status()).backupFolder!;
      const r = await m.runBackupNow();
      db.exec("INSERT INTO t VALUES (4),(5)");
      const out = path.join(mach.dir, "restaurada");
      await restoreVault(path.join(actual, r.entry.name), out);
      assert.deepEqual(readdirSync(path.join(out, ".kioku", "history")).filter((n) => n !== "blobs"), ["history.db"], "sin -wal, -shm ni -journal");
      const copy = new DatabaseSync(path.join(out, ".kioku", "history", "history.db"), { readOnly: true });
      try {
        assert.equal((copy.prepare("PRAGMA integrity_check(1)").get() as { integrity_check: string }).integrity_check, "ok");
        assert.equal((copy.prepare("SELECT count(*) n FROM t").get() as { n: number }).n, 3, "instantánea coherente con las escrituras concurrentes");
      } finally { copy.close(); }
    } finally { db.close(); }
  } finally { mach.cleanup(); v.cleanup(); }
});

test("copias: una carpeta y un archivo ilegibles se avisan y el resto se copia", async () => {
  const v = tmpVault({ "Notas/visible.md": "visible\n" });
  const mach = machine();
  try {
    const j = await Kioku.open({ root: v.root });
    j.close();
    mkdirSync(path.join(v.root, "Privada"), { recursive: true });
    writeFileSync(path.join(v.root, "Privada", "x.md"), "x");
    const unreadableFile = path.join(v.root, "Notas", "ilegible.md");
    writeFileSync(unreadableFile, "no se puede leer");
    const m = new BackupManager({ vaultRoot: v.root, prefsPath: path.join(mach.dir, "prefs.json") });
    await m.configure(path.join(mach.dir, "copias"));
    const actual = (await m.status()).backupFolder!;
    chmodSync(path.join(v.root, "Privada"), 0);
    chmodSync(unreadableFile, 0);
    try {
      const r = await m.runBackupNow();
      assert.ok(r.warning, "avisa de la carpeta y del archivo ilegibles");
      assert.match(r.warning!, /Privada/i);
      assert.match(r.warning!, /ilegible\.md/i);
      assert.equal(existsSync(path.join(v.root, "Privada")), true);
      const out = path.join(mach.dir, "restaurada");
      await restoreVault(path.join(actual, r.entry.name), out);
      assert.equal(existsSync(path.join(out, "Notas", "visible.md")), true);
      assert.equal(existsSync(path.join(out, "Notas", "ilegible.md")), false, "el archivo ilegible se omite con aviso");
    } finally { chmodSync(path.join(v.root, "Privada"), 0o755); chmodSync(unreadableFile, 0o644); }
  } finally { mach.cleanup(); v.cleanup(); }
});

test("copias: un archivo que encoge durante la copia se reintenta con su tamaño actual y la copia sale bien", async () => {
  const v = tmpVault({ "Notas/a.md": "a\n" });
  const mach = machine();
  const prevTmp = process.env.TMPDIR;
  try {
    const j = await Kioku.open({ root: v.root });
    j.close();
    const dir = path.join(v.root, "Adjuntos"); mkdirSync(dir, { recursive: true });
    const huge = path.join(dir, "grande.bin");
    writeFileSync(huge, ""); truncateSync(huge, 160 * 1024 * 1024);
    const watchTmp = path.join(mach.dir, "tmp"); mkdirSync(watchTmp);
    process.env.TMPDIR = watchTmp;
    // Otro proceso encoge el archivo cuando el tar temporal ya lleva datos escritos.
    const child = spawn(process.execPath, ["-e", `
      const fs = require("node:fs"), path = require("node:path");
      const [tmp, target] = process.argv.slice(1);
      const finish = () => { try { fs.truncateSync(target, 1024); } catch {} process.exit(0); };
      const t0 = Date.now();
      const tick = () => {
        try {
          for (const d of fs.readdirSync(tmp)) {
            const p = path.join(tmp, d, "vault.tar");
            if (fs.existsSync(p) && fs.statSync(p).size > 1024 * 1024) { finish(); return; }
          }
        } catch {}
        if (Date.now() - t0 > 20000) { finish(); return; }
        setTimeout(tick, 1);
      };
      tick();
    `, watchTmp, huge], { stdio: "ignore" });
    const archive = path.join(mach.dir, "copia.tar.gz");
    try {
      const r = exportVault(v.root, archive);
      assert.equal(r.warnings.some((w) => /grande\.bin/.test(w)), false, "se reintenta sin omitirlo");
    } finally {
      child.kill();
      process.env.TMPDIR = prevTmp;
    }
    const out = path.join(mach.dir, "restaurada");
    await restoreVault(archive, out);
    const st = statSync(path.join(out, "Adjuntos", "grande.bin"));
    assert.equal(st.size, 1024, "la copia contiene la versión actual del archivo tras reintentar");
    assert.equal(existsSync(path.join(out, "Notas", "a.md")), true);
  } finally {
    process.env.TMPDIR = prevTmp;
    mach.cleanup(); v.cleanup();
  }
});

test("tar: el límite por defecto admite 2 000 000 de entradas (historial de notas)", () => {
  assert.equal(DEFAULT_ARCHIVE_LIMITS.maxEntries, 2_000_000);
});
