import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { isPublicWebHost } from "../web/src/hooks.ts";
import { disableDemoMode, handleDemoApi, isDemoMode, resetDemoState } from "../web/src/demo/engine.ts";
import { buildSeedState } from "../web/src/demo/seed.ts";

const root = path.join(import.meta.dirname, "..");
const read = (rel: string) => readFileSync(path.join(root, rel), "utf8");

/** Simula la página abierta en `url` (con o sin almacenamiento disponible) mientras dura `fn`. */
function atPage<T>(url: string, fn: () => T, opts: { stored?: string } = {}): T {
  const u = new URL(url);
  const g = globalThis as Record<string, unknown>;
  const prev = { window: g.window, location: g.location, localStorage: g.localStorage };
  g.window = globalThis;
  g.location = { hostname: u.hostname, search: u.search, hash: u.hash };
  if (opts.stored !== undefined) g.localStorage = { getItem: () => opts.stored, setItem() {}, removeItem() {} };
  try { return fn(); } finally {
    for (const [k, v] of Object.entries(prev)) { if (v === undefined) delete g[k]; else g[k] = v; }
  }
}

test("enrutado: un alojamiento estático reconocido (*.vercel.app) arranca la demo y la portada", () => {
  atPage("https://kioku-demo.vercel.app/", () => {
    assert.equal(isPublicWebHost(), true);
    assert.equal(isDemoMode(), true);
  });
  // la clave de emparejamiento sigue significando «esto es un espacio real»
  atPage("https://kioku-demo.vercel.app/?k=abc", () => assert.equal(isPublicWebHost(), false));
});

test("enrutado: un nombre de host propio o privado con sesión real NO se convierte en demo", () => {
  for (const url of [
    "https://notas.midominio.com/",
    "https://kioku.casa.lan/#/hoy",
    "https://evil-vercel.app/",
    "https://vercel.app.evil.example/",
    "http://192.168.1.20:4180/",
    "https://mac.tail1234.ts.net/",
    "http://127.0.0.1:4180/",
    "http://localhost:4180/",
  ]) {
    atPage(url, () => {
      assert.equal(isPublicWebHost(), false, `${url}: no es host de demo`);
      assert.equal(isDemoMode(), false, `${url}: no activa la demo sola`);
    });
  }
});

test("enrutado: la demo en un host propio solo con aceptación expresa del usuario", () => {
  atPage("https://notas.midominio.com/?demo=1", () => {
    assert.equal(isDemoMode(), true);
    assert.equal(isPublicWebHost(), false, "ni siquiera con ?demo=1 se trata como host de demo");
  });
  atPage("https://notas.midominio.com/#/demo", () => assert.equal(isDemoMode(), true));
  atPage("https://notas.midominio.com/", () => assert.equal(isDemoMode(), true), { stored: "1" });
  atPage("https://notas.midominio.com/", () => assert.equal(isDemoMode(), false), { stored: "0" });
});

test("app: no activa la demo por un 404 del daemon y pasa el estado real de la demo al panel de conexiones", () => {
  const app = read("web/src/app.tsx");
  const settings = read("web/src/settings-view.tsx");
  assert.doesNotMatch(app, /status === 404/);
  assert.doesNotMatch(app, /lsGet\("kioku\.demo\.active"\)/);
  assert.match(settings, /<ConnectionsView [^>]*demo=\{demo\}/);
  // la sesión real sigue pidiéndose con el api() existente y sigue bloqueando ante un 401
  assert.match(app, /api<\{ role: "full" \| "mobile"; admin\?: boolean \}>\("GET", "\/api\/session"\)/);
  assert.match(app, /UNAUTHORIZED_EVENT/);
});

test("portada: sin precios, sin servicio alojado, sin recogida de datos y sin campos para escribir", () => {
  // la lista de espera es solo un enlace a un formulario externo (landing-waitlist.test.ts)
  for (const rel of ["web/src/landing.tsx", "web/src/landing-chat.ts", "web/src/waitlist-link.tsx"]) {
    const src = read(rel);
    assert.doesNotMatch(src, /€/, rel);
    assert.doesNotMatch(src, /Kioku Cloud/, `${rel}: la portada no anuncia un servicio alojado`);
    assert.doesNotMatch(src, /<input|<textarea|type="email"/, `${rel}: la conversación se maneja solo con botones`);
    assert.doesNotMatch(src, /setItem|localStorage|fetch\(/i, `${rel}: no guarda ni envía nada`);
    assert.doesNotMatch(src, /Solicitar|Apuntado|Hemos guardado|activar tu instancia|Servidor gestionado/i, rel);
    assert.doesNotMatch(src, /ezebellino/i, rel);
  }
});

test("demo: los datos y las respuestas de ejemplo no prometen un servicio alojado ni precios", async () => {
  const seed = JSON.stringify(buildSeedState(new Date("2026-11-06T10:00:00")));
  assert.doesNotMatch(seed, /€|\/mes|\/año|Stripe|LemonSqueezy|prueba gratuita/);
  assert.doesNotMatch(seed, /\/data\/users/);
  resetDemoState(new Date("2026-11-06T10:00:00"));
  const ask = await handleDemoApi<{ answer: string }>("POST", "/api/assistant/ask", { message: "Cuéntame algo cualquiera" });
  assert.match(ask.answer, /Cloud[^.]*(planificad|idea)/i);
});

test("demo: editar el esquema de una base actualiza la definición real en memoria y permite previsualizar", async () => {
  resetDemoState(new Date("2026-11-06T10:00:00"));
  const preview = await handleDemoApi<{ affected: number }>("POST", "/api/database/schema/preview", {
    path: "Bases/Biblioteca técnica.md",
    op: { op: "add-property", name: "Prueba", type: "text" },
  });
  assert.equal(preview.affected, 0);
  await handleDemoApi("POST", "/api/database/schema", {
    path: "Bases/Biblioteca técnica.md",
    op: { op: "add-property", name: "Prueba", type: "text" },
  });
  const q = await handleDemoApi<{ database: { available: { key: string }[] } }>("POST", "/api/database/query", { path: "Bases/Biblioteca técnica.md" });
  assert.ok(q.database.available.some((c) => c.key === "Prueba"));
  const dbs = await handleDemoApi<{ title: string }[]>("GET", "/api/databases");
  assert.ok(dbs.some((d) => d.title === "Biblioteca técnica"));
});

test("demo: las áreas rechazan un nombre repetido y renombrar actualiza el encabezado #", async () => {
  resetDemoState(new Date("2026-11-06T10:00:00"));
  const areas = await handleDemoApi<{ path: string; title: string; color: string; hash: string }[]>("GET", "/api/calendar/areas");
  const ingenieria = areas.find((a) => a.title === "Ingeniería")!;
  await assert.rejects(
    handleDemoApi("POST", "/api/calendar/areas/create", { id: "area-demo-dup", title: "ingeniería", color: "#000000" }),
    (e: { status?: number; message?: string }) => e.status === 409 && /Ya existe un área llamada «Ingeniería»/.test(e.message ?? ""),
  );
  const updated = await handleDemoApi<{ title: string }>("POST", "/api/calendar/areas/update", { path: ingenieria.path, title: "Ingeniería y datos", color: ingenieria.color, hash: ingenieria.hash });
  assert.equal(updated.title, "Ingeniería y datos");
  const note = await handleDemoApi<{ text: string }>("GET", "/api/note?path=" + encodeURIComponent(ingenieria.path));
  assert.match(note.text, /^# Ingeniería y datos$/m);
  assert.match(note.text, /^title: Ingeniería y datos$/m);
  resetDemoState(new Date("2026-11-06T10:00:00"));
});

test("paquete: Node >=24 y el comando de vista previa de la demo se conservan", () => {
  const pkg = JSON.parse(read("package.json"));
  assert.equal(pkg.engines.node, ">=24");
  assert.equal(pkg.scripts["preview:demo"], "node scripts/build-web.mjs && node scripts/preview-demo.mjs");
  assert.equal(pkg.scripts["build:web"], "node scripts/build-web.mjs");
});

// ── Servidor de vista previa: copia del script en un directorio temporal, nunca el dist/ real ──

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => { const { port } = s.address() as { port: number }; s.close(() => resolve(port)); });
  });
}

function get(port: number, rawPath: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, path: rawPath, method: "GET" }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString() }));
    });
    req.on("error", reject);
    req.end();
  });
}

test("vista previa: sirve dist/web, responde 404 a /api y no sale de su raíz ni hacia carpetas hermanas con el mismo prefijo", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "kioku-preview-"));
  let child: ChildProcess | undefined;
  try {
    mkdirSync(path.join(dir, "scripts"));
    mkdirSync(path.join(dir, "dist", "web", "sub"), { recursive: true });
    mkdirSync(path.join(dir, "dist", "web-privado"));
    copyFileSync(path.join(root, "scripts", "preview-demo.mjs"), path.join(dir, "scripts", "preview-demo.mjs"));
    writeFileSync(path.join(dir, "dist", "web", "index.html"), "<h1>portada</h1>");
    writeFileSync(path.join(dir, "dist", "web", "sub", "a.js"), "console.log(1)");
    writeFileSync(path.join(dir, "dist", "web-privado", "secreto.txt"), "SECRETO");
    writeFileSync(path.join(dir, "dist", "secreto-raiz.txt"), "SECRETO");
    const port = await freePort();
    child = spawn(process.execPath, [path.join(dir, "scripts", "preview-demo.mjs")], { env: { ...process.env, PORT: String(port) }, stdio: ["ignore", "pipe", "pipe"] });
    await new Promise<void>((resolve, reject) => {
      child!.once("error", reject);
      child!.once("exit", (code) => reject(new Error(`el servidor terminó antes de arrancar (${code})`)));
      child!.stdout!.on("data", (d) => { if (String(d).includes("Vista previa")) resolve(); });
    });

    assert.deepEqual(await get(port, "/"), { status: 200, body: "<h1>portada</h1>" });
    assert.equal((await get(port, "/sub/a.js")).status, 200);
    const api = await get(port, "/api/session");
    assert.equal(api.status, 404);
    assert.match(api.body, /Static preview/);
    assert.equal((await get(port, "/sub")).status, 404, "un directorio no se lista");
    for (const raw of ["/../web-privado/secreto.txt", "/..%2fweb-privado%2fsecreto.txt", "/%2e%2e/web-privado/secreto.txt", "/../secreto-raiz.txt", "//web-privado/secreto.txt", "/sub/../../web-privado/secreto.txt"]) {
      const r = await get(port, raw);
      assert.notEqual(r.status, 200, raw);
      assert.doesNotMatch(r.body, /SECRETO/, raw);
    }
    // solo escucha en loopback
    const srcText = readFileSync(path.join(dir, "scripts", "preview-demo.mjs"), "utf8");
    assert.match(srcText, /listen\(port, "127\.0\.0\.1"/);
    assert.doesNotMatch(srcText, /\.startsWith\(root\)/, "la contención no compara prefijos de texto");
  } finally {
    child?.removeAllListeners("exit");
    child?.kill();
    rmSync(dir, { recursive: true, force: true });
  }
});


test("demo: salir borra la marca guardada y quita ?demo=1 de la URL para que recargar no vuelva a activarla", () => {
  const g = globalThis as Record<string, unknown>;
  const prev = { window: g.window, location: g.location, localStorage: g.localStorage, history: g.history };
  const store = new Map<string, string>([["kioku.demo.active", "1"]]);
  const loc = { hostname: "notas.midominio.com", pathname: "/", search: "?demo=1&x=2", hash: "#/hoy", href: "https://notas.midominio.com/?demo=1&x=2#/hoy" };
  let replaced = "";
  g.window = globalThis;
  g.location = loc;
  g.localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => { store.set(k, v); },
    removeItem: (k: string) => { store.delete(k); },
  };
  g.history = {
    state: null,
    replaceState(_s: unknown, _t: string, url: string) {
      replaced = url;
      const u = new URL(url, "https://notas.midominio.com");
      loc.pathname = u.pathname;
      loc.search = u.search;
      loc.hash = u.hash;
      loc.href = u.href;
    },
  };
  try {
    assert.equal(isDemoMode(), true);
    disableDemoMode();
    assert.equal(store.has("kioku.demo.active"), false, "borra la marca persistente");
    assert.equal(replaced, "/?x=2#/hoy", "conserva el resto de la URL y el hash actual");
    assert.equal(loc.search, "?x=2");
    assert.equal(isDemoMode(), false, "recargar ya no entra en la demo");
  } finally {
    for (const [k, v] of Object.entries(prev)) { if (v === undefined) delete g[k]; else g[k] = v; }
  }
});
