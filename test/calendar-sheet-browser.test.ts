// La hoja de un evento en un Chromium real: solo consulta (sin formularios ni edición) y, en el móvil, se desplaza sin arrastrar lo de detrás.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Kioku } from "../src/core/kioku.ts";
import { startServer } from "../src/server/server.ts";
import { WEB, browserSkip, launch, sleep, until } from "./cdp.ts";
import { tmpVault } from "./helpers.ts";

const KEY = "d".repeat(64);

async function openDetailSheet(device: "mobile" | "desktop") {
  const { root, cleanup } = tmpVault();
  const j = await Kioku.open({ root });
  const today = new Date().toLocaleDateString("sv");
  await j.calendar.create({ id: "evento-hoja-001", title: "Evento de prueba", kind: "event", start: `${today}T10:00`, end: `${today}T11:00` });
  const srv = await startServer(j, { port: 0, webDir: WEB, key: KEY });
  const p = await launch(mkdtempSync(path.join(tmpdir(), "kioku-sheet-")));
  const size = device === "mobile" ? { width: 390, height: 664, deviceScaleFactor: 3, mobile: true } : { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false };
  await p.send("Emulation.setDeviceMetricsOverride", size);
  if (device === "mobile") await p.send("Emulation.setTouchEmulationEnabled", { enabled: true });
  await p.send("Page.navigate", { url: `${srv.url}/?k=${KEY}#/calendario` });
  await until(() => p.ev<boolean>(`!!document.querySelector(".cal")`), "calendario");
  await until(() => p.ev<boolean>(`(() => { const b = [...document.querySelectorAll("button, a, [role=button]")].find((e) => /Evento de prueba/.test(e.textContent)); if (b) b.click(); return !!document.querySelector(".cal-sheet"); })()`), "hoja del evento");
  await sleep(100);
  return { p, done: async () => { await p.close(); await srv.close(); j.close(); cleanup(); } };
}

for (const device of ["desktop", "mobile"] as const) {
  test(`hoja del evento (${device}): detalle de consulta sin formularios ni edición`, { skip: browserSkip, timeout: 60_000 }, async () => {
    const t = await openDetailSheet(device);
    try {
      const d = await t.p.ev<{ text: string; buttons: string[]; fields: number; forms: number; editable: number }>(`(() => {
        const sheet = document.querySelector(".cal-sheet");
        return {
          text: sheet.textContent,
          buttons: [...sheet.querySelectorAll("button")].map((b) => b.textContent.trim()),
          fields: sheet.querySelectorAll("input,select,textarea").length,
          forms: sheet.querySelectorAll("form").length,
          editable: sheet.querySelectorAll("[contenteditable=true],[draggable=true]").length,
        };
      })()`);
      assert.deepEqual(d.buttons, ["Cerrar"], "solo se puede cerrar la hoja");
      assert.equal(d.fields, 0, "sin campos de edición");
      assert.equal(d.forms, 0, "sin formularios");
      assert.equal(d.editable, 0, "sin controles editables ni arrastre");
      assert.match(d.text, /Evento de prueba/);
      assert.match(d.text, /Sin área/);
      assert.match(d.text, /10:00–11:00 · 1 h/);
      assert.match(d.text, /Captura rápida/);
      await t.p.ev(`document.querySelector(".cal-sheet button").click()`);
      await until(() => t.p.ev<boolean>(`!document.querySelector(".cal-sheet")`), "hoja cerrada");
      assert.equal(await t.p.ev<string>("location.hash"), "#/calendario", "cerrar no navega ni escribe");
      assert.equal(await t.p.ev(`document.querySelectorAll(".cal .cal-ev").length > 0`), true, "el calendario sigue mostrando la actividad");
    } finally { await t.done(); }
  });
}

test("hoja del evento (móvil): se desplaza sin arrastrar lo de detrás y llega hasta el final", { skip: browserSkip, timeout: 60_000 }, async () => {
  const t = await openDetailSheet("mobile");
  try {
    // Pantalla baja a propósito para que la hoja tenga que desplazarse hasta el último control.
    await t.p.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 260, deviceScaleFactor: 3, mobile: true });
    await sleep(200);
    const s = await t.p.ev<{ overscroll: string; main: string; root: string; scrollable: boolean; reaches: boolean }>(`(() => {
      const m = document.querySelector(".cal-sheet");
      const last = [...m.querySelectorAll("button")].pop();
      m.scrollTop = m.scrollHeight;
      return { overscroll: getComputedStyle(m).overscrollBehaviorY, main: getComputedStyle(document.querySelector("main")).overflowY, root: getComputedStyle(document.querySelector("#root")).overflowY,
        scrollable: m.scrollHeight > m.clientHeight, reaches: last.getBoundingClientRect().bottom <= innerHeight };
    })()`);
    assert.equal(s.overscroll, "contain", "el scroll no se encadena al fondo");
    assert.equal(s.main, "hidden", "main no se mueve con la hoja abierta");
    assert.equal(s.root, "hidden", "#root no se mueve con la hoja abierta");
    assert.ok(s.scrollable && s.reaches, "se puede bajar hasta el último botón");
  } finally { await t.done(); }
});
