import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Kioku } from "../src/core/kioku.ts";
import { startServer } from "../src/server/server.ts";
import { loadOrCreateMobileKey } from "../src/server/key.ts";
import { tmpVault } from "./helpers.ts";

const KEY = "a".repeat(64);

async function setup() {
  const { root, cleanup } = tmpVault();
  const web = mkdtempSync(path.join(tmpdir(), "kioku-graph-web-"));
  writeFileSync(path.join(web, "index.html"), "<h1>hola</h1>");
  mkdirSync(path.join(root, ".kioku"), { recursive: true });
  writeFileSync(path.join(root, ".kioku", "mobile.json"), JSON.stringify({ exclude: ["Privado/"] }));
  const j = await Kioku.open({ root });
  const mobileKey = loadOrCreateMobileKey(root);
  const srv = await startServer(j, { port: 0, webDir: web, key: KEY });
  const call = async (route: string, key: string) => {
    const r = await fetch(srv.url + route, { headers: { "x-kioku-key": key } });
    assert.equal(r.status, 200, `${route}: ${r.status}`);
    const text = await r.text();
    return { text, json: JSON.parse(text) as { nodes: { path: string }[]; edges: [number, number][]; total: number; isolated: number } };
  };
  return { root, j, srv, mobileKey, call, done: async () => { await srv.close(); j.close(); cleanup(); } };
}

test("grafo en caché: el Mac pide primero, el móvil nunca recibe lo privado, y el índice nuevo invalida", async () => {
  const s = await setup();
  try {
    const pub = await s.j.createNote({ title: "Publica", body: "Enlaza [[Otra]] y [[Secreto]]" });
    const otra = await s.j.createNote({ title: "Otra", body: "Hola" });
    const secreto = await s.j.createNote({ title: "Secreto", folder: "Privado", body: "MARCASECRETA" });
    // El Mac pide y deja la caché caliente con su vista completa.
    const mac = await s.call("/api/graph", KEY);
    assert.ok(mac.json.nodes.some((n) => n.path === secreto.path));
    assert.equal(mac.json.total, 3);

    // El móvil pide el mismo grafo: no reutiliza la entrada del Mac ni filtra tarde.
    const mobile = await s.call("/api/graph", s.mobileKey);
    assert.doesNotMatch(mobile.text, /Privado|Secreto|MARCASECRETA/);
    assert.deepEqual(mobile.json.nodes.map((n) => n.path).sort(), [pub.path, otra.path].sort());
    assert.equal(mobile.json.total, 2);
    assert.ok(mobile.json.edges.every(([a, b]) => mobile.json.nodes[a] && mobile.json.nodes[b]));

    // La caché del Mac sigue intacta.
    const macAgain = await s.call("/api/graph", KEY);
    assert.equal(macAgain.json.total, 3);
    assert.ok(macAgain.json.nodes.some((n) => n.path === secreto.path));

    // Cambia el índice: una nota nueva con enlace aparece en la siguiente petición (caché invalidada).
    const nueva = await s.j.createNote({ title: "Nueva", body: "Enlaza [[Publica]]" });
    const macNueva = await s.call("/api/graph", KEY);
    assert.ok(macNueva.json.nodes.some((n) => n.path === nueva.path), "la nota nueva sale tras cambiar el índice");
    const mobileNueva = await s.call("/api/graph", s.mobileKey);
    assert.ok(mobileNueva.json.nodes.some((n) => n.path === nueva.path));
    assert.ok(!mobileNueva.text.includes("Privado"));
  } finally { await s.done(); }
});

test("grafo en caché: una nota visible para el móvil desaparece al volverse privada y baseRows no se mezcla", async () => {
  const s = await setup();
  try {
    const pub = await s.j.createNote({ title: "Publica", body: "Enlaza [[Otra]]" });
    const otra = await s.j.createNote({ title: "Otra", body: "Hola" });
    const primera = await s.call("/api/graph?isolated=1", s.mobileKey);
    assert.ok(primera.json.nodes.some((n) => n.path === otra.path), "Otra es visible al principio");

    // Pasa a ser privada (carpeta excluida en mobile.json): la siguiente petición ya no la incluye.
    writeFileSync(path.join(s.root, ".kioku", "mobile.json"), JSON.stringify({ exclude: ["Privado/", "Notas/Otra.md"] }));
    const segunda = await s.call("/api/graph?isolated=1", s.mobileKey);
    assert.deepEqual(segunda.json.nodes.map((n) => n.path), [pub.path]);
    assert.equal(segunda.json.total, 1);
    assert.doesNotMatch(segunda.text, /Notas\/Otra\.md|"Otra"/);

    // Una fila dedicada de base sale solo con baseRows=1, y cada variante tiene su propia entrada.
    const fila = await s.j.createNote({ title: "Fila de base", folder: "Libros", body: "Enlaza [[Publica]]" });
    await s.j.createNote({ title: "Libros", type: "database", folder: "Bases", fm: { source: { type: "note", folder: "Libros/" } } });
    const sinFilas = await s.call("/api/graph", KEY);
    const conFilas = await s.call("/api/graph?baseRows=1", KEY);
    assert.ok(!sinFilas.json.nodes.some((n) => n.path === fila.path));
    assert.ok(conFilas.json.nodes.some((n) => n.path === fila.path));
    // Y tras invalidar por índice, conFilas se recalcula sin arrastrar la vista anterior.
    const extra = await s.j.createNote({ title: "Extra", body: "Enlaza [[Publica]]" });
    const conFilasNuevo = await s.call("/api/graph?baseRows=1", KEY);
    assert.ok(conFilasNuevo.json.nodes.some((n) => n.path === extra.path));
    assert.ok(conFilasNuevo.json.nodes.some((n) => n.path === fila.path));
  } finally { await s.done(); }
});

test("grafo en caché: también se invalida si otro proceso escribe en el índice", async () => {
  const s = await setup();
  try {
    await s.j.createNote({ title: "Publica", body: "Enlaza [[Otra]]" });
    const otra = await s.j.createNote({ title: "Otra", body: "Hola" });
    await s.call("/api/graph", KEY);
    const cli = new DatabaseSync(path.join(s.root, ".kioku", "index.db"));
    cli.prepare("UPDATE notes SET title='Cambiada fuera' WHERE path=?").run(otra.path);
    cli.close();
    assert.match((await s.call("/api/graph", KEY)).text, /Cambiada fuera/);
  } finally { await s.done(); }
});
