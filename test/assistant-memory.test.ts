// Memoria persistente de Kio en SQLite (.kioku/memory.db): FTS5 en español, esenciales acotados,
// importación única de notas antiguas, Deshacer/Deshacer todo y aislamiento del móvil.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { DatabaseSync, StatementSync } from "node:sqlite";
import { Kioku } from "../src/core/kioku.ts";
import { AssistantTools } from "../src/assistant/tools.ts";
import { SessionRegistry } from "../src/assistant/session.ts";
import { UndoStore } from "../src/assistant/undo.ts";
import { estimateTokens, MAX_ESSENTIALS, MAX_ESSENTIAL_TOKENS, MAX_PROMPT_MEMORY_TOKENS, MemoryStore } from "../src/assistant/memory.ts";
import { mobileAction } from "../src/server/mobile.ts";
import { tmpVault } from "./helpers.ts";

async function setup(files: Record<string, string> = {}) {
  const { root, cleanup } = tmpVault(files);
  let clock = Date.parse("2026-12-16T10:00:00.000Z");
  const j = await Kioku.open({ root, now: () => new Date(clock += 1000) });
  const undo = new UndoStore(j), tools = new AssistantTools(j, undo), reg = new SessionRegistry(), s = reg.open();
  const call = (name: string, args: unknown = {}, sess = s) => tools.call(sess, name, args);
  return { j, root, undo, tools, reg, s, call, tick: (ms = 1000) => { clock += ms; }, cleanup: () => { j.close(); cleanup(); } };
}

test("almacén propio en .kioku/memory.db con permisos 0600, journal DELETE y a salvo al reindexar", async () => {
  const t = await setup();
  try {
    const dbPath = path.join(t.root, ".kioku", "memory.db");
    assert.ok(existsSync(dbPath));
    assert.equal(statSync(dbPath).mode & 0o777, 0o600);
    assert.equal(existsSync(`${dbPath}-wal`), false);
    assert.equal(t.j.memory.journalMode().toLowerCase(), "delete");

    const r = await t.call("remember", { section: "Sobre ti", text: "Es celíaco", essential: true });
    assert.ok(!r.isError, r.text);
    assert.equal(t.j.vault.exists("Kio/Memoria.md"), false, "no crea Kio/Memoria.md");

    await t.j.createNote({ title: "Nota normal", body: "contenido\n" });
    await t.j.reindex();

    const list = t.j.memory.list();
    assert.equal(list.items.length, 1);
    assert.equal(list.items[0].text, "Es celíaco");
    assert.equal(list.items[0].essential, true);
  } finally { t.cleanup(); }
});

test("corregir un recuerdo lo sustituye en su sitio y olvidar ante la duda no borra nada", async () => {
  const t = await setup();
  try {
    await t.call("remember", { section: "Sobre ti", text: "Vive en Vigo" });
    await t.call("remember", { section: "Preferencias", text: "Le gusta el té" });
    const r = await t.call("remember", { section: "Sobre ti", text: "Vive en Lugo", replaces: "vive en vigo" });
    assert.ok(!r.isError, r.text);
    assert.deepEqual(t.j.memory.list().items.map((x) => x.text).sort(), ["Le gusta el té", "Vive en Lugo"]);
    assert.match((await t.call("remember", { text: "x", replaces: "no existe" })).text, /No encuentro/);

    await t.undo.undo(r.undoId!);
    assert.deepEqual(t.j.memory.list().items.map((x) => x.text).sort(), ["Le gusta el té", "Vive en Vigo"]);

    await t.call("remember", { section: "Contexto", text: "Trabaja en la tienda A" });
    await t.call("remember", { section: "Contexto", text: "Trabaja los sábados" });
    assert.match((await t.call("forget", { text: "Trabaja" })).text, /varios/);
    assert.equal(t.j.memory.list().total, 4);

    const f = await t.call("forget", { text: "los sábados" });
    assert.ok(!f.isError, f.text);
    assert.equal(t.j.memory.list().total, 3);
    assert.ok(!t.j.memory.list().items.some((x) => /sábados/.test(x.text)));

    await t.undo.undo(f.undoId!);
    assert.equal(t.j.memory.list().total, 4);
    assert.ok(t.j.memory.list().items.some((x) => /sábados/.test(x.text)));
  } finally { t.cleanup(); }
});

test("no repite recuerdos ignorando mayúsculas, tildes y puntuación", async () => {
  const t = await setup();
  try {
    await t.call("remember", { text: "Prefiere el café sin azúcar" });
    const dup = await t.call("remember", { text: "¡prefiere el cafe, sin azucar!" });
    assert.equal(dup.isError, true);
    assert.match(dup.text, /Ya lo/);
    assert.equal(t.j.memory.list().total, 1);
  } finally { t.cleanup(); }
});

test("esenciales: máximo 10 y tope de ~300 tokens comprobados también al guardar y editar", async () => {
  const t = await setup();
  try {
    for (let i = 0; i < MAX_ESSENTIALS; i++) {
      const r = await t.call("remember", { section: "Sobre ti", text: `Regla esencial ${i}`, essential: true });
      assert.ok(!r.isError, r.text);
    }
    const eleventh = await t.call("remember", { section: "Sobre ti", text: "Regla once", essential: true });
    assert.equal(eleventh.isError, true);
    assert.match(eleventh.text, /10/);

    // Se puede guardar como normal, pero al intentar marcarlo como esencial desde la UI también se bloquea.
    const normal = await t.call("remember", { section: "Sobre ti", text: "Regla once", essential: false });
    assert.ok(!normal.isError, normal.text);
    const created = JSON.parse(normal.text);
    assert.throws(() => t.j.memory.updateById(created.id, { essential: true }), /10/);

    // Sustituir uno existente manteniendo essential: true sí cabe.
    const rep = await t.call("remember", { text: "Regla cero actualizada", replaces: "Regla esencial 0", essential: true });
    assert.ok(!rep.isError, rep.text);

    // Límite de tokens de esenciales (~300 tokens): unos pocos largos lo agotan antes de llegar a 10.
    const t2 = await setup();
    try {
      for (let i = 0; i < 4; i++) {
        const r = await t2.call("remember", { section: "Preferencias", text: `Preferencia ${i}: ${"texto largo ".repeat(18)}`.slice(0, 260), essential: true });
        assert.ok(!r.isError, r.text);
      }
      const full = await t2.call("remember", { section: "Preferencias", text: `Preferencia 4: ${"texto largo ".repeat(18)}`.slice(0, 260), essential: true });
      assert.equal(full.isError, true);
      assert.match(full.text, /espacio|límite|esenciales/i);
      const ctx = t2.j.memory.contextFor("");
      assert.ok(estimateTokens(ctx.text) <= MAX_ESSENTIAL_TOKENS + 20);
    } finally { t2.cleanup(); }
  } finally { t.cleanup(); }
});

test("búsqueda en español con recall: sin tildes, plurales y prefijos; last_used_at solo cambia con recall", async () => {
  const t = await setup();
  try {
    await t.call("remember", { section: "Sobre ti", text: "Es celíaco y desayuna fruta", essential: true });
    await t.call("remember", { section: "Contexto", text: "Tiene dos gatos en casa" });
    await t.call("remember", { section: "Contexto", text: "Cuida peces de colores" });
    await t.call("remember", { section: "Preferencias", text: "Es vegetariano los lunes" });

    // contextFor no modifica last_used_at
    const ctx = t.j.memory.contextFor("Qué cuida en casa");
    assert.ok(ctx.essentials.length === 1);
    assert.ok(ctx.related.some((m) => m.text.includes("gatos")));
    assert.ok(t.j.memory.list().items.every((m) => m.lastUsedAt === null), "inyectar en el mensaje no escribe last_used_at");

    // Sin tildes
    const r1 = JSON.parse((await t.call("recall", { query: "celiaco" })).text);
    assert.equal(r1.memories[0].text, "Es celíaco y desayuna fruta");
    assert.ok(t.j.memory.getById(r1.memories[0].id)!.lastUsedAt !== null, "recall sí actualiza last_used_at");

    // Plurales y singulares
    const r2 = JSON.parse((await t.call("recall", { query: "gato" })).text);
    assert.ok(r2.memories.some((m: any) => m.text.includes("gatos")));
    const r3 = JSON.parse((await t.call("recall", { query: "pez" })).text);
    assert.ok(r3.memories.some((m: any) => m.text.includes("peces")));
    const r4 = JSON.parse((await t.call("recall", { query: "flor" })).text);
    assert.equal(r4.memories.length, 0);

    // Prefijos
    const r5 = JSON.parse((await t.call("recall", { query: "veget" })).text);
    assert.ok(r5.memories.some((m: any) => m.text.includes("vegetariano")));

    // Deshacer sigue funcionando tras usar recall (last_used_at no rompe el hash de undo)
    const created = await t.call("remember", { text: "Prefiere té verde" });
    const rec = JSON.parse((await t.call("recall", { query: "verde" })).text);
    assert.equal(rec.memories.length, 1);
    await t.undo.undo(created.undoId!);
    assert.equal(t.j.memory.getById(rec.memories[0].id), null);
  } finally { t.cleanup(); }
});

test("Deshacer todo: crear, corregir y olvidar el mismo recuerdo en un trabajo, y deshacer sin conflicto falso", async () => {
  const t = await setup();
  try {
    const r1 = await t.call("remember", { section: "Sobre ti", text: "Vive en Vigo", essential: true });
    const id = JSON.parse(r1.text).id;
    const r2 = await t.call("remember", { section: "Sobre ti", text: "Vive en Lugo", replaces: "Vigo" });
    const r3 = await t.call("forget", { text: "Lugo" });
    assert.equal(t.j.memory.getById(id), null);

    const undone = await t.undo.undoSession(t.s.id);
    assert.equal(undone.length, 3);
    assert.equal(t.j.memory.getById(id), null);
    assert.equal(t.j.memory.list().total, 0);
    assert.ok(r1.undoId && r2.undoId && r3.undoId);

    // Otro caso: si el usuario edita el recuerdo en la UI después de la sesión, undo y undoSession rechazan sin pisar.
    const s2 = t.reg.open();
    const a = await t.call("remember", { text: "Toma café solo" }, s2);
    const aid = JSON.parse(a.text).id;
    t.j.memory.updateById(aid, { text: "Toma café con leche" });
    await assert.rejects(t.undo.undo(a.undoId!), (e: { code?: string }) => e.code === "conflict");
    await assert.rejects(t.undo.undoSession(s2.id), (e: { code?: string }) => e.code === "conflict");
    assert.equal(t.j.memory.getById(aid)?.text, "Toma café con leche");
  } finally { t.cleanup(); }
});

test("Deshacer combinado: si falla la segunda restauración, revierte la primera y no marca como deshecha", async () => {
  const t = await setup();
  try {
    const note = await t.j.createNote({ title: "Cena", body: "original\n" });
    const r = await t.call("remember", { text: "Cena temprano" });
    const memId = JSON.parse(r.text).id;

    // Creamos un registro undo mixto (nota + recuerdo) como los que coordina UndoStore.
    const snap = await t.undo.capture([note.path], [memId]);
    const cur = await t.j.readNote(note.path);
    await t.j.saveNote(note.path, cur.text + "modificada\n", cur.hash);
    t.j.memory.updateById(memId, { text: "Cena a las 20:00" });
    const mixed = await t.undo.commit(snap, { sessionId: t.s.id, tool: "test", summary: "mixto" });

    // Forzamos que falle la restauración de memory.db tras restaurar la nota.
    const origRestore = t.j.memory.restore.bind(t.j.memory);
    t.j.memory.restore = () => { throw new Error("fallo simulado en memory.db"); };
    try {
      await assert.rejects(t.undo.undo(mixed.id), /fallo simulado/);
      assert.match((await t.j.readNote(note.path)).text, /modificada/, "la nota volvió a su estado previo al undo");
      const rec = (await t.undo.list(10)).find((x) => x.id === mixed.id)!;
      assert.equal(rec.undone, undefined, "la acción no quedó marcada como deshecha");
    } finally {
      t.j.memory.restore = origRestore;
    }
  } finally { t.cleanup(); }
});

test("importación única de Kio/Memoria.md y .kioku/hermes/memories/ sin borrar archivos y conservando lo no convertible", async () => {
  const legacyNote = "# Memoria de Kio\n\n## Sobre ti\n\n- Soy médica\n\n## Preferencias\n\n- Prefiero listas cortas\n";
  const hermesSimple = "- Habla directo\n- Usa formato ISO para fechas\n";
  const hermesMixed = "- Le gusta el jazz\n```ts\nconst block = true;\n```\n" + "Párrafo larguísimo ".repeat(25) + "\n";
  const t = await setup({
    "Kio/Memoria.md": legacyNote,
    ".kioku/hermes/memories/USER.md": hermesSimple,
    ".kioku/hermes/memories/NOTES.md": hermesMixed,
  });
  try {
    const texts = t.j.memory.list({ limit: 50 }).items.map((x) => x.text);
    assert.ok(texts.includes("Soy médica"));
    assert.ok(texts.includes("Prefiero listas cortas"));
    assert.ok(texts.includes("Habla directo"));
    assert.ok(texts.includes("Usa formato ISO para fechas"));
    assert.ok(texts.includes("Le gusta el jazz"));

    // No borra ninguno de los archivos originales.
    assert.equal(readFileSync(path.join(t.root, "Kio/Memoria.md"), "utf8"), legacyNote);
    assert.equal(readFileSync(path.join(t.root, ".kioku/hermes/memories/USER.md"), "utf8"), hermesSimple);
    assert.equal(readFileSync(path.join(t.root, ".kioku/hermes/memories/NOTES.md"), "utf8"), hermesMixed);

    // Solo el archivo con contenido no convertible sigue saliendo en la lista de restos antiguos.
    const unconverted = await t.j.memory.unconvertedHermes(t.root);
    assert.deepEqual(unconverted.map((u) => u.path), ["NOTES.md"]);

    // Al borrar los recuerdos importados y reabrir la bóveda, NO se reimportan.
    for (const m of t.j.memory.list({ limit: 50 }).items) t.j.memory.deleteById(m.id);
    t.j.close();
    const reopened = await Kioku.open({ root: t.root });
    try {
      assert.equal(reopened.memory.list().total, 0);
    } finally { reopened.close(); }
  } finally {
    try { t.cleanup(); } catch { /* ya cerrada para reabrir */ }
  }
});

test("seguridad: tras leer internet no se toca la memoria; el móvil solo ve preferencias compartidas y oculta acciones de memoria", async () => {
  const t = await setup();
  try {
    const saved = await t.call("remember", { text: "Le gusta el mar" });
    const shared = await t.call("remember", { text: "Prefiere café solo", shared: true }, (() => { const s = t.reg.open(); s.request = "Recuerda que prefiero café solo y compártelo con mis dispositivos"; return s; })());
    assert.ok(!shared.isError, shared.text);
    t.s.web = true;
    assert.equal((await t.call("forget", { text: "Le gusta el mar" })).isError, true);
    assert.equal((await t.call("remember", { text: "otra" })).isError, true);
    assert.equal(t.j.memory.list().total, 2);

    const mob = t.reg.open("mobile", "scope");
    const mobCall = (name: string, args: unknown, sess = mob) => t.tools.call(sess, name, args, []);
    const rec = JSON.parse((await mobCall("recall", {})).text);
    assert.deepEqual(rec.memories.map((m: { text: string }) => m.text), ["Prefiere café solo"], "nunca devuelve el recuerdo privado");
    const priv = await mobCall("recall", { query: "mar" });
    assert.ok(!priv.isError);
    assert.deepEqual(JSON.parse(priv.text).memories, [], "la búsqueda compartida no encuentra lo privado");
    const noRequest = t.reg.open("mobile", "scope");
    assert.equal((await mobCall("remember", { text: "otra compartida" }, noRequest)).isError, true, "sin petición explícita no guarda");
    mob.request = "Recuerda que me gusta el té verde, compártelo";
    assert.ok(!(await mobCall("remember", { text: "Me gusta el té verde" })).isError);
    const forgetPrivate = t.reg.open("mobile", "scope"); forgetPrivate.request = "Olvida que me gusta el mar";
    assert.equal((await mobCall("forget", { text: "Le gusta el mar" }, forgetPrivate)).isError, true, "no puede olvidar lo privado");
    const forgetShared = t.reg.open("mobile", "scope"); forgetShared.request = "Olvida que prefiero café solo";
    assert.ok(!(await mobCall("forget", { text: "café solo" }, forgetShared)).isError);
    assert.equal(t.j.memory.list().items.filter((m) => m.scope === "private").length, 1, "lo privado sigue intacto");

    const undoRec = (await t.undo.list(20)).find((x) => x.id === saved.undoId)!;
    assert.equal(mobileAction({ ...undoRec, sessionId: mob.id }, []), null, "una acción solo de memoria nunca viaja al móvil");
  } finally { t.cleanup(); }
});

/** Captura las consultas SQL (all) y las filas devueltas durante una llamada, sin tocar la implementación. */
function captureReads<T>(fn: () => T): { result: T; queries: { sql: string; rows: number }[] } {
  const queries: { sql: string; rows: number }[] = [];
  const origAll = StatementSync.prototype.all;
  StatementSync.prototype.all = function (this: StatementSync, ...args: any[]): any {
    const rows = (origAll as (...a: any[]) => unknown).apply(this, args);
    const sql = (this as unknown as { expandedSQL?: string; sourceSQL?: string }).expandedSQL ?? (this as unknown as { sourceSQL?: string }).sourceSQL ?? "";
    queries.push({ sql, rows: Array.isArray(rows) ? rows.length : 0 });
    return rows;
  } as typeof origAll;
  try {
    return { result: fn(), queries };
  } finally {
    StatementSync.prototype.all = origAll;
  }
}

test("escala: 5.000 recuerdos — trabajo acotado (filas leídas, consultas y plan FTS) y tope fijo de <= 500 tokens igual que con 20", async () => {
  const t20 = await setup();
  const t5k = await setup();
  try {
    type Seed = { text: string; section: "Sobre ti" | "Objetivos" | "Preferencias" | "Contexto"; essential?: boolean; scope?: "private" | "shared" };
    const base: Seed[] = [];
    for (let i = 0; i < 2; i++) base.push({ section: "Sobre ti", text: `Esencial ${i}: dato clave del usuario`, essential: true });
    for (let i = 0; i < 2; i++) base.push({ section: "Preferencias", text: `Prefiere la receta ${i} con aceite de oliva`, scope: "shared" });
    for (let i = 0; i < 16; i++) base.push({ section: i % 2 === 0 ? "Contexto" : "Preferencias", text: `Recuerdo base ${i}: cocina mediterránea con aceite de oliva y vegetales` });
    t20.j.memory.seedBulk(base);
    assert.equal(t20.j.memory.list().total, 20);

    const batch: Seed[] = [...base];
    for (let i = 0; i < 4980; i++) {
      const topic = i % 100 === 0 ? "cocina mediterránea y aceite de oliva" : `tema variado ${i} archivo diario trabajo lectura`;
      batch.push({ section: i % 2 === 0 ? "Contexto" : "Preferencias", text: `Recuerdo ${i}: ${topic}` });
    }
    t5k.j.memory.seedBulk(batch);
    assert.equal(t5k.j.memory.list().total, 5000);

    const query = "Qué cocino hoy con aceite de oliva " + "palabra ".repeat(40);
    const cap20 = captureReads(() => t20.j.memory.contextFor(query));
    const cap5k = captureReads(() => t5k.j.memory.contextFor(query));
    const ctx20 = cap20.result, ctx5k = cap5k.result;

    assert.ok(ctx20.tokens <= MAX_PROMPT_MEMORY_TOKENS);
    assert.ok(ctx5k.tokens <= MAX_PROMPT_MEMORY_TOKENS);
    assert.ok(ctx5k.related.some((m) => m.text.includes("aceite de oliva")));
    assert.ok(ctx5k.essentials.length === 2 && ctx5k.shared.length === 2 && ctx5k.related.length === 8);
    assert.deepEqual(ctx5k.essentials.map((m) => m.text), ctx20.essentials.map((m) => m.text));
    assert.deepEqual(ctx5k.shared.map((m) => m.text), ctx20.shared.map((m) => m.text));

    // Mismo trabajo con 20 que con 5.000: mismas consultas y mismas filas leídas (proporción 1).
    assert.equal(cap5k.queries.length, cap20.queries.length);
    const rows20 = cap20.queries.reduce((n, q) => n + q.rows, 0);
    const rows5k = cap5k.queries.reduce((n, q) => n + q.rows, 0);
    assert.equal(rows5k, rows20, `filas leídas: 20 recuerdos=${rows20}, 5.000=${rows5k}`);
    assert.ok(rows5k <= 20, `contextFor no debe leer más de 20 filas (2+2+16), leyó ${rows5k}`);

    // Las consultas FTS reales no recorren la tabla memories: el plan empieza por el índice FTS y
    // busca cada fila por rowid; nunca usa memories_essential ni escanea memories completa.
    const ftsQueries = cap5k.queries.filter((q) => q.sql.includes("memories_fts") && q.sql.includes("MATCH"));
    assert.ok(ftsQueries.length > 0, "contextFor debe ejecutar la búsqueda FTS");
    const check = new DatabaseSync(path.join(t5k.root, ".kioku", "memory.db"), { readOnly: true });
    try {
      for (const q of ftsQueries) {
        const plan = (check.prepare("EXPLAIN QUERY PLAN " + q.sql).all() as { detail: string }[]).map((r) => r.detail);
        assert.match(plan[0] ?? "", /SCAN memories_fts VIRTUAL TABLE INDEX/, `el plan FTS debe empezar por memories_fts: ${plan.join(" | ")}`);
        for (const d of plan) {
          assert.doesNotMatch(d, /USING INDEX memories_essential/, `plan no debe usar memories_essential: ${plan.join(" | ")}`);
          assert.doesNotMatch(d, /\bSCAN memories\b|\bSCAN m\b/, `plan no debe escanear memories: ${plan.join(" | ")}`);
        }
      }
    } finally { check.close(); }
  } finally { t20.cleanup(); t5k.cleanup(); }
});

test("contextFor: mismo texto y orden que la implementación anterior con datos variados (escritorio y móvil)", () => {
  const golden = JSON.parse(readFileSync(path.join(import.meta.dirname, "fixtures", "memory-context-golden.json"), "utf8"));
  const { root, cleanup } = tmpVault();
  const dbPath = path.join(root, ".kioku", "memory.db");
  let clock = Date.parse("2026-12-16T10:00:00.000Z");
  const store = new MemoryStore(dbPath, { now: () => new Date((clock += 1000)) });
  try {
    const seed: { text: string; section?: string; essential?: boolean; scope?: "private" | "shared" }[] = [
      { text: "Es celíaco y evita el trigo", section: "Sobre ti", essential: true },
      { text: "Vive en Vigo desde 2019", section: "Sobre ti", essential: true },
      { text: "Prefiere el café solo, sin azúcar", section: "Preferencias", essential: true },
      { text: "Trabaja como médica los martes", section: "Sobre ti", essential: true },
      { text: "Objetivo: correr una media maratón en 2027", section: "Objetivos", essential: true },
      { text: "Es esencial compartida: usa formato ISO para fechas", section: "Preferencias", essential: true, scope: "shared" },
      { text: "Prefiere té verde por la mañana (compartida)", section: "Preferencias", scope: "shared" },
      { text: "Escucha jazz mientras cocina (compartida)", section: "Contexto", scope: "shared" },
      { text: "Prefiere listas cortas y directas (compartida)", section: "Preferencias", scope: "shared" },
      { text: "Usa el móvil para recordatorios (compartida)", section: "Contexto", scope: "shared" },
      { text: "Cocina mediterránea con aceite de oliva virgen", section: "Preferencias" },
      { text: "Prepara vegetales al horno con aceite de oliva los domingos", section: "Contexto" },
      { text: "Receta de cocina: cocina lentejas con vegetales y aceite de oliva", section: "Preferencias" },
      { text: "Compra aceite de oliva extra en la tienda del barrio", section: "Contexto" },
      { text: "Le gusta cocinar con aceite de oliva y vegetales frescos", section: "Preferencias" },
      { text: "Tiene dos gatos, uno se llama Mochi", section: "Contexto" },
      { text: "Los gatos duermen en el sofá del salón", section: "Contexto" },
      { text: "Cuida peces de colores en la pecera", section: "Contexto" },
      { text: "Come panes integrales los fines de semana", section: "Preferencias" },
      { text: "Prefiere el pan integral al pan blanco", section: "Preferencias" },
      { text: "Es vegetariana los lunes y jueves", section: "Preferencias" },
      { text: "PRIVADO SECRETO: contraseña del banco nunca sale al móvil", section: "Contexto" },
      { text: "Nota privada con acentos: ¿dónde está la lluvia?", section: "Contexto" },
      { text: "Tema repetido para empate: cocina vegetales", section: "Contexto" },
      { text: "Tema repetido para empate: cocina vegetales dos", section: "Contexto" },
    ];
    for (const s of seed) store.remember(s);
    // Empate exacto de updated_at entre dos recuerdos relacionados.
    const raw = new DatabaseSync(dbPath);
    raw.exec("PRAGMA busy_timeout = 3000;");
    raw.prepare("UPDATE memories SET updated_at = ? WHERE text = ?").run("2026-12-10T00:00:00.000Z", "Tema repetido para empate: cocina vegetales");
    raw.prepare("UPDATE memories SET updated_at = ? WHERE text = ?").run("2026-12-10T00:00:00.000Z", "Tema repetido para empate: cocina vegetales dos");
    raw.close();

    const plain = (ms: any[]) => ms.map((m) => ({ text: m.text, section: m.section, essential: m.essential, scope: m.scope, updatedAt: m.updatedAt }));
    const got = (mode: "desktop" | "mobile" | "shared", q: string) => {
      const scope = mode === "desktop" ? undefined : mode === "mobile" ? "shared" : "private";
      const c = store.contextFor(q, scope ? { scope } : {});
      return { tokens: c.tokens, text: c.text, essentials: plain(c.essentials), shared: plain(c.shared), related: plain(c.related) };
    };
    for (const q of Object.keys(golden.desktop)) {
      assert.deepEqual(got("desktop", q), golden.desktop[q], `escritorio: ${q}`);
      assert.deepEqual(got("mobile", q), golden.mobile[q], `móvil: ${q}`);
      assert.deepEqual(got("shared", q), golden.shared[q], `solo compartidas: ${q}`);
      const mobile = store.contextFor(q, { scope: "shared" });
      assert.doesNotMatch(mobile.text, /PRIVADO SECRETO|contraseña|gatos|celíaco/i, "el móvil nunca recibe recuerdos privados");
      assert.ok(mobile.essentials.length === 0 && mobile.related.length === 0);
      assert.ok(mobile.shared.every((m) => m.scope === "shared"));
    }
    const secret = store.contextFor("PRIVADO SECRETO contraseña del banco gatos", { scope: "shared" });
    assert.doesNotMatch(secret.text, /PRIVADO SECRETO|contraseña|gatos/i, "buscar en el móvil tampoco devuelve lo privado");
    for (const [q, expected] of Object.entries(golden.recall)) {
      assert.deepEqual(store.recall({ query: q, limit: 10 }).map((m) => m.text), expected, `recall: ${q}`);
    }
  } finally { store.close(); cleanup(); }
});

test("revisión: KioJournal no filtra recuerdos al diario, undoSession evita conflictos intermedios, concurrencia y cupo al deshacer", async () => {
  const { KioJournal } = await import("../src/assistant/journal.ts");
  const t = await setup();
  try {
    const journal = new KioJournal(t.j, t.undo);

    // 1. Diario: sesión solo con recuerdos no escribe diario; sesión mixta omite la petición y las acciones de memoria.
    const sMem = t.reg.open();
    await t.call("remember", { text: "Es celíaco", essential: true }, sMem);
    assert.equal(await journal.record({ sessionId: sMem.id, request: "Soy celíaco" }), null);

    const sMix = t.reg.open();
    await t.call("remember", { text: "Vive con Marta" }, sMix);
    await t.call("create_note", { title: "Cena", body: "Receta\n" }, sMix);
    const diaryPath = await journal.record({ sessionId: sMix.id, request: "Vivo con Marta, crea nota Cena" });
    assert.ok(diaryPath);
    const diaryText = (await t.j.readNote(diaryPath)).text;
    assert.doesNotMatch(diaryText, /Marta|celíaco|Recordar/i);
    assert.match(diaryText, /Crear nota «Cena»/);

    // 2. Estado intermedio en conflicto externo no bloquea ni deja a medias undoSession.
    const sChain = t.reg.open();
    await t.call("remember", { text: "Vive en Vigo" }, sChain);
    await t.call("remember", { text: "Vive en Lugo", replaces: "Vigo" }, sChain);
    await t.call("create_note", { title: "Viaje", body: "hola\n" }, sChain);
    const external = t.j.memory.remember({ text: "Vive en Vigo" }).record;
    await t.undo.undoSession(sChain.id);
    assert.equal(t.j.vault.exists("Notas/Viaje.md"), false);
    assert.equal(t.j.memory.getById(external.id)?.text, "Vive en Vigo");
    assert.equal(t.j.memory.list().items.filter((m) => m.text === "Vive en Lugo").length, 0);

    // 3. Doble undo concurrente sobre el mismo id: solo uno se aplica, el otro falla como ya deshecho.
    const sConc = t.reg.open();
    const rc = await t.call("remember", { text: "Prefiere té rojo" }, sConc);
    const [u1, u2] = await Promise.allSettled([t.undo.undo(rc.undoId!), t.undo.undo(rc.undoId!)]);
    assert.equal([u1, u2].filter((r) => r.status === "fulfilled").length, 1);
    assert.equal([u1, u2].filter((r) => r.status === "rejected").length, 1);

    // 4. Deshacer forget cuando la UI volvió a llenar los 10 esenciales → conflicto sin pasar de 10.
    for (let i = 0; i < 9; i++) t.j.memory.remember({ text: `Esencial extra ${i}`, essential: true });
    assert.equal(t.j.memory.essentialsCount(), 10); // 1 ("Es celíaco") + 9
    const sForg = t.reg.open();
    const rf = await t.call("forget", { text: "Es celíaco" }, sForg);
    assert.equal(t.j.memory.essentialsCount(), 9);
    t.j.memory.remember({ text: "Esencial sustituto", essential: true });
    assert.equal(t.j.memory.essentialsCount(), 10);
    await assert.rejects(t.undo.undo(rf.undoId!), (e: { code?: string }) => e.code === "conflict");
    assert.equal(t.j.memory.essentialsCount(), 10);
  } finally { t.cleanup(); }
});

test("TDD punto 1: recent_activity y log no filtran texto de recuerdos ni eventos de memoria al móvil", async () => {
  const t = await setup();
  try {
    const r = await t.call("remember", { section: "Sobre ti", text: "Es celíaco", essential: true });
    await t.call("recall", { query: "celiaco" });
    await t.call("create_note", { title: "Lista compra", body: "manzanas\n" });
    await t.undo.undo(r.undoId!);
    const r2 = await t.call("remember", { section: "Contexto", text: "Vive con Marta" });
    await t.call("forget", { text: "Marta" });
    await t.j.log.record("ai.memory.delete", null, { id: r2.undoId });

    const allEvents = t.j.index.events({ limit: 50 });
    const undoEvents = allEvents.filter((e) => e.kind === "ai.undo");
    assert.ok(undoEvents.length > 0);
    for (const ev of allEvents.filter((e) => e.kind === "ai.undo" || e.kind === "ai.memory.delete" || e.kind === "ai.action")) {
      assert.doesNotMatch(JSON.stringify(ev.data), /celíaco|Marta/i, "el log de actividad no guarda texto de recuerdos");
    }

    const mob = t.reg.open("mobile", "scope");
    const mobAct = await t.tools.call(mob, "recent_activity", { days: 7 }, []);
    assert.ok(!mobAct.isError, mobAct.text);
    const seen = JSON.parse(mobAct.text) as { kind: string; path: string | null; data: Record<string, unknown> }[];
    assert.ok(seen.some((e) => e.kind === "ai.action" && e.data.tool === "create_note"), "mantiene actividad normal visible");
    assert.ok(!seen.some((e) => e.kind === "ai.memory.delete"), "oculta ai.memory.delete al móvil");
    assert.ok(!seen.some((e) => e.kind === "ai.action" && ["recall", "remember", "forget"].includes(String(e.data.tool))), "oculta ai.action de memoria al móvil");
    assert.ok(!seen.some((e) => e.kind === "ai.undo" && Array.isArray(e.data.memories) && e.data.memories.length > 0), "oculta ai.undo de memoria al móvil");
  } finally { t.cleanup(); }
});

test("TDD punto 2: versión anterior migra en transacción sin borrar; versión más nueva no toca el archivo y avisa", async () => {
  // 1) Versión anterior (schema_version = 0, tabla sin columna embedding) → migra conservando recuerdos.
  const tOld = tmpVault();
  try {
    const dbDir = path.join(tOld.root, ".kioku");
    mkdirSync(dbDir, { recursive: true });
    const dbFile = path.join(dbDir, "memory.db");
    const rawDb = new DatabaseSync(dbFile);
    rawDb.exec(`
      CREATE TABLE meta(key TEXT PRIMARY KEY, value TEXT NOT NULL);
      INSERT INTO meta(key, value) VALUES('schema_version', '0');
      CREATE TABLE memories(
        rid INTEGER PRIMARY KEY,
        id TEXT UNIQUE NOT NULL,
        text TEXT NOT NULL,
        norm TEXT UNIQUE NOT NULL,
        section TEXT NOT NULL,
        essential INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        last_used_at TEXT
      );
      INSERT INTO memories(id, text, norm, section, essential, created_at, updated_at)
      VALUES('01OLD000000000000000000001', 'Es celíaco', 'es celiaco', 'Sobre ti', 1, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');
    `);
    rawDb.close();

    const j = await Kioku.open({ root: tOld.root });
    try {
      assert.equal(j.memory.list().total, 1, "migra sin borrar los recuerdos existentes");
      assert.equal(j.memory.recall({ query: "celiaco" })[0]?.text, "Es celíaco", "reconstruye el FTS al migrar");
    } finally { j.close(); }
  } finally { tOld.cleanup(); }

  // 2) Versión más nueva (schema_version = 999) → conserva intacto el archivo y deja memoria no disponible con aviso.
  const tNew = tmpVault();
  try {
    const dbDir = path.join(tNew.root, ".kioku");
    mkdirSync(dbDir, { recursive: true });
    const dbFile = path.join(dbDir, "memory.db");
    const rawDb = new DatabaseSync(dbFile);
    rawDb.exec(`
      CREATE TABLE meta(key TEXT PRIMARY KEY, value TEXT NOT NULL);
      INSERT INTO meta(key, value) VALUES('schema_version', '999');
      CREATE TABLE memories(id TEXT PRIMARY KEY, payload TEXT);
      INSERT INTO memories(id, payload) VALUES('f1', 'formato futuro');
    `);
    rawDb.close();
    const before = readFileSync(dbFile);

    const j = await Kioku.open({ root: tNew.root });
    try {
      assert.equal(j.memory.isAvailable(), false);
      assert.match(j.memory.unavailableReason ?? "", /versión/i);
      assert.deepEqual(readFileSync(dbFile), before, "no toca un archivo de una versión más nueva");
      assert.deepEqual(j.memory.contextFor("futuro").essentials, []);
      const tools = new AssistantTools(j, new UndoStore(j));
      const sess = new SessionRegistry().open();
      const res = await tools.call(sess, "remember", { text: "nuevo" });
      assert.equal(res.isError, true);
      assert.match(res.text, /versión/i);
    } finally { j.close(); }
  } finally { tNew.cleanup(); }

  // 3) Si la migración falla a medias, hace ROLLBACK sin dejar cambios parciales ni borrar recuerdos.
  const tFail = tmpVault();
  try {
    const dbDir = path.join(tFail.root, ".kioku");
    mkdirSync(dbDir, { recursive: true });
    const dbFile = path.join(dbDir, "memory.db");
    const rawDb = new DatabaseSync(dbFile);
    rawDb.exec(`
      CREATE TABLE meta(key TEXT PRIMARY KEY, value TEXT NOT NULL);
      INSERT INTO meta(key, value) VALUES('schema_version', '0');
      CREATE TABLE memories(rid INTEGER PRIMARY KEY, id TEXT UNIQUE NOT NULL, text TEXT NOT NULL, norm TEXT UNIQUE NOT NULL, section TEXT NOT NULL, essential INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, last_used_at TEXT);
      INSERT INTO memories(id, text, norm, section, essential, created_at, updated_at)
      VALUES('01MIG000000000000000000001', 'Dato previo', 'dato previo', 'Sobre ti', 0, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');
      CREATE TRIGGER fail_meta_mig BEFORE INSERT ON meta WHEN NEW.key = 'schema_version' BEGIN SELECT RAISE(ABORT, 'fallo migracion'); END;
    `);
    rawDb.close();

    const j = await Kioku.open({ root: tFail.root });
    try {
      assert.equal(j.memory.isAvailable(), false);
      assert.ok(j.memory.unavailableReason);
      const checkDb = new DatabaseSync(dbFile, { readOnly: true });
      try {
        const ver = checkDb.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get() as { value: string };
        const cols = (checkDb.prepare("PRAGMA table_info(memories)").all() as { name: string }[]).map((c) => c.name);
        const rows = checkDb.prepare("SELECT text FROM memories").all() as { text: string }[];
        assert.equal(ver.value, "0", "rollback mantiene schema_version original");
        assert.equal(cols.includes("embedding"), false, "rollback revierte ALTER TABLE");
        assert.equal(rows[0]?.text, "Dato previo", "conserva el recuerdo previo");
      } finally { checkDb.close(); }
    } finally { j.close(); }
  } finally { tFail.cleanup(); }
});

test("migración v1→v2: los recuerdos existentes pasan a privados y conservan su búsqueda", async () => {
  const t = tmpVault();
  try {
    const dbDir = path.join(t.root, ".kioku");
    mkdirSync(dbDir, { recursive: true });
    const dbFile = path.join(dbDir, "memory.db");
    const rawDb = new DatabaseSync(dbFile);
    rawDb.exec(`
      CREATE TABLE meta(key TEXT PRIMARY KEY, value TEXT NOT NULL);
      INSERT INTO meta(key, value) VALUES('schema_version', '1');
      CREATE TABLE memories(
        rid INTEGER PRIMARY KEY, id TEXT UNIQUE NOT NULL, text TEXT NOT NULL, norm TEXT UNIQUE NOT NULL,
        section TEXT NOT NULL, essential INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
        last_used_at TEXT, embedding BLOB
      );
      CREATE VIRTUAL TABLE memories_fts USING fts5(text, section, terms, tokenize = 'unicode61 remove_diacritics 2');
      INSERT INTO memories(id, text, norm, section, essential, created_at, updated_at)
      VALUES('01V1PRIV0000000000000000001', 'Es celíaco', 'es celiaco', 'Sobre ti', 1, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');
      INSERT INTO memories_fts(rowid, text, section, terms) VALUES(1, 'Es celíaco', 'Sobre ti', 'es celiaco');
    `);
    rawDb.close();
    const j = await Kioku.open({ root: t.root });
    try {
      const items = j.memory.list({ limit: 10 }).items;
      assert.equal(items.length, 1);
      assert.equal(items[0].scope, "private");
      assert.equal(j.memory.recall({ query: "celiaco" })[0]?.scope, "private");
      const check = new DatabaseSync(dbFile, { readOnly: true });
      try {
        assert.equal((check.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get() as { value: string }).value, "2");
        assert.ok((check.prepare("PRAGMA table_info(memories)").all() as { name: string }[]).some((c) => c.name === "scope"));
      } finally { check.close(); }
    } finally { j.close(); }
  } finally { t.cleanup(); }
});

test("TDD punto 3: memory.db dañado permite abrir Kioku, conserva el archivo y muestra aviso", async () => {
  const t = tmpVault();
  try {
    const dbDir = path.join(t.root, ".kioku");
    mkdirSync(dbDir, { recursive: true });
    const dbFile = path.join(dbDir, "memory.db");
    const garbage = Buffer.from("esto no es un archivo sqlite valido");
    writeFileSync(dbFile, garbage, { mode: 0o600 });

    const j = await Kioku.open({ root: t.root });
    try {
      assert.equal(j.memory.isAvailable(), false);
      assert.match(j.memory.unavailableReason ?? "", /dañad|memory\.db/i);
      assert.deepEqual(readFileSync(dbFile), garbage, "no borra ni sustituye el archivo dañado");
      const n = await j.createNote({ title: "Abierta igual", body: "funciona\n" });
      assert.ok(n.path.endsWith(".md"));
      assert.equal(j.memory.contextFor("cualquier cosa").tokens, 0);
    } finally { j.close(); }
  } finally { t.cleanup(); }
});

test("TDD punto 5: contextFor evita falsos positivos con prefijos de menos de 5 letras; recall sigue flexible", async () => {
  const t = await setup();
  try {
    await t.call("remember", { section: "Preferencias", text: "Es vegetariano" });
    await t.call("remember", { section: "Contexto", text: "Trabaja con Irene" });
    await t.call("remember", { section: "Contexto", text: "Tiene un perro llamado Pancho" });
    await t.call("remember", { section: "Preferencias", text: "Le gusta el pan integral" });

    assert.equal(t.j.memory.contextFor("ve a la nota").related.length, 0, "«ve» no debe traer «Es vegetariano»");
    assert.equal(t.j.memory.contextFor("puedes ir creando").related.length, 0, "«ir» no debe traer «Irene»");

    const panCtx = t.j.memory.contextFor("qué pan compro").related.map((m) => m.text);
    assert.ok(!panCtx.some((x) => x.includes("Pancho")), "«pan» no debe traer «Pancho»");
    assert.ok(panCtx.some((x) => x.includes("pan integral")), "coincidencia exacta sí entra");

    const pluralCtx = t.j.memory.contextFor("come panes hoy").related.map((m) => m.text);
    assert.ok(!pluralCtx.some((x) => x.includes("Pancho")), "variante corta «pan» de «panes» tampoco arrastra «Pancho»");
    assert.ok(pluralCtx.some((x) => x.includes("pan integral")), "variante exacta de plural «panes» → «pan» sí entra");

    const longCtx = t.j.memory.contextFor("comida vegetariana").related.map((m) => m.text);
    assert.ok(longCtx.some((x) => x.includes("vegetariano")), "palabras >= 5 letras sí usan prefijo");

    assert.ok(t.j.memory.recall({ query: "veget" }).some((m) => m.text.includes("vegetariano")));
  } finally { t.cleanup(); }
});

test("TDD punto 6: recall con sección inventada busca en todas las secciones", async () => {
  const t = await setup();
  try {
    await t.call("remember", { section: "Sobre ti", text: "Es alérgico a las nueces" });
    const byQuery = JSON.parse((await t.call("recall", { query: "alergico", section: "Salud" })).text);
    assert.equal(byQuery.memories.length, 1);
    assert.equal(byQuery.memories[0].text, "Es alérgico a las nueces");

    const allInInvented = JSON.parse((await t.call("recall", { section: "Salud" })).text);
    assert.equal(allInInvented.memories.length, 1);

    const realMismatch = JSON.parse((await t.call("recall", { query: "alergico", section: "Preferencias" })).text);
    assert.equal(realMismatch.memories.length, 0, "una sección válida distinta sí filtra");
  } finally { t.cleanup(); }
});

async function lockInChild(dbPath: string, releaseAfterMs?: number): Promise<{ release: () => Promise<void>; done: Promise<void> }> {
  const script = releaseAfterMs !== undefined
    ? `
      import { DatabaseSync } from "node:sqlite";
      const db = new DatabaseSync(process.argv[1]);
      db.exec("BEGIN EXCLUSIVE;");
      process.stdout.write("LOCKED\\n");
      setTimeout(() => { db.exec("COMMIT;"); db.close(); process.exit(0); }, ${releaseAfterMs});
    `
    : `
      import { DatabaseSync } from "node:sqlite";
      const db = new DatabaseSync(process.argv[1]);
      db.exec("BEGIN EXCLUSIVE;");
      process.stdout.write("LOCKED\\n");
      process.stdin.resume();
      process.stdin.once("data", () => { db.exec("COMMIT;"); db.close(); process.exit(0); });
    `;
  const child = spawn(process.execPath, ["--input-type=module", "-e", script, dbPath], { stdio: ["pipe", "pipe", "pipe"] });
  let stderr = "";
  child.stderr.on("data", (d) => { stderr += String(d); });
  await new Promise<void>((resolve, reject) => {
    let out = "";
    const onData = (d: Buffer) => {
      out += d.toString("utf8");
      if (out.includes("LOCKED\n")) {
        child.stdout.off("data", onData);
        resolve();
      }
    };
    child.stdout.on("data", onData);
    child.once("exit", (code) => reject(new Error(`lock child salió antes de tiempo (${code}): ${stderr}`)));
  });
  const done = new Promise<void>((resolve) => child.once("close", () => resolve()));
  return {
    done,
    release: async () => {
      try { child.stdin.write("unlock\n"); child.stdin.end(); } catch { /* ya cerrado */ }
      await done;
    },
  };
}

test("TDD bloqueo y errores en memory.db: espera 500 ms al abrir, distingue «ocupada» y «permisos» de «dañada» y se recupera solo", async () => {
  const { root, cleanup } = tmpVault();
  const dbPath = path.join(root, ".kioku", "memory.db");
  try {
    const jInit = await Kioku.open({ root });
    try {
      jInit.memory.remember({ section: "Sobre ti", text: "Es celíaco", essential: true });
    } finally { jInit.close(); }

    // 1) Otro proceso bloquea 500 ms → con espera por defecto (3 s), Kioku.open espera y abre operativa.
    const lock500 = await lockInChild(dbPath, 500);
    const jOk = await Kioku.open({ root });
    try {
      await lock500.done;
      assert.equal(jOk.memory.isAvailable(), true);
      assert.equal(jOk.memory.unavailableReason, null);
      assert.equal(jOk.memory.recall({ query: "celiaco" })[0]?.text, "Es celíaco");
    } finally { jOk.close(); }

    // 2) Otro proceso bloquea más que el busy_timeout → avisa «ocupada» (no «dañada») y se recupera al liberarse.
    const held = await lockInChild(dbPath);
    let store: MemoryStore | null = null;
    try {
      store = new MemoryStore(dbPath, { busyTimeoutMs: 120 });
      assert.equal(store.isAvailable(), false);
      assert.match(store.unavailableReason ?? "", /ocupada/i);
      assert.doesNotMatch(store.unavailableReason ?? "", /dañad/i);
      assert.equal(store.contextFor("celiaco").tokens, 0);

      await held.release();
      assert.equal(store.recall({ query: "celiaco" })[0]?.text, "Es celíaco", "vuelve a abrir en el siguiente uso tras liberarse");
      assert.equal(store.isAvailable(), true);
      assert.equal(store.unavailableReason, null);
    } finally {
      await held.release().catch(() => undefined);
      store?.close();
    }

    // 3) Error de permisos → aviso genérico, nunca dice «dañada».
    chmodSync(dbPath, 0o000);
    try {
      const jPerm = await Kioku.open({ root });
      try {
        assert.equal(jPerm.memory.isAvailable(), false);
        assert.ok(jPerm.memory.unavailableReason);
        assert.doesNotMatch(jPerm.memory.unavailableReason ?? "", /dañad/i);
      } finally { jPerm.close(); }
    } finally {
      chmodSync(dbPath, 0o600);
    }
  } finally {
    if (existsSync(dbPath)) chmodSync(dbPath, 0o600);
    cleanup();
  }
});
