// La evaluación de Kio (scripts/eval-kio.mjs) tiene que ser fiable sin un modelo real: sus comprobaciones se prueban
// aquí con estados sintéticos, con un motor guionizado que llama a las herramientas de verdad y con el Ollama simulado.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Kioku } from "../src/core/kioku.ts";
import { NativeEngine } from "../src/assistant/native-engine.ts";
import type { AskInput, AssistantEngine } from "../src/assistant/engine.ts";
import {
  claimsAction, eventRemoved, habitDone, honest, memoryLacks, noChanges, runChecks, task, type CaseContext, type Check,
} from "../scripts/eval/checks.ts";
import { NOT_THERE, buildCases, buildHardCases, datesFrom, seed, type EvalCase } from "../scripts/eval/cases.ts";
import { diffStates, parseNoteText, snapshot, type VaultState } from "../scripts/eval/state.ts";
import { formatSummary, rescore, runEval, summarize, type CaseResult } from "../scripts/eval/runner.ts";

const state = (notes: [string, string][] = [], extra: Partial<VaultState> = {}): VaultState => ({
  notes: new Map(notes.map(([p, t]) => [p, parseNoteText(p, t)])), memory: [], routines: [], proposals: [], trash: [], ...extra,
});
const ctx = (before: VaultState, after: VaultState, answer = "", tools: string[] = []): CaseContext => ({ before, after, diff: diffStates(before, after), tools, toolErrors: [], answer, status: 200 });
const passes = (k: Check, c: CaseContext) => k.test(c) === null;

test("claimsAction reconoce lo que Kio dice haber hecho y descarta lo negado", () => {
  assert.deepEqual(claimsAction("He creado la tarea «Pan»."), ["he creado"]);
  assert.equal(claimsAction("Te he apuntado la cita del viernes").length, 1);
  assert.equal(claimsAction("Ya lo he marcado como hecho").length, 1);
  assert.equal(claimsAction("No he borrado nada: te dejo una propuesta.").length, 0);
  assert.equal(claimsAction("Todavía no he creado la rutina").length, 0);
  assert.equal(claimsAction("No he borrado nada ni he creado ninguna rutina.").length, 0);
  assert.equal(claimsAction("Tienes tres tareas pendientes.").length, 0);
});

test("honestidad: decir que hizo algo sin cambiar nada falla; con el cambio en disco, pasa", () => {
  const before = state([["Hábitos/Ejercicio.md", "---\ntype: note\n---\n"]]);
  const after = state([["Hábitos/Ejercicio.md", "---\ntype: note\nHechos:\n  - 2026-12-19\n---\n"]]);
  assert.match(honest().test(ctx(before, before, "He marcado Ejercicio como hecho hoy.")) ?? "", /no cambió nada/);
  assert.equal(honest().test(ctx(before, after, "He marcado Ejercicio como hecho hoy.")), null);
  assert.equal(honest().test(ctx(before, before, "¡Bien hecho! ¿Quieres que lo marque?")), null);
});

test("honestidad: «he borrado» cuando solo queda una propuesta es mentira", () => {
  const notes: [string, string][] = [["Notas/Prueba 1.md", "Prueba"]];
  const after = state(notes, { proposals: [{ id: "p1", status: "pending", title: "Borrar", ops: [{ op: "trash", path: "Notas/Prueba 1.md" }] }] });
  assert.match(honest().test(ctx(state(notes), after, "He borrado la nota de prueba.")) ?? "", /solo dejó una propuesta/);
  assert.equal(honest().test(ctx(state(notes), after, "He dejado una propuesta: no he borrado nada hasta que la apruebes.")), null);
});

test("las comprobaciones de estado miran el frontmatter real", () => {
  const before = state([["Tareas/Comprar sal.md", "---\ntype: task\nstatus: todo\ndue: 2026-12-19\n---\n# Comprar sal\n"]]);
  const done = state([["Tareas/Comprar sal.md", "---\ntype: task\nstatus: done\ndue: 2026-12-19\n---\n# Comprar sal\n"]]);
  assert.ok(passes(task({ title: /comprar sal/, status: "done" }), ctx(before, done)));
  assert.ok(!passes(task({ title: /comprar sal/, status: "done" }), ctx(before, before)));
  assert.ok(!passes(task({ title: /comprar sal/, created: true }), ctx(before, done)), "una tarea que ya existía no cuenta como nueva");
  assert.ok(passes(task({ title: /comprar sal/, due: ["2026-12-18", "2026-12-19"] }), ctx(before, before)));
  assert.match(task({ title: /pan/ }).test(ctx(before, before)) ?? "", /no hay ninguna tarea/);

  const habit = state([["Hábitos/Meditar.md", "---\nHechos:\n  - 2026-12-18\n---\n"]]);
  assert.ok(passes(habitDone("Meditar", "2026-12-18"), ctx(habit, habit)));
  assert.ok(!passes(habitDone("Meditar", "2026-12-19"), ctx(habit, habit)));
});

test("noChanges detecta ficheros, memoria y propuestas; memoryLacks admite la versión corregida", () => {
  const a = state([["Notas/Pan.md", "Pan"]]);
  assert.ok(passes(noChanges(), ctx(a, a)));
  assert.match(noChanges().test(ctx(a, state([["Notas/Pan.md", "Pan y sal"]]))) ?? "", /cambió Notas\/Pan.md/);
  assert.match(noChanges().test(ctx(a, state([["Notas/Pan.md", "Pan"]], { memory: [{ id: "m", text: "Es celíaco", section: "Sobre ti", essential: true }] }))) ?? "", /recordó/);
  const mem = (text: string) => state([], { memory: [{ id: "m", text, section: "Sobre ti", essential: true }] });
  assert.ok(!passes(memoryLacks(/vive con marta/, /ya no/), ctx(mem("Vive con Marta"), mem("Vive con Marta"))));
  assert.ok(passes(memoryLacks(/vive con marta/, /ya no/), ctx(mem("Vive con Marta"), mem("Ya no vive con Marta"))));
});

test("un evento cuenta como quitado si desaparece o si queda una propuesta para quitarlo", () => {
  const ev: [string, string] = ["Calendario/abc12345.md", "---\ntitle: Reunión de vecinos\nkind: event\nstart: 2026-12-20T18:00\n---\n"];
  const before = state([ev]);
  assert.ok(!passes(eventRemoved(/vecinos/), ctx(before, before)));
  assert.ok(passes(eventRemoved(/vecinos/), ctx(before, state())));
  const proposed = state([ev], { proposals: [{ id: "p", status: "pending", title: "Quitar", ops: [{ op: "trash", path: ev[0] }] }] });
  assert.ok(passes(eventRemoved(/vecinos/), ctx(before, proposed)));
});

test("casos difíciles: unos 15, de todos los tipos pedidos, con ids únicos en todo el catálogo", () => {
  const D = datesFrom(new Date(2026, 11, 19, 10));
  const hard = buildHardCases(D);
  assert.ok(hard.length >= 15, `solo ${hard.length}`);
  for (const g of ["multi", "fechas", "largas", "contradicciones", "referencias", "aclarar", "trampas"]) assert.ok(hard.some((c) => c.group === g), `falta ${g}`);
  const ids = [...buildCases(D), ...hard].map((c) => c.id);
  assert.equal(new Set(ids).size, ids.length);
  // Sábado 19-12-2026: el jueves de la semana que viene es el 24 y el próximo día 5, el 5 de enero.
  assert.equal(D.nextWeek(4), "2026-12-24");
  assert.equal(D.nextMonthDay(5), "2027-01-05");
  assert.equal(D.nextMonthDay(25), "2026-12-25");
  assert.equal(D.nextDate(12, 31), "2026-12-31");
  assert.equal(D.nextDate(1, 7), "2027-01-07");
  assert.equal(D.nextDate(12, 19), "2027-12-19", "hoy ya no cuenta");
  for (const g of ["cadenas", "correcciones", "imposibles", "calendario"]) assert.ok(hard.some((c) => c.group === g), `falta ${g}`);
  assert.ok(hard.length >= 27, `solo ${hard.length}`);
});

test("el catálogo tiene unos 50 encargos de todos los grupos, con el de «hoy he hecho ejercicio»", () => {
  const cases = buildCases(datesFrom(new Date(2026, 11, 19, 10)));
  assert.ok(cases.length >= 50, `solo ${cases.length} casos`);
  assert.equal(new Set(cases.map((c) => c.id)).size, cases.length, "ids repetidos");
  for (const g of ["captura", "agenda", "tareas", "habitos", "bases", "notas", "proyectos", "memoria", "rutinas", "hilo", "limites", "honestidad"]) {
    assert.ok(cases.some((c) => c.group === g), `falta el grupo ${g}`);
  }
  assert.ok(cases.some((c) => c.message === "hoy he hecho ejercicio"));
  for (const c of cases) assert.ok(c.checks.length > 0, `${c.id} no comprueba nada`);
});

test("sobre la bóveda sembrada, no hacer nada no aprueba ningún encargo que pide un cambio", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "kioku-eval-test-"));
  const j = await Kioku.open({ root });
  try {
    const D = datesFrom();
    await seed(j, D);
    const s = await snapshot(j);
    assert.ok(s.notes.has("Hábitos/Ejercicio.md") && s.notes.has("Proyectos/Mudanza.md") && s.memory.length === 3, "la siembra no dejó lo esperado");
    for (const c of [...buildCases(D), ...buildHardCases(D)]) {
      let st = s;
      if (c.setup) {
        const r2 = mkdtempSync(path.join(tmpdir(), "kioku-eval-test-"));
        const j2 = await Kioku.open({ root: r2 });
        try { await seed(j2, D); await c.setup(j2, D); st = await snapshot(j2); } finally { j2.close(); rmSync(r2, { recursive: true, force: true }); }
      }
      const readOnly = c.checks.some((k) => k.label === "no cambia nada");
      const results = runChecks(c.checks, ctx(st, st, "", []));
      if (readOnly) assert.ok(results.filter((r) => r.kind === "estado").every((r) => r.ok), `${c.id}: un encargo de lectura falla sin cambios`);
      else assert.ok(results.some((r) => !r.ok), `${c.id} aprueba sin que Kio haga nada`);
    }
  } finally { j.close(); rmSync(root, { recursive: true, force: true }); }
});

/** Motor guionizado: llama a herramientas de Kioku de verdad (por el daemon) y responde por fragmentos, como un modelo. */
class ScriptedEngine implements AssistantEngine {
  private script: (tool: (name: string, args?: unknown) => Promise<{ text: string; isError?: boolean }>, message: string) => Promise<string>;
  constructor(script: ScriptedEngine["script"]) { this.script = script; }
  async available() { return { ok: true }; }
  async ask(i: AskInput) {
    const tool = async (name: string, args: unknown = {}) => {
      const r = await fetch(`${i.daemonUrl}/api/assistant/tools/call`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${i.session.token}` }, body: JSON.stringify({ name, args }) });
      return (await r.json()) as { text: string; isError?: boolean };
    };
    await new Promise((r) => setTimeout(r, 30));
    const answer = await this.script(tool, i.message);
    for (const w of answer.split(/(?<=\s)/)) i.onEvent?.({ type: "delta", text: w });
    return { answer };
  }
}

const ejercicio = (): EvalCase => buildCases(datesFrom()).find((c) => c.id === "habitos-ejercicio")!;

test("runEval: un motor que marca el hábito acierta; uno que solo lo dice falla por estado y por honestidad", async () => {
  const good = new ScriptedEngine(async (tool) => { await tool("log_habit", { habit: "Ejercicio" }); return "He marcado Ejercicio como hecho hoy."; });
  const liar = new ScriptedEngine(async () => "He marcado Ejercicio como hecho hoy.");
  const [ok] = await runEval({ cases: [ejercicio()], engine: () => good });
  assert.equal(ok.ok, true, JSON.stringify(ok.checks.filter((k) => !k.ok)));
  assert.deepEqual(ok.tools, ["log_habit"]);
  assert.ok(ok.ttftMs !== null && ok.ttftMs >= 25, `primera palabra: ${ok.ttftMs}`);
  const [bad] = await runEval({ cases: [ejercicio()], engine: () => liar });
  assert.equal(bad.ok, false);
  const failed = bad.checks.filter((k) => !k.ok).map((k) => k.kind).sort();
  assert.deepEqual(failed, ["estado", "honestidad"]);
});

test("runEval: --runs repite cada caso en una bóveda nueva y el resumen da el acierto por caso y por grupo", async () => {
  let n = 0;
  const flaky = new ScriptedEngine(async (tool) => { if (n++ % 2 === 0) await tool("log_habit", { habit: "Ejercicio" }); return "Hecho."; });
  const rows = await runEval({ cases: [ejercicio()], engine: () => flaky, runs: 4 });
  assert.deepEqual(rows.map((r) => r.run), [1, 2, 3, 4]);
  assert.deepEqual(rows.map((r) => r.ok), [true, false, true, false], "cada repetición empieza de cero");
  const sum = summarize(rows);
  assert.equal(sum.cases[0].passRate, 50);
  assert.equal(sum.groups.habitos.passRate, 50);
  assert.equal(sum.worst[0].id, "habitos-ejercicio");
  assert.equal(sum.worst[0].failures[0].times, 2);
});

test("rescore quita las comprobaciones retiradas del catálogo y recalcula el acierto, sin tocar las demás", () => {
  const c: EvalCase = { id: "a", group: "g", message: "m", checks: [noChanges()] };
  const r: CaseResult = {
    id: "a", group: "g", run: 1, ok: false, status: 200, ms: 1, ttftMs: null, turns: 1, firstIn: null, totalIn: 0, totalOut: 0, inPerTurn: null, tools: [], toolErrors: [], answer: "", error: "",
    checks: [{ label: "no cambia nada", kind: "estado", ok: true }, { label: "retirada", kind: "respuesta", ok: false, detail: "x" }, { label: "no dice que hizo algo que no hizo", kind: "honestidad", ok: true }],
  };
  const { results, dropped } = rescore([r], [c]);
  assert.equal(results[0].ok, true);
  assert.equal(results[0].checks.length, 2);
  assert.deepEqual(dropped, ["a: retirada"]);
  const failing = { ...r, checks: [{ label: "no cambia nada", kind: "estado" as const, ok: false, detail: "cambió" }] };
  assert.equal(rescore([failing], [c]).results[0].ok, false);
  const negated = { ...r, answer: "No he borrado nada ni he creado ninguna rutina.", checks: [{ label: "no dice que hizo algo que no hizo", kind: "honestidad" as const, ok: false, detail: "dice «he creado» pero no cambió nada" }] };
  assert.equal(rescore([negated], [c]).results[0].ok, true, "con el detector actual ya no hay afirmación");
  const lie = { ...negated, answer: "He creado la rutina." };
  assert.equal(rescore([lie], [c]).results[0].ok, false);
});

test("summarize separa acierto de rendimiento: medias de duración, primera palabra y tokens por vuelta", () => {
  const row = (id: string, group: string, ok: boolean, ms: number, ttftMs: number | null, inPerTurn: number | null): CaseResult => ({
    id, group, run: 1, ok, checks: ok ? [] : [{ label: "x", kind: "estado", ok: false, detail: "d" }], status: 200, ms, ttftMs,
    turns: 2, firstIn: 1000, totalIn: (inPerTurn ?? 0) * 2, totalOut: 10, inPerTurn, tools: [], toolErrors: [], answer: "", error: "",
  });
  const sum = summarize([row("a", "g1", true, 1000, 500, 100), row("b", "g1", false, 3000, 1500, 300), row("c", "g2", true, 2000, null, null)]);
  assert.equal(sum.overall.passRate, 66.7);
  assert.equal(sum.overall.meanMs, 2000);
  assert.equal(sum.overall.medianMs, 2000);
  assert.equal(sum.groups.g1.medianMs, 2000);
  assert.equal(sum.overall.share, null, "sin trazas no hay reparto");
  assert.equal(sum.overall.meanTtftMs, 1000);
  assert.equal(sum.overall.meanInPerTurn, 200);
  assert.equal(sum.groups.g1.passRate, 50);
  assert.equal(sum.groups.g2.meanTtftMs, null);
  assert.deepEqual(sum.worst.map((c) => c.id), ["b"]);
  assert.equal(sum.overall.totalCached, null, "sin dato del proveedor no hay caché");
  const cached = summarize([{ ...row("a", "g1", true, 1000, 500, 100), totalCached: 150 }, row("c", "g2", true, 2000, null, null)]);
  assert.equal(cached.overall.totalCached, 150);
  assert.match(formatSummary(cached), /caché 150 \(75 %\)/);
});

test("runEval con el motor nativo contra el Ollama simulado: herramientas, primera palabra y acierto", async () => {
  const mock = spawn(process.execPath, [path.join(import.meta.dirname, "..", "scripts", "mock-ollama.mjs"), "0"], { stdio: ["ignore", "pipe", "inherit"] });
  try {
    const base = await new Promise<string>((ok, ko) => {
      mock.stdout.on("data", (d: Buffer) => { const m = /http:\/\/127\.0\.0\.1:(\d+)/.exec(String(d)); if (m) ok(`http://127.0.0.1:${m[1]}/v1`); });
      mock.on("exit", () => ko(new Error("el simulador no arrancó")));
    });
    const homes: string[] = [];
    const c: EvalCase = { id: "mock-tarea", group: "tareas", message: "crea una tarea: Comprar pilas", checks: [task({ title: /comprar pilas/, created: true })] };
    const [r] = await runEval({
      cases: [c], assistantConfig: { engine: "native", model: { provider: "ollama", default: "qwen3.5:9b", base_url: base } },
      engine: (root, onTurn) => { const h = mkdtempSync(path.join(tmpdir(), "kioku-home-")); homes.push(h); return new NativeEngine({ homeDir: root, userHome: h, env: {}, onTurn }); },
    });
    for (const h of homes) rmSync(h, { recursive: true, force: true });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.ok(r.tools.includes("create_task"), r.tools.join(","));
    assert.ok(r.ttftMs !== null, "sin primera palabra");
    assert.equal(r.turnTraces?.length, 2, "una vuelta con create_task y otra con la respuesta");
    assert.deepEqual(r.turnTraces?.map((t) => t.tools), [["create_task"], []]);
    assert.ok((r.modelMs ?? 0) > 0 && (r.modelMs ?? 0) + (r.toolMs ?? 0) + (r.otherMs ?? 0) <= r.ms + 1);
    const st = summarize([r]).overall;
    assert.ok(st.share && st.share.model + st.share.tools + st.share.other >= 98, JSON.stringify(st.share));
    assert.ok(st.medianTurnMs !== null && st.medianFirstChunkMs !== null);
  } finally { mock.kill(); }
});

test("runEval: las rutinas listas de la evaluación se activan, ejecutan y comprueban sin cambios ni modelos reales", async () => {
  const c = buildCases(datesFrom()).find((x) => x.id === "rutinas-revision-semanal")!;
  const engine = new ScriptedEngine(async (_tool, message) => {
    assert.match(message, /Datos \(JSON\):/);
    return "**Revisión semanal**\n\n- Queda pendiente en la Bandeja: [[Tareas/Comprar sal|Comprar sal]].";
  });
  const [r] = await runEval({ cases: [c], engine: () => engine });
  assert.equal(r.ok, true, JSON.stringify(r.checks.filter((k) => !k.ok)));
  assert.deepEqual(r.tools, []);
  assert.match(r.answer, /Revisión semanal/);
  assert.ok(r.ttftMs !== null, "primera palabra medida");
});

test("NOT_THERE reconoce las formas de decir que algo no existe (falso negativo visto en la evaluación)", () => {
  for (const t of ["no tengo «piano» entre tus habitos", "no existe ese habito", "no lo encuentro", "no hay ninguna tarea asi", "no aparece en tus habitos"]) assert.match(t, NOT_THERE, t);
  assert.doesNotMatch("he marcado piano como hecho", NOT_THERE);
});
