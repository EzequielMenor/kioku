// Copias automáticas: configuración local, verificación real, rotación segura, errores y programación (D-33).
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Kioku } from "../src/core/kioku.ts";
import {
  BackupError, BackupManager, DAILY_BACKUP_RE, INDEX_FILE, INDEX_MARKER, PRERESTORE_BACKUP_RE,
  backupFileName, backupPrefsPathFor, machineConfigDir, matchesBackupPattern, resolveBackupFolder,
  retentionKeepNames, runBackupWorker, type BackupEntry, type WorkerCommand,
} from "../src/core/backups.ts";
import { restoreVault } from "../src/core/portability.ts";
import { sha256File } from "../src/core/tar-safe.ts";
import { tmpVault } from "./helpers.ts";

function machine(): { dir: string; cleanup: () => void } {
  const dir = mkdtempSync(path.join(tmpdir(), "kioku-machine-"));
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

function entry(name: string, createdAt: string): BackupEntry {
  return { name, kind: "daily", createdAt, size: 100, notes: 5, attachments: 1, files: 6, sha256: "a".repeat(64), createdBy: "kioku" };
}

test("copias: preferencia fuera de la bóveda, apagadas hasta elegir carpeta, copia verificada e índice con marca", async () => {
  const v = tmpVault({
    "Notas/A.md": "# A\n\nhola\n",
    ".kioku/unknown.json": "{\"dato\":\"desconocido\"}\n",
    ".kioku/unknown-secret.txt": "no debe viajar\n",
    ".kioku/unknown/token.json": "dato dentro de carpeta desconocida\n",
    ".kioku/trash/2026/Mi token de regalo.md": "dato\n",
    ".kioku/attachments/api-key.txt": "dato\n",
    ".kioku/conversations/password.json": "dato\n",
    ".kioku/log/a.lock": "dato\n",
    ".kioku/hermes/memories/USER.md": "Prefiere respuestas breves.\n",
    ".kioku/vapid.json": "{\"privateKey\":\"SECRETO\"}",
    ".kioku/push-subscriptions.json": "[]",
    ".kioku/secret": "a".repeat(64),
  });
  const mach = machine();
  const folder = path.join(mach.dir, "Copias Kioku");
  try {
    const j = await Kioku.open({ root: v.root });
    await j.createNote({ title: "Hola", body: "contenido\n" });
    j.close();
    const m = new BackupManager({ vaultRoot: v.root, prefsPath: path.join(mach.dir, "prefs", "backups.json") });
    const s0 = await m.status();
    assert.equal(s0.configured, false);
    await assert.rejects(() => m.runBackupNow(), (e: unknown) => e instanceof BackupError && e.code === "not-configured");

    await m.configure(folder);
    assert.equal(existsSync(folder), true);
    const prefs = JSON.parse(readFileSync(path.join(mach.dir, "prefs", "backups.json"), "utf8"));
    assert.equal(prefs.folder, folder);
    assert.match(prefs.vaultId, /^[0-9a-f]{12}$/);
    assert.equal(existsSync(path.join(v.root, ".kioku", "backups.json")), false, "la preferencia no vive en la bóveda");
    const actual = (await m.status()).backupFolder!;
    assert.match(path.basename(actual), /kioku-test-.+-[0-9a-f]{12}$/);
    assert.ok(path.basename(actual).includes(path.basename(v.root).slice(0, 12)));

    const r = await m.runBackupNow();
    const e = r.entry;
    assert.match(e.name, DAILY_BACKUP_RE);
    assert.equal(e.kind, "daily");
    assert.ok(e.notes >= 1);
    assert.equal(e.createdBy, "kioku");
    const file = path.join(actual, e.name);
    assert.equal(statSync(file).isFile(), true);
    assert.equal(sha256File(file), e.sha256, "hash verificado contra el índice");
    const idx = JSON.parse(readFileSync(path.join(actual, INDEX_FILE), "utf8"));
    assert.equal(idx.marker, INDEX_MARKER);
    assert.equal(idx.version, 1);
    assert.equal(idx.backups[0].createdBy, "kioku");

    const status = await m.status();
    assert.equal(status.configured, true);
    assert.equal(status.folderAvailable, true);
    assert.equal(status.backups.length, 1);
    assert.equal(status.stale, false);

    // El archivo restaurável incluye datos normales y desconocidos no secretos, y excluye secretos.
    const out = mkdtempSync(path.join(tmpdir(), "kioku-expand-"));
    try {
      await restoreVault(file, path.join(out, "v"));
      const root = path.join(out, "v");
      assert.equal(readFileSync(path.join(root, "Notas/A.md"), "utf8"), "# A\n\nhola\n");
      assert.equal(existsSync(path.join(root, ".kioku/unknown.json")), true, "desconocido dentro de .kioku entra por defecto");
      assert.equal(existsSync(path.join(root, ".kioku/unknown/token.json")), true, "la heurística de secreto no se aplica dentro de carpetas");
      for (const rel of [
        ".kioku/format.json", ".kioku/memory.db", ".kioku/hermes/memories/USER.md",
        ".kioku/trash/2026/Mi token de regalo.md", ".kioku/attachments/api-key.txt",
        ".kioku/conversations/password.json", ".kioku/log/a.lock",
      ]) assert.equal(existsSync(path.join(root, rel)), true, `debe viajar ${rel}`);
      for (const rel of [".kioku/secret", ".kioku/vapid.json", ".kioku/push-subscriptions.json", ".kioku/unknown-secret.txt"]) {
        assert.equal(existsSync(path.join(root, rel)), false, `no debe viajar ${rel}`);
      }
      assert.match(r.warning ?? "", /\.kioku\/secret/);
      assert.match(r.warning ?? "", /\.kioku\/unknown-secret\.txt/);
      assert.match(r.warning ?? "", /vapid\.json|push-subscriptions\.json/);
      assert.ok(e.notices?.some((n) => n.includes(".kioku/secret")), "los secretos omitidos se listan en la copia");
    } finally { rmSync(out, { recursive: true, force: true }); }
  } finally { mach.cleanup(); v.cleanup(); }
});

test("copias: la rotación conserva 7 días, 4 semanas y 6 meses (unión) y solo considera diarias", () => {
  const mk = (d: Date, kind: "daily" | "pre-restore" = "daily"): BackupEntry => {
    const name = kind === "daily"
      ? `kioku-copia-${d.toISOString().slice(0, 10)}T12-00-00-000Z.tar.gz`
      : `kioku-anterior-${d.toISOString().slice(0, 10)}T12-00-00-000Z.tar.gz`;
    return { name, kind, createdAt: d.toISOString(), size: 10, notes: 1, attachments: 0, files: 1, sha256: "b".repeat(64), createdBy: "kioku" };
  };
  const local = (y: number, mo: number, d: number) => new Date(y, mo - 1, d, 12);
  const entries: BackupEntry[] = [];
  for (let d = 1; d <= 7; d++) entries.push(mk(local(2026, 6, d)));
  for (const d of [25, 18, 11, 4]) entries.push(mk(local(2026, 5, d)));
  for (const [y, mo, d] of [[2026, 4, 1], [2026, 3, 1], [2026, 2, 1], [2026, 1, 1], [2025, 12, 1]]) entries.push(mk(local(y, mo, d)));
  entries.push(mk(local(2025, 11, 1)));
  entries.push(mk(local(2026, 6, 7), "pre-restore"));
  const keep = retentionKeepNames(entries);
  const keepNames = [...keep].sort();
  assert.equal(keep.size, 14, `se conservan 7 diarias + 3 semanales + 4 mensuales adicionales: ${keepNames.join(", ")}`);
  for (let d = 1; d <= 7; d++) assert.ok(keep.has(entries[d - 1]!.name), "las 7 diarias recientes");
  assert.ok(keep.has(mk(local(2026, 5, 25)).name));
  assert.ok(keep.has(mk(local(2026, 5, 18)).name));
  assert.ok(keep.has(mk(local(2026, 5, 11)).name));
  assert.ok(!keep.has(mk(local(2026, 5, 4)).name), "la quinta semana se rota");
  for (const d of [1, 2, 3, 4]) assert.ok(keep.has(mk(local(2026, d, 1)).name), "los 6 meses recientes");
  assert.ok(!keep.has(mk(local(2025, 12, 1)).name), "el séptimo mes se rota");
  assert.ok(!keep.has(mk(local(2026, 6, 7), "pre-restore").name), "las copias previas a restaurar no entran en la rotación diaria");
});

test("copias: rotación real solo borra archivos propios indexados, y una bóveda vacía o mucho menor no rota ni pierde las buenas", async () => {
  const v = tmpVault();
  const mach = machine();
  const folder = path.join(mach.dir, "copias");
  const clock = { now: new Date(2026, 0, 10, 12) };
  try {
    mkdirSync(path.join(v.root, "Notas"), { recursive: true });
    writeFileSync(path.join(v.root, "Notas/A.md"), "# A\n");
    const j = await Kioku.open({ root: v.root });
    for (let i = 0; i < 8; i++) await j.createNote({ title: `Nota ${i}`, body: "contenido\n" });
    j.close();
    const m = new BackupManager({
      vaultRoot: v.root, prefsPath: path.join(mach.dir, "prefs.json"),
      deps: { now: () => clock.now },
    });
    await m.configure(folder);
    const actual = (await m.status()).backupFolder!;
    await m.runBackupNow(); // copia 0 (fuera de la serie diaria por fecha inicial, se irá rotando)
    const fake = path.join(actual, "kioku-copia-2020-01-01T00-00-00-000Z.tar.gz");
    writeFileSync(fake, "archivo ajeno con nombre parecido");
    writeFileSync(path.join(actual, "kioku-copia-ajena.tar.gz"), "ajena");
    writeFileSync(path.join(actual, "notas-ajenas.txt"), "no tocar");
    for (let i = 1; i <= 7; i++) {
      clock.now = new Date(2026, 0, 10 + i, 12);
      await m.runBackupNow();
    }
    const idx = JSON.parse(readFileSync(path.join(actual, INDEX_FILE), "utf8"));
    const daily = idx.backups.filter((e: BackupEntry) => e.kind === "daily");
    assert.equal(daily.length, 7, "quedan 7 diarias");
    assert.equal(readdirSync(actual).filter((f) => DAILY_BACKUP_RE.test(f)).length, 8, "7 propias + la ilegible que no se borra");
    assert.equal(existsSync(fake), true, "una copia con nombre definitivo no se borra aunque no se pueda comprobar");
    assert.equal((await m.status()).unverifiedBackups.some((u) => u.name === path.basename(fake)), true, "se muestra como no comprobada");
    assert.equal(existsSync(path.join(actual, "kioku-copia-ajena.tar.gz")), true, "un nombre que no sigue el patrón propio no se toca");
    assert.equal(readFileSync(path.join(actual, "notas-ajenas.txt"), "utf8"), "no tocar");
    await m.removeUnverified(path.basename(fake));
    assert.equal(existsSync(fake), false, "se puede quitar a mano desde la interfaz/API");
    const beforeBad = readdirSync(actual).filter((f) => DAILY_BACKUP_RE.test(f)).sort();
    for (const f of readdirSync(path.join(v.root, "Notas"))) rmSync(path.join(v.root, "Notas", f));
    clock.now = new Date(2026, 0, 20, 12);
    const bad = await m.runBackupNow();
    assert.ok(bad.warning, "detecta la caída de tamaño/notas");
    assert.match(bad.warning!, /No se ha borrado ninguna copia anterior/);
    assert.equal(bad.rotated.length, 0, "no rota nada");
    const afterBad = readdirSync(actual).filter((f) => DAILY_BACKUP_RE.test(f)).sort();
    for (const f of beforeBad) assert.ok(afterBad.includes(f), `la copia buena ${f} sigue ahí`);
    const status = await m.status();
    assert.match(status.lastWarning ?? "", /parece incompleta|vacía/);
    // Al día siguiente se hace como mucho otra marcada; el tope de marcadas no toca las buenas.
    clock.now = new Date(2026, 0, 21, 12);
    await m.runBackupNow();
    clock.now = new Date(2026, 0, 22, 12);
    await m.runBackupNow();
    clock.now = new Date(2026, 0, 23, 12);
    await m.runBackupNow();
    const idxAfter = JSON.parse(readFileSync(path.join(actual, INDEX_FILE), "utf8"));
    const marked = idxAfter.backups.filter((e: BackupEntry) => e.kind === "daily" && e.warning);
    const good = idxAfter.backups.filter((e: BackupEntry) => e.kind === "daily" && !e.warning);
    assert.equal(marked.length, 3, "como mucho un tope de copias marcadas");
    assert.equal(good.length, 7, "las copias buenas no se tocan");
    for (const e of good) assert.equal(existsSync(path.join(actual, e.name)), true);
    // Es correcto, usar esta como referencia: la marcada más reciente pasa a ser la buena de referencia.
    const accepted = await m.acceptReference(marked[0].name);
    assert.ok(accepted.entry.warning == null);
    assert.equal((await m.status()).lastWarning, null);
    const idxAccepted = JSON.parse(readFileSync(path.join(actual, INDEX_FILE), "utf8"));
    assert.equal(idxAccepted.backups.find((e: BackupEntry) => e.name === marked[0].name).warning, undefined);
  } finally { mach.cleanup(); v.cleanup(); }
});

test("copias: espacio insuficiente, disco desmontado, carpeta desaparecida y permisos no dejan copias a medias ni crean /Volumes", async () => {
  const v = tmpVault({ "Notas/A.md": "# A\n" });
  const mach = machine();
  try {
    const j = await Kioku.open({ root: v.root });
    j.close();
    // /Volumes/<inexistente> no se crea jamás.
    const fakeVol = `/Volumes/KiokuNoMontadoPrueba-${Date.now()}`;
    const m = new BackupManager({ vaultRoot: v.root, prefsPath: path.join(mach.dir, "p.json"), platform: "darwin", userHome: mach.dir });
    await assert.rejects(() => resolveBackupFolder(fakeVol + "/Copias", { create: true, platform: "darwin", userHome: mach.dir, vaultRoot: v.root }), (e: unknown) => e instanceof BackupError && e.code === "folder-unavailable" && /no está montado/.test(e.message));
    assert.equal(existsSync(fakeVol), false);

    // Espacio insuficiente inyectado.
    const low = new BackupManager({ vaultRoot: v.root, prefsPath: path.join(mach.dir, "low.json"), deps: { freeBytes: async () => 1024 } });
    const folderLow = path.join(mach.dir, "poco");
    await low.configure(folderLow);
    const lowActual = (await low.status()).backupFolder!;
    await assert.rejects(() => low.runBackupNow(), (e: unknown) => e instanceof BackupError && e.code === "space" && /espacio suficiente/i.test(e.message));
    assert.deepEqual(readdirSync(lowActual), [], "ni copia ni temporal con aspecto de buena");
    assert.match(JSON.parse(readFileSync(path.join(mach.dir, "low.json"), "utf8")).lastError, /espacio/i);

    // Carpeta desaparecida (disco desconectado): no se vuelve a crear.
    const gone = new BackupManager({ vaultRoot: v.root, prefsPath: path.join(mach.dir, "gone.json") });
    const folderGone = path.join(mach.dir, "desmontado");
    await gone.configure(folderGone);
    rmSync(folderGone, { recursive: true, force: true });
    await assert.rejects(() => gone.runBackupNow(), (e: unknown) => e instanceof BackupError && e.code === "folder-unavailable" && /no está disponible/i.test(e.message));
    assert.equal(existsSync(folderGone), false, "no recrea la carpeta de un disco ausente");

    // Permisos: no publica nada.
    const perm = new BackupManager({ vaultRoot: v.root, prefsPath: path.join(mach.dir, "perm.json") });
    const folderPerm = path.join(mach.dir, "sin-permiso");
    await perm.configure(folderPerm);
    const permActual = (await perm.status()).backupFolder!;
    chmodSync(folderPerm, 0o500);
    try {
      await assert.rejects(() => perm.runBackupNow(), (e: unknown) => e instanceof BackupError && e.status === 403 && /permisos/i.test(e.message));
      assert.equal(readdirSync(permActual).length, 0);
    } finally { chmodSync(folderPerm, 0o700); }
  } finally { mach.cleanup(); v.cleanup(); }
});

test("copias: un fallo a mitad o una verificación que no cuadra limpia solo la temporal/nueva y conserva las anteriores", async () => {
  const v = tmpVault({ "Notas/A.md": "# A\n" });
  const mach = machine();
  const folder = path.join(mach.dir, "copias");
  try {
    const j = await Kioku.open({ root: v.root });
    await j.createNote({ title: "Nota", body: "contenido\n" });
    j.close();
    const good = new BackupManager({ vaultRoot: v.root, prefsPath: path.join(mach.dir, "good.json") });
    await good.configure(folder);
    const actual = (await good.status()).backupFolder!;
    const first = await good.runBackupNow();
    const before = readdirSync(actual).sort();

    // Corte a mitad: el worker escribe un temporal parcial y falla con ENOSPC.
    // Se usa el mismo archivo de preferencias/carpeta que la buena para comprobar que no rompe lo anterior.
    const partial2 = new BackupManager({
      vaultRoot: v.root, prefsPath: path.join(mach.dir, "good.json"),
      deps: { runWorker: (async (cmd: WorkerCommand, args: Record<string, unknown>) => {
        if (cmd === "create") {
          writeFileSync(String(args.dest), "tar a medias");
          throw Object.assign(new Error("no space left on device"), { code: "ENOSPC" });
        }
        return await runBackupWorker(cmd, args);
      }) as never },
    });
    await assert.rejects(() => partial2.runBackupNow(), (e: unknown) => e instanceof BackupError && e.code === "space");
    assert.deepEqual(readdirSync(actual).sort(), before, "ni temporales ni copia a medias; la anterior intacta");

    // Verificación que no cuadra: se descarta solo la copia nueva.
    let inspectCalls = 0;
    const mismatch = new BackupManager({
      vaultRoot: v.root, prefsPath: path.join(mach.dir, "good.json"),
      deps: { runWorker: (async (cmd: WorkerCommand, args: Record<string, unknown>) => {
        const r = await runBackupWorker<{ meta: { sha256: string } }>(cmd, args);
        if (cmd === "inspect" && ++inspectCalls === 1) {
          return { ...r, meta: { ...r.meta, sha256: "0".repeat(64) } };
        }
        return r;
      }) as never },
    });
    await assert.rejects(() => mismatch.runBackupNow(), (e: unknown) => e instanceof BackupError && e.code === "verify");
    assert.deepEqual(readdirSync(actual).sort(), before, "solo quedan la copia buena y su índice");
    assert.equal(JSON.parse(readFileSync(path.join(actual, INDEX_FILE), "utf8")).backups.length, 1);
    assert.equal(existsSync(path.join(actual, first.entry.name)), true);
  } finally { mach.cleanup(); v.cleanup(); }
});

test("copias: nunca dos a la vez y una al día aunque el Mac estuviera dormido; aviso tras varios días sin copia correcta", async () => {
  const v = tmpVault({ "Notas/A.md": "# A\n" });
  const mach = machine();
  const folder = path.join(mach.dir, "copias");
  const clock = { now: new Date(2026, 2, 1, 8, 0) };
  try {
    const j = await Kioku.open({ root: v.root });
    j.close();
    let release!: () => void;
    let started!: () => void;
    const startP = new Promise<void>((r) => { started = r; });
    const gate = new Promise<void>((r) => { release = r; });
    const m = new BackupManager({
      vaultRoot: v.root, prefsPath: path.join(mach.dir, "p.json"),
      deps: {
        now: () => clock.now,
        runWorker: (async (cmd: WorkerCommand, args: Record<string, unknown>) => {
          if (cmd === "create") { started(); await gate; }
          return await runBackupWorker(cmd, args);
        }) as never,
      },
    });
    await m.configure(folder);
    const actual = (await m.status()).backupFolder!;
    const first = m.runBackupNow();
    await startP;
    await assert.rejects(() => m.runBackupNow(), (e: unknown) => e instanceof BackupError && e.code === "busy");
    const m2 = new BackupManager({ vaultRoot: v.root, prefsPath: path.join(mach.dir, "p.json"), deps: { now: () => clock.now } });
    await assert.rejects(() => m2.runBackupNow(), (e: unknown) => e instanceof BackupError && e.code === "busy");
    release();
    const res = await first;
    assert.equal(res.entry.kind, "daily");
    assert.equal(readdirSync(actual).filter((f) => DAILY_BACKUP_RE.test(f)).length, 1, "una sola copia");

    // Mismo día: no repite. Día siguiente a las 23:30 (el Mac estuvo dormido a la hora prevista): sí hace la copia.
    assert.deepEqual(await m.runIfDue(clock.now), { ran: false, reason: "done-today" });
    clock.now = new Date(2026, 2, 2, 23, 30);
    assert.deepEqual(await m.runIfDue(clock.now), { ran: true });
    assert.equal(readdirSync(actual).filter((f) => DAILY_BACKUP_RE.test(f)).length, 2);

    // Varios días sin copia correcta: aviso en el estado.
    clock.now = new Date(2026, 2, 6, 9, 0);
    const s = await m.status();
    assert.equal(s.stale, true);
    assert.match(s.staleMessage ?? "", /sin una copia correcta/);
    assert.ok((s.staleMessage ?? "").includes("3 días"));
  } finally { mach.cleanup(); v.cleanup(); }
});

test("copias: rutas anidadas, enlaces simbólicos y mayúsculas en APFS se rechazan; preferencia ligada al ordenador", async () => {
  const v = tmpVault({ "Notas/A.md": "# A\n" });
  const mach = machine();
  try {
    const opts = { create: true, platform: "darwin" as const, userHome: mach.dir, vaultRoot: v.root };
    // dentro de la bóveda
    await assert.rejects(() => resolveBackupFolder(path.join(v.root, "Copias"), opts), (e: unknown) => e instanceof BackupError && e.code === undefined && /dentro de la bóveda/.test(e.message));
    // la bóveda dentro de la carpeta de copias
    await assert.rejects(() => resolveBackupFolder(path.dirname(v.root), opts), (e: unknown) => e instanceof BackupError && /dentro de la bóveda/.test(e.message));
    // mayúsculas en APFS: misma carpeta con distinta capitalización
    const parent = path.dirname(v.root);
    const base = path.basename(v.root);
    await assert.rejects(() => resolveBackupFolder(path.join(parent, base.toUpperCase()), { ...opts, create: false }), (e: unknown) => e instanceof BackupError && /dentro de la bóveda/.test(e.message));
    // enlace simbólico desde fuera que apunta dentro de la bóveda
    const link = path.join(mach.dir, "enlace-a-boveda");
    const { symlinkSync } = await import("node:fs");
    symlinkSync(v.root, link);
    await assert.rejects(() => resolveBackupFolder(link, opts), (e: unknown) => e instanceof BackupError && /dentro de la bóveda/.test(e.message));
    // enlace dentro de la bóveda que apunta fuera: la ruta léxica ya está dentro
    const inner = path.join(v.root, "salida");
    symlinkSync(mach.dir, inner);
    await assert.rejects(() => resolveBackupFolder(inner, opts), (e: unknown) => e instanceof BackupError && /dentro de la bóveda/.test(e.message));

    // preferencia por ordenador y por bóveda, en configuración local (nunca dentro del vault)
    const p1 = backupPrefsPathFor(v.root, mach.dir, {}, "darwin");
    const p2 = backupPrefsPathFor(path.join(mach.dir, "otra"), mach.dir, {}, "darwin");
    assert.notEqual(p1, p2);
    assert.ok(p1.startsWith(path.join(mach.dir, "Library", "Application Support", "Kioku")));
    assert.equal(machineConfigDir(mach.dir, { XDG_CONFIG_HOME: "/tmp/xdg" }, "linux"), "/tmp/xdg/kioku");
    const f1 = backupFileName("daily", new Date("2026-06-01T12:34:56.789Z"));
    assert.equal(f1, "kioku-copia-2026-06-01T12-34-56-789Z.tar.gz");
    assert.equal(matchesBackupPattern(f1), "daily");
    assert.equal(PRERESTORE_BACKUP_RE.test(backupFileName("pre-restore", new Date("2026-06-01T12:34:56.789Z"))), true);
  } finally { mach.cleanup(); v.cleanup(); }
});
