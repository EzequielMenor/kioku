// JARV-52 (revisión): la fecha de las notas es local; created en UTC/offset se convierte y created sin hora se respeta.
// Index, búsqueda offline y demo tienen que compartir la misma función pura y dar lo mismo en cada zona horaria.
import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const root = path.resolve(import.meta.dirname, "..");
const url = (rel: string) => pathToFileURL(path.join(root, rel)).href;

function inZone(tz: string, extra: string): void {
  const script = `
import assert from "node:assert/strict";
import { noteDate } from ${JSON.stringify(url("src/core/dates.ts"))};
import { Index } from ${JSON.stringify(url("src/core/index.ts"))};
import { searchNotes } from ${JSON.stringify(url("web/src/offline/search.ts"))};
import { handleDemoApi, resetDemoState } from ${JSON.stringify(url("web/src/demo/engine.ts"))};
const utc = "2026-10-31T23:30:00.000Z";
const mtime = Date.parse("2026-12-01T10:00:00.000Z");
const text = "---\\ntype: note\\ntitle: Fecha local\\ncreated: 2026-10-31T23:30:00.000Z\\n---\\n# Fecha local\\ncuerpo\\n";
const expectedAfter = ${tz === "Europe/Madrid" || tz === "Asia/Tokyo" ? "true" : "false"};
assert.equal(noteDate("2026-10-31", mtime), "2026-10-31", "una fecha sin hora no cambia de zona");
assert.equal(noteDate("2026-11", mtime), "2026-11-01", "AAAA-MM sin hora se queda tal cual");
assert.equal(noteDate(undefined, Date.parse(utc)), expectedAfter ? "2026-11-01" : "2026-10-31", "sin created manda mtime local");
${extra}
const ix = new Index(":memory:");
try {
  ix.upsertNote("Notas/Fecha local.md", text, { mtimeMs: mtime, size: text.length });
  assert.equal(ix.search("después:2026-11", 20).some((h) => h.path === "Notas/Fecha local.md"), expectedAfter, "Index: después:2026-11");
  assert.equal(ix.search("antes:2026-11", 20).some((h) => h.path === "Notas/Fecha local.md"), !expectedAfter, "Index: antes:2026-11");
} finally { ix.close(); }
const off = searchNotes([{ path: "Notas/Fecha local.md", mtime, hash: "h", text }], "después:2026-11", 20);
assert.equal(off.some((h) => h.path === "Notas/Fecha local.md"), expectedAfter, "offline: después:2026-11");
const offBefore = searchNotes([{ path: "Notas/Fecha local.md", mtime, hash: "h", text }], "antes:2026-11", 20);
assert.equal(offBefore.some((h) => h.path === "Notas/Fecha local.md"), !expectedAfter, "offline: antes:2026-11");

// La demo crea la nota con un reloj fijo en UTC; la búsqueda tiene que usar la misma fecha local.
const RealDate = Date;
class FakeDate extends RealDate {
  constructor(...args) { if (args.length === 0) super("2026-10-31T23:30:00.000Z"); else super(...args); }
  static now() { return new RealDate("2026-10-31T23:30:00.000Z").getTime(); }
}
globalThis.Date = FakeDate;
resetDemoState();
await handleDemoApi("POST", "/api/note/create", { title: "Fecha demo", type: "note", folder: "Notas", body: "cuerpo fecha" });
const after = await handleDemoApi("GET", "/api/search?q=" + encodeURIComponent("después:2026-11") + "&limit=500");
assert.equal(after.some((h) => h.title === "Fecha demo"), expectedAfter, "demo: después:2026-11");
const before = await handleDemoApi("GET", "/api/search?q=" + encodeURIComponent("antes:2026-11") + "&limit=500");
assert.equal(before.some((h) => h.title === "Fecha demo"), !expectedAfter, "demo: antes:2026-11");
`;
  const r = spawnSync(process.execPath, ["--no-warnings", "--input-type=module", "-e", script], {
    cwd: root, env: { ...process.env, TZ: tz }, encoding: "utf8",
  });
  assert.equal(r.status, 0, `${tz}\n${r.stderr || r.stdout}`);
}

test("fecha local: Europe/Madrid (con cambio de hora de primavera y otoño)", () => {
  inZone("Europe/Madrid", `
assert.equal(noteDate("2026-10-31T23:30:00.000Z", 0), "2026-11-01");
assert.equal(noteDate("2026-10-31T22:30:00+02:00", 0), "2026-10-31", "un offset explícito también se convierte a local");
assert.equal(noteDate("2026-03-28T22:30:00.000Z", 0), "2026-03-28", "antes de adelantar el reloj (CET, +1)");
assert.equal(noteDate("2026-03-29T22:30:00.000Z", 0), "2026-03-30", "después de adelantar el reloj (CEST, +2)");
assert.equal(noteDate("2026-10-24T22:30:00.000Z", 0), "2026-10-25", "antes de atrasar el reloj (CEST, +2)");
assert.equal(noteDate("2026-10-25T22:30:00.000Z", 0), "2026-10-25", "después de atrasar el reloj (CET, +1)");
`);
});

test("fecha local: otra zona, America/New_York (también con cambio de hora)", () => {
  inZone("America/New_York", `
assert.equal(noteDate("2026-10-31T23:30:00.000Z", 0), "2026-10-31");
assert.equal(noteDate("2026-03-08T04:30:00.000Z", 0), "2026-03-07", "antes de adelantar el reloj (EST, -5)");
assert.equal(noteDate("2026-03-08T08:30:00.000Z", 0), "2026-03-08", "después de adelantar el reloj (EDT, -4)");
assert.equal(noteDate("2026-11-01T04:30:00.000Z", 0), "2026-11-01", "antes de atrasar el reloj (EDT, -4)");
`);
});

test("fecha local: Asia/Tokyo (sin cambio de hora)", () => {
  inZone("Asia/Tokyo", `
assert.equal(noteDate("2026-10-31T23:30:00.000Z", 0), "2026-11-01");
assert.equal(noteDate("2026-10-31T14:30:00.000Z", 0), "2026-10-31", "a las 23:30 locales todavía es 31");
`);
});
