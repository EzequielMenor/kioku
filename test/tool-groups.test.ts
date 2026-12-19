// Kio solo recibe las herramientas que pide cada encargo (JARV-33): menos tokens por vuelta sin quedarse sin las que necesita.
import { test } from "node:test";
import assert from "node:assert/strict";
import { CORE_TOOLS, MORE_TOOLS, TOOL_GROUPS, groupsFor, toolsFor } from "../src/assistant/tool-groups.ts";

const all = [...new Set([...CORE_TOOLS, ...Object.values(TOOL_GROUPS).flatMap((g) => g.tools), "web_search", "read_web_page", "read_attachment"])];
const pick = (message: string, o: Partial<Parameters<typeof toolsFor>[1]> = {}) => new Set(toolsFor(all, { message, ...o }));

test("un saludo o una pregunta general solo lleva las herramientas básicas", () => {
  const t = pick("hola");
  assert.deepEqual([...t].sort(), [...CORE_TOOLS].sort());
  assert.ok(t.has(MORE_TOOLS), "siempre puede pedir más");
  assert.ok(pick("qué es la fotosíntesis").size === CORE_TOOLS.length);
});

test("cada encargo activa su grupo", () => {
  assert.ok(pick("hoy he hecho ejercicio").has("log_habit"));
  assert.ok(pick("he leído Juan 3").has("log_progress"));
  assert.ok(pick("apunta cita con el dentista el viernes a las 10").has("create_event"));
  assert.ok(pick("mueve la revisión del coche a las 12").has("update_event"));
  assert.ok(pick("recuérdame llamar a mamá el domingo").has("create_task"));
  assert.ok(pick("ya he comprado la sal").has("set_task_status"));
  assert.ok(pick("cada mañana a las 8 dame el resumen del día").has("create_routine"));
  assert.ok(pick("soy celíaco, hazme una cena").has("remember"));
  assert.ok(pick("ya no vivo con Marta").has("forget"));
  assert.ok(pick("renombra la nota Receta de la abuela a Arroz con leche").has("move_note"));
  assert.ok(pick("borra las notas de pruebas").has("delete_notes"));
  assert.ok(pick("apunta en el proyecto de la mudanza que hemos decidido contratar a Mudanzas López").has("add_decision"));
  assert.ok(pick("qué enlaces rotos hay en mis notas").has("find_broken_links"));
  assert.ok(pick("créame una base para gastos del mes").has("create_database"));
  assert.ok(!pick("hoy he hecho ejercicio").has("create_routine"), "no arrastra grupos ajenos");
});

test("el hilo cuenta: «márcala como hecha» tras hablar de tareas sigue teniendo las de tareas", () => {
  const t = pick("márcala como hecha", { history: ["qué tareas tengo pendientes", "cuál es la más urgente"] });
  assert.ok(t.has("set_task_status"));
});

test("la captura rápida abre los grupos de guardar; internet solo si está disponible y se pide", () => {
  const cap = pick("el lunes a las 9 cita con el fisio", { capture: true });
  for (const n of ["create_task", "create_event", "create_note", "log_habit", "log_progress", "remember"]) assert.ok(cap.has(n), n);
  assert.ok(!pick("hola").has("web_search"));
  assert.ok(pick("busca en internet el horario del museo").has("web_search"));
  assert.ok(pick("mira https://example.com y resúmelo").has("read_web_page"));
});

test("solo ofrece herramientas que existen en la sesión y los adjuntos traen su lector", () => {
  const few = toolsFor(["search", "read_note", "create_task"], { message: "recuérdame comprar pan" });
  assert.deepEqual([...few].sort(), ["create_task", "read_note", "search"]);
  assert.ok(pick("mira esto", { attachments: true }).has("read_attachment"));
});

test("more_tools: los grupos pedidos se suman; los desconocidos se ignoran", () => {
  assert.deepEqual(groupsFor({ message: "hola" }), []);
  const extra = toolsFor(all, { message: "hola", extra: ["bases", "inexistente"] });
  assert.ok(extra.includes("log_habit"));
});
