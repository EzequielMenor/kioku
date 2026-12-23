// Cliente web de «Convertir captura»: validación del título, petición idempotente y avisos de error.
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { ApiError, setDemoTransport } from "../web/src/api.ts";
import {
  CAPTURE_CONVERT_TITLE_MAX, captureConvertMessage, captureConvertTitleError, captureUndoError,
  convertCapture, newConvertOpId, undoCaptureConvert,
} from "../web/src/capture-convert.ts";

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; setDemoTransport(null); });

test("título de conversión: vacío, demasiado largo o con controles se rechaza; el resto vale", () => {
  assert.match(captureConvertTitleError("   ") ?? "", /título/i);
  assert.match(captureConvertTitleError("x".repeat(CAPTURE_CONVERT_TITLE_MAX + 1)) ?? "", /120/);
  assert.match(captureConvertTitleError("mal\ntítulo") ?? "", /control/);
  assert.equal(captureConvertTitleError("  Llamar a Marta  "), null);
  assert.equal(captureConvertTitleError("x".repeat(CAPTURE_CONVERT_TITLE_MAX)), null);
});

test("convertCapture envía título recortado, hash opcional y x-kioku-op", async () => {
  const seen: { url: string; init?: RequestInit }[] = [];
  globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
    seen.push({ url: String(url), init });
    return new Response(JSON.stringify({ path: "Tareas/Llamar.md", undoId: "01ABC" }), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  const opId = newConvertOpId();
  assert.match(opId, /^[0-9a-f-]{8,64}$/i);
  const r = await convertCapture({ path: "Bandeja/Llamar.md", kind: "task", title: "  Llamar  ", hash: "h1", opId });
  assert.deepEqual(r, { path: "Tareas/Llamar.md", undoId: "01ABC" });
  assert.equal(seen[0].url, "/api/capture/convert");
  assert.equal(seen[0].init?.method, "POST");
  const headers = new Headers(seen[0].init?.headers);
  assert.equal(headers.get("x-kioku-op"), opId);
  assert.equal(headers.get("content-type"), "application/json");
  assert.deepEqual(JSON.parse(String(seen[0].init?.body)), { path: "Bandeja/Llamar.md", kind: "task", title: "Llamar", hash: "h1" });

  await convertCapture({ path: "Bandeja/Llamar.md", kind: "note", title: "Otra" });
  const headers2 = new Headers(seen[1].init?.headers);
  assert.equal(headers2.get("x-kioku-op"), null, "sin opId no se inventa cabecera");
  assert.deepEqual(JSON.parse(String(seen[1].init?.body)), { path: "Bandeja/Llamar.md", kind: "note", title: "Otra" });
});

test("mensajes de conversión: captura cambiada, perdida, privada o red conservan lo útil", () => {
  assert.match(captureConvertMessage(new ApiError(409, "La captura cambió")) , /cambió/i);
  assert.match(captureConvertMessage(new ApiError(404, "No existe")), /ya no existe/i);
  assert.match(captureConvertMessage(new ApiError(400, "Solo se pueden convertir capturas de la Bandeja")), /ya no existe/i);
  assert.match(captureConvertMessage(new ApiError(403, "Esa carpeta es privada y no se toca desde el móvil")), /privada/);
  assert.match(captureConvertMessage(new TypeError("Failed to fetch")), /no se pudo confirmar/i);
});

test("undoCaptureConvert llama a Deshacer y su error de conflicto avisa sin ocultar el motivo", async () => {
  let body: unknown;
  globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
    assert.equal(String(url), "/api/assistant/undo");
    body = JSON.parse(String(init?.body));
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  await undoCaptureConvert("01ABC");
  assert.deepEqual(body, { id: "01ABC" });
  assert.match(captureUndoError(new ApiError(409, "cambió después")), /cambió después/i);
  assert.match(captureUndoError(new ApiError(409, "cambió después")), /no se ha deshecho/i);
  assert.match(captureUndoError(new ApiError(404, "No existe")), /No existe/);
});
