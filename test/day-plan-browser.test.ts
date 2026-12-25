// Recorre la tarjeta «Planificar mi día» en el Calendario (escritorio) contra el servidor real, con el reloj fijo.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Kioku } from "../src/core/kioku.ts";
import { startServer } from "../src/server/server.ts";
import { browserSkip, launch, until, WEB } from "./cdp.ts";
import { tmpVault } from "./helpers.ts";

const KEY = "e".repeat(64);
const DAY = "2026-12-23";
const q = (sel: string) => `document.querySelector(${JSON.stringify(sel)})`;

test("planificar el día en el Calendario: abrir, desmarcar, guardar en el calendario y deshacer", { skip: browserSkip, timeout: 120_000 }, async () => {
  const { root, cleanup } = tmpVault();
  const clock = () => new Date(2026, 11, 23, 10, 0, 0);
  const j = await Kioku.open({ root, now: clock });
  const a = await j.createTask({ title: "Preparar informe", due: DAY, estimate: 30 });
  const b = await j.createTask({ title: "Llamar al banco", due: DAY, estimate: 45 });
  const c = await j.createTask({ title: "Revisar correo", due: DAY, estimate: 30 });
  const srv = await startServer(j, { port: 0, webDir: WEB, key: KEY });
  const profile = mkdtempSync(path.join(tmpdir(), "kioku-day-plan-"));
  let page: Awaited<ReturnType<typeof launch>> | null = null;
  const clickText = (sel: string, text: string) =>
    page!.ev(`(() => { const el = [...document.querySelectorAll(${JSON.stringify(sel)})].find((e) => e.textContent.trim() === ${JSON.stringify(text)}); if (!el) throw new Error("no existe ${sel} ${text}"); el.focus(); el.click(); })()`);
  const planned = () => j.calendar.range(DAY, DAY).items.filter((i) => i.kind === "block" && i.taskPath);
  try {
    page = await launch(profile);
    const p = page;
    await p.send("Page.navigate", { url: `${srv.url}/?k=${KEY}#/calendario` });
    await until(() => p.ev<boolean>(`!!${q(".day-plan")} && ${q(".day-plan")}.textContent.includes("Planificar mi día")`), "tarjeta cerrada en el Calendario");
    assert.match(await p.ev<string>(`${q(".day-plan")}.textContent`), /Tienes 3 tareas para hoy y hueco en la agenda\./);

    // Abrir: foco en la primera casilla y Cancelar devuelve el foco al botón.
    await clickText(".day-plan button", "Planificar mi día");
    await until(() => p.ev<boolean>(`document.querySelectorAll(".day-plan .day-plan-row").length === 3`), "plan abierto");
    assert.equal(await p.ev<boolean>(`document.activeElement?.matches('.day-plan input[type="checkbox"]') ?? false`), true, "foco en la casilla al abrir");
    await clickText(".day-plan button", "Cancelar");
    await until(() => p.ev<boolean>(`!!${q(".day-plan button")} && document.activeElement === ${q(".day-plan button")}`), "foco de vuelta en el botón");

    await clickText(".day-plan button", "Planificar mi día");
    await until(() => p.ev<boolean>(`document.querySelectorAll(".day-plan .day-plan-row").length === 3`), "plan abierto de nuevo");
    await p.ev(`(() => {
      const row = [...document.querySelectorAll(".day-plan .day-plan-row")].find((li) => li.textContent.includes("Llamar al banco"));
      row.querySelector("input[type=checkbox]").click();
    })()`);
    assert.equal(await p.ev<boolean>(`[...document.querySelectorAll(".day-plan .day-plan-row")].find((li) => li.textContent.includes("Llamar al banco")).querySelector("input[type=checkbox]").checked`), false);

    await clickText(".day-plan button", "Guardar en el calendario");
    await until(() => planned().length === 2, "dos bloques guardados");
    assert.deepEqual(planned().map((i) => i.taskPath).sort(), [a.path, c.path].sort());
    assert.equal(planned().some((i) => i.taskPath === b.path), false, "la fila desmarcada no se guarda");
    await until(() => p.ev<boolean>(`${q(".toast")}?.textContent.includes("Plan guardado: 2 bloques.") && [...document.querySelectorAll(".toast button")].some((b) => b.textContent === "Deshacer")`), "aviso con Deshacer");

    await clickText(".toast button", "Deshacer");
    await until(() => planned().length === 0, "bloques deshechos");
  } finally {
    await page?.close().catch(() => undefined);
    await srv.close();
    j.close();
    cleanup();
    rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});
