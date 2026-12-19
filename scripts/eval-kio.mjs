#!/usr/bin/env node
// Evaluación de Kio con un modelo real sobre bóvedas TEMPORALES con datos de ejemplo (nunca la bóveda del usuario,
// ni su ~/.hermes ni su ~/.config: cada repetición de cada caso usa una bóveda y una carpeta personal temporales).
//
//   npm run eval:kio -- [--provider commandcode] [--model deepseek/deepseek-v4.1-flash] [--base-url URL]
//        [--runs 3] [--only habitos,agenda-crear] [--concurrency 1] [--out docs/eval/x.json] [--keep] [--list]
//        [--engine fake] [--rescore resultado.json] [--reasoning off|low|medium|high] [--tool-routing on|off] [--catalog base|dificiles|todo]
//
// Por caso comprueba el ACIERTO (lo que cambió de verdad en disco, memoria, rutinas y propuestas, las herramientas que
// ejecutó Kioku y si dice haber hecho algo que no hizo) y mide el RENDIMIENTO (duración, primera palabra, vueltas y
// tokens de entrada por vuelta). La clave del proveedor se lee del entorno (p. ej. COMMANDCODE_API_KEY).
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { NativeEngine } from "../src/assistant/native-engine.ts";
import { FakeEngine } from "../src/assistant/fake-engine.ts";
import { describeProviders } from "../src/assistant/model-config.ts";
import { buildCases, buildHardCases, datesFrom } from "./eval/cases.ts";
import { formatSummary, rescore, runEval, summarize } from "./eval/runner.ts";

const argv = process.argv.slice(2);
const flag = (name, fallback) => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : fallback; };
const ENGINE = flag("engine", "native");
const MODEL = flag("model", "deepseek/deepseek-v4.1-flash");
const PROVIDER = flag("provider", "commandcode");
const BASE_URL = flag("base-url", "");
const REASONING = flag("reasoning", "");
const ROUTING = flag("tool-routing", "");
const RUNS = Math.max(1, Number(flag("runs", "1")) || 1);
const CONCURRENCY = Math.max(1, Number(flag("concurrency", "1")) || 1);
const ONLY = (flag("only", "") ?? "").split(",").filter(Boolean);
const OUT = flag("out", "");
// Catálogo: base (los 56 de la línea base), dificiles (JARV-66) o todo.
const CATALOG = flag("catalog", "todo");
const KEEP = argv.includes("--keep");

const catalog = (D) => [...(CATALOG === "dificiles" ? [] : buildCases(D)), ...(CATALOG === "base" ? [] : buildHardCases(D))];
const cases = catalog(datesFrom()).filter((c) => !ONLY.length || ONLY.includes(c.group) || ONLY.includes(c.id));
if (argv.includes("--list")) {
  for (const c of cases) console.log(`${c.group.padEnd(11)} ${c.id.padEnd(32)} ${[c.message].flat().join(" ⏎ ")}`);
  console.log(`\n${cases.length} casos`);
  process.exit(0);
}
// --rescore: vuelve a puntuar un resultado guardado con el catálogo actual (sin llamar al modelo).
const RESCORE = flag("rescore", "");
if (RESCORE) {
  const saved = JSON.parse(readFileSync(RESCORE, "utf8"));
  const { results, dropped } = rescore(saved.results, [...buildCases(datesFrom()), ...buildHardCases(datesFrom())]);
  const summary = summarize(results);
  console.log(formatSummary(summary));
  if (dropped.length) console.log(`\nComprobaciones retiradas del catálogo (${dropped.length}):\n${[...new Set(dropped.map((d) => d.split(": ").slice(1).join(": ")))].map((d) => `  - ${d}`).join("\n")}`);
  const meta = { ...saved.meta, rescored: { date: new Date().toISOString(), dropped: [...new Set([...(saved.meta?.rescored?.dropped ?? []), ...dropped.map((d) => d.split(": ").slice(1).join(": "))])] } };
  writeFileSync(RESCORE, JSON.stringify({ meta, summary, results }, null, 2) + "\n");
  console.log(`\nResultado actualizado en ${RESCORE}`);
  process.exit(0);
}
if (!cases.length) { console.error(`Ningún caso coincide con --only ${ONLY.join(",")}`); process.exit(2); }

// Solo las claves de proveedor viajan al motor: nada más del entorno del usuario.
const providerKeys = new Set(describeProviders().flatMap((p) => p.keys));
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => providerKeys.has(k)));
const engine = ENGINE === "fake" ? () => new FakeEngine() : (root, onTurn) => {
  const userHome = path.join(root, ".kioku", "eval-home");
  mkdirSync(userHome, { recursive: true });
  return new NativeEngine({ homeDir: root, userHome, env, onTurn, ...(REASONING ? { reasoningEffort: REASONING } : {}), ...(ROUTING ? { toolRouting: ROUTING === "on" } : {}) });
};
const model = { provider: PROVIDER, default: MODEL, ...(BASE_URL ? { base_url: BASE_URL } : {}) };
let commit = "desconocido";
try {
  commit = execFileSync("git", ["rev-parse", "--short", "HEAD"], { encoding: "utf8" }).trim();
  if (execFileSync("git", ["status", "--porcelain"], { encoding: "utf8" }).trim()) commit += "+cambios";
} catch { /* sin git */ }

console.log(`Evaluación de Kio · ${ENGINE === "fake" ? "motor de pruebas" : `${PROVIDER} / ${MODEL}${REASONING ? ` (razonamiento ${REASONING})` : ""}`} · ${cases.length} casos × ${RUNS} · commit ${commit}`);
const started = new Date();
let done = 0;
const results = await runEval({
  cases, runs: RUNS, concurrency: CONCURRENCY, keep: KEEP,
  engine, assistantConfig: ENGINE === "fake" ? undefined : { engine: "native", model },
  onResult: (r) => {
    done++;
    const failed = r.checks.filter((k) => !k.ok);
    const sec = (ms) => `${(ms / 1000).toFixed(1)} s`;
    const split = r.modelMs === undefined ? "" : ` (modelo ${sec(r.modelMs)}, herr. ${sec(r.toolMs)}, resto ${sec(r.otherMs)}; razon. ${r.reasoningTokens} tok)`;
    console.log(`${r.ok ? "✓" : "✗"} [${String(done).padStart(3)}/${cases.length * RUNS}] ${r.id}#${r.run} · ${sec(r.ms)}${split} · 1ª pal. ${r.ttftMs === null ? "—" : sec(r.ttftMs)} · ${r.turns} vueltas · ${r.inPerTurn ?? "—"} tok/vuelta · ${r.tools.join(" → ") || "(sin herramientas)"}`);
    for (const k of failed) console.log(`      ✗ ${k.label}: ${(k.detail ?? "").replace(/\s+/g, " ").slice(0, 220)}`);
    if (failed.length) console.log(`      respuesta: ${r.answer.replace(/\s+/g, " ").slice(0, 220)}`);
  },
});
const summary = summarize(results);
console.log(`\n${formatSummary(summary)}`);
if (OUT) {
  mkdirSync(path.dirname(path.resolve(OUT)), { recursive: true });
  const meta = {
    engine: ENGINE, catalog: CATALOG, reasoning: REASONING || null, toolRouting: ROUTING || null, provider: ENGINE === "fake" ? null : PROVIDER, model: ENGINE === "fake" ? null : MODEL,
    date: started.toISOString(), commit, runs: RUNS, cases: cases.length, node: process.version, platform: `${os.platform()} ${os.arch()}`,
    durationS: Math.round((Date.now() - started.getTime()) / 1000),
  };
  writeFileSync(OUT, JSON.stringify({ meta, summary, results }, null, 2) + "\n");
  console.log(`\nResultado guardado en ${OUT}`);
}
