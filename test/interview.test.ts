import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Kioku } from "../src/core/kioku.ts";
import { startServer } from "../src/server/server.ts";
import { loadOrCreateMobileKey } from "../src/server/key.ts";
import { InterviewStore, interviewAnswer, interviewContext, interviewView, INTERVIEW_ROLE, QUESTIONS, TOPICS, INTERVIEW_FILE } from "../src/assistant/interview.ts";
import type { AssistantEngine } from "../src/assistant/engine.ts";
import { NativeEngine } from "../src/assistant/native-engine.ts";
import { SessionRegistry } from "../src/assistant/session.ts";
import { tmpVault } from "./helpers.ts";

type AskFn = Parameters<AssistantEngine["ask"]>[0];

async function setup(onAsk?: (i: AskFn, tool: (name: string, args?: unknown) => Promise<any>) => Promise<string>) {
  const { root, cleanup } = tmpVault();
  const web = mkdtempSync(path.join(tmpdir(), "kioku-web-"));
  writeFileSync(path.join(web, "index.html"), "<h1>hola</h1>");
  const j = await Kioku.open({ root });
  const engine: AssistantEngine | undefined = onAsk && {
    available: async () => ({ ok: true }),
    ask: async (i) => {
      const tool = async (name: string, args: unknown = {}) => {
        const r = await fetch(`${i.daemonUrl}/api/assistant/tools/call`, {
          method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${i.session.token}` }, body: JSON.stringify({ name, args }),
        });
        return r.json();
      };
      return { answer: await onAsk(i, tool) };
    },
  };
  const srv = await startServer(j, { port: 0, webDir: web, assistant: engine ? { engine } : undefined });
  const call = async (method: string, p: string, body?: unknown, headers: Record<string, string> = {}) => {
    const r = await fetch(srv.url + p, {
      method, headers: { "x-kioku-key": srv.key, ...(body === undefined ? {} : { "content-type": "application/json" }), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: r.status, json: await r.json().catch(() => null) as any };
  };
  const withToken = (token: string) => ({ authorization: `Bearer ${token}` });
  return { j, srv, root, call, withToken, done: async () => { await srv.close(); j.close(); cleanup(); } };
}

test("entrevista: citas literal y por palabras completas, áreas apoyadas en lo dicho, corregir y saltar", async () => {
  const { root, cleanup } = tmpVault();
  const j = await Kioku.open({ root });
  try {
    const store = new InterviewStore(j.vault);
    await store.start("c-1");
    await assert.rejects(() => store.note("uses", { value: "Organizarme", quote: "" }, ["Quiero Kioku para organizarme"]), /Eso no lo ha dicho el usuario/);
    await assert.rejects(() => store.note("uses", { value: "Organizarme", quote: "para estudiar" }, ["Quiero Kioku para organizarme"]), /Eso no lo ha dicho el usuario/);
    // «8» no encaja dentro de «18»
    await assert.rejects(() => store.note("maxTasks", { value: 3, quote: "8" }, ["Hoy tengo 18 cosas pendientes"]), /Eso no lo ha dicho el usuario/);
    assert.equal((await store.note("maxTasks", { value: 3, quote: "18" }, ["Hoy tengo 18 cosas pendientes"])).answers.maxTasks?.value, 3);
    // Un área inventada se rechaza; una que comparte las 4 primeras letras con lo dicho sí entra
    await assert.rejects(() => store.note("areas", { value: ["Trabajo", "Universidad"], quote: "Trabajo y casa" }, ["Trabajo y casa"]), /Universidad/);
    assert.deepEqual((await store.note("areas", { value: ["Trabajo", "Estudios"], quote: "Trabajo y casa, y estudio" }, ["Trabajo y casa, y estudio"])).answers.areas?.value, ["Trabajo", "Estudios"]);
    // Volver a anotar un tema lo corrige
    await store.note("uses", { value: "Organizar trabajo", quote: "para organizar trabajo" }, ["Lo quiero para organizar trabajo"]);
    const fixed = await store.note("uses", { value: "Organizar mi vida", quote: "mi vida" }, ["Lo quiero para organizar mi vida"]);
    assert.equal(fixed.answers.uses?.value, "Organizar mi vida");
    // Saltar conserva lo que ya hubiera en el perfil guardado
    await j.setProfile({ uses: "Lo guardado" });
    await store.note("uses", { skip: true, quote: "mi vida" }, ["Lo quiero para organizar mi vida"]);
    const view = interviewView((await store.read())!, await j.profile());
    assert.equal(view.draft.uses, "Lo guardado");
    assert.ok(!view.missing.includes("uses"));
    assert.equal(view.ready, false);
  } finally { j.close(); cleanup(); }
});

test("entrevista: sobrevive a un reinicio y el contexto pide preguntar, no suponer ni guardar", async () => {
  const { root, cleanup } = tmpVault();
  let j = await Kioku.open({ root });
  try {
    const store = new InterviewStore(j.vault);
    await store.start("c-reinicio");
    await store.note("uses", { value: "Organizar mi trabajo", quote: "organizar mi trabajo" }, ["Lo quiero para organizar mi trabajo"]);
    j.close();
    j = await Kioku.open({ root });
    const state = await new InterviewStore(j.vault).read();
    assert.equal(state?.conversation, "c-reinicio");
    assert.equal(state?.answers.uses?.value, "Organizar mi trabajo");
    assert.equal(await j.vault.readInternal("profile.json"), null);
    assert.equal(j.memory.list().total, 0);
    const ctx = interviewContext(state!);
    assert.ok(ctx.includes(QUESTIONS.areas), "indica la pregunta pendiente con sus palabras fijas");
    assert.match(ctx, /Organizar mi trabajo/);
    const complete = { ...state!, answers: Object.fromEntries(TOPICS.map((t) => [t, { skipped: true as const, quote: "x" }])) };
    assert.match(interviewContext(complete), /pulse Guardar. Todavía no se ha guardado nada/);
    // El hilo no depende del modelo
    assert.equal(interviewAnswer("Apuntado.", state!), `Apuntado.\n\n${QUESTIONS.areas}`);
    assert.equal(interviewAnswer("¿Y en qué días?", state!), "¿Y en qué días?", "si ya pregunta algo, no se añade otra");
    assert.equal(interviewAnswer("", state!), QUESTIONS.areas);
    assert.match(interviewAnswer("Perfecto.", complete), /Guardar/);
  } finally { j.close(); cleanup(); }
});

test("entrevista: start crea y retoma sin duplicar, solo note_answer y nada guardado hasta Guardar", async () => {
  let names: string[] = [];
  const seen: { context?: string; writeMode?: string; internet?: boolean; interview?: boolean }[] = [];
  const s = await setup(async (i, tool) => {
    seen.push({ context: i.context, writeMode: i.session.writeMode, internet: i.session.internet, interview: i.session.interview });
    const list = await fetch(`${i.daemonUrl}/api/assistant/tools/list`, { headers: { authorization: `Bearer ${i.session.token}` } });
    names = ((await list.json()) as { name: string }[]).map((t) => t.name);
    for (const name of ["create_task", "remember"]) {
      const r = await tool(name, name === "create_task" ? { title: "No permitida" } : { text: "No permitido", section: "Sobre ti" });
      assert.equal(r.isError, true, `${name} se rechaza en la entrevista`);
    }
    const invented = await tool("note_answer", { uses: "Organizar", quote: "algo que no dijo" });
    assert.equal(invented.isError, true);
    assert.match(invented.text, /Eso no lo ha dicho el usuario/);
    const uses = await tool("note_answer", { uses: "Organizar mi trabajo", quote: "organizar trabajo de 8 a 3" });
    assert.ok(!uses.isError, uses.text);
    assert.ok(uses.text.includes(QUESTIONS.areas), "al apuntar, el modelo recibe la siguiente pregunta");
    const half = await tool("note_answer", { start: "08:00", end: "15:00", quote: "trabajo de 8 a 3" });
    assert.match(half.text, /necesita días/, "un horario a medias no se rellena solo");
    assert.equal((await tool("note_answer", { quote: "trabajo de 8 a 3" })).isError, true, "una llamada sin dato se rechaza");
    const schedule = await tool("note_answer", { days: [1, 2, 3, 4, 5], start: "08:00", end: "15:00", areas: ["Universidad"], quote: "trabajo de 8 a 3" });
    assert.match(schedule.text, /"rejected":\["areas/, "lo inventado se rechaza sin perder lo que sí dijo");
    assert.ok(!schedule.isError, schedule.text);
    return "Hecho";
  });
  try {
    const started = await s.call("POST", "/api/assistant/interview", { action: "start" });
    assert.equal(started.status, 200, JSON.stringify(started.json));
    const id = started.json.interview.conversation as string;
    assert.match(id, /^c-[0-9a-z]{26}$/);
    assert.equal(started.json.interview.ready, false);
    assert.deepEqual(started.json.interview.missing, [...TOPICS]);
    const again = await s.call("POST", "/api/assistant/interview", { action: "start" });
    assert.equal(again.json.interview.conversation, id, "start dos veces retoma sin duplicar");
    const conv = await s.call("GET", `/api/assistant/conversation?id=${encodeURIComponent(id)}`);
    assert.equal(conv.json.title, "Que Kio te conozca");
    assert.equal(conv.json.messages.length, 1);
    assert.match(conv.json.messages[0].text, /Kioku/);
    assert.match(conv.json.messages[0].text, /para qué vas a usar Kioku/i);
    assert.equal((await s.srv.companion.settings()).conversation, id, "queda como conversación activa");
    // Mensaje que fuera de la entrevista caería en modo borrador: aquí se apunta directo y sin tocar nada más
    const ask = await s.call("POST", "/api/assistant/ask", { message: "Lo quiero para organizar trabajo de 8 a 3", conversation: id });
    assert.equal(ask.status, 200, JSON.stringify(ask.json));
    assert.deepEqual(names, ["note_answer"]);
    assert.ok(ask.json.answer.includes(QUESTIONS.areas), "si el modelo no pregunta, la siguiente pregunta la pone el servidor");
    assert.equal(seen[0].interview, true);
    assert.equal(seen[0].writeMode, "direct");
    assert.equal(seen[0].internet, false);
    assert.match(seen[0].context ?? "", /entrevista/i);
    assert.deepEqual(await s.j.profile(), {});
    assert.equal(await s.j.vault.readInternal("profile.json"), null);
    assert.equal(s.j.memory.list().total, 0);
    assert.ok(await s.j.vault.readInternal(INTERVIEW_FILE), "la entrevista sigue abierta");
    const view = await s.call("GET", "/api/assistant/profile");
    assert.equal(view.status, 200);
    assert.equal(view.json.interview.conversation, id);
    assert.equal(view.json.interview.draft.uses, "Organizar mi trabajo");
    assert.deepEqual(view.json.interview.draft.schedule, { days: [1, 2, 3, 4, 5], start: "08:00", end: "15:00" });
    assert.ok(!view.json.interview.missing.includes("schedule"));
    // Si se borra el chat, empezar lo recrea y sigue por donde iba
    await s.j.vault.removeInternal(`conversations/${id}.json`);
    const reopened = await s.call("POST", "/api/assistant/interview", { action: "start" });
    assert.equal(reopened.json.interview.draft.uses, "Organizar mi trabajo");
    const fresh = await s.call("GET", `/api/assistant/conversation?id=${encodeURIComponent(id)}`);
    assert.ok(fresh.json.messages[0].text.includes(QUESTIONS.areas));
    // Fuera de la entrevista note_answer ni se lista ni se ejecuta
    const normal = s.srv.sessions.open("full");
    const list = await s.call("GET", "/api/assistant/tools/list", undefined, s.withToken(normal.token));
    assert.ok(!list.json.some((t: { name: string }) => t.name === "note_answer"));
    const outside = await s.call("POST", "/api/assistant/tools/call", { name: "note_answer", args: { uses: "x", quote: "x" } }, s.withToken(normal.token));
    assert.equal(outside.json.isError, true);
  } finally { await s.done(); }
});

test("entrevista: guardar valida todo antes de escribir, ignora repetidos y cierra", async () => {
  const s = await setup(async () => "ok");
  try {
    assert.equal((await s.call("POST", "/api/assistant/interview/save", { profile: {}, facts: [] })).status, 409, "save sin entrevista abierta");
    const started = await s.call("POST", "/api/assistant/interview", { action: "start" });
    const conv = started.json.interview.conversation as string;
    const badProfile = await s.call("POST", "/api/assistant/interview/save", { profile: { maxTasks: 0 }, facts: [] });
    assert.equal(badProfile.status, 400);
    assert.equal(await s.j.vault.readInternal("profile.json"), null);
    const badFacts = await s.call("POST", "/api/assistant/interview/save", { profile: { maxTasks: 3 }, facts: Array.from({ length: 11 }, (_, i) => `Dato ${i}`) });
    assert.equal(badFacts.status, 400);
    assert.equal(await s.j.vault.readInternal("profile.json"), null);
    assert.equal(s.j.memory.list().total, 0);
    assert.ok(await s.j.vault.readInternal(INTERVIEW_FILE), "sigue abierta tras un save inválido");
    // Un recuerdo que ya existía se ignora
    s.j.memory.remember({ text: "Es celíaco", section: "Sobre ti" });
    const events: string[] = [];
    s.j.bus.on("change", (e) => { if (e.kind.startsWith("assistant.")) events.push(String(e.kind)); });
    const saved = await s.call("POST", "/api/assistant/interview/save", {
      profile: { uses: "Organizar mi trabajo", maxTasks: 3 },
      facts: ["Es celíaco", "Vive en Vigo"],
    });
    assert.equal(saved.status, 200, JSON.stringify(saved.json));
    assert.deepEqual(await s.j.profile(), { uses: "Organizar mi trabajo", maxTasks: 3 });
    const mems = s.j.memory.list();
    assert.equal(mems.total, 2, "el recuerdo repetido se ignora");
    assert.ok(mems.items.some((m) => m.text === "Vive en Vigo" && m.section === "Sobre ti" && m.scope === "private"));
    assert.equal(await s.j.vault.readInternal(INTERVIEW_FILE), null, "se cierra la entrevista");
    assert.equal((await s.call("GET", "/api/assistant/profile")).json.interview, null);
    const convView = await s.call("GET", `/api/assistant/conversation?id=${encodeURIComponent(conv)}`);
    assert.ok(convView.json.messages.some((m: { role: string; text: string }) => m.role === "assistant" && /Lo que Kio sabe de ti/.test(m.text)));
    assert.ok(events.includes("assistant.memory"));
    assert.ok(events.includes("assistant.interview"));
  } finally { await s.done(); }
});

test("entrevista: el móvil no ve ni alcanza el perfil ni la entrevista (404)", async () => {
  const s = await setup();
  try {
    const mk = loadOrCreateMobileKey(s.root);
    const mobileKey = { "x-kioku-key": mk };
    for (const [m, p, b] of [
      ["GET", "/api/assistant/profile", undefined],
      ["POST", "/api/assistant/profile", { profile: {} }],
      ["POST", "/api/assistant/interview", { action: "start" }],
      ["POST", "/api/assistant/interview/save", { profile: {}, facts: [] }],
    ] as const) {
      assert.equal((await s.call(m, p, b, mobileKey)).status, 404, `${m} ${p}`);
    }
    const mobSess = s.srv.sessions.open("mobile", "scope");
    const list = await s.call("GET", "/api/assistant/tools/list", undefined, s.withToken(mobSess.token));
    assert.ok(!list.json.some((t: { name: string }) => t.name === "note_answer"));
  } finally { await s.done(); }
});

test("entrevista: start sin asistente configurado → 503", async () => {
  const s = await setup();
  try {
    assert.equal((await s.call("POST", "/api/assistant/interview", { action: "start" })).status, 503);
  } finally { await s.done(); }
});

test("entrevista en el motor nativo: instrucciones cortas, sin memoria ni espacio, y sin razonar", async () => {
  const { root, cleanup } = tmpVault();
  const bodies: any[] = [];
  const engine = new NativeEngine({
    homeDir: root, userHome: root, env: {},
    fetchFn: (async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url);
      if (u.endsWith("/api/chat")) {
        bodies.push(JSON.parse(String(init?.body)));
        return new Response(JSON.stringify({ message: { role: "assistant", content: "He guardado tu respuesta." }, done: true }) + "\n");
      }
      if (u.endsWith("/tools/list")) return Response.json([{ name: "note_answer", level: "auto", description: "", inputSchema: {} }]);
      throw new Error(`petición inesperada: ${u}`);
    }) as typeof fetch,
  });
  const j = await Kioku.open({ root });
  try {
    await j.vault.writeInternal("assistant.json", JSON.stringify({ engine: "native", model: { provider: "ollama", default: "m", base_url: "http://localhost:11434/v1" } }));
    const session = { ...new SessionRegistry().open("full"), interview: true };
    const r = await engine.ask({ message: "hola", conversation: "c-x", session, daemonUrl: "http://127.0.0.1:1", context: "[Entrevista]" });
    assert.equal(r.answer, "He guardado tu respuesta.");
    assert.equal(bodies.length, 1, "sin avisos automáticos ni vueltas de más");
    assert.equal(bodies[0].think, false);
    assert.equal(bodies[0].messages[0].content, INTERVIEW_ROLE);
    assert.doesNotMatch(JSON.stringify(bodies[0].messages), /Lo que sabes del usuario|remember/);
  } finally { j.close(); cleanup(); }
});

test("entrevista: los datos personales se suman, «nada más» no los borra y contarlos antes no quita la última pregunta", async () => {
  const { root, cleanup } = tmpVault();
  const j = await Kioku.open({ root });
  try {
    const store = new InterviewStore(j.vault);
    await store.start("c-x");
    const said = ["soy celíaco", "los miércoles tengo guardia", "paso", "nada más"];
    await store.note("extra", { value: ["Es celíaco"], quote: "soy celíaco" }, said);
    for (const t of TOPICS) if (t !== "extra") await store.note(t, { skip: true, quote: "paso" }, said);
    let view = interviewView((await store.read())!, {});
    assert.deepEqual(view.missing, ["extra"], "la última pregunta sigue pendiente, también tras releer el fichero");
    assert.deepEqual(view.facts, ["Es celíaco"]);
    view = interviewView(await store.note("extra", { value: ["Los miércoles tiene guardia", "Es celíaco"], quote: "los miércoles tengo guardia" }, said), {});
    assert.deepEqual(view.facts, ["Es celíaco", "Los miércoles tiene guardia"]);
    assert.equal(view.ready, true);
    view = interviewView(await store.note("extra", { skip: true, quote: "nada más" }, said), {});
    assert.deepEqual(view.facts, ["Es celíaco", "Los miércoles tiene guardia"]);
    assert.equal(view.ready, true);
  } finally { j.close(); cleanup(); }
});
