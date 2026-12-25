import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync, mkdirSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
import { Kioku } from "../src/core/kioku.ts";
import { exportVault } from "../src/core/portability.ts";
import { startServer } from "../src/server/server.ts";
import { loadOrCreateMobileKey, readMobileKey, revokeMobileKey, loadOrCreateKey } from "../src/server/key.ts";
import { tmpVault } from "./helpers.ts";

const KEY = "a".repeat(64);
const FM = (extra: string) => `---\nid: 01HX${Math.random().toString(36).slice(2, 8).toUpperCase().padEnd(22, "0")}\ncreated: 2026-10-27T00:00:00.000Z\n${extra}---\n`;
const SEED = {
  "Notas/Publica.md": FM("type: note\n") + "Texto público. Enlace a [[Secreto]].\n",
  "Privado/Secreto.md": FM("type: note\n") + "MARCASECRETA contenido reservado\n",
  "Privado/Tarea privada.md": FM("type: task\nstatus: todo\ndue: 2020-01-01\npriority: 1\n") + "MARCASECRETA tarea\n",
  "Privado/Proyecto oculto.md": FM("type: project\nstatus: active\n") + "MARCASECRETA proyecto\n",
  "Tareas/Tarea publica.md": FM("type: task\nstatus: todo\n") + "Hacer algo\n",
};

async function setup(opts: { allowedHosts?: string[]; exclude?: string[] } = {}) {
  const { root, cleanup } = tmpVault(SEED);
  const web = mkdtempSync(path.join(tmpdir(), "kioku-web-"));
  writeFileSync(path.join(web, "index.html"), "<h1>hola</h1>");
  writeFileSync(path.join(web, "manifest.webmanifest"), "{}");
  mkdirSync(path.join(web, "fonts"));
  writeFileSync(path.join(web, "fonts", "a.woff2"), "x");
  mkdirSync(path.join(root, ".kioku"), { recursive: true });
  writeFileSync(path.join(root, ".kioku", "mobile.json"), JSON.stringify({ exclude: opts.exclude ?? ["Privado/"] }));
  const j = await Kioku.open({ root });
  const srv = await startServer(j, { port: 0, webDir: web, key: KEY, allowedHosts: opts.allowedHosts });
  const mk = loadOrCreateMobileKey(root);
  const call = async (method: string, p: string, body?: unknown, key: string | null = mk, headers: Record<string, string> = {}) => {
    const r = await fetch(srv.url + p, {
      method, redirect: "manual",
      headers: { ...(key ? { "x-kioku-key": key } : {}), ...(body === undefined ? {} : { "content-type": "application/json" }), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: r.status, text: await r.text(), headers: r.headers, get json() { try { return JSON.parse(this.text); } catch { return null; } } };
  };
  return { j, srv, root, mk, call, done: async () => { await srv.close(); j.close(); cleanup(); } };
}

/** Petición con Host/Origin a medida (fetch no deja fijarlos). */
function raw(srv: { port: number }, p: string, headers: Record<string, string>, method = "GET"): Promise<{ status: number; headers: http.IncomingHttpHeaders }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port: srv.port, path: p, method, headers }, (r) => { r.resume(); resolve({ status: r.statusCode!, headers: r.headers }); });
    req.on("error", reject);
    req.end();
  });
}

test("móvil: la clave se crea una vez (0600), es distinta de la completa, y revocarla la borra", () => {
  const { root, cleanup } = tmpVault();
  try {
    assert.equal(readMobileKey(root), null);
    const k = loadOrCreateMobileKey(root);
    assert.match(k, /^[0-9a-f]{64}$/);
    assert.equal(statSync(path.join(root, ".kioku", "secret-mobile")).mode & 0o777, 0o600);
    assert.equal(loadOrCreateMobileKey(root), k);
    assert.notEqual(loadOrCreateKey(root), k);
    revokeMobileKey(root);
    assert.equal(readMobileKey(root), null);
    assert.equal(existsSync(path.join(root, ".kioku", "secret-mobile")), false);
    revokeMobileKey(root); // idempotente
  } finally { cleanup(); }
});

test("móvil: las copias de seguridad no incluyen secret-mobile", () => {
  const { root, cleanup } = tmpVault({ "Notas/a.md": "# a\n" });
  const out = mkdtempSync(path.join(tmpdir(), "kioku-exp-"));
  try {
    loadOrCreateMobileKey(root);
    const file = path.join(out, "x.tar.gz");
    exportVault(root, file);
    assert.doesNotMatch(spawnSync("tar", ["-tzf", file], { encoding: "utf8" }).stdout, /secret/);
  } finally { cleanup(); }
});

test("móvil: la clave del móvil abre la API y /api/session dice qué rol tienes", async () => {
  const s = await setup();
  try {
    assert.equal((await s.call("GET", "/api/today")).status, 200);
    assert.deepEqual((await s.call("GET", "/api/session")).json, { role: "mobile", admin: false });
    assert.deepEqual((await s.call("GET", "/api/session", undefined, KEY)).json, { role: "full", admin: true });
    assert.equal((await s.call("GET", "/api/session", undefined, null)).status, 401);
    assert.equal((await s.call("GET", "/api/today", undefined, "b".repeat(64))).status, 401);
  } finally { await s.done(); }
});

test("móvil: Tus notas filtra antes del límite y deja las filas en Bases", async () => {
  const s = await setup();
  try {
    const body = "planbrujula";
    const note = await s.j.createNote({ title: "Viaje", folder: "Ideas", body });
    const resource = await s.j.createNote({ title: "Mapa", type: "resource", body });
    const base = await s.j.createDatabase({ name: "Libros", template: "libros" });
    const book = await s.j.createRow(base.path, { title: "Libro" });
    const bookText = await s.j.readNote(book.path);
    await s.j.saveNote(book.path, `${bookText.text}\n${body}`, bookText.hash);
    const lookalike = await s.j.createNote({ title: "Próximo viaje", folder: "Libros pendientes", body });
    const diary = await s.j.createNote({ title: "Diario automático", folder: "Kio/Diario", body });
    const memory = await s.j.createNote({ title: "Memoria", folder: "Kio", body });
    const task = await s.j.createNote({ title: "Una tarea", type: "task", body });
    const project = await s.j.createNote({ title: "Un proyecto", type: "project", body });
    const privateNote = await s.j.createNote({ title: "Una nota privada", folder: "Privado", body });
    const large = await s.j.createNote({ title: "Archivo grande", body: body.padEnd(8_000_001, " ") });
    await s.j.createNote({ title: "Todas las notas", type: "database", fm: { source: { type: "note", folder: "Notas/" } } });
    await s.j.createNote({ title: "Base privada", type: "database", folder: "Privado", fm: { source: { folder: "Ideas/" } } });

    const notes = (await s.call("GET", "/api/notes?collection=notes&limit=4")).json;
    assert.deepEqual(new Set(notes.map((n: { path: string }) => n.path)), new Set([note.path, resource.path, lookalike.path, "Notas/Publica.md"]));
    const hits = (await s.call("GET", "/api/search?collection=notes&q=planbrujula&limit=3")).json;
    assert.deepEqual(new Set(hits.map((n: { path: string }) => n.path)), new Set([note.path, resource.path, lookalike.path]));
    const unscoped = (await s.call("GET", "/api/notes", undefined, KEY)).json;
    for (const hidden of [book, diary, task, project, privateNote, large, memory]) {
      assert.ok(unscoped.some((n: { path: string }) => n.path === hidden.path), hidden.path);
    }
    const rows = (await s.call("GET", `/api/database?path=${encodeURIComponent(base.path)}`)).json.rows;
    assert.deepEqual(rows.map((n: { path: string }) => n.path), [book.path]);
    assert.equal((await s.call("GET", `/api/note?path=${encodeURIComponent(memory.path)}`)).status, 404);
    assert.equal((await s.call("GET", "/api/resolve?q=Memoria")).json.path, null);
  } finally { await s.done(); }
});

test("móvil: carpetas y etiquetas se combinan con la búsqueda sin contar notas privadas", async () => {
  const s = await setup({ exclude: ["Viajes/Privado/", "Privado/"] });
  try {
    const body = "planbrujula";
    const target = await s.j.createNote({
      title: "Mapa antiguo", folder: "Viajes/Portugal", fm: { tags: ["Café", "café"] }, body,
    });
    await s.j.createNote({ title: "Sin etiqueta", folder: "Viajes/Portugal", body });
    await s.j.createNote({ title: "Carpeta parecida", folder: "Viajes privados", body: `${body} #café` });
    await s.j.createNote({ title: "Otra nota", folder: "Notas", body: `${body} #cafe` });
    await s.j.createNote({ title: "Oculta", folder: "Viajes/Privado", body: `${body} #café #secreto` });
    writeFileSync(path.join(s.root, "Nota en raíz.md"), FM("type: note\n") + body);
    await s.j.reindex();
    const get = (route: string) => s.call("GET", route);
    const facets = await get("/api/notes/filters?collection=notes");
    assert.equal(facets.status, 200);
    assert.doesNotMatch(facets.text, /Privado\/|secreto/);
    assert.deepEqual(facets.json.folders.filter((f: { value: string }) => f.value === "Viajes"), [{ value: "Viajes", count: 2 }]);
    assert.equal(facets.json.tags.find((t: { value: string }) => t.value === "café")?.count, 2);
    assert.equal(facets.json.tags.find((t: { value: string }) => t.value === "cafe")?.count, 1);
    const scope = "collection=notes&folder=Viajes&tag=caf%C3%A9&limit=1";
    assert.deepEqual((await get(`/api/notes/filtered?${scope}`)).json.map((n: { path: string }) => n.path), [target.path]);
    assert.deepEqual((await get(`/api/search/filtered?${scope}&q=${body}`)).json.map((n: { path: string }) => n.path), [target.path]);
    assert.deepEqual((await get("/api/notes/filtered?collection=notes&folder=")).json.map((n: { path: string }) => n.path), ["Nota en raíz.md"]);
    assert.equal((await get("/api/notes/filtered?collection=notes&folder=Viajes%2F..")).status, 400);
    assert.equal((await get("/api/search/filtered?collection=notes&tag=%00&q=mapa")).status, 400);
  } finally { await s.done(); }
});

test("móvil: solo puede leer y escribir lo permitido; borrar, memoria y herramientas del asistente, escritorio y mantenimiento → 403", async () => {
  const s = await setup();
  try {
    const forbidden: [string, string, unknown?][] = [
      ["POST", "/api/note/delete", { path: "Notas/Publica.md" }], ["GET", "/api/trash/otra"],
      ["GET", "/api/assistant/memory"], ["POST", "/api/assistant/memory/delete", { path: "a.md" }], ["GET", "/api/assistant/tools/list"], ["POST", "/api/assistant/tools/call", { name: "today" }],
      ["POST", "/api/desktop/open", { route: "/hoy" }], ["POST", "/api/desktop/quick/hide", {}],
      ["PUT", "/api/proposals/01ABC/apply", {}], ["POST", "/api/proposals/01ABC/otra", {}], ["POST", "/api/proposals", {}],
      ["POST", "/api/reindex", {}], ["POST", "/api/triage", {}], ["GET", "/api/ai"], ["POST", "/api/ai/triage", {}],
      ["POST", "/api/focus/start", { taskPath: "Tareas/Tarea publica.md" }], ["POST", "/api/project/create", { title: "X" }],
      ["POST", "/api/database/create", { name: "X", template: "libros" }],
      ["POST", "/api/database/schema/preview", { path: "Bases/Nada.md", op: { op: "add-property", name: "X", type: "text" } }],
      ["POST", "/api/database/schema", { path: "Bases/Nada.md", op: { op: "add-property", name: "X", type: "text" } }],
      ["POST", "/api/database/meta", { path: "Bases/Nada.md", icon: "📊" }],
    ];
    for (const [m, p, b] of forbidden) assert.equal((await s.call(m, p, b)).status, 403, `${m} ${p}`);
    assert.ok(s.j.index.getNote("Notas/Publica.md"), "nada se borró");
    // lo permitido
    assert.equal((await s.call("POST", "/api/capture", { text: "desde el móvil" })).status, 200);
    assert.equal((await s.call("POST", "/api/task/status", { path: "Tareas/Tarea publica.md", status: "done" })).status, 200);
    const note = (await s.call("GET", "/api/note?path=Notas/Publica.md")).json;
    assert.equal((await s.call("PUT", "/api/note", { path: "Notas/Publica.md", text: note.text + "\nañadido", hash: note.hash })).status, 200);
    assert.equal((await s.call("POST", "/api/note/create", { title: "Nueva móvil", type: "note", body: "x" })).status, 200);
    assert.notEqual((await s.call("POST", "/api/database/query", { path: "Bases/Nada.md" })).status, 403, "database/query es lectura");
  } finally { await s.done(); }
});

test("móvil: las carpetas privadas no aparecen en NINGUNA lectura (la clave completa sí las ve)", async () => {
  const s = await setup();
  try {
    const reads = ["/api/notes", "/api/search?q=MARCASECRETA", "/api/search?q=Secreto", "/api/tasks?status=todo,doing,done", "/api/projects", "/api/inbox", "/api/today",
      "/api/graph", "/api/databases", "/api/focus", "/api/suggest-links?q=Secr", "/api/resolve?q=Secreto", "/api/note?path=Notas/Publica.md"];
    for (const r of reads) {
      const t = (await s.call("GET", r)).text;
      assert.doesNotMatch(t, /Privado|MARCASECRETA|Tarea privada|Proyecto oculto/, `fuga en ${r}`);
    }
    assert.equal((await s.call("GET", "/api/note?path=Privado/Secreto.md")).status, 404);
    assert.equal((await s.call("GET", "/api/note?path=privado/secreto.md")).status, 404, "insensible a mayúsculas");
    for (const trick of ["/Privado/Secreto.md", "//Privado/Secreto.md", "Privado//Secreto.md", "Notas/../Privado/Secreto.md"]) {
      const r = await s.call("GET", `/api/note?path=${encodeURIComponent(trick)}`);
      assert.ok(r.status === 404 || r.status === 400, `${trick} → ${r.status}`);
      assert.doesNotMatch(r.text, /MARCASECRETA/);
    }
    assert.equal((await s.call("GET", "/api/database?path=Privado/Secreto.md")).status, 404);
    assert.equal((await s.call("GET", "/api/project?path=Privado/Proyecto%20oculto.md")).status, 404);
    assert.equal((await s.call("GET", "/api/graph?focus=Privado/Secreto.md")).status, 404);
    // control: la clave completa sí ve lo privado
    assert.match((await s.call("GET", "/api/notes", undefined, KEY)).text, /Privado\/Secreto\.md/);
    assert.match((await s.call("GET", "/api/search?q=MARCASECRETA", undefined, KEY)).text, /Privado/);
  } finally { await s.done(); }
});

test("móvil: el grafo sin lo privado conserva las aristas entre notas visibles y excluye tareas", async () => {
  const s = await setup();
  try {
    await s.j.createNote({ title: "Otra pública", body: "ver [[Publica]]" });
    await s.j.createNote({ title: "Suelta pública", body: "sin enlaces" });
    const g = (await s.call("GET", "/api/graph")).json as { nodes: { path: string; type: string; degree: number }[]; edges: [number, number][]; total: number; isolated: number };
    assert.ok(g.nodes.every((n) => !n.path.startsWith("Privado/")));
    assert.ok(g.nodes.every((n) => n.type === "note" || n.type === "resource"), "el grafo solo incluye notas de conocimiento");
    assert.ok(g.edges.every(([a, b]) => g.nodes[a] && g.nodes[b]), "ninguna arista apunta a un nodo inexistente");
    const names = g.edges.map(([a, b]) => [g.nodes[a].path, g.nodes[b].path].sort().join("|"));
    assert.ok(names.some((n) => n.includes("Notas/Otra pública.md") && n.includes("Notas/Publica.md")), "se conserva el enlace visible");
    // los contadores tampoco delatan lo privado: 3 notas de conocimiento visibles, una aislada, y el grado cuenta solo vecinos visibles
    assert.equal(g.total, 3);
    assert.equal(g.isolated, 1);
    assert.equal(g.nodes.find((n) => n.path === "Notas/Publica.md")!.degree, 1, "el enlace a [[Secreto]] no cuenta");
  } finally { await s.done(); }
});

test("móvil: no puede escribir en carpetas privadas", async () => {
  const s = await setup();
  try {
    for (const [m, p, b] of [
      ["PUT", "/api/note", { path: "Privado/Secreto.md", text: "x", hash: "h" }],
      ["POST", "/api/note/props", { path: "Privado/Secreto.md", props: { a: 1 } }],
      ["POST", "/api/note/rename", { path: "Privado/Secreto.md", title: "X", hash: "h" }],
      ["POST", "/api/note/rename", { path: "Notas/Publica.md", folder: "Privado", hash: "h" }],
      ["POST", "/api/note/rename", { path: "Notas/Publica.md", folder: "Privado/Sub", hash: "h" }],
      ["POST", "/api/task/status", { path: "Privado/Tarea privada.md", status: "done" }],
      ["POST", "/api/note/open", { path: "Privado/Secreto.md" }],
    ] as const) assert.equal((await s.call(m, p, b)).status, 403, `${m} ${p}`);
  } finally { await s.done(); }
});

test("móvil: una tarea fuera de lo privado pero de un proyecto o área privados ni se lee ni se cambia por ninguna ruta", async () => {
  const s = await setup();
  try {
    const file = path.join(s.root, "Tareas", "Reservada.md");
    writeFileSync(file, FM('type: task\ntitle: Reservada\nstatus: todo\nproject: "[[Privado/Proyecto oculto]]"\n') + "MARCASECRETA\n");
    writeFileSync(path.join(s.root, "Tareas", "Huerfana.md"), FM('type: task\ntitle: Huerfana\nstatus: todo\nproject: "[[Ya no existe]]"\n'));
    await s.j.reindex();
    const p = "Tareas/Reservada.md", before = readFileSync(file, "utf8");
    const { hash } = (await s.call("GET", `/api/note?path=${encodeURIComponent(p)}`, undefined, KEY)).json;
    assert.ok(hash, "la clave completa sí la lee");
    assert.equal((await s.call("GET", `/api/note?path=${encodeURIComponent(p)}`)).status, 404);
    for (const [m, r, b] of [
      ["PUT", "/api/note", { path: p, text: "x", hash }],
      ["POST", "/api/note/props", { path: p, props: { priority: 1 } }],
      ["POST", "/api/note/rename", { path: p, title: "X", hash }],
      ["POST", "/api/task/status", { path: p, status: "done" }],
      ["POST", "/api/task/update", { path: p, hash, priority: 1 }],
      ["POST", "/api/task/postpone", { path: p, hash, action: "tomorrow" }],
    ] as const) assert.equal((await s.call(m, r, b)).status, 403, `${m} ${r}`);
    assert.equal(readFileSync(file, "utf8"), before);
    const list = (await s.call("GET", "/api/tasks")).text;
    assert.doesNotMatch(list, /Reservada/);
    assert.match(list, /Huerfana/, "un proyecto borrado no esconde la tarea");
  } finally { await s.done(); }
});

test("móvil: revocar la clave surte efecto al instante, sin reiniciar el daemon", async () => {
  const s = await setup();
  try {
    assert.equal((await s.call("GET", "/api/today")).status, 200);
    revokeMobileKey(s.root);
    assert.equal((await s.call("GET", "/api/today")).status, 401);
    const k2 = loadOrCreateMobileKey(s.root);
    assert.equal((await s.call("GET", "/api/today", undefined, k2)).status, 200, "una clave nueva funciona");
    assert.equal((await s.call("GET", "/api/today", undefined, s.mk)).status, 401, "la vieja no");
  } finally { await s.done(); }
});

test("móvil: /?k=<clave móvil> fija una cookie persistente y la cookie sirve como credencial", async () => {
  const s = await setup();
  try {
    const r = await s.call("GET", `/?k=${s.mk}`, undefined, null);
    assert.equal(r.status, 302);
    const cookie = r.headers.get("set-cookie") ?? "";
    assert.match(cookie, new RegExp(`^kioku_key=${s.mk};`));
    assert.match(cookie, /Max-Age=\d{7,}/);
    assert.match(cookie, /HttpOnly/i);
    assert.match(cookie, /SameSite=Strict/i);
    assert.doesNotMatch(cookie, /Secure/i, "en local (http) no lleva Secure");
    assert.equal((await s.call("GET", "/api/today", undefined, null, { cookie: `kioku_key=${s.mk}` })).status, 200);
  } finally { await s.done(); }
});

test("hosts: un host de la lista (Tailscale) se acepta, con Secure en la cookie; los demás siguen rechazados", async () => {
  const host = "portatil.tail1234.ts.net";
  const s = await setup({ allowedHosts: [host] });
  try {
    assert.equal((await raw(s.srv, "/api/health", { host })).status, 200);
    assert.equal((await raw(s.srv, "/api/health", { host: "evil.example" })).status, 403);
    assert.equal((await raw(s.srv, "/api/health", { host: `${host}.evil.example` })).status, 403, "coincidencia exacta, no por sufijo");
    assert.equal((await raw(s.srv, "/api/health", { host, origin: `https://${host}` })).status, 200);
    assert.equal((await raw(s.srv, "/api/health", { host, origin: "https://evil.example" })).status, 403);
    const r = await raw(s.srv, `/?k=${s.mk}`, { host });
    assert.equal(r.status, 302);
    assert.match(String(r.headers["set-cookie"]), /Secure/i);
    // sin lista, ese host no vale
    const t = await setup();
    try { assert.equal((await raw(t.srv, "/api/health", { host })).status, 403); } finally { await t.done(); }
  } finally { await s.done(); }
});

test("PWA: el manifiesto se sirve con su tipo MIME", async () => {
  const s = await setup();
  try {
    const r = await s.call("GET", "/manifest.webmanifest", undefined, null);
    assert.equal(r.status, 200);
    assert.match(r.headers.get("content-type") ?? "", /application\/manifest\+json/);
  } finally { await s.done(); }
});

test("las fuentes empaquetadas se sirven como font/woff2 y con caché larga (no se vuelven a bajar en cada apertura)", async () => {
  const s = await setup();
  try {
    const r = await s.call("GET", "/fonts/a.woff2", undefined, null);
    assert.equal(r.status, 200);
    assert.equal(r.headers.get("content-type"), "font/woff2");
    assert.match(r.headers.get("cache-control") ?? "", /max-age=\d{6,}/);
    assert.equal((await s.call("GET", "/index.html", undefined, null)).headers.get("cache-control"), "no-cache", "el resto sigue sin caché");
  } finally { await s.done(); }
});

test("móvil: el SSE no deja pasar eventos de rutas privadas ni de escritorio/asistente", async () => {
  const s = await setup();
  try {
    const ac = new AbortController();
    const res = await fetch(s.srv.url + "/api/events", { headers: { "x-kioku-key": s.mk }, signal: ac.signal });
    const reader = res.body!.getReader();
    let seen = "";
    const pump = (async () => { try { for (;;) { const { value, done } = await reader.read(); if (done) break; seen += new TextDecoder().decode(value); } } catch { /* abortado */ } })();
    await new Promise((r) => setTimeout(r, 150));
    s.j.bus.emit("change", { kind: "updated", path: "Privado/Secreto.md" });
    s.j.bus.emit("change", { kind: "assistant.tool", tool: "read_note", path: "Notas/Publica.md" });
    s.j.bus.emit("change", { kind: "navigate", route: "/hoy" });
    s.j.bus.emit("change", { kind: "updated", path: "Notas/Publica.md" });
    await new Promise((r) => setTimeout(r, 300));
    ac.abort(); await pump;
    assert.match(seen, /Notas\/Publica\.md/);
    assert.doesNotMatch(seen, /Privado|assistant\.tool|navigate/);
  } finally { await s.done(); }
});

test("móvil: «Hoy» sin lo privado conserva la forma que espera la interfaz (siguiente paso = la mejor tarea visible, foco ajeno oculto)", async () => {
  const s = await setup();
  try {
    await s.j.setProps("Tareas/Tarea publica.md", { due: (await s.j.today()).date });
    await s.j.startFocus({ taskPath: "Privado/Tarea privada.md" });
    const full = (await s.call("GET", "/api/today", undefined, KEY)).json;
    assert.equal(full.suggestion.task.path, "Privado/Tarea privada.md", "control: con la clave completa la privada es la sugerida");
    const t = (await s.call("GET", "/api/today")).json;
    assert.equal(t.suggestion?.task.path, "Tareas/Tarea publica.md", "se promociona la mejor tarea visible");
    assert.ok(t.alternatives.every((a: { task: { path: string } } | null) => a && !a.task.path.startsWith("Privado/")));
    assert.deepEqual(t.focus, { active: false }, "no se revela el foco sobre una tarea privada");
    assert.ok(t.resume.every((r: { project: { path: string } } | null) => r && r.project && !r.project.path.startsWith("Privado/")));
    assert.ok(Array.isArray(t.inbox.items));
    assert.deepEqual((await s.call("GET", "/api/focus")).json, { active: false });
    assert.doesNotMatch(JSON.stringify(t), /Privado|MARCASECRETA|Tarea privada/);
  } finally { await s.done(); }
});

test("móvil: reuniones y decisiones respetan las carpetas privadas y no revelan conversaciones del Mac", async () => {
  const input = { title: "Sprint", date: "2026-12-21", time: "10:00", participants: ["Ana"] };
  const s = await setup({ exclude: ["Meetings/", "Privado/"] });
  try {
    assert.equal((await s.call("POST", "/api/meeting/create", input)).status, 403);
    assert.equal(s.j.vault.exists("Meetings/Sprint.md"), false);
    assert.equal((await s.call("POST", "/api/meeting/create", input, KEY)).status, 200);
    assert.deepEqual((await s.call("GET", "/api/meetings")).json, []);
    await s.j.addDecision("Privado/Proyecto oculto.md", "MARCASECRETA decisión");
    await s.j.addGeneralDecision("Decisión visible", { sessionId: "conversacion-del-mac" });
    const list = (await s.call("GET", "/api/decisions")).json;
    assert.deepEqual(list.map((d: { text: string; sessionId: string | null }) => [d.text, d.sessionId]), [["Decisión visible", null]]);
    assert.equal((await s.call("GET", "/api/decisions", undefined, KEY)).json.length, 2);
  } finally { await s.done(); }
  const open = await setup();
  try { assert.equal((await open.call("POST", "/api/meeting/create", input)).status, 200); } finally { await open.done(); }
});
