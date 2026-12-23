// JARV-52: operadores de búsqueda sobre el índice real, con fechas, etiquetas, carpetas, tipos y frases exactas.
import { test } from "node:test";
import assert from "node:assert/strict";
import { utimesSync } from "node:fs";
import path from "node:path";
import { Index } from "../src/core/index.ts";
import { Vault } from "../src/core/vault.ts";
import { tmpVault } from "./helpers.ts";

const note = (fm: string, body: string) => `---\ntype: note\n${fm}---\n${body}\n`;
const task = (fm: string, body: string) => `---\ntype: task\nstatus: todo\n${fm}---\n${body}\n`;

const FILES: Record<string, string> = {
  "Recursos/Lectura Noviembre.md": note("tags: [lectura]\ncreated: 2026-11-10T09:00:00.000Z\n", "# Lectura Noviembre\nUn capítulo sobre el huerto."),
  "Recursos/Lectura Octubre.md": note("tags: [Lectura]\ncreated: 2026-10-20T09:00:00.000Z\n", "# Lectura Octubre\ncapítulo antiguo."),
  "Recursos/Lectura Diciembre.md": note("tags: [lectura]\ncreated: 2026-12-01T09:00:00.000Z\n", "# Lectura Diciembre\notro capítulo."),
  "Recursos/Sin etiqueta.md": note("created: 2026-11-15T09:00:00.000Z\n", "# Sin etiqueta\ncapítulo sin etiqueta."),
  "Recursos viejos/Nota.md": note("tags: [lectura]\ncreated: 2026-11-05T09:00:00.000Z\n", "# Nota vieja\ncapítulo en carpeta parecida."),
  "Notas/Solo Mtime.md": note("tags: [lectura]\n", "# Solo Mtime\ncapítulo sin created."),
  "Notas/Frase exacta.md": note("tags: [lectura]\ncreated: 2026-11-11T09:00:00.000Z\n", "# Frase exacta\nAquí hay capítulo sobre el huerto de verdad."),
  "Notas/Plural.md": note("created: 2026-11-12T09:00:00.000Z\n", "# Plural\nmuchos capítulos interesantes."),
  "Notas/Url.md": note("created: 2026-11-13T09:00:00.000Z\n", "# Url\nVisita https://ejemplo.com/ruta a las 10:30. foo:bar"),
  "Tareas/Leer capítulo.md": task("tags: [lectura]\ncreated: 2026-11-06T09:00:00.000Z\n", "# Leer capítulo\ncapítulo pendiente."),
  "Tareas/Tarea sin etiqueta.md": task("created: 2026-11-07T09:00:00.000Z\n", "# Tarea sin etiqueta\ncapítulo de tarea."),
  "Privado/Secreto.md": note("tags: [lectura, secreto]\ncreated: 2026-11-08T09:00:00.000Z\n", "# Secreto\ncapítulo privado."),
};

async function indexed() {
  const tmp = tmpVault(FILES);
  const mtime = new Date(2026, 10, 12, 10, 0, 0); // 12 nov 2026 hora local
  utimesSync(path.join(tmp.root, "Notas/Solo Mtime.md"), mtime, mtime);
  const index = new Index(":memory:");
  await index.sync(new Vault(tmp.root));
  return { ...tmp, index };
}

test("criterio de aceptación: tag:lectura después:2026-11 \"capítulo\"", async () => {
  const t = await indexed();
  try {
    const paths = t.index.search('tag:lectura después:2026-11 "capítulo"', 50).map((h) => h.path).sort();
    assert.deepEqual(paths, [
      "Notas/Frase exacta.md",
      "Notas/Solo Mtime.md",
      "Privado/Secreto.md",
      "Recursos viejos/Nota.md",
      "Recursos/Lectura Diciembre.md",
      "Recursos/Lectura Noviembre.md",
      "Tareas/Leer capítulo.md",
    ].sort(), "incluye noviembre (desde el día 1) y diciembre; excluye octubre y sin etiqueta");
    // La nota de octubre tiene mtime actual, pero manda created; la de Solo Mtime usa mtime local.
    assert.ok(!paths.includes("Recursos/Lectura Octubre.md"));
    assert.ok(!paths.includes("Recursos/Sin etiqueta.md"));
  } finally { t.index.close(); t.cleanup(); }
});

test("antes: excluye el límite y acepta año, mes y día; después: lo incluye", async () => {
  const t = await indexed();
  try {
    const oct = t.index.search("antes:2026-11", 50).map((h) => h.path);
    assert.ok(oct.includes("Recursos/Lectura Octubre.md"));
    assert.ok(!oct.includes("Recursos/Lectura Noviembre.md"));
    assert.ok(!oct.includes("Notas/Solo Mtime.md"), "12 de noviembre no es antes de noviembre");
    const dic = t.index.search("despues:2026-12", 50).map((h) => h.path);
    assert.deepEqual(dic, ["Recursos/Lectura Diciembre.md"]);
    const dia = t.index.search("antes:2026-11-12", 50).map((h) => h.path);
    assert.ok(dia.includes("Notas/Frase exacta.md"));
    assert.ok(!dia.includes("Notas/Solo Mtime.md"), "antes del 12 excluye el 12");
    const desde = t.index.search("después:2026-11-12", 50).map((h) => h.path);
    assert.ok(desde.includes("Notas/Solo Mtime.md"), "desde el 12 incluye el 12");
    assert.ok(desde.includes("Notas/Url.md"));
    assert.ok(!desde.includes("Notas/Frase exacta.md"));
  } finally { t.index.close(); t.cleanup(); }
});

test("tag:, path:/carpeta:, type: e is:tarea filtran con el resto de la búsqueda", async () => {
  const t = await indexed();
  try {
    const tag = t.index.search("tag:LECTURA", 50).map((h) => h.path);
    assert.ok(tag.includes("Recursos/Lectura Noviembre.md"));
    assert.ok(tag.includes("Tareas/Leer capítulo.md"));
    assert.ok(!tag.includes("Recursos/Sin etiqueta.md"));
    assert.ok(!tag.includes("Notas/Plural.md"));

    const carpeta = t.index.search("path:Recursos capítulo", 50).map((h) => h.path);
    assert.ok(carpeta.includes("Recursos/Lectura Noviembre.md"));
    assert.ok(!carpeta.includes("Recursos viejos/Nota.md"), "la carpeta parecida no entra");
    assert.ok(!carpeta.includes("Notas/Frase exacta.md"));
    assert.deepEqual(t.index.search("carpeta:Recursos", 50).map((h) => h.path).sort(), [
      "Recursos/Lectura Diciembre.md", "Recursos/Lectura Noviembre.md", "Recursos/Lectura Octubre.md", "Recursos/Sin etiqueta.md",
    ].sort());

    const tareas = t.index.search("type:tarea", 50).map((h) => h.path).sort();
    assert.deepEqual(tareas, ["Tareas/Leer capítulo.md", "Tareas/Tarea sin etiqueta.md"]);
    assert.deepEqual(t.index.search("is:tarea", 50).map((h) => h.path).sort(), tareas);
    assert.deepEqual(t.index.search("type:task capítulo", 50).map((h) => h.path).sort(), tareas);
    assert.deepEqual(t.index.search("type:recurso", 50), []);
  } finally { t.index.close(); t.cleanup(); }
});

test("etiquetas, carpetas y tipos sin texto devuelven resultados por fecha de modificación", async () => {
  const t = await indexed();
  try {
    const hits = t.index.search("tag:lectura", 3);
    assert.equal(hits.length, 3);
    assert.ok(hits.every((h) => t.index.getNote(h.path)?.tags.some((tag) => tag.toLowerCase() === "lectura")));
    assert.ok(hits[0]!.snippet.length > 0);
    assert.deepEqual(t.index.search("tag:no_existe", 50), []);
  } finally { t.index.close(); t.cleanup(); }
});

test("frases exactas: palabras seguidas, sin acento y sin confundir plurales", async () => {
  const t = await indexed();
  try {
    const exacta = t.index.search('"capítulo sobre el huerto"', 50).map((h) => h.path).sort();
    assert.deepEqual(exacta, ["Notas/Frase exacta.md", "Recursos/Lectura Noviembre.md"]);
    assert.deepEqual(t.index.search('"capitulo antiguo"', 50).map((h) => h.path), ["Recursos/Lectura Octubre.md"]);
    assert.deepEqual(t.index.search('"capítulo imaginario"', 50), []);
    assert.deepEqual(t.index.search('"capítulo"', 50).map((h) => h.path).some((p) => p === "Notas/Plural.md"), false, "no confunde capítulo con capítulos");
    const combo = t.index.search('tag:lectura "sobre el huerto"', 50).map((h) => h.path).sort();
    assert.deepEqual(combo, ["Notas/Frase exacta.md", "Recursos/Lectura Noviembre.md"]);
  } finally { t.index.close(); t.cleanup(); }
});

test("URL, hora, operador desconocido, vacío o inválido no rompen ni esconden sin explicación", async () => {
  const t = await indexed();
  try {
    assert.deepEqual(t.index.search("https://ejemplo.com/ruta", 50).map((h) => h.path), ["Notas/Url.md"]);
    assert.deepEqual(t.index.search("10:30", 50).map((h) => h.path), ["Notas/Url.md"]);
    assert.deepEqual(t.index.search("foo:bar", 50).map((h) => h.path), ["Notas/Url.md"]);
    assert.deepEqual(t.index.search("tag:", 50), []);
    assert.deepEqual(t.index.search("después:", 50), []);
    const withText = t.index.search("tag: capítulo", 50).map((h) => h.path);
    assert.ok(withText.includes("Recursos/Sin etiqueta.md"), "el texto sigue buscándose aunque «tag:» esté vacío");
    const badDate = t.index.search("después:2026-13 capítulo", 50).map((h) => h.path);
    assert.ok(badDate.includes("Notas/Frase exacta.md"), "una fecha inválida se ignora y no esconde el resto");
    const combined = t.index.search('tag: https://ejemplo.com/ruta', 50).map((h) => h.path);
    assert.deepEqual(combined, ["Notas/Url.md"]);
  } finally { t.index.close(); t.cleanup(); }
});

test("inyección en operadores: todo va con parámetros, no se cuela todo el índice", async () => {
  const t = await indexed();
  try {
    for (const q of [
      "tag:' OR 1=1 --",
      'path:" OR 1=1 --',
      "antes:2026-11' OR '1'='1",
      'type:" OR 1=1 --',
      'is:" OR 1=1 --',
      'tag:x" OR "1"="1',
    ]) {
      assert.doesNotThrow(() => t.index.search(q, 50), q);
      assert.ok(t.index.search(q, 50).length < 5, `no devuelve todo con «${q}»`);
    }
  } finally { t.index.close(); t.cleanup(); }
});

test("títulos con dos puntos o comillas se encuentran desde el buscador y desde index.search interno", async () => {
  const tmp = tmpVault({
    "Notas/Dos puntos.md": note('title: "Reunión: presupuesto"\ncreated: 2026-11-10T09:00:00.000Z\n', "# Reunión: presupuesto\ncuerpo con la reunión."),
    "Notas/Comillas.md": note('title: \'La "mejor" nota\'\ncreated: 2026-11-10T09:00:00.000Z\n', "# La \"mejor\" nota\ncuerpo con la nota."),
    "Notas/TODO.md": note('title: "TODO: llamar"\ncreated: 2026-11-10T09:00:00.000Z\n', "# TODO: llamar\nllamar al fontanero."),
    "Notas/Nota sola.md": note('title: "Nota:"\ncreated: 2026-11-10T09:00:00.000Z\n', "# Nota:\nsolo una nota."),
    "Notas/Otra con menciones.md": note("created: 2026-11-10T09:00:00.000Z\n", "# Otra\nVer Reunión: presupuesto y también La \"mejor\" nota.\n"),
  });
  const index = new Index(":memory:");
  try {
    await index.sync(new Vault(tmp.root));
    for (const [q, expected] of [
      ["Reunión: presupuesto", "Notas/Dos puntos.md"],
      ['La "mejor" nota', "Notas/Comillas.md"],
      ["TODO: llamar", "Notas/TODO.md"],
      ["Nota:", "Notas/Nota sola.md"],
    ] as const) {
      assert.equal(index.search(q, 20)[0]?.path, expected, `buscador: «${q}»`);
    }
    // Enlaces entre notas: menciones sin enlazar de títulos con dos puntos y con comillas.
    assert.ok(index.unlinkedMentions("Notas/Dos puntos.md").some((b) => b.path === "Notas/Otra con menciones.md"));
    assert.ok(index.unlinkedMentions("Notas/Comillas.md").some((b) => b.path === "Notas/Otra con menciones.md"));
  } finally { index.close(); tmp.cleanup(); }
});

test("facets: carpetas y etiquetas con recuentos sobre todas las notas", async () => {
  const t = await indexed();
  try {
    const facets = t.index.facets();
    const folder = (v: string) => facets.folders.find((f) => f.value === v)?.count;
    assert.equal(folder("Recursos"), 4, "Recursos/Lectura Noviembre, Octubre, Diciembre y Sin etiqueta");
    assert.equal(facets.folders.some((f) => f.value === "Recursos/Lectura"), false);
    assert.equal(folder("Recursos viejos"), 1);
    assert.equal(folder("Tareas"), 2);
    const tag = (v: string) => facets.tags.find((x) => x.value === v)?.count;
    assert.equal(tag("lectura"), 8, "mayúsculas/minúsculas se unen y se cuentan por nota");
    assert.equal(tag("secreto"), 1);
  } finally { t.index.close(); t.cleanup(); }
});
