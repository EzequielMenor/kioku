import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Kioku } from "../src/core/kioku.ts";
import { startServer } from "../src/server/server.ts";
import { tmpVault } from "./helpers.ts";

async function setup() {
  const { root, cleanup } = tmpVault();
  const web = mkdtempSync(path.join(tmpdir(), "kioku-web-"));
  writeFileSync(path.join(web, "index.html"), "<h1>hola</h1>");
  writeFileSync(path.join(web, "quick.html"), "<h1>quick</h1>");
  const j = await Kioku.open({ root });
  const srv = await startServer(j, { port: 0, webDir: web });
  const call = async (method: string, p: string, body?: unknown, headers: Record<string, string> = {}) => {
    const r = await fetch(srv.url + p, {
      method, headers: { "x-kioku-key": srv.key, ...(body === undefined ? {} : { "content-type": "application/json" }), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: r.status, json: await r.json().catch(() => null) as any };
  };
  return { j, srv, call, root, done: async () => { await srv.close(); j.close(); cleanup(); } };
}

test("API: flujo completo captura → hoy → foco → retomar", async () => {
  const s = await setup();
  try {
    assert.equal((await s.call("GET", "/api/health")).json.ok, true);
    const proj = await s.call("POST", "/api/project/create", { title: "Alfa" });
    assert.equal(proj.json.path, "Proyectos/Alfa.md");
    assert.equal((await s.call("POST", "/api/capture", { text: "t Hacer cosa @alfa !hoy" })).json.kind, "task");
    const today = (await s.call("GET", "/api/today")).json;
    assert.equal(today.suggestion.task.title, "Hacer cosa");
    await s.call("POST", "/api/focus/start", { taskPath: today.suggestion.task.path });
    assert.equal((await s.call("GET", "/api/focus")).json.active, true);
    await s.call("POST", "/api/capture", { text: "idea aparcada" });
    assert.equal((await s.call("GET", "/api/inbox")).json.length, 0);
    await s.call("POST", "/api/focus/end", { checkpoint: "dejado a medias", done: false });
    assert.equal((await s.call("GET", "/api/inbox")).json.length, 1);
    const card = (await s.call("GET", "/api/project?path=" + encodeURIComponent("Proyectos/Alfa.md"))).json;
    assert.equal(card.lastCheckpoint.text, "dejado a medias");
    const found = (await s.call("GET", "/api/search?q=alfa")).json;
    assert.equal(found[0].path, "Proyectos/Alfa.md");
  } finally { await s.done(); }
});

test("API: guardado con hash, conflicto 409, y 404", async () => {
  const s = await setup();
  try {
    const c = await s.call("POST", "/api/note/create", { title: "N", body: "uno\n" });
    const n = (await s.call("GET", "/api/note?path=" + encodeURIComponent(c.json.path))).json;
    const ok = await s.call("PUT", "/api/note", { path: c.json.path, text: n.text + "dos\n", hash: n.hash });
    assert.equal(ok.status, 200);
    const stale = await s.call("PUT", "/api/note", { path: c.json.path, text: "x", hash: n.hash });
    assert.equal(stale.status, 409);
    assert.equal((await s.call("GET", "/api/nope")).status, 404);
  } finally { await s.done(); }
});

test("Seguridad: rutas internas/traversal, Host, Origin y content-type", async () => {
  const s = await setup();
  try {
    for (const bad of [".kioku/index.db", "../x.md", ".obsidian/a.md", "/etc/passwd.md"]) {
      const r = await s.call("GET", "/api/note?path=" + encodeURIComponent(bad));
      assert.ok(r.status === 400, `${bad} → ${r.status}`);
    }
    assert.equal((await s.call("GET", "/api/health", undefined, { origin: "https://evil.example" })).status, 403);
    // Host falso (DNS rebinding)
    const res = await new Promise<number>((resolve) => {
      import("node:http").then(({ default: http }) => {
        const url = new URL(s.srv.url);
        const req = http.request({ host: url.hostname, port: url.port, path: "/api/health", headers: { host: "evil.example" } }, (r) => { r.resume(); resolve(r.statusCode!); });
        req.end();
      });
    });
    assert.equal(res, 403);
    // POST "simple" sin application/json (CSRF por formulario)
    const r = await fetch(s.srv.url + "/api/capture", { method: "POST", headers: { "content-type": "text/plain", "x-kioku-key": s.srv.key }, body: JSON.stringify({ text: "x" }) });
    assert.equal(r.status, 415);
    assert.equal((await s.call("GET", "/")).status, 200);
  } finally { await s.done(); }
});

test("API: propuestas con diff y aplicar/rechazar", async () => {
  const s = await setup();
  try {
    await s.call("POST", "/api/capture", { text: "Comprar leche" });
    const made = (await s.call("POST", "/api/triage", {})).json;
    assert.equal(made.length, 1);
    const list = (await s.call("GET", "/api/proposals")).json;
    assert.equal(list[0].ops[0].op, "setProp");
    const applied = await s.call("POST", `/api/proposals/${made[0].id}/apply`, {});
    assert.equal(applied.json.status, "applied");
    assert.equal((await s.call("GET", "/api/tasks?status=todo")).json[0].title, "Comprar leche");
  } finally { await s.done(); }
});

test("API bases: crear, listar, añadir fila, consultar, guardar vista y editar celda", async () => {
  const s = await setup();
  try {
    const created = await s.call("POST", "/api/database/create", { name: "Libros", template: "libros" });
    assert.equal(created.status, 200);
    assert.equal(created.json.path, "Bases/Libros.md");
    assert.equal((await s.call("GET", "/api/databases")).json[0].title, "Libros");

    const row = await s.call("POST", "/api/database/row", { path: created.json.path, title: "Dune", props: { Estado: "Leyendo", Nota: 9 } });
    assert.equal(row.json.path, "Libros/Dune.md");
    const edit = await s.call("POST", "/api/note/props", { path: row.json.path, props: { Estado: "Leído" } });
    assert.equal(edit.json.fm.Estado, "Leído");

    const q = (await s.call("GET", "/api/database?path=" + encodeURIComponent(created.json.path) + "&view=" + encodeURIComponent("Por estado"))).json;
    assert.deepEqual(q.groups.map((g: any) => g.key), ["Leído"]);
    assert.equal(q.database.views.length, 2);

    const adhoc = (await s.call("POST", "/api/database/query", { path: created.json.path, view: { name: "x", kind: "table", columns: ["title"], filter: [{ prop: "Estado", op: "is", value: "Leyendo" }], sort: [], group: null } })).json;
    assert.equal(adhoc.total, 0);

    const saved = await s.call("POST", "/api/database/view", { path: created.json.path, view: { name: "Leídos", kind: "list", columns: ["title"], filter: [{ prop: "Estado", op: "is", value: "Leído" }], sort: [], group: null } });
    assert.equal(saved.status, 200);
    assert.equal((await s.call("GET", "/api/databases")).json[0].views.length, 3);
    const del = await s.call("POST", "/api/database/view/delete", { path: created.json.path, name: "Leídos" });
    assert.equal(del.status, 200);
    assert.equal((await s.call("GET", "/api/databases")).json[0].views.length, 2);
  } finally { await s.done(); }
});

test("API bases: errores claros y las mismas protecciones que el resto de la API", async () => {
  const s = await setup();
  try {
    const db = (await s.call("POST", "/api/database/create", { name: "Libros", template: "libros" })).json;
    assert.equal((await s.call("GET", "/api/database?path=Bases/Nada.md")).status, 404);
    assert.equal((await s.call("GET", "/api/database?path=" + encodeURIComponent(db.path) + "&view=Nope")).status, 404);
    const n = (await s.call("POST", "/api/note/create", { title: "Normal" })).json;
    assert.equal((await s.call("GET", "/api/database?path=" + encodeURIComponent(n.path))).status, 400);
    assert.equal((await s.call("POST", "/api/database/view", { path: db.path, view: { name: "Mala", kind: "galaxia" } })).status, 400);
    assert.equal((await s.call("POST", "/api/database/row", { path: db.path, title: "X", props: { a: { b: 1 } } })).status, 400);
    assert.equal((await s.call("GET", "/api/database?path=../../etc/passwd")).status, 400);
    assert.equal((await s.call("POST", "/api/database/create", { name: "" })).status, 400);
    assert.equal((await s.call("POST", "/api/database/create", { name: "X", template: "rara" })).status, 400);
    assert.equal((await s.call("POST", "/api/database/row", { path: db.path, title: "Z" }, { origin: "http://evil.example" })).status, 403);
  } finally { await s.done(); }
});

test("API bases: esquema con vista previa, Deshacer idéntico y errores", async () => {
  const s = await setup();
  try {
    const db = (await s.call("POST", "/api/database/create", { name: "Libros", template: "libros" })).json;
    const row = (await s.call("POST", "/api/database/row", { path: db.path, title: "Dune", props: { Estado: "Leyendo", Nota: 9 } })).json;
    const read = (p: string) => readFileSync(path.join(s.root, p), "utf8");
    const baseBefore = read(db.path), rowBefore = read(row.path);
    const op = { op: "rename-property", name: "Nota", to: "Puntuación" };

    const prev = await s.call("POST", "/api/database/schema/preview", { path: db.path, op });
    assert.equal(prev.status, 200);
    assert.equal(prev.json.affected, 1);
    assert.equal(typeof prev.json.summary, "string");
    assert.equal(read(db.path), baseBefore, "la vista previa no escribe");
    assert.equal(read(row.path), rowBefore);

    const done = await s.call("POST", "/api/database/schema", { path: db.path, op });
    assert.equal(done.status, 200);
    assert.equal(done.json.affected, 1);
    assert.ok(done.json.undoId);
    assert.match(read(row.path), /Puntuación/);
    assert.notEqual(read(db.path), baseBefore);
    const actions = (await s.call("GET", "/api/assistant/actions")).json;
    assert.equal(actions[0].sessionId, "ui");
    assert.equal(actions[0].tool, "database.rename-property");

    assert.equal((await s.call("POST", "/api/assistant/undo", { id: done.json.undoId })).status, 200);
    assert.equal(read(db.path), baseBefore);
    assert.equal(read(row.path), rowBefore);
  } finally { await s.done(); }
});

test("API bases: Deshacer restaura el texto que el cambio sobrescribió, incluida una edición manual hecha tras la vista previa", async () => {
  const s = await setup();
  try {
    const db = (await s.call("POST", "/api/database/create", { name: "Libros", template: "libros" })).json;
    const row = (await s.call("POST", "/api/database/row", { path: db.path, title: "Dune", props: { Estado: "Leyendo", Nota: 9 } })).json;
    const op = { op: "rename-property", name: "Nota", to: "Puntuación" };
    assert.equal((await s.call("POST", "/api/database/schema/preview", { path: db.path, op })).status, 200);
    // Edición a mano entre la vista previa y la aplicación: cambia el texto, no el conjunto de rutas.
    const handEdited = readFileSync(path.join(s.root, row.path), "utf8") + "\nNotas escritas a mano.\n";
    writeFileSync(path.join(s.root, row.path), handEdited);
    const done = await s.call("POST", "/api/database/schema", { path: db.path, op });
    assert.equal(done.status, 200);
    const renamed = readFileSync(path.join(s.root, row.path), "utf8");
    assert.match(renamed, /Puntuación/);
    assert.match(renamed, /Notas escritas a mano/);
    assert.equal((await s.call("POST", "/api/assistant/undo", { id: done.json.undoId })).status, 200);
    assert.equal(readFileSync(path.join(s.root, row.path), "utf8"), handEdited, "Deshacer devuelve exactamente lo que se sobrescribió");
  } finally { await s.done(); }
});

test("API bases: el Deshacer de un cambio de esquema no pisa una edición manual posterior (409)", async () => {
  const s = await setup();
  try {
    const db = (await s.call("POST", "/api/database/create", { name: "Libros", template: "libros" })).json;
    const row = (await s.call("POST", "/api/database/row", { path: db.path, title: "Dune", props: { Estado: "Leyendo", Nota: 9 } })).json;
    const done = await s.call("POST", "/api/database/schema", { path: db.path, op: { op: "rename-property", name: "Nota", to: "Puntuación" } });
    assert.equal(done.status, 200);
    assert.equal((await s.call("POST", "/api/note/props", { path: row.path, props: { Puntuación: 3 } })).status, 200);
    const after = readFileSync(path.join(s.root, row.path), "utf8");
    assert.equal((await s.call("POST", "/api/assistant/undo", { id: done.json.undoId })).status, 409);
    assert.equal(readFileSync(path.join(s.root, row.path), "utf8"), after, "no pisó nada");
  } finally { await s.done(); }
});

test("API bases: esquema — petición inválida 400, base inexistente 404", async () => {
  const s = await setup();
  try {
    const db = (await s.call("POST", "/api/database/create", { name: "Libros", template: "libros" })).json;
    const normal = (await s.call("POST", "/api/note/create", { title: "Normal" })).json;
    for (const route of ["/api/database/schema/preview", "/api/database/schema"]) {
      const c = async (path_: string, op: unknown) => (await s.call("POST", route, { path: path_, op })).status;
      assert.equal(await c(db.path, undefined), 400, `${route} sin op`);
      assert.equal(await c(db.path, "rename-property"), 400, `${route} op no objeto`);
      assert.equal(await c(db.path, { name: "x" }), 400, `${route} op sin etiqueta`);
      assert.equal(await c(db.path, { op: "explotar" }), 400, `${route} op desconocida`);
      assert.equal(await c(db.path, { op: "add-property", name: "title", type: "text" }), 400, `${route} nombre reservado`);
      assert.equal(await c(normal.path, { op: "add-property", name: "X", type: "text" }), 400, `${route} no es base`);
      assert.equal(await c("Bases/Nada.md", { op: "add-property", name: "X", type: "text" }), 404, `${route} base inexistente`);
      // Campos con la forma equivocada: 400, nunca 500.
      for (const bad of [
        { op: "add-property", name: 5, type: "text" },
        { op: "add-property", name: "X", type: "galaxia" },
        { op: "add-property", name: "x".repeat(201), type: "text" },
        { op: "add-property", name: "__proto__", type: "text" },
        { op: "rename-property", name: { a: 1 }, to: "Y" },
        { op: "rename-property", name: "Nota", to: null },
        { op: "delete-property" },
        { op: "constructor" },
        { op: "__proto__" },
        { op: "add-option", prop: "Estado", option: 3 },
        { op: "add-option", prop: "Estado", option: "Nueva", color: "fucsia" },
        { op: "set-option-color", prop: "Estado", option: "Leyendo", color: 5 },
        { op: "reorder-options", prop: "Estado", options: "Leyendo" },
        { op: "reorder-options", prop: "Estado", options: [1, 2] },
        { op: "delete-option", prop: "Estado", option: "Leyendo", clear: "no" },
      ]) assert.equal(await c(db.path, bad), 400, `${route} ${JSON.stringify(bad)}`);
    }
  } finally { await s.done(); }
});

test("API bases: borrar una opción limpia los filtros que la usaban y Deshacer lo restaura", async () => {
  const s = await setup();
  try {
    const created = await s.call("POST", "/api/database/create", { name: "Libros", template: "libros" });
    const path_ = created.json.path;
    await s.call("POST", "/api/database/row", { path: path_, title: "Dune", props: { Estado: "Leyendo" } });
    await s.call("POST", "/api/database/row", { path: path_, title: "Ubik", props: { Estado: "Leído" } });
    await s.call("POST", "/api/database/view", { path: path_, view: { name: "Tabla", kind: "table", columns: ["title", "Estado"], filter: [{ prop: "Estado", op: "is", value: "Leído" }], sort: [], group: null } });
    const file = path.join(s.root, path_);
    const before = readFileSync(file, "utf8");
    const del = await s.call("POST", "/api/database/schema", { path: path_, op: { op: "delete-option", prop: "Estado", option: "Leído", clear: true } });
    assert.equal(del.status, 200);
    assert.ok(del.json.undoId);
    assert.doesNotMatch(readFileSync(file, "utf8"), /value: Leído/, "la vista ya no filtra por la opción borrada");
    const q = (await s.call("GET", "/api/database?path=" + encodeURIComponent(path_) + "&view=Tabla")).json;
    assert.equal(q.total, 2, "la vista sigue mostrando las filas válidas");
    assert.deepEqual(q.rows.map((r: { title: string }) => r.title).sort(), ["Dune", "Ubik"]);

    const undone = await s.call("POST", "/api/assistant/undo", { id: del.json.undoId });
    assert.equal(undone.status, 200);
    assert.equal(readFileSync(file, "utf8"), before, "Deshacer restaura el filtro y la opción en la base");
    const restored = (await s.call("GET", "/api/database?path=" + encodeURIComponent(path_) + "&view=Tabla")).json;
    assert.equal(restored.total, 1, "y vuelve a aplicarse");
    assert.equal(restored.rows[0].title, "Ubik");
  } finally { await s.done(); }
});

test("API notas: POST /api/note/rename renombra título/archivo, detecta 409 y actualiza referencias", async () => {
  const s = await setup();
  try {
    const n1 = (await s.call("POST", "/api/note/create", { title: "Apunte uno", body: "# Apunte uno\n\nHola\n" })).json;
    const n2 = (await s.call("POST", "/api/note/create", { title: "Indice", body: "Ver [[Apunte uno]]\n" })).json;
    const cur = (await s.call("GET", "/api/note?path=" + encodeURIComponent(n1.path))).json;

    const r = await s.call("POST", "/api/note/rename", {
      path: n1.path,
      title: "Apunte definitivo",
      fileName: "apunte-definitivo",
      folder: "Notas/Temas",
      hash: cur.hash,
    });
    assert.equal(r.status, 200);
    assert.equal(r.json.path, "Notas/Temas/apunte-definitivo.md");
    assert.equal(r.json.title, "Apunte definitivo");

    // Hash antiguo o ruta anterior ya no valen
    assert.equal((await s.call("POST", "/api/note/rename", { path: r.json.path, title: "Otro", hash: cur.hash })).status, 409);
    assert.equal((await s.call("GET", "/api/note?path=" + encodeURIComponent(n1.path))).status, 404);

    // Colisión con otra nota → 409
    assert.equal((await s.call("POST", "/api/note/rename", { path: r.json.path, title: "Indice", fileName: "Indice", folder: "Notas", hash: r.json.hash })).status, 409);

    const n2After = (await s.call("GET", "/api/note?path=" + encodeURIComponent(n2.path))).json;
    assert.match(n2After.text, /\[\[apunte-definitivo\]\]|\[\[Notas\/Temas\/apunte-definitivo\]\]/);
  } finally { await s.done(); }
});

test("API grafo: devuelve solo notas de conocimiento (note/resource) por defecto", async () => {
  const s = await setup();
  try {
    await s.call("POST", "/api/note/create", { title: "Idea A", type: "note", body: "Ver [[Idea B]] y [[Tarea X]]\n" });
    await s.call("POST", "/api/note/create", { title: "Idea B", type: "resource", body: "Ref\n" });
    await s.call("POST", "/api/task/create", { title: "Tarea X" });
    await s.call("POST", "/api/project/create", { title: "Proyecto Y" });
    await s.call("POST", "/api/capture", { text: "Captura suelta" });

    const g = (await s.call("GET", "/api/graph")).json as { nodes: { path: string; type: string }[]; edges: [number, number][]; total: number; isolated: number };
    assert.deepEqual(g.nodes.map((n) => n.path).sort(), ["Notas/Idea A.md", "Recursos/Idea B.md"]);
    assert.equal(g.edges.length, 1);
    assert.equal(g.total, 2);
    assert.equal(g.isolated, 0);

    // Con ?isolated=1 incluye notas sueltas sin enlaces, pero sigue excluyendo tareas/proyectos/capturas
    const isolated = (await s.call("GET", "/api/graph?isolated=1")).json as { nodes: { path: string; type: string }[] };
    assert.deepEqual(isolated.nodes.map((n) => n.path).sort(), ["Notas/Idea A.md", "Recursos/Idea B.md"]);

    // Con ?types=all&isolated=1 conserva la opción explícita de ver todos los nodos
    const all = (await s.call("GET", "/api/graph?types=all&isolated=1")).json as { nodes: { path: string; type: string }[] };
    assert.ok(all.nodes.some((n) => n.type === "task"));
    assert.ok(all.nodes.some((n) => n.type === "project"));

    // Bases: POST /api/database/meta actualiza icono, título y source
    const db = (await s.call("POST", "/api/database/create", { name: "Lecturas", template: "libros" })).json as { path: string };
    const metaRes = await s.call("POST", "/api/database/meta", { path: db.path, title: "Biblioteca", icon: "📚", source: { folder: "Libros", type: null, tags: ["lectura"] } });
    assert.equal(metaRes.status, 200);
    const q = (await s.call("POST", "/api/database/query", { path: db.path })).json as { database: { title: string; icon?: string; source?: { folder: string | null; type: string | null; tags: string[] } } };
    assert.equal(q.database.title, "Biblioteca");
    assert.equal(q.database.icon, "📚");
    assert.deepEqual(q.database.source, { folder: "Libros/", type: null, tags: ["lectura"] });
  } finally { await s.done(); }
});

test("API grafo: aparta filas de bases antes de calcular enlaces, sin sacarlas de Bases", async () => {
  const s = await setup();
  try {
    const db = (await s.call("POST", "/api/database/create", { name: "Libros", template: "libros" })).json;
    const row = (await s.call("POST", "/api/database/row", { path: db.path, title: "Dune", props: {} })).json;
    await s.call("POST", "/api/note/create", { title: "Idea A", body: "[[Idea B]] [[Dune]]" });
    await s.call("POST", "/api/note/create", { title: "Idea B", body: "Texto" });
    await s.call("POST", "/api/note/create", { title: "Solo base", body: "[[Dune]]" });

    const bases = (await s.call("GET", "/api/databases")).json;
    assert.ok(bases.some((base: { path: string }) => base.path === db.path));
    const view = (await s.call("GET", `/api/database?path=${encodeURIComponent(db.path)}`)).json;
    assert.ok(view.rows.some((item: { path: string }) => item.path === row.path));

    const graph = (await s.call("GET", "/api/graph?isolated=1")).json;
    assert.deepEqual(graph.nodes.map((n: { path: string }) => n.path).sort(), ["Notas/Idea A.md", "Notas/Idea B.md", "Notas/Solo base.md"]);
    assert.equal(graph.total, 3);
    assert.equal(graph.isolated, 1);
    assert.equal(graph.edges.length, 1);
    assert.equal(graph.nodes.find((n: { path: string }) => n.path === "Notas/Idea A.md").degree, 1);
    assert.equal((await s.call("GET", `/api/graph?focus=${encodeURIComponent(row.path)}`)).json.missing, "not-in-graph");
    const included = (await s.call("GET", "/api/graph?baseRows=1&isolated=1")).json;
    assert.ok(included.nodes.some((n: { path: string }) => n.path === row.path));
    assert.equal(included.edges.length, 3);
    assert.equal(included.isolated, 0);
    assert.ok((await s.call("GET", `/api/graph?baseRows=1&focus=${encodeURIComponent(row.path)}`)).json.nodes.some((n: { path: string }) => n.path === row.path));
  } finally { await s.done(); }
});

test("API: /api/note incluye notas relacionadas sin enlazar", async () => {
  const s = await setup();
  try {
    await s.call("POST", "/api/note/create", { title: "Kombucha", body: "fermentación con bacterias y levaduras\n" });
    await s.call("POST", "/api/note/create", { title: "Kéfir", body: "otra fermentación con bacterias y levaduras\n" });
    const n = (await s.call("GET", "/api/note?path=" + encodeURIComponent("Notas/Kombucha.md"))).json;
    assert.deepEqual(n.related.map((r: { path: string }) => r.path), ["Notas/Kéfir.md"]);
    assert.ok(n.related[0].shared.includes("bacterias"));
  } finally { await s.done(); }
});

test("API: reuniones en Meetings/ con fecha, hora y participantes", async () => {
  const s = await setup();
  try {
    const bad = await s.call("POST", "/api/meeting/create", { title: "X", date: "mañana", time: "10:00" });
    assert.equal(bad.status, 400);
    const ok = await s.call("POST", "/api/meeting/create", { title: "Sprint", date: "2026-12-21", time: "10:00", participants: "Ana, Luis" });
    assert.equal(ok.status, 200);
    assert.match(ok.json.path, /^Meetings\//);
    const list = (await s.call("GET", "/api/meetings")).json;
    assert.deepEqual(list.map((m: { title: string; date: string; time: string; participants: string[] }) => [m.title, m.date, m.time, m.participants]), [["Sprint", "2026-12-21", "10:00", ["Ana", "Luis"]]]);
  } finally { await s.done(); }
});

test("API: decisiones de proyectos y generales en un solo listado", async () => {
  const s = await setup();
  try {
    const p = (await s.call("POST", "/api/project/create", { title: "Alfa" })).json;
    await s.call("POST", "/api/project/decision", { path: p.path, text: "Lanzar en enero" });
    await s.j.addGeneralDecision("Revisar gastos cada viernes", { sessionId: "s-1" });
    const list = (await s.call("GET", "/api/decisions")).json;
    assert.deepEqual(list.map((d: { text: string; project: string | null; sessionId: string | null }) => [d.text, d.project, d.sessionId]), [
      ["Revisar gastos cada viernes", null, "s-1"],
      ["Lanzar en enero", "Alfa", null],
    ]);
  } finally { await s.done(); }
});
