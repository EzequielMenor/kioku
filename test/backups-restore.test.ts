// Restauración de copias: tar seguro, vista previa, bóveda completa borrada y restaurada, cambio sin pérdida (D-33).
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { Kioku } from "../src/core/kioku.ts";
import { BackupManager, BackupError, restoreJournalPath, recoverPendingRestore } from "../src/core/backups.ts";
import { restoreVault } from "../src/core/portability.ts";
import { ConversationStore } from "../src/assistant/conversations.ts";
import { RoutineStore } from "../src/assistant/routines.ts";
import { startServer } from "../src/server/server.ts";
import { sha256File } from "../src/core/tar-safe.ts";
import { tmpVault } from "./helpers.ts";

const KEY = "c".repeat(64);
const PNG = Buffer.concat([Buffer.from("89504e470d0a1a0a0000", "hex"), Buffer.from("imagen de prueba")]);

function machine(): { dir: string; cleanup: () => void } {
  const dir = mkdtempSync(path.join(tmpdir(), "kioku-restore-machine-"));
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

/* ───────── tar: fabricación de archivos hostiles para probar la defensa ───────── */

function tarHeader(name: string, type = "0", size = 0, linkname = ""): Buffer {
  const b = Buffer.alloc(512);
  b.write(name, 0, 100, "utf8");
  b.write(type === "5" ? "0000755\0" : "0000644\0", 100, "ascii");
  b.write("0000000\0", 108, "ascii");
  b.write("0000000\0", 116, "ascii");
  b.write(size.toString(8).padStart(11, "0") + "\0", 124, "ascii");
  b.write(Math.floor(Date.now() / 1000).toString(8).padStart(11, "0") + "\0", 136, "ascii");
  b.fill(0x20, 148, 156);
  b.write(type, 156, 1, "ascii");
  if (linkname) b.write(linkname, 157, 100, "utf8");
  b.write("ustar\0", 257, "ascii");
  b.write("00", 263, "ascii");
  let sum = 0;
  for (let i = 0; i < 512; i++) sum += b[i]!;
  b.write(sum.toString(8).padStart(6, "0") + "\0 ", 148, "ascii");
  return b;
}

function makeTarGz(entries: { name: string; type?: string; body?: string; link?: string; size?: number }[]): Buffer {
  const parts: Buffer[] = [];
  for (const e of entries) {
    const body = e.body ? Buffer.from(e.body, "utf8") : Buffer.alloc(0);
    parts.push(tarHeader(e.name, e.type ?? "0", e.size ?? body.length, e.link ?? ""));
    if (body.length) {
      parts.push(body);
      const pad = (512 - (body.length % 512)) % 512;
      if (pad) parts.push(Buffer.alloc(pad));
    }
  }
  parts.push(Buffer.alloc(512), Buffer.alloc(512)); // dos bloques finales
  return gzipSync(Buffer.concat(parts));
}

test("restaurar: el tar rechaza rutas absolutas, «..», dispositivos y tamaños desmedidos sin crear destino; los enlaces antiguos se omiten con aviso", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "kioku-tar-seguro-"));
  try {
    const cases: { label: string; entries: Parameters<typeof makeTarGz>[0]; pattern: RegExp; limits?: Record<string, number> }[] = [
      { label: "absoluta", entries: [{ name: "/tmp/evil.md", body: "x" }], pattern: /rutas absolutas/i },
      { label: "..", entries: [{ name: "v/../evil.md", body: "x" }], pattern: /rutas inseguras/i },
      { label: "dispositivo", entries: [{ name: "v/dev", type: "3" }], pattern: /dispositivos/i },
      { label: "entrada especial", entries: [{ name: "v/fifo", type: "6" }], pattern: /entradas especiales|tipo de entrada/i },
      { label: "dos raíces", entries: [{ name: "a/x.md", body: "x" }, { name: "b/y.md", body: "y" }], pattern: /única carpeta raíz/i },
      { label: "tamaño por entrada", entries: [{ name: "v/grande.bin", body: "x".repeat(500) }], pattern: /demasiado grande|tamaño máximo/i, limits: { maxEntryBytes: 100 } },
      { label: "total desmedido", entries: [{ name: "v/a.bin", body: "x".repeat(300) }, { name: "v/b.bin", body: "y".repeat(300) }], pattern: /tamaño máximo/i, limits: { maxTotalBytes: 500 } },
      { label: "demasiadas entradas", entries: [{ name: "v/a.md", body: "x" }, { name: "v/b.md", body: "y" }], pattern: /demasiados elementos/i, limits: { maxEntries: 1 } },
    ];
    for (const c of cases) {
      const archive = path.join(dir, `${c.label.replace(/[^a-z]/gi, "_")}.tar.gz`);
      writeFileSync(archive, makeTarGz(c.entries));
      const dest = path.join(dir, `destino-${c.label.replace(/[^a-z]/gi, "_")}`);
      await assert.rejects(() => restoreVault(archive, dest, c.limits ? { limits: c.limits } : {}), (e: unknown) => {
        assert.ok(e instanceof Error);
        assert.match(e.message, c.pattern, `${c.label}: ${e.message}`);
        return true;
      });
      assert.equal(existsSync(dest), false, `${c.label}: no se crea el destino`);
    }
    // Copia antigua con enlaces simbólicos y duros: se restaura el archivo normal y los enlaces se omiten con aviso.
    const oldLinks = path.join(dir, "antigua-con-enlaces.tar.gz");
    writeFileSync(oldLinks, makeTarGz([
      { name: "v/", type: "5" }, { name: "v/Notas/", type: "5" },
      { name: "v/Notas/A.md", body: "hola\n" },
      { name: "v/Enlace", type: "2", link: "/etc" },
      { name: "v/Enlace/x.md", body: "no debe salir" },
      { name: "v/Duro", type: "1", link: "v/Notas/A.md" },
    ]));
    const linkDest = path.join(dir, "antigua");
    const lr = await restoreVault(oldLinks, linkDest);
    assert.equal(lr.files, 1);
    assert.equal(readFileSync(path.join(linkDest, "Notas/A.md"), "utf8"), "hola\n");
    assert.equal(existsSync(path.join(linkDest, "Enlace")), false, "no se crea el enlace simbólico");
    assert.equal(existsSync(path.join(linkDest, "Duro")), false, "no se crea el enlace duro");
    assert.equal(existsSync(path.join(linkDest, "Enlace/x.md")), false, "no se escribe a través de un enlace");
    assert.equal(lr.skippedLinks.includes("Enlace"), true);
    assert.match(lr.warnings.join("\n"), /Enlace/);

    // Un tar válido sí se restaura y conserva el contenido.
    const good = path.join(dir, "bueno.tar.gz");
    writeFileSync(good, makeTarGz([{ name: "v/", type: "5" }, { name: "v/Notas/", type: "5" }, { name: "v/Notas/A.md", body: "hola\n" }]));
    const dest = path.join(dir, "bueno");
    const r = await restoreVault(good, dest);
    assert.equal(r.files, 1);
    assert.equal(readFileSync(path.join(dest, "Notas/A.md"), "utf8"), "hola\n");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

/* ───────── bóveda completa ───────── */

const ORIGINAL_DATE = "2026-12-23T10:00:00.000Z";

async function buildCompleteVault(root: string): Promise<{ notePath: string; taskPath: string }> {
  const j = await Kioku.open({ root, now: () => new Date(ORIGINAL_DATE) });
  try {
    await j.setTemplatesConfig({ enabled: true, folder: "Plantillas" });
    await j.createTemplate({ name: "Diario", body: "# {{title}}\n\n{{date}}\n" });
    await j.createTemplate({ name: "Reunión", body: "# {{title}}\n\nAsistentes:\n" });
    const att = await j.addAttachment(PNG, "Foto de la reunión ñ.png");
    assert.equal(att.path, "Adjuntos/Foto de la reunión ñ.png");
    const note = await j.createNote({
      title: "Cumpleaños 🎂", type: "note", folder: "Notas/Reunión ñ",
      body: `# Cumpleaños 🎂\n\nTexto con [foto](${att.path}) y enlace a [[Proyecto completo]].\n`,
    });
    assert.equal(note.path, "Notas/Reunión ñ/Cumpleaños 🎂.md");
    const capture = await j.capture("t Regar las plantas cada lunes");
    assert.equal(capture.kind, "task");
    const task = await j.createTask({ title: "Llamar a Ana", due: "2026-12-30", remind: "09:00" });
    await j.createProject("Proyecto completo");
    await j.calendar.create({ id: "cal-evento-1", title: "Cita médica", kind: "event", start: "2026-12-24T10:00", end: "2026-12-24T11:00" });
    j.memory.remember({ text: "Prefiere respuestas breves", section: "Sobre ti", essential: true });
    j.memory.remember({ text: "Tiene un perro llamado Otto", section: "Contexto" });
    const conv = new ConversationStore(j.vault);
    await conv.append("c-prueba-1", { role: "user", text: "Hola Kio", surface: "web", ts: ORIGINAL_DATE });
    await conv.append("c-prueba-1", { role: "assistant", text: "Hola, ¿en qué te ayudo?", surface: "web", ts: ORIGINAL_DATE });
    const routines = new RoutineStore(j.vault);
    await routines.create({ title: "Resumen diario", prompt: "Resume lo de hoy", schedule: { every: "day", time: "08:00" } }, "user", new Date(ORIGINAL_DATE));
    const trashNote = await j.createNote({ title: "Para borrar ñ", type: "note", body: "se va a la papelera con tilde\n" });
    await j.deleteNote(trashNote.path);
    return { notePath: note.path, taskPath: capture.path ?? task.path };
  } finally { j.close(); }
}

function fileSnapshot(root: string): Map<string, string> {
  const out = new Map<string, string>();
  const skip = (rel: string) => rel.startsWith(".kioku/index.db") || rel === ".kioku/memory.db" || rel.startsWith(".kioku/history/history.db") ||
    [".kioku/runtime.json", ".kioku/daemon.log", ".kioku/companion.log", ".kioku/update-check.json"].includes(rel) ||
    rel.startsWith(".kioku/format-backups/") || rel.startsWith(".kioku/hermes/cache") || rel.startsWith(".kioku/hermes/logs");
  const walk = (dir: string, rel: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name);
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(full, r);
      else if (e.isFile() && !skip(r)) out.set(r, sha256File(full));
    }
  };
  walk(root, "");
  return out;
}

const normalizeVolatileTimes = (v: unknown): unknown => {
  if (Array.isArray(v)) return v.map(normalizeVolatileTimes);
  if (v && typeof v === "object") {
    return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, val]) => {
      if ((k === "mtime" || k === "mtimeMs") && typeof val === "number") return [k, Math.floor(val)];
      if (typeof val === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d+Z$/.test(val)) return [k, val.replace(/\.\d+Z$/, "Z")];
      return [k, normalizeVolatileTimes(val)];
    }));
  }
  return v;
};

async function apiSnapshot(root: string, notePath: string): Promise<Record<string, unknown>> {
  const j = await Kioku.open({ root });
  const web = mkdtempSync(path.join(tmpdir(), "kioku-web-restore-"));
  writeFileSync(path.join(web, "index.html"), "<h1>hola</h1>");
  let srv: Awaited<ReturnType<typeof startServer>> | undefined;
  try {
    srv = await startServer(j, { port: 0, webDir: web, key: KEY });
    const get = async (p: string) => {
      const r = await fetch(srv!.url + p, { headers: { "x-kioku-key": KEY } });
      const text = await r.text();
      assert.equal(r.status, 200, `${p}: ${text}`);
      return JSON.parse(text) as unknown;
    };
    const cal = await get("/api/calendar?from=2026-12-20&to=2026-12-31") as { now?: string } & Record<string, unknown>;
    delete cal.now; // la hora actual del servidor cambia entre las dos llamadas
    const memories = await get("/api/assistant/memories?limit=100");
    assert.ok(Array.isArray((memories as { items?: unknown[] }).items) && (memories as { items: unknown[] }).items.length >= 2, "la memoria tiene los recuerdos de la bóveda completa");
    return {
      notes: await get("/api/notes"),
      today: await get("/api/today"),
      tasks: await get("/api/tasks?status=todo,doing"),
      projects: await get("/api/projects"),
      trash: await get("/api/trash"),
      templates: await get("/api/templates"),
      calendar: cal,
      memories,
      conversations: await get("/api/assistant/conversations"),
      routines: await get("/api/assistant/routines"),
      note: await get(`/api/note?path=${encodeURIComponent(notePath)}`),
    };
  } finally {
    if (srv) await srv.close();
    j.close();
    rmSync(web, { recursive: true, force: true });
  }
}

test("restaurar: bóveda completa (notas, adjuntos, repetición, calendario, memoria, conversaciones, rutinas, papelera, plantillas) → copia → borrar → restaurar → igual archivo a archivo y por la API", async () => {
  const v = tmpVault();
  const mach = machine();
  try {
    const paths = await buildCompleteVault(v.root);
    const apiBefore = await apiSnapshot(v.root, paths.notePath);
    // La API abre el servidor y crea skills originales; se actualiza la instantánea de archivos antes de la copia.
    const filesReady = fileSnapshot(v.root);

    const m = new BackupManager({ vaultRoot: v.root, prefsPath: path.join(mach.dir, "prefs.json") });
    const folder = path.join(mach.dir, "copias");
    await m.configure(folder);
    const actual = (await m.status()).backupFolder!;
    const backup = await m.runBackupNow();
    assert.equal(backup.entry.kind, "daily");
    assert.ok(backup.entry.notes >= 3);
    const archive = path.join(actual, backup.entry.name);

    // Vista previa sobre la bóveda actual: mismo contenido.
    const previewSame = await m.previewRestore(backup.entry.name) as { changes: { identical: boolean }; rePairNotice?: string };
    assert.equal(previewSame.changes.identical, true);
    assert.match(previewSame.rePairNotice ?? "", /volver a emparejar los móviles/i);

    // Preparar la restauración (copia previa de lo actual y extracción verificada a una carpeta nueva).
    await m.prepareRestore(backup.entry.name, true);
    // Borrar todo el contenido de la bóveda de prueba por completo (la carpeta sigue en su sitio).
    rmSync(v.root, { recursive: true, force: true });
    mkdirSync(v.root, { recursive: true });
    assert.deepEqual(readdirSync(v.root), []);

    // Arranque del daemon: activa la restauración preparada y conserva el aviso.
    const activated = await m.activatePendingOnDaemonStart();
    assert.ok(activated, "el arranque del daemon deja el aviso de restauración completada");
    assert.equal(existsSync(v.root), true, "la bóveda restaurada ocupa su sitio");
    assert.equal((await m.status()).restoreNotice?.completedAt, activated!.completedAt);

    const filesAfter = fileSnapshot(v.root);
    assert.deepEqual([...filesAfter.keys()].sort(), [...filesReady.keys()].sort(), "mismos archivos tras restaurar");
    for (const [rel, hash] of filesReady) assert.equal(filesAfter.get(rel), hash, `contenido idéntico: ${rel}`);
    // Notas clave, adjuntos, papelera y plantillas están físicamente, con tildes y emoji.
    assert.equal(existsSync(path.join(v.root, "Adjuntos/Foto de la reunión ñ.png")), true);
    assert.equal(existsSync(path.join(v.root, "Notas/Reunión ñ/Cumpleaños 🎂.md")), true);
    assert.ok(readdirSync(path.join(v.root, ".kioku/trash")).some((f) => f.includes("Para borrar ñ")));
    assert.equal(existsSync(path.join(v.root, "Plantillas/Reunión.md")), true);

    const apiAfter = await apiSnapshot(v.root, paths.notePath);
    assert.deepEqual(normalizeVolatileTimes(apiAfter), normalizeVolatileTimes(apiBefore), "la API devuelve lo mismo después de restaurar");
    assert.equal(existsSync(archive), true, "la copia original sigue en la carpeta");
  } finally { mach.cleanup(); v.cleanup(); }
});

test("restaurar: vista previa con cambios, copia previa verificada, nunca destruye lo actual y al reiniciar cambia a la carpeta nueva", async () => {
  const v = tmpVault({ "Notas/A.md": "# A\n\noriginal\n" });
  const mach = machine();
  const folder = path.join(mach.dir, "copias");
  try {
    const j = await Kioku.open({ root: v.root });
    const n = await j.createNote({ title: "Original", body: "contenido original\n" });
    j.close();
    const m = new BackupManager({ vaultRoot: v.root, prefsPath: path.join(mach.dir, "prefs.json") });
    await m.configure(folder);
    const actual = (await m.status()).backupFolder!;
    const backup = await m.runBackupNow();

    // Estado actual distinto: se modifica la nota y se añade otra.
    const j2 = await Kioku.open({ root: v.root });
    const cur = await j2.readNote(n.path);
    await j2.saveNote(n.path, cur.text + "\nlínea nueva\n", cur.hash);
    await j2.createNote({ title: "Solo actual", body: "no está en la copia\n" });
    j2.close();
    const beforeRestore = fileSnapshot(v.root);

    const preview = await m.previewRestore(backup.entry.name) as {
      changes: { notes: { added: number; removed: number; changed: number }; identical: boolean };
      samples: { changed: string[]; removed: string[] };
    };
    assert.equal(preview.changes.identical, false);
    assert.ok(preview.changes.notes.changed >= 1);
    assert.ok(preview.changes.notes.removed >= 1);
    assert.ok(preview.samples.changed.some((p) => p.includes("Original")));

    const prepared = await m.prepareRestore(backup.entry.name, true);
    assert.ok(prepared.preRestoreBackup, "hace copia verificada de lo que hay");
    assert.equal(prepared.preRestoreBackup!.kind, "pre-restore");
    assert.match(prepared.preRestoreBackup!.name, /^kioku-anterior-/);
    assert.equal(sha256File(path.join(actual, prepared.preRestoreBackup!.name)), prepared.preRestoreBackup!.sha256);
    assert.equal(existsSync(prepared.prepared.journalPath), true);
    assert.equal(existsSync(prepared.prepared.restoredDir), true);
    // La bóveda activa sigue intacta antes de reiniciar.
    assert.deepEqual(fileSnapshot(v.root), beforeRestore);

    // Un proceso cualquiera con el daemon vivo (o un runtime viejo sin respuesta) NO ejecuta el cambio de carpeta.
    writeFileSync(path.join(v.root, ".kioku", "runtime.json"), JSON.stringify({ pid: process.pid, port: 1, startedAt: new Date().toISOString() }));
    const beforeCli = fileSnapshot(v.root);
    const cli = await Kioku.open({ root: v.root });
    assert.match(cli.openWarnings.join(" "), /restauración pendiente/i);
    cli.close();
    assert.equal(existsSync(prepared.prepared.journalPath), true, "el diario lo activa solo el arranque del daemon");
    assert.deepEqual(fileSnapshot(v.root), beforeCli, "el proceso abierto no cambia nada de la bóveda");

    // Un runtime que no responde es viejo: el arranque del daemon completa el cambio.
    const notice = await m.activatePendingOnDaemonStart();
    assert.ok(notice, "aviso de restauración completada");
    assert.equal(notice!.previousDir, prepared.prepared.previousDir);
    assert.ok(notice!.previousBytes > 0);
    assert.match(notice!.howToRecover, /renombra esa carpeta|KIOKU_HOME/);
    assert.equal((await m.status()).restoreNotice?.previousDir, prepared.prepared.previousDir);
    const j3 = await Kioku.open({ root: v.root });
    try {
      assert.equal((await j3.readNote(n.path)).text.includes("línea nueva"), false, "vuelve el contenido de la copia");
      assert.equal(j3.index.getNote("Notas/Solo actual.md"), null, "la nota añadida después no está en la copia restaurada");
    } finally { j3.close(); }
    assert.equal(existsSync(prepared.prepared.journalPath), false, "diario consumido");
    assert.equal(existsSync(prepared.prepared.previousDir), true, "la bóveda anterior se conserva apartada");
    const oldFiles = fileSnapshot(prepared.prepared.previousDir);
    assert.ok(oldFiles.has("Notas/Solo actual.md"), "el estado actual anterior no se ha perdido");
    // Marcar como leído el aviso no borra la bóveda anterior.
    await m.dismissRestoreNotice();
    assert.equal((await m.status()).restoreNotice, null);
    assert.equal(existsSync(prepared.prepared.previousDir), true);
    // La copia previa a restaurar se puede restaurar y contiene el estado actual de antes.
    const tmpRestore = path.join(mach.dir, "comprobar-previa");
    await restoreVault(path.join(actual, prepared.preRestoreBackup!.name), tmpRestore);
    assert.equal(existsSync(path.join(tmpRestore, "Notas/Solo actual.md")), true);
  } finally { mach.cleanup(); v.cleanup(); }
});

test("restaurar: si se interrumpe el cambio de carpeta, al arrancar sigue la bóveda anterior intacta", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "kioku-switch-"));
  try {
    const root = path.join(dir, "boveda");
    const previousDir = path.join(dir, ".boveda.anterior-2026-12-23T10-00-00-000Z");
    const restoredDir = path.join(dir, ".boveda.restaurado-2026-12-23T10-00-00-000Z");
    mkdirSync(path.join(previousDir, "Notas"), { recursive: true });
    writeFileSync(path.join(previousDir, "Notas/Anterior.md"), "anterior\n");
    mkdirSync(path.join(restoredDir, "Notas"), { recursive: true });
    writeFileSync(path.join(restoredDir, "Notas/Nueva.md"), "nueva\n");
    // Interrupción justo después de apartar la bóveda anterior y antes de poner la nueva.
    writeFileSync(restoreJournalPath(root), JSON.stringify({
      version: 1, root, restoredDir, previousDir, backupName: "kioku-copia-2026-12-23T09-00-00-000Z.tar.gz",
      preRestoreBackupName: "kioku-anterior-2026-12-23T09-50-00-000Z.tar.gz",
      createdAt: "2026-12-23T10:00:00.000Z", phase: "old-moved",
    }));
    const res = await recoverPendingRestore(root);
    assert.equal(res.action, "rolled-back");
    assert.equal(readFileSync(path.join(root, "Notas/Anterior.md"), "utf8"), "anterior\n");
    assert.equal(existsSync(restoredDir), false, "se limpia la carpeta nueva a medias");
    assert.equal(existsSync(restoreJournalPath(root)), false);

    // Preparación completa pero interrumpida antes de renombrar: al arrancar se completa y la anterior queda apartada.
    const root2 = path.join(dir, "boveda2");
    const previous2 = path.join(dir, ".boveda2.anterior-2026-12-23T10-00-00-000Z");
    const restored2 = path.join(dir, ".boveda2.restaurado-2026-12-23T10-00-00-000Z");
    mkdirSync(path.join(root2, "Notas"), { recursive: true });
    writeFileSync(path.join(root2, "Notas/Vieja.md"), "vieja\n");
    mkdirSync(path.join(restored2, "Notas"), { recursive: true });
    writeFileSync(path.join(restored2, "Notas/Copia.md"), "copia\n");
    writeFileSync(restoreJournalPath(root2), JSON.stringify({
      version: 1, root: root2, restoredDir: restored2, previousDir: previous2, backupName: "kioku-copia-2026-12-23T09-00-00-000Z.tar.gz",
      preRestoreBackupName: "kioku-anterior-2026-12-23T09-50-00-000Z.tar.gz", createdAt: "2026-12-23T10:00:00.000Z", phase: "prepared",
    }));
    const res2 = await recoverPendingRestore(root2);
    assert.equal(res2.action, "switched");
    assert.equal(readFileSync(path.join(root2, "Notas/Copia.md"), "utf8"), "copia\n");
    assert.equal(readFileSync(path.join(previous2, "Notas/Vieja.md"), "utf8"), "vieja\n");
    assert.equal(existsSync(restoreJournalPath(root2)), false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("restaurar: exige confirmación, rechaza nombres raros y no restaura copias dañadas", async () => {
  const v = tmpVault({ "Notas/A.md": "# A\n" });
  const mach = machine();
  const folder = path.join(mach.dir, "copias");
  try {
    const j = await Kioku.open({ root: v.root });
    await j.createNote({ title: "N", body: "x\n" });
    j.close();
    const m = new BackupManager({ vaultRoot: v.root, prefsPath: path.join(mach.dir, "prefs.json") });
    await m.configure(folder);
    const actual = (await m.status()).backupFolder!;
    const b = await m.runBackupNow();
    await assert.rejects(() => m.prepareRestore(b.entry.name, false as unknown), (e: unknown) => e instanceof BackupError && e.status === 400);
    await assert.rejects(() => m.prepareRestore("../fuera", true), (e: unknown) => e instanceof BackupError && e.status === 400);
    await assert.rejects(() => m.previewRestore("no-existe.tar.gz"), (e: unknown) => e instanceof BackupError && e.status === 400);
    // Copia alterada: no pasa la comprobación de hash.
    writeFileSync(path.join(actual, b.entry.name), "corrupto");
    await assert.rejects(() => m.prepareRestore(b.entry.name, true), (e: unknown) => e instanceof BackupError && e.code === "verify" && /dañada/.test(e.message));
    assert.equal(existsSync(restoreJournalPath(v.root)), false);
  } finally { mach.cleanup(); v.cleanup(); }
});

test("restaurar: el historial de versiones de una nota sigue legible en la bóveda restaurada, copiado con Kioku abierto", async () => {
  const v = tmpVault();
  const mach = machine();
  const j = await Kioku.open({ root: v.root });
  try {
    await j.vault.write("Notas/Reunión ñ.md", "uno");
    await j.vault.write("Notas/Reunión ñ.md", "dos");
    await j.waitForHistory();
    const m = new BackupManager({ vaultRoot: v.root, prefsPath: path.join(mach.dir, "prefs.json") });
    await m.configure(path.join(mach.dir, "copias"));
    const b = await m.runBackupNow();
    const preview = await m.previewRestore(b.entry.name) as { changes: { identical: boolean } };
    assert.equal(preview.changes.identical, true, "sin cambios que anunciar");
    const out = path.join(mach.dir, "restaurada");
    await restoreVault(path.join((await m.status()).backupFolder!, b.entry.name), out);
    const r = await Kioku.open({ root: out });
    try {
      const list = await r.historyList("Notas/Reunión ñ.md");
      const texts = await Promise.all(list.map(async (x) => (await r.historyRead("Notas/Reunión ñ.md", x.id))?.text));
      assert.deepEqual(texts, ["dos", "uno"]);
    } finally { r.close(); }
  } finally { j.close(); mach.cleanup?.(); v.cleanup(); }
});
