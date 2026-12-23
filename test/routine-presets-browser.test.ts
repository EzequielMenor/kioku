// Kio → Rutinas: las tres rutinas listas aparecen apagadas, se activan con el botón de siempre y «Ejecutar ahora»
// deja el resumen en Hoy (sin modelo real: el motor no está disponible y sale el resumen calculado en código).
import { test } from "node:test";
import assert from "node:assert/strict";
import { Kioku } from "../src/core/kioku.ts";
import { startServer } from "../src/server/server.ts";
import { WEB, browserSkip, launch, until } from "./cdp.ts";
import { tmpVault } from "./helpers.ts";

test("Kio → Rutinas: activar y ejecutar la revisión semanal muestra el resumen en Hoy", { skip: browserSkip, timeout: 45_000 }, async () => {
  const vault = tmpVault(), profile = tmpVault();
  const now = () => new Date("2026-12-20T10:00");
  const j = await Kioku.open({ root: vault.root, now });
  const srv = await startServer(j, {
    port: 0, webDir: WEB, routines: true, initiative: { now, notify: async () => {} },
    assistant: { engine: { available: async () => ({ ok: false }), ask: async () => ({ answer: "" }) } },
  });
  let page: Awaited<ReturnType<typeof launch>> | undefined;
  try {
    await j.createTask({ title: "Comprar sal", due: "2026-12-19" });
    await j.capture("Idea para el huerto", { natural: true });
    page = await launch(profile.root);
    const { ev, send } = page;
    await send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
    await send("Page.navigate", { url: `${srv.url}/?k=${srv.key}#/asistente/rutinas` });
    await until(() => ev<boolean>(`document.body.innerText.includes("Rutinas listas para activar")`), "sección de rutinas listas");
    await until(() => ev<boolean>(`document.querySelectorAll("li.card").length >= 3`), "las tres rutinas cargadas");
    const cards = await ev<string[]>(`[...document.querySelectorAll("li.card")].map((li) => li.innerText)`);
    assert.equal(cards.filter((t) => /Revisión semanal|Resumen de la semana|Proyectos parados/.test(t)).length, 3);
    assert.ok(cards.some((t) => t.includes("Cada lunes resume lo hecho, lo que quedó pendiente, los proyectos parados y la Bandeja.")));
    const clickIn = (title: string, label: string) => ev<boolean>(`(() => {
      const card = [...document.querySelectorAll("li.card")].find((li) => li.innerText.includes(${JSON.stringify(title)}));
      const b = card && [...card.querySelectorAll("button")].find((x) => x.innerText.trim() === ${JSON.stringify(label)});
      b?.click();
      return !!b;
    })()`);
    await until(() => clickIn("Revisión semanal", "Activar"), "botón Activar");
    await until(() => ev<boolean>(`(() => { const c = [...document.querySelectorAll("li.card")].find((li) => li.innerText.includes("Revisión semanal")); return !!c && c.innerText.includes("Pausar") && c.innerText.includes("Ejecutar ahora"); })()`), "rutina activada");
    await until(() => clickIn("Revisión semanal", "Ejecutar ahora"), "botón Ejecutar ahora");
    await until(async () => {
      const r = await fetch(`${srv.url}/api/assistant/initiative`, { headers: { "x-kioku-key": srv.key } });
      const v = await r.json() as { text?: string };
      return v.text?.includes("Revisión semanal") && v.text.includes("Comprar sal") ? v.text : null;
    }, "mensaje de revisión semanal");
    await ev(`location.hash = "/hoy"`);
    await until(() => ev<boolean>(`document.body.innerText.includes("Revisión semanal") && document.body.innerText.includes("Comprar sal")`), "resumen visible en Hoy");
    assert.equal(j.index.getNote("Tareas/Comprar sal.md")?.fm.status, "todo", "no cambia nada sin aprobación");
  } finally {
    await page?.close();
    await srv.close();
    j.close(); profile.cleanup(); vault.cleanup();
  }
});
