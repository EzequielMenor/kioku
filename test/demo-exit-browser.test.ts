// Salir de la demo en un host con Kioku real: limpia la marca, el transporte y la URL, y vuelve a los datos propios.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Kioku } from "../src/core/kioku.ts";
import { startServer } from "../src/server/server.ts";
import { WEB, browserSkip, launch, until } from "./cdp.ts";
import { tmpVault } from "./helpers.ts";

const KEY = "e".repeat(64);

test("demo: «Salir de la demo» vuelve a datos reales y recargar ya no reactiva la demo", { skip: browserSkip, timeout: 60_000 }, async () => {
  const v = tmpVault();
  const j = await Kioku.open({ root: v.root });
  await j.createNote({ title: "Nota real de la bóveda", type: "note", body: "Esto es de verdad.\n" });
  const srv = await startServer(j, { port: 0, webDir: WEB, key: KEY });
  const profile = mkdtempSync(path.join(tmpdir(), "kioku-demo-exit-"));
  let page: Awaited<ReturnType<typeof launch>> | undefined;
  try {
    page = await launch(profile);
    await page.send("Page.navigate", { url: `${srv.url}/?k=${KEY}&demo=1#/hoy` });
    await until(() => page!.ev<boolean>(`!!document.querySelector('.demobar') && document.body.textContent.includes('Modo demo')`), "barra de demo");
    assert.equal(await page.ev<boolean>(`[...document.querySelectorAll('.demobar button')].some((b) => b.textContent.trim() === "Salir de la demo")`), true, "hay salida visible");
    await page.ev(`[...document.querySelectorAll('.demobar button')].find((b) => b.textContent.trim() === "Salir de la demo").click()`);
    await until(() => page!.ev<boolean>(`!document.querySelector('.demobar')`), "la demo se cierra");
    const state = await page.ev<{ hash: string; search: string; stored: string | null }>(`({ hash: location.hash, search: location.search, stored: localStorage.getItem("kioku.demo.active") })`);
    assert.equal(state.stored, null, "se borra la marca persistente");
    assert.doesNotMatch(state.search, /demo=1/, "la URL ya no reactiva la demo");
    await page.ev(`location.hash = "/notas"`);
    await until(() => page!.ev<boolean>(`document.body.textContent.includes("Nota real de la bóveda")`), "datos reales tras salir");
    assert.equal(await page.ev<boolean>(`document.body.textContent.includes("Filosofía Local-First")`), false, "no quedan datos de ejemplo");
    await page.send("Page.reload");
    await until(() => page!.ev<boolean>(`!!document.querySelector('.shell')`), "recarga real");
    assert.equal(await page.ev<boolean>(`!!document.querySelector('.demobar')`), false, "recargar no vuelve a entrar en demo");
  } finally {
    await page?.close(); await srv.close(); j.close(); v.cleanup(); rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});
