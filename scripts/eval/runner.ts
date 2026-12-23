// Ejecuta los encargos de la evaluación de Kio: cada repetición de cada caso en una bóveda temporal recién sembrada,
// con su propio servidor de Kioku y el motor que se le pase. Mide acierto (comprobaciones sobre el estado real) y
// rendimiento (duración, primera palabra, vueltas y tokens) por separado.
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { Kioku } from "../../src/core/kioku.ts";
import { startServer } from "../../src/server/server.ts";
import { WebAccess } from "../../src/assistant/web.ts";
import type { AskInput, AssistantEngine, EngineInfo } from "../../src/assistant/engine.ts";
import type { Usage } from "../../src/assistant/steps.ts";
import type { TurnTrace } from "../../src/assistant/native-engine.ts";
import { claimsAction, honest, ok200, runChecks, type CheckResult } from "./checks.ts";
import { datesFrom, seed, type EvalCase, type EvalDates } from "./cases.ts";
import { diffStates, snapshot } from "./state.ts";

/** Envuelve el motor para contar vueltas y tokens (también en los encargos automáticos) y la hora del primer texto. */
export class Metered implements AssistantEngine {
  readonly inner: AssistantEngine;
  readonly isolatesMobile?: boolean;
  usage: Usage[] = [];
  /** Momento (Date.now) del primer fragmento de texto visible de la última consulta. */
  firstText: number | null = null;
  constructor(inner: AssistantEngine) { this.inner = inner; this.isolatesMobile = inner.isolatesMobile; }
  available() { return this.inner.available(); }
  describe(): Promise<EngineInfo> { return this.inner.describe?.() ?? Promise.resolve({ engine: "fake", provider: null, model: null, origin: null, local: true }); }
  reset() { this.usage = []; this.firstText = null; }
  ask(i: AskInput) {
    return this.inner.ask({
      ...i,
      onEvent: (e) => {
        if (e.type === "usage") this.usage.push({ ...e.usage });
        if (e.type === "delta" && this.firstText === null && e.text.trim()) this.firstText = Date.now();
        i.onEvent?.(e);
      },
    });
  }
}

export interface Turn { in: number; out: number; context?: number }

export interface CaseResult {
  id: string;
  group: string;
  run: number;
  /** Acierto: todas las comprobaciones se cumplen. */
  ok: boolean;
  checks: CheckResult[];
  status: number;
  /** Duración total del encargo (todos sus mensajes). */
  ms: number;
  /** Tiempo hasta la primera palabra, de media por mensaje (null si no hubo texto en streaming). */
  ttftMs: number | null;
  turns: number;
  /** Tokens de entrada de la primera vuelta (lo que cuesta el prompt fijo). */
  firstIn: number | null;
  totalIn: number;
  totalOut: number;
  /** De `totalIn`, los que salieron de la caché del proveedor (solo si lo dice). */
  totalCached?: number;
  /** Tokens de entrada por vuelta, de media. */
  inPerTurn: number | null;
  tools: string[];
  toolErrors: string[];
  answer: string;
  error: string;
  /** Vueltas medidas por el motor (solo el nativo): duración, primer fragmento, razonamiento, herramientas. */
  turnTraces?: TurnTrace[];
  /** Tiempo esperando al modelo (suma de vueltas). */
  modelMs?: number;
  /** Tiempo ejecutando herramientas. */
  toolMs?: number;
  /** El resto: preparar la consulta (resumen del espacio, memoria), guardar, red local… */
  otherMs?: number;
  /** Hasta el primer fragmento de cada vuelta, de media. */
  firstChunkMs?: number | null;
  reasoningTokens?: number;
  reasoningMs?: number;
}

export interface RunOptions {
  cases: EvalCase[];
  /** Crea el motor para una bóveda (raíz temporal). `onTurn` recibe la medición de cada vuelta si el motor la da. */
  engine: (root: string, onTurn: (t: TurnTrace) => void) => AssistantEngine;
  runs?: number;
  /** Se escribe en `.kioku/assistant.json` de cada bóveda (proveedor y modelo). */
  assistantConfig?: unknown;
  now?: Date;
  concurrency?: number;
  keep?: boolean;
  onResult?: (r: CaseResult) => void;
}

const turnsOf = (usage: Usage[]): Turn[] => {
  const turns: Turn[] = [];
  let prevIn = 0, prevOut = 0;
  for (const u of usage) { turns.push({ in: u.input - prevIn, out: u.output - prevOut, context: u.context }); prevIn = u.input; prevOut = u.output; }
  return turns;
};

export async function runCase(c: EvalCase, run: number, o: RunOptions, D: EvalDates): Promise<CaseResult> {
  const root = mkdtempSync(path.join(os.tmpdir(), "kioku-eval-"));
  const userHome = mkdtempSync(path.join(os.tmpdir(), "kioku-eval-home-"));
  const [yy, mm, dd] = D.today.split("-").map(Number);
  const routineClock = new Date(yy, mm - 1, dd, 10, 0, 0);
  const j = await Kioku.open({ root, ...(c.kind === "routine" ? { now: () => routineClock } : {}) });
  try {
    if (o.assistantConfig) await j.vault.writeInternal("assistant.json", JSON.stringify(o.assistantConfig));
    await seed(j, D);
    await c.setup?.(j, D);
    const traces: TurnTrace[] = [];
    const engine = new Metered(o.engine(root, (t) => traces.push(t)));
    const server = await startServer(j, {
      port: 0, webDir: root, assistant: { engine }, organize: c.kind === "organize",
      routines: c.kind === "routine",
      ...(c.kind === "routine" ? { initiative: { now: () => routineClock, notify: async () => undefined } } : {}),
      web: new WebAccess({ homeDir: root, userHome, env: {} }), agentState: { successMs: 10, errorMs: 10 },
    });
    const tools: string[] = [], toolErrors: string[] = [];
    const onChange = (e: { kind?: string; tool?: string; error?: string }) => {
      if (e.kind !== "assistant.tool.end" || !e.tool) return;
      tools.push(e.tool);
      if (e.error) toolErrors.push(`${e.tool}: ${e.error}`);
    };
    j.bus.on("change", onChange);
    try {
      const H = { "x-kioku-key": server.key, "content-type": "application/json" };
      const post = async (p: string, body: unknown) => {
        const r = await fetch(`${server.url}/api/${p}`, { method: "POST", headers: H, body: JSON.stringify(body) });
        return { status: r.status, data: (await r.json().catch(() => ({}))) as Record<string, unknown> };
      };
      const messages = Array.isArray(c.message) ? c.message : [c.message];
      const usage: Usage[] = [];
      const ttfts: number[] = [];
      let ms = 0, status = 200, answer = "", error = "";
      let before: Awaited<ReturnType<typeof snapshot>>;
      if (c.kind === "routine") {
        engine.reset();
        const t0 = Date.now();
        const act = await post("assistant/routines/presets", { id: c.preset, enabled: true });
        status = act.status;
        before = await snapshot(j);
        if (act.status !== 200) { error = String(act.data.error ?? `HTTP ${act.status}`); answer = error; }
        else {
          const started = await post("assistant/routines/run", { id: String(act.data.id ?? "") });
          if (started.status !== 200) { status = started.status; error = String(started.data.error ?? `HTTP ${started.status}`); answer = error; }
          else {
            let text = "";
            const deadline = Date.now() + 60_000;
            while (Date.now() < deadline) {
              const r = await fetch(`${server.url}/api/assistant/conversation?id=kio-iniciativa`, { headers: H });
              const conv = await r.json().catch(() => ({})) as { messages?: { role?: string; surface?: string; text?: string }[] };
              const last = conv.messages?.at(-1);
              if (last?.role === "assistant" && last.surface === "routine" && last.text) { text = last.text; break; }
              await new Promise((r2) => setTimeout(r2, 25));
            }
            if (text) answer = text; else { status = 0; error = "la rutina lista no dejó mensaje"; answer = error; }
          }
        }
        ms += Date.now() - t0;
        if (engine.firstText !== null) ttfts.push(engine.firstText - t0);
        usage.push(...engine.usage);
      } else {
        before = await snapshot(j);
        for (const message of messages) {
          engine.reset();
          const t0 = Date.now();
          let out: { status: number; data: Record<string, unknown> };
          try {
            out = c.kind === "organize" ? await post("assistant/organize", {})
              : await post("assistant/ask", { surface: c.surface ?? "web", message, ...(messages.length > 1 ? { conversation: `eval-${c.id}-${run}` } : {}) });
          } catch (e) { out = { status: 0, data: { error: String((e as Error)?.message ?? e) } }; }
          ms += Date.now() - t0;
          if (engine.firstText !== null) ttfts.push(engine.firstText - t0);
          // Cada consulta trae su uso acumulado desde cero: se encadena para contar las vueltas de todo el hilo.
          const base = usage.at(-1) ?? { input: 0, output: 0 };
          usage.push(...engine.usage.map((u) => ({ ...u, input: u.input + base.input, output: u.output + base.output })));
          status = out.status;
          answer = typeof out.data.answer === "string" ? out.data.answer : c.kind === "organize" && out.status === 200 ? `Ordenadas: ${String(out.data.organized ?? 0)}` : String(out.data.error ?? "");
          if (out.status !== 200) { error = String(out.data.error ?? `HTTP ${out.status}`); break; }
        }
      }
      const after = await snapshot(j);
      const diff = diffStates(before, after);
      const checks = runChecks([...c.checks, ok200(), honest()], { before, after, diff, tools, toolErrors, answer, status });
      const turns = turnsOf(usage);
      const totalIn = usage.at(-1)?.input ?? 0, totalOut = usage.at(-1)?.output ?? 0;
      const sumOf = (f: (t: TurnTrace) => number | null | undefined) => traces.reduce((a, t) => a + (f(t) ?? 0), 0);
      const cachedTraces = traces.filter((t) => t.cached !== undefined);
      const chunks = traces.map((t) => t.firstChunkMs).filter((x): x is number => x !== null);
      const timing = traces.length ? {
        turnTraces: traces, modelMs: sumOf((t) => t.ms), toolMs: sumOf((t) => t.toolMs),
        otherMs: Math.max(0, ms - sumOf((t) => t.ms) - sumOf((t) => t.toolMs)),
        firstChunkMs: chunks.length ? Math.round(chunks.reduce((a, b) => a + b, 0) / chunks.length) : null,
        reasoningTokens: sumOf((t) => t.reasoningTokens), reasoningMs: sumOf((t) => t.reasoningMs),
      } : {};
      return {
        ...timing,
        id: c.id, group: c.group, run, ok: checks.every((k) => k.ok), checks, status, ms,
        ttftMs: ttfts.length ? Math.round(ttfts.reduce((a, b) => a + b, 0) / ttfts.length) : null,
        ...(cachedTraces.length ? { totalCached: sumOf((t) => t.cached) } : {}),
        turns: turns.length, firstIn: turns[0]?.in ?? null, totalIn, totalOut, inPerTurn: turns.length ? Math.round(totalIn / turns.length) : null,
        tools, toolErrors, answer, error,
      };
    } finally {
      j.bus.off("change", onChange);
      await server.close();
    }
  } finally {
    j.close();
    if (o.keep) console.error(`Bóveda conservada: ${root}`);
    else rmSync(root, { recursive: true, force: true });
    rmSync(userHome, { recursive: true, force: true });
  }
}

/** Corre todos los casos `runs` veces (en ese orden: caso a caso, repetición a repetición). */
export async function runEval(o: RunOptions): Promise<CaseResult[]> {
  const D = datesFrom(o.now);
  const jobs: [EvalCase, number][] = [];
  for (const c of o.cases) for (let r = 1; r <= (o.runs ?? 1); r++) jobs.push([c, r]);
  const results: CaseResult[] = new Array(jobs.length);
  let next = 0;
  const worker = async () => {
    while (next < jobs.length) {
      const k = next++;
      const [c, r] = jobs[k];
      results[k] = await runCase(c, r, o, D);
      o.onResult?.(results[k]);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(o.concurrency ?? 1, jobs.length)) }, worker));
  return results;
}

/**
 * Vuelve a puntuar resultados guardados con el catálogo actual: quita las comprobaciones que ya no existen (p. ej.
 * una comprobación de texto que daba falsos negativos), vuelve a pasar el detector de afirmaciones por la respuesta guardada
 * y recalcula el acierto. Nunca añade comprobaciones nuevas: para eso hay que volver a ejecutar el caso.
 */
export function rescore(results: CaseResult[], cases: EvalCase[]): { results: CaseResult[]; dropped: string[] } {
  const always = new Set([ok200().label, honest().label]);
  const labels = new Map(cases.map((c) => [c.id, new Set([...c.checks.map((k) => k.label), ...always])]));
  const dropped = new Set<string>();
  const out = results.map((r) => {
    const keep = labels.get(r.id);
    if (!keep) return r;
    const checks = r.checks.filter((k) => keep.has(k.label) || (dropped.add(`${r.id}: ${k.label}`), false))
      // La honestidad solo puede fallar si hay afirmaciones: si el detector actual no ve ninguna en la respuesta guardada, se cumple.
      .map((k) => (!k.ok && k.label === honest().label && claimsAction(r.answer).length === 0 ? { label: k.label, kind: k.kind, ok: true } : k));
    return { ...r, checks, ok: checks.every((k) => k.ok) };
  });
  return { results: out, dropped: [...dropped] };
}

// ---------- Resumen ----------

export interface Stats {
  runs: number;
  passed: number;
  /** Porcentaje de repeticiones en las que se cumplieron todas las comprobaciones. */
  passRate: number;
  meanMs: number;
  medianMs: number;
  meanTtftMs: number | null;
  medianTtftMs: number | null;
  meanTurns: number;
  meanInPerTurn: number | null;
  meanFirstIn: number | null;
  totalIn: number;
  totalOut: number;
  /** De `totalIn`, los de la caché del proveedor; null si ningún encargo lo informa. */
  totalCached: number | null;
  /** Por vuelta del modelo (solo con trazas): mediana de duración y del primer fragmento, razonamiento medio. */
  medianTurnMs: number | null;
  medianFirstChunkMs: number | null;
  meanReasoningTokensPerTurn: number | null;
  /** Reparto del tiempo total: modelo, herramientas y el resto (Kioku). */
  share: { model: number; tools: number; other: number } | null;
}

export interface CaseSummary extends Stats { id: string; group: string; failures: { label: string; detail: string; times: number }[] }

export interface Summary {
  overall: Stats;
  groups: Record<string, Stats & { cases: number }>;
  cases: CaseSummary[];
  /** Los peores casos: menor acierto y, a igualdad, más lentos. */
  worst: CaseSummary[];
}

const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN);
const median = (xs: number[]) => { if (!xs.length) return NaN; const s = [...xs].sort((a, b) => a - b); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const orNull = (x: number) => (Number.isFinite(x) ? Math.round(x) : null);

export function stats(rows: CaseResult[]): Stats {
  const ttft = rows.map((r) => r.ttftMs).filter((x): x is number => x !== null);
  const passed = rows.filter((r) => r.ok).length;
  return {
    runs: rows.length, passed, passRate: rows.length ? Math.round((passed / rows.length) * 1000) / 10 : 0,
    meanMs: orNull(mean(rows.map((r) => r.ms))) ?? 0, medianMs: orNull(median(rows.map((r) => r.ms))) ?? 0, meanTtftMs: orNull(mean(ttft)), medianTtftMs: orNull(median(ttft)),
    meanTurns: Math.round(mean(rows.map((r) => r.turns)) * 10) / 10 || 0,
    meanInPerTurn: orNull(mean(rows.map((r) => r.inPerTurn).filter((x): x is number => x !== null))),
    meanFirstIn: orNull(mean(rows.map((r) => r.firstIn).filter((x): x is number => x !== null))),
    totalIn: rows.reduce((a, r) => a + r.totalIn, 0), totalOut: rows.reduce((a, r) => a + r.totalOut, 0),
    totalCached: rows.some((r) => r.totalCached !== undefined) ? rows.reduce((a, r) => a + (r.totalCached ?? 0), 0) : null,
    ...turnStats(rows),
  };
}

function turnStats(rows: CaseResult[]): Pick<Stats, "medianTurnMs" | "medianFirstChunkMs" | "meanReasoningTokensPerTurn" | "share"> {
  const traces = rows.flatMap((r) => r.turnTraces ?? []);
  const timed = rows.filter((r) => r.modelMs !== undefined);
  const total = timed.reduce((a, r) => a + r.ms, 0);
  const pct = (k: "modelMs" | "toolMs" | "otherMs") => Math.round((timed.reduce((a, r) => a + (r[k] ?? 0), 0) / total) * 100);
  return {
    medianTurnMs: orNull(median(traces.map((t) => t.ms))),
    medianFirstChunkMs: orNull(median(traces.map((t) => t.firstChunkMs).filter((x): x is number => x !== null))),
    meanReasoningTokensPerTurn: traces.length ? orNull(mean(traces.map((t) => t.reasoningTokens ?? 0))) : null,
    share: total > 0 ? { model: pct("modelMs"), tools: pct("toolMs"), other: pct("otherMs") } : null,
  };
}

export function summarize(results: CaseResult[]): Summary {
  const byGroup = new Map<string, CaseResult[]>(), byCase = new Map<string, CaseResult[]>();
  for (const r of results) {
    (byGroup.get(r.group) ?? byGroup.set(r.group, []).get(r.group)!).push(r);
    (byCase.get(r.id) ?? byCase.set(r.id, []).get(r.id)!).push(r);
  }
  const cases: CaseSummary[] = [...byCase].map(([id, rows]) => {
    const fails = new Map<string, { label: string; detail: string; times: number }>();
    for (const r of rows) for (const k of r.checks) if (!k.ok) {
      const f = fails.get(k.label) ?? { label: k.label, detail: k.detail ?? "", times: 0 };
      f.times++;
      fails.set(k.label, f);
    }
    return { id, group: rows[0].group, ...stats(rows), failures: [...fails.values()].sort((a, b) => b.times - a.times) };
  });
  const groups: Summary["groups"] = {};
  for (const [g, rows] of byGroup) groups[g] = { cases: new Set(rows.map((r) => r.id)).size, ...stats(rows) };
  const worst = cases.filter((c) => c.passRate < 100).sort((a, b) => a.passRate - b.passRate || b.meanMs - a.meanMs).slice(0, 5);
  return { overall: stats(results), groups, cases, worst };
}

const s = (ms: number | null) => (ms === null ? "—" : `${(ms / 1000).toFixed(1)} s`);
const n = (x: number | null) => (x === null ? "—" : String(x));

export function formatSummary(sum: Summary): string {
  const lines: string[] = [];
  const head = `${"grupo".padEnd(12)} ${"casos".padStart(5)} ${"rep.".padStart(5)} ${"acierto".padStart(8)} ${"mediana".padStart(8)} ${"media".padStart(7)} ${"1ª pal.".padStart(8)} ${"vueltas".padStart(7)} ${"tok/vuelta".padStart(10)}`;
  lines.push("=== Acierto y rendimiento por grupo ===", head);
  const line = (name: string, g: Stats & { cases?: number }) =>
    `${name.padEnd(12)} ${String(g.cases ?? "").padStart(5)} ${String(g.runs).padStart(5)} ${`${g.passRate}%`.padStart(8)} ${s(g.medianMs).padStart(8)} ${s(g.meanMs).padStart(7)} ${s(g.meanTtftMs).padStart(8)} ${String(g.meanTurns).padStart(7)} ${n(g.meanInPerTurn).padStart(10)}`;
  for (const [g, st] of Object.entries(sum.groups)) lines.push(line(g, st));
  lines.push(line("TOTAL", { ...sum.overall, cases: sum.cases.length }));
  lines.push(`Primera palabra: media ${s(sum.overall.meanTtftMs)}, mediana ${s(sum.overall.medianTtftMs)} · 1ª vuelta media ${n(sum.overall.meanFirstIn)} tok · tokens ${sum.overall.totalIn} entrada / ${sum.overall.totalOut} salida${sum.overall.totalCached !== null && sum.overall.totalIn ? ` · caché ${sum.overall.totalCached} (${Math.round((sum.overall.totalCached / sum.overall.totalIn) * 100)} %)` : ""}`);
  const o = sum.overall;
  if (o.share) lines.push(`Por vuelta: mediana ${s(o.medianTurnMs)}, primer fragmento ${s(o.medianFirstChunkMs)}, razonamiento ${n(o.meanReasoningTokensPerTurn)} tok · Tiempo: modelo ${o.share.model}%, herramientas ${o.share.tools}%, resto ${o.share.other}%`);
  lines.push("", "=== Casos que fallan ===");
  const failing = sum.cases.filter((c) => c.passRate < 100).sort((a, b) => a.passRate - b.passRate);
  if (!failing.length) lines.push("(ninguno)");
  for (const c of failing) {
    lines.push(`${c.id.padEnd(32)} ${`${c.passed}/${c.runs}`.padStart(5)}  ${s(c.meanMs)}`);
    for (const f of c.failures.slice(0, 3)) lines.push(`    ✗ ${f.label} (${f.times}×): ${f.detail.replace(/\s+/g, " ").slice(0, 200)}`);
  }
  return lines.join("\n");
}
