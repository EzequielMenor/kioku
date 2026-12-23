// JARV-52: el móvil no ve nada privado en la búsqueda con operadores ni en el autocompletado de carpetas/etiquetas.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Kioku } from "../src/core/kioku.ts";
import { startServer } from "../src/server/server.ts";
import { loadOrCreateMobileKey } from "../src/server/key.ts";
import { tmpVault } from "./helpers.ts";

const KEY = "e".repeat(64);
const FM = (extra: string) => `---\nid: 01HXPRIVACIDAD0000000000\ntype: note\n${extra}---\n`;

async function setup() {
  const { root, cleanup } = tmpVault({
    "Recursos/Lectura Noviembre.md": FM("tags: [lectura]\ncreated: 2026-11-10T09:00:00.000Z\n") + "# Lectura Noviembre\ncapítulo visible.\n",
    "Recursos/Lectura Octubre.md": FM("tags: [lectura]\ncreated: 2026-10-10T09:00:00.000Z\n") + "# Lectura Octubre\ncapítulo antiguo.\n",
    "Privado/Secreto.md": FM("tags: [lectura, secreto]\ncreated: 2026-11-11T09:00:00.000Z\n") + "# Secreto privado\ncapítulo MARCAPRIVADA.\n",
    "Privado/Carpeta oculta/Otra.md": FM("created: 2026-11-12T09:00:00.000Z\n") + "otra privada.\n",
  });
  mkdirSync(path.join(root, ".kioku"), { recursive: true });
  writeFileSync(path.join(root, ".kioku", "mobile.json"), JSON.stringify({ exclude: ["Privado/"] }));
  const j = await Kioku.open({ root });
  const web = mkdtempSync(path.join(tmpdir(), "kioku-web-"));
  writeFileSync(path.join(web, "index.html"), "<h1>hola</h1>");
  const srv = await startServer(j, { port: 0, webDir: web, key: KEY });
  const mk = loadOrCreateMobileKey(root);
  const get = async (p: string, key: string | null = mk) => {
    const r = await fetch(srv.url + p, { headers: key ? { "x-kioku-key": key } : {} });
    const text = await r.text();
    let json: any = null;
    try { json = JSON.parse(text); } catch { /* no JSON */ }
    return { status: r.status, text, json };
  };
  return { j, srv, mk, get, done: async () => { await srv.close(); j.close(); cleanup(); } };
}

test("móvil: facets de búsqueda y /api/notes/filters no cuentan ni nombran lo privado", async () => {
  const s = await setup();
  try {
    for (const route of ["/api/search/facets?collection=notes", "/api/notes/filters?collection=notes"]) {
      const r = await s.get(route);
      assert.equal(r.status, 200, route);
      assert.doesNotMatch(r.text, /Privado|secreto|oculta/i, route);
      const lectura = r.json.tags.find((t: { value: string }) => t.value === "lectura");
      assert.equal(lectura?.count, 2, `${route}: dos notas visibles con lectura, no la privada`);
      const recursos = r.json.folders.find((f: { value: string }) => f.value === "Recursos");
      assert.equal(recursos?.count, 2, route);
      assert.equal(r.json.folders.some((f: { value: string }) => /^Privado/.test(f.value)), false, route);
    }
    // La clave completa sí ve sus recuentos.
    const full = await s.get("/api/search/facets?collection=notes", KEY);
    assert.equal(full.json.tags.find((t: { value: string }) => t.value === "lectura")?.count, 3);
    assert.equal(full.json.tags.find((t: { value: string }) => t.value === "secreto")?.count, 1);
    assert.equal(full.json.folders.some((f: { value: string }) => f.value.startsWith("Privado")), true);
  } finally { await s.done(); }
});

test("móvil: operadores de búsqueda no devuelven notas privadas ni por tag, path, type o fechas", async () => {
  const s = await setup();
  try {
    const visible = await s.get('/api/search?q=' + encodeURIComponent('tag:lectura después:2026-11 "capítulo"') + '&collection=notes');
    assert.equal(visible.status, 200);
    assert.deepEqual(visible.json.map((h: { path: string }) => h.path), ["Recursos/Lectura Noviembre.md"]);
    assert.doesNotMatch(visible.text, /MARCAPRIVADA|Secreto privado|Privado\//);
    for (const q of ["tag:secreto", "path:Privado", "path:Privado/Carpeta oculta", 'después:2026-11 "MARCAPRIVADA"']) {
      const r = await s.get('/api/search?q=' + encodeURIComponent(q) + '&collection=notes');
      assert.equal(r.status, 200, q);
      assert.deepEqual(r.json, [], q);
      assert.doesNotMatch(r.text, /MARCAPRIVADA|Secreto privado|Privado\//, q);
    }
    // Búsqueda directa del móvil (sin collection=notes): tampoco se cuela lo privado ni gasta el límite.
    const direct = await s.get('/api/search?q=' + encodeURIComponent('tag:secreto MARCAPRIVADA'));
    assert.deepEqual(direct.json, []);
    assert.doesNotMatch(direct.text, /MARCAPRIVADA|Secreto privado|Privado\//);
    const directLimit = await s.get('/api/search?limit=1&q=' + encodeURIComponent('tag:lectura después:2026-11 "capítulo"'));
    assert.deepEqual(directLimit.json.map((h: { path: string }) => h.path), ["Recursos/Lectura Noviembre.md"]);
  } finally { await s.done(); }
});
