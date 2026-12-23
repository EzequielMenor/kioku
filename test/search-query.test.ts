// JARV-52: análisis de operadores de búsqueda, en un módulo propio y reutilizable.
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseSearchQuery, removeSearchChip, SEARCH_DATE_RULE, SEARCH_OPERATORS_HELP, searchTokenAt } from "../src/core/search-query.ts";

test("consulta sin operadores: texto intacto y sin filtros", () => {
  for (const q of ["reunión", "C++", "fontanero cocina precio", "de la", "  Arquitectura  ", "https://ejemplo.com/a?x=1", "10:30"]) {
    const p = parseSearchQuery(q);
    assert.equal(p.plain, true, q);
    assert.deepEqual(p.filters, [], q);
    assert.deepEqual(p.phrases, [], q);
    assert.equal(p.text, q.trim(), q);
  }
});

test("tag:, después:, fecha y frase exacta se reconocen juntos", () => {
  const p = parseSearchQuery('tag:lectura después:2026-11 "capítulo"');
  assert.equal(p.plain, false);
  assert.deepEqual(p.filters, [
    { kind: "tag", value: "lectura", raw: "tag:lectura", start: 0, end: 11 },
    { kind: "after", value: "2026-11-01", raw: "después:2026-11", start: 12, end: 27 },
  ]);
  assert.equal(p.phrases.length, 1);
  assert.equal(p.phrases[0]!.value, "capítulo");
  assert.equal(p.text, "");
  assert.deepEqual(p.notices, []);
  assert.equal(p.chips.length, 3, "dos operadores y la frase, todos como chips");
});

test("antes/después aceptan AAAA, AAAA-MM y AAAA-MM-DD y «despues» sin tilde", () => {
  const before = (v: string) => parseSearchQuery(`antes:${v}`).filters[0];
  const after = (v: string) => parseSearchQuery(`despues:${v}`).filters[0];
  assert.equal(before("2026")?.value, "2026-01-01");
  assert.equal(before("2026-11")?.value, "2026-11-01");
  assert.equal(before("2026-11-15")?.value, "2026-11-15");
  assert.equal(after("2026")?.value, "2026-01-01");
  assert.equal(after("2026-11")?.value, "2026-11-01");
  assert.equal(after("2026-11-15")?.value, "2026-11-15");
  assert.equal(parseSearchQuery("después:2026-11").filters[0]?.value, "2026-11-01");
  assert.equal(parseSearchQuery("ANTES:2026-11").filters[0]?.kind, "before");
});

test("operadores: path/carpeta, type y is:tarea", () => {
  assert.equal(parseSearchQuery("path:Recursos/Libros").filters[0]?.value, "recursos/libros");
  assert.equal(parseSearchQuery("carpeta:Recursos/").filters[0]?.value, "recursos");
  assert.equal(parseSearchQuery("type:task").filters[0]?.value, "task");
  assert.equal(parseSearchQuery("type:Tarea").filters[0]?.value, "task");
  assert.equal(parseSearchQuery("is:tarea").filters[0]?.kind, "type");
  assert.equal(parseSearchQuery("is:tarea").filters[0]?.value, "task");
});

test("dos puntos sin valor pegado no son operador desconocido", () => {
  for (const q of ["Reunión: presupuesto", "TODO: llamar", "Nota:"]) {
    const p = parseSearchQuery(q);
    assert.deepEqual(p.notices, [], q);
    assert.equal(p.plain, true, q);
    assert.equal(p.text, q, q);
  }
  const glued = parseSearchQuery("etiq:lectura");
  assert.equal(glued.notices.length, 1);
  assert.match(glued.notices[0]!.message, /etiq:/);
  assert.equal(glued.text, "etiq:lectura");
  assert.equal(parseSearchQuery("foo:bar").notices.length, 1, "con valor pegado sí avisa");
  assert.equal(parseSearchQuery("foo: bar").notices.length, 0, "con espacio después de los dos puntos no");
});

test("valores inválidos o a medio escribir avisan y no rompen la consulta", () => {
  const empty = parseSearchQuery("tag:");
  assert.equal(empty.plain, false);
  assert.deepEqual(empty.filters, []);
  assert.equal(empty.notices.length, 1);
  assert.match(empty.notices[0]!.message, /tag:/);
  assert.equal(empty.text, "");

  const badDate = parseSearchQuery("después:2026-13 lectura");
  assert.deepEqual(badDate.filters, []);
  assert.equal(badDate.notices.length, 1);
  assert.match(badDate.notices[0]!.message, /fecha/i);
  assert.equal(badDate.text, "lectura", "el texto útil sigue buscándose");
  assert.equal(parseSearchQuery("antes:2026-02-30").filters.length, 0);

  const unknown = parseSearchQuery("foo:bar lectura");
  assert.deepEqual(unknown.filters, []);
  assert.equal(unknown.notices.length, 1);
  assert.match(unknown.notices[0]!.message, /foo:/);
  assert.equal(unknown.text, "foo:bar lectura");

  for (const q of ["https://ejemplo.com/a", "10:30", "http://x.test", "C:\\ruta"]) {
    const p = parseSearchQuery(q);
    assert.deepEqual(p.filters, [], q);
    assert.equal(p.text, q, q);
  }
});

test("frases exactas: comillas cerradas, vacías y sin cerrar", () => {
  const p = parseSearchQuery('"dos palabras" tag:lectura');
  assert.equal(p.phrases.length, 1);
  assert.equal(p.phrases[0]!.value, "dos palabras");
  assert.equal(p.text, "");
  const empty = parseSearchQuery('"" lectura');
  assert.equal(empty.phrases.length, 0);
  assert.equal(empty.text, "lectura");
  assert.equal(empty.notices.length, 1);
  const open = parseSearchQuery('"sin cerrar lectura');
  assert.equal(open.phrases.length, 0);
  assert.match(open.text, /lectura/);
  assert.equal(open.notices.length, 1);
});

test("chips: quitar un operador conserva el resto de la consulta", () => {
  const q = 'tag:lectura después:2026-11 "capítulo"';
  const p = parseSearchQuery(q);
  const noTag = removeSearchChip(q, p.chips[0]!);
  assert.equal(noTag, 'después:2026-11 "capítulo"');
  const noDate = removeSearchChip(q, p.chips[1]!);
  assert.equal(noDate, 'tag:lectura "capítulo"');
  const noPhrase = removeSearchChip(q, p.chips[2]!);
  assert.equal(noPhrase, "tag:lectura después:2026-11");
});

test("token activo para el autocompletado", () => {
  assert.deepEqual(searchTokenAt("tag:lec", 7), { start: 0, end: 7, raw: "tag:lec", key: "tag", value: "lec" });
  assert.deepEqual(searchTokenAt("tag:lectura ", 12), { start: 12, end: 12, raw: "", key: "", value: "" });
  assert.equal(searchTokenAt("ta", 2)?.value, "ta");
  assert.equal(searchTokenAt('path:"Mis notas', 14)?.key, "path");
});

test("ayuda: incluye todos los operadores y explica sobre qué fecha actúan", () => {
  const help = SEARCH_OPERATORS_HELP.map((h) => h.syntax).join(" ");
  for (const op of ["tag:", "path:", "carpeta:", "type:", "is:tarea", "antes:", "después:", '"capítulo"']) assert.ok(help.includes(op), op);
  assert.match(SEARCH_DATE_RULE, /created/);
  assert.match(SEARCH_DATE_RULE, /modificación/);
  const dateHelp = SEARCH_OPERATORS_HELP.find((h) => h.syntax.includes("después:"))!.description;
  assert.match(dateHelp, /AAAA/);
});
