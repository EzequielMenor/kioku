import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Kioku } from "../src/core/kioku.ts";
import { parseBlockInfo } from "../src/core/calendar.ts";
import { expandOccurrences, parseRecurrence } from "../src/core/calendar-recurrence.ts";
import { parseQuickAdd } from "../src/core/quick-add.ts";
import { parseCapture } from "../src/core/capture.ts";
import { SessionRegistry } from "../src/assistant/session.ts";
import { AssistantTools } from "../src/assistant/tools.ts";
import { UndoStore } from "../src/assistant/undo.ts";
import { startServer } from "../src/server/server.ts";
import { loadOrCreateMobileKey } from "../src/server/key.ts";
import { tmpVault } from "./helpers.ts";

const KEY = "f".repeat(64);
const FM = (extra: string) => `---\ntype: block\nkind: event\n${extra}---\n`;

async function apiSetup(seed: Record<string, string> = {}, now = new Date("2026-02-10T09:00:00")) {
  const { root, cleanup } = tmpVault(seed);
  const web = mkdtempSync(path.join(tmpdir(), "kioku-web-"));
  writeFileSync(path.join(web, "index.html"), "<h1>hola</h1>");
  mkdirSync(path.join(root, ".kioku"), { recursive: true });
  writeFileSync(path.join(root, ".kioku", "mobile.json"), JSON.stringify({ exclude: ["Privado/"] }));
  const j = await Kioku.open({ root, now: () => now });
  const srv = await startServer(j, { port: 0, webDir: web, key: KEY });
  const mk = loadOrCreateMobileKey(root);
  const call = async (method: string, p: string, body?: unknown, key: string | null = KEY) => {
    const r = await fetch(srv.url + p, { method, headers: { ...(key ? { "x-kioku-key": key } : {}), ...(body === undefined ? {} : { "content-type": "application/json" }) }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, text: await r.text(), get json() { try { return JSON.parse(this.text); } catch { return null; } } };
  };
  const mobile = (method: string, p: string, body?: unknown) => call(method, p, body, mk);
  return { j, root, call, mobile, srv, now, done: async () => { await srv.close(); j.close(); cleanup(); } };
}

test("revisión 1: mover «Todas» desde una ocurrencia desplaza la serie entera y su regla, sin perder pasadas", async () => {
  const t = await apiSetup();
  try {
    const c = await t.call("POST", "/api/calendar/create", {
      id: "serie-mover-1", title: "Semanal", kind: "event", start: "2026-01-06T10:00", end: "2026-01-06T11:00", repeat: "FREQ=WEEKLY;BYDAY=TU;UNTIL=2026-04-30",
    });
    assert.equal(c.status, 200, c.text);
    const all = await t.call("GET", "/api/calendar?from=2026-01-01&to=2026-02-20");
    const target = all.json.items.find((i: { occurrence?: string }) => i.occurrence === "2026-02-10T10:00");
    assert.ok(target, "la quinta ocurrencia existe");
    const moved = await t.call("POST", "/api/calendar/move", {
      path: target.path, occurrence: target.occurrence, scope: "series",
      start: "2026-02-11T10:00", end: "2026-02-11T11:00", hash: target.hash,
    });
    assert.equal(moved.status, 200, moved.text);
    const note = (await t.j.readNote(c.json.path)).text;
    assert.match(note, /start: '?2026-01-07T10:00/, "el inicio de la serie se desplaza un día, no al de la ocurrencia");
    assert.match(note, /BYDAY=WE/, "BYDAY se desplaza con la serie");
    assert.match(note, /UNTIL=.*2026-05-01/, "UNTIL se desplaza un día");
    const after = await t.call("GET", "/api/calendar?from=2026-01-01&to=2026-02-20");
    const starts = after.json.items.map((i: { start: string }) => i.start);
    assert.equal(starts[0], "2026-01-07T10:00", "la primera ocurrencia pasada no desaparece");
    assert.ok(starts.includes("2026-01-14T10:00") && starts.includes("2026-02-11T10:00"));
    assert.equal(starts.includes("2026-01-06T10:00"), false, "el martes viejo ya no está");
    assert.ok(starts.every((s: string) => new Date(`${s}:00Z`).getUTCDay() === 3), "todas quedan en miércoles");
    // Lo que no se puede desplazar con exactitud (mensual día 30 retrocedido) se rechaza sin escribir.
    const monthly = await t.call("POST", "/api/calendar/create", { id: "mensual-mover-1", title: "Mensual", kind: "event", start: "2026-01-30T10:00", end: "2026-01-30T11:00", repeat: "FREQ=MONTHLY;BYMONTHDAY=30" });
    assert.equal(monthly.status, 200, monthly.text);
    const before = (await t.j.readNote(monthly.json.path)).text;
    const occ = (await t.call("GET", "/api/calendar?from=2026-02-28&to=2026-02-28")).json.items.find((i: { seriesPath?: string }) => i.seriesPath === monthly.json.path);
    const bad = await t.call("POST", "/api/calendar/move", { path: occ.path, occurrence: occ.occurrence, scope: "series", start: "2026-02-27T10:00", end: "2026-02-27T11:00", hash: occ.hash });
    assert.equal(bad.status, 400, bad.text);
    assert.match(bad.json.error, /desplaz|regla|exact/i);
    assert.equal((await t.j.readNote(monthly.json.path)).text, before, "el rechazo no escribe");
  } finally { await t.done(); }
});

test("revisión 1/Kio: update_event con scope series desde una ocurrencia desplaza inicio, regla y UNTIL", async (t) => {
  t.after(() => {});
  const { root, cleanup } = tmpVault();
  const j = await Kioku.open({ root, now: () => new Date("2026-02-10T09:00:00") });
  t.after(() => { j.close(); cleanup(); });
  const undo = new UndoStore(j);
  const tools = new AssistantTools(j, undo, { exclude: [] });
  const s = new SessionRegistry().open();
  const call = (name: string, args: unknown) => tools.call(s, name, args);
  await call("create_event", { title: "Semanal", start: "2026-01-06T10:00", end: "2026-01-06T11:00", repeat: "FREQ=WEEKLY;BYDAY=TU;UNTIL=2026-04-30" });
  const list = JSON.parse((await call("list_events", { from: "2026-02-10", to: "2026-02-10" })).text) as { path: string; occurrence: string; hash: string; start: string }[];
  const occ = list[0];
  const r = await call("update_event", { path: occ.path, hash: occ.hash, scope: "series", occurrence: occ.occurrence, start: "2026-02-11T10:00", end: "2026-02-11T11:00" });
  assert.ok(r.undoId, r.text);
  const after = JSON.parse((await call("list_events", { from: "2026-01-07", to: "2026-01-07" })).text) as { start: string }[];
  assert.equal(after[0]?.start, "2026-01-07T10:00");
  const updated = JSON.parse(await call("list_events", { from: "2026-02-11", to: "2026-02-11" }).then((x) => x.text)) as { repeat?: string }[];
  assert.match(updated[0]?.repeat ?? "", /BYDAY=WE/);
});

test("revisión 2: zona horaria, ida y vuelta con el proceso en America/New_York y la cita en Europe/Madrid", async () => {
  const old = process.env.TZ;
  try {
    process.env.TZ = "America/New_York";
    const t = await apiSetup({}, new Date("2026-03-10T09:00:00"));
    try {
      const c = await t.call("POST", "/api/calendar/create", { id: "zonada-0001", title: "Madrid", kind: "event", start: "2026-03-10T09:00", end: "2026-03-10T10:00", timezone: "Europe/Madrid" });
      assert.equal(c.status, 200, c.text);
      const day1 = await t.call("GET", "/api/calendar?from=2026-03-10&to=2026-03-10");
      const item = day1.json.items.find((i: { title: string }) => i.title === "Madrid");
      assert.equal(item.start, "2026-03-10T04:00", "se lee en hora del ordenador");
      assert.equal(item.end, "2026-03-10T05:00");
      // Mover con lo leído (un día después, misma hora local del ordenador) conserva las 09:00 de Madrid.
      const moved = await t.call("POST", "/api/calendar/move", { path: item.path, start: "2026-03-11T04:00", end: "2026-03-11T05:00", hash: item.hash });
      assert.equal(moved.status, 200, moved.text);
      assert.equal(moved.json.start, "2026-03-11T04:00");
      assert.match((await t.j.readNote(c.json.path)).text, /start: '?2026-03-11T09:00/);
      // Actualizar con lo leído (empezar a las 05:00 locales del ordenador = 10:00 Madrid).
      const updated = await t.call("POST", "/api/calendar/update", { path: moved.json.path, hash: moved.json.hash, start: "2026-03-11T05:00", end: "2026-03-11T06:00" });
      assert.equal(updated.status, 200, updated.text);
      assert.equal(updated.json.start, "2026-03-11T05:00");
      assert.match((await t.j.readNote(c.json.path)).text, /start: '?2026-03-11T10:00/);
      // Kio: list_events → update_event usa lo mismo que ha leído.
      const undo = new UndoStore(t.j);
      const tools = new AssistantTools(t.j, undo, { exclude: [] });
      const s = new SessionRegistry().open();
      const listed = JSON.parse((await tools.call(s, "list_events", { from: "2026-03-11", to: "2026-03-11" })).text) as { path: string; hash: string; start: string; end: string }[];
      const got = listed.find((x) => x.start === "2026-03-11T05:00")!;
      const out = await tools.call(s, "update_event", { path: got.path, hash: got.hash, start: "2026-03-12T04:00", end: "2026-03-12T05:00" });
      assert.ok(out.undoId, out.text);
      assert.match((await t.j.readNote(c.json.path)).text, /start: '?2026-03-12T09:00/);
      assert.equal(JSON.parse(out.text).start, "2026-03-12T04:00");
    } finally { await t.done(); }
  } finally { process.env.TZ = old; }
});

test("revisión 3: excepciones inválidas y claves extra se conservan al escribir otra", async () => {
  const note = FM(`title: Serie
start: 2026-03-03T10:00
end: 2026-03-03T11:00
repeat: FREQ=WEEKLY;BYDAY=TU
exceptions:
  - occurrence: 2026-03-10T10:00
    start: 2026-03-11T11:00
    end: 2026-03-11T12:00
    nota: conservar esto
    extra: {a: 1}
  - cualquier: cosa
  - texto suelto
`) + "\n";
  const t = await apiSetup({ "Calendario/conservar-1.md": note }, new Date("2026-03-03T09:00:00"));
  try {
    const occ = (await t.call("GET", "/api/calendar?from=2026-03-17&to=2026-03-17")).json.items[0];
    const moved = await t.call("POST", "/api/calendar/move", { path: occ.path, occurrence: occ.occurrence, scope: "occurrence", start: "2026-03-18T10:00", end: "2026-03-18T11:00", hash: occ.hash });
    assert.equal(moved.status, 200, moved.text);
    const text = (await t.j.readNote("Calendario/conservar-1.md")).text;
    assert.match(text, /nota: conservar esto/);
    assert.match(text, /extra:/);
    assert.match(text, /cualquier: cosa/);
    assert.match(text, /texto suelto/);
    assert.match(text, /2026-03-11T11:00/);
    const parsed = parseBlockInfo(t.j.index.getNote("Calendario/conservar-1.md")!.fm);
    assert.equal(parsed.exceptions.length, 2, "las dos excepciones válidas siguen viéndose");
  } finally { await t.done(); }
});

test("revisión 4: 29 de febrero se recorta al 28 en Kioku y se salta con la opción ICS", () => {
  const rule = parseRecurrence("FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=29");
  assert.equal(rule.ok, true);
  if (!rule.ok) return;
  const kioku = expandOccurrences({ start: "2024-02-29", end: "2024-03-01", allDay: true, rule: rule.rule, from: "2025-02-01", to: "2025-03-05" });
  assert.deepEqual(kioku.map((o) => o.start), ["2025-02-28"]);
  const ics = expandOccurrences({ start: "2024-02-29", end: "2024-03-01", allDay: true, rule: rule.rule, from: "2025-02-01", to: "2025-03-05", invalidDate: "skip" });
  assert.deepEqual(ics.map((o) => o.start), []);
  const leap = expandOccurrences({ start: "2024-02-29", end: "2024-03-01", allDay: true, rule: rule.rule, from: "2028-02-01", to: "2028-03-05" });
  assert.deepEqual(leap.map((o) => o.start), ["2028-02-29"]);
  const monthly = parseRecurrence("FREQ=MONTHLY;BYMONTHDAY=31");
  assert.equal(monthly.ok, true);
  if (monthly.ok) {
    assert.deepEqual(expandOccurrences({ start: "2025-01-31", end: "2025-02-01", allDay: true, rule: monthly.rule, from: "2025-02-01", to: "2025-02-28" }).map((o) => o.start), ["2025-02-28"]);
    assert.deepEqual(expandOccurrences({ start: "2025-01-31", end: "2025-02-01", allDay: true, rule: monthly.rule, from: "2025-02-01", to: "2025-02-28", invalidDate: "skip" }).map((o) => o.start), []);
  }
});

test("revisión 5: la ruta de una ocurrencia es válida para el iPhone, abre la nota y la papelera no borra la serie", async () => {
  const t = await apiSetup({
    "Calendario/serie-ios-01.md": FM("title: Serie iOS\nstart: 2026-03-03T10:00\nend: 2026-03-03T11:00\nrepeat: FREQ=WEEKLY;BYDAY=TU\n") + "\n",
  }, new Date("2026-03-03T09:00:00"));
  try {
    const occ = (await t.call("GET", "/api/calendar?from=2026-03-10&to=2026-03-10")).json.items[0];
    assert.equal(/[\u0000-\u001f]/.test(occ.path), false);
    assert.equal(occ.path.toLowerCase().endsWith(".md"), true, "KiokuEndpoint.isValidNotePath exige terminar en .md");
    assert.equal(occ.path.split("/").some((s: string) => !s || s.startsWith(".")), false);
    const note = await t.call("GET", `/api/note?path=${encodeURIComponent(occ.path)}`);
    assert.equal(note.status, 200, note.text);
    assert.equal(note.json.path, occ.path, "se explica bajo la ruta pedida para la réplica");
    assert.match(note.json.text, /Serie iOS/);
    assert.equal(note.json.hash, occ.hash);
    // La papelera móvil rechaza la ocurrencia con un 4xx claro, sin borrar la serie ni dejarlo reintentando (5xx).
    const del = await t.mobile("POST", "/api/mobile/operation", { opId: "0".repeat(32), kind: "delete", path: occ.path, baseHash: occ.hash });
    assert.equal(del.status >= 400 && del.status < 500, true, `${del.status} ${del.text}`);
    assert.equal(t.j.index.getNote("Calendario/serie-ios-01.md") !== null, true, "la serie sigue en la bóveda");
    assert.equal(t.j.calendar.range("2026-03-10", "2026-03-10").items.length, 1);
  } finally { await t.done(); }
});

test("revisión 8: captura rápida sin Kio no mutila «reunión cada»; las tres frases quedan literales", () => {
  const now = new Date("2026-10-28T10:20:00");
  const today = "2026-10-28";
  const phrase = "reunión cada martes a las 10";
  const quick = parseQuickAdd(phrase, now);
  if (quick.ok) {
    assert.notEqual(quick.title, "reunión cada", "no puede salir un evento suelto mutilado");
    assert.equal((quick as unknown as { repeat?: string }).repeat, "FREQ=WEEKLY;BYDAY=TU");
  } else {
    assert.match(quick.error, /repet|Kio|captur|literal/i);
  }
  for (const text of [phrase, "cumpleaños de Ana el 3 de mayo", "vacaciones del 1 al 7 de agosto"]) {
    const c = parseCapture(text, today, false, now);
    assert.equal(c.kind, "capture", `${text} se guarda literal`);
    assert.equal(c.title, text);
  }
});

test("revisión 9: reglas patológicas escritas a mano no bloquean la consulta de un mes", async () => {
  const seed = {
    "Calendario/diaria-millon.md": FM("title: Diaria millón\nstart: 1946-01-01T09:00\nend: 1946-01-01T10:00\nrepeat: FREQ=DAILY;COUNT=1000000\n") + "\n",
    "Calendario/mensual-millon.md": FM("title: Mensual millón\nstart: 1946-01-31T09:00\nend: 1946-01-31T10:00\nrepeat: FREQ=MONTHLY;BYMONTHDAY=31;COUNT=1000000\n") + "\n",
    "Calendario/anual-millon.md": FM("title: Anual millón\nstart: 1946-01-01T09:00\nend: 1946-01-01T10:00\nrepeat: FREQ=YEARLY;BYMONTH=1;BYMONTHDAY=1;COUNT=1000000\n") + "\n",
    "Calendario/intervalo-grande.md": FM("title: Intervalo grande\nstart: 1946-01-01T09:00\nend: 1946-01-01T10:00\nrepeat: FREQ=WEEKLY;INTERVAL=10000;BYDAY=TU\n") + "\n",
    "Calendario/antigua-diaria.md": FM("title: Antigua diaria\nstart: 1946-03-05T09:00\nend: 1946-03-05T10:00\nrepeat: FREQ=DAILY\n") + "\n",
    "Calendario/antigua-mensual.md": FM("title: Antigua mensual\nstart: 1946-03-31T09:00\nend: 1946-03-31T10:00\nrepeat: FREQ=MONTHLY;BYMONTHDAY=31\n") + "\n",
  };
  const t = await apiSetup(seed, new Date("2026-03-10T09:00:00"));
  try {
    t.j.calendar.range("2026-03-01", "2026-03-01");
    const cpu0 = process.cpuUsage();
    const t0 = performance.now();
    const r = t.j.calendar.range("2026-03-01", "2026-03-31");
    const wall = performance.now() - t0;
    const cpu = process.cpuUsage(cpu0);
    const cpuMs = (cpu.user + cpu.system) / 1000;
    assert.ok(r.items.length >= 60, `ocurrencias: ${r.items.length}`);
    assert.ok(cpuMs < 50, `CPU ${cpuMs.toFixed(1)} ms, pared ${wall.toFixed(1)} ms`);
  } finally { await t.done(); }
});

test("integración: una serie quincenal con varios días solo se desplaza si el resultado es exacto", async () => {
  const t = await apiSetup();
  try {
    const mk = (id: string, start: string, repeat: string) => t.call("POST", "/api/calendar/create", { id, title: id, kind: "event", start: `${start}T10:00`, end: `${start}T11:00`, repeat });
    const move = (c: { json: { path: string; hash: string } }, day: string) => t.call("POST", "/api/calendar/move", { path: c.json.path, scope: "series", start: `${day}T10:00`, end: `${day}T11:00`, hash: c.json.hash });
    // Lunes y domingo cada dos semanas: el domingo pasaría a un lunes de otra semana y la serie cambiaría de fechas.
    const mixed = await mk("serie-quincenal-1", "2026-01-05", "FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,SU");
    const before = (await t.j.readNote(mixed.json.path)).text;
    const denied = await move(mixed, "2026-01-06");
    assert.equal(denied.status, 400, denied.text);
    assert.equal((await t.j.readNote(mixed.json.path)).text, before);
    const single = await mk("serie-quincenal-2", "2026-01-06", "FREQ=WEEKLY;INTERVAL=2;BYDAY=TU");
    assert.equal((await move(single, "2026-01-07")).status, 200);
    assert.match((await t.j.readNote(single.json.path)).text, /BYDAY=WE/);
  } finally { await t.done(); }
});

test("integración: desplazar la serie desde una ocurrencia ya movida no descoloca los días de la regla", async () => {
  const t = await apiSetup();
  try {
    const c = await t.call("POST", "/api/calendar/create", { id: "serie-movida-1", title: "Semanal", kind: "event", start: "2026-01-06T10:00", end: "2026-01-06T11:00", repeat: "FREQ=WEEKLY;BYDAY=TU" });
    const one = await t.call("POST", "/api/calendar/move", { path: c.json.path, scope: "occurrence", occurrence: "2026-01-13T10:00", start: "2026-01-13T23:00", end: "2026-01-13T23:30", hash: c.json.hash });
    assert.equal(one.status, 200, one.text);
    // Dos horas más tarde: esa ocurrencia cruza la medianoche, pero la serie sigue siendo de los martes, a las 12.
    const all = await t.call("POST", "/api/calendar/move", { path: c.json.path, scope: "series", occurrence: "2026-01-13T10:00", start: "2026-01-14T01:00", end: "2026-01-14T01:30", hash: one.json.hash });
    assert.equal(all.status, 200, all.text);
    const text = (await t.j.readNote(c.json.path)).text;
    assert.match(text, /BYDAY=TU/);
    const list = await t.call("GET", "/api/calendar?from=2026-01-01&to=2026-01-25");
    assert.deepEqual(list.json.items.map((i: { start: string }) => i.start), ["2026-01-06T12:00", "2026-01-14T01:00", "2026-01-20T12:00"]);
  } finally { await t.done(); }
});

test("integración: cambiar zona y horario a la vez usa la hora escrita en la zona nueva, como al crear", async () => {
  const t = await apiSetup();
  try {
    const c = await t.call("POST", "/api/calendar/create", { id: "cita-zona-nueva", title: "Llamada", kind: "event", start: "2026-02-10T09:00", end: "2026-02-10T10:00", timezone: "Pacific/Auckland" });
    const u = await t.call("POST", "/api/calendar/update", { path: c.json.path, timezone: "Asia/Tokyo", start: "2026-02-10T10:00", end: "2026-02-10T11:00", hash: c.json.hash });
    assert.equal(u.status, 200, u.text);
    const text = (await t.j.readNote(c.json.path)).text;
    assert.match(text, /tz: '?"?Asia\/Tokyo/);
    assert.match(text, /start: '?"?2026-02-10T10:00/);
  } finally { await t.done(); }
});
