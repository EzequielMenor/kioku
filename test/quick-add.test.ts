import { test } from "node:test";
import assert from "node:assert/strict";
import { parseQuickAdd } from "../src/core/quick-add.ts";

const NOW = new Date("2026-10-28T10:20:00"); // miércoles
const ok = (text: string) => {
  const r = parseQuickAdd(text, NOW);
  assert.ok(r.ok, `${text}: ${r.ok ? "" : r.error}`);
  return r.ok ? [r.title, r.start, r.end] : [];
};
const fail = (text: string) => { const r = parseQuickAdd(text, NOW); assert.equal(r.ok, false, text); return r.ok ? "" : r.error; };

test("texto natural: día relativo y rango de horas", () => {
  assert.deepEqual(ok("gym mañana 18-19"), ["gym", "2026-10-29T18:00", "2026-10-29T19:00"]);
  assert.deepEqual(ok("Gym hoy 18:30-19:45"), ["Gym", "2026-10-28T18:30", "2026-10-28T19:45"]);
  assert.deepEqual(ok("revisión pasado mañana de 9 a 10"), ["revisión", "2026-10-30T09:00", "2026-10-30T10:00"]);
  assert.deepEqual(ok("yoga 7h-8h30 mañana"), ["yoga", "2026-10-29T07:00", "2026-10-29T08:30"]);
});

test("texto natural: día de la semana (siempre el próximo, nunca hoy) y fechas", () => {
  assert.deepEqual(ok("dentista lunes 10:30-11:15"), ["dentista", "2026-11-02T10:30", "2026-11-02T11:15"]);
  assert.deepEqual(ok("reunión el viernes de 9 a 10"), ["reunión", "2026-10-30T09:00", "2026-10-30T10:00"]);
  assert.equal(ok("clase miércoles 10-11")[1], "2026-11-04T10:00", "mismo día de la semana = la semana que viene");
  assert.deepEqual(ok("estudiar 2026-11-05 20:00 90min"), ["estudiar", "2026-11-05T20:00", "2026-11-05T21:30"]);
  assert.equal(ok("gym 3/11 18-19")[1], "2026-11-03T18:00");
  assert.equal(ok("cena 5 de noviembre 21:00")[1], "2026-11-05T21:00");
  assert.equal(ok("fiesta 2/10 20-22")[1], "2027-10-02T20:00", "una fecha ya pasada este año es la del año que viene");
});

test("texto natural: hora suelta con duración (por defecto 1 h) y sin día = hoy", () => {
  assert.deepEqual(ok("comida hoy a las 14 1h30"), ["comida", "2026-10-28T14:00", "2026-10-28T15:30"]);
  assert.deepEqual(ok("llamar a Ana pasado mañana 17h"), ["llamar a Ana", "2026-10-30T17:00", "2026-10-30T18:00"]);
  assert.deepEqual(ok("leer 21:00 30 min"), ["leer", "2026-10-28T21:00", "2026-10-28T21:30"]);
  assert.deepEqual(ok("Entrega 2 informes mañana 18-19"), ["Entrega 2 informes", "2026-10-29T18:00", "2026-10-29T19:00"]);
});

test("texto natural: errores claros, sin adivinar", () => {
  assert.match(fail("gym mañana"), /hora/);
  assert.match(fail("mañana 18-19"), /título/);
  assert.match(fail(""), /título|hora/);
  assert.match(fail("gym mañana 25-26"), /hora/);
  assert.match(fail("gym mañana 19-18"), /fin/);
  assert.match(fail("gym mañana 90min"), /hora/);
});

test("texto natural: una fecha imposible es un error, nunca hoy", () => {
  for (const t of ["cena 31/02 18-19", "cena 30 de febrero 20:00", "médico el 12/13 10-11", "dentista 2026-13-40 10:00", "x 31/02/2027 10-11"]) assert.match(fail(t), /fecha/i, t);
});

test("texto natural: más formas de decir el día", () => {
  assert.deepEqual(ok("dentista el próximo martes 10-11"), ["dentista", "2026-11-03T10:00", "2026-11-03T11:00"]);
  assert.deepEqual(ok("dentista el martes que viene 10-11"), ["dentista", "2026-11-03T10:00", "2026-11-03T11:00"]);
  assert.deepEqual(ok("dentista el viernes de la semana que viene 10-11"), ["dentista", "2026-11-06T10:00", "2026-11-06T11:00"]);
  assert.deepEqual(ok("reunión el viernes con Ana 10-11"), ["reunión con Ana", "2026-10-30T10:00", "2026-10-30T11:00"]);
  assert.deepEqual(ok("cita en 3 días 10-11"), ["cita", "2026-10-31T10:00", "2026-10-31T11:00"]);
  assert.deepEqual(ok("cita dentro de dos semanas 10-11"), ["cita", "2026-11-11T10:00", "2026-11-11T11:00"]);
  assert.deepEqual(ok("comida el 30 a las 14"), ["comida", "2026-10-30T14:00", "2026-10-30T15:00"]);
  assert.equal(ok("comida el día 5 14-15")[1], "2026-11-05T14:00", "un día ya pasado es el del mes que viene");
  assert.equal(ok("gym 3/11/2027 18-19")[1], "2027-11-03T18:00");
  assert.equal(ok("gym 03-11-2027 18-19")[1], "2027-11-03T18:00");
  assert.equal(ok("cena 5 de noviembre de 2027 21:00")[1], "2027-11-05T21:00");
});

test("texto natural: partes del día, pm, y media y menos cuarto", () => {
  assert.deepEqual(ok("vuelo mañana a las 7 de la tarde"), ["vuelo", "2026-10-29T19:00", "2026-10-29T20:00"]);
  assert.deepEqual(ok("gym mañana a las 6 pm"), ["gym", "2026-10-29T18:00", "2026-10-29T19:00"]);
  assert.deepEqual(ok("gym 6:30pm"), ["gym", "2026-10-28T18:30", "2026-10-28T19:30"]);
  assert.deepEqual(ok("partido sábado a las 9 y media"), ["partido", "2026-10-31T09:30", "2026-10-31T10:30"]);
  assert.deepEqual(ok("té hoy a las 5 menos cuarto de la tarde"), ["té", "2026-10-28T16:45", "2026-10-28T17:45"]);
  assert.deepEqual(ok("reunión a las 9 de la mañana"), ["reunión", "2026-10-28T09:00", "2026-10-28T10:00"], "«de la mañana» no es el día siguiente");
  assert.deepEqual(ok("reunión mañana por la mañana a las 9"), ["reunión", "2026-10-29T09:00", "2026-10-29T10:00"]);
  assert.deepEqual(ok("cine esta noche a las 9"), ["cine", "2026-10-28T21:00", "2026-10-28T22:00"]);
  assert.deepEqual(ok("taller de 5 a 7 de la tarde"), ["taller", "2026-10-28T17:00", "2026-10-28T19:00"]);
  assert.deepEqual(ok("taller de 11 a 1 de la tarde"), ["taller", "2026-10-28T11:00", "2026-10-28T13:00"]);
  assert.deepEqual(ok("comida a las 12 del mediodía"), ["comida", "2026-10-28T12:00", "2026-10-28T13:00"]);
  assert.deepEqual(ok("curso de las 9 a las 10.30"), ["curso", "2026-10-28T09:00", "2026-10-28T10:30"]);
  assert.deepEqual(ok("clase mañana a las 18 1 hora y media"), ["clase", "2026-10-29T18:00", "2026-10-29T19:30"]);
  assert.deepEqual(ok("clase 1h30 a las 18"), ["clase", "2026-10-28T18:00", "2026-10-28T19:30"]);
});

test("texto natural: cantidades que no son horas", () => {
  assert.deepEqual(ok("correr 5-10 km mañana 8-9"), ["correr 5-10 km", "2026-10-29T08:00", "2026-10-29T09:00"]);
  assert.deepEqual(ok("leer páginas 10-20 mañana a las 18"), ["leer páginas 10-20", "2026-10-29T18:00", "2026-10-29T19:00"]);
  assert.deepEqual(ok("leer 10-20 mañana a las 18"), ["leer 10-20", "2026-10-29T18:00", "2026-10-29T19:00"]);
  assert.match(fail("leer páginas 10-20"), /hora/);
  assert.match(fail("gym 18-19 o 20-21"), /varias horas/);
});

test("texto natural: el título se conserva aunque lleve otros alfabetos", () => {
  assert.equal(ok("한국어 수업 mañana 18-19")[0], "한국어 수업");
});
