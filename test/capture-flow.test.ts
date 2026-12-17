import { test } from "node:test";
import assert from "node:assert/strict";
import { ApiError } from "../web/src/api.ts";
import { currentContext, isCaptureUnavailable, runNatural, type CaptureAskBody, type NaturalDeps } from "../web/src/capture-flow.ts";
import type { CaptureResult } from "../web/src/types.ts";
import type { QueuedCapture } from "../web/src/offline/store.ts";

const RESULT: CaptureResult = { kind: "capture", path: "Bandeja/Idea.md", message: "Guardado en Bandeja", parked: false, warnings: [] };
const QUEUED: QueuedCapture = { opId: "op-1", text: "hola", natural: true, createdAt: 1, state: "pending" };
const CONTEXT = { route: "/nota/Notas/Cocina.md", path: "Notas/Cocina.md" };

function setup(overrides: Partial<NaturalDeps> & { asks?: CaptureAskBody[]; saved?: { text: string; opId: string }[]; queuedMobile?: { text: string; offline: boolean }[] } = {}) {
  const asks = overrides.asks ?? [];
  const saved = overrides.saved ?? [];
  const queuedMobile = overrides.queuedMobile ?? [];
  let seq = 0;
  const deps: NaturalDeps = {
    ask: async (body) => { asks.push(body); return { answer: "Hecho.", conversation: "c-1", reads: [], actions: [] }; },
    saveDirect: async (text, opId) => { saved.push({ text, opId }); return RESULT; },
    submitMobile: async (text, { offline }) => {
      queuedMobile.push({ text, offline });
      return { sent: false, queued: { ...QUEUED, text }, durable: true };
    },
    newId: () => `id-${++seq}`,
    ...overrides,
  };
  return { deps, asks, saved, queuedMobile };
}

test("natural: pide el texto a Kio con surface capture, contexto de la ruta y conserva la conversación", async () => {
  const t = setup({ ask: async (body) => { t.asks.push(body); return { answer: "He guardado la tarea.", conversation: "c-verdadera" }; } });
  const first = await runNatural({ text: "  Prepara la mudanza  ", context: CONTEXT, mobile: false, online: true }, t.deps);
  assert.deepEqual(first, { kind: "assistant", answer: "He guardado la tarea.", conversation: "c-verdadera", reads: [], actions: [] });
  assert.equal(t.asks.length, 1);
  assert.deepEqual(t.asks[0], { surface: "capture", message: "Prepara la mudanza", context: CONTEXT });
  assert.equal(t.saved.length, 0, "con asistente no se guarda una copia literal");

  const second = await runNatural({ text: "y mándamelo mañana", context: { route: "/hoy" }, conversation: "c-verdadera", mobile: false, online: true }, t.deps);
  assert.equal(second.kind, "assistant");
  assert.deepEqual(t.asks[1], { surface: "capture", message: "y mándamelo mañana", context: { route: "/hoy" }, conversation: "c-verdadera" });
});

test("natural móvil: el hilo tiene un id explícito aunque la respuesta no lo devuelva", async () => {
  const asks: CaptureAskBody[] = [];
  const t = setup({ asks, ask: async (body) => { asks.push(body); return { answer: "Anotado." }; } });
  const first = await runNatural({ text: "Llamar a Ana", context: { route: "/hoy" }, mobile: true, online: true }, t.deps);
  assert.equal(first.kind, "assistant");
  if (first.kind !== "assistant") return;
  assert.equal(first.conversation, "id-1");
  const second = await runNatural({ text: "el viernes", context: { route: "/hoy" }, mobile: true, online: true, conversation: first.conversation }, t.deps);
  assert.equal(second.kind, "assistant");
  assert.equal(asks[0].conversation, "id-1");
  assert.equal(asks[1].conversation, "id-1");
});

test("sin asistente antes de actuar (503 capture_unavailable): guarda literal con natural directo", async () => {
  const asks: CaptureAskBody[] = [];
  const saved: { text: string; opId: string }[] = [];
  const t = setup({
    asks, saved,
    ask: async (body) => { asks.push(body); throw new ApiError(503, "No hay modelo", "capture_unavailable"); },
    saveDirect: async (text, opId) => { saved.push({ text, opId }); return { ...RESULT, warnings: ["Aviso"] }; },
  });
  assert.equal(isCaptureUnavailable(new ApiError(503, "x", "capture_unavailable")), true);
  assert.equal(isCaptureUnavailable(new ApiError(503, "x")), false);
  const r = await runNatural({ text: "Todo esto\ncon dos líneas", context: { route: "/hoy" }, mobile: false, online: true }, t.deps);
  assert.deepEqual(r, { kind: "saved", result: { ...RESULT, warnings: ["Aviso"] }, message: "Guardado en Bandeja · Aviso", opId: "id-1" });
  assert.equal(asks.length, 1);
  assert.deepEqual(saved, [{ text: "Todo esto\ncon dos líneas", opId: "id-1" }]);
});

test("fallo ambiguo al preguntar (502 tras actuar o red): no lo guarda otra vez para no duplicar", async () => {
  for (const error of [new ApiError(502, "Se cortó después de actuar"), new TypeError("Failed to fetch")]) {
    const saved: unknown[] = [];
    const t = setup({ ask: async () => { throw error; }, saveDirect: async (text, opId) => { saved.push([text, opId]); return RESULT; } });
    const r = await runNatural({ text: "crea una tarea", context: { route: "/tareas" }, mobile: true, online: true }, t.deps);
    assert.equal(r.kind, "error");
    if (r.kind !== "error") continue;
    assert.equal(r.ambiguous, true);
    assert.match(r.error, /no lo he vuelto a guardar|no duplicar/i);
    assert.equal(saved.length, 0, "no se guarda una captura que duplicaría lo ya hecho");
    assert.equal(t.queuedMobile.length, 0);
  }
});

test("un 503 sin code no se toma por disponible: se trata como ambiguo", async () => {
  const t = setup({ ask: async () => { throw new ApiError(503, "otro"); } });
  const r = await runNatural({ text: "hola", context: { route: "/hoy" }, mobile: false, online: true }, t.deps);
  assert.equal(r.kind, "error");
  if (r.kind === "error") assert.equal(r.ambiguous, true);
  assert.equal(t.saved.length, 0);
});

test("móvil sin conexión: ni pregunta ni intenta red; encola con natural conservado y aviso honesto", async () => {
  let asked = 0;
  const mobileCalls: { text: string; offline: boolean }[] = [];
  const t = setup({
    ask: async () => { asked++; return { answer: "no" }; },
    submitMobile: async (text, { offline }) => {
      mobileCalls.push({ text, offline });
      return { sent: false, queued: { ...QUEUED, text, natural: true }, durable: false };
    },
  });
  const r = await runNatural({ text: "Comprar pan", context: { route: "/hoy" }, mobile: true, online: false }, t.deps);
  assert.equal(asked, 0);
  assert.deepEqual(mobileCalls, [{ text: "Comprar pan", offline: true }]);
  assert.equal(r.kind, "queued");
  if (r.kind === "queued") {
    assert.equal(r.durable, false);
    assert.equal(r.queued.natural, true);
    assert.match(r.message, /Guardada sin conexión/);
    assert.match(r.message, /ventana|persistente/);
  }
});

test("móvil en línea sin asistente: guarda por su envío idempotente, y si queda encolado lo dice", async () => {
  const mobileCalls: { text: string; offline: boolean }[] = [];
  const t = setup({
    ask: async () => { throw new ApiError(503, "sin modelo", "capture_unavailable"); },
    submitMobile: async (text, { offline }) => { mobileCalls.push({ text, offline }); return { sent: true, result: RESULT, durable: true }; },
  });
  const r = await runNatural({ text: "Cita el lunes", context: { route: "/hoy" }, mobile: true, online: true }, t.deps);
  assert.deepEqual(mobileCalls, [{ text: "Cita el lunes", offline: false }]);
  assert.equal(r.kind, "saved");
  if (r.kind === "saved") assert.equal(r.message, "Guardado en Bandeja");
});

test("demo: no llama al asistente y guarda la captura natural directa", async () => {
  let asked = 0;
  const t = setup({ ask: async () => { asked++; return { answer: "no" }; } });
  const r = await runNatural({ text: "Idea demo", context: { route: "/hoy" }, mobile: true, online: true, demo: true }, t.deps);
  assert.equal(asked, 0);
  assert.equal(r.kind, "saved");
  assert.deepEqual(t.saved, [{ text: "Idea demo", opId: "id-1" }]);
  assert.equal(t.queuedMobile.length, 0);
});

test("guardado directo ambiguo: avisa y conserva el opId para reintentar sin duplicar", async () => {
  const opIds: string[] = [];
  let fails = true;
  const t = setup({
    ask: async () => { throw new ApiError(503, "sin modelo", "capture_unavailable"); },
    saveDirect: async (_text, opId) => {
      opIds.push(opId);
      if (fails) { fails = false; throw new TypeError("Failed to fetch"); }
      return RESULT;
    },
  });
  const first = await runNatural({ text: "No duplicar", context: { route: "/hoy" }, mobile: false, online: true }, t.deps);
  assert.equal(first.kind, "error");
  if (first.kind !== "error") return;
  assert.equal(first.ambiguous, true);
  assert.equal(first.retryOpId, "id-1");
  assert.match(first.error, /no duplicarla|reutilizará/i);
  const second = await runNatural({ text: "No duplicar", context: { route: "/hoy" }, mobile: false, online: true, opId: first.retryOpId }, t.deps);
  assert.equal(second.kind, "saved");
  assert.deepEqual(opIds, ["id-1", "id-1"]);
});

test("guardado directo rechazado (403) no propone reintentar con el mismo envío", async () => {
  const t = setup({
    ask: async () => { throw new ApiError(503, "sin modelo", "capture_unavailable"); },
    saveDirect: async () => { throw new ApiError(403, "Prohibido"); },
  });
  const r = await runNatural({ text: "x", context: { route: "/hoy" }, mobile: false, online: true }, t.deps);
  assert.deepEqual(r, { kind: "error", error: "Prohibido", ambiguous: false });
});

test("contexto de captura: ruta de nota/proyecto con path y vista simple sin path", () => {
  assert.deepEqual(currentContext("#/nota/Notas/Cocina.md"), { route: "/nota/Notas/Cocina.md", path: "Notas/Cocina.md" });
  assert.deepEqual(currentContext("#/proyecto/Proyectos/Mudanza.md"), { route: "/proyecto/Proyectos/Mudanza.md", path: "Proyectos/Mudanza.md" });
  assert.deepEqual(currentContext("#/calendario"), { route: "/calendario" });
  assert.deepEqual(currentContext("#/nota/Notas/Mi%20nota.md"), { route: "/nota/Notas/Mi nota.md", path: "Notas/Mi nota.md" });
  assert.deepEqual(currentContext(""), { route: "/hoy" });
});
