import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { Kioku } from "../src/core/kioku.ts";
import { startServer } from "../src/server/server.ts";
import { loadOrCreateMobileKey } from "../src/server/key.ts";
import type { AskInput, AssistantEngine, EngineInfo } from "../src/assistant/engine.ts";
import { tmpVault } from "./helpers.ts";

const KEY = "a".repeat(64);
type AskFn = Parameters<AssistantEngine["ask"]>[0];

async function setup(o: { ask?: (i: AskFn) => Promise<string> | string; organize?: boolean } = {}) {
  const vault = tmpVault();
  const web = tmpVault();
  writeFileSync(path.join(web.root, "index.html"), "<h1>hola</h1>");
  const j = await Kioku.open({ root: vault.root });
  const calls: { role: string; origin: string; message: string }[] = [];
  const engine: AssistantEngine & { isolatesMobile?: boolean } = {
    isolatesMobile: true,
    available: async () => ({ ok: true }),
    describe: async (): Promise<EngineInfo> => ({ engine: "fake", provider: "prueba", model: "m", origin: null, local: true }),
    ask: async (i) => {
      calls.push({ role: i.session.role, origin: i.session.origin, message: i.message });
      return { answer: await (o.ask ? o.ask(i) : "ok") };
    },
  };
  const srv = await startServer(j, {
    port: 0, webDir: web.root, key: KEY, assistant: { engine },
    ...(o.organize ? { organize: true } : {}),
  });
  const call = async (method: string, p: string, body?: unknown, key: string | null = KEY, headers: Record<string, string> = {}) => {
    const r = await fetch(srv.url + p, {
      method,
      headers: { ...(key ? { "x-kioku-key": key } : {}), ...(body === undefined ? {} : { "content-type": "application/json" }), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await r.text();
    return { status: r.status, text, json: (() => { try { return JSON.parse(text); } catch { return null; } })() as any };
  };
  const context = async (token: string, query: string) => {
    const r = await fetch(`${srv.url}/api/assistant/memory/context`, {
      method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify({ query }),
    });
    return { status: r.status, json: await r.json() as { text?: string; error?: string } };
  };
  const done = async () => { await srv.close(); j.close(); vault.cleanup(); web.cleanup(); };
  return { j, srv, calls, call, context, done };
}

test("contexto: sin perfil es idéntico; con perfil llega aunque la pregunta no coincida", async () => {
  const s = await setup();
  try {
    const sess = s.srv.sessions.open("full");
    s.j.memory.remember({ section: "Sobre ti", text: "Es celíaco", scope: "private" });
    const expected = s.j.memory.contextFor("celíaco", { scope: "all" }).text;
    assert.match(expected, /Es celíaco/);
    assert.deepEqual((await s.context(sess.token, "celíaco")).json, { text: expected }, "sin perfil, la respuesta es la de siempre");

    await s.j.setProfile({ uses: "organizar mi trabajo", areas: ["Trabajo", "Casa"] });
    const unrelated = (await s.context(sess.token, "algo que no coincide en absoluto")).json.text ?? "";
    assert.match(unrelated, /^Cómo se organiza \(lo eligió él: respétalo, también por encima de tus reglas generales sobre qué hacer si dudas\):\n/);
    assert.match(unrelated, /organizar mi trabajo/);
    assert.match(unrelated, /Trabajo, Casa/);

    const matched = (await s.context(sess.token, "celíaco")).json.text ?? "";
    assert.match(matched, /Es celíaco/);
    assert.ok(matched.indexOf("Cómo se organiza") < matched.indexOf("Es celíaco"), "el perfil va delante de los recuerdos");
  } finally { await s.done(); }
});

test("contexto: el perfil no llega a organize, ni a la entrevista, ni al móvil", async () => {
  let mobileContext = "";
  const s = await setup({
    ask: async (i) => {
      if (i.session.role === "mobile") {
        const r = await fetch(`${i.daemonUrl}/api/assistant/memory/context`, {
          method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${i.session.token}` }, body: JSON.stringify({ query: "Vigo" }),
        });
        mobileContext = ((await r.json()) as { text?: string }).text ?? "";
      }
      return "ok";
    },
  });
  try {
    await s.j.setProfile({ uses: "organizar mi trabajo", areas: ["Trabajo", "Casa"] });
    await s.j.memory.remember({ section: "Sobre ti", text: "Vive en Vigo", scope: "shared" });

    const organizeSess = s.srv.sessions.open("full", "", "organize");
    const orgCtx = (await s.context(organizeSess.token, "Vigo")).json.text ?? "";
    assert.match(orgCtx, /Vive en Vigo/);
    assert.doesNotMatch(orgCtx, /Cómo se organiza|organizar mi trabajo|Trabajo, Casa/);

    const interviewSess = s.srv.sessions.open("full");
    interviewSess.interview = true;
    assert.deepEqual((await s.context(interviewSess.token, "Vigo")).json, { text: "" }, "la entrevista no recibe perfil ni recuerdos");

    const mk = loadOrCreateMobileKey(s.j.vault.root);
    const r = await s.call("POST", "/api/assistant/ask", { message: "¿dónde vivo?" }, mk);
    assert.equal(r.status, 200, r.text);
    assert.match(mobileContext, /Vive en Vigo/);
    assert.doesNotMatch(mobileContext, /Cómo se organiza|organizar mi trabajo|Trabajo, Casa/);
  } finally { await s.done(); }
});

test("organizadores: el de escritorio pasa el perfil en el encargo; el del móvil no", async () => {
  const s = await setup({ organize: true });
  try {
    await s.j.setProfile({ uses: "organizar mi trabajo", areas: ["Trabajo", "Casa"], doubts: "leave" });
    await s.j.capture("Una idea suelta");
    const mk = loadOrCreateMobileKey(s.j.vault.root);
    const cap = await s.call("POST", "/api/mobile/quick-capture", { text: "Llamar a Marta" }, mk, { "x-kioku-op": "0123456789" });
    assert.equal(cap.status, 200, cap.text);
    const org = await s.call("POST", "/api/assistant/organize", {});
    assert.equal(org.status, 200, org.text);
    assert.equal(org.json.organized, 2);
    const desk = s.calls.find((c) => c.origin === "organize" && c.role === "full");
    const mob = s.calls.find((c) => c.origin === "organize" && c.role === "mobile");
    assert.ok(desk && mob, `encargos: ${JSON.stringify(s.calls)}`);
    assert.match(desk.message, /Trabajo, Casa/);
    assert.match(desk.message, /organizar mi trabajo/);
    assert.match(desk.message, /déjala como está, sin convertirla, y dilo/);
    assert.doesNotMatch(mob.message, /Trabajo, Casa|organizar mi trabajo|déjala como está/);
  } finally { await s.done(); }
});

test("captura rápida: con captures off se guarda y no se encola; con auto o sin perfil se encola", async () => {
  const off = await setup();
  try {
    await off.j.setProfile({ captures: "off" });
    const r = await off.call("POST", "/api/capture/ask", { text: "Llamar a Marta" });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.queued, false);
    assert.ok(r.json.result?.path);
    assert.ok(off.j.vault.exists(r.json.result.path), "se guarda literal");
    assert.equal(off.calls.length, 0, "no pasa por Kio ni se encola");
  } finally { await off.done(); }

  for (const profile of [{ captures: "auto" } as const, undefined]) {
    const s = await setup();
    try {
      if (profile) await s.j.setProfile(profile);
      const r = await s.call("POST", "/api/capture/ask", { text: "Llamar a Marta" });
      assert.equal(r.status, 200, r.text);
      assert.equal(r.json.queued, true, profile ? "con auto se encola" : "sin perfil, como siempre");
      assert.ok(r.json.id);
    } finally { await s.done(); }
  }
});
