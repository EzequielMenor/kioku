import { test } from "node:test";
import assert from "node:assert/strict";
import { Index } from "../src/core/index.ts";
import { Vault } from "../src/core/vault.ts";
import { tmpVault } from "./helpers.ts";

const FILES = {
  "Proyectos/Kioku.md": "---\ntype: project\nstatus: active\naliases: [Segundo cerebro]\n---\n# Kioku\nVer [[Notas/Arquitectura]]\n",
  "Notas/Arquitectura.md": "# Arquitectura\nUsa SQLite como índice. Canción de prueba. Relacionado con [[Kioku]] y [[Segundo cerebro]].\n",
  "Notas/Otra.md": "Hablo de Arquitectura sin enlazar. #idea\n",
  "Tareas/Cablear watcher.md": '---\ntype: task\nstatus: doing\nproject: "[[Kioku]]"\ndue: 2026-10-27\npriority: 1\n---\ncuerpo',
  "Notas/Rota.md": "enlace roto [[No existe]]",
  ".obsidian/app.json": "{}",
};

test("sync indexa, resuelve enlaces por nombre/alias/ruta y calcula backlinks", async () => {
  const { root, cleanup } = tmpVault(FILES);
  try {
    const ix = new Index(":memory:");
    const r = await ix.sync(new Vault(root));
    assert.equal(r.added, 5); // .obsidian ignorado
    assert.equal(ix.count(), 5);
    const bl = ix.backlinks("Proyectos/Kioku.md").map((b) => b.path).sort();
    assert.deepEqual(bl, ["Notas/Arquitectura.md", "Tareas/Cablear watcher.md"]);
    assert.deepEqual(ix.backlinks("Notas/Arquitectura.md").map((b) => b.path), ["Proyectos/Kioku.md"]);
    const out = ix.outgoing("Notas/Rota.md");
    assert.equal(out[0].path, null);
    // el alias y el nombre apuntan al mismo destino: un solo backlink
    assert.equal(ix.backlinks("Proyectos/Kioku.md").filter((b) => b.path === "Notas/Arquitectura.md").length, 1);
  } finally { cleanup(); }
});

test("tareas: relación con proyecto resuelta, estado y fecha", async () => {
  const { root, cleanup } = tmpVault(FILES);
  try {
    const ix = new Index(":memory:");
    await ix.sync(new Vault(root));
    const t = ix.tasks({ status: ["todo", "doing"] });
    assert.equal(t.length, 1);
    assert.equal(t[0].projectPath, "Proyectos/Kioku.md");
    assert.equal(t[0].projectTitle, "Kioku");
    assert.equal(t[0].due, "2026-10-27");
    assert.equal(t[0].priority, 1);
  } finally { cleanup(); }
});

test("búsqueda: título difuso primero, FTS sin acentos, prefijo", async () => {
  const { root, cleanup } = tmpVault(FILES);
  try {
    const ix = new Index(":memory:");
    await ix.sync(new Vault(root));
    assert.equal(ix.search("arquit")[0].path, "Notas/Arquitectura.md");
    assert.equal(ix.search("arquit")[0].kind, "title");
    const c = ix.search("cancion"); // sin acento encuentra "Canción"
    assert.equal(c[0].path, "Notas/Arquitectura.md");
    assert.equal(c[0].kind, "content");
    assert.match(c[0].snippet, /«Canción»/);
    assert.deepEqual(ix.search("zzzz"), []);
  } finally { cleanup(); }
});

test("menciones sin enlazar", async () => {
  const { root, cleanup } = tmpVault(FILES);
  try {
    const ix = new Index(":memory:");
    await ix.sync(new Vault(root));
    const m = ix.unlinkedMentions("Notas/Arquitectura.md").map((x) => x.path);
    assert.deepEqual(m, ["Notas/Otra.md"]);
  } finally { cleanup(); }
});

test("sync incremental: detecta cambios y borrados; reindex desde cero da el mismo resultado", async () => {
  const { root, cleanup } = tmpVault(FILES);
  try {
    const vault = new Vault(root);
    const ix = new Index(":memory:");
    await ix.sync(vault);
    assert.deepEqual(await ix.sync(vault), { added: 0, updated: 0, removed: 0 });
    await vault.write("Notas/Nueva.md", "nueva [[Kioku]]");
    await vault.trash("Notas/Rota.md");
    const r = await ix.sync(vault);
    assert.deepEqual(r, { added: 1, updated: 0, removed: 1 });
    const snap = (i: Index) => JSON.stringify({
      n: i.listNotes().map((x) => [x.path, x.hash]).sort(),
      b: i.backlinks("Proyectos/Kioku.md").map((x) => x.path).sort(),
    });
    const fresh = new Index(":memory:");
    await fresh.sync(vault);
    assert.equal(snap(ix), snap(fresh));
  } finally { cleanup(); }
});

test("YAML inválido: se indexa como texto y se marca", async () => {
  const { root, cleanup } = tmpVault({ "a.md": "---\nx: [roto\n---\ncontenido buscable" });
  try {
    const ix = new Index(":memory:");
    await ix.sync(new Vault(root));
    assert.equal(ix.getNote("a.md")?.fmError, true);
    assert.equal(ix.search("buscable")[0].path, "a.md");
  } finally { cleanup(); }
});

test("graph: nodos conectados, vecindario con focus, ignora enlaces rotos", async () => {
  const { root, cleanup } = tmpVault(FILES);
  try {
    const ix = new Index(":memory:");
    await ix.sync(new Vault(root));
    const g = ix.graph();
    const paths = g.nodes.map((n) => n.path).sort();
    assert.deepEqual(paths, ["Notas/Arquitectura.md", "Proyectos/Kioku.md", "Tareas/Cablear watcher.md"]);
    assert.equal(g.total, 5);
    assert.equal(g.isolated, 2); // Otra.md y Rota.md (su enlace no resuelve)
    assert.equal(g.edges.length, 3); // Kioku↔Arquitectura (2 sentidos) + tarea→Kioku
    const local = ix.graph({ focus: "Tareas/Cablear watcher.md", depth: 1 });
    assert.deepEqual(local.nodes.map((n) => n.path).sort(), ["Proyectos/Kioku.md", "Tareas/Cablear watcher.md"]);
    const knowledge = ix.graph({ types: ["note", "resource"] });
    assert.ok(knowledge.nodes.every((n) => n.type === "note" || n.type === "resource"));
    assert.ok(!knowledge.nodes.some((n) => n.path === "Proyectos/Kioku.md" || n.path === "Tareas/Cablear watcher.md"));
  } finally { cleanup(); }
});

test("búsqueda: si no todas las palabras aparecen, completa con las notas que tienen más de ellas (sin palabras vacías)", async () => {
  const { root, cleanup } = tmpVault({
    "Notas/Presupuesto cocina.md": "Fontanero Ramón: 1.850 € por mover la toma de agua. Encimera de cuarzo: 2.300 €.\n",
    "Notas/Médico.md": "Dra. Lucía Pardo. Alergia a la amoxicilina.\n",
    "Notas/Receta.md": "Croquetas: bechamel con leche y harina.\n",
    "Notas/Ambas.md": "El fontanero vino a la cocina.\n",
  });
  try {
    const ix = new Index(":memory:");
    await ix.sync(new Vault(root));
    // Antes: «precio» no está en la nota y el AND de FTS5 no devolvía nada.
    const hits = ix.search("fontanero cocina precio").map((h) => h.path);
    assert.ok(hits.includes("Notas/Presupuesto cocina.md"), JSON.stringify(hits));
    assert.ok(!hits.includes("Notas/Receta.md"));
    // Una pregunta entera: las palabras vacías («a», «qué», «soy») no cuentan.
    assert.equal(ix.search("¿A qué medicamento soy alérgico? alergia")[0]?.path, "Notas/Médico.md");
    // Lo que contiene todas las palabras sigue saliendo primero.
    assert.equal(ix.search("fontanero vino")[0].path, "Notas/Ambas.md");
    assert.ok(ix.search("fontanero vino").some((h) => h.path === "Notas/Presupuesto cocina.md"), "y después las que tienen alguna");
    assert.deepEqual(ix.search("¿qué es?"), [], "solo palabras vacías: nada");
  } finally { cleanup(); }
});

test("notas relacionadas: por contenido compartido, sin la propia nota ni las ya enlazadas", async () => {
  const { root, cleanup } = tmpVault({
    "Notas/Fermentación.md": "# Fermentación\nEl kéfir y la kombucha fermentan con bacterias y levaduras. Ver [[Masa madre]].\n",
    "Notas/Masa madre.md": "# Masa madre\nLa masa madre fermenta con levaduras salvajes y bacterias lácticas.\n",
    "Notas/Kombucha casera.md": "# Kombucha casera\nReceta de kombucha: té, azúcar y el scoby, una colonia de bacterias y levaduras.\n",
    "Notas/Yogur.md": "# Yogur\nEl yogur se hace con bacterias lácticas a 43 grados.\n",
    "Notas/Viajes.md": "# Viajes\nLisboa en primavera, tranvías y miradores.\n",
  });
  try {
    const ix = new Index(":memory:");
    await ix.sync(new Vault(root));
    const r = ix.related("Notas/Fermentación.md");
    const paths = r.map((x) => x.path);
    assert.equal(paths[0], "Notas/Kombucha casera.md", "la que más comparte va primero");
    assert.ok(paths.includes("Notas/Yogur.md"));
    assert.ok(!paths.includes("Notas/Fermentación.md"), "nunca la propia nota");
    assert.ok(!paths.includes("Notas/Masa madre.md"), "las ya enlazadas no se sugieren");
    assert.ok(!paths.includes("Notas/Viajes.md"), "sin nada en común no aparece");
    assert.ok(r[0].shared.includes("kombucha"), "dice qué términos comparte");
    assert.deepEqual(ix.related("Notas/Masa madre.md").map((x) => x.path).includes("Notas/Fermentación.md"), false, "tampoco si la enlaza la otra");
    assert.deepEqual(ix.related("No/Existe.md"), []);
    assert.equal(ix.related("Notas/Fermentación.md", 1).length, 1);
  } finally { cleanup(); }
});

test("listNotes con extracto: primera línea útil, sin el título repetido ni marcas de Markdown", async () => {
  const { root, cleanup } = tmpVault({
    "Notas/Kombucha.md": "---\ntags: [cocina]\n---\n# Kombucha\n\n**Fermentación** con [[Scoby|el scoby]] y [té negro](https://x.example).\nSegunda línea.\n",
    "Notas/Vacía.md": "# Vacía\n",
    "Notas/Lista.md": "# Lista\n- uno\n- [ ] dos\n1. tres\n",
    "Notas/Larga.md": "a".repeat(400),
  });
  try {
    const ix = new Index(":memory:");
    await ix.sync(new Vault(root));
    const by = Object.fromEntries(ix.listNotes({ excerpt: true }).map((n) => [n.path, n.excerpt]));
    assert.equal(by["Notas/Kombucha.md"], "Fermentación con el scoby y té negro. Segunda línea.");
    assert.equal(by["Notas/Vacía.md"], "");
    assert.equal(by["Notas/Lista.md"], "uno dos tres");
    assert.ok(by["Notas/Larga.md"]!.length <= 141 && by["Notas/Larga.md"]!.endsWith("…"));
    assert.equal(ix.listNotes()[0].excerpt, undefined, "sin pedirlo no se calcula");
  } finally { cleanup(); }
});

test("búsqueda: la coincidencia parcial ignora palabras de una letra y palabras vacías", async () => {
  const { root, cleanup } = tmpVault({
    "Notas/C++ moderno.md": "# C++ moderno\nPunteros.\n",
    "Notas/Biblioteca técnica.md": "# Biblioteca técnica\nCatálogo de libros con la letra b y la letra a.\n",
    "Notas/Mapa.md": "# Mapa\nBanderas de b y bahías.\n",
    "Notas/Saludo.md": "# Saludo\nAlguien dice hola al pasar.\n",
  });
  try {
    const ix = new Index(":memory:");
    await ix.sync(new Vault(root));
    assert.deepEqual(ix.search("<b>hola</b>").map((h) => h.path), ["Notas/Saludo.md"], "no completa con la «b» suelta");
    assert.deepEqual(ix.search("de la").map((h) => h.path), [], "solo palabras vacías: nada");
    assert.deepEqual(ix.search("a b").map((h) => h.path), [], "solo letras sueltas: nada");
    assert.ok(ix.search("la biblioteca").some((h) => h.path === "Notas/Biblioteca técnica.md"), "descarta la palabra vacía y busca la útil");
    assert.deepEqual(ix.search("C++").map((h) => h.path), ["Notas/C++ moderno.md"], "sin palabras útiles, encuentra el título que lo contiene");
  } finally { cleanup(); }
});

test("graph: un foco inexistente o fuera del grafo no devuelve el grafo global", async () => {
  const { root, cleanup } = tmpVault(FILES);
  try {
    const ix = new Index(":memory:");
    await ix.sync(new Vault(root));
    const missing = ix.graph({ focus: "Notas/No existe.md" });
    assert.deepEqual(missing.nodes, []);
    assert.equal(missing.missing, "note");
    const outside = ix.graph({ focus: "Proyectos/Kioku.md", types: ["note", "resource"] });
    assert.deepEqual(outside.nodes, []);
    assert.equal(outside.missing, "not-in-graph");
    const local = ix.graph({ focus: "Notas/Arquitectura.md", types: ["note", "resource"], depth: 1 });
    assert.ok(local.nodes.some((n) => n.path === "Notas/Arquitectura.md"));
    assert.equal(local.missing, undefined);
  } finally { cleanup(); }
});
