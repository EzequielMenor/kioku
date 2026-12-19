// El chat web de Kio: cómo se resume un trabajo, qué llega en vivo y qué pasa con los adjuntos.
import { test } from "node:test";
import assert from "node:assert/strict";
import { changesSummary, contextFill, contextLabel, contextTip, durationText, sourcesOf, tokensText, traceSummary } from "../web/src/kio-trace.ts";
import { createCompanionStore, type CompanionEvent } from "../web/src/companion-store.ts";
import { eyeMotion } from "../web/src/companion-face.ts";
import type { Step } from "../src/assistant/steps.ts";

const step = (id: string, status: Step["status"] = "done", url?: string): Step => ({ id, tool: "x", activity: "web", label: id, status, ...(url ? { url } : {}) });

test("resumen del trabajo: mismas cifras que en el Mac y nada inventado", () => {
  assert.equal(traceSummary({ steps: [step("a"), step("b"), step("c")], ms: 12_300, usage: { input: 8000, output: 200 } }), "3 pasos · 12 s · 8,2k tokens");
  assert.equal(traceSummary({ steps: [step("a")], ms: 125_000 }), "1 paso · 2 min 5 s");
  assert.equal(durationText(120_000), "2 min");
  assert.deepEqual([950, 8000, 99_960, 120_400].map(tokensText), ["950", "8k", "100k", "120k"]);
  assert.equal(contextFill({ input: 1, output: 1, context: 50 }), null);
  assert.equal(contextFill({ input: 1, output: 1, context: 50, window: 200 }), 0.25);
  assert.deepEqual([1_000_000, 1_048_576, 2_500_000].map(tokensText), ["1M", "1M", "2,5M"]);
  assert.deepEqual([8_250, 8_249, 1_250_000].map(tokensText), ["8,3k", "8,2k", "1,3M"], "mismo redondeo que Swift");
});

test("indicador de contexto: tokens siempre, porcentaje sin redondear a «1 %» y caché solo si el proveedor la dice", () => {
  // deepseek-v4.1-flash por Command Code: ventana de 1M, ~8k por vuelta → antes «1 %» fijo.
  const real = { input: 24_600, output: 140, cached: 21_900, context: 8_250, window: 1_000_000 };
  assert.equal(contextLabel(real), "8,3k · <1 %");
  assert.equal(contextLabel({ ...real, context: 250_000 }), "250k · 25 %");
  assert.equal(contextLabel({ input: 1, output: 1, context: 8_250 }), "8,3k tokens");
  assert.equal(contextLabel({ input: 1, output: 1 }), "");
  const tip = contextTip(real);
  assert.match(tip, /^Contexto: la última respuesta de Kio ocupó 8,3k de 1M tokens \(menos del 1 %\) de la ventana del modelo\./);
  assert.match(tip, /En este encargo el modelo leyó 24,6k tokens: 21,9k \(89 %\) venían de la caché del proveedor/);
  assert.match(tip, /Si se llena/);
  assert.doesNotMatch(contextTip({ input: 100, output: 1, context: 101, window: 1000 }), /caché/, "sin dato del proveedor no se habla de caché");
  assert.match(contextTip({ input: 100, output: 1, cached: 0, context: 101, window: 1000 }), /ninguno venía de la caché/);
  assert.match(contextTip({ input: 100, output: 1, context: 101 }), /El proveedor no dice cuántos caben/);
  assert.deepEqual(sourcesOf([step("a", "done", "https://www.uno.es/x"), step("b", "done", "https://www.uno.es/x"), step("c", "error", "https://dos.es/"), step("d", "done", "javascript:x")]), [{ url: "https://www.uno.es/x", host: "uno.es" }]);
});

function setup(o: { live?: object; failAsk?: boolean } = {}) {
  const calls: [string, any][] = [];
  let emit: (e: CompanionEvent) => void = () => undefined;
  let finish: ((r: any) => void)[] = [];
  const ask = { fail: o.failAsk ?? false };
  const s = createCompanionStore({
    api: (async (_m: string, p: string, body?: unknown) => {
      calls.push([p, body]);
      if (p === "/api/assistant/conversation") return { id: "c1", messages: [] };
      if (p === "/api/assistant/state") return { agent: { state: "idle", busy: false }, companion: { conversation: "c1" }, engine: null, live: o.live ?? null };
      if (p === "/api/assistant/ask" && ask.fail) throw new Error("no disponible");
      return {};
    }) as never,
    onEvent: (cb) => { emit = cb; return () => undefined; },
    upload: (_d, name) => new Promise((res, rej) => finish.push((id: string | null) => (id ? res({ id, name, kind: "text" }) : rej(new Error("no se lee"))))),
  });
  s.start();
  return { s, calls, ask, emit: (e: CompanionEvent) => emit(e), finish: (k: number, id: string | null) => finish[k](id) };
}
const tick = () => new Promise((r) => setTimeout(r, 5));

test("pasos, razonamiento y uso en vivo; se recogen al terminar y al abrir a mitad de un trabajo", async () => {
  const t = setup();
  await tick();
  t.emit({ kind: "assistant.step", conversation: "c1", step: step("a", "running") });
  t.emit({ kind: "assistant.step", conversation: "c1", step: step("a") });
  t.emit({ kind: "assistant.step", conversation: "otra", step: step("z") });
  t.emit({ kind: "assistant.thinking", conversation: "c1", text: "hm" });
  assert.deepEqual([t.s.getState().steps.map((x) => x.status), t.s.getState().thinking], [["done"], "hm"]);
  t.emit({ kind: "assistant.message", conversation: "c1", message: { id: "m", role: "assistant", text: "ya", ts: "", actions: [], proposals: [] } });
  assert.deepEqual([t.s.getState().steps, t.s.getState().thinking], [[], ""]);
  const u = setup({ live: { conversation: "c1", startedAt: "2026-12-16T10:00:00.000Z", steps: [step("b")], thinking: "", usage: null } });
  await tick();
  assert.equal(u.s.getState().steps.length, 1);
});

test("adjuntos: espera a leerlos, viajan por id, no se pierden si falla y lo quitado se descarta", async () => {
  const t = setup({ failAsk: true });
  await tick();
  void t.s.attach(new Blob(["x"]), "a.txt");
  await t.s.send("hola");
  assert.ok(!t.calls.some(([p]) => p === "/api/assistant/ask"));
  t.finish(0, "f1");
  await tick();
  await t.s.send("");
  assert.equal(t.s.getState().pending[0].ref?.id, "f1");
  t.ask.fail = false;
  await t.s.send("");
  assert.deepEqual(t.calls.findLast(([p]) => p === "/api/assistant/ask")![1].attachments, ["f1"]);
  assert.equal(t.s.getState().pending.length, 0);
  void t.s.attach(new Blob(["y"]), "b.txt");
  t.s.detach(t.s.getState().pending[0].id);
  t.finish(1, "f2");
  await tick();
  assert.deepEqual(t.calls.at(-1), ["/api/assistant/attachments/discard", { id: "f2" }]);
  const bad = t.s.attach(new Blob(["z"]), "c.zip");
  t.finish(2, null);
  await assert.rejects(bad, /no se lee/);
  assert.equal(t.s.getState().pending.length, 0);
});

test("gestos: los ojos nunca se salen de la cara", () => {
  for (const m of ["orbit", "scan", "lines", "scribble"]) for (let t = 0; t < 12; t += 0.05) { const e = eyeMotion(m, t, [0.2, 0.75])!; assert.ok(Math.abs(e[0]) <= 1 && Math.abs(e[1]) <= 1, m); }
  assert.equal(eyeMotion("breathe", 1, [0, 0]), null);
});

test("un estado incompleto (p. ej. la demo sin daemon) no deja al agente sin definir", async () => {
  const s = createCompanionStore({
    api: (async (_m: string, p: string) => (p === "/api/assistant/conversation" ? { id: "c1", messages: [] } : {})) as never,
    onEvent: () => () => undefined,
    upload: (async () => { throw new Error("no"); }) as never,
  });
  s.start();
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(s.getState().agent.busy, false);
  assert.equal(typeof s.getState().companion.mode, "string");
});

test("los cambios con Deshacer se pliegan en una línea, con el mismo texto que en el Mac", () => {
  const a = (undone: boolean) => ({ undone: undone ? "2026-12-19T10:00:00Z" : null });
  assert.equal(changesSummary([]), null);
  assert.equal(changesSummary([a(false)]), "1 cambio · Ver detalle y deshacer");
  assert.equal(changesSummary([a(false), a(false), a(false)]), "3 cambios · Ver detalle y deshacer");
  assert.equal(changesSummary([a(true), a(false)]), "2 cambios · 1 deshecho · Ver detalle");
  assert.equal(changesSummary([a(true), a(true)]), "2 cambios · deshechos");
  assert.equal(changesSummary([a(true)]), "1 cambio · deshecho");
});
