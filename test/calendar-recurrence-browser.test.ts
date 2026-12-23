// Franja de todo el día y alcance «Solo esta / Todas» en la ficha de una ocurrencia (D-29), en Chromium real.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Kioku } from "../src/core/kioku.ts";
import { startServer } from "../src/server/server.ts";
import { WEB, browserSkip, launch, sleep, until } from "./cdp.ts";
import { tmpVault } from "./helpers.ts";

const KEY = "e".repeat(64);

for (const device of ["desktop", "mobile"] as const) {
  test(`calendario (${device}): franja de todo el día, Hoy y «Solo esta / Todas» con teclado`, { skip: browserSkip, timeout: 60_000 }, async () => {
    const { root, cleanup } = tmpVault();
    const j = await Kioku.open({ root });
    const today = new Date().toLocaleDateString("sv");
    const series = await j.calendar.create({ id: "serie-dia-001", title: "Reunión diaria", kind: "event", start: `${today}T10:00`, end: `${today}T11:00`, repeat: "FREQ=DAILY" });
    await j.calendar.create({ id: "vacaciones-001", title: "Vacaciones", kind: "event", allDay: true, start: today, end: (() => { const d = new Date(); d.setDate(d.getDate() + 2); return d.toLocaleDateString("sv"); })() });
    const srv = await startServer(j, { port: 0, webDir: WEB, key: KEY });
    const p = await launch(mkdtempSync(path.join(tmpdir(), "kioku-rec-")));
    const size = device === "mobile" ? { width: 390, height: 664, deviceScaleFactor: 3, mobile: true } : { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false };
    try {
      await p.send("Emulation.setDeviceMetricsOverride", size);
      if (device === "mobile") await p.send("Emulation.setTouchEmulationEnabled", { enabled: true });
      await p.send("Page.navigate", { url: `${srv.url}/?k=${KEY}#/calendario` });
      await until(() => p.ev<boolean>(`!!document.querySelector(".cal .cal-allday")`), "franja todo el día");
      const strip = await p.ev<string>(`document.querySelector(".cal .cal-allday").textContent`);
      assert.match(strip, /Todo el día/);
      assert.match(strip, /Vacaciones/);
      // Abrir la ocurrencia de la serie.
      await until(() => p.ev<boolean>(`(() => { const b = [...document.querySelectorAll(".cal-ev, .cal-adchip, .cal-main")].find((e) => /Reunión diaria/.test(e.textContent)); if (b) b.click(); return !!document.querySelector(".cal-sheet"); })()`), "hoja de la ocurrencia");
      await until(() => p.ev<boolean>(`!!document.querySelector(".cal-sheet .cal-scope")`), "alcance en la ficha");
      const scope = await p.ev<{ text: string; pressed: boolean; focused: boolean }>(`(() => {
        const s = document.querySelector(".cal-sheet .cal-scope");
        const b = [...s.querySelectorAll("button")].find((x) => x.textContent.trim() === "Todas");
        b.focus();
        return { text: s.textContent, pressed: b.getAttribute("aria-pressed") === "true", focused: document.activeElement === b };
      })()`);
      assert.match(scope.text, /Solo esta/);
      assert.match(scope.text, /Todas/);
      assert.equal(scope.focused, true, "las opciones se alcanzan con teclado");
      await p.ev(`(() => { const b = [...document.querySelectorAll(".cal-sheet .cal-scope button")].find((x) => x.textContent.trim() === "Todas"); b.click(); })()`);
      await sleep(50);
      assert.equal(await p.ev<boolean>(`[...document.querySelectorAll(".cal-sheet .cal-scope button")].find((x) => x.textContent.trim() === "Todas").getAttribute("aria-pressed") === "true"`), true);
      // Mover «Solo esta» un día no cambia el resto de la serie (la nota guarda una excepción).
      await p.ev(`(() => { const b = [...document.querySelectorAll(".cal-sheet .cal-scope button")].find((x) => x.textContent.trim() === "Solo esta"); b.click(); })()`);
      await p.ev(`(() => { const b = [...document.querySelectorAll(".cal-sheet .cal-scope button")].find((x) => x.textContent.trim() === "Un día después"); b.click(); })()`);
      await until(() => j.calendar.range(today, today).items.filter((i) => i.title === "Reunión diaria").length === 0, "la ocurrencia de hoy se movió solo a ella");
      assert.match(readFileSync(path.join(root, series.path), "utf8"), /exceptions:/, "excepción guardada");
      assert.equal(j.calendar.range(today, today).items.filter((i) => i.title === "Vacaciones").length, 1);

      // Hoy también muestra la franja de todo el día.
      await p.send("Page.navigate", { url: `${srv.url}/?k=${KEY}#/hoy` });
      await until(() => p.ev<boolean>(`!!document.querySelector(".agenda")`), "agenda de hoy");
      assert.match(await p.ev<string>(`document.body.textContent`), /Todo el día[\s\S]*Vacaciones/);
    } finally {
      await p.close(); await srv.close(); j.close(); cleanup();
    }
  });
}
