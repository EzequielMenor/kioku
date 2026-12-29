// Búsquedas con el navegador de la app del Mac: reparto del trabajo, reserva cuando falla y quién puede atenderlas.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { BrowserSearch } from "../src/assistant/browser-search.ts";
import { FakeEngine } from "../src/assistant/fake-engine.ts";
import { WebAccess } from "../src/assistant/web.ts";
import { Kioku } from "../src/core/kioku.ts";
import { loadOrCreateCompanionKey } from "../src/server/key.ts";
import { startServer } from "../src/server/server.ts";
import { tmpVault } from "./helpers.ts";

const forever = () => new AbortController().signal;
const EXA = 'event: message\ndata: {"result":{"content":[{"type":"text","text":"Title: Uno\\nURL: https://uno.example/a\\nPublished: N/A\\nHighlights:\\nTexto uno\\n\\nTitle: Dos\\nURL: http://192.168.1.1/\\nHighlights:\\nprivada"}]}}\n\n';

async function setup(o: { jobMs?: number; reply?: () => Response } = {}) {
  const home = mkdtempSync(path.join(tmpdir(), "kioku-home-"));
  const asked: string[] = [];
  const fetchFn = (async (u: string | URL | Request) => { asked.push(new URL(String(u)).hostname); return o.reply?.() ?? new Response(EXA); }) as typeof fetch;
  const web = new WebAccess({ homeDir: home, userHome: home, env: {}, fetchFn });
  const browser = new BrowserSearch({ jobMs: o.jobMs ?? 500, waitMs: 500 });
  web.browser = browser;
  await web.setBrowser(true);
  return { web, browser, asked };
}

test("con la app esperando busca su navegador y no sale nada a otros servicios; las direcciones privadas se descartan", async () => {
  const { web, browser, asked } = await setup();
  assert.equal(browser.ready(), false);
  const next = browser.next(forever());
  assert.equal((await web.settings()).engine, "DuckDuckGo");
  const found = web.search("  hola   mundo ");
  const job = await next;
  assert.equal(job?.query, "hola mundo");
  browser.finish({ id: "otra", engine: "DuckDuckGo", hits: [{ title: "falsa", url: "https://x.example/" }] });
  browser.finish({ id: job!.id, engine: "DuckDuckGo", hits: [{ title: "Uno", url: "https://uno.example/a", snippet: "s" }, { title: "Red", url: "http://192.168.1.1/" }, null] });
  assert.deepEqual(await found, { engine: "DuckDuckGo", hits: [{ title: "Uno", url: "https://uno.example/a", snippet: "s" }] });
  assert.deepEqual(asked, []);
});

test("sin app, sin resultados o si la app se cuelga, sigue con los servicios sin cuenta", async () => {
  const none = await setup();
  assert.deepEqual(await none.web.search("hola"), { engine: "Exa", hits: [{ title: "Uno", url: "https://uno.example/a", snippet: "Texto uno" }] });

  const empty = await setup();
  const next = empty.browser.next(forever());
  const found = empty.web.search("hola");
  empty.browser.finish({ id: (await next)!.id });
  assert.equal((await found).engine, "Exa");

  const stuck = await setup({ jobMs: 30 });
  void stuck.browser.next(forever());
  assert.equal((await stuck.web.search("hola")).engine, "Exa");
  assert.equal(stuck.browser.ready(), false);
});

test("con clave propia no se usa el navegador; cancelar no sigue buscando en otro sitio", async () => {
  const own = await setup({ reply: () => Response.json({ web: { results: [{ title: "T", url: "https://t.example/", description: "d" }] } }) });
  await own.web.saveKey("brave", "kk");
  void own.browser.next(forever());
  assert.equal((await own.web.search("hola")).engine, "Brave");

  const c = await setup();
  const next = c.browser.next(forever());
  const stop = new AbortController();
  const found = c.web.search("hola", stop.signal);
  await next;
  stop.abort();
  await assert.rejects(found, /cancelada/);
  assert.deepEqual(c.asked, []);
});

test("viene apagado: sin encenderlo no se usa aunque la app esté esperando; apagar internet no borra la elección", async () => {
  const { web, browser, asked } = await setup();
  await web.setBrowser(false);
  void browser.next(forever());
  assert.equal((await web.search("hola")).engine, "Exa");
  assert.deepEqual(asked, ["mcp.exa.ai"]);
  await web.setBrowser(true);
  await web.setEnabled(false);
  assert.deepEqual(await web.settings(), { enabled: false, browser: true, keys: [], engine: "DuckDuckGo" });
});

test("dos búsquedas a la vez con una sola app: la segunda espera su turno", async () => {
  const { browser } = await setup();
  const first = browser.next(forever());
  const a = browser.search("uno"), b = browser.search("dos");
  const hits = [{ title: "T", url: "https://t.example/", snippet: "" }];
  browser.finish({ id: (await first)!.id, engine: "DuckDuckGo", hits });
  const second = await browser.next(forever());
  assert.equal(second?.query, "dos");
  browser.finish({ id: second!.id, engine: "DuckDuckGo", hits });
  assert.deepEqual([(await a).engine, (await b).engine], ["DuckDuckGo", "DuckDuckGo"]);
});

test("por HTTP: la app del Mac recibe el trabajo con su credencial; sin credencial no", async () => {
  const { root, cleanup } = tmpVault();
  const j = await Kioku.open({ root });
  const { web, browser } = await setup({ jobMs: 3000 });
  const dir = mkdtempSync(path.join(tmpdir(), "kioku-web-"));
  writeFileSync(path.join(dir, "index.html"), "<!doctype html>");
  const srv = await startServer(j, { port: 0, webDir: dir, assistant: { engine: new FakeEngine() }, web });
  const post = (key: string, body: object) => fetch(`${srv.url}/api/desktop/search`, { method: "POST", headers: { "content-type": "application/json", ...(key ? { "x-kioku-key": key } : {}) }, body: JSON.stringify(body) });
  try {
    assert.equal((await post("", {})).status, 401);
    const key = await loadOrCreateCompanionKey(root);
    const wait = post(key, {});
    while (!browser.ready()) await new Promise((r) => setTimeout(r, 5));
    const found = web.search("hola");
    const { job } = await (await wait).json() as { job: { id: string; query: string } };
    assert.equal(job.query, "hola");
    void post(key, { done: { id: job.id, engine: "DuckDuckGo", hits: [{ title: "T", url: "https://t.example/", snippet: "s" }] } }).catch(() => undefined);
    assert.equal((await found).engine, "DuckDuckGo");
  } finally { await srv.close(); j.close(); cleanup(); }
});
