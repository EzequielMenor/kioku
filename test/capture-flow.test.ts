import { test } from "node:test";
import assert from "node:assert/strict";
import { ApiError } from "../web/src/api.ts";
import { captureNotice, currentContext, isCaptureUnavailable, runNatural, type CaptureAskBody, type NaturalDeps } from "../web/src/capture-flow.ts";
import type { CaptureResult } from "../web/src/types.ts";
import type { QueuedCapture } from "../web/src/offline/store.ts";

const RESULT: CaptureResult = { kind: "capture", path: "Bandeja/Idea.md", message: "Guardado en Bandeja", parked: false, warnings: [] };
const QUEUED: QueuedCapture = { opId: "op-1", text: "hola", natural: true, createdAt: 1, state: "pending" };
const CONTEXT = { route: "/nota/Notas/Cocina.md", path: "Notas/Cocina.md" };

function setup(overrides: Partial<NaturalDeps> & { asks?: CaptureAskBody[]; saved?: { text: string; opId: string }[]; queuedMobile?: { text: string; offline: boolean }[]; enqueued?: unknown[] } = {}) {
  const enqueued = overrides.enqueued ?? [];
  const asks = overrides.asks ?? [];
  const saved = overrides.saved ?? [];
  const queuedMobile = overrides.queuedMobile ?? [];
  let seq = 0;
  const deps: NaturalDeps = {
    ask: async (body) => { asks.push(body); return { answer: "Hecho.", conversation: "c-1", reads: [], actions: [] }; },
    enqueue: async (body, opId) => { enqueued.push({ ...body, opId }); return { queued: true, id: opId }; },
    saveDirect: async (text, opId) => { saved.push({ text, opId }); return RESULT; },
    submitMobile: async (text, { offline }) => {
      queuedMobile.push({ text, offline });
      return { sent: false, queued: { ...QUEUED, text }, durable: true };
    },
    newId: () => `id-${++seq}`,
    ...overrides,
  };
  return { deps, asks, saved, queuedMobile, enqueued };
}

test("escritorio: la captura se entrega al momento con su contexto, sin esperar la respuesta de Kio", async () => {
  const t = setup();
  const r = await runNatural({ text: "  Mueve el dentista al martes  ", context: CONTEXT, mobile: false, online: true }, t.deps);
  assert.equal(r.kind, "accepted");
  assert.deepEqual(t.enqueued, [{ text: "Mueve el dentista al martes", context: CONTEXT, opId: "id-1" }]);
  assert.equal(t.asks.length, 0, "el diálogo no espera el turno de Kio");
  assert.equal(t.saved.length, 0, "ni guarda una segunda copia");
});

test("escritorio sin asistente o con un foco activo: el servidor la guarda literal y se dice", async () => {
  const t = setup({ enqueue: async () => ({ queued: false, result: { ...RESULT, warnings: ["Aviso"] } }) });
  const r = await runNatural({ text: "Todo esto\ncon dos líneas", context: { route: "/hoy" }, mobile: false, online: true }, t.deps);
  assert.deepEqual(r, { kind: "saved", result: { ...RESULT, warnings: ["Aviso"] }, message: "Guardado en Bandeja · Aviso", opId: "id-1" });
});

test("escritorio: si se corta al enviar, el reintento reutiliza el mismo envío; un rechazo claro no", async () => {
  const ops: string[] = [];
  let fails = true;
  const t = setup({ enqueue: async (_b, opId) => { ops.push(opId); if (fails) { fails = false; throw new TypeError("Failed to fetch"); } return { queued: true, id: opId }; } });
  const first = await runNatural({ text: "No duplicar", context: { route: "/hoy" }, mobile: false, online: true }, t.deps);
  assert.ok(first.kind === "error" && first.ambiguous && first.retryOpId === "id-1");
  assert.equal((await runNatural({ text: "No duplicar", context: { route: "/hoy" }, mobile: false, online: true, opId: "id-1" }, t.deps)).kind, "accepted");
  assert.deepEqual(ops, ["id-1", "id-1"]);

  const no = setup({ enqueue: async () => { throw new ApiError(403, "Prohibido"); } });
  assert.deepEqual(await runNatural({ text: "x", context: { route: "/hoy" }, mobile: false, online: true }, no.deps), { kind: "error", error: "Prohibido", ambiguous: false });
});

test("aviso al terminar: abre lo que cambió o el chat, y solo ofrece Deshacer si hay algo que deshacer", () => {
  const base = { id: "1", conversation: "captura-1", text: "He movido «Dentista» al martes", path: "Calendario/Dentista.md", undoIds: ["b", "a"] };
  assert.deepEqual(captureNotice({ ...base, status: "done" }), { text: base.text, open: "/nota/Calendario/Dentista.md", undoIds: ["b", "a"] });
  assert.equal(captureNotice({ ...base, status: "done", path: null }).open, "/asistente/chat/captura-1");
  assert.deepEqual(captureNotice({ ...base, status: "reply", text: "¿Cuál de los dos?", undoIds: [] }), { text: "Kio: ¿Cuál de los dos?", open: "/asistente/chat/captura-1", undoIds: [] });
  assert.equal(captureNotice({ ...base, status: "interrupted" }).open, "/asistente/chat/captura-1", "se abre el chat para ver qué llegó a hacer");
  assert.equal(captureNotice({ ...base, status: "saved", path: "Bandeja/Idea.md", undoIds: [] }).open, "/nota/Bandeja/Idea.md");
  assert.ok(captureNotice({ ...base, status: "reply", text: `Hola\n\n${"a".repeat(400)}` }).text.length <= 165, "una línea corta: el resto está en el chat");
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
  assert.equal(isCaptureUnavailable(new ApiError(503, "x", "capture_unavailable")), true);
  assert.equal(isCaptureUnavailable(new ApiError(503, "x")), false);
  const t = setup({ ask: async () => { throw new ApiError(503, "otro"); } });
  const r = await runNatural({ text: "hola", context: { route: "/hoy" }, mobile: true, online: true }, t.deps);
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

test("contexto de captura: ruta de nota/proyecto con path y vista simple sin path", () => {
  assert.deepEqual(currentContext("#/nota/Notas/Cocina.md"), { route: "/nota/Notas/Cocina.md", path: "Notas/Cocina.md" });
  assert.deepEqual(currentContext("#/proyecto/Proyectos/Mudanza.md"), { route: "/proyecto/Proyectos/Mudanza.md", path: "Proyectos/Mudanza.md" });
  assert.deepEqual(currentContext("#/calendario"), { route: "/calendario" });
  assert.deepEqual(currentContext("#/nota/Notas/Mi%20nota.md"), { route: "/nota/Notas/Mi nota.md", path: "Notas/Mi nota.md" });
  assert.deepEqual(currentContext(""), { route: "/hoy" });
});
