// Regenera el PNG de una apariencia de Kio con `fur` (hoy solo «classic») a partir del propio bot 3D.
// Ese PNG es lo que ven el Mac y Linux, y la web mientras carga el bot 3D o si no hay GPU, así que debe ser un
// fotograma exacto del bot: se pinta con el mismo código (`dist/web/bot-fury.js`) y los parámetros del JSON.
//
//   npm run build:web
//   KIOKU_CHROMIUM=/ruta/a/chromium node scripts/render-kio-fur.mjs [id]      (id por defecto: classic)
//
// Hace falta un Chromium con WebGL por GPU (sin ella el bot 3D no se pinta, a propósito). No toca nada fuera de
// `web/icons/kio/<id>.png`; el navegador usa un perfil temporal que se borra al terminar.
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const web = path.join(root, "dist", "web");
const id = process.argv[2] ?? "classic";
const chromium = process.env.KIOKU_CHROMIUM ?? "/usr/bin/chromium";
const design = JSON.parse(readFileSync(path.join(root, "src", "assistant", "kio-appearances.json"), "utf8"))[id];
if (!design?.fur) throw new Error(`«${id}» no es una apariencia con \`fur\` en kio-appearances.json`);
if (!existsSync(path.join(web, "bot-fury.js"))) throw new Error("Falta dist/web/bot-fury.js: ejecuta npm run build:web");
if (!existsSync(chromium)) throw new Error(`No hay Chromium en ${chromium}: indica uno con KIOKU_CHROMIUM`);

const page = `<!doctype html><meta charset="utf-8"><script type="module">
  try {
    const m = await import("/bot-fury.js");
    const fur = ${JSON.stringify(design.fur)};
    if (!(await m.warmFur(fur.shape))) throw new Error("este navegador no tiene WebGL acelerado por GPU");
    const bot = m.createFurBot({ ...fur, still: true });
    bot.pose({ x: 0, y: 0, open: 1, blinks: false });
    bot.tick(10); // los muelles saltan a su sitio: mirada al frente, ojos abiertos
    const c = document.createElement("canvas"); c.width = c.height = 256;
    c.getContext("2d").drawImage(bot.frame(256), 0, 0);
    window.__png = c.toDataURL("image/png");
  } catch (e) { window.__error = String(e); }
  window.__done = true;
</script>`;

const server = http.createServer((req, res) => {
  const url = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
  if (url === "/") { res.writeHead(200, { "content-type": "text/html; charset=utf-8" }); return res.end(page); }
  const file = path.resolve(web, url.slice(1));
  if (path.relative(web, file).startsWith("..") || !existsSync(file)) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { "content-type": file.endsWith(".js") ? "text/javascript; charset=utf-8" : "application/octet-stream" });
  res.end(readFileSync(file));
}).listen(0, "127.0.0.1");
await new Promise((ok) => server.once("listening", ok));

const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
const profile = mkdtempSync(path.join(tmpdir(), "kioku-fur-"));
const proc = spawn(chromium, ["--headless=new", "--no-first-run", "--disable-extensions", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "about:blank"], { stdio: "ignore" });
try {
  let port = "";
  for (let i = 0; i < 100 && !port; i++) {
    const f = path.join(profile, "DevToolsActivePort");
    if (existsSync(f)) port = readFileSync(f, "utf8").split("\n")[0]; else await sleep(100);
  }
  if (!port) throw new Error("Chromium no arrancó");
  const target = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find((x) => x.type === "page");
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((ok, fail) => { ws.onopen = ok; ws.onerror = fail; });
  let n = 0;
  const pending = new Map();
  ws.onmessage = (e) => { const m = JSON.parse(String(e.data)); pending.get(m.id)?.(m); };
  const send = (method, params = {}) => new Promise((ok, fail) => {
    const k = ++n;
    pending.set(k, (m) => (m.error ? fail(new Error(m.error.message)) : ok(m.result)));
    ws.send(JSON.stringify({ id: k, method, params }));
  });
  const ev = async (expression) => (await send("Runtime.evaluate", { expression, returnByValue: true })).result.value;
  await send("Page.enable");
  await send("Page.navigate", { url: `http://127.0.0.1:${server.address().port}/` });
  for (let i = 0; i < 200 && !(await ev("!!window.__done").catch(() => false)); i++) await sleep(100);
  const error = await ev("window.__error"), png = await ev("window.__png");
  if (error || !png) throw new Error(error ?? "no se obtuvo el fotograma");
  const bytes = Buffer.from(png.split(",")[1], "base64");
  if (bytes.readUInt32BE(16) !== 256 || bytes.readUInt32BE(20) !== 256) throw new Error("el PNG no mide 256 × 256");
  const out = path.join(root, "web", "icons", "kio", `${id}.png`);
  writeFileSync(out, bytes);
  console.log(`${path.relative(root, out)} escrito (${bytes.length} bytes)`);
  ws.close();
} finally {
  proc.kill("SIGKILL");
  server.close();
  await sleep(100);
  rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
