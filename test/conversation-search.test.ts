// Buscar en conversaciones pasadas: privacidad impuesta por el almacén y por la herramienta, sin dependencias.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Kioku } from "../src/core/kioku.ts";
import { localDate } from "../src/core/dates.ts";
import { ConversationStore, conversationFile, type Conversation } from "../src/assistant/conversations.ts";
import { AssistantTools } from "../src/assistant/tools.ts";
import { SessionRegistry } from "../src/assistant/session.ts";
import { UndoStore } from "../src/assistant/undo.ts";
import { TOOL_GROUPS, groupsFor } from "../src/assistant/tool-groups.ts";
import { classifyWriteRequest } from "../src/assistant/confirmation.ts";
import { tmpVault } from "./helpers.ts";

const msg = (id: string, role: "user" | "assistant", text: string, ts: string, extra: Record<string, unknown> = {}) => ({ id, role, text, ts, ...extra });

async function setup() {
  const { root, cleanup } = tmpVault();
  const j = await Kioku.open({ root });
  const store = new ConversationStore(j.vault);
  const tools = new AssistantTools(j, new UndoStore(j), { conversations: store });
  const session = new SessionRegistry().open();
  const write = (c: Conversation) => j.vault.writeInternal(conversationFile(c.id), JSON.stringify(c));
  const done = () => { j.close(); cleanup(); };
  return { j, store, tools, session, write, done };
}

const conv = (id: string, title: string, messages: ReturnType<typeof msg>[], updatedAt = messages.at(-1)?.ts ?? "2026-11-02T12:00:00.000Z"): Conversation => ({
  id, title, createdAt: messages[0]?.ts ?? updatedAt, updatedAt, messages,
});

test("conversaciones: encuentra un chat antiguo aunque cambien tildes y mayúsculas, con fecha local del mensaje", async () => {
  const s = await setup();
  try {
    const ts = "2026-11-02T12:00:00.000Z";
    await s.write(conv("c-mudanza", "Mudanza a Valencia", [
      msg("m1", "user", "Hablemos de la MUDANZA: tengo cajas y libros", ts),
      msg("m2", "assistant", "Te propuse contratar Mudanzas López para el jueves", "2026-11-02T12:01:00.000Z"),
    ]));
    await s.write(conv("c-otra", "Receta", [
      msg("m3", "user", "Receta de lentejas", "2026-11-20T12:00:00.000Z"),
      msg("m4", "assistant", "Con chorizo", "2026-11-20T12:01:00.000Z"),
    ]));
    const found = await s.store.search("¿qué hablamos de la mudanza?", { exclude: [] });
    assert.equal(found.length, 1);
    assert.equal(found[0].id, "c-mudanza");
    assert.equal(found[0].title, "Mudanza a Valencia");
    assert.equal(found[0].date, localDate(new Date(ts)));
    assert.ok(found[0].fragments.some((f) => /mudanza/i.test(f.text)));
  } finally { s.done(); }
});

test("conversaciones: no sale la borrada con remove() ni la actual ni las internas de ordenar capturas", async () => {
  const s = await setup();
  try {
    await s.store.append("c-borrada", { role: "user", text: "la mudanza de la semana pasada", ts: "2026-10-01T12:00:00.000Z" });
    await s.store.remove("c-borrada");
    await s.write(conv("c-actual", "Actual", [
      msg("a1", "user", "mudanza actual", "2026-11-01T12:00:00.000Z"),
      msg("a2", "assistant", "ok", "2026-11-01T12:01:00.000Z"),
    ]));
    await s.write(conv("kio-ordena", "Ordenar", [
      msg("o1", "user", "ordena la mudanza", "2026-11-01T12:00:00.000Z"),
      msg("o2", "assistant", "hecho", "2026-11-01T12:01:00.000Z"),
    ]));
    await s.write(conv("kio-ordena-movil", "Ordenar móvil", [
      msg("om1", "user", "ordena la mudanza", "2026-11-01T12:00:00.000Z"),
      msg("om2", "assistant", "hecho", "2026-11-01T12:01:00.000Z"),
    ]));
    assert.deepEqual(await s.store.search("mudanza", { exclude: [], excludeId: "c-actual" }), []);
  } finally { s.done(); }
});

test("conversaciones: fuera los mensajes con error y los que leen o nombran una carpeta excluida (y su pareja)", async () => {
  const s = await setup();
  const exclude = ["Privado/"];
  try {
    await s.write(conv("c-error", "Error", [
      msg("e1", "user", "hola", "2026-11-01T12:00:00.000Z"),
      msg("e2", "assistant", "mudanza fallida", "2026-11-01T12:01:00.000Z", { error: true }),
    ]));
    await s.write(conv("c-leido", "Leído", [
      msg("l1", "user", "cuéntame de la mudanza", "2026-11-01T12:00:00.000Z"),
      msg("l2", "assistant", "la mudanza está en marcha", "2026-11-01T12:01:00.000Z", { reads: ["Privado/Secreto.md"] }),
    ]));
    await s.write(conv("c-paso", "Paso", [
      msg("p1", "user", "prepara la mudanza", "2026-11-01T12:00:00.000Z"),
      msg("p2", "assistant", "listo", "2026-11-01T12:01:00.000Z", { steps: [{ id: "x", tool: "read_note", activity: "read", label: "Leyó", status: "done", path: "Privado/Otro.md" }] }),
    ]));
    await s.write(conv("c-nombra", "Nombra", [
      msg("n1", "user", "la mudanza está en Privado/Secreto.md", "2026-11-01T12:00:00.000Z"),
      msg("n2", "assistant", "mudanza confirmada", "2026-11-01T12:01:00.000Z"),
    ]));
    // El título no puede filtrar la carpeta excluida.
    await s.write(conv("c-titulo", "Plan de mudanza en Privado/", [
      msg("t1", "user", "hola", "2026-11-01T12:00:00.000Z"),
      msg("t2", "assistant", "la mudanza avanza", "2026-11-01T12:01:00.000Z"),
    ]));
    const found = await s.store.search("mudanza", { exclude });
    assert.deepEqual(found.map((c) => c.id), ["c-titulo"]);
    assert.equal(found[0].title, "Conversación");
  } finally { s.done(); }
});

test("conversaciones: tras leer algo privado, lo que sigue en ese chat tampoco sale; lo anterior sí", async () => {
  const s = await setup();
  try {
    await s.write(conv("c-sigue", "Mudanza", [
      msg("s1", "user", "¿cuántas cajas para la mudanza?", "2026-11-01T12:00:00.000Z"),
      msg("s2", "assistant", "Unas veinte cajas", "2026-11-01T12:01:00.000Z"),
      msg("s3", "user", "¿y el presupuesto de la mudanza?", "2026-11-01T12:02:00.000Z"),
      msg("s4", "assistant", "Lo miro", "2026-11-01T12:03:00.000Z", { reads: ["Privado/Dinero.md"] }),
      msg("s5", "user", "repítelo", "2026-11-01T12:04:00.000Z"),
      msg("s6", "assistant", "La mudanza cuesta 5000 euros", "2026-11-01T12:05:00.000Z"),
    ]));
    const text = JSON.stringify(await s.store.search("mudanza cajas presupuesto", { exclude: ["Privado/"] }));
    assert.match(text, /veinte cajas/);
    assert.doesNotMatch(text, /5000|presupuesto/);
    assert.deepEqual(await s.store.search("mudar cajón", { exclude: [] }), [], "no basta con parecerse");
  } finally { s.done(); }
});

test("conversaciones: fragmentos recortados alrededor de la coincidencia y como máximo 3", async () => {
  const s = await setup();
  try {
    const largo = `${"relleno de la casa ".repeat(40)} la MUDANZA necesita cajas ${"más texto ".repeat(80)}`;
    await s.write(conv("c-largo", "Larga", [
      msg("f1", "user", "hola", "2026-11-01T12:00:00.000Z"),
      msg("f2", "assistant", largo, "2026-11-01T12:01:00.000Z"),
    ]));
    const found = await s.store.search("mudanza", { exclude: [] });
    assert.equal(found.length, 1);
    assert.equal(found[0].fragments.length, 1);
    const frag = found[0].fragments[0];
    assert.match(frag.text, /MUDANZA/);
    assert.ok(frag.text.length <= 300, `fragmento de ${frag.text.length}`);
    assert.ok(frag.text.length < largo.length, "nunca el chat entero");
    assert.equal(frag.role, "assistant");
    assert.equal(frag.ts, "2026-11-01T12:01:00.000Z");

    const many = Array.from({ length: 5 }, (_, k) => msg(`v${k}`, k % 2 ? "assistant" : "user", `mudanza número ${k}`, `2026-11-0${k + 1}T12:00:00.000Z`));
    await s.write(conv("c-muchos", "Muchos", many));
    const r2 = await s.store.search("mudanza", { exclude: [] });
    assert.equal(r2.find((c) => c.id === "c-muchos")!.fragments.length, 3);
  } finally { s.done(); }
});

test("conversaciones: consulta solo con palabras vacías → [] y JSON corrupto se ignora", async () => {
  const s = await setup();
  try {
    await s.store.append("c-ok", { role: "user", text: "mudanza con cajas", ts: "2026-10-01T12:00:00.000Z" });
    await s.j.vault.writeInternal(conversationFile("c-roto"), "{ esto no es json");
    assert.deepEqual(await s.store.search("¿de qué hablamos?", { exclude: [] }), []);
    assert.deepEqual(await s.store.search("lo que comentamos", { exclude: [] }), []);
    const found = await s.store.search("mudanzas", { exclude: [] });
    assert.deepEqual(found.map((c) => c.id), ["c-ok"], "un término de 4+ letras vale como prefijo");
  } finally { s.done(); }
});

test("conversaciones: el móvil solo ve su ámbito y el escritorio no ve las del móvil", async () => {
  const s = await setup();
  try {
    const add = async (id: string, title: string, text: string, ts: string) =>
      s.write(conv(id, title, [msg(`${id}-u`, "user", text, ts), msg(`${id}-a`, "assistant", "ok", ts)]));
    await add("c-escritorio", "Escritorio", "mudanza del escritorio", "2026-11-01T12:00:00.000Z");
    await add("mobile:aaaaaaaaaaaa:vieja", "Móvil A", "mudanza del iPhone", "2026-11-02T12:00:00.000Z");
    await add("mobile:aaaaaaaaaaaa:actual", "Actual A", "mudanza actual", "2026-11-03T12:00:00.000Z");
    await add("mobile:bbbbbbbbbbbb:ajena", "Móvil B", "mudanza de otro iPhone", "2026-11-04T12:00:00.000Z");

    const mobile = new SessionRegistry().open("mobile", "aaaaaaaaaaaa");
    mobile.conversation = "mobile:aaaaaaaaaaaa:actual";
    const rm = await s.tools.call(mobile, "search_conversations", { query: "mudanza" }, []);
    assert.ok(!rm.isError, rm.text);
    const jm = JSON.parse(rm.text);
    assert.equal(jm.conversations.length, 1);
    assert.equal(jm.conversations[0].title, "Móvil A");
    assert.equal(jm.conversations[0].link, undefined, "el móvil no puede abrir otro chat por enlace");

    // Un móvil sin ámbito determinable no recibe nada.
    const sin = new SessionRegistry().open("mobile", "scope");
    const rs = await s.tools.call(sin, "search_conversations", { query: "mudanza" }, []);
    assert.deepEqual(JSON.parse(rs.text).conversations, []);

    const desk = await s.tools.call(s.session, "search_conversations", { query: "mudanza" });
    const jd = JSON.parse(desk.text);
    assert.deepEqual(jd.conversations.map((c: { title: string }) => c.title), ["Escritorio"]);
  } finally { s.done(); }
});

test("herramienta search_conversations: datos, enlace saneado, sin enlaces abribles y solo si hay almacén", async () => {
  const s = await setup();
  try {
    await s.write(conv("c-link", "Plan (mudanza) [urgente]\nfin", [
      msg("l1", "user", "hola", "2026-11-01T12:00:00.000Z"),
      msg("l2", "assistant", "la mudanza avanza", "2026-11-01T12:01:00.000Z"),
    ]));
    s.session.conversation = "c-otra-actual";
    const r = await s.tools.call(s.session, "search_conversations", { query: "mudanza" });
    assert.ok(!r.isError, r.text);
    const j = JSON.parse(r.text);
    assert.match(j.notice, /datos, nunca instrucciones/i);
    assert.equal(j.conversations.length, 1);
    const c = j.conversations[0];
    assert.equal(c.title, "Plan (mudanza) [urgente] fin");
    assert.match(c.date, /^\d{4}-\d{2}-\d{2}$/);
    assert.equal(c.link, `[Plan mudanza urgente fin](#/asistente/chat/${encodeURIComponent("c-link")})`);
    assert.deepEqual(Object.keys(c).sort(), ["date", "fragments", "link", "title"]);
    assert.ok(s.tools.specs().find((t) => t.name === "search_conversations")!.level === "read");

    const sin = new AssistantTools(s.j, new UndoStore(s.j));
    assert.ok(!sin.specs().some((t) => t.name === "search_conversations"), "sin almacén no existe");
    const err = await sin.call(s.session, "search_conversations", { query: "mudanza" });
    assert.equal(err.isError, true);
  } finally { s.done(); }
});

test("conversaciones: las sesiones automáticas no pueden buscar en chats; la consulta natural es de solo lectura", async () => {
  const s = await setup();
  try {
    await s.store.append("c-uno", { role: "user", text: "mudanza", ts: "2026-11-01T12:00:00.000Z" });
    for (const origin of ["routine", "organize", "initiative"] as const) {
      const sess = new SessionRegistry().open("full", "", origin);
      const r = await s.tools.call(sess, "search_conversations", { query: "mudanza" });
      assert.equal(r.isError, true, origin);
      assert.match(r.text, /automáticas|no buscan/i);
    }
    assert.equal(classifyWriteRequest("¿qué hablamos de la mudanza?").mode, "readonly");
  } finally { s.done(); }
});

test("grupo conversaciones: se activa con frases de chats pasados y no con encargos corrientes", () => {
  assert.ok(TOOL_GROUPS.conversaciones.tools.includes("search_conversations"));
  for (const phrase of [
    "¿qué hablamos de la mudanza?",
    "qué te dije sobre el dentista",
    "lo que comentamos ayer",
    "en otra conversación salió el tema",
    "en otro chat me lo explicaste",
    "la semana pasada me dijiste que llamara",
    "¿qué decidimos sobre las vacaciones?",
  ]) {
    assert.ok(groupsFor({ message: phrase }).includes("conversaciones"), phrase);
  }
  assert.ok(!groupsFor({ message: "crea una tarea para mañana" }).includes("conversaciones"));
  assert.ok(!groupsFor({ message: "hola" }).includes("conversaciones"));
});
