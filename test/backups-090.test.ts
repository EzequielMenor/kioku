// Prueba real de 0.9.0: se genera una bóveda ejecutando el código de la etiqueta v0.9.0 (worktree temporal en $TMPDIR)
// y se abre con el código actual; debe migrar el formato sin perder datos (D-33).
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
import { Kioku } from "../src/core/kioku.ts";
import { sha256File } from "../src/core/tar-safe.ts";
import { readVaultFormat } from "../src/core/format.ts";

const REPO = path.resolve(import.meta.dirname, "..");

function snapshot(root: string, skip: (rel: string) => boolean): Map<string, string> {
  const out = new Map<string, string>();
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

test("migración: abrir una bóveda real de 0.9.0 en la candidata migra el formato sin pérdidas", { timeout: 120_000 }, async () => {
  const base = mkdtempSync(path.join(tmpdir(), "kioku-090-"));
  const tree = path.join(base, "v090");
  const root = path.join(base, "boveda");
  let worktree = false;
  try {
    const tag = spawnSync("git", ["-C", REPO, "rev-parse", "--verify", "v0.9.0"], { encoding: "utf8" });
    if (tag.status !== 0) throw new Error("No se encontró la etiqueta v0.9.0 en este repositorio: no se puede generar la bóveda real de 0.9.0.");
    const add = spawnSync("git", ["-C", REPO, "worktree", "add", "--detach", tree, "v0.9.0"], { encoding: "utf8" });
    assert.equal(add.status, 0, `git worktree add falló: ${add.stderr}`);
    worktree = true;
    symlinkSync(path.join(REPO, "node_modules"), path.join(tree, "node_modules"), "dir");

    const gen = path.join(base, "gen-090.mjs");
    writeFileSync(gen, `
import path from "node:path";
import { pathToFileURL } from "node:url";
const tree = process.env.KIOKU_090_TREE;
const root = process.env.KIOKU_090_ROOT;
const { Kioku } = await import(pathToFileURL(path.join(tree, "src/core/kioku.ts")).href);
const { ConversationStore } = await import(pathToFileURL(path.join(tree, "src/assistant/conversations.ts")).href);
const { RoutineStore } = await import(pathToFileURL(path.join(tree, "src/assistant/routines.ts")).href);
const j = await Kioku.open({ root });
try {
  await j.createNote({ title: "Nota de 0.9", type: "note", body: "Contenido escrito por la versión 0.9.0\\n" });
  await j.createTask({ title: "Tarea de 0.9", due: "2026-12-30" });
  await j.createProject("Proyecto de 0.9");
  await j.calendar.create({ id: "cal-090-0001", title: "Cita de 0.9", kind: "event", start: "2026-12-24T10:00", end: "2026-12-24T11:00" });
  j.memory.remember({ text: "Prefiere respuestas breves", section: "Sobre ti", essential: true });
  const conv = new ConversationStore(j.vault);
  await conv.append("c-090", { role: "user", text: "Hola desde 0.9", surface: "web", ts: "2026-12-18T10:00:00.000Z" });
  await conv.append("c-090", { role: "assistant", text: "Respuesta de 0.9", surface: "web", ts: "2026-12-18T10:00:01.000Z" });
  const routines = new RoutineStore(j.vault);
  await routines.create({ title: "Rutina de 0.9", prompt: "Resumen antiguo", schedule: { every: "day", time: "08:00" } }, "user", new Date("2026-12-18T10:00:00.000Z"));
  const trash = await j.createNote({ title: "Para la papelera", type: "note", body: "borrada en 0.9\\n" });
  await j.deleteNote(trash.path);
} finally {
  j.close();
}
`, "utf8");
    const run = spawnSync(process.execPath, ["--no-warnings", gen], {
      encoding: "utf8",
      env: { ...process.env, KIOKU_090_TREE: tree, KIOKU_090_ROOT: root },
      timeout: 60_000,
    });
    assert.equal(run.status, 0, `el código de 0.9.0 no pudo crear la bóveda: ${run.stderr || run.stdout}`);
    assert.equal(existsSync(path.join(root, ".kioku/format.json")), false, "0.9.0 no tenía format.json");
    assert.equal(existsSync(path.join(root, "Notas/Nota de 0.9.md")), true);

    const beforeFmt = await readVaultFormat(root);
    assert.equal(beforeFmt.exists, false);
    // Todo lo que no sea el índice derivado, memory.db (que puede migrar su esquema interno) ni metadatos de formato (ni el historial, nuevo desde la 0.14.0) debe quedar igual.
    const skip = (rel: string) => rel.startsWith(".kioku/index.db") || rel === ".kioku/format.json" || rel === ".kioku/memory.db" || rel.startsWith(".kioku/memory.db-") || rel.startsWith(".kioku/history/") || rel === ".kioku/README.txt"; // el README lo reescribe cada versión

    const before = snapshot(root, skip);

    const j = await Kioku.open({ root });
    try {
      const afterFmt = await readVaultFormat(root);
      assert.equal(afterFmt.format.version, 1);
      assert.deepEqual(afterFmt.format.migrations, ["001-formato-inicial"]);
      // Notas, tareas, proyecto, calendario, conversaciones, rutinas, papelera y log: byte a byte iguales que en 0.9.0.
      const after = snapshot(root, skip);
      assert.deepEqual([...after.keys()].sort(), [...before.keys()].sort());
      for (const [rel, hash] of before) assert.equal(after.get(rel), hash, `sin pérdidas en ${rel}`);
      // La API del código actual lo lee todo.
      const notes = j.index.listNotes();
      assert.ok(notes.some((n) => n.path === "Notas/Nota de 0.9.md"));
      assert.match((await j.readNote("Notas/Nota de 0.9.md")).text, /versión 0\.9\.0/);
      assert.ok(notes.some((n) => n.type === "task" && n.title === "Tarea de 0.9"));
      assert.ok(notes.some((n) => n.type === "project" && n.title === "Proyecto de 0.9"));
      assert.ok(notes.some((n) => n.type === "block" && n.title === "Cita de 0.9"));
      const memories = j.memory.list().items;
      assert.ok(memories.some((m) => m.text === "Prefiere respuestas breves" && m.essential));
      const routines = JSON.parse(readFileSync(path.join(root, ".kioku/routines.json"), "utf8")) as { routines: { title: string }[] };
      assert.ok(routines.routines.some((r) => r.title === "Rutina de 0.9"));
      const conv = JSON.parse(readFileSync(path.join(root, ".kioku/conversations/c-090.json"), "utf8")) as { messages: { text: string }[] };
      assert.deepEqual(conv.messages.map((m) => m.text), ["Hola desde 0.9", "Respuesta de 0.9"]);
      const trash = await j.listTrash();
      assert.ok(trash.some((t) => t.path === "Notas/Para la papelera.md"));
      // El archivo de formato es legible y la segunda apertura no vuelve a migrar.
      const formatRaw = readFileSync(path.join(root, ".kioku/format.json"), "utf8");
      const j2 = await Kioku.open({ root });
      j2.close();
      assert.equal(readFileSync(path.join(root, ".kioku/format.json"), "utf8"), formatRaw);
    } finally { j.close(); }
  } finally {
    if (worktree) {
      try { unlinkSync(path.join(tree, "node_modules")); } catch { /* puede no existir */ }
      const rm = spawnSync("git", ["-C", REPO, "worktree", "remove", "--force", tree], { encoding: "utf8" });
      if (rm.status !== 0) spawnSync("git", ["-C", REPO, "worktree", "prune"], { encoding: "utf8" });
    }
    rmSync(base, { recursive: true, force: true });
  }
});
