// Objetivo de la 0.10.0 (JARV-65): al enviar un mensaje, Kio muestra actividad en menos de 1 s en web, Mac e iPhone,
// aunque el modelo tarde en dar la primera palabra. Se mide con el motor nativo real contra un modelo lento simulado:
// web y Mac reciben la actividad por /api/events (SSE); el iPhone, por el flujo NDJSON de /api/assistant/ask.
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Kioku } from "../src/core/kioku.ts";
import { startServer } from "../src/server/server.ts";
import { loadOrCreateMobileKey } from "../src/server/key.ts";
import { NativeEngine } from "../src/assistant/native-engine.ts";
import { tmpVault } from "./helpers.ts";

const MODEL_DELAY_MS = 2500;

/** Modelo «chat completions» que tarda en empezar a responder. */
async function slowModel() {
  const server = http.createServer(async (req, res) => {
    if (req.url === "/v1/models") { res.writeHead(200, { "content-type": "application/json" }); return res.end(JSON.stringify({ data: [{ id: "lento" }] })); }
    for await (const _ of req) { /* consume */ }
    await new Promise((r) => setTimeout(r, MODEL_DELAY_MS));
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: "Hola." }, finish_reason: "stop" }] })}\n\n`);
    res.end("data: [DONE]\n\n");
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, close: () => new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()); }) };
}

async function setup() {
  const { root, cleanup } = tmpVault();
  const web = mkdtempSync(path.join(tmpdir(), "kioku-web-"));
  writeFileSync(path.join(web, "index.html"), "<h1>hola</h1>");
  const model = await slowModel();
  mkdirSync(path.join(root, ".kioku"), { recursive: true });
  writeFileSync(path.join(root, ".kioku", "assistant.json"), JSON.stringify({ model: { provider: "custom", default: "lento", base_url: model.url } }));
  writeFileSync(path.join(root, ".kioku", "mobile.json"), JSON.stringify({ exclude: [] }));
  const j = await Kioku.open({ root });
  const engine = new NativeEngine({ homeDir: root, userHome: mkdtempSync(path.join(tmpdir(), "kioku-home-")), env: {} });
  const srv = await startServer(j, { port: 0, webDir: web, assistant: { engine }, agentState: { successMs: 30, errorMs: 30 } });
  return { srv, root, done: async () => { await srv.close(); await model.close(); j.close(); cleanup(); } };
}

test("web y Mac: la actividad de Kio llega por /api/events en menos de 1 s, antes que la primera palabra", async () => {
  const s = await setup();
  try {
    const ac = new AbortController();
    const events = await fetch(`${s.srv.url}/api/events`, { headers: { "x-kioku-key": s.srv.key }, signal: ac.signal });
    const reader = events.body!.getReader();
    await reader.read(); // «: ok»
    const t0 = Date.now();
    const asked = fetch(`${s.srv.url}/api/assistant/ask`, { method: "POST", headers: { "x-kioku-key": s.srv.key, "content-type": "application/json" }, body: JSON.stringify({ message: "hola" }) });
    const dec = new TextDecoder();
    let buf = "", activityMs: number | null = null;
    while (activityMs === null) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      if (/"kind":"assistant\.state"[^\n]*"state":"thinking"/.test(buf)) activityMs = Date.now() - t0;
    }
    const answered = await asked;
    const totalMs = Date.now() - t0;
    ac.abort();
    assert.equal(answered.status, 200);
    console.log(`  web/Mac: actividad visible a los ${activityMs} ms; respuesta a los ${totalMs} ms`);
    assert.ok(activityMs !== null && activityMs < 1000, `actividad a los ${activityMs} ms`);
    assert.ok(totalMs >= MODEL_DELAY_MS, "el modelo tardó de verdad");
  } finally { await s.done(); }
});

test("iPhone: el flujo de /api/assistant/ask manda un estado de actividad en menos de 1 s", async () => {
  const s = await setup();
  try {
    const mk = loadOrCreateMobileKey(s.root);
    const t0 = Date.now();
    const r = await fetch(`${s.srv.url}/api/assistant/ask`, { method: "POST", headers: { "x-kioku-key": mk, "content-type": "application/json", accept: "application/x-ndjson" }, body: JSON.stringify({ message: "hola" }) });
    assert.equal(r.status, 200);
    const reader = r.body!.getReader();
    const dec = new TextDecoder();
    let buf = "", statusMs: number | null = null;
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      if (statusMs === null && /"type":"status"/.test(buf)) statusMs = Date.now() - t0;
    }
    const totalMs = Date.now() - t0;
    console.log(`  iPhone: estado visible a los ${statusMs} ms; respuesta a los ${totalMs} ms`);
    assert.match(buf, /"type":"done"/);
    assert.ok(statusMs !== null && statusMs < 1000, `estado a los ${statusMs} ms`);
  } finally { await s.done(); }
});
