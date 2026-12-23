// Revisión JARV-48: ficha (Todas/Terminar/Quitar/confirmación/Deshacer/texto) y zona horaria de ida y vuelta sin perder la hora.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Kioku } from "../src/core/kioku.ts";
import { startServer } from "../src/server/server.ts";
import { WEB, browserSkip, launch, sleep, until } from "./cdp.ts";
import { tmpVault } from "./helpers.ts";

const KEY = "a".repeat(64);
const DAY = "2027-01-15"; // viernes

async function gotoDay(p: Awaited<ReturnType<typeof launch>>, day: string) {
  await p.ev<boolean>(`(() => { const input = document.querySelector(".cal-jump input[type=date]"); if (!input) return false; input.value = ${JSON.stringify(day)}; input.dispatchEvent(new Event("input", { bubbles: true })); return true; })()`);
  await sleep(120);
}

async function openEvent(p: Awaited<ReturnType<typeof launch>>, title: string) {
  await until(() => p.ev<boolean>(`(() => { const b = [...document.querySelectorAll(".cal-ev, .cal-main, .cal-adchip")].find((e) => e.textContent.includes(${JSON.stringify(title)})); if (b) b.click(); return !!document.querySelector(".cal-sheet"); })()`), `hoja de ${title}`);
  await sleep(60);
}

test("revisión 1/6/7 ficha: mover Todas desplaza la serie, Quitar confirma y Deshacer; Terminar solo en una ocurrencia; texto ajustado", { skip: browserSkip, timeout: 90_000 }, async () => {
  const { root, cleanup } = tmpVault();
  const j = await Kioku.open({ root });
  const srv = await startServer(j, { port: 0, webDir: WEB, key: KEY });
  const p = await launch(mkdtempSync(path.join(tmpdir(), "kioku-review-")));
  try {
    await p.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
    const series = await j.calendar.create({
      id: "serie-revision-1", title: "Serie bloque", kind: "block",
      start: "2026-12-18T10:00", end: "2026-12-18T11:00", repeat: "FREQ=WEEKLY;BYDAY=FR;UNTIL=2027-04-30",
    });
    const toQuit = await j.calendar.create({
      id: "serie-quitar-01", title: "Serie a quitar", kind: "event",
      start: "2027-01-15T12:00", end: "2027-01-15T13:00", repeat: "FREQ=WEEKLY;BYDAY=FR",
    });
    await p.send("Page.navigate", { url: `${srv.url}/?k=${KEY}#/calendario` });
    await until(() => p.ev<boolean>(`!!document.querySelector(".cal")`), "calendario");
    await gotoDay(p, DAY);
    await until(() => p.ev<boolean>(`[...document.querySelectorAll(".cal-ev, .cal-main")].some((e) => e.textContent.includes("Serie bloque"))`), "ocurrencia visible");

    await openEvent(p, "Serie bloque");
    const ui = await p.ev<{ buttons: string[]; text: string }>(`(() => { const s = document.querySelector(".cal-sheet"); return { buttons: [...s.querySelectorAll("button")].map((b) => b.textContent.trim()), text: s.textContent }; })()`);
    assert.ok(ui.buttons.includes("Quitar"));
    assert.ok(!ui.buttons.includes("Cancelar"), "no se llama Cancelar dentro de la ficha");
    assert.match(ui.text, /Solo esta/);
    assert.match(ui.text, /Todas/);
    assert.doesNotMatch(ui.text, /Este calendario es de solo consulta/, "el texto de consulta se ajusta en eventos que se repiten");
    assert.ok(ui.buttons.includes("Terminar"), "Terminar está disponible en Solo esta");
    // Pasar a Todas: Terminar desaparece (solo vale para una ocurrencia).
    await p.ev(`(() => { const s = document.querySelector(".cal-sheet .cal-scope"); [...s.querySelectorAll("button")].find((b) => b.textContent.trim() === "Todas").click(); })()`);
    await sleep(40);
    assert.equal(await p.ev<boolean>(`(() => { const s = document.querySelector(".cal-sheet .cal-scope"); return ![...s.querySelectorAll("button")].some((b) => b.textContent.trim() === "Terminar"); })()`), true, "Terminar oculto en Todas");
    // Mover Todas un día: la serie entera se desplaza desde su inicio real, no desde esta ocurrencia.
    await p.ev(`(() => { const s = document.querySelector(".cal-sheet .cal-scope"); [...s.querySelectorAll("button")].find((b) => b.textContent.trim() === "Un día después").click(); })()`);
    await until(() => /start: '?2026-12-19T10:00/.test(readFileSync(path.join(root, series.path), "utf8")), "inicio de la serie desplazado");
    const note = readFileSync(path.join(root, series.path), "utf8");
    assert.match(note, /BYDAY=SA/);
    assert.match(note, /UNTIL=.*2027-05-01/);
    assert.equal(j.calendar.range("2026-12-19", "2026-12-19").items.some((i) => i.title === "Serie bloque"), true, "la ocurrencia pasada sigue existiendo");

    // Quitar con Todas: confirma; cancelar no borra; confirmar manda a la papelera y ofrece Deshacer.
    await openEvent(p, "Serie a quitar");
    await p.ev(`(() => { const s = document.querySelector(".cal-sheet .cal-scope"); [...s.querySelectorAll("button")].find((b) => b.textContent.trim() === "Todas").click(); })()`);
    await p.ev(`(() => { const s = document.querySelector(".cal-sheet .cal-scope"); [...s.querySelectorAll("button")].find((b) => b.textContent.trim() === "Quitar").click(); })()`);
    await until(() => p.ev<boolean>(`!!document.querySelector(".dialog, .modal.sheet, [role=dialog]") && document.body.textContent.includes("¿Quitar toda la serie")`), "confirmación de serie");
    await p.ev(`(() => { const b = [...document.querySelectorAll("button")].find((x) => x.textContent.trim() === "Cancelar"); b.click(); })()`);
    await sleep(80);
    assert.equal(j.index.getNote(toQuit.path) !== null, true, "cancelar la confirmación no borra");
    await p.ev(`(() => { const s = document.querySelector(".cal-sheet .cal-scope"); [...s.querySelectorAll("button")].find((b) => b.textContent.trim() === "Quitar").click(); })()`);
    await until(() => p.ev<boolean>(`document.body.textContent.includes("¿Quitar toda la serie")`), "confirmación de nuevo");
    await p.ev(`(() => { const b = [...document.querySelectorAll("button")].find((x) => x.textContent.trim() === "Quitar toda la serie"); b.click(); })()`);
    await until(() => j.index.getNote(toQuit.path) === null, "serie a la papelera");
    await until(() => p.ev<boolean>(`!!document.querySelector(".toast button") && document.querySelector(".toast").textContent.includes("Deshacer")`), "Deshacer en el aviso");
    await p.ev(`document.querySelector(".toast button").click()`);
    await until(() => j.index.getNote(toQuit.path) !== null, "serie restaurada con Deshacer");

    // Quitar solo esta y editar la nota antes de Deshacer: hay conflicto y la edición no se pisa.
    await p.ev(`(() => { const b = [...document.querySelectorAll(".cal-sheet button")].find((x) => x.textContent.trim() === "Cerrar"); if (b) b.click(); })()`);
    await sleep(120);
    await openEvent(p, "Serie a quitar");
    await p.ev(`(() => { const s = document.querySelector(".cal-sheet .cal-scope"); [...s.querySelectorAll("button")].find((b) => b.textContent.trim() === "Quitar").click(); })()`);
    await until(() => p.ev<boolean>(`!!document.querySelector(".toast button") && document.querySelector(".toast").textContent.includes("Ocurrencia quitada")`), "aviso de ocurrencia quitada");
    const removed = await j.readNote(toQuit.path);
    assert.match(removed.text, /cancelled: true/);
    await j.saveNote(toQuit.path, `${removed.text}\nApunte de última hora\n`, removed.hash);
    await p.ev(`document.querySelector(".toast button").click()`);
    await until(() => p.ev<boolean>(`!!document.querySelector(".toast") && !document.querySelector(".toast").textContent.includes("Ocurrencia quitada")`), "aviso de conflicto");
    assert.match((await j.readNote(toQuit.path)).text, /Apunte de última hora/, "Deshacer no pisa una edición posterior");
  } finally {
    await p.close(); await srv.close(); j.close(); cleanup();
  }
});

test("revisión 2 ficha: con el proceso en America/New_York, mover una cita de Madrid desde la ficha conserva las 09:00 de Madrid", { skip: browserSkip, timeout: 90_000 }, async () => {
  const old = process.env.TZ;
  try {
    process.env.TZ = "America/New_York";
    const { root, cleanup } = tmpVault();
    const j = await Kioku.open({ root });
    const ev = await j.calendar.create({ id: "madrid-ficha-1", title: "Cita Madrid", kind: "event", start: `${DAY}T09:00`, end: `${DAY}T10:00`, timezone: "Europe/Madrid", repeat: "FREQ=DAILY" });
    const srv = await startServer(j, { port: 0, webDir: WEB, key: KEY });
    const p = await launch(mkdtempSync(path.join(tmpdir(), "kioku-review-tz-")));
    try {
      await p.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
      await p.send("Page.navigate", { url: `${srv.url}/?k=${KEY}#/calendario` });
      await until(() => p.ev<boolean>(`!!document.querySelector(".cal")`), "calendario");
      await gotoDay(p, DAY);
      await until(() => p.ev<boolean>(`[...document.querySelectorAll(".cal-ev, .cal-main")].some((e) => e.textContent.includes("Cita Madrid"))`), "cita visible");
      assert.match(await p.ev<string>(`document.body.textContent`), /03:00–04:00/, "se lee en la hora local del proceso (NY)");
      await openEvent(p, "Cita Madrid");
      await p.ev(`(() => { const s = document.querySelector(".cal-sheet"); [...s.querySelectorAll("button")].find((b) => b.textContent.trim() === "Un día después").click(); })()`);
      await until(() => /start: '?2027-01-16T09:00/.test(readFileSync(path.join(root, ev.path), "utf8")), "excepción guardada en hora de pared de Madrid");
      const after = j.calendar.range("2027-01-16", "2027-01-16").items[0];
      assert.equal(after.start, "2027-01-16T03:00", "vuelve a leerse en hora del proceso (NY)");
      assert.equal(after.end, "2027-01-16T04:00");
      // El resto de la serie sigue a las 09:00 de Madrid (03:00 en NY) el día 17.
      assert.equal(j.calendar.range("2027-01-17", "2027-01-17").items[0].start, "2027-01-17T03:00");
    } finally {
      await p.close(); await srv.close(); j.close(); cleanup();
    }
  } finally { process.env.TZ = old; }
});
