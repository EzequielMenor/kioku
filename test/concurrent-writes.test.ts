// Dos escrituras a la vez nunca se pisan: o conviven las dos, o la segunda se entera del conflicto.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { Kioku } from "../src/core/kioku.ts";
import { Vault, VaultError } from "../src/core/vault.ts";
import { AssistantTools } from "../src/assistant/tools.ts";
import { SessionRegistry } from "../src/assistant/session.ts";
import { UndoStore } from "../src/assistant/undo.ts";
import { tmpVault } from "./helpers.ts";

const N = 10;
const range = [...Array(N).keys()];

async function withKioku(fn: (j: Kioku, root: string) => Promise<void>): Promise<void> {
  const { root, cleanup } = tmpVault();
  const j = await Kioku.open({ root });
  try { await fn(j, root); } finally { j.close(); cleanup(); }
}

const codes = (rs: PromiseSettledResult<unknown>[]) =>
  rs.flatMap((r) => (r.status === "rejected" ? [r.reason instanceof VaultError ? r.reason.code : String(r.reason)] : []));

/** Ocupa el turno de escritura un rato antes de ejecutar `fn`, como una escritura ya en marcha. */
const slowly = (j: Kioku, fn: () => Promise<unknown>) =>
  j.vault.exclusive(async () => { await new Promise((r) => setTimeout(r, 40)); await fn(); });

/** Contenido de todas las notas de una carpeta, junto. */
const folderText = (root: string, dir: string) =>
  readdirSync(path.join(root, dir)).map((f) => readFileSync(path.join(root, dir, f), "utf8")).join("\n");

test("concurrencia: crear a la vez notas con el mismo título las conserva todas", async () => {
  await withKioku(async (j, root) => {
    const notes = await Promise.all(range.map((i) => j.createNote({ title: "Duplicada", body: `contenido-${i}.\n` })));
    assert.equal(new Set(notes.map((n) => n.path)).size, N);
    const all = folderText(root, "Notas");
    for (const i of range) assert.ok(all.includes(`contenido-${i}.`), `falta contenido-${i}`);
    for (const [i, n] of notes.entries()) assert.match(j.index.getNote(n.path)!.body, new RegExp(`contenido-${i}\\.`));
  });
});

test("concurrencia: capturas y tareas iguales a la vez crean una nota cada una", async () => {
  await withKioku(async (j) => {
    const caps = await Promise.all(range.map(() => j.capture("Comprar pan")));
    const tasks = await Promise.all(range.map(() => j.createTask({ title: "Llamar" })));
    assert.equal(new Set(caps.map((c) => c.path)).size, N);
    assert.equal(new Set(tasks.map((t) => t.path)).size, N);
  });
});

test("concurrencia: al guardar con el mismo hash gana uno y los demás reciben conflicto", async () => {
  await withKioku(async (j) => {
    const n = await j.createNote({ title: "Editada", body: "base\n" });
    const { hash } = await j.readNote(n.path);
    const rs = await Promise.allSettled(range.map((i) => j.saveNote(n.path, `versión ${i}\n`, hash)));
    const won = rs.flatMap((r, i) => (r.status === "fulfilled" ? [i] : []));
    assert.equal(won.length, 1);
    assert.deepEqual(codes(rs), Array(N - 1).fill("conflict"));
    assert.equal((await j.readNote(n.path)).text, `versión ${won[0]}\n`);
  });
});

test("concurrencia: propiedades distintas de la misma nota se guardan todas, en disco y en el índice", async () => {
  await withKioku(async (j) => {
    const n = await j.createNote({ title: "Props" });
    await Promise.all(range.map((i) => j.setProps(n.path, { [`p${i}`]: i })));
    const { text, note } = await j.readNote(n.path);
    for (const i of range) {
      assert.match(text, new RegExp(`^p${i}: ${i}$`, "m"));
      assert.equal(note!.fm[`p${i}`], i);
    }
  });
});

test("concurrencia: las decisiones y la bitácora de un proyecto no se pierden", async () => {
  await withKioku(async (j) => {
    const p = await j.createProject("Obra");
    await Promise.all(range.flatMap((i) => [j.addDecision(p.path, `decisión-${i}.`), j.addCheckpoint(p.path, `avance-${i}.`)]));
    const { text } = await j.readNote(p.path);
    for (const i of range) { assert.ok(text.includes(`decisión-${i}.`)); assert.ok(text.includes(`avance-${i}.`)); }
  });
});

test("concurrencia: una vista y una propiedad de la misma base se guardan las dos", async () => {
  await withKioku(async (j) => {
    const db = await j.createDatabase({ name: "Lista" });
    const view = { name: "Otra", kind: "table" as const, columns: ["title"], filter: [], sort: [], group: null };
    await Promise.all([j.saveView(db.path, view), j.setProps(db.path, { nota: "x" }), j.updateDatabaseMeta(db.path, { icon: "📚" })]);
    const { fm } = j.index.getNote(db.path)!;
    assert.equal(fm.nota, "x");
    assert.equal(fm.icon, "📚");
    assert.equal((fm.views as unknown[]).length, 2);
  });
});

test("concurrencia: convertir a la vez dos capturas al mismo título conserva las dos; la misma, solo una vez", async () => {
  await withKioku(async (j, root) => {
    const a = await j.capture("texto uno"), b = await j.capture("texto dos");
    const [x, y] = await Promise.all([a, b].map((c) => j.convertCapture(c.path, "note", { title: "Ordenada" })));
    assert.notEqual(x.path, y.path);
    const all = folderText(root, "Notas");
    assert.ok(all.includes("texto uno") && all.includes("texto dos"));

    const c = await j.capture("texto tres");
    const rs = await Promise.allSettled([1, 2].map(() => j.convertCapture(c.path, "task")));
    assert.deepEqual(codes(rs), ["invalid"]);
  });
});

test("concurrencia: mover dos notas al mismo destino no pisa ninguna", async () => {
  const { root, cleanup } = tmpVault({ "a.md": "A", "b.md": "B" });
  try {
    const v = new Vault(root);
    assert.deepEqual(codes(await Promise.allSettled([v.move("a.md", "z.md"), v.move("b.md", "z.md")])), ["exists"]);
    assert.deepEqual(readdirSync(root).filter((f) => f.endsWith(".md")).map((f) => readFileSync(path.join(root, f), "utf8")).sort(), ["A", "B"]);
  } finally { cleanup(); }
});

test("concurrencia: renombrar mientras se edita no pierde la edición ni el enlace", async () => {
  await withKioku(async (j) => {
    const n = await j.createNote({ title: "Vieja", body: "x\n" });
    const ref = await j.createNote({ title: "Ref", body: "ver [[Vieja]]\n" });
    const { hash } = await j.readNote(n.path);
    const [r] = await Promise.all([j.renameNote(n.path, { title: "Nueva" }, hash), j.setProps(ref.path, { estado: "ok" })]);
    const { text } = await j.readNote(ref.path);
    assert.match(text, /\[\[Nueva\]\]/);
    assert.match(text, /^estado: ok$/m);
    assert.ok(j.vault.exists(r.path));
  });
});

test("concurrencia: repetir a la vez un alta con el mismo id (evento, área, diario) no la duplica", async () => {
  await withKioku(async (j, root) => {
    const ev = { id: "evento-0001", title: "Médico", kind: "event" as const, start: "2026-12-20T10:00", end: "2026-12-20T11:00" };
    const area = { id: "area-00001", title: "Salud", color: "#112233" };
    const evs = await Promise.all([1, 2, 3].map(() => j.calendar.create(ev)));
    const areas = await Promise.all([1, 2, 3].map(() => j.areas.create(area)));
    const days = await Promise.all([1, 2, 3].map(() => j.journal("2026-12-20")));
    for (const rows of [evs, areas, days]) assert.equal(new Set(rows.map((r) => r.path)).size, 1);
    assert.equal(readdirSync(path.join(root, "Calendario")).length, 1);
    assert.equal(readdirSync(path.join(root, "Areas")).length, 1);
  });
});

test("concurrencia: aprobar dos veces a la vez una propuesta la aplica una sola vez", async () => {
  await withKioku(async (j) => {
    const p = await j.createProposal({ source: "assistant", title: "t", rationale: "r", ops: [{ op: "create", path: "Notas/P.md", text: "hola\n" }] } as Parameters<Kioku["createProposal"]>[0]);
    const rs = await Promise.allSettled([j.applyProposal(p.id), j.applyProposal(p.id)]);
    assert.deepEqual(codes(rs), ["invalid"]);
    assert.equal((await j.proposals.get(p.id))!.status, "applied");
  });
});

test("concurrencia: Deshacer a Kio no se lleva una nota tuya creada a la vez con el mismo nombre", async () => {
  await withKioku(async (j) => {
    const undo = new UndoStore(j);
    const tools = new AssistantTools(j, undo, { exclude: [] });
    const s = new SessionRegistry().open();
    // La nota del usuario ya se está creando cuando Kio elige el nombre, pero aún no está en disco.
    const mine = slowly(j, () => j.createNote({ title: "Plan", body: "lo mío\n" }));
    const r = await tools.call(s, "create_note", { title: "Plan", body: "lo de Kio" });
    assert.ok(!r.isError, r.text);
    const out = JSON.parse(r.text) as { path: string; undoId: string };
    await mine;
    assert.equal(out.path, "Notas/Plan-2.md");
    await undo.undo(out.undoId);
    assert.equal(j.vault.exists("Notas/Plan-2.md"), false);
    assert.match((await j.readNote("Notas/Plan.md")).text, /lo mío/);
  });
});

test("concurrencia: Deshacer no pisa un guardado simultáneo", async () => {
  await withKioku(async (j) => {
    const undo = new UndoStore(j);
    const n = await j.createNote({ title: "Doc", body: "original\n" });
    const snap = await undo.capture([n.path]);
    const { hash: h0 } = await j.readNote(n.path);
    const { hash } = await j.saveNote(n.path, "de Kio\n", h0);
    const rec = await undo.commit(snap, { sessionId: "s", tool: "t", summary: "x" });
    const [u, s] = await Promise.allSettled([undo.undo(rec.id), j.saveNote(n.path, "mío\n", hash)]);
    assert.notEqual(u.status, s.status, "exactamente uno de los dos debe ganar");
    assert.match((await j.readNote(n.path)).text, s.status === "fulfilled" ? /mío/ : /original/);
  });
});

test("concurrencia: una edición tuya entre la acción de Kio y su registro no la pisa Deshacer", async () => {
  await withKioku(async (j) => {
    const undo = new UndoStore(j);
    const tools = new AssistantTools(j, undo, { exclude: [] });
    const s = new SessionRegistry().open();
    const n = await j.createNote({ title: "Doc", body: "original\n" });
    // Tu cambio se lanza cuando Kio ya ha escrito y va a registrar la acción.
    let mine: Promise<unknown> = Promise.resolve();
    const commit = undo.commit.bind(undo);
    undo.commit = async (...args) => {
      j.vault.outsideTurn(() => { mine = j.setProps(n.path, { mio: "sí" }); });
      await new Promise((r) => setTimeout(r, 30));
      return commit(...args);
    };
    const r = await tools.call(s, "set_props", { path: n.path, props: { kio: "sí" } });
    assert.ok(!r.isError, r.text);
    await mine;
    await assert.rejects(undo.undo((JSON.parse(r.text) as { undoId: string }).undoId), (e: VaultError) => e.code === "conflict");
    assert.match((await j.readNote(n.path)).text, /^mio: sí$/m);
  });
});

test("concurrencia: si una acción de Kio falla a medias, Deshacer quita justo lo que creó", async () => {
  await withKioku(async (j) => {
    const undo = new UndoStore(j);
    const tools = new AssistantTools(j, undo, { exclude: [] });
    const s = new SessionRegistry().open();
    const db = await j.createDatabase({ name: "Lista" });
    // Entre el plan y la escritura aparece una fila tuya con el nombre previsto; la segunda fila de Kio falla.
    const mine = slowly(j, () => j.createRow(db.path, { title: "Fila", props: { de: "mí" } }));
    const createRow = j.createRow.bind(j);
    let calls = 0;
    j.createRow = async (...args) => { if (++calls === 3) throw new VaultError("invalid", "disco lleno"); return createRow(...args); };
    const r = await tools.call(s, "create_rows", { database: db.path, rows: [{ title: "Fila" }, { title: "Otra" }] });
    await mine;
    assert.equal(r.isError, true);
    const [rec] = await undo.list(1);
    assert.deepEqual(rec.files.map((f) => f.path), ["Lista/Fila-2.md"]);
    await undo.undo(rec.id);
    assert.equal(j.vault.exists("Lista/Fila-2.md"), false);
    assert.match((await j.readNote("Lista/Fila.md")).text, /^de: mí$/m);
  });
});

test("concurrencia: acciones de Kio y Deshacer a la vez no se bloquean entre sí", { timeout: 10_000 }, async () => {
  await withKioku(async (j) => {
    const undo = new UndoStore(j);
    const tools = new AssistantTools(j, undo, { exclude: [] });
    const s = new SessionRegistry().open();
    const first = JSON.parse((await tools.call(s, "create_note", { title: "Base" })).text) as { undoId: string };
    const rs = await Promise.all([
      tools.call(s, "create_note", { title: "Uno" }), undo.undo(first.undoId), tools.call(s, "create_note", { title: "Uno" }), j.capture("mía"),
    ]);
    assert.equal(rs.length, 4);
    assert.equal(j.vault.exists("Notas/Base.md"), false);
    assert.ok(j.vault.exists("Notas/Uno.md") && j.vault.exists("Notas/Uno-2.md"));
  });
});

test("turno de escritura: anidar no bloquea, un fallo no lo atasca y lo lanzado dentro espera fuera", async () => {
  const { root, cleanup } = tmpVault();
  try {
    const v = new Vault(root);
    let late: Promise<unknown> = Promise.resolve();
    const order: string[] = [];
    await v.exclusive(async () => {
      await v.exclusive(() => v.write("a.md", "1", null));
      late = new Promise<void>((r) => setTimeout(r, 5)).then(() => v.exclusive(async () => { order.push("suelto"); }));
    });
    const long = v.exclusive(async () => { await new Promise((r) => setTimeout(r, 30)); order.push("largo"); });
    await Promise.all([late, long]);
    assert.deepEqual(order, ["largo", "suelto"]);
    await assert.rejects(v.exclusive(async () => { throw new Error("fallo"); }), /fallo/);
    await v.write("b.md", "2", null);
    assert.equal((await v.read("b.md")).text, "2");
  } finally { cleanup(); }
});
