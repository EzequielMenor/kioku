import { test } from "node:test";
import assert from "node:assert/strict";
import { parseCapture } from "../src/core/capture.ts";

const TODAY = "2026-12-16"; // miércoles

test("captura: un correo no es un proyecto", () => {
  const p = parseCapture("t Escribir a ana.lopez+web@empresa.com !hoy @Casa", TODAY);
  assert.deepEqual([p.title, p.projectQuery, p.due], ["Escribir a ana.lopez+web@empresa.com", "Casa", TODAY]);
  assert.equal(parseCapture("d Usar soporte@x.es como contacto", TODAY).projectQuery, null);
});

test("captura: el proyecto se reconoce al principio, entre paréntesis y con corchetes", () => {
  assert.equal(parseCapture("t @casa Pintar", TODAY).projectQuery, "casa");
  assert.equal(parseCapture("t Pintar (@casa)", TODAY).projectQuery, "casa");
  assert.equal(parseCapture("t Pintar @[Casa de campo]", TODAY).projectQuery, "Casa de campo");
});

test("captura: fechas con día y mes, «pasado mañana» y signos de puntuación", () => {
  const due = (s: string) => { const p = parseCapture(`t Pagar luz ${s}`, TODAY); return [p.title, p.due, p.unparsed.length]; };
  assert.deepEqual(due("!20/12"), ["Pagar luz", "2026-12-20", 0]);
  assert.deepEqual(due("!15/12"), ["Pagar luz", "2027-12-15", 0]);
  assert.deepEqual(due("!15/12/2028"), ["Pagar luz", "2028-12-15", 0]);
  assert.deepEqual(due("!pasado mañana"), ["Pagar luz", "2026-12-18", 0]);
  assert.deepEqual(due("!viernes, en el banco"), ["Pagar luz, en el banco", "2026-12-18", 0]);
  assert.deepEqual(due("!31/02"), ["Pagar luz !31/02", null, 1]);
});
