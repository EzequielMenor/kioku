// Calendarios externos de solo lectura por ICS (D-32, JARV-47): analizador, motor RRULE ampliado, red segura, almacén y API.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Kioku } from "../src/core/kioku.ts";
import { parseIcs, expandIcs, IcsError, MAX_ICS_BYTES } from "../src/core/ics.ts";
import { expandOccurrences, parseIcsRecurrence, wallInZone, wallToInstant } from "../src/core/calendar-recurrence.ts";
import { startServer } from "../src/server/server.ts";
import { ExternalCalendars, retryDelayMs, type CalendarFetchPage, type CalendarHttpResponse } from "../src/server/external-calendars.ts";
import { openGaps, freeMinutes } from "../web/src/calendar-model.ts";
import { AssistantTools } from "../src/assistant/tools.ts";
import { UndoStore } from "../src/assistant/undo.ts";
import { SessionRegistry } from "../src/assistant/session.ts";
import { DEFAULT_NOTIFY_CONFIG, dueNotifications } from "../src/core/notifications.ts";
import { loadOrCreateMobileKey } from "../src/server/key.ts";
import { tmpVault } from "./helpers.ts";

const KEY = "a".repeat(64);
const SECRET = "TOKENSECRETO-9f3a1c77";
const URL_ICS = `https://calendar.example.com/private/cal.ics?token=${SECRET}`;
const START = "2026-03-03T10:00:00Z";

function ics(...events: string[]): string {
  return `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//Kioku test//ES\r\nX-WR-CALNAME:Calendario de prueba\r\n${events.join("")}END:VCALENDAR\r\n`;
}
function event(lines: string[]): string {
  return `BEGIN:VEVENT\r\n${lines.join("\r\n")}\r\nEND:VEVENT\r\n`;
}
const EV = (extra: string[] = []) => event([
  "UID:evento-1", "SUMMARY:Reunión", "DTSTART;TZID=Europe/Madrid:20260303T100000", "DTEND;TZID=Europe/Madrid:20260303T110000", ...extra,
]);

/* ───────── analizador y recurrencia ───────── */

test("ICS: líneas plegadas, UTF-8 partido, escapes, zonas IANA/Windows/VTIMEZONE, UTC, flotante y todo el día", () => {
  const folded = Buffer.concat([
    Buffer.from("BEGIN:VCALENDAR\r\nVERSION:2.0\r\nX-WR-CALNAME:Calendario de prueba\r\nBEGIN:VEVENT\r\nUID:utf8\r\nSUMMARY:Caf"),
    Buffer.from("é", "utf8").subarray(0, 1),
    Buffer.from("\r\n "),
    Buffer.from("é", "utf8").subarray(1),
    Buffer.from(" y más\r\nDESCRIPTION:Línea 1\\nLínea\\, 2\\; fin\r\nDTSTART;VALUE=DATE:20260303\r\nDTEND;VALUE=DATE:20260305\r\nEND:VEVENT\r\n"),
    Buffer.from("BEGIN:VEVENT\r\nUID:utc\r\nSUMMARY:UTC\r\nDTSTART:20260303T100000Z\r\nDURATION:PT1H30M\r\nEND:VEVENT\r\n"),
    Buffer.from("BEGIN:VEVENT\r\nUID:flotante\r\nSUMMARY:Flotante\r\nDTSTART:20260303T090000\r\nEND:VEVENT\r\n"),
    Buffer.from("BEGIN:VEVENT\r\nUID:windows\r\nSUMMARY:Outlook\r\nDTSTART;TZID=Romance Standard Time:20260303T100000\r\nDTEND;TZID=Romance Standard Time:20260303T110000\r\nEND:VEVENT\r\n"),
    Buffer.from("BEGIN:VTIMEZONE\r\nTZID:Mi/Zona\r\nBEGIN:STANDARD\r\nDTSTART:19701025T030000\r\nTZOFFSETFROM:+0200\r\nTZOFFSETTO:+0100\r\nRRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU\r\nEND:STANDARD\r\nBEGIN:DAYLIGHT\r\nDTSTART:19700329T020000\r\nTZOFFSETFROM:+0100\r\nTZOFFSETTO:+0200\r\nRRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU\r\nEND:DAYLIGHT\r\nEND:VTIMEZONE\r\n"),
    Buffer.from("BEGIN:VEVENT\r\nUID:propia\r\nSUMMARY:Zona propia\r\nDTSTART;TZID=Mi/Zona:20260303T100000\r\nDTEND;TZID=Mi/Zona:20260303T110000\r\nEND:VEVENT\r\n"),
    Buffer.from("BEGIN:VEVENT\r\nUID:propia-verano\r\nSUMMARY:Zona propia verano\r\nDTSTART;TZID=Mi/Zona:20260715T100000\r\nDTEND;TZID=Mi/Zona:20260715T110000\r\nEND:VEVENT\r\n"),
    Buffer.from("END:VCALENDAR\r\n"),
  ]);
  const cal = parseIcs(folded);
  assert.equal(cal.name, "Calendario de prueba");
  const utf8 = cal.series.find((s) => s.uid === "utf8")!;
  assert.equal(utf8.title, "Café y más");
  assert.equal(utf8.description, "Línea 1\nLínea, 2; fin");
  assert.equal(utf8.allDay, true);
  assert.equal(utf8.start, "2026-03-03");
  assert.equal(utf8.end, "2026-03-05");
  const utc = cal.series.find((s) => s.uid === "utc")!;
  assert.deepEqual(utc.zone, { kind: "utc", id: "UTC" });
  assert.equal(utc.end, "2026-03-03T11:30");
  const float = cal.series.find((s) => s.uid === "flotante")!;
  assert.equal(float.zone, undefined);
  assert.equal(float.end, float.start, "sin DTEND ni DURATION: fin = inicio (RFC)");
  const windows = cal.series.find((s) => s.uid === "windows")!;
  assert.deepEqual(windows.zone, { kind: "iana", id: "Europe/Madrid" });
  const custom = cal.series.find((s) => s.uid === "propia")!;
  assert.deepEqual(custom.zone, { kind: "custom", id: "Mi/Zona" });
  const oldTz = process.env.TZ;
  try {
    process.env.TZ = "America/New_York";
    const occ = expandIcs(cal, "2026-03-03", "2026-03-05").occurrences;
    const allDay = occ.find((o) => o.uid === "utf8")!;
    assert.equal(allDay.all_day, true);
    assert.equal(allDay.start, "2026-03-03T00:00");
    assert.equal(allDay.end, "2026-03-05T00:00");
    const utcOcc = occ.find((o) => o.uid === "utc")!;
    assert.equal(utcOcc.start, "2026-03-03T05:00");
    assert.equal(utcOcc.end, "2026-03-03T06:30");
    // Marzo en Madrid ya es UTC+1; hora propia con VTIMEZONE coincide con Europa/Madrid.
    assert.equal(occ.find((o) => o.uid === "windows")!.start, "2026-03-03T04:00");
    assert.equal(occ.find((o) => o.uid === "propia")!.start, "2026-03-03T04:00");
    process.env.TZ = "UTC";
    assert.equal(expandIcs(cal, "2026-07-15", "2026-07-15").occurrences.find((o) => o.uid === "propia-verano")!.start, "2026-07-15T08:00", "VTIMEZONE propio aplica el horario de verano");
  } finally { process.env.TZ = oldTz; }
});

test("ICS: RRULE ampliado (2TU, -1FR, BYSETPOS, BYMONTHDAY negativo, BYYEARDAY), RDATE, EXDATE y 29 de febrero se salta", () => {
  const rule = (s: string) => { const r = parseIcsRecurrence(s); assert.equal(r.ok, true, s); return r.ok ? r.rule : null!; };
  const monthly = expandOccurrences({ start: "2026-03-10T10:00", end: "2026-03-10T11:00", allDay: false, rule: rule("FREQ=MONTHLY;BYDAY=2TU;COUNT=3"), from: "2026-03-01", to: "2026-06-30", invalidDate: "skip" }).map((o) => o.start.slice(0, 10));
  assert.deepEqual(monthly, ["2026-03-10", "2026-04-14", "2026-05-12"]);
  const lastFri = expandOccurrences({ start: "2026-01-30T09:00", end: "2026-01-30T10:00", allDay: false, rule: rule("FREQ=MONTHLY;BYDAY=-1FR;COUNT=2"), from: "2026-01-01", to: "2026-04-30", invalidDate: "skip" }).map((o) => o.start.slice(0, 10));
  assert.deepEqual(lastFri, ["2026-01-30", "2026-02-27"]);
  const lastWeekday = expandOccurrences({ start: "2026-01-30T09:00", end: "2026-01-30T10:00", allDay: false, rule: rule("FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1;COUNT=2"), from: "2026-01-01", to: "2026-04-30", invalidDate: "skip" }).map((o) => o.start.slice(0, 10));
  assert.deepEqual(lastWeekday, ["2026-01-30", "2026-02-27"]);
  const lastDay = expandOccurrences({ start: "2026-01-31T09:00", end: "2026-01-31T10:00", allDay: false, rule: rule("FREQ=MONTHLY;BYMONTHDAY=-1;COUNT=3"), from: "2026-02-01", to: "2026-04-30", invalidDate: "skip" }).map((o) => o.start.slice(0, 10));
  assert.deepEqual(lastDay, ["2026-02-28", "2026-03-31"]);
  const yearDay = expandOccurrences({ start: "2025-12-31T09:00", end: "2025-12-31T10:00", allDay: false, rule: rule("FREQ=YEARLY;BYYEARDAY=-1;COUNT=2"), from: "2025-12-01", to: "2026-12-31", invalidDate: "skip" }).map((o) => o.start.slice(0, 10));
  assert.deepEqual(yearDay, ["2025-12-31", "2026-12-31"]);
  const leap = expandOccurrences({ start: "2024-02-29", end: "2024-03-01", allDay: true, rule: rule("FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=29"), from: "2025-02-01", to: "2025-03-05", invalidDate: "skip" });
  assert.deepEqual(leap, []);

  const cal = parseIcs(ics(
    EV(["DTSTART;TZID=Europe/Madrid:20260303T100000", "DTEND;TZID=Europe/Madrid:20260303T110000", "RRULE:FREQ=WEEKLY;BYDAY=TU;COUNT=5", "EXDATE;TZID=Europe/Madrid:20260310T100000", "RDATE;TZID=Europe/Madrid:20260313T120000"]),
    event(["UID:evento-1", "RECURRENCE-ID;TZID=Europe/Madrid:20260317T100000", "SEQUENCE:2", "SUMMARY:Reunión movida", "DTSTART;TZID=Europe/Madrid:20260401T090000", "DTEND;TZID=Europe/Madrid:20260401T100000"]),
    event(["UID:evento-1", "RECURRENCE-ID;TZID=Europe/Madrid:20260317T100000", "SEQUENCE:1", "SUMMARY:Versión vieja", "DTSTART;TZID=Europe/Madrid:20260402T090000", "DTEND;TZID=Europe/Madrid:20260402T100000"]),
    event(["UID:evento-1", "RECURRENCE-ID;TZID=Europe/Madrid:20260324T100000", "STATUS:CANCELLED", "DTSTART;TZID=Europe/Madrid:20260324T100000", "DTEND;TZID=Europe/Madrid:20260324T110000"]),
  ));
  const oldTz = process.env.TZ;
  try {
    process.env.TZ = "UTC";
    const occ = expandIcs(cal, "2026-03-01", "2026-04-30").occurrences;
    assert.deepEqual(occ.map((o) => o.start), [
      "2026-03-03T09:00", "2026-03-13T11:00", "2026-03-31T08:00", "2026-04-01T07:00",
    ]);
    assert.equal(occ.find((o) => o.occurrence === "2026-03-17T10:00")!.title, "Reunión movida", "SEQUENCE mayor gana");
    assert.equal(occ.find((o) => o.occurrence === "2026-03-31T10:00")!.title, "Reunión");
    assert.equal(occ.some((o) => o.occurrence === "2026-03-24T10:00"), false, "STATUS:CANCELLED cancela solo esa ocurrencia");
    // La ocurrencia movida desde fuera del rango consultado aparece en su nueva fecha.
    const onlyApril = expandIcs(cal, "2026-04-01", "2026-04-01").occurrences;
    assert.equal(onlyApril.length, 1);
    assert.equal(onlyApril[0].occurrence, "2026-03-17T10:00");
    assert.equal(onlyApril[0].title, "Reunión movida");
  } finally { process.env.TZ = oldTz; }
});

test("ICS: regla no admitida muestra la primera cita con aviso; evento malo no tumba el calendario; válidos vacíos/truncados/HTML", () => {
  const cal = parseIcs(ics(
    event(["UID:malo", "SUMMARY:Mal", "DTSTART:no-es-fecha"]),
    EV(["RRULE:FREQ=YEARLY;BYWEEKNO=1;COUNT=3"]),
  ));
  assert.equal(cal.series.length, 1);
  const occ = expandIcs(cal, "2026-03-01", "2027-03-01").occurrences;
  assert.equal(occ.length, 1, "no inventa fechas: solo la primera cita");
  assert.ok(occ[0].repeatError);
  assert.throws(() => parseIcs("BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n"), (e: Error) => e instanceof IcsError && e.code === "empty");
  assert.throws(() => parseIcs("BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:x\r\nDTSTART:20260303T100000\r\n"), (e: Error) => e instanceof IcsError && e.code === "truncated");
  assert.throws(() => parseIcs("<!doctype html><html>no</html>"), (e: Error) => e instanceof IcsError && e.code === "not-ics");
  assert.throws(() => parseIcs(new Uint8Array(MAX_ICS_BYTES + 1)), (e: Error) => e instanceof IcsError && e.code === "too-large");
  const many = 50_001;
  const parts = ["BEGIN:VCALENDAR\r\n"];
  for (let i = 0; i < many; i++) parts.push(`BEGIN:VEVENT\r\nUID:e${i}\r\nDTSTART:20260303T100000\r\nEND:VEVENT\r\n`);
  parts.push("END:VCALENDAR\r\n");
  assert.throws(() => parseIcs(parts.join("")), (e: Error) => e instanceof IcsError && e.code === "too-many");
});

/* ───────── almacén, red y API ───────── */

function response(status: number, body = "", headers: Record<string, string> = {}): CalendarHttpResponse {
  return { status, headers, body: Buffer.from(body) };
}

async function setup(o: { fetch?: (url: URL, headers: Record<string, string>) => Promise<CalendarHttpResponse>; exclude?: string[]; external?: string } = {}) {
  const { root, cleanup } = tmpVault();
  const web = mkdtempSync(path.join(tmpdir(), "kioku-web-"));
  writeFileSync(path.join(web, "index.html"), "<h1>hola</h1>");
  mkdirSync(path.join(root, ".kioku"), { recursive: true });
  writeFileSync(path.join(root, ".kioku", "mobile.json"), JSON.stringify({ exclude: o.exclude ?? [] }));
  const storeDir = mkdtempSync(path.join(tmpdir(), "kioku-extcal-"));
  const calls: { url: string; headers: Record<string, string> }[] = [];
  const fetchPage: CalendarFetchPage = async (url, headers) => {
    calls.push({ url: url.href, headers: { ...headers } });
    if (o.fetch) return o.fetch(url, headers);
    return response(200, o.external ?? ics(EV()), { "content-type": "text/calendar; charset=utf-8", etag: '"e1"', "last-modified": "Mon, 02 Mar 2026 10:00:00 GMT" });
  };
  const now = () => new Date("2026-03-03T09:00:00Z");
  const external = new ExternalCalendars({ storeDir, fetchPage, now, refreshMs: 60_000, retryBaseMs: 1_000, retryMaxMs: 5_000, schedulerIntervalMs: 60_000 });
  const j = await Kioku.open({ root, now: () => new Date("2026-03-03T09:00:00Z") });
  const srv = await startServer(j, { port: 0, webDir: web, key: KEY, externalCalendars: external });
  const mk = loadOrCreateMobileKey(root);
  const call = async (method: string, p: string, body?: unknown, key: string | null = KEY) => {
    const r = await fetch(srv.url + p, { method, headers: { ...(key ? { "x-kioku-key": key } : {}), ...(body === undefined ? {} : { "content-type": "application/json" }) }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await r.text();
    return { status: r.status, text, json: (() => { try { return JSON.parse(text); } catch { return null; } })() as any };
  };
  const mobile = (method: string, p: string, body?: unknown) => call(method, p, body, mk);
  return {
    j, root, storeDir, external, calls, srv, call, mobile,
    done: async () => { await srv.close(); j.close(); cleanup(); },
  };
}

function allFiles(dir: string): string[] {
  return readdirSync(dir, { recursive: true, encoding: "utf8" }).filter((f) => existsSync(path.join(dir, f)) && statSync(path.join(dir, f)).isFile());
}

test("API externa: probar, alta, cache fuera de la bóveda con permisos 0600, sin filtraciones de la URL y quitar borra todo", async () => {
  const t = await setup();
  try {
    const testRes = await t.call("POST", "/api/calendar/subscriptions/test", { url: URL_ICS });
    assert.equal(testRes.status, 200, testRes.text);
    assert.equal(testRes.json.name, "Calendario de prueba");
    assert.equal(testRes.json.domain, "calendar.example.com");
    assert.equal(testRes.json.events, 1);
    assert.ok(!testRes.text.includes(SECRET) && !testRes.text.includes("token="));
    assert.ok(!existsSync(path.join(t.storeDir, "subscriptions.json")), "probar no guarda nada");

    const added = await t.call("POST", "/api/calendar/subscriptions", { url: `webcal://calendar.example.com/private/cal.ics?token=${SECRET}`, name: "Trabajo", color: "#123456" });
    assert.equal(added.status, 200, added.text);
    assert.equal(added.json.name, "Trabajo");
    assert.equal(added.json.domain, "calendar.example.com");
    assert.equal(added.json.color, "#123456");
    assert.equal(added.json.mobile, false, "por defecto no se muestra en el móvil");
    assert.equal(added.json.notify, false, "por defecto no avisa");
    assert.ok(!added.text.includes(SECRET));
    assert.equal(t.calls[0].url.startsWith("https://calendar.example.com/"), true, "webcal se convierte en https");

    const list = await t.call("GET", "/api/calendar/subscriptions");
    assert.equal(list.status, 200);
    assert.ok(!list.text.includes(SECRET));
    // La URL está en el almacén privado 0600 y la caché, fuera de la bóveda, también; nada en el vault ni en el registro.
    const subFile = path.join(t.storeDir, "subscriptions.json");
    assert.equal(statSync(t.storeDir).mode & 0o777, 0o700);
    assert.equal(statSync(subFile).mode & 0o777, 0o600);
    assert.equal(readFileSync(subFile, "utf8").includes(SECRET), true);
    const cacheDir = path.join(t.storeDir, "cache");
    const cacheFiles = readdirSync(cacheDir).filter((f) => f.endsWith(".json"));
    assert.equal(cacheFiles.length, 1);
    assert.equal(statSync(cacheDir).mode & 0o777, 0o700);
    assert.equal(statSync(path.join(cacheDir, cacheFiles[0])).mode & 0o777, 0o600);
    assert.ok(!readFileSync(path.join(cacheDir, cacheFiles[0]), "utf8").includes(SECRET));
    for (const f of allFiles(t.root)) {
      const text = readFileSync(path.join(t.root, f), "utf8");
      assert.ok(!text.includes(SECRET), `la URL no está en la bóveda: ${f}`);
    }

    // Aparece en /api/calendar como evento externo de solo consulta, con color, nombre y ruta válida para iOS.
    const cal = await t.call("GET", "/api/calendar?from=2026-03-03&to=2026-03-03");
    assert.equal(cal.status, 200, cal.text);
    const item = cal.json.items.find((i: { external?: boolean }) => i.external);
    assert.ok(item, JSON.stringify(cal.json));
    assert.equal(item.external, true);
    assert.equal(item.calendarName, "Trabajo");
    assert.equal(item.calendarColor, "#123456");
    assert.equal(item.title, "Reunión");
    assert.equal(item.kind, "event");
    assert.equal(item.path.endsWith(".md"), true);
    assert.equal(/[\u0000-\u001f]/.test(item.path), false);
    assert.ok(cal.json.externalCalendars.length === 1 && !JSON.stringify(cal.json).includes(SECRET));
    // No es nota: no está en índice, búsqueda, grafo ni nota; la papelera móvil lo rechaza con 4xx y no deja nada colgado.
    assert.equal(t.j.index.getNote(item.path), null);
    assert.equal((await t.call("GET", "/api/search?q=Reunión")).json.length, 0);
    assert.equal((await t.call("GET", `/api/note?path=${encodeURIComponent(item.path)}`)).status, 404);
    const del = await t.mobile("POST", "/api/mobile/operation", { opId: "0".repeat(32), kind: "delete", path: item.path, baseHash: "0".repeat(40) });
    assert.ok(del.status >= 400 && del.status < 500, `${del.status} ${del.text}`);
    assert.equal(t.j.calendar.range("2026-03-03", "2026-03-03").items.some((i) => i.external), true);

    // Ni Kio la ve en el contexto ni puede cambiarla.
    const tools = new AssistantTools(t.j, new UndoStore(t.j), { exclude: [] });
    const s = new SessionRegistry().open();
    const listed = await tools.call(s, "list_events", { from: "2026-03-03", to: "2026-03-03" });
    const ext = JSON.parse(listed.text).find((e: { external?: boolean }) => e.external);
    assert.ok(ext.external && ext.readOnly && ext.hash === undefined && ext.externalData);
    assert.ok(!listed.text.includes(SECRET));
    const changed = await tools.call(s, "update_event", { path: ext.path, hash: "x", title: "No" });
    assert.equal(changed.isError, true);
    assert.match(changed.text, /externo|solo lectura/i);

    // Quitar borra credencial y caché.
    const removed = await t.call("POST", "/api/calendar/subscriptions/remove", { id: added.json.id });
    assert.equal(removed.status, 200, removed.text);
    assert.equal(existsSync(subFile), false);
    assert.equal(readdirSync(cacheDir).length, 0);
    const after = await t.call("GET", "/api/calendar?from=2026-03-03&to=2026-03-03");
    assert.equal(after.json.items.filter((i: { external?: boolean }) => i.external).length, 0);
  } finally { await t.done(); }
});

test("red ICS: ETag/Last-Modified, 304, fallos 401/404 y copia buena conservada ante HTML/vacío/truncado; espera creciente", async () => {
  let current: () => CalendarHttpResponse = () => response(200, ics(EV()), { etag: '"v1"', "last-modified": "Mon, 02 Mar 2026 10:00:00 GMT", "content-type": "text/calendar" });
  const t = await setup({ fetch: async () => current() });
  try {
    const added = await t.call("POST", "/api/calendar/subscriptions", { url: URL_ICS });
    assert.equal(added.status, 200, added.text);
    const id = added.json.id;
    // Refresco 304: envía ETag y Last-Modified y no pierde la copia.
    current = () => response(304, "");
    const r304 = await t.call("POST", "/api/calendar/subscriptions/refresh", { id });
    assert.equal(r304.status, 200, r304.text);
    assert.equal(r304.json.subscription.status, "ok");
    const lastCall = t.calls.at(-1)!;
    assert.equal(lastCall.headers["if-none-match"], '"v1"');
    assert.equal(lastCall.headers["if-modified-since"], "Mon, 02 Mar 2026 10:00:00 GMT");
    assert.equal((await t.call("GET", "/api/calendar?from=2026-03-03&to=2026-03-03")).json.items.some((i: { external?: boolean }) => i.external), true);

    for (const [name, resp, code, message] of [
      ["401", () => response(401, "no"), "invalid", /ya no vale/i],
      ["404", () => response(404, "no"), "invalid", /ya no vale/i],
      ["html", () => response(200, "<!doctype html><html>error</html>", { "content-type": "text/html" }), "parse", /no devuelve un calendario ICS/i],
      ["vacío", () => response(200, "", { "content-type": "text/calendar" }), "parse", /vacío|incompleto/i],
      ["truncado", () => response(200, "BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:x\r\nDTSTART:20260303T100000\r\n", { "content-type": "text/calendar" }), "parse", /vacío|incompleto/i],
      ["500", () => response(500, "error"), "failed", /respondió 500/i],
    ] as const) {
      current = resp;
      const r = await t.call("POST", "/api/calendar/subscriptions/refresh", { id });
      assert.equal(r.status, 200, `${name}: ${r.text}`);
      assert.equal(r.json.subscription.status, "error", name);
      assert.equal(r.json.subscription.errorCode, code, name);
      assert.match(r.json.subscription.error, message, name);
      assert.ok(!r.text.includes(SECRET), name);
      const cal = await t.call("GET", "/api/calendar?from=2026-03-03&to=2026-03-03");
      assert.equal(cal.json.items.some((i: { external?: boolean }) => i.external), true, `${name}: conserva la última copia buena`);
      assert.equal(cal.json.externalCalendars[0].status, "error");
      assert.ok(cal.json.externalCalendars[0].lastSuccess);
    }
    // Al recuperarse se limpia el error y se guarda la versión nueva.
    current = () => response(200, ics(event(["UID:evento-1", "SUMMARY:Reunión nueva", "DTSTART;TZID=Europe/Madrid:20260303T100000", "DTEND;TZID=Europe/Madrid:20260303T110000"])), { "content-type": "text/calendar" });
    const ok = await t.call("POST", "/api/calendar/subscriptions/refresh", { id });
    assert.equal(ok.json.subscription.status, "ok");
    assert.equal(ok.json.subscription.error, undefined);
    const fresh = await t.call("GET", "/api/calendar?from=2026-03-03&to=2026-03-03");
    assert.equal(fresh.json.items.find((i: { external?: boolean }) => i.external).title, "Reunión nueva");

    // Redirección a otro dominio: no arrastra ETag ni parámetros, y cada salto se valida (red privada rechazada).
    let redirectCount = 0;
    let target = "https://other.example.com/feed.ics";
    current = () => response(302, "", { location: target });
    const t2 = await setup({ fetch: async (url) => {
      if (url.hostname === "calendar.example.com") { redirectCount++; return response(302, "", { location: target }); }
      if (url.hostname === "other.example.com") return response(200, ics(EV()), { "content-type": "text/calendar", etag: '"cruzado"' });
      return response(500, "no");
    } });
    try {
      const a = await t2.call("POST", "/api/calendar/subscriptions", { url: URL_ICS });
      assert.equal(a.status, 200, a.text);
      await t2.call("POST", "/api/calendar/subscriptions/refresh", { id: a.json.id });
      const cross = t2.calls.at(-1)!;
      assert.equal(cross.url, "https://other.example.com/feed.ics");
      assert.equal(cross.headers["if-none-match"], undefined, "no arrastra ETag a otro dominio");
      assert.equal(cross.headers["if-modified-since"], undefined);
      assert.equal(cross.url.includes(SECRET), false);
    } finally {
      target = "https://127.0.0.1/privado.ics";
      const bad = await t2.call("POST", "/api/calendar/subscriptions/test", { url: URL_ICS });
      assert.equal(bad.status, 400, bad.text);
      assert.ok(!bad.text.includes(SECRET));
      await t2.done();
    }
    // URL privada/local o http se rechaza antes de salir a la red.
    for (const badUrl of ["http://calendar.example.com/cal.ics", "https://127.0.0.1/cal.ics", "https://localhost/cal.ics", `https://usuario:cla@calendar.example.com/cal.ics`]) {
      const before = t.calls.length;
      const r = await t.call("POST", "/api/calendar/subscriptions/test", { url: badUrl });
      assert.equal(r.status, 400, badUrl);
      assert.ok(!r.text.includes(SECRET) && !r.text.includes("cla@"));
      assert.equal(t.calls.length, before, "no se sale a la red con direcciones rechazadas");
    }
  } finally { await t.done(); }
});

test("privacidad móvil por calendario (apagado por defecto) y exclusiones; el móvil no gestiona suscripciones", async () => {
  const t = await setup();
  try {
    const added = await t.call("POST", "/api/calendar/subscriptions", { url: URL_ICS });
    assert.equal(added.status, 200, added.text);
    const id = added.json.id;
    const full = await t.call("GET", "/api/calendar?from=2026-03-03&to=2026-03-03");
    assert.equal(full.json.items.filter((i: { external?: boolean }) => i.external).length, 1);
    const hidden = await t.mobile("GET", "/api/calendar?from=2026-03-03&to=2026-03-03");
    assert.equal(hidden.status, 200, hidden.text);
    assert.equal(hidden.json.items.filter((i: { external?: boolean }) => i.external).length, 0, "por defecto no llega al móvil");
    assert.equal(hidden.json.externalCalendars, undefined);
    // Encender «Mostrar en el móvil» la hace visible en la agenda móvil (campos que iOS publicada ignora o usa).
    const upd = await t.call("POST", "/api/calendar/subscriptions/update", { id, mobile: true });
    assert.equal(upd.status, 200, upd.text);
    assert.equal(upd.json.mobile, true);
    const shown = await t.mobile("GET", "/api/calendar?from=2026-03-03&to=2026-03-03");
    const ext = shown.json.items.find((i: { external?: boolean }) => i.external);
    assert.ok(ext, JSON.stringify(shown.json));
    assert.equal(typeof ext.path, "string");
    assert.equal(typeof ext.title, "string");
    assert.equal(typeof ext.kind, "string");
    assert.equal(typeof ext.start, "string");
    assert.equal(typeof ext.end, "string");
    assert.equal(shown.json.externalCalendars.length, 1);
    // Una carpeta privada/exclusión que cubra la ruta sintética la oculta igualmente.
    writeFileSync(path.join(t.root, ".kioku", "mobile.json"), JSON.stringify({ exclude: ["Calendario externo/"] }));
    const excluded = await t.mobile("GET", "/api/calendar?from=2026-03-03&to=2026-03-03");
    assert.equal(excluded.json.items.some((i: { external?: boolean }) => i.external), false);
    writeFileSync(path.join(t.root, ".kioku", "mobile.json"), JSON.stringify({ exclude: [] }));
    // Kio con exclusión tampoco los lista; sin exclusión sí, y como solo lectura.
    const tools = new AssistantTools(t.j, new UndoStore(t.j), { exclude: ["Calendario externo/"] });
    const s = new SessionRegistry().open();
    assert.equal(JSON.parse((await tools.call(s, "list_events", { from: "2026-03-03", to: "2026-03-03" })).text).some((e: { external?: boolean }) => e.external), false);
    // El rol móvil no puede leer ni escribir la gestión de suscripciones.
    assert.equal((await t.mobile("GET", "/api/calendar/subscriptions")).status, 403);
    assert.equal((await t.mobile("POST", "/api/calendar/subscriptions", { url: URL_ICS })).status, 403);
    assert.equal((await t.mobile("POST", "/api/calendar/subscriptions/remove", { id })).status, 403);
    assert.equal((await t.mobile("POST", "/api/calendar/subscriptions/refresh", { id })).status, 403);
    // Avisos externos apagados de serie; encenderlos los activa.
    const base = { path: "Calendario externo/x/a.md", title: "Externa", kind: "event" as const, start: "2026-03-03T10:00", end: "2026-03-03T11:00", state: "pending", external: true, calendarId: id };
    const run = (events: unknown[]) => dueNotifications({ now: new Date("2026-03-03T09:55:00"), events: events as never, tasks: [], fired: new Set(), config: DEFAULT_NOTIFY_CONFIG });
    assert.equal(run([base]).length, 0);
    assert.equal(run([{ ...base, externalNotify: true }]).length, 1);
    await t.call("POST", "/api/calendar/subscriptions/update", { id, notify: true });
    const cal = await t.call("GET", "/api/calendar?from=2026-03-03&to=2026-03-03");
    assert.equal(cal.json.items.find((i: { external?: boolean }) => i.external).externalNotify, true);
  } finally { await t.done(); }
});

test("transparencia (TRANSP:TRANSPARENT) se muestra pero no ocupa hueco; un título hostil se queda en texto", async () => {
  const hostile = ics(
    event(["UID:hostil-1", "SUMMARY:<img src=x onerror=alert(1)> & <script>no</script>", 'DESCRIPTION:<a href="javascript:alert(1)">pulsa</a>', "DTSTART;TZID=Europe/Madrid:20260303T100000", "DTEND;TZID=Europe/Madrid:20260303T110000", "TRANSP:TRANSPARENT"]),
    event(["UID:opaco-1", "SUMMARY:Ocupa", "DTSTART;TZID=Europe/Madrid:20260303T100000", "DTEND;TZID=Europe/Madrid:20260303T110000"]),
  );
  const cal = parseIcs(hostile);
  const occ = expandIcs(cal, "2026-03-03", "2026-03-03").occurrences;
  const transparent = occ.find((o) => o.title.includes("<img"))!;
  assert.equal(transparent.transparent, true);
  assert.equal(transparent.title, "<img src=x onerror=alert(1)> & <script>no</script>", "el parser no interpreta HTML");
  assert.equal(transparent.description?.includes("<a href"), true);
  // En el modelo de huecos, un evento transparent lleva `transparent: true` y se excluye al calcular huecos.
  const t = await setup({ external: hostile });
  try {
    await t.call("POST", "/api/calendar/subscriptions", { url: URL_ICS });
    const items = t.j.calendar.range("2026-03-03", "2026-03-03").items.filter((i) => i.external);
    assert.equal(items.length, 2);
    assert.equal(items.find((i) => i.title.includes("<img"))!.transparent, true);
    // La API serializa el título tal cual (texto); la UI lo escapa al pintarlo (ver prueba de navegador).
    const res = await t.call("GET", "/api/calendar?from=2026-03-03&to=2026-03-03");
    assert.ok(res.text.includes("<img src=x"));
  } finally { await t.done(); }
});

test("límite de ocurrencias por consulta y espera creciente ante fallos", () => {
  const events: string[] = [];
  for (let i = 0; i < 40; i++) {
    events.push(event([`UID:serie-${i}`, `SUMMARY:Serie ${i}`, "DTSTART:20260101T090000", "DTEND:20260101T093000", "RRULE:FREQ=DAILY"]));
  }
  const cal = parseIcs(ics(...events));
  const res = expandIcs(cal, "2026-01-01", "2026-12-31");
  assert.equal(res.occurrences.length, 10_000);
  assert.equal(res.truncated, true);
  assert.match(res.warnings.join(" "), /limitado|10\.000/);
  assert.ok(retryDelayMs(1, 60_000, 3_600_000) === 60_000);
  assert.ok(retryDelayMs(2, 60_000, 3_600_000) === 120_000);
  assert.ok(retryDelayMs(3, 60_000, 3_600_000) === 240_000);
  assert.equal(retryDelayMs(20, 60_000, 3_600_000), 3_600_000);
});

test("calendario-model: TRANSP:TRANSPARENT no ocupa hueco ni en la tira de ocupación, pero sigue en la lista", () => {
  const base = { path: "Calendario externo/x/a.md", title: "Externa", kind: "event" as const, hash: "", taskPath: null, projectPath: null, projectTitle: null,
    areaPath: null, areaTitle: null, areaColor: null, state: "pending" as const, start: "2026-03-03T10:00", end: "2026-03-03T11:00", external: true as const, calendarId: "a".repeat(16), calendarName: "Trabajo", calendarColor: "#123456" };
  const transparent = { ...base, transparent: true };
  const opaque = { ...base, path: "Calendario externo/x/b.md", start: "2026-03-03T12:00", end: "2026-03-03T13:00", transparent: false };
  const now = new Date(2026, 2, 3, 6, 0);
  assert.deepEqual(openGaps([transparent], "2026-03-03", now).map((g) => [g.start.slice(11), g.end.slice(11), g.minutes]), [["07:00", "22:00", 900]]);
  assert.deepEqual(openGaps([transparent, opaque], "2026-03-03", now).map((g) => [g.start.slice(11), g.end.slice(11), g.minutes]), [["07:00", "12:00", 300], ["13:00", "22:00", 540]]);
  assert.equal(freeMinutes([transparent, opaque], "2026-03-03", now), 840);
});

test("integración: el día del cambio de hora, cualquier hora de cualquier zona se convierte y vuelve a ser ella misma", () => {
  for (const tz of ["America/New_York", "America/Los_Angeles", "America/Sao_Paulo", "Europe/Madrid", "Europe/London", "Australia/Sydney", "Asia/Tokyo", "Pacific/Auckland"]) {
    for (const day of ["2026-10-04", "2026-10-25", "2026-11-01", "2027-03-14", "2027-03-28", "2027-04-04", "2026-07-15"]) {
      for (let h = 0; h < 24; h++) {
        const wall = `${day}T${String(h).padStart(2, "0")}:30`;
        const back = wallInZone(wallToInstant(wall, tz), tz);
        // En el hueco de primavera esa hora no existe: vale la siguiente, nunca una anterior.
        if (back !== wall) assert.equal(back, `${day}T${String(h + 1).padStart(2, "0")}:30`, `${wall} ${tz}`);
      }
    }
  }
  assert.equal(new Date(wallToInstant("2026-11-01T05:30", "America/New_York")).toISOString(), "2026-11-01T10:30:00.000Z");
  assert.equal(new Date(wallToInstant("2026-11-01T01:30", "America/New_York")).toISOString(), "2026-11-01T05:30:00.000Z", "hora doble: la primera");
  assert.equal(new Date(wallToInstant("2026-11-01T01:30", "America/New_York", { ambiguous: "last" })).toISOString(), "2026-11-01T06:30:00.000Z");
});

test("integración: BYSETPOS cuenta sobre el mes o la semana enteros aunque la serie empiece a mitad", () => {
  const ics = (rule: string, day: string) => `BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:a\r\nSUMMARY:x\r\nDTSTART:${day}T083000\r\nDTEND:${day}T093000\r\nRRULE:${rule}\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n`;
  const days = (rule: string, day: string, to: string) => expandIcs(parseIcs(ics(rule, day)), "2027-01-01", to).occurrences.map((o) => o.start.slice(0, 10));
  assert.deepEqual(days("FREQ=MONTHLY;BYDAY=TU;BYSETPOS=2", "20270112", "2027-03-31"), ["2027-01-12", "2027-02-09", "2027-03-09"]);
  assert.deepEqual(days("FREQ=WEEKLY;BYDAY=MO,WE,FR;BYSETPOS=2", "20270106", "2027-01-20"), ["2027-01-06", "2027-01-13", "2027-01-20"]);
});

test("integración: EXDATE y RECURRENCE-ID escritos en UTC encuentran su cita, con zona IANA y con VTIMEZONE propio", () => {
  const vtz = "BEGIN:VTIMEZONE\r\nTZID:Nuestra\r\nBEGIN:STANDARD\r\nDTSTART:19701101T020000\r\nTZOFFSETFROM:-0400\r\nTZOFFSETTO:-0500\r\nRRULE:FREQ=YEARLY;BYMONTH=11;BYDAY=1SU\r\nEND:STANDARD\r\nBEGIN:DAYLIGHT\r\nDTSTART:19700308T020000\r\nTZOFFSETFROM:-0500\r\nTZOFFSETTO:-0400\r\nRRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=2SU\r\nEND:DAYLIGHT\r\nEND:VTIMEZONE\r\n";
  for (const [zone, extra] of [["America/New_York", ""], ["Nuestra", vtz]] as const) {
    const text = `BEGIN:VCALENDAR\r\n${extra}`
      + event(["UID:s", "SUMMARY:Serie", `DTSTART;TZID=${zone}:20270104T090000`, `DTEND;TZID=${zone}:20270104T100000`, "RRULE:FREQ=WEEKLY;COUNT=4", "EXDATE:20270111T140000Z"])
      + event(["UID:s", "SUMMARY:Movida", "RECURRENCE-ID:20270118T140000Z", "DTSTART:20270119T160000Z", "DTEND:20270119T170000Z"])
      + "END:VCALENDAR\r\n";
    const got = expandIcs(parseIcs(text), "2027-01-01", "2027-02-01").occurrences.map((o) => `${o.title} ${new Date(o.startMs).toISOString().slice(0, 16)}`);
    assert.deepEqual(got, ["Serie 2027-01-04T14:00", "Movida 2027-01-19T16:00", "Serie 2027-01-25T14:00"], zone);
  }
});

test("integración: si falta la copia local no se pregunta con ETag, o un 304 dejaría el calendario vacío", async () => {
  const storeDir = path.join(mkdtempSync(path.join(tmpdir(), "kioku-ics-")), "s");
  const fetchPage: CalendarFetchPage = async (_url, headers) => headers["if-none-match"]
    ? { status: 304, headers: {}, body: Buffer.alloc(0) }
    : { status: 200, headers: { "content-type": "text/calendar", etag: '"v1"' }, body: Buffer.from(ics(EV())) };
  const now = () => new Date(START);
  const first = new ExternalCalendars({ storeDir, fetchPage, now });
  const sub = await first.add({ url: URL_ICS });
  writeFileSync(path.join(storeDir, "cache", `${sub.id}.json`), "{roto");
  const again = new ExternalCalendars({ storeDir, fetchPage, now });
  await again.init();
  assert.equal(again.range("2026-03-03", "2026-03-03", now()).length, 0);
  await again.refresh(sub.id);
  assert.equal(again.range("2026-03-03", "2026-03-03", now()).length, 1);
});
