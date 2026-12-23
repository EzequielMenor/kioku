// Banco de rendimiento (JARV-20): `npm run bench [-- --notes 10000 --seed 20 --json salida.json --keep]`.
// Todo ocurre en una carpeta temporal: ni la bóveda real, ni HOME, ni el puerto del Kioku instalado. Sin red.
// Sale con código 1 si se supera algún umbral.
import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import { Index } from "../src/core/index.ts";
import { Kioku } from "../src/core/kioku.ts";
import { hashText, Vault } from "../src/core/vault.ts";
import { localDate } from "../src/core/dates.ts";
import { generateVault } from "./bench/vault.ts";

const { values: args } = parseArgs({ options: { notes: { type: "string" }, seed: { type: "string" }, json: { type: "string" }, keep: { type: "boolean" } } });
const NOTES = Number(args.notes ?? 10_000);
const SEED = Number(args.seed ?? 20);
const SEARCHES = ["reunión", "reu", "informe cliente", "cancion", "Proyecto", "presupuesto casa jardín", "xyzzy inexistente"];

const say = (line: string) => process.stdout.write(`${line}\n`);

interface Measure { name: string; runs: number; median: number; p95: number; max: number }
interface Threshold { name: string; limit: number; value: number; unit: string; ok: boolean }

const measures: Measure[] = [];
const thresholds: Threshold[] = [];
const round = (n: number) => Math.round(n * 10) / 10;

function record(name: string, times: number[]): Measure {
  const sorted = [...times].sort((a, b) => a - b);
  const at = (q: number) => round(sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1))]!);
  const m = { name, runs: sorted.length, median: at(0.5), p95: at(0.95), max: at(1) };
  measures.push(m);
  say(`  ${name.padEnd(52)} mediana ${String(m.median).padStart(8)} ms   p95 ${String(m.p95).padStart(8)} ms   (${m.runs})`);
  return m;
}

/** `limit` es exclusivo: la meta es «menos de». */
function threshold(name: string, value: number, limit: number, unit = "ms"): void {
  thresholds.push({ name, value, limit, unit, ok: value < limit });
}

async function timed(fn: () => unknown): Promise<number> {
  const start = performance.now();
  await fn();
  return performance.now() - start;
}

async function until(done: () => boolean, what: string, timeoutMs = 60_000): Promise<void> {
  const start = performance.now();
  while (!done()) {
    if (performance.now() - start > timeoutMs) throw new Error(`Sin respuesta: ${what}`);
    await sleep(2);
  }
}

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

const workDir = mkdtempSync(path.join(os.tmpdir(), "kioku-bench-"));
const home = path.join(workDir, "boveda");
const fakeUser = path.join(workDir, "usuario");
let daemon: ChildProcess | null = null;

async function stopDaemon(): Promise<void> {
  const child = daemon;
  daemon = null;
  if (!child || child.exitCode !== null) return;
  const gone = new Promise((resolve) => child.once("exit", resolve));
  child.kill("SIGTERM");
  await Promise.race([gone, sleep(5000).then(() => child.kill("SIGKILL"))]);
}

/** Lanza el daemon real y devuelve cuánto tarda en contestar. */
async function startDaemon(): Promise<{ ms: number; base: string }> {
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  // Corta cualquier salida a internet (comprobación de versiones, buscador…).
  const offline = `data:text/javascript,const real=globalThis.fetch;globalThis.fetch=(u,i)=>String(u?.url??u).startsWith("http://127.0.0.1")?real(u,i):Promise.reject(new Error("banco sin red"))`;
  const start = performance.now();
  const child = spawn(process.execPath, ["--no-warnings", "--import", offline, path.join(import.meta.dirname, "..", "src", "cli", "main.ts"), "daemon"], {
    stdio: ["ignore", "ignore", "pipe"],
    env: {
      HOME: fakeUser, PATH: "/usr/bin:/bin", TMPDIR: os.tmpdir(), KIOKU_HOME: home, KIOKU_PORT: String(port),
      KIOKU_ASSISTANT_FAKE: "1", KIOKU_ORGANIZE: "0", KIOKU_ROUTINES: "0",
    },
  });
  daemon = child;
  let errors = "";
  child.stderr?.on("data", (d) => { errors = (errors + d).slice(-4000); });
  for (;;) {
    if (child.exitCode !== null) throw new Error(`El daemon terminó al arrancar: ${errors}`);
    if (performance.now() - start > 120_000) throw new Error("El daemon no contesta");
    const up = await fetch(`${base}/api/health`).then((r) => r.ok, () => false);
    if (up) return { ms: performance.now() - start, base };
    await sleep(5);
  }
}

async function main(): Promise<void> {
  mkdirSync(fakeUser, { recursive: true });
  say(`Banco de rendimiento de Kioku · Node ${process.version} · ${os.cpus()[0]?.model} · ${os.platform()} ${os.release()}`);
  const load = round(os.loadavg()[0]!);
  say(`Carga del equipo: ${load} con ${os.cpus().length} núcleos${load > os.cpus().length / 2 ? " — OJO: está ocupado y los tiempos no son comparables" : ""}`);
  let vault!: ReturnType<typeof generateVault>;
  const generation = await timed(() => { vault = generateVault(home, { notes: NOTES, seed: SEED, today: localDate(new Date()) }); });
  say(`Bóveda temporal: ${vault.notes} notas, ${vault.links} enlaces, ${vault.counts.task} tareas, ${vault.counts.project} proyectos, ${vault.counts.block} actividades, ${vault.events} eventos (semilla ${SEED}, ${Math.round(generation)} ms)\n`);

  say("Índice");
  const full: number[] = [];
  for (let i = 0; i < 3; i++) {
    const index = new Index(path.join(workDir, `indice-${i}.db`));
    full.push(await timed(() => index.sync(new Vault(home))));
    index.close();
  }
  record("indexado completo (índice vacío)", full);

  // El índice de la bóveda queda construido: es el arranque de cada día.
  (await Kioku.open({ root: home })).close();

  say("Daemon");
  const starts: number[] = [];
  let base = "";
  for (let i = 0; i < 7; i++) {
    await stopDaemon();
    const s = await startDaemon();
    starts.push(s.ms);
    base = s.base;
  }
  const cold = record("arranque en frío (índice ya construido)", starts);
  threshold("arranque en frío del daemon (mediana)", cold.median, 500);

  /** Nota de texto número `i`, sin salirse aunque la bóveda sea pequeña. */
  const note = (i: number) => vault.editable[i % vault.editable.length]!;
  const key = readFileSync(path.join(home, ".kioku", "secret"), "utf8").trim();
  const call = async (method: string, route: string, body?: unknown) => {
    const r = await fetch(base + route, {
      method, headers: { "x-kioku-key": key, ...(body ? { "content-type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!r.ok) throw new Error(`${method} ${route}: ${r.status} ${await r.text()}`);
    return r.arrayBuffer();
  };
  await sleep(2000);

  const search: number[] = [];
  for (let i = 0; i < 6; i++) {
    for (const q of SEARCHES) {
      const ms = await timed(() => call("GET", `/api/search?q=${encodeURIComponent(q)}`));
      if (i > 0) search.push(ms); // la primera vuelta calienta cachés
    }
  }
  const found = record("búsqueda /api/search", search);
  threshold("búsqueda (p95)", found.p95, 50);
  const todayTimes: number[] = [];
  for (let i = 0; i < 10; i++) todayTimes.push(await timed(() => call("GET", "/api/today")));
  const today = record("/api/today", todayTimes);
  threshold("/api/today (p95)", today.p95, 100);
  const graphTimes: number[] = [];
  for (let i = 0; i < 10; i++) graphTimes.push(await timed(() => call("GET", "/api/graph")));
  const graph = record("/api/graph", graphTimes);
  threshold("/api/graph con 10 000 notas (p95)", graph.p95, 300);

  const saves: number[] = [];
  for (let i = 0; i < 10; i++) {
    const rel = note(i * 37);
    const text = readFileSync(path.join(home, rel), "utf8");
    saves.push(await timed(() => call("PUT", "/api/note", { path: rel, text: `${text}\nGuardado ${i} del banco.\n`, hash: hashText(text) })));
    await sleep(1200); // que termine lo que haya disparado el vigilante
  }
  const saved = record("guardado PUT /api/note", saves);
  threshold("guardado de una nota (mediana)", saved.median, 50);
  await stopDaemon();

  say("Cambios con el vigilante activo (incluyen 150 ms de espera para agrupar)");
  const kioku = await Kioku.open({ root: home });
  try {
    let upserts = 0, sweeps = 0;
    const upsert = kioku.index.upsertNote.bind(kioku.index);
    kioku.index.upsertNote = (...a) => { upserts++; return upsert(...a); };
    const sweep = kioku.index.sync.bind(kioku.index);
    kioku.index.sync = (...a) => { sweeps++; return sweep(...a); };
    kioku.watch();
    await sleep(1500);
    const indexed = (rel: string, text: string) => () => kioku.index.getNote(rel)?.hash === hashText(text);

    const perSave: number[] = [], sweepsPerSave: number[] = [];
    for (let i = 0; i < 5; i++) {
      const rel = note(500 + i * 41);
      const cur = await kioku.readNote(rel);
      upserts = 0; sweeps = 0;
      await kioku.saveNote(rel, `${cur.text}\nGuardado ${i}.\n`, cur.hash);
      await sleep(1500);
      perSave.push(upserts); sweepsPerSave.push(sweeps);
    }
    const reindexed = Math.max(...perSave), swept = Math.max(...sweepsPerSave);
    say(`  por guardado: ${reindexed} nota(s) analizada(s) y ${swept} repaso(s) completo(s) de la bóveda`);
    // «Una sola reindexación»: la nota guardada y ningún repaso de toda la bóveda después.
    const passes = reindexed + swept;
    thresholds.push({ name: "reindexaciones por guardado (nota + repasos completos)", value: passes, limit: 1, unit: "", ok: passes === 1 });

    const external: number[] = [];
    for (let i = 0; i < 5; i++) {
      const rel = note(900 + i * 43);
      const text = `${readFileSync(path.join(home, rel), "utf8")}\nCambio externo ${i}.\n`;
      external.push(await timed(async () => { writeFileSync(path.join(home, rel), text); await until(indexed(rel, text), rel); }));
      await sleep(800);
    }
    record("indexado incremental: 1 nota cambiada fuera", external);

    const bursts: number[] = [];
    for (let round_ = 0; round_ < 3; round_++) {
      const changes = [...new Set(Array.from({ length: 100 }, (_, i) => note(1200 + round_ * 100 + i)))].map((rel) => ({ rel, text: `${readFileSync(path.join(home, rel), "utf8")}\nRáfaga ${round_}.\n` }));
      bursts.push(await timed(async () => {
        for (const c of changes) writeFileSync(path.join(home, c.rel), c.text);
        for (const c of changes) await until(indexed(c.rel, c.text), c.rel);
      }));
      await sleep(1200);
    }
    record("indexado incremental: ráfaga de 100 notas", bursts);

    const idle: number[] = [];
    for (let i = 0; i < 5; i++) idle.push(await timed(() => kioku.index.sync(kioku.vault, { periodic: true })));
    record("repaso periódico sin cambios", idle);
  } finally { kioku.close(); }

  say("\nUmbrales");
  for (const t of thresholds) say(`  ${t.ok ? "CUMPLE" : "FALLA "}  ${t.name}: ${t.value}${t.unit ? ` ${t.unit}` : ""} (meta ${t.unit ? `< ${t.limit} ${t.unit}` : `= ${t.limit}`})`);
  if (args.json) {
    writeFileSync(args.json, JSON.stringify({
      date: new Date().toISOString(), node: process.version, cpu: os.cpus()[0]?.model, load, seed: SEED,
      vault: { notes: vault.notes, links: vault.links, events: vault.events, ...vault.counts }, measures, thresholds,
    }, null, 2) + "\n");
  }
  if (thresholds.some((t) => !t.ok)) process.exitCode = 1;
}

try {
  await main();
} finally {
  await stopDaemon();
  if (args.keep) say(`Bóveda conservada en ${workDir}`);
  else rmSync(workDir, { recursive: true, force: true });
}
