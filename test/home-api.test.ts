import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Kioku } from "../src/core/kioku.ts";
import { addDays } from "../src/core/dates.ts";
import { startServer } from "../src/server/server.ts";
import { loadOrCreateMobileKey } from "../src/server/key.ts";
import { ExternalCalendars, type CalendarFetchPage } from "../src/server/external-calendars.ts";
import { tmpVault } from "./helpers.ts";

const KEY = "c".repeat(64);
const FM = (extra: string) => `---\nid: 01HX${Math.random().toString(36).slice(2, 8).toUpperCase().padEnd(22, "0")}\ncreated: 2026-10-27T00:00:00.000Z\n${extra}---\n`;
const BLOCK = (title: string, start: string, end: string, rel = "", extra = "") =>
  FM(`type: block\ntitle: ${title}\nkind: block\nstart: ${start}\nend: ${end}\n${rel}${extra}`) + "\n";
const DB_HABITS = (title: string, folder: string) =>
  FM(`type: database\ntitle: ${title}\nsource:\n  folder: "${folder}"\nproperties:\n  Hechos:\n    type: multi\nviews:\n  - name: "Semana"\n    kind: habits\n    columns: []\n    filter: []\n    sort: []\n    group: null\n    track: "Hechos"\n`) + "\n";
const DB_TABLE = (title: string, folder: string, extra = "") =>
  FM(`type: database\ntitle: ${title}\n${extra}source:\n  folder: "${folder}"\nproperties: {}\nviews:\n  - name: "Tabla"\n    kind: table\n    columns: ["title"]\n    filter: []\n    sort: []\n    group: null\n`) + "\n";

const ICS = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//Kioku test//ES\r\nX-WR-CALNAME:Externo\r\nBEGIN:VEVENT\r\nUID:e1\r\nSUMMARY:EVENTOEXTERNO\r\nDTSTART;VALUE=DATE:20260303\r\nDTEND;VALUE=DATE:20260304\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n";

async function setup(opts: { seed?: Record<string, string>; exclude?: string[]; now?: string; mtimes?: Record<string, number>; external?: boolean } = {}) {
  const { root, cleanup } = tmpVault(opts.seed ?? {});
  for (const [rel, ms] of Object.entries(opts.mtimes ?? {})) utimesSync(path.join(root, rel), new Date(ms), new Date(ms));
  const web = mkdtempSync(path.join(tmpdir(), "kioku-web-"));
  writeFileSync(path.join(web, "index.html"), "<h1>hola</h1>");
  mkdirSync(path.join(root, ".kioku"), { recursive: true });
  writeFileSync(path.join(root, ".kioku", "mobile.json"), JSON.stringify({ exclude: opts.exclude ?? [] }));
  const now = () => new Date(opts.now ?? "2026-10-28T10:20:00");
  let storeDir: string | undefined;
  let external: ExternalCalendars | undefined;
  if (opts.external) {
    storeDir = mkdtempSync(path.join(tmpdir(), "kioku-extcal-"));
    const fetchPage: CalendarFetchPage = async () => ({ status: 200, headers: { "content-type": "text/calendar; charset=utf-8" }, body: Buffer.from(ICS) });
    external = new ExternalCalendars({ storeDir, fetchPage, now, refreshMs: 60_000, retryBaseMs: 1_000, retryMaxMs: 5_000, schedulerIntervalMs: 60_000 });
  }
  const j = await Kioku.open({ root, now });
  const srv = await startServer(j, { port: 0, webDir: web, key: KEY, ...(external ? { externalCalendars: external } : {}) });
  const mk = loadOrCreateMobileKey(root);
  const call = async (method: string, p: string, body?: unknown, key: string | null = KEY) => {
    const r = await fetch(srv.url + p, {
      method,
      headers: { ...(key ? { "x-kioku-key": key } : {}), ...(body === undefined ? {} : { "content-type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await r.text();
    return { status: r.status, text, json: (() => { try { return JSON.parse(text); } catch { return null; } })() as any };
  };
  const mobile = (method: string, p: string, body?: unknown) => call(method, p, body, mk);
  return {
    j, root, call, mobile, srv, mk,
    done: async () => {
      await srv.close(); j.close(); cleanup(); rmSync(web, { recursive: true, force: true });
      if (storeDir) rmSync(storeDir, { recursive: true, force: true });
    },
  };
}

test("home: sin home=1 no hay campo y con home=1 trae el contrato completo", async () => {
  const BASE = Date.now() + 10_000_000;
  const seed = {
    "Calendario/uno.md": BLOCK("Uno", "2026-10-28T09:00", "2026-10-28T10:00"),
    "Calendario/ultimo.md": BLOCK("Último incluido", "2026-11-04T09:00", "2026-11-04T10:00"),
    "Calendario/fuera.md": BLOCK("Fuera", "2026-11-05T09:00", "2026-11-05T10:00", "", "pinned: true\n"),
    "Notas/Alfa.md": FM("type: note\ntitle: Alfa\npinned: true\nicon: \"📌\"\n") + "x\n",
    "Notas/Beta.md": FM("type: note\ntitle: Beta\npinned: true\n") + "x\n",
    "Notas/Gamma.md": FM("type: note\ntitle: Gamma\npinned: true\n") + "x\n",
    "Notas/Ultima.md": FM("type: note\ntitle: Última\n") + "x\n",
    "Tareas/Fijada.md": FM("type: task\ntitle: Tarea fijada\nstatus: done\npinned: true\n") + "x\n",
    "Bandeja/Fijada.md": FM("type: capture\ntitle: Captura fijada\npinned: true\n") + "x\n",
    "Tareas/Todo con fecha.md": FM("type: task\ntitle: Todo con fecha\nstatus: todo\ndue: 2026-10-30\n") + "x\n",
    "Tareas/Doing.md": FM("type: task\ntitle: Doing\nstatus: doing\n") + "x\n",
    "Tareas/Hecha.md": FM("type: task\ntitle: Hecha\nstatus: done\ndue: 2026-10-28\n") + "x\n",
    "Tareas/Descartada.md": FM("type: task\ntitle: Descartada\nstatus: dropped\n") + "x\n",
    "Proyectos/Activo.md": FM("type: project\ntitle: Proyecto activo\nstatus: active\npinned: true\n") + "x\n",
    "Proyectos/Pausado.md": FM("type: project\ntitle: Pausado\nstatus: paused\n") + "x\n",
    "Proyectos/Hecho.md": FM("type: project\ntitle: Terminado\nstatus: done\n") + "x\n",
    "Proyectos/Sin estado.md": FM("type: project\ntitle: Sin estado\n") + "x\n",
    "Bases/Habitos.md": DB_HABITS("Hábitos", "Hábitos/"),
    "Hábitos/Leer.md": FM("type: note\ntitle: Leer\nHechos:\n  - \"2026-10-28\"\n  - \"2026-10-27\"\n") + "x\n",
    "Hábitos/Correr.md": FM("type: note\ntitle: Correr\nHechos:\n  - \"2026-10-27\"\n") + "x\n",
    "Bases/Libros.md": DB_TABLE("Libros", "Libros/", "pinned: true\n"),
    "Libros/Fila.md": FM("type: note\ntitle: Fila de base\n") + "x\n",
    "Kio/Diario/2026-10-28.md": FM("type: note\ntitle: Diario de Kio\n") + "x\n",
  };
  const t = await setup({ seed, mtimes: { "Notas/Ultima.md": BASE + 500, "Libros/Fila.md": BASE + 900, "Kio/Diario/2026-10-28.md": BASE + 1000 } });
  try {
    const plain = await t.call("GET", "/api/today");
    assert.equal(plain.status, 200, plain.text);
    assert.equal("home" in plain.json, false);
    const mplain = await t.mobile("GET", "/api/today");
    assert.equal(mplain.status, 200, mplain.text);
    assert.equal("home" in mplain.json, false);

    const res = await t.call("GET", "/api/today?home=1");
    assert.equal(res.status, 200, res.text);
    const h = res.json.home;
    assert.equal(res.json.date, "2026-10-28");

    const cal = await t.call("GET", "/api/calendar?from=2026-10-28&to=2026-11-04");
    assert.deepEqual(h.agenda, cal.json.items);
    assert.deepEqual(h.agenda.map((i: { title: string }) => i.title), ["Uno", "Último incluido"]);

    assert.deepEqual(h.pins, [
      { path: "Notas/Alfa.md", title: "Alfa", type: "note", icon: "📌" },
      { path: "Notas/Beta.md", title: "Beta", type: "note" },
      { path: "Notas/Gamma.md", title: "Gamma", type: "note" },
      { path: "Bases/Libros.md", title: "Libros", type: "database" },
      { path: "Proyectos/Activo.md", title: "Proyecto activo", type: "project" },
    ]);

    const tasks = [...h.tasks].sort((a: { path: string }, b: { path: string }) => a.path.localeCompare(b.path));
    assert.deepEqual(tasks, [
      { path: "Tareas/Doing.md", due: null },
      { path: "Tareas/Todo con fecha.md", due: "2026-10-30" },
    ]);

    assert.deepEqual(h.projects, { total: 4, active: 2, title: null });
    await t.j.setProps("Proyectos/Sin estado.md", { status: "paused" });
    const one = (await t.call("GET", "/api/today?home=1")).json.home;
    assert.deepEqual(one.projects, { total: 4, active: 1, title: "Proyecto activo" });

    assert.deepEqual(h.lastNote, { path: "Notas/Ultima.md", title: "Última" });
    assert.equal(h.bases, 2);
    assert.deepEqual(h.habits, { path: "Bases/Habitos.md", done: 1, total: 2 });
  } finally { await t.done(); }
});

test("home: bóveda vacía devuelve listas vacías, sin última nota y sin hábitos", async () => {
  const t = await setup({ seed: {} });
  try {
    for (const call of [() => t.call("GET", "/api/today?home=1"), () => t.mobile("GET", "/api/today?home=1")]) {
      const res = await call();
      assert.equal(res.status, 200, res.text);
      assert.deepEqual(res.json.home, {
        agenda: [], pins: [], tasks: [],
        projects: { total: 0, active: 0, title: null },
        lastNote: null, bases: 0, habits: null,
      });
    }
  } finally { await t.done(); }
});

test("home móvil: nada privado aparece ni cuenta (tareas/eventos ligados a proyectos, áreas o tareas privadas)", async () => {
  const BASE = Date.now() + 10_000_000;
  const seed = {
    "Notas/Publica fijada.md": FM("type: note\ntitle: Pública fijada\npinned: true\n") + "x\n",
    "Notas/Ultima publica.md": FM("type: note\ntitle: Última pública\n") + "x\n",
    "Proyectos/Publico.md": FM("type: project\ntitle: Proyecto público\nstatus: active\npinned: true\n") + "x\n",
    "Tareas/Publica.md": FM("type: task\ntitle: Tarea pública\nstatus: todo\ndue: 2026-10-28\n") + "x\n",
    "Tareas/DeProyectoPrivado.md": FM("type: task\ntitle: Tarea pública de proyecto privado\nstatus: todo\nproject: \"[[Privado/Secreto proyecto]]\"\n") + "x\n",
    "Tareas/DeAreaPrivada.md": FM("type: task\ntitle: Tarea pública de área privada\nstatus: todo\narea: \"[[Privado/Area secreta]]\"\n") + "x\n",
    "Calendario/Publico.md": BLOCK("Evento público", "2026-10-28T09:00", "2026-10-28T10:00"),
    "Calendario/DeProyectoPrivado.md": BLOCK("ZZPRIVADAZZ Evento proyecto", "2026-10-28T10:00", "2026-10-28T11:00", "project: \"[[Privado/Secreto proyecto]]\"\n"),
    "Calendario/DeAreaPrivada.md": BLOCK("ZZPRIVADAZZ Evento área", "2026-10-28T11:00", "2026-10-28T12:00", "area: \"[[Privado/Area secreta]]\"\n"),
    "Calendario/DeTareaPrivada.md": BLOCK("ZZPRIVADAZZ Evento tarea", "2026-10-28T12:00", "2026-10-28T13:00", "task: \"[[Privado/Tarea secreta]]\"\n"),
    "Privado/Evento secreto.md": BLOCK("ZZPRIVADAZZ Evento carpeta", "2026-10-28T13:00", "2026-10-28T14:00"),
    "Privado/Ultima secreta.md": FM("type: note\ntitle: ZZPRIVADAZZ Última\npinned: true\nicon: \"🔒\"\n") + "x\n",
    "Privado/Secreto proyecto.md": FM("type: project\ntitle: ZZPRIVADAZZ Proyecto\nstatus: active\npinned: true\n") + "x\n",
    "Privado/Proyecto pausado.md": FM("type: project\ntitle: ZZPRIVADAZZ Pausado\nstatus: paused\n") + "x\n",
    "Privado/Tarea secreta.md": FM("type: task\ntitle: ZZPRIVADAZZ Tarea\nstatus: todo\npinned: true\n") + "x\n",
    "Privado/Area secreta.md": FM("type: area\ntitle: ZZPRIVADAZZ Área\ncolor: \"#123456\"\n") + "x\n",
    "Privado/Base privada.md": DB_TABLE("ZZPRIVADAZZ Base", "BasePrivada/"),
    "A/Habitos secretos.md": DB_HABITS("ZZPRIVADAZZ Hábitos", "A/"),
    "A/Habito privado.md": FM("type: note\ntitle: ZZPRIVADAZZ Hábito\nHechos:\n  - \"2026-10-28\"\n") + "x\n",
    "Bases/Habitos.md": DB_HABITS("Hábitos", "Hábitos/"),
    "Bases/Libros.md": DB_TABLE("Libros", "Libros/"),
    "Libros/Fila.md": FM("type: note\ntitle: Fila pública\n") + "x\n",
    "Hábitos/Leer.md": FM("type: note\ntitle: Leer\nHechos:\n  - \"2026-10-28\"\n") + "x\n",
    "Hábitos/Correr.md": FM("type: note\ntitle: Correr\nHechos:\n  - \"2026-10-27\"\n") + "x\n",
    "Hábitos/Privado/Oculto.md": FM("type: note\ntitle: ZZPRIVADAZZ Oculto\nHechos:\n  - \"2026-10-28\"\n") + "x\n",
    "Kio/Diario/2026-10-28.md": FM("type: note\ntitle: Diario de Kio\n") + "x\n",
  };
  const t = await setup({
    seed, exclude: ["Privado/", "A/", "Hábitos/Privado/"],
    mtimes: {
      "Notas/Ultima publica.md": BASE + 500,
      "Libros/Fila.md": BASE + 700,
      "Kio/Diario/2026-10-28.md": BASE + 900,
      "Privado/Ultima secreta.md": BASE + 1000,
    },
  });
  try {
    const full = (await t.call("GET", "/api/today?home=1")).json.home;
    assert.equal(full.agenda.length, 5, "control: con rol completo se ven todos los eventos");
    assert.equal(full.lastNote.path, "Privado/Ultima secreta.md");
    assert.equal(full.bases, 4);
    assert.deepEqual(full.habits, { path: "A/Habitos secretos.md", done: 1, total: 1 });

    const res = await t.mobile("GET", "/api/today?home=1");
    assert.equal(res.status, 200, res.text);
    const h = res.json.home;

    assert.deepEqual(h.agenda.map((i: { title: string }) => i.title), ["Evento público"]);
    assert.deepEqual(h.pins, [
      { path: "Proyectos/Publico.md", title: "Proyecto público", type: "project" },
      { path: "Notas/Publica fijada.md", title: "Pública fijada", type: "note" },
    ]);
    assert.deepEqual(h.tasks, [{ path: "Tareas/Publica.md", due: "2026-10-28" }]);
    assert.deepEqual(h.projects, { total: 1, active: 1, title: "Proyecto público" });
    assert.deepEqual(h.lastNote, { path: "Notas/Ultima publica.md", title: "Última pública" });
    assert.equal(h.bases, 2);
    assert.deepEqual(h.habits, { path: "Bases/Habitos.md", done: 1, total: 2 });
    assert.doesNotMatch(res.text, /ZZPRIVADAZZ|Privado\//);

    const plain = await t.mobile("GET", "/api/today");
    assert.equal("home" in plain.json, false);
    assert.doesNotMatch(plain.text, /ZZPRIVADAZZ|Privado\//);
  } finally { await t.done(); }
});

test("home móvil: un calendario externo no permitido no sale en la agenda hasta activarlo", async () => {
  const t = await setup({ now: "2026-03-03T12:00:00", external: true, exclude: [] });
  try {
    const added = await t.call("POST", "/api/calendar/subscriptions", { url: "https://calendar.example.com/cal.ics" });
    assert.equal(added.status, 200, added.text);
    const id = added.json.id;
    const date = (await t.call("GET", "/api/today")).json.date;
    assert.equal(date, "2026-03-03");

    const full = (await t.call("GET", "/api/today?home=1")).json.home;
    assert.ok(full.agenda.some((i: { title: string }) => i.title === "EVENTOEXTERNO"), JSON.stringify(full.agenda));
    const hidden = (await t.mobile("GET", "/api/today?home=1")).json.home;
    assert.equal(hidden.agenda.some((i: { title: string }) => i.title === "EVENTOEXTERNO"), false);

    const upd = await t.call("POST", "/api/calendar/subscriptions/update", { id, mobile: true });
    assert.equal(upd.status, 200, upd.text);
    const shown = await t.mobile("GET", "/api/today?home=1");
    assert.equal(shown.status, 200, shown.text);
    assert.ok(shown.json.home.agenda.some((i: { title: string }) => i.title === "EVENTOEXTERNO"));
    const cal = await t.mobile("GET", `/api/calendar?from=${date}&to=${addDays(date, 7)}`);
    assert.deepEqual(shown.json.home.agenda, cal.json.items);
  } finally { await t.done(); }
});
