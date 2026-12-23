import { test } from "node:test";
import assert from "node:assert/strict";
import { checklistProgress, extractRepeat, firstDue, formatRepeat, nextDue, parseRepeat, resetChecklist, ruleForNext } from "../src/core/repeat.ts";

const rule = (s: string) => { const r = parseRepeat(s); assert.ok(r, `no entendió «${s}»`); return r; };

test("repetición: formas entendidas y su escritura canónica", () => {
  for (const [input, canonical] of [
    ["cada día", "cada día"], ["Cada dia", "cada día"], ["todos los días", "cada día"],
    ["cada semana", "cada semana"],
    ["cada lunes", "cada lunes"], ["todos los lunes", "cada lunes"], ["cada jueves y lunes", "cada lunes y jueves"],
    ["cada lunes, miércoles y sábado", "cada lunes, miércoles y sábado"],
    ["cada mes", "cada mes"], ["cada mes el día 31", "cada mes el día 31"], ["el día 5 de cada mes", "cada mes el día 5"],
    ["3 días después de hacerla", "cada 3 días después de hacerla"],
    ["cada 10 días tras completarla", "cada 10 días después de hacerla"],
    ["cada día después de hacerla", "cada día después de hacerla"],
  ]) assert.equal(formatRepeat(rule(input)), canonical, input);
});

test("repetición: lo que no se entiende no se inventa", () => {
  for (const input of ["cada 3 días", "cada dos semanas", "cada año", "cada quincena", "a veces", "cada mes el día 32", "cada 0 días después de hacerla", "cada lunes por medio", ""]) {
    assert.equal(parseRepeat(input), null, input);
  }
});

test("repetición: se saca de la línea de captura y conserva el resto", () => {
  const got = (s: string) => { const x = extractRepeat(s); return [x.rest, x.rule && formatRepeat(x.rule), x.unparsed]; };
  assert.deepEqual(got("Sacar la basura cada lunes"), ["Sacar la basura", "cada lunes", null]);
  assert.deepEqual(got("cada mes pagar el alquiler"), ["pagar el alquiler", "cada mes", null]);
  assert.deepEqual(got("Regar 3 días después de hacerla p2"), ["Regar p2", "cada 3 días después de hacerla", null]);
  assert.deepEqual(got("Llamar a cada cliente"), ["Llamar a cada cliente", null, null]);
  assert.deepEqual(got("Revisar el filtro cada dos semanas"), ["Revisar el filtro cada dos semanas", null, "cada dos semanas"]);
  assert.deepEqual(got("Pastilla cada 8 horas"), ["Pastilla cada 8 horas", null, "cada 8 horas"]);
  assert.deepEqual(got("Leer el informe de los lunes"), ["Leer el informe de los lunes", null, null]);
  // Un ordinal o «cuarto» en el título no estropea la regla; «el primer lunes de cada mes» no es «cada mes».
  assert.deepEqual(got("Limpiar el cuarto cada lunes"), ["Limpiar el cuarto", "cada lunes", null]);
  assert.deepEqual(got("Revisar el segundo piso cada mes"), ["Revisar el segundo piso", "cada mes", null]);
  for (const s of ["Cuentas el primer lunes de cada mes", "Cuentas el último día cada mes", "Regar dos veces cada semana"]) assert.equal(got(s)[1], null, s);
});

// 2026-12-23 es miércoles.
const next = (r: string, due: string | null, done: string) => nextDue(rule(r), due, done);

test("fecha siguiente: semanal a tiempo, antes y tarde", () => {
  assert.equal(next("cada semana", "2026-12-23", "2026-12-23"), "2026-12-30");
  assert.equal(next("cada semana", "2026-12-28", "2026-12-23"), "2027-01-04", "antes de tiempo: la siguiente a su vencimiento");
  assert.equal(next("cada semana", "2026-12-01", "2026-12-23"), "2026-12-29", "tarde: sin acumular, mismo día de la semana");
  assert.equal(next("cada lunes", "2026-12-28", "2026-12-23"), "2027-01-04");
  assert.equal(next("cada lunes", "2026-12-07", "2026-12-23"), "2026-12-28");
  assert.equal(next("cada lunes y jueves", "2026-12-28", "2026-12-28"), "2026-12-31");
  assert.equal(next("cada semana", null, "2026-12-23"), "2026-12-30");
  assert.equal(next("cada día", "2026-12-01", "2026-12-31"), "2027-01-01");
});

test("fecha siguiente: meses cortos, 29 de febrero y cambio de hora", () => {
  assert.equal(next("cada mes el día 31", "2027-01-31", "2027-01-31"), "2027-02-28");
  assert.equal(next("cada mes el día 31", "2027-02-28", "2027-02-28"), "2027-03-31");
  assert.equal(next("cada mes el día 31", "2027-04-30", "2027-04-30"), "2027-05-31");
  assert.equal(next("cada mes el día 29", "2028-01-29", "2028-01-29"), "2028-02-29");
  assert.equal(next("cada mes el día 29", "2028-02-29", "2028-02-29"), "2028-03-29");
  assert.equal(next("cada mes", "2027-01-31", "2027-01-31"), "2027-02-28");
  assert.equal(formatRepeat(ruleForNext(rule("cada mes"), "2027-01-31", "2027-01-31")), "cada mes el día 31", "la nueva recuerda el 31");
  assert.equal(formatRepeat(ruleForNext(rule("cada mes"), "2027-01-15", "2027-01-15")), "cada mes");
  assert.equal(next("cada mes", null, "2026-12-23"), "2027-01-23");
  // Cambios de hora europeos: fechas de calendario, sin horas.
  assert.equal(next("cada día", "2027-03-27", "2027-03-27"), "2027-03-28");
  assert.equal(next("cada día", "2027-03-28", "2027-03-28"), "2027-03-29");
  assert.equal(next("cada día", "2027-10-31", "2027-10-31"), "2027-11-01");
});

test("fecha siguiente: N días después de hacerla cuenta desde que se completa", () => {
  assert.equal(next("cada 3 días después de hacerla", "2026-12-01", "2026-12-23"), "2026-12-26");
  assert.equal(next("cada 3 días después de hacerla", "2027-01-10", "2026-12-23"), "2026-12-26");
});

test("primer vencimiento de una serie nueva", () => {
  const first = (r: string) => firstDue(rule(r), "2026-12-23");
  assert.equal(first("cada lunes"), "2026-12-28");
  assert.equal(first("cada miércoles"), "2026-12-23");
  assert.equal(first("cada día"), "2026-12-23");
  assert.equal(first("cada mes el día 5"), "2027-01-05");
  assert.equal(first("cada 3 días después de hacerla"), null);
});

test("subtareas: casillas anidadas cuentan y las de código no", () => {
  const body = "- [x] uno\n  - [ ] anidada\n\t\t* [X] más\n1. [ ] numerada\n> - [x] citada\n```\n- [ ] ejemplo\n```\n- [a] no es casilla\n- [ ]\n";
  assert.deepEqual(checklistProgress(body), { done: 3, total: 6 });
  assert.equal(checklistProgress("Sin casillas [x]"), null);
  assert.equal(resetChecklist(body), "- [ ] uno\n  - [ ] anidada\n\t\t* [ ] más\n1. [ ] numerada\n> - [ ] citada\n```\n- [ ] ejemplo\n```\n- [a] no es casilla\n- [ ]\n");
  assert.equal(resetChecklist("- [x] a\r\n- [x] b\r\n"), "- [ ] a\r\n- [ ] b\r\n");
});
