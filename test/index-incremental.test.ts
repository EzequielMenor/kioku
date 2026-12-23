// JARV-22: el índice incremental (por rutas y con el vigilante) tiene que acabar igual que uno reconstruido desde cero.
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, renameSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { Index } from "../src/core/index.ts";
import { Kioku } from "../src/core/kioku.ts";
import { hashText, Vault } from "../src/core/vault.ts";
import { tmpVault } from "./helpers.ts";

/** Todo lo derivado de las notas, ordenado: dos índices con el mismo volcado responden lo mismo. */
function dump(index: Index) {
  const all = (sql: string) => (index.db.prepare(sql).all() as Record<string, unknown>[]).map((r) => JSON.stringify(r)).sort();
  return {
    notes: all("SELECT path,uid,type,title,mtime,size,hash,body,fm_json,fm_error,tags_json FROM notes"),
    links: all("SELECT src,dst_raw,dst_key,dst_path,anchor,alias,embed FROM links"),
    names: all("SELECT key,path,rank FROM names"),
    tags: all("SELECT path,tag FROM tags"),
    tasks: all("SELECT path,status,project_key,project_path,due,priority,done_at,focus FROM tasks"),
    text: all("SELECT n.path, f.title, f.body, f.tags FROM notes_fts f LEFT JOIN notes n ON n.rid = f.rowid"),
  };
}

async function sameAsRebuild(index: Index, root: string, why = ""): Promise<void> {
  const fresh = new Index(":memory:");
  await fresh.sync(new Vault(root));
  assert.deepEqual(dump(index), dump(fresh), why);
  fresh.close();
}

function disk(root: string) {
  const full = (rel: string) => path.join(root, rel);
  return {
    write(rel: string, text: string) { mkdirSync(path.dirname(full(rel)), { recursive: true }); writeFileSync(full(rel), text); },
    move(from: string, to: string) { mkdirSync(path.dirname(full(to)), { recursive: true }); renameSync(full(from), full(to)); },
    remove(rel: string) { rmSync(full(rel), { recursive: true, force: true }); },
  };
}

const FILES = {
  "Proyectos/Kioku.md": "---\ntype: project\n---\n# Kioku\n",
  "Notas/Uno.md": "Enlaza [[Dos]], [[Kioku]] y [[Falta]]. #tema\n",
  "Notas/Dos.md": "Vuelve a [[Uno]] y a [[#aquí]].\n",
  "Archivo/Dos.md": "La otra «Dos», más lejos.\n",
  "Tareas/T.md": '---\ntype: task\nproject: "[[Kioku]]"\n---\n',
};

async function indexed(files: Record<string, string> = FILES) {
  const tmp = tmpVault(files);
  const vault = new Vault(tmp.root);
  const index = new Index(":memory:");
  await index.sync(vault);
  return { ...tmp, vault, index, disk: disk(tmp.root) };
}

test("por rutas: editar, crear, borrar y renombrar acaban igual que reconstruir", async () => {
  const t = await indexed();
  try {
    t.disk.write("Notas/Uno.md", "Ahora solo [[Tres]].\n");
    assert.deepEqual(await t.index.syncPaths(t.vault, ["Notas/Uno.md"]), { added: 0, updated: 1, removed: 0 });
    await sameAsRebuild(t.index, t.root, "editar");
    t.disk.write("Notas/Tres.md", "nueva\n");
    assert.deepEqual(await t.index.syncPaths(t.vault, ["Notas/Tres.md"]), { added: 1, updated: 0, removed: 0 });
    await sameAsRebuild(t.index, t.root, "un enlace roto pasa a resolver");
    t.disk.remove("Notas/Dos.md");
    assert.deepEqual(await t.index.syncPaths(t.vault, ["Notas/Dos.md"]), { added: 0, updated: 0, removed: 1 });
    await sameAsRebuild(t.index, t.root, "borrar deja paso a la otra nota con el mismo nombre");
    t.disk.move("Proyectos/Kioku.md", "Proyectos/Kioku 2.md");
    await t.index.syncPaths(t.vault, ["Proyectos/Kioku.md", "Proyectos/Kioku 2.md"]);
    assert.equal(t.index.tasks()[0].projectPath, null);
    await sameAsRebuild(t.index, t.root, "renombrar el proyecto de una tarea");
  } finally { t.cleanup(); }
});

test("por rutas: alias, título y tipo recalculan los enlaces y tareas de otras notas", async () => {
  const t = await indexed();
  try {
    for (const [rel, text] of [
      ["Notas/Tres.md", "---\naliases: [Falta]\n---\n"],
      ["Notas/Tres.md", "---\ntitle: Kioku\n---\n"],
      ["Proyectos/Kioku.md", "---\ntype: note\n---\n"],
      ["Proyectos/Kioku.md", "---\ntype: project\n---\n"],
      ["Notas/Tres.md", "sin nada\n"],
    ] as const) {
      t.disk.write(rel, text);
      await t.index.syncPaths(t.vault, [rel]);
      await sameAsRebuild(t.index, t.root, text);
    }
  } finally { t.cleanup(); }
});

test("por rutas: carpetas renombradas, traídas de fuera o borradas (el aviso solo nombra la carpeta)", async () => {
  const t = await indexed();
  try {
    t.disk.move("Notas", "Apuntes");
    assert.deepEqual(await t.index.syncPaths(t.vault, ["Notas", "Apuntes"]), { added: 2, updated: 0, removed: 2 });
    await sameAsRebuild(t.index, t.root, "renombrar carpeta");
    t.disk.remove("Apuntes");
    await t.index.syncPaths(t.vault, ["Apuntes"]);
    await sameAsRebuild(t.index, t.root, "borrar carpeta");
    t.disk.move("Tareas", ".oculta");
    await t.index.syncPaths(t.vault, ["Tareas", ".oculta"]);
    await sameAsRebuild(t.index, t.root, "mover a una carpeta oculta");
    assert.equal(t.index.count(), 2);
  } finally { t.cleanup(); }
});

test("por rutas: cambiar solo las mayúsculas no deja la nota dos veces", async () => {
  const t = await indexed();
  try {
    t.disk.move("Notas/Uno.md", "Notas/uno.md");
    await t.index.syncPaths(t.vault, ["Notas/Uno.md"]); // basta con el aviso del nombre antiguo
    await sameAsRebuild(t.index, t.root, "fichero");
    t.disk.move("Notas", "notas");
    await t.index.syncPaths(t.vault, ["Notas"]);
    await sameAsRebuild(t.index, t.root, "carpeta");
    t.disk.move("notas/uno.md", "notas/UNO.md");
    await t.index.sync(t.vault); // el repaso completo también
    await sameAsRebuild(t.index, t.root, "repaso");
  } finally { t.cleanup(); }
});

test("por rutas: un aviso de un contenido ya indexado no vuelve a analizar la nota", async () => {
  const t = await indexed();
  try {
    let parsed = 0;
    const upsert = t.index.upsertNote.bind(t.index);
    t.index.upsertNote = (...a) => { parsed++; return upsert(...a); };
    assert.deepEqual(await t.index.syncPaths(t.vault, ["Notas/Uno.md", "Notas", "Notas/no-existe.tmp"]), { added: 0, updated: 0, removed: 0 });
    utimesSync(path.join(t.root, "Notas/Uno.md"), new Date(0), new Date(0));
    assert.deepEqual(await t.index.syncPaths(t.vault, ["Notas/Uno.md"]), { added: 0, updated: 1, removed: 0 }, "solo cambia la fecha");
    assert.equal(parsed, 0);
    await sameAsRebuild(t.index, t.root);
  } finally { t.cleanup(); }
});

test("por rutas: cientos de cambios aleatorios dan el mismo estado que reconstruir", async () => {
  const t = await indexed({});
  let seed = 22;
  const int = (n: number) => { seed = (seed * 48271) % 2147483647; return seed % n; };
  const pick = <T>(list: T[]) => list[int(list.length)]!;
  const names = ["Alfa", "beta", "Gamma", "Delta"], folders = ["", "uno/", "dos/", "dos/tres/"];
  const files = new Set<string>();
  const text = () => {
    const fm = [pick(["type: note", "type: project", `type: task\nproject: "[[${pick(names)}]]"`])];
    if (int(4) === 0) fm.push(`aliases: [${pick(names)}]`);
    if (int(5) === 0) fm.push(`title: ${pick(names)}`);
    return `---\n${fm.join("\n")}\n---\n[[${pick(names)}]] [[${pick(folders)}${pick(names)}]] #${pick(names)}\n`;
  };
  try {
    for (let step = 0; step < 150; step++) {
      const events: string[] = [];
      for (let i = 1 + int(3); i > 0; i--) {
        const rel = `${pick(folders)}${pick(names)}.md`, op = int(8);
        if (op === 0 && files.has(rel)) { t.disk.remove(rel); files.delete(rel); events.push(rel); }
        else if (op === 1 && files.size) {
          const from = pick([...files]);
          if (from.toLowerCase() === rel.toLowerCase()) continue;
          t.disk.move(from, rel); files.delete(from); files.add(rel); events.push(from, rel);
        } else if (op === 2) {
          const from = pick(["uno", "dos"]), to = `${from}-movida`;
          if (![...files].some((f) => f.startsWith(`${from}/`))) continue;
          t.disk.move(from, to);
          await t.index.syncPaths(t.vault, [...events, from, to]);
          await sameAsRebuild(t.index, t.root, `paso ${step}: ${from} → ${to}`);
          t.disk.move(to, from);
          events.push(from, to);
        } else { t.disk.write(rel, text()); files.add(rel); events.push(rel); }
      }
      await t.index.syncPaths(t.vault, events);
      await sameAsRebuild(t.index, t.root, `paso ${step}: ${events.join(", ")}`);
    }
  } finally { t.cleanup(); }
});

test("los errores de lectura se avisan y no se llevan la versión que había", { skip: process.getuid?.() === 0 }, async () => {
  const t = await indexed();
  const full = path.join(t.root, "Notas/Uno.md");
  try {
    const failed: string[] = [];
    t.index.onError = (rel) => failed.push(rel);
    t.disk.write("Notas/Uno.md", "nuevo texto que aún no se puede leer\n");
    t.disk.write("Notas/Tres.md", "esta sí\n");
    chmodSync(full, 0o000);
    await t.index.syncPaths(t.vault, ["Notas/Uno.md", "Notas/Tres.md"]);
    assert.deepEqual(failed, ["Notas/Uno.md"]);
    assert.ok(t.index.getNote("Notas/Uno.md"), "se conserva");
    assert.ok(t.index.getNote("Notas/Tres.md"), "las demás se indexan");
    await t.index.sync(t.vault);
    assert.deepEqual(failed, ["Notas/Uno.md", "Notas/Uno.md"], "el repaso completo también avisa");
    chmodSync(full, 0o644);
    await t.index.sync(t.vault);
    await sameAsRebuild(t.index, t.root, "cuando se puede leer, el repaso la recoge");
  } finally { chmodSync(full, 0o644); t.cleanup(); }
});

/* ---------------- Kioku: escrituras propias y vigilante ---------------- */

async function opened(files: Record<string, string> = FILES) {
  const tmp = tmpVault(files);
  const j = await Kioku.open({ root: tmp.root });
  return { ...tmp, j, disk: disk(tmp.root), close() { j.close(); tmp.cleanup(); } };
}

async function until(done: () => boolean, what: string): Promise<void> {
  const end = Date.now() + 20_000; // macOS entrega tarde los avisos de disco con el equipo muy cargado
  while (!done()) {
    if (Date.now() > end) assert.fail(`No llegó al índice: ${what}`);
    await sleep(10);
  }
}

const has = (j: Kioku, rel: string, text: string) => () => j.index.getNote(rel)?.hash === hashText(text);
/** Lo bastante para que los avisos de escrituras anteriores se hayan atendido. */
const settle = () => sleep(600);

test("las operaciones de Kioku dejan el índice como una reconstrucción", async () => {
  const t = await opened();
  try {
    const { j } = t;
    await j.createNote({ title: "Falta", body: "[[Uno]]" });
    await sameAsRebuild(j.index, t.root, "crear");
    const uno = await j.readNote("Notas/Uno.md");
    await j.renameNote("Notas/Uno.md", { title: "Primera" }, uno.hash);
    await sameAsRebuild(j.index, t.root, "renombrar");
    await j.deleteNote("Notas/Dos.md");
    await sameAsRebuild(j.index, t.root, "borrar");
    await j.restoreNote("Notas/Dos.md");
    await sameAsRebuild(j.index, t.root, "restaurar");
    await j.restoreSnapshot([{ path: "Proyectos/Kioku.md", text: null }, { path: "Notas/Kioku.md", text: "---\ntype: project\n---\n" }]);
    await sameAsRebuild(j.index, t.root, "deshacer");
    const capture = await j.capture("idea suelta");
    await j.convertCapture(capture.path, "task", { title: "Hecha tarea" });
    await sameAsRebuild(j.index, t.root, "convertir captura");
  } finally { t.close(); }
});

test("guardar analiza la nota una sola vez y no repasa la bóveda", async () => {
  const t = await opened();
  try {
    const { j } = t;
    let parsed = 0, sweeps = 0, external = 0;
    const upsert = j.index.upsertNote.bind(j.index), sync = j.index.sync.bind(j.index);
    j.watch({ catchUpMs: 60_000 });
    await settle();
    j.index.upsertNote = (...a) => { parsed++; return upsert(...a); };
    j.index.sync = (...a) => { sweeps++; return sync(...a); };
    j.bus.on("change", (c) => { if (c.kind === "external") external++; });
    const cur = await j.readNote("Notas/Uno.md");
    await j.saveNote("Notas/Uno.md", `${cur.text}más\n`, cur.hash);
    await settle();
    assert.deepEqual({ parsed, sweeps, external }, { parsed: 1, sweeps: 0, external: 0 });
  } finally { t.close(); }
});

test("vigilante: una escritura externa justo después de una propia no se pierde", async () => {
  const t = await opened();
  try {
    const { j } = t;
    j.watch({ catchUpMs: 60_000 });
    const cur = await j.readNote("Notas/Uno.md");
    await j.saveNote("Notas/Uno.md", "desde Kioku\n", cur.hash);
    t.disk.write("Notas/Uno.md", "desde Obsidian\n");
    await until(has(j, "Notas/Uno.md", "desde Obsidian\n"), "externa tras propia");
    await settle();
    await sameAsRebuild(j.index, t.root);
  } finally { t.close(); }
});

test("vigilante: ráfagas, renombrados, borrados y carpetas acaban en el índice sin repasos", async () => {
  const t = await opened();
  try {
    const { j } = t;
    let sweeps = 0;
    j.watch({ catchUpMs: 60_000 });
    await settle();
    const sync = j.index.sync.bind(j.index);
    j.index.sync = (...a) => { sweeps++; return sync(...a); };
    for (let i = 0; i < 80; i++) t.disk.write(`Notas/Ráfaga ${i}.md`, `[[Ráfaga ${i + 1}]]\n`);
    await until(() => j.index.count() === 85, "ráfaga");
    t.disk.move("Notas/Uno.md", "Notas/Primera.md");
    t.disk.remove("Notas/Dos.md");
    await until(() => !!j.index.getNote("Notas/Primera.md") && !j.index.getNote("Notas/Uno.md") && !j.index.getNote("Notas/Dos.md"), "renombrar y borrar");
    t.disk.move("Notas", "Apuntes");
    await until(() => !!j.index.getNote("Apuntes/Primera.md") && !j.index.getNote("Notas/Primera.md"), "carpeta renombrada");
    t.disk.remove("Apuntes");
    await until(() => j.index.count() === 3, "carpeta borrada");
    await settle();
    await sameAsRebuild(j.index, t.root);
    assert.equal(sweeps, 0);
  } finally { t.close(); }
});

test("vigilante: cambios reales al azar (también carpetas y mayúsculas) acaban como una reconstrucción, sin repasos", async () => {
  const t = await opened({});
  let seed = Number(process.env.KIOKU_FUZZ_SEED ?? 7);
  const int = (n: number) => { seed = (seed * 48271) % 2147483647; return seed % n; };
  const pick = <T>(list: T[]) => list[int(list.length)]!;
  const names = ["Alfa", "beta", "Gamma", "Delta"], folders = ["", "uno/", "dos/", "dos/tres/"];
  const files = new Set<string>();
  const taken = (rel: string) => [...files].some((f) => f.toLowerCase() === rel.toLowerCase());
  try {
    const { j } = t;
    j.watch({ catchUpMs: 600_000, sweepMs: 600_000 });
    await settle();
    let sweeps = 0;
    const sync = j.index.sync.bind(j.index);
    j.index.sync = (...a) => { sweeps++; return sync(...a); };
    for (let round = 0; round < Number(process.env.KIOKU_FUZZ_ROUNDS ?? 6); round++) {
      const log: string[] = [];
      for (let i = 0; i < 12; i++) {
        const rel = `${pick(folders)}${pick(names)}.md`, op = int(10);
        if (op === 0 && files.has(rel)) { t.disk.remove(rel); files.delete(rel); log.push(`borrar ${rel}`); }
        else if (op === 1 && files.size) {
          const from = pick([...files]);
          if (taken(rel)) continue;
          t.disk.move(from, rel); files.delete(from); files.add(rel); log.push(`${from} → ${rel}`);
        } else if (op === 2 && files.size) {
          const from = pick([...files]), to = from.replace(/[^/]+$/, (n) => (n === n.toLowerCase() ? n.toUpperCase().replace(/MD$/, "md") : n.toLowerCase()));
          t.disk.move(from, to); files.delete(from); files.add(to); log.push(`${from} → ${to}`);
        } else if (op === 3) {
          const from = pick(["uno", "dos"]), to = from === "uno" ? "Uno-b" : "Dos-b";
          if (![...files].some((f) => f.startsWith(`${from}/`))) continue;
          t.disk.move(from, to); t.disk.move(to, from); log.push(`ida y vuelta de ${from}`);
        } else if (!taken(rel) || files.has(rel)) {
          t.disk.write(rel, `---\ntype: ${pick(["note", "project"])}\n---\n[[${pick(names)}]] ${round}-${i}\n`);
          files.add(rel); log.push(`escribir ${rel}`);
        }
        if (int(3) === 0) await sleep(int(200));
      }
      const fresh = new Index(":memory:");
      await fresh.sync(new Vault(t.root));
      const expected = JSON.stringify(dump(fresh));
      fresh.close();
      const end = Date.now() + 5000;
      while (JSON.stringify(dump(j.index)) !== expected && Date.now() < end) await sleep(50);
      await sameAsRebuild(j.index, t.root, `ronda ${round}: ${log.join("; ")}`);
    }
    assert.equal(sweeps, 0);
  } finally { t.close(); }
});

test("vigilante: avisos continuos no aplazan el índice sin fin", async () => {
  const t = await opened();
  try {
    const { j } = t;
    j.watch({ catchUpMs: 60_000 });
    let found = false;
    for (let i = 0; i < 80 && !found; i++) {
      j.noticed(`Notas/otra ${i}.tmp`);
      // El aviso se da a mano: aquí se mide la espera de Kioku, no lo que tarda macOS en avisar.
      if (i === 0) { t.disk.write("Notas/Uno.md", "cambiada\n"); j.noticed("Notas/Uno.md"); }
      await sleep(50);
      found = has(j, "Notas/Uno.md", "cambiada\n")();
    }
    assert.ok(found);
  } finally { t.close(); }
});

test("vigilante: un aviso sin ruta repasa toda la bóveda", async () => {
  const t = await opened();
  try {
    const { j } = t;
    t.disk.write("Notas/Nueva.md", "sin aviso\n"); // antes de vigilar: ningún evento la nombra
    await settle();
    j.watch({ catchUpMs: 60_000 });
    j.noticed(null);
    await until(has(j, "Notas/Nueva.md", "sin aviso\n"), "aviso sin ruta");
  } finally { t.close(); }
});

test("vigilante: el repaso periódico y el del arranque recogen lo que no llegó como aviso", async () => {
  const t = await opened();
  try {
    const { j } = t;
    j.index.syncPaths = async () => ({ added: 0, updated: 0, removed: 0 }); // avisos perdidos
    t.disk.write("Notas/Antes.md", "entre abrir y vigilar\n");
    j.watch({ catchUpMs: 20, sweepMs: 100 });
    await until(has(j, "Notas/Antes.md", "entre abrir y vigilar\n"), "repaso de arranque");
    t.disk.write("Notas/Después.md", "perdida\n");
    await until(has(j, "Notas/Después.md", "perdida\n"), "repaso periódico");
  } finally { t.close(); }
});

test("vigilante: un repaso sin cambios no escribe en la base; abrir y reconstruir sí recalculan los enlaces", async () => {
  const t = await opened();
  try {
    const { j } = t;
    const written = () => (j.index.db.prepare("SELECT total_changes() c").get() as { c: number }).c;
    let sweeps = 0;
    const sync = j.index.sync.bind(j.index);
    j.index.sync = async (...a) => { const r = await sync(...a); sweeps++; return r; };
    const before = written();
    j.watch({ catchUpMs: 20, sweepMs: 100 }); // repaso de arranque del vigilante y periódicos
    await until(() => sweeps >= 3, "tres repasos");
    j.noticed(null);
    await settle();
    assert.equal(written() - before, 0);
    j.unwatch();
    j.index.db.exec("UPDATE links SET dst_path = NULL"); // un índice que quedó mal
    await j.index.sync(j.vault); // el de abrir y reconstruir
    await sameAsRebuild(j.index, t.root);
  } finally { t.close(); }
});

test("vigilante: un fallo al indexar se avisa y se reintenta", async () => {
  const t = await opened();
  try {
    const { j } = t;
    const failed: unknown[] = [];
    j.index.onError = (_rel, e) => failed.push(e);
    const syncPaths = j.index.syncPaths.bind(j.index);
    let broken = true;
    j.index.syncPaths = (...a) => { if (broken) { broken = false; return Promise.reject(new Error("disco lleno")); } return syncPaths(...a); };
    j.watch({ catchUpMs: 60_000 });
    t.disk.write("Notas/Uno.md", "tras el fallo\n");
    j.noticed("Notas/Uno.md"); // macOS puede perder el aviso de un vigilante recién abierto; aquí se prueba el reintento
    await until(has(j, "Notas/Uno.md", "tras el fallo\n"), "reintento");
    assert.equal(failed.length, 1);
  } finally { t.close(); }
});
