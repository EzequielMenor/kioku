// Turno de los avisos: la pregunta o el Deshacer de Kio no se pierden porque llegue otro aviso.
import { test } from "node:test";
import assert from "node:assert/strict";
import { nextToast, pushToast, type ToastTurn } from "../web/src/toasts.ts";

type T = { text: string; keep?: boolean };
const empty: ToastTurn<T> = { current: null, pending: [] };
const kio = (text: string): T => ({ text, keep: true });

test("avisos: los de Kio esperan su turno, en orden", () => {
  let s = pushToast(pushToast(pushToast(empty, { text: "Guardado" }), kio("pregunta")), kio("hecho"));
  assert.equal(s.current?.text, "Guardado");
  s = nextToast(s);
  assert.equal(s.current?.text, "pregunta");
  s = nextToast(s);
  assert.equal(s.current?.text, "hecho");
  assert.deepEqual(nextToast(s), empty);
});

test("avisos: uno normal sale al momento y después vuelve el de Kio que tapó; entre normales gana el último", () => {
  let s = pushToast(pushToast(empty, kio("pregunta")), { text: "Error" });
  assert.equal(s.current?.text, "Error");
  s = pushToast(s, { text: "Otro" });
  assert.deepEqual([s.current?.text, s.pending.map((t) => t.text)], ["Otro", ["pregunta"]]);
  assert.equal(nextToast(s).current?.text, "pregunta");
});
