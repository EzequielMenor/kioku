import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Kioku } from "../src/core/kioku.ts";
import { startServer } from "../src/server/server.ts";
import { WEB, browserSkip, launch, until } from "./cdp.ts";
import { tmpVault } from "./helpers.ts";

test("Kio: activar sugerencias, recibir el mensaje en Hoy y continuar en su conversación", { skip: browserSkip, timeout: 45_000 }, async () => {
  const vault = tmpVault(), profile = tmpVault();
  const now = () => new Date("2026-12-17T10:00");
  const j = await Kioku.open({ root: vault.root, now });
  const answer = "¿Preparamos tu clase de fotografía de las 10:45?";
  const raw = `**Hoy** ${answer} [[Notas/Cámara|Cámara]]`;
  const srv = await startServer(j, {
    port: 0, webDir: WEB, routines: true, initiative: { now, notify: async () => {} },
    assistant: { engine: {
      available: async () => ({ ok: true }),
      ask: async (i) => ({ answer: i.session.origin === "initiative" ? raw : `Contexto: ${i.context}` }),
    } },
  });
  let page: Awaited<ReturnType<typeof launch>> | undefined;
  try {
    await j.calendar.create({ id: randomUUID(), title: "Fotografía", kind: "event", start: "2026-12-17T10:45", end: "2026-12-17T11:30" });
    page = await launch(profile.root);
    const { ev, send } = page;
    await send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
    await send("Page.navigate", { url: `${srv.url}/?k=${srv.key}#/asistente/rutinas` });
    const toggle = `[...document.querySelectorAll("label")].find(l => l.innerText.includes("Dejar que Kio me escriba"))?.querySelector("input")`;
    await until(() => ev<boolean>(`${toggle}?.checked === false`), "preferencia apagada");
    await ev(`${toggle}.click()`);
    await until(async () => (await srv.initiative.view()).enabled, "preferencia guardada");
    await ev(`location.hash = "/hoy"`);
    await until(() => ev<boolean>(`!!document.querySelector("main h1") && !document.body.innerText.includes("Encargos programados")`), "Hoy");
    await srv.initiative.tick();
    await until(() => ev<boolean>(`document.body.innerText.includes(${JSON.stringify(answer)})`), "mensaje sin recargar");
    assert.deepEqual(await ev(`(() => { const x = document.querySelector(".kio-nudge-text"); return [x.innerText.includes("**") || x.innerText.includes("[["), x.querySelectorAll("a").length, x.querySelector("strong, b")?.innerText]; })()`), [false, 1, "Hoy"], "con formato y enlace, como en el chat");
    await send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
    await until(() => ev<boolean>(`document.documentElement.scrollWidth <= innerWidth`), "mensaje en pantalla estrecha");
    await ev(`[...document.querySelectorAll("button")].find(b => b.innerText === "Responder a Kio").click()`);
    await until(() => ev<boolean>(`location.hash === "#/asistente" && document.querySelector(".chat")?.innerText.includes("fotografía")`), "hilo de sugerencias");
    assert.equal((await srv.companion.conversation()).id, "kio-iniciativa");
    const response = await ev<{ answer: string }>(`fetch("/api/assistant/ask", { method:"POST", headers:{"content-type":"application/json"}, body:JSON.stringify({message:"Sí"}) }).then(r => r.json())`);
    assert.ok(response.answer.includes(answer));
  } finally {
    await page?.close();
    await srv.close();
    j.close(); profile.cleanup(); vault.cleanup();
  }
});
