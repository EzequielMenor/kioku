import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { addDays, localDate } from "../src/core/dates.ts";
import { Kioku } from "../src/core/kioku.ts";
import { hasCaptureContent, parseCapture } from "../src/core/capture.ts";
import { startServer } from "../src/server/server.ts";
import { handleDemoApi, resetDemoState } from "../web/src/demo/engine.ts";
import type { CaptureResult, NoteInfo, ResumeCard, TaskRow } from "../web/src/types.ts";
import { tmpVault } from "./helpers.ts";

const TODAY = "2026-12-16";
const LONG_TASK = "Tarea con texto muy largo para comprobar el recorte silencioso de ochenta caracteres y su final";
const LONG_NOTE = "Nota con un título larguísimo que también supera los ochenta caracteres y no debe perder su final";
const LONG_DECISION = "Adoptar <b>Markdown</b> puro; no CRDT, con emoji 🚀 y un final que no puede desaparecer del acta";

function clock(start: string) {
  let t = new Date(start).getTime();
  return { now: () => new Date(t) };
}

test("captura: una tarea larga conserva su título, una idea o nota larga lo acorta y «!pasado manana» se entiende sin ñ", () => {
  const task = parseCapture(`t ${LONG_TASK} !mañana p1`, TODAY);
  assert.equal(task.title, LONG_TASK);
  assert.equal(task.text, LONG_TASK);
  assert.equal(task.due, "2026-12-17");
  assert.equal(task.priority, 1);
  for (const input of [`n ${LONG_NOTE}`, `Idea ${LONG_NOTE}`]) {
    const p = parseCapture(input, TODAY);
    assert.ok(p.title.length <= 80 && p.title.endsWith("…"), "título corto para listas");
    assert.ok(p.text.endsWith(LONG_NOTE), "el texto entero va al cuerpo");
  }
  assert.equal(parseCapture(`d ${LONG_DECISION}`, TODAY).text, LONG_DECISION);

  const due = (s: string) => { const p = parseCapture(`t Pagar luz ${s}`, TODAY); return [p.title, p.due, p.unparsed.length]; };
  assert.deepEqual(due("!pasado manana"), ["Pagar luz", "2026-12-18", 0]);
  assert.deepEqual(due("!pasado  manana"), ["Pagar luz", "2026-12-18", 0]);
  assert.deepEqual(due("!pasado mañana"), ["Pagar luz", "2026-12-18", 0]);
});

test("captura: un prefijo suelto no tiene contenido que guardar", () => {
  assert.equal(hasCaptureContent("t "), false);
  assert.equal(hasCaptureContent("d "), false);
  assert.equal(hasCaptureContent("n "), false);
  assert.equal(hasCaptureContent("   "), false);
  assert.equal(hasCaptureContent("t Llamar al banco"), true);
  assert.equal(hasCaptureContent("idea suelta"), true);
});

test("núcleo: capturar nunca pierde texto: tarea en el título; nota, idea y decisión en el cuerpo", async () => {
  const { root, cleanup } = tmpVault();
  try {
    const j = await Kioku.open({ root, now: clock("2026-12-16T09:00:00").now });
    const proj = await j.createProject("Proyecto captura");
    const task = await j.capture(`t ${LONG_TASK} !mañana p1 @[Proyecto captura]`);
    const taskNote = j.index.getNote(task.path)!;
    assert.equal(taskNote.title, LONG_TASK);
    assert.equal(taskNote.fm.title, LONG_TASK, "el frontmatter conserva el título entero");
    assert.ok(taskNote.path.split("/").pop()!.length <= 83, "solo el nombre del fichero se recorta");
    assert.equal(taskNote.fm.due, "2026-12-17");
    assert.equal(taskNote.fm.priority, 1);
    assert.equal(j.index.tasks({ projectPath: proj.path }).length, 1);
    assert.match(readFileSync(path.join(root, task.path), "utf8"), /title:/, "título largo se escribe como propiedad");

    const note = await j.capture(`n ${LONG_NOTE}`);
    const noteRow = j.index.getNote(note.path)!;
    assert.equal(noteRow.type, "note");
    assert.ok(noteRow.title.length <= 80);
    assert.ok(readFileSync(path.join(root, note.path), "utf8").includes(LONG_NOTE));
    assert.ok(noteRow.path.split("/").pop()!.length <= 83);

    const idea = await j.capture(LONG_DECISION);
    const ideaRow = j.index.getNote(idea.path)!;
    assert.equal(ideaRow.type, "capture");
    assert.ok(ideaRow.title.length <= 80);
    assert.ok(readFileSync(path.join(root, idea.path), "utf8").includes(LONG_DECISION));

    const decision = await j.capture(`d ${LONG_DECISION} @[Proyecto captura]`);
    assert.equal(decision.kind, "decision");
    assert.ok(j.resume(proj.path)!.decisions.some((d) => d.includes(LONG_DECISION)));
    j.close();
  } finally { cleanup(); }
});

test("núcleo: capturar para un proyecto usa la ruta explícita y resuelve al proyecto correcto", async () => {
  const { root, cleanup } = tmpVault();
  try {
    const j = await Kioku.open({ root, now: clock("2026-12-16T09:00:00").now });
    const bracket = await j.createProject("Caso [raro] 05");
    const original = await j.createProject("Proyecto otro 05");
    const duplicate = await j.createProject("Proyecto otro 05");
    assert.notEqual(original.path, duplicate.path, "el duplicado tiene su propia ruta");

    const r1 = await j.capture("t Revisar corchetes !mañana p1", { projectPath: bracket.path });
    const t1 = j.index.getNote(r1.path)!;
    assert.equal(t1.title, "Revisar corchetes");
    assert.equal(t1.fm.project, `[[${bracket.path.replace(/\.md$/i, "")}]]`);
    assert.equal(t1.fm.due, "2026-12-17");
    assert.equal(t1.fm.priority, 1);
    const card = j.resume(bracket.path)!;
    assert.deepEqual(card.open.map((t) => t.title), ["Revisar corchetes"]);

    const r2 = await j.capture(`t ${LONG_TASK}`, { projectPath: duplicate.path });
    const t2 = j.index.getNote(r2.path)!;
    assert.equal(t2.title, LONG_TASK);
    assert.equal(t2.fm.title, LONG_TASK);
    assert.equal(j.resume(duplicate.path)!.open.map((t) => t.title).includes(LONG_TASK), true);
    assert.equal(j.resume(original.path)!.open.length, 0, "el original no recibe la tarea del duplicado");

    await assert.rejects(j.capture("t Nada", { projectPath: "Proyectos/Nada.md" }), /proyecto/);
    await assert.rejects(j.capture("t Otra cosa", { projectPath: t1.path }), /proyecto/);

    await assert.rejects(j.capture("t "), /capturar/, "un prefijo vacío no crea una tarea basura");
    j.close();
  } finally { cleanup(); }
});

async function serverSetup() {
  const { root, cleanup } = tmpVault();
  const web = mkdtempSync(path.join(tmpdir(), "kioku-web-"));
  writeFileSync(path.join(web, "index.html"), "<h1>kioku</h1>");
  writeFileSync(path.join(web, "quick.html"), "<h1>quick</h1>");
  const j = await Kioku.open({ root, now: clock("2026-12-16T09:00:00").now });
  const srv = await startServer(j, { port: 0, webDir: web });
  const call = async (method: string, p: string, body?: unknown) => {
    const res = await fetch(srv.url + p, {
      method, headers: { "x-kioku-key": srv.key, ...(body === undefined ? {} : { "content-type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, json: await res.json().catch(() => null) as Record<string, unknown> };
  };
  return { j, call, done: async () => { await srv.close(); j.close(); cleanup(); } };
}

test("API: POST /api/capture acepta projectPath validado y guarda el título completo", async () => {
  const s = await serverSetup();
  try {
    const bracket = await s.j.createProject("Caso [raro] 05");
    const original = await s.j.createProject("Proyecto otro 05");
    const duplicate = await s.j.createProject("Proyecto otro 05");

    const r1 = await s.call("POST", "/api/capture", { text: "t Revisar corchetes !mañana p1", projectPath: bracket.path });
    assert.equal(r1.status, 200);
    const card = (await s.call("GET", `/api/project?path=${encodeURIComponent(bracket.path)}`)).json as unknown as ResumeCard;
    assert.deepEqual(card.open.map((t) => t.title), ["Revisar corchetes"]);
    const task = (await s.call("GET", "/api/note?path=" + encodeURIComponent(r1.json.path as string))).json as unknown as NoteInfo;
    assert.equal(task.note?.title, "Revisar corchetes");
    assert.equal(task.note?.fm.due, "2026-12-17");
    assert.equal(task.note?.fm.priority, 1);

    const r2 = await s.call("POST", "/api/capture", { text: `t ${LONG_TASK}`, projectPath: duplicate.path });
    assert.equal(r2.status, 200);
    const dupCard = (await s.call("GET", `/api/project?path=${encodeURIComponent(duplicate.path)}`)).json as unknown as ResumeCard;
    assert.deepEqual(dupCard.open.map((t) => t.title), [LONG_TASK]);
    const origCard = (await s.call("GET", `/api/project?path=${encodeURIComponent(original.path)}`)).json as unknown as ResumeCard;
    assert.equal(origCard.open.length, 0);
    const longNote = (await s.call("GET", "/api/note?path=" + encodeURIComponent(r2.json.path as string))).json as unknown as NoteInfo;
    assert.equal(longNote.note?.title, LONG_TASK);
    assert.equal(longNote.note?.fm.title, LONG_TASK);
    const tasks = (await s.call("GET", "/api/tasks")).json as unknown as TaskRow[];
    const made = tasks.find((t) => t.title === LONG_TASK)!;
    assert.equal(made.projectPath, duplicate.path);

    assert.equal((await s.call("POST", "/api/capture", { text: "t X", projectPath: "Proyectos/Nada.md" })).status, 400);
    assert.equal((await s.call("POST", "/api/capture", { text: "t X", projectPath: r1.json.path as string })).status, 400);
    assert.equal((await s.call("POST", "/api/capture", { text: "t ", projectPath: bracket.path })).status, 400);
  } finally { await s.done(); }
});

test("demo: /api/capture con projectPath enlaza por ruta y conserva títulos largos", async () => {
  resetDemoState();
  const bracket = await handleDemoApi<{ path: string }>("POST", "/api/project/create", { title: "Caso [raro] demo" });
  const original = await handleDemoApi<{ path: string }>("POST", "/api/project/create", { title: "Duplicado demo" });
  const duplicate = await handleDemoApi<{ path: string }>("POST", "/api/project/create", { title: "Duplicado demo" });
  assert.notEqual(original.path, duplicate.path);

  const r1 = await handleDemoApi<CaptureResult>("POST", "/api/capture", { text: "t Revisar corchetes !mañana p1", projectPath: bracket.path });
  assert.equal(r1.kind, "task");
  const card = await handleDemoApi<ResumeCard>("GET", `/api/project?path=${encodeURIComponent(bracket.path)}`);
  assert.deepEqual(card.open.map((t) => t.title), ["Revisar corchetes"]);
  const task = await handleDemoApi<NoteInfo>("GET", `/api/note?path=${encodeURIComponent(r1.path)}`);
  assert.equal(task.note?.title, "Revisar corchetes");
  assert.equal(task.note?.fm.due, addDays(localDate(new Date()), 1));
  assert.equal(task.note?.fm.priority, 1);

  await handleDemoApi<CaptureResult>("POST", "/api/capture", { text: `t ${LONG_TASK}`, projectPath: duplicate.path });
  const dupCard = await handleDemoApi<ResumeCard>("GET", `/api/project?path=${encodeURIComponent(duplicate.path)}`);
  assert.deepEqual(dupCard.open.map((t) => t.title), [LONG_TASK]);
  const origCard = await handleDemoApi<ResumeCard>("GET", `/api/project?path=${encodeURIComponent(original.path)}`);
  assert.equal(origCard.open.length, 0);

  await assert.rejects(handleDemoApi("POST", "/api/capture", { text: "t X", projectPath: "Proyectos/Nada.md" }), /proyecto/);
  await assert.rejects(handleDemoApi("POST", "/api/capture", { text: "t ", projectPath: bracket.path }), /capturar/);
});
