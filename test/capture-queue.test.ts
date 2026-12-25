import { test } from "node:test";
import assert from "node:assert/strict";
import { CaptureQueue, savedText, type CaptureActionInfo, type CaptureJob, type CaptureOutcome, type CaptureQueueDeps, type CaptureTurnOutcome } from "../src/server/capture-queue.ts";
import type { CaptureResult } from "../src/core/kioku.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const emptyActions = (): CaptureActionInfo => ({ undoIds: [], summaries: [], path: null, any: false });

function setup(o: {
  available?: boolean;
  idle?: boolean;
  run?: (job: CaptureJob, deps: ReturnType<typeof setup>) => Promise<CaptureTurnOutcome>;
  actions?: Record<string, CaptureActionInfo>;
  literal?: CaptureResult;
  failLiteral?: number;
  computerAllowed?: string[];
  raw?: string | null;
  pollMs?: number;
} = {}) {
  let raw: string | null = o.raw ?? null;
  const quarantined: string[] = [];
  let seq = 0;
  let now = 1_000;
  let idle = o.idle ?? true;
  let available = o.available ?? true;
  const allowed = new Set(o.computerAllowed ?? []);
  const runs: { text: string; conversation: string; sessionId: string; active: boolean }[] = [];
  const results: CaptureOutcome[] = [];
  const hidden = new Map<string, boolean>();
  const interrupted: { conversation: string; undoIds: string[] }[] = [];
  const literals: { text: string }[] = [];
  const saved = new Map<string, string>();
  const actions = new Map<string, CaptureActionInfo>();
  let active = 0;
  let failLiteral = o.failLiteral ?? 0;
  let maxActive = 0;
  const state = { raw: () => raw, quarantined, results, runs, hidden, interrupted, literals, maxActive: () => maxActive, saved, actions };

  const deps: CaptureQueueDeps = {
    read: async () => raw,
    write: async (text) => { raw = text; },
    quarantine: async (text) => { quarantined.push(text); raw = null; },
    now: () => now,
    newId: () => `j${++seq}`,
    available: async () => available,
    idle: () => idle,
    computerAllowed: (jobId) => allowed.has(jobId),
    run: async (job, hooks) => {
      const sessionId = `s-${job.id}`;
      active++;
      maxActive = Math.max(maxActive, active);
      const entry = { text: job.text, conversation: job.conversation, sessionId, active: true };
      runs.push(entry);
      try {
        await hooks.sessionStarted(sessionId);
        await hooks.turnStarted(job.conversation);
        if (o.run) return await o.run(job, state as unknown as ReturnType<typeof setup>);
        return { answer: "Hecho.", asks: false };
      } finally {
        entry.active = false;
        active--;
      }
    },
    literal: async (job) => {
      if (failLiteral > 0) { failLiteral--; throw new Error("Disco lleno"); }
      const existing = saved.get(job.id);
      if (existing) return { kind: "capture", path: existing, message: "Guardado en Bandeja", parked: false, warnings: [] };
      literals.push({ text: job.text });
      const created = `Bandeja/${job.id}.md`;
      saved.set(job.id, created);
      return o.literal ?? { kind: "capture", path: created, message: "Guardado en Bandeja", parked: false, warnings: [] };
    },
    actions: async (sessionId) => actions.get(sessionId) ?? o.actions?.[sessionId] ?? emptyActions(),
    hide: async (conversation, h) => { hidden.set(conversation, h); },
    interrupted: async (conversation, undoIds) => { interrupted.push({ conversation, undoIds }); },
    finish: async (result) => { results.push(result); },
  };

  // En las pruebas, `actions` se puede preparar antes de arrancar el reintento simulado.
  for (const [k, v] of Object.entries(o.actions ?? {})) actions.set(k, v);
  const queue = new CaptureQueue(deps, { pollMs: o.pollMs ?? 5, retryMs: 20 });
  return {
    queue, deps, state,
    setRaw: (v: string | null) => { raw = v; },
    setIdle: (v: boolean) => { idle = v; },
    setAvailable: (v: boolean) => { available = v; },
    allow: (id: string) => { allowed.add(id); },
    setActions: (sessionId: string, info: CaptureActionInfo) => { actions.set(sessionId, info); },
    setSaved: (id: string, path: string) => { saved.set(id, path); },
    advance: (ms: number) => { now += ms; },
    drain: async () => { queue.start({ pollMs: 5 }); await sleep(30); queue.stop(); },
  };
}

async function until(cond: () => boolean, ms = 1000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error("Tiempo de espera agotado");
    await sleep(5);
  }
}

test("cola de capturas: persiste antes de responder, atiende de una en una y en orden", async () => {
  let release!: () => void;
  const wait = new Promise<void>((r) => { release = r; });
  const seen: string[] = [];
  const h = setup({
    run: async (job) => {
      seen.push(job.text);
      if (job.text === "primera") await wait;
      return { answer: "ok", asks: false };
    },
  });
  h.queue.start();
  const a = await h.queue.enqueue({ text: "primera" });
  const b = await h.queue.enqueue({ text: "segunda" });
  assert.ok(h.state.raw(), "el trabajo queda en disco antes de continuar");
  assert.equal(b.conversation, `captura-${b.id}`);
  await until(() => h.state.runs.length === 1);
  assert.equal(h.state.runs[0].text, "primera");
  await sleep(20);
  assert.equal(h.state.runs.length, 1, "no empieza la segunda hasta acabar la primera");
  release();
  await until(() => h.state.results.length === 2);
  assert.deepEqual(seen, ["primera", "segunda"]);
  assert.equal(h.state.maxActive(), 1);
  assert.equal(JSON.parse(h.state.raw()!).jobs.length, 0, "los trabajos terminados salen del archivo");
  assert.deepEqual(h.state.results.map((r) => r.id), [a.id, b.id]);
  h.queue.stop();
});

test("cola de capturas: espera si Kio está ocupado y sigue enseguida al quedar libre", async () => {
  const h = setup({ idle: false });
  h.queue.start();
  await h.queue.enqueue({ text: "espera" });
  await sleep(20);
  assert.equal(h.state.runs.length, 0, "con Kio ocupado no empieza");
  h.setIdle(true);
  await until(() => h.state.results.length === 1);
  h.queue.stop();
});

test("cola de capturas: sin modelo guarda literal una sola vez y avisa «saved»", async () => {
  const h = setup({ available: false });
  h.queue.start();
  await h.queue.enqueue({ text: "Llamar a Marta" });
  await until(() => h.state.results.length === 1);
  const r = h.state.results[0];
  assert.equal(r.status, "saved");
  assert.equal(r.text, "Kio no pudo atenderla. Tu texto está en «Sin organizar».");
  assert.equal(r.path, "Bandeja/j1.md");
  assert.deepEqual(r.undoIds, []);
  assert.equal(h.state.literals.length, 1);
  assert.equal(h.state.hidden.get(r.conversation), true);
  assert.equal(savedText({ kind: "task", path: "Tareas/X.md", message: "Tarea creada", parked: false, warnings: [] }), "Kio no pudo atenderla. Tarea creada.");
  h.queue.stop();
});

test("cola de capturas: un fallo sin acciones guarda literal una vez; con acciones es «interrupted» y no se repite", async () => {
  const h = setup({ run: async () => { throw new Error("modelo caído"); } });
  h.queue.start();
  await h.queue.enqueue({ text: "falla sin acción" });
  await until(() => h.state.results.length === 1);
  assert.equal(h.state.results[0].status, "saved");
  assert.equal(h.state.literals.length, 1);
  h.queue.stop();

  const h2 = setup({
    run: async (job) => {
      if (job.text === "falla con acción") {
        h2.setActions(`s-${job.id}`, { undoIds: ["U2", "U1"], summaries: ["Crear tarea", "Editar nota"], path: "Tareas/Nueva.md", any: true });
        throw new Error("se cortó a medias");
      }
      return { answer: "ok", asks: false };
    },
  });
  h2.queue.start();
  await h2.queue.enqueue({ text: "falla con acción" });
  await until(() => h2.state.results.length === 1);
  const r = h2.state.results[0];
  assert.equal(r.status, "interrupted");
  assert.deepEqual(r.undoIds, ["U2", "U1"], "la última acción primero");
  assert.equal(r.path, "Tareas/Nueva.md");
  assert.equal(h2.state.literals.length, 0, "no se guarda otra captura");
  assert.equal(h2.state.hidden.get(r.conversation), false);
  h2.queue.stop();
});

test("cola de capturas: al reiniciar un turno en marcha no se vuelve a pedir a Kio (sin acciones → saved, con acciones → interrupted)", async () => {
  const base = setup();
  const job: CaptureJob = {
    id: "enmarcha", text: "a medias", conversation: "captura-enmarcha", createdAt: 1, state: "running", sessionId: "s-vieja",
  };
  // Sin acciones: guarda literal.
  const h = setup({ raw: JSON.stringify({ jobs: [job] }) });
  h.queue.start();
  await until(() => h.state.results.length === 1);
  assert.equal(h.state.runs.length, 0, "no se vuelve a llamar al modelo");
  assert.equal(h.state.results[0].status, "saved");
  assert.equal(h.state.literals.length, 1);
  h.queue.stop();

  // Con acciones: interrumpido, mensaje de error en su conversación y nada repetido.
  const h2 = setup({
    raw: JSON.stringify({ jobs: [{ ...job }] }),
    actions: { "s-vieja": { undoIds: ["U1"], summaries: ["Crear tarea"], path: "Tareas/Hecha.md", any: true } },
  });
  h2.queue.start();
  await until(() => h2.state.results.length === 1);
  const r = h2.state.results[0];
  assert.equal(h2.state.runs.length, 0);
  assert.equal(r.status, "interrupted");
  assert.deepEqual(r.undoIds, ["U1"]);
  assert.deepEqual(h2.state.interrupted, [{ conversation: "captura-enmarcha", undoIds: ["U1"] }]);
  assert.equal(h2.state.hidden.get("captura-enmarcha"), false);
  assert.equal(h2.state.literals.length, 0);
  h2.queue.stop();
});

test("cola de capturas: si se reinicia guardando literal y la nota ya existe, no la duplica", async () => {
  const job: CaptureJob = {
    id: "lit", text: "Idea suelta", conversation: "captura-lit", createdAt: 1, state: "saving",
  };
  const h = setup({ raw: JSON.stringify({ jobs: [job] }) });
  h.setSaved("lit", "Bandeja/Nueva.md");
  h.queue.start();
  await until(() => h.state.results.length === 1);
  assert.equal(h.state.results[0].status, "saved");
  assert.equal(h.state.results[0].path, "Bandeja/Nueva.md");
  assert.equal(h.state.literals.length, 0, "ya existía: no se vuelve a capturar");
  h.queue.stop();
});

test("cola de capturas: JSON roto se aparta sin impedir arrancar ni perder capturas", async () => {
  const h = setup({ raw: "{ roto" });
  h.queue.start();
  await h.queue.enqueue({ text: "nueva" });
  await until(() => h.state.results.length === 1);
  assert.deepEqual(h.state.quarantined, ["{ roto"]);
  assert.equal(h.state.runs[0].text, "nueva");
  h.queue.stop();
});

test("cola de capturas: un trabajo de otro ordenador desvinculado se guarda literal sin pasar por Kio", async () => {
  const h = setup({ raw: JSON.stringify({ jobs: [{ id: "pc", text: "desde otro", conversation: "captura-pc", createdAt: 1, state: "queued", computer: true }] }) });
  h.queue.start();
  await until(() => h.state.results.length === 1);
  assert.equal(h.state.runs.length, 0);
  assert.equal(h.state.results[0].status, "saved");
  assert.equal(h.state.literals.length, 1);
  h.queue.stop();
});

test("cola de capturas: al parar no termina trabajos pendientes ni deja temporizadores", async () => {
  const h = setup({ idle: false });
  h.queue.start();
  const q = await h.queue.enqueue({ text: "pendiente" });
  await sleep(15);
  h.queue.stop();
  h.setIdle(true);
  await sleep(30);
  assert.equal(h.state.runs.length, 0, "no arranca después de parar");
  const saved = JSON.parse(h.state.raw()!);
  assert.equal(saved.jobs[0].state, "queued");
  assert.equal(saved.jobs[0].id, q.id);
});

test("cola de capturas: si no se puede guardar, la captura sigue en la cola y se reintenta sin duplicarla", async () => {
  const h = setup({ available: false, failLiteral: 2 });
  h.queue.start();
  await h.queue.enqueue({ text: "con el disco lleno" });
  await sleep(10);
  assert.match(h.state.raw() ?? "", /con el disco lleno/, "no se quita del archivo hasta que esté a salvo");
  await until(() => h.state.results.length === 1);
  assert.equal(h.state.literals.length, 1);
  assert.equal(h.state.results[0].status, "saved");
  h.queue.stop();
});

test("cola de capturas: el aviso usa la respuesta de Kio si dice algo; con un «Hecho.» usa lo que ha cambiado", async () => {
  const said = "He movido «Dentista» al martes a las 16:30.";
  const info: CaptureActionInfo = { undoIds: ["u"], summaries: ["Actualizar «Dentista»"], path: "Calendario/Dentista.md", any: true };
  const h = setup({ actions: { "s-j1": info, "s-j2": info }, run: async (job) => ({ answer: job.text === "a" ? said : "Hecho.", asks: false }) });
  h.queue.start();
  await h.queue.enqueue({ text: "a" });
  await h.queue.enqueue({ text: "b" });
  await until(() => h.state.results.length === 2);
  assert.deepEqual(h.state.results.map((r) => r.text), [said, "Actualizar «Dentista»"]);
  h.queue.stop();
});

test("cola de capturas: si el modelo no dice ni hace nada, el texto se guarda literal; si hizo algo, no", async () => {
  const h = setup({ run: async () => ({ answer: " ", asks: false }) });
  h.queue.start();
  await h.queue.enqueue({ text: "Llamar a Marta" });
  await until(() => h.state.results.length === 1);
  assert.equal(h.state.results[0].status, "saved");
  assert.deepEqual(h.state.literals, [{ text: "Llamar a Marta" }]);
  h.queue.stop();

  const acted = setup({ run: async () => ({ answer: "", asks: false }), actions: { "s-j1": { undoIds: ["u1"], summaries: ["Crear «X»"], path: "Tareas/X.md", any: true } } });
  acted.queue.start();
  await acted.queue.enqueue({ text: "crea X" });
  await until(() => acted.state.results.length === 1);
  assert.equal(acted.state.results[0].status, "done");
  assert.equal(acted.state.literals.length, 0);
  acted.queue.stop();
});
