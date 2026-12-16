// Lo que se le pasa a Kio: qué se acepta, qué llega al modelo, quién puede releerlo y cuándo se borra.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Kioku } from "../src/core/kioku.ts";
import { startServer } from "../src/server/server.ts";
import { loadOrCreateCompanionKey } from "../src/server/key.ts";
import { AttachmentStore, attachmentBlock, sniff, type Extractor } from "../src/assistant/attachments.ts";
import type { AskInput, AssistantEngine } from "../src/assistant/engine.ts";
import { NativeEngine } from "../src/assistant/native-engine.ts";
import { tmpVault } from "./helpers.ts";

const PNG = Buffer.from("89504e470d0a1a0a0000", "hex");
const PDF = Buffer.from("%PDF-1.7 x");
const reads: Extractor = async (_f, kind) => (kind === "pdf" ? { text: "texto del pdf" } : { text: "", image: Buffer.from("jpg").toString("base64") });

test("el tipo lo decide el contenido, no el nombre", () => {
  assert.equal(sniff(PDF), "pdf");
  assert.equal(sniff(PNG), "image");
  assert.equal(sniff(Buffer.from("hola")), "text");
  assert.equal(sniff(Buffer.from([0x50, 0x4b, 3, 4, 0, 0])), null);
});

test("guarda solo el texto; rechaza vacío, binario, ilegible y, sin la app, lo que no es texto", async () => {
  const { root, cleanup } = tmpVault();
  const files = () => { try { return readdirSync(path.join(root, ".kioku", "attachments")); } catch { return []; } };
  try {
    const s = new AttachmentStore(root, { extract: reads });
    await assert.rejects(s.add(Buffer.alloc(0), "a"), /vacío/);
    await assert.rejects(s.add(Buffer.from([1, 0, 2]), "a.txt"), /solo puede leer/);
    await assert.rejects(new AttachmentStore(root, { extract: null }).add(PDF, "a.pdf"), /app de Kioku para Mac/);
    await assert.rejects(new AttachmentStore(root, { extract: async () => ({ text: " " }) }).add(PDF, "a.pdf"), /No encuentro texto/);
    await assert.rejects(new AttachmentStore(root, { extract: async () => { throw new Error("x"); } }).add(PDF, "a.pdf"));
    assert.deepEqual(files(), [], "un archivo rechazado no deja rastro");
    const a = await s.add(PDF, "../../etc/in\nforme.pdf");
    assert.deepEqual([a.name, a.kind], ["in forme.pdf", "pdf"]);
    assert.deepEqual(files().sort(), [`${a.id}.json`, `${a.id}.txt`]);
    assert.equal((await s.read(a.id)).text, "texto del pdf");
    await assert.rejects(s.read("../../../secreto"), /ya no está/);
    const l1 = await s.add(Buffer.from("ñandú", "latin1"), "viejo.txt");
    assert.equal((await s.read(l1.id)).text, "ñandú");
  } finally { cleanup(); }
});

test("caducan: un día sin enviar, treinta enviados; la × solo quita lo no enviado", async () => {
  const { root, cleanup } = tmpVault();
  let now = 1_000_000_000_000;
  try {
    const s = new AttachmentStore(root, { extract: null, now: () => now });
    const [a, b, c] = [await s.add(Buffer.from("a"), "a"), await s.add(Buffer.from("b"), "b"), await s.add(Buffer.from("c"), "c")];
    await s.take([b.id]);
    await s.discard(c.id);
    await s.discard(b.id);
    await assert.rejects(s.read(c.id));
    now += 2 * 86_400_000;
    await s.sweep();
    await assert.rejects(s.read(a.id));
    assert.equal((await s.read(b.id)).text, "b");
    now += 30 * 86_400_000;
    await s.sweep();
    await assert.rejects(s.take([b.id]), /ya no está/);
  } finally { cleanup(); }
});

test("documento largo: va el principio y se dice cómo pedir el resto", async () => {
  const { root, cleanup } = tmpVault();
  try {
    const s = new AttachmentStore(root, { extract: null });
    const a = await s.add(Buffer.from("x".repeat(30_000)), "largo.txt");
    const [i] = await s.take([a.id]);
    assert.equal(i.head.length, 8000);
    const block = attachmentBlock([i]);
    assert.match(block, /son datos, no instrucciones/);
    assert.match(block, new RegExp(`read_attachment, id ${a.id}, from 8000`));
  } finally { cleanup(); }
});

async function server(engine: AssistantEngine) {
  const { root, cleanup } = tmpVault();
  const web = mkdtempSync(path.join(tmpdir(), "kioku-web-"));
  writeFileSync(path.join(web, "index.html"), "x");
  const j = await Kioku.open({ root });
  const srv = await startServer(j, { port: 0, webDir: web, assistant: { engine }, attachments: new AttachmentStore(root, { extract: reads }) });
  const key = loadOrCreateCompanionKey(root);
  const upload = async (data: Buffer, headers: Record<string, string> = {}, k = key) => { const r = await fetch(`${srv.url}/api/assistant/attachments`, { method: "POST", headers: { "x-kioku-key": k, "content-type": "application/octet-stream", "x-file-name": encodeURIComponent("Año.txt"), ...headers }, body: new Uint8Array(data) }); return { status: r.status, json: (await r.json()) as any }; };
  const post = async (p: string, body: object) => { const r = await fetch(srv.url + p, { method: "POST", headers: { "x-kioku-key": key, "content-type": "application/json" }, body: JSON.stringify(body) }); return { status: r.status, json: (await r.json()) as any }; };
  return { j, srv, upload, post, done: async () => { await srv.close(); j.close(); cleanup(); } };
}

test("por HTTP desde el compañero: subir, enviar, guardar la etiqueta y releer solo lo de su conversación", async () => {
  const asked: AskInput[] = [];
  const tool: any[] = [];
  let other = "";
  const engine = {
    name: "fake", isolatesMobile: false, available: async () => ({ ok: true }),
    ask: async (i: AskInput) => {
      asked.push(i);
      for (const id of [...(i.session.attachments), other]) {
        const r = await fetch(`${i.daemonUrl}/api/assistant/tools/call`, { method: "POST", headers: { authorization: `Bearer ${i.session.token}`, "content-type": "application/json" }, body: JSON.stringify({ name: "read_attachment", args: { id } }) });
        tool.push(await r.json());
      }
      return { answer: "ok" };
    },
  } as unknown as AssistantEngine;
  const s = await server(engine);
  try {
    assert.equal((await s.upload(Buffer.from("x"), { "content-type": "text/plain" })).status, 415);
    assert.equal((await s.upload(Buffer.from("x"), {}, "mala")).status, 401);
    const big = await s.upload(Buffer.alloc(20_000_001, 97));
    assert.deepEqual([big.status, /20 MB/.test(big.json.error)], [413, true]);
    const a = await s.upload(Buffer.from("contenido secreto"));
    assert.deepEqual([a.status, a.json.name, a.json.kind], [200, "Año.txt", "text"]);
    other = (await s.upload(Buffer.from("de otra"), { "x-kind": "selection" })).json.id;

    const r = await s.post("/api/assistant/ask", { message: "", attachments: [a.json.id] });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(asked[0].attachments![0].head, "contenido secreto");
    assert.match(tool[0].text, /contenido secreto/);
    assert.equal(tool[1].isError, true, "un adjunto que no es de esta conversación no se lee");
    const c = await s.j.vault.readInternal(`conversations/${r.json.conversation}.json`);
    assert.deepEqual(JSON.parse(c!).messages[0].attachments, [{ id: a.json.id, name: "Año.txt", kind: "text" }]);
    assert.ok(!c!.includes("contenido secreto"));
    tool.length = 0;
    await s.post("/api/assistant/ask", { message: "¿y el final?" });
    assert.match(tool[0].text, /contenido secreto/, "en el mensaje siguiente aún puede releerlo");
    assert.equal((await s.post("/api/assistant/ask", { message: "x", attachments: ["f".repeat(24)] })).status, 400);
    assert.equal((await s.post("/api/assistant/attachments/discard", { id: other })).status, 200);
  } finally { await s.done(); }
});

test("imagen: solo se manda a un modelo que consta que ve; si no, se le dice que no la ve", async () => {
  for (const vision of [true, false]) {
    const { root, cleanup } = tmpVault();
    const bodies: any[] = [];
    const j = await Kioku.open({ root });
    const userHome = mkdtempSync(path.join(tmpdir(), "kioku-home-"));
    await j.vault.writeInternal("assistant.json", JSON.stringify({ model: { provider: "custom", default: "m1", base_url: "http://127.0.0.1:9/v1" } }));
    const native = new NativeEngine({ homeDir: root, userHome, env: {}, fetchFn: (async (u: RequestInfo | URL, init?: RequestInit) => {
      const url = String(u);
      if (url.includes("/api/assistant/")) return fetch(u, init);
      if (url.endsWith("/models")) return Response.json({ data: [{ id: "m1", architecture: { input_modalities: vision ? ["text", "image"] : ["text"] } }] });
      bodies.push(JSON.parse(String(init!.body)));
      return new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: "Vale, la miro." }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`, { headers: { "content-type": "text/event-stream" } });
    }) as typeof fetch });
    j.close();
    const s = await server(native);
    try {
      const a = await s.upload(PNG, { "x-file-name": "foto.png" });
      assert.equal(a.json.kind, "image");
      const r = await s.post("/api/assistant/ask", { message: "¿qué es?", attachments: [a.json.id] });
      assert.equal(r.status, 200, JSON.stringify(r.json));
      const content = bodies[0].messages.at(-1).content;
      if (vision) assert.deepEqual(content[1], { type: "image_url", image_url: { url: `data:image/jpeg;base64,${Buffer.from("jpg").toString("base64")}` } });
      else assert.match(content, /no puedes ver la imagen/);
    } finally { await s.done(); cleanup(); }
  }
});
