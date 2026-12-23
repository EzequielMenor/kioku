// JARV-51 · Historial de versiones por nota (D-31). Todo con bóvedas temporales y reloj simulado; nunca datos reales.
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Kioku } from "../src/core/kioku.ts";
import { parseNote, setFrontmatter } from "../src/core/markdown.ts";
import { Vault, VaultError } from "../src/core/vault.ts";
import { tmpVault } from "./helpers.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function until(done: () => boolean | Promise<boolean>, what: string, ms = 8000): Promise<void> {
  const start = Date.now();
  while (!await done()) {
    if (Date.now() - start > ms) throw new Error(`Sin respuesta: ${what}`);
    await sleep(20);
  }
}

function walkFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walkFiles(full)); else out.push(full);
  }
  return out;
}

test("historial: guarda por versión, restaura la de ayer, deshace y detecta conflicto por hash", async () => {
  const { root, cleanup } = tmpVault();
  let now = new Date("2026-12-22T10:00:00.000Z");
  const j = await Kioku.open({ root, now: () => now });
  try {
    const n = await j.createNote({ title: "Diario", body: "Texto de ayer.\n" });
    const original = readFileSync(path.join(root, n.path), "utf8");
    const originalId = parseNote(original, n.path).frontmatter.id;
    now = new Date("2026-12-23T09:00:00.000Z");
    const cur = await j.readNote(n.path);
    const savedB = await j.saveNote(n.path, original.replace("Texto de ayer.", "Texto de hoy."), cur.hash);
    await j.waitForHistory();

    const list = await j.historyList(n.path);
    assert.equal(list.length, 2, "versión de ayer y de hoy");
    assert.ok(list[0]!.tsMs > list[1]!.tsMs, "más reciente primero");
    const yesterday = list.find((v) => v.id !== list[0]!.id)!;
    const read = await j.historyRead(n.path, yesterday.id);
    assert.equal(read?.text, original);
    assert.equal(read?.version.size, Buffer.byteLength(original));

    // Restaurar = escritura normal con hash actual: guarda el estado actual (versión previa) y conserva id.
    const restored = await j.restoreHistoryVersion(n.path, yesterday.id, savedB.hash);
    assert.equal(readFileSync(path.join(root, n.path), "utf8"), original);
    assert.equal(parseNote(readFileSync(path.join(root, n.path), "utf8"), n.path).frontmatter.id, originalId);
    assert.ok(restored.previousVersionId, "la versión de hoy queda guardada para Deshacer");
    await j.waitForHistory();
    const after = await j.historyList(n.path);
    const prevText = await j.historyRead(n.path, restored.previousVersionId!);
    assert.match(prevText!.text, /Texto de hoy/);

    // Deshacer con el hash devuelto por la restauración vuelve a hoy.
    const undone = await j.restoreHistoryVersion(n.path, restored.previousVersionId!, restored.hash);
    assert.equal(readFileSync(path.join(root, n.path), "utf8"), original.replace("Texto de ayer.", "Texto de hoy."));
    assert.ok(undone.hash);

    // Si la nota cambió mientras mirabas el historial, conflicto y no se escribe nada.
    writeFileSync(path.join(root, n.path), original.replace("Texto de ayer.", "Cambio externo."));
    await assert.rejects(j.restoreHistoryVersion(n.path, yesterday.id, undone.hash), (e: unknown) => e instanceof VaultError && e.code === "conflict");
    assert.match(readFileSync(path.join(root, n.path), "utf8"), /Cambio externo/);
  } finally { j.close(); cleanup(); }
});

test("historial: una tarea restaurada no crea repeticiones ni borra la siguiente existente", async () => {
  const { root, cleanup } = tmpVault();
  let now = new Date("2026-12-22T10:00:00.000Z");
  const j = await Kioku.open({ root, now: () => now });
  try {
    const task = await j.createNote({
      title: "Regar", type: "task", folder: "Tareas",
      fm: { status: "todo", due: "2026-12-22", repeat: "todos los días" }, body: "",
    });
    now = new Date("2026-12-23T00:01:00.000Z");
    const cur1 = await j.readNote(task.path);
    // Completar crea la siguiente repetición (comportamiento normal de las series).
    const done = await j.saveNote(task.path, setFrontmatter(cur1.text, { status: "done" }), cur1.hash);
    assert.ok(done.repeat?.next?.path, "la serie creó la siguiente");
    const nextPath = done.repeat!.next!.path;
    assert.equal(j.index.pathsByUid(parseNote(cur1.text, task.path).frontmatter.id as string).length, 1);
    await j.waitForHistory();
    const beforeRestore = await j.historyList(task.path);
    const todoVersion = beforeRestore.find((v) => v.hash !== done.hash && v.kind === "create");
    assert.ok(todoVersion, "está la versión de ayer en todo");
    const restored = await j.restoreHistoryVersion(task.path, todoVersion!.id, done.hash);
    assert.equal(restored.note.fm.status, "todo");
    assert.ok(existsSync(path.join(root, nextPath)), "restaurar no retira la siguiente repetición que ya existía");
    const repeatsDir = path.join(root, ".kioku", "repeats");
    const beforeCount = existsSync(repeatsDir) ? readdirSync(repeatsDir).length : 0;
    await j.waitForHistory();
    const newVersions = await j.historyList(task.path);
    assert.equal(newVersions.length, beforeRestore.length + 1, "restaurar no crea una repetición nueva");
    // El id de la tarea restaurada sigue siendo el mismo (no se duplica una tarea).
    const text = readFileSync(path.join(root, task.path), "utf8");
    assert.equal(parseNote(text, task.path).frontmatter.id, parseNote(cur1.text, task.path).frontmatter.id);
    assert.equal(existsSync(repeatsDir) ? readdirSync(repeatsDir).length : 0, beforeCount);
  } finally { j.close(); cleanup(); }
});

test("historial: cambios externos con el vigilante activo; primera edición y cambios con Kioku cerrado", async () => {
  const { root, cleanup } = tmpVault();
  let now = new Date("2026-12-23T10:00:00.000Z");
  const j = await Kioku.open({ root, now: () => now });
  try {
    const n = await j.createNote({ title: "Externa", body: "Uno\n" });
    await j.waitForHistory();
    j.watch({ catchUpMs: 20, sweepMs: 60_000 });
    await sleep(30);
    // Cambio externo de una nota que el historial ya conocía.
    writeFileSync(path.join(root, n.path), "Dos externo\n");
    await until(() => !!j.index.getNote(n.path)?.body.includes("Dos externo"), "índice al día");
    await j.waitForHistory();
    let texts = await Promise.all((await j.historyList(n.path)).map(async (v) => (await j.historyRead(n.path, v.id))!.text));
    assert.ok(texts.some((t) => t === "Uno\n") || texts.some((t) => t.includes("Uno")));
    assert.ok(texts.some((t) => t.includes("Dos externo")), "el texto nuevo queda como versión");

    // Nota nueva creada fuera con el vigilante activo: la primera edición posterior ya tiene la anterior.
    const nueva = "Notas/Nueva externa.md";
    mkdirSync(path.join(root, "Notas"), { recursive: true });
    writeFileSync(path.join(root, nueva), "---\ntype: note\n---\nPrimera\n");
    await until(() => !!j.index.getNote(nueva), "nota nueva indexada");
    await j.waitForHistory();
    const first = await j.historyList(nueva);
    assert.equal(first.length, 1, "el alta externa guarda su punto de partida");
    now = new Date("2026-12-23T10:05:00.000Z");
    writeFileSync(path.join(root, nueva), "---\ntype: note\n---\nSegunda\n");
    await until(() => !!j.index.getNote(nueva)?.body.includes("Segunda"), "nota nueva editada");
    await j.waitForHistory();
    const afterSecond = await j.historyList(nueva);
    const bodyOf = async (id: number) => (await j.historyRead(nueva, id))!.text;
    assert.ok((await Promise.all(afterSecond.map((v) => bodyOf(v.id)))).some((t) => t.includes("Primera")));
    // Renombrar fuera de Kioku una nota sin `id` conserva su historial por contenido.
    now = new Date("2026-12-23T10:08:00.000Z");
    renameSync(path.join(root, nueva), path.join(root, "Notas/Nueva movida.md"));
    await until(() => !!j.index.getNote("Notas/Nueva movida.md") && !j.index.getNote(nueva), "nota renombrada fuera indexada");
    await j.waitForHistory();
    const movedList = await j.historyList("Notas/Nueva movida.md");
    assert.ok(movedList.length >= 2, "el historial sigue a la nota renombrada fuera");
    assert.equal((await j.historyList(nueva)).length, 0);
    j.unwatch();
  } finally { j.close(); cleanup(); }

  // Cambio hecho con Kioku cerrado: si el índice anterior guardaba el texto, puede recuperarse; si no existía, no se inventa.
  const v2 = tmpVault({ "Notas/Cerrada.md": "---\ntype: note\n---\nAntes\n" });
  try {
    const t0 = new Date("2026-12-23T11:00:00.000Z");
    const a = await Kioku.open({ root: v2.root, now: () => t0 });
    await a.waitForHistory();
    assert.equal((await a.historyList("Notas/Cerrada.md")).length, 0, "abrir no siembra las notas nunca vistas");
    a.close();
    writeFileSync(path.join(v2.root, "Notas/Cerrada.md"), "---\ntype: note\n---\nDespués\n");
    const t1 = new Date("2026-12-23T12:00:00.000Z");
    const b = await Kioku.open({ root: v2.root, now: () => t1 });
    await b.waitForHistory();
    const list = await b.historyList("Notas/Cerrada.md");
    assert.equal(list.length, 2, "el índice anterior permitió recuperar el antes y el después");
    const texts = await Promise.all(list.map(async (v) => (await b.historyRead("Notas/Cerrada.md", v.id))!.text));
    assert.ok(texts.some((t) => t.includes("Antes")) && texts.some((t) => t.includes("Después")));
    b.close();
  } finally { v2.cleanup(); }
});

test("historial: mover, renombrar, borrar y restaurar conservan el linaje; misma ruta nueva no lo hereda", async () => {
  const { root, cleanup } = tmpVault();
  let now = new Date("2026-12-23T10:00:00.000Z");
  const j = await Kioku.open({ root, now: () => now });
  try {
    const n = await j.createNote({ title: "Original", body: "v1\n" });
    const cur1 = await j.readNote(n.path);
    await j.saveNote(n.path, cur1.text.replace("v1", "v2"), cur1.hash);
    await j.waitForHistory();
    const before = await j.historyList(n.path);
    assert.equal(before.length, 2);

    // Renombrar y mover conserva el historial.
    const cur2 = await j.readNote(n.path);
    const renamed = await j.renameNote(n.path, { title: "Renombrada", fileName: "Renombrada" }, cur2.hash);
    assert.equal(renamed.path, "Notas/Renombrada.md");
    await j.waitForHistory();
    assert.equal((await j.historyList(n.path)).length, 0, "la ruta vieja no lo hereda");
    const moved = await j.historyList(renamed.path);
    assert.ok(moved.length >= 2, "la ruta nueva conserva las versiones");
    const movedTexts = await Promise.all(moved.map(async (v) => (await j.historyRead(renamed.path, v.id))!.text));
    assert.ok(movedTexts.some((t) => t.includes("v1")) && movedTexts.some((t) => t.includes("v2")));

    // Borrar (a la papelera) oculta el historial y restaurar lo devuelve.
    await j.deleteNote(renamed.path);
    await j.waitForHistory();
    assert.equal((await j.historyList(renamed.path)).length, 0);
    await j.restoreNote(renamed.path);
    await j.waitForHistory();
    const restored = await j.historyList(renamed.path);
    assert.equal(restored.length, moved.length, "restaurar recupera el mismo historial");

    // Una nota nueva en la misma ruta no hereda el historial ajeno.
    await j.deleteNote(renamed.path);
    await j.waitForHistory();
    const nueva = await j.createNote({ title: "Renombrada", folder: "Notas", body: "nota nueva\n" });
    assert.equal(nueva.path, "Notas/Renombrada.md");
    await j.waitForHistory();
    const split = await j.historyList(nueva.path);
    assert.equal(split.length, 1, "solo la versión de la nota nueva");
    const splitText = (await j.historyRead(nueva.path, split[0]!.id))!.text;
    assert.match(splitText, /nota nueva/);
    assert.doesNotMatch(splitText, /v1|v2/);
  } finally { j.close(); cleanup(); }
});

test("historial: borrar definitivamente o vaciar la papelera borra también su historial y sus blobs", async () => {
  const { root, cleanup } = tmpVault();
  const j = await Kioku.open({ root });
  try {
    const a = await j.createNote({ title: "Uno", body: "contenido uno\n" });
    await j.saveNote(a.path, (await j.readNote(a.path)).text + "más\n", (await j.readNote(a.path)).hash);
    const b = await j.createNote({ title: "Dos", body: "contenido dos\n" });
    await j.waitForHistory();
    assert.ok((await j.historySettings()).versions >= 3);
    const trashA = await j.deleteNote(a.path);
    await j.waitForHistory();
    await j.purgeTrash(path.posix.basename(trashA));
    let settings = await j.historySettings();
    const oneBlobAlive = walkFiles(path.join(root, ".kioku", "history", "blobs")).length;
    assert.ok(oneBlobAlive >= 1, "queda el blob de la otra nota");
    // La otra nota conserva su historial.
    assert.ok((await j.historyList(b.path)).length >= 1);
    await j.deleteNote(b.path);
    await j.waitForHistory();
    await j.emptyTrash((await j.vault.listTrash()).map((e) => e.trashName));
    await j.waitForHistory();
    settings = await j.historySettings();
    assert.equal(settings.versions, 0);
    assert.equal(settings.notes, 0);
    assert.equal(walkFiles(path.join(root, ".kioku", "history", "blobs")).length, 0, "sin blobs huérfanos");
    assert.equal((await j.vault.listTrash()).length, 0);
  } finally { j.close(); cleanup(); }
});

test("historial: .kioku/ es prescindible; borrarlo no pierde datos de la bóveda", async () => {
  const { root, cleanup } = tmpVault();
  let now = new Date("2026-12-22T10:00:00.000Z");
  const j = await Kioku.open({ root, now: () => now });
  try {
    const n = await j.createNote({ title: "Importante", body: "mi texto\n" });
    now = new Date("2026-12-23T10:00:00.000Z");
    const cur = await j.readNote(n.path);
    await j.saveNote(n.path, cur.text + "segunda línea\n", cur.hash);
    await j.waitForHistory();
    j.close();
    rmSync(path.join(root, ".kioku"), { recursive: true, force: true });
    assert.match(readFileSync(path.join(root, n.path), "utf8"), /mi texto/);
    const again = await Kioku.open({ root });
    try {
      const read = await again.readNote(n.path);
      assert.match(read.text, /mi texto/);
      assert.match(read.text, /segunda línea/);
      assert.equal((await again.historyList(n.path)).length, 0);
    } finally { again.close(); }
  } finally { cleanup(); }
});

test("historial: compactación por tiempo, límite de espacio, compresión y sin duplicar blobs", async () => {
  const { root, cleanup } = tmpVault();
  let now = new Date("2026-12-23T10:05:00.000Z");
  const j = await Kioku.open({ root, now: () => now });
  try {
    const n = await j.createNote({ title: "Compacta", body: "A\n" });
    for (const [min, txt] of [[6, "B"], [7, "C"], [8, "D"]] as const) {
      now = new Date(Date.UTC(2026, 11, 23, 10, min));
      const cur = await j.readNote(n.path);
      await j.saveNote(n.path, cur.text.replace(/\n[A-Z]\n?$/, `\n${txt}\n`), cur.hash);
    }
    await j.waitForHistory();
    assert.equal((await j.historyList(n.path)).length, 4, "dentro de la última hora se conservan todas");
    // Pasadas dos horas: las versiones de la misma hora se compactan a una por hora.
    now = new Date("2026-12-23T12:10:00.000Z");
    const cur = await j.readNote(n.path);
    await j.saveNote(n.path, cur.text + "E\n", cur.hash);
    await j.waitForHistory();
    const compacted = await j.historyList(n.path);
    assert.equal(compacted.length, 2, "una por hora + la última");
    assert.match((await j.historyRead(n.path, compacted[0]!.id))!.text, /E/);
    // Compresión y deduplicación: el mismo texto dos veces comparte blob.
    await j.clearHistory();
    now = new Date("2026-12-23T13:00:00.000Z");
    const d = await j.createNote({ title: "Dedup", body: "repetido\n" });
    const c1 = await j.readNote(d.path);
    await j.saveNote(d.path, c1.text + "otra\n", c1.hash);
    const c2 = await j.readNote(d.path);
    await j.saveNote(d.path, c1.text, c2.hash);
    await j.waitForHistory();
    const blobs = walkFiles(path.join(root, ".kioku", "history", "blobs"));
    const hashes = new Set(blobs.map((f) => path.basename(f)));
    assert.equal(hashes.size, 2, "un blob por contenido distinto");
    // 5 MB: comprimido, recuperable y el guardado no falla.
    now = new Date("2026-12-23T13:10:00.000Z");
    const bigLine = "Esta es una línea de una nota enorme que se repite. ".repeat(20) + "\n";
    const big = await j.createNote({ title: "Enorme", body: bigLine.repeat(Math.ceil(5_000_000 / Buffer.byteLength(bigLine))) });
    await j.waitForHistory();
    const bigList = await j.historyList(big.path);
    assert.ok(bigList[0]!.size >= 5_000_000);
    const bigRead = await j.historyRead(big.path, bigList[0]!.id);
    assert.ok(Buffer.byteLength(bigRead!.text) >= 5_000_000);
    const afterBig = await j.historySettings();
    assert.ok(afterBig.usedBytes < 5_000_000, "el contenido grande se guarda comprimido");
    // Límite pequeño: nunca se supera lo configurado y se respeta la única versión reciente de otra nota si se puede.
    const lim = await j.setHistoryLimit(60_000);
    assert.ok(lim.usedBytes <= 60_000, `ocupa ${lim.usedBytes} y el límite es 60 000`);
  } finally { j.close(); cleanup(); }
});

test("historial: privacidad móvil por ruta actual y por ruta de la versión", async () => {
  const { root, cleanup } = tmpVault();
  const exclude = ["Privado/"];
  mkdirSync(path.join(root, ".kioku"), { recursive: true });
  writeFileSync(path.join(root, ".kioku", "mobile.json"), JSON.stringify({ exclude }));
  let now = new Date("2026-12-22T10:00:00.000Z");
  const j = await Kioku.open({ root, now: () => now });
  try {
    const n = await j.createNote({ title: "Móvil", body: "v1 visible\n" });
    // Mover a privado y escribir allí una versión privada.
    now = new Date("2026-12-22T11:00:00.000Z");
    let cur = await j.readNote(n.path);
    const toPrivate = await j.renameNote(n.path, { folder: "Privado" }, cur.hash);
    cur = await j.readNote(toPrivate.path);
    await j.saveNote(toPrivate.path, cur.text + "v2 privada\n", cur.hash);
    // Volver a carpeta visible y escribir otra versión.
    now = new Date("2026-12-22T12:00:00.000Z");
    cur = await j.readNote(toPrivate.path);
    const back = await j.renameNote(toPrivate.path, { folder: "Notas" }, cur.hash);
    cur = await j.readNote(back.path);
    await j.saveNote(back.path, cur.text + "v3 visible\n", cur.hash);
    await j.waitForHistory();
    const desktop = await j.historyList(back.path);
    assert.ok(desktop.length >= 3, "visible, privada y visible de nuevo");
    const privateVersion = desktop.find((v) => v.private)!;
    assert.ok(privateVersion, "la versión escrita en privado consta como privada");
    const mobile = await j.historyList(back.path, { mobile: true, exclude });
    assert.ok(!mobile.some((v) => v.id === privateVersion.id), "la versión escrita en privado nunca sale por el móvil");
    const mobileTexts = await Promise.all(mobile.map(async (v) => (await j.historyRead(back.path, v.id, { mobile: true, exclude }))?.text ?? ""));
    const privateText = (await j.historyRead(back.path, privateVersion.id))!.text;
    assert.ok(mobileTexts.some((t) => t.includes("v3 visible")));
    assert.ok(mobileTexts.every((t) => t !== privateText), "la versión privada no se sirve por el móvil");
    assert.equal(await j.historyRead(back.path, privateVersion.id, { mobile: true, exclude }), null);

    // Nota que hoy está en privado: ninguna versión antigua sale por el móvil, aunque se escribiera en Notas.
    cur = await j.readNote(back.path);
    const toPrivateAgain = await j.renameNote(back.path, { folder: "Privado" }, cur.hash);
    await j.waitForHistory();
    assert.equal((await j.historyList(toPrivateAgain.path, { mobile: true, exclude })).length, 0);
    for (const v of await j.historyList(toPrivateAgain.path)) {
      assert.equal(await j.historyRead(toPrivateAgain.path, v.id, { mobile: true, exclude }), null);
    }
    assert.ok((await j.historyList(toPrivateAgain.path)).length >= 3, "el escritorio sí las ve");
  } finally { j.close(); cleanup(); }
});

test("historial: el límite evita quitar la única versión reciente de otra nota y los archivos son privados", async () => {
  const { root, cleanup } = tmpVault();
  const j = await Kioku.open({ root });
  try {
    const a = await j.createNote({ title: "Grande A", body: "inicio\n" });
    for (let i = 0; i < 12; i++) {
      const cur = await j.readNote(a.path);
      await j.saveNote(a.path, `---\ntype: note\n---\n${randomBytes(9000).toString("base64")}\n`, cur.hash);
    }
    await j.waitForHistory();
    const versionsA = (await j.historyList(a.path)).length;
    assert.ok(versionsA >= 10);
    const b = await j.createNote({ title: "Pequeña B", body: "la reciente que importa\n" });
    await j.waitForHistory();
    const versionsB = await j.historyList(b.path);
    assert.equal(versionsB.length, 1);
    // Límite que obliga a podar A (muchas versiones) pero deja sitio a la única versión reciente de B.
    const lim = await j.setHistoryLimit(Math.max(80_000, 1));
    assert.ok(lim.usedBytes <= lim.limitBytes, `ocupa ${lim.usedBytes} de ${lim.limitBytes}`);
    const keepB = await j.historyList(b.path);
    assert.equal(keepB.length, 1, "no se quitó la única versión de B si se podía evitar");
    assert.equal((await j.historyRead(b.path, keepB[0]!.id))!.text, (await j.readNote(b.path)).text);
    assert.ok((await j.historyList(a.path)).length < versionsA, "A se podó antes que B");
    // Permisos: solo el usuario puede leer el historial.
    const historyDir = path.join(root, ".kioku", "history");
    assert.equal(statSync(historyDir).mode & 0o777, 0o700);
    assert.equal(statSync(path.join(historyDir, "history.db")).mode & 0o777, 0o600);
    for (const f of walkFiles(path.join(historyDir, "blobs"))) {
      assert.equal(statSync(f).mode & 0o777, 0o600, f);
      assert.equal(statSync(path.dirname(f)).mode & 0o777, 0o700, path.dirname(f));
    }
  } finally { j.close(); cleanup(); }
});

test("historial: 10 000 notas y el límite configurado se respeta (también en bytes reales del disco)", async () => {
  const { root, cleanup } = tmpVault();
  mkdirSync(path.join(root, "Notas"), { recursive: true });
  for (let i = 0; i < 10_000; i++) {
    writeFileSync(path.join(root, "Notas", `N${i}.md`), `---\nid: 01TEST${String(i).padStart(19, "0")}\ntype: note\n---\nnota ${i}\n`);
  }
  const j = await Kioku.open({ root });
  try {
    const limit = 2 * 1024 * 1024;
    await j.setHistoryLimit(limit);
    // Cada una de las 10 000 notas guarda una versión (el gancho real del historial, sin reescribir 10 000 ficheros).
    const seen: string[] = [];
    for (let i = 0; i < 10_000; i++) {
      const rel = `Notas/N${i}.md`;
      const text = readFileSync(path.join(root, rel), "utf8");
      j.history.onWrite(rel, null, text);
      seen.push(rel);
    }
    assert.equal(seen.length, 10_000);
    const settings = await j.historySettings();
    assert.ok(settings.notes > 0 && settings.versions > 0);
    assert.ok(settings.usedBytes <= limit, `historial ocupa ${settings.usedBytes}, límite ${limit}`);
    const historyDir = path.join(root, ".kioku", "history");
    const actual = walkFiles(historyDir).reduce((n, f) => n + statSync(f).size, 0);
    assert.ok(actual <= limit, `bytes reales ${actual}, límite ${limit}`);
    // La bóveda conserva las 10 000 notas intactas.
    assert.equal(j.vault.exists("Notas/N0.md"), true);
    assert.match(readFileSync(path.join(root, "Notas/N9999.md"), "utf8"), /nota 9999/);
  } finally { j.close(); cleanup(); }
});

test("historial: si no se puede abrir o falla, guardar una nota sigue funcionando igual", async () => {
  const broken = tmpVault({ ".kioku/history": "esto impide crear la carpeta del historial\n" });
  try {
    const j = await Kioku.open({ root: broken.root });
    try {
      const n = await j.createNote({ title: "Sin historial", body: "uno\n" });
      const cur = await j.readNote(n.path);
      await j.saveNote(n.path, cur.text + "dos\n", cur.hash);
      assert.match(readFileSync(path.join(broken.root, n.path), "utf8"), /dos/);
      assert.equal((await j.historyList(n.path)).length, 0);
      assert.equal((await j.historySettings()).enabled, false);
    } finally { j.close(); }
  } finally { broken.cleanup(); }

  const v = tmpVault();
  try {
    const vault = new Vault(v.root);
    vault.setHistory({
      onWrite() { throw new Error("disco lleno"); },
      onMove() { throw new Error("base bloqueada"); },
      onTrash() { throw new Error("permisos"); },
    });
    const a = await vault.write("Notas/A.md", "uno", null);
    await vault.write("Notas/A.md", "dos", a.hash);
    await vault.move("Notas/A.md", "Notas/B.md");
    await vault.trash("Notas/B.md");
    assert.equal(vault.exists("Notas/B.md"), false);
    assert.equal((await vault.listTrash()).length, 1);
  } finally { v.cleanup(); }
});

test("historial: la versión anterior a una edición conserva la fecha real del archivo (5 min, 2 h, 1 día, 40 días y varias ediciones)", async () => {
  const H = 3_600_000;
  const note = (id: string, b: string) => `---\nid: ${id}\ntype: note\ntitle: A\n---\n${b}`;
  const { root, cleanup } = tmpVault();
  let now = new Date("2026-12-20T10:00:00");
  const j = await Kioku.open({ root, now: () => now });
  try {
    mkdirSync(path.join(root, "Notas"), { recursive: true });
    const rel = "Notas/a.md";
    writeFileSync(path.join(root, rel), note("k1", "ORIGINAL"));
    const old = new Date("2026-11-01T09:00:00");
    utimesSync(path.join(root, rel), old, old);
    // Releer el índice para que la fila anterior conozca el mtime de noviembre y el texto exacto.
    await j.index.sync(j.vault);
    await j.saveNote(rel, note("k1", "ESTROPEADA"), (await j.vault.read(rel)).hash);
    const textOf = async (id: number) => (await j.historyRead(rel, id))!.text;
    const hasOriginal = async () => (await Promise.all((await j.historyList(rel)).map((v) => textOf(v.id)))).some((t) => t.endsWith("ORIGINAL"));
    for (const ms of [5 * 60_000, 2 * H, 26 * H, 40 * 24 * H]) {
      now = new Date(Date.parse("2026-12-20T10:00:00") + ms);
      assert.equal(await hasOriginal(), true, `la original sigue a los ${ms} ms`);
    }
    // Varias ediciones diarias: la de ayer sigue tras la compactación.
    const daily = tmpVault();
    try {
      let dnow = new Date("2026-12-20T10:00:00");
      const dj = await Kioku.open({ root: daily.root, now: () => dnow });
      try {
        mkdirSync(path.join(daily.root, "Notas"), { recursive: true });
        const p = "Notas/a.md";
        writeFileSync(path.join(daily.root, p), note("k1", "d0"));
        const dold = new Date("2026-11-01T09:00:00");
        utimesSync(path.join(daily.root, p), dold, dold);
        await dj.index.sync(dj.vault);
        for (let d = 1; d <= 5; d++) {
          dnow = new Date(Date.parse("2026-12-20T10:00:00") + d * 24 * H);
          await dj.saveNote(p, note("k1", `d${d}`), (await dj.vault.read(p)).hash);
        }
        dnow = new Date(Date.parse("2026-12-20T10:00:00") + 5 * 24 * H + 2 * H);
        const list = await dj.historyList(p);
        const bodies = await Promise.all(list.map(async (v) => (await dj.historyRead(p, v.id))!.text.split("\n").pop()));
        assert.ok(bodies.includes("d4"), `falta la de ayer: ${JSON.stringify(bodies)}`);
        assert.ok(bodies.includes("d0"), "la de antes de empezar el historial también sigue");
      } finally { dj.close(); }
    } finally { daily.cleanup(); }
  } finally { j.close(); cleanup(); }
});

test("historial: el cambio externo guarda el texto exacto anterior (CRLF, BOM, salto final) con Kioku abierto y cerrado", async () => {
  const cases = [
    "---\nid: k1\ntype: note\ntitle: A\n---\nORIGINAL\n",
    "sin-frontmatter\nlinea dos\n",
    "\uFEFF---\r\nid: k1\r\ntype: note\r\n---\r\nCRLF\r\n",
    "---\nid: k1\ntype: note\n---\nsin salto final",
  ];
  for (const [i, original] of cases.entries()) {
    const { root, cleanup } = tmpVault();
    try {
      const rel = "Notas/exacta.md";
      mkdirSync(path.join(root, "Notas"), { recursive: true });
      writeFileSync(path.join(root, rel), original);
      const old = new Date("2026-11-01T09:00:00");
      utimesSync(path.join(root, rel), old, old);
      let now = new Date("2026-12-20T10:00:00");
      const j = await Kioku.open({ root, now: () => now });
      j.close();
      // Edición con Kioku cerrado.
      writeFileSync(path.join(root, rel), `${original}EXTERNA\n`);
      const j2 = await Kioku.open({ root, now: () => now });
      const listClosed = await j2.historyList(rel);
      const oldVersion = listClosed.at(-1);
      assert.ok(oldVersion, `case ${i}: hay versión previa`);
      assert.equal((await j2.historyRead(rel, oldVersion!.id))!.text, original, `case ${i}: byte a byte con Kioku cerrado`);
      j2.close();

      // Edición con Kioku abierto y vigilante.
      now = new Date("2026-12-20T10:05:00");
      const j3 = await Kioku.open({ root, now: () => now });
      try {
        j3.watch({ catchUpMs: 20, sweepMs: 60_000 });
        await sleep(30);
        const beforeOpen = readFileSync(path.join(root, rel), "utf8");
        writeFileSync(path.join(root, rel), `${beforeOpen}ABIERTA\n`);
        await until(() => !!j3.index.getNote(rel)?.body.includes("ABIERTA"), "índice externo abierto");
        await j3.waitForHistory();
        const texts = await Promise.all((await j3.historyList(rel)).map(async (v) => (await j3.historyRead(rel, v.id))!.text));
        assert.ok(texts.includes(beforeOpen), `case ${i}: el antes exacto con Kioku abierto`);
        j3.unwatch();
      } finally { j3.close(); }
    } finally { cleanup(); }
  }

  // Si el texto guardado en el índice no coincide con su hash, no se registra un «antes» falso.
  const { root, cleanup } = tmpVault();
  try {
    mkdirSync(path.join(root, "Notas"), { recursive: true });
    const rel = "Notas/rota.md";
    writeFileSync(path.join(root, rel), "ORIGINAL\n");
    const j = await Kioku.open({ root });
    j.index.db.prepare("UPDATE notes SET raw=? WHERE path=?").run("OTRA COSA", rel);
    j.close();
    writeFileSync(path.join(root, rel), "EXTERNA\n");
    const j2 = await Kioku.open({ root });
    try {
      await j2.waitForHistory();
      const texts = await Promise.all((await j2.historyList(rel)).map(async (v) => (await j2.historyRead(rel, v.id))!.text));
      assert.ok(texts.every((t) => !t.includes("ORIGINAL")), "no se inventa un antes que no cuadra con el hash");
      assert.ok(texts.some((t) => t.includes("EXTERNA")));
    } finally { j2.close(); }
  } finally { cleanup(); }
});

test("historial: close() termina lo pendiente antes de cerrar (guardar y cerrar enseguida)", async () => {
  const { root, cleanup } = tmpVault();
  try {
    mkdirSync(path.join(root, "Notas"), { recursive: true });
    const rel = "Notas/cierre.md";
    writeFileSync(path.join(root, rel), "ORIGINAL\n");
    const old = new Date("2026-11-01T09:00:00");
    utimesSync(path.join(root, rel), old, old);
    const j = await Kioku.open({ root, now: () => new Date("2026-12-20T10:00:00") });
    await j.saveNote(rel, "DOS\n", (await j.vault.read(rel)).hash);
    j.close(); // sin waitForHistory: debe vaciar la cola antes de cerrar
    const j2 = await Kioku.open({ root, now: () => new Date("2026-12-20T10:00:00") });
    try {
      const list = await j2.historyList(rel);
      const texts = await Promise.all(list.map(async (v) => (await j2.historyRead(rel, v.id))!.text));
      assert.ok(texts.includes("DOS\n"));
      assert.ok(texts.includes("ORIGINAL\n"));
    } finally { j2.close(); }
  } finally { cleanup(); }
});

test("historial: restaurar una versión sin id mantiene siempre el id actual de la nota", async () => {
  const { root, cleanup } = tmpVault();
  const j = await Kioku.open({ root });
  try {
    mkdirSync(path.join(root, "Notas"), { recursive: true });
    const rel = "Notas/sin-id.md";
    writeFileSync(path.join(root, rel), "---\ntype: note\ntitle: A\n---\nSIN ID\n");
    await j.index.sync(j.vault);
    const cur = await j.readNote(rel);
    await j.saveNote(rel, "---\nid: k9\ntype: note\ntitle: A\n---\nCON ID\n", cur.hash);
    await j.waitForHistory();
    const old = (await j.historyList(rel)).at(-1)!;
    await j.restoreHistoryVersion(rel, old.id, (await j.vault.read(rel)).hash);
    const restored = readFileSync(path.join(root, rel), "utf8");
    assert.equal(parseNote(restored, rel).frontmatter.id, "k9");
    assert.match(restored, /SIN ID/);
    // Si la versión tenía otro id, también se conserva el actual.
    const withOther = "---\nid: otro\ntype: note\n---\nOTRO\n";
    await j.saveNote(rel, withOther, (await j.vault.read(rel)).hash);
    const currentK9 = "---\nid: k9\ntype: note\n---\nACTUAL\n";
    await j.saveNote(rel, currentK9, (await j.vault.read(rel)).hash);
    await j.waitForHistory();
    let versionOther;
    for (const v of await j.historyList(rel)) {
      if ((await j.historyRead(rel, v.id))?.text.includes("OTRO")) { versionOther = v; break; }
    }
    assert.ok(versionOther);
    await j.restoreHistoryVersion(rel, versionOther.id, (await j.vault.read(rel)).hash);
    const restoredOther = readFileSync(path.join(root, rel), "utf8");
    assert.equal(parseNote(restoredOther, rel).frontmatter.id, "k9");
    assert.match(restoredOther, /OTRO/);
    // Y si la nota actual no tiene id, restaurar una versión con id no lo añade.
    const noIdNow = "---\ntype: note\n---\nSIN ID ACTUAL\n";
    await j.saveNote(rel, noIdNow, (await j.vault.read(rel)).hash);
    await j.waitForHistory();
    let withIdVersion;
    for (const v of await j.historyList(rel)) {
      if ((await j.historyRead(rel, v.id))?.text.includes("id: k9")) { withIdVersion = v; break; }
    }
    assert.ok(withIdVersion);
    await j.restoreHistoryVersion(rel, withIdVersion.id, (await j.vault.read(rel)).hash);
    assert.equal(parseNote(readFileSync(path.join(root, rel), "utf8"), rel).frontmatter.id ?? null, null);
  } finally { j.close(); cleanup(); }
});

test("historial: base dañada se aparta una sola vez y se crea otra con aviso; permisos/bloqueo no se apartan y se reintentan", async () => {
  const { root, cleanup } = tmpVault();
  try {
    let now = new Date("2026-12-20T10:00:00");
    const j = await Kioku.open({ root, now: () => now });
    await j.createNote({ title: "Antes", body: "contenido\n" });
    await j.waitForHistory();
    j.close();
    const hist = path.join(root, ".kioku", "history");
    writeFileSync(path.join(hist, "history.db"), Buffer.alloc(8192, 7));
    const j2 = await Kioku.open({ root, now: () => now });
    try {
      const st = await j2.historySettings();
      assert.equal(st.enabled, true);
      assert.equal(st.versions, 0);
      assert.equal(st.restartedAt, now.toISOString());
      const corrupt = readdirSync(hist).filter((n) => n.includes("corrupto"));
      assert.deepEqual(corrupt, ["history.db.corrupto"]);
    } finally { j2.close(); }
    // Segunda vez: se sustituye la cuarentena, no se acumulan archivos.
    now = new Date("2026-12-21T10:00:00");
    writeFileSync(path.join(hist, "history.db"), Buffer.alloc(8192, 9));
    const j3 = await Kioku.open({ root, now: () => now });
    try {
      const st = await j3.historySettings();
      assert.equal(st.restartedAt, now.toISOString());
      assert.deepEqual(readdirSync(hist).filter((n) => n.includes("corrupto")), ["history.db.corrupto"]);
    } finally { j3.close(); }

    // Fallo no corrupto (la carpeta interna está ocupada por un archivo): no se aparta nada y se reintenta.
    const broken = tmpVault({ ".kioku/history": "estorbo temporal\n", "Notas/a.md": "UNO\n" });
    try {
      const b = await Kioku.open({ root: broken.root });
      try {
        const before = await b.historySettings();
        assert.equal(before.enabled, false);
        assert.equal(readdirSync(path.join(broken.root, ".kioku")).some((n) => n.includes("corrupto")), false);
        const cur = await b.readNote("Notas/a.md");
        await b.saveNote("Notas/a.md", "DOS\n", cur.hash);
        rmSync(path.join(broken.root, ".kioku", "history"), { force: true });
        await until(async () => (await b.historySettings()).enabled, "reintento de apertura", 3000);
        await b.waitForHistory();
        const texts = await Promise.all((await b.historyList("Notas/a.md")).map(async (v) => (await b.historyRead("Notas/a.md", v.id))!.text));
        assert.ok(texts.includes("DOS\n"));
        assert.equal(readdirSync(path.join(broken.root, ".kioku", "history")).some((n) => n.includes("corrupto")), false);
      } finally { b.close(); }
    } finally { broken.cleanup(); }
  } finally { cleanup(); }
});

test("historial: listar una nota compacta solo su linaje; el resto se compacta en segundo plano por tandas", async () => {
  const { root, cleanup } = tmpVault();
  let now = new Date("2026-12-23T10:00:00");
  const j = await Kioku.open({ root, now: () => now });
  try {
    mkdirSync(path.join(root, "Notas"), { recursive: true });
    const mk = async (name: string) => {
      const rel = `Notas/${name}.md`;
      writeFileSync(path.join(root, rel), "0\n");
      await j.index.sync(j.vault);
      for (let i = 1; i <= 4; i++) {
        now = new Date(Date.parse("2026-12-23T10:00:00") + i * 4000);
        const cur = await j.readNote(rel);
        await j.saveNote(rel, `${cur.text}${i}\n`, cur.hash);
      }
      return rel;
    };
    const a = await mk("A");
    const b = await mk("B");
    await j.waitForHistory();
    const initial = (await j.historySettings()).versions;
    assert.ok(initial >= 8);
    now = new Date("2026-12-23T12:00:00");
    const t0 = performance.now();
    await j.historyList(a);
    const elapsed = performance.now() - t0;
    assert.ok(elapsed < 50, `listar una nota tardó ${elapsed.toFixed(1)} ms`);
    const afterA = (await j.historySettings()).versions;
    assert.ok(afterA < initial, "A se compactó");
    // B sigue con sus versiones sin compactar hasta que le toca en segundo plano.
    const countFor = (rel: string): number => {
      const db = (j.history as unknown as { db: { prepare: (sql: string) => { get: (...args: unknown[]) => unknown } } }).db;
      return Number((db.prepare("SELECT count(*) AS n FROM versions v JOIN notes n ON n.lineage=v.lineage WHERE n.path=?").get(rel) as { n: number }).n);
    };
    const versionsB = countFor(b);
    assert.ok(versionsB >= 4, `B aún no se compactó: ${versionsB}`);
    await sleep(250);
    await j.waitForHistory();
    const versionsB2 = countFor(b);
    assert.ok(versionsB2 < versionsB, "el resto se compacta en segundo plano");
  } finally { j.close(); cleanup(); }
});

test("historial: autoguardado: últimos 5 minutos intactos y después una por minuto dentro de la hora", async () => {
  const { root, cleanup } = tmpVault();
  let now = new Date("2026-12-23T09:10:00");
  const j = await Kioku.open({ root, now: () => now });
  try {
    const rel = "Notas/auto.md";
    const n = await j.createNote({ title: "auto", body: "0\n" });
    assert.equal(n.path, rel);
    for (let s = 10; s <= 50; s += 10) {
      now = new Date(`2026-12-23T09:10:${String(s).padStart(2, "0")}`);
      const cur = await j.readNote(rel);
      await j.saveNote(rel, `${cur.text}1\n`, cur.hash);
    }
    for (const t of ["09:56:00", "09:57:00", "09:58:00", "09:59:00"]) {
      now = new Date(`2026-12-23T${t}`);
      const cur = await j.readNote(rel);
      await j.saveNote(rel, `${cur.text}2\n`, cur.hash);
    }
    now = new Date("2026-12-23T10:00:00");
    const list = await j.historyList(rel);
    assert.equal(list.length, 5, "una de la hora vieja (por minuto) + las 4 de los últimos 5 minutos");
  } finally { j.close(); cleanup(); }
});

test("historial: una reducción grande conserva 30 días la versión anterior aunque caiga en el mismo tramo", async () => {
  const { root, cleanup } = tmpVault();
  let now = new Date("2026-12-23T10:00:00");
  const j = await Kioku.open({ root, now: () => now });
  try {
    mkdirSync(path.join(root, "Notas"), { recursive: true });
    const rel = "Notas/vaciada.md";
    const big = "x".repeat(400) + "\n";
    writeFileSync(path.join(root, rel), big);
    await j.index.sync(j.vault);
    now = new Date("2026-12-23T10:05:00");
    const cur = await j.readNote(rel);
    await j.saveNote(rel, cur.text + "x\n", cur.hash); // anterior grande distinta
    await j.waitForHistory();
    now = new Date("2026-12-23T10:10:00");
    const cur2 = await j.readNote(rel);
    await j.saveNote(rel, "corto\n", cur2.hash); // reducción grande
    await j.waitForHistory();
    now = new Date("2026-12-23T12:00:00"); // mismo tramo por hora que la anterior
    let texts = await Promise.all((await j.historyList(rel)).map(async (v) => (await j.historyRead(rel, v.id))!.text));
    assert.ok(texts.some((t) => t.includes("x".repeat(400))), "la anterior a vaciar se conserva");
    now = new Date("2027-01-23T12:00:00"); // más de 30 días después de la reducción
    await j.waitForHistory();
    texts = await Promise.all((await j.historyList(rel)).map(async (v) => (await j.historyRead(rel, v.id))!.text));
    assert.ok(texts.some((t) => t.includes("corto")), "la versión actual sigue");
    assert.ok(!texts.some((t) => t.includes("x".repeat(400))), "pasados 30 días ya no está protegida");
  } finally { j.close(); cleanup(); }
});

test("historial: vaciar papelera solo borra los ids vistos y no borra adjuntos de una nota que sigue en ella", async () => {
  const { root, cleanup } = tmpVault();
  const j = await Kioku.open({ root });
  try {
    mkdirSync(path.join(root, "Adjuntos"), { recursive: true });
    writeFileSync(path.join(root, "Adjuntos/foto.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]));
    // A se borra mientras nadie más menciona la foto: el adjunto va con ella a la papelera.
    const a = await j.createNote({ title: "A", folder: "Notas", body: "![f](Adjuntos/foto.png)\n" });
    await j.waitForHistory();
    const trashA = path.posix.basename(await j.deleteNote(a.path));
    await j.waitForHistory();
    assert.equal((await j.vault.listTrashedAttachments()).some((e) => e.path === "Adjuntos/foto.png"), true);
    // B se borra después y menciona la foto en su texto (sin moverla otra vez).
    const b = await j.createNote({ title: "B", folder: "Notas", body: "![f](Adjuntos/foto.png)\n" });
    await j.waitForHistory();
    const trashB = path.posix.basename(await j.deleteNote(b.path));
    await j.waitForHistory();
    const seen = (await j.vault.listTrash()).map((e) => e.trashName);
    assert.ok(seen.includes(trashA) && seen.includes(trashB));
    // Llega una nota nueva después de abrir la lista: no está en lo visto.
    const c = await j.createNote({ title: "C tarde", folder: "Notas", body: "tarde\n" });
    const trashC = path.posix.basename(await j.deleteNote(c.path));
    await j.waitForHistory();
    await j.emptyTrash([trashA]);
    assert.equal((await j.vault.listTrash()).some((e) => e.trashName === trashC), true, "la entrada nueva no se borró");
    assert.equal((await j.vault.listTrash()).some((e) => e.trashName === trashB), true, "la entrada no vista no se borró");
    // Al borrar A seguía B en la papelera mencionando la foto: el adjunto no se borra.
    assert.ok((await j.vault.listTrashedAttachments()).some((e) => e.path === "Adjuntos/foto.png"), "el adjunto de una entrada que sigue en la papelera se conserva");
    await j.emptyTrash([trashB]);
    assert.equal((await j.vault.listTrash()).some((e) => e.trashName === trashC), true, "C sigue tras vaciar lo otro");
    await j.restoreNote(c.path);
    await j.waitForHistory();
    assert.equal((await j.historyList(c.path)).length >= 1, true, "el historial de C sigue");
  } finally { j.close(); cleanup(); }
});

test("historial: un cambio externo masivo no bloquea el proceso y conserva los dos textos", async () => {
  const { root, cleanup } = tmpVault();
  const j = await Kioku.open({ root });
  try {
    const n = 1500;
    j.history.onExternal(Array.from({ length: n }, (_, i) => ({ kind: "updated" as const, path: `Notas/m${i}.md`, before: `antes ${i}`, after: `después ${i}`, beforeMtimeMs: Date.now() - 60_000 })));
    let last = performance.now(), gap = 0, on = true;
    const tick = () => { const t = performance.now(); gap = Math.max(gap, t - last); last = t; if (on) setImmediate(tick); };
    setImmediate(tick);
    await j.waitForHistory();
    on = false;
    assert.ok(gap < 250, `hueco máximo ${Math.round(gap)} ms`);
    assert.equal((await j.historySettings()).versions, n * 2);
  } finally { j.close(); cleanup(); }
});

test("historial: al llegar al límite deja margen y borra también los archivos, incluso tras un corte a medias", async () => {
  const { root, cleanup } = tmpVault();
  let j = await Kioku.open({ root });
  try {
    const limit = 400 * 1024;
    await j.setHistoryLimit(limit);
    for (let i = 0; i < 60; i++) await j.vault.write(`Notas/g${i % 12}.md`, randomBytes(8 * 1024).toString("hex"));
    const st = await j.historySettings();
    assert.ok(st.versions > 0 && st.usedBytes <= limit, `ocupa ${st.usedBytes}`);
    const blobs = path.join(root, ".kioku/history/blobs");
    const onDisk = () => walkFiles(blobs).length;
    assert.ok(onDisk() <= st.versions, "no quedan archivos sin versión");
    // Corte a mitad: la versión ya no está, pero su archivo y su fila sí.
    j.close();
    const db = new DatabaseSync(path.join(root, ".kioku/history/history.db"));
    const before = onDisk();
    db.exec("DELETE FROM versions WHERE seq = (SELECT min(seq) FROM versions)");
    db.close();
    j = await Kioku.open({ root });
    await j.waitForHistory();
    await until(() => onDisk() === before - 1, "limpieza de lo que dejó el corte");
  } finally { j.close(); cleanup(); }
});

test("historial: sobrescribir una nota que el índice dejó de ver conserva sus versiones", async () => {
  const { root, cleanup } = tmpVault();
  const j = await Kioku.open({ root });
  try {
    await j.vault.write("Plantillas/P.md", "uno");
    await j.vault.write("Plantillas/P.md", "dos");
    j.history.onExternal([{ kind: "removed", path: "Plantillas/P.md", before: null, after: null, beforeMtimeMs: null }]);
    await j.vault.write("Plantillas/P.md", "tres");
    assert.equal((await j.historyList("Plantillas/P.md")).length, 3);
  } finally { j.close(); cleanup(); }
});
