// Tamaño de los selectores en un Chromium real: la apariencia nativa (macOS/iOS) ignora padding y altura,
// así que cada select se dibuja sin ella y mide lo mismo que los campos y botones de su fila.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Kioku } from "../src/core/kioku.ts";
import { startServer } from "../src/server/server.ts";
import { WEB, browserSkip, launch, until } from "./cdp.ts";
import { tmpVault } from "./helpers.ts";

const KEY = "f".repeat(64);

const rowHeights = `[...document.querySelectorAll(".dbpanel .frow")].map((row) =>
  [...row.querySelectorAll("select, input, button")].map((e) => Math.round(e.getBoundingClientRect().height * 10) / 10))`;

test("selectores de consulta: filtros y orden a la altura de su fila; rutinas sin formulario", { skip: browserSkip, timeout: 60_000 }, async () => {
  const { root, cleanup } = tmpVault();
  const j = await Kioku.open({ root });
  const db = await j.createDatabase({ name: "Lecturas" });
  const srv = await startServer(j, { port: 0, webDir: WEB, key: KEY });
  const p = await launch(mkdtempSync(path.join(tmpdir(), "kioku-select-")));
  const click = (text: string) => p.ev<boolean>(`(() => { const b = [...document.querySelectorAll("button, a, [role=tab]")].find((e) => e.getBoundingClientRect().width > 0 && e.textContent.trim().startsWith(${JSON.stringify(text)})); b?.click(); return !!b; })()`);
  try {
    for (const [width, mobile] of [[1280, false], [390, true]] as const) {
      await p.send("Emulation.setDeviceMetricsOverride", { width, height: 900, deviceScaleFactor: 1, mobile });
      await p.send("Page.navigate", { url: `${srv.url}/?k=${KEY}#/bases/${db.path}` });
      await until(() => click("Filtrar y ordenar"), "panel de la vista");
      await until(() => click("+ Filtro"), "añadir filtro");
      await until(() => click("+ Orden"), "añadir orden");
      const rows = await until(async () => { const r = await p.ev<number[][]>(rowHeights); return r.length >= 2 ? r : null; }, "filas de filtro y orden");
      for (const row of rows) assert.ok(row.every((h) => h === row[0]), `${width}px · controles de la fila a la misma altura: ${row.join(", ")}`);
      const appearances = await p.ev<string[]>(`[...document.querySelectorAll("select")].map((s) => getComputedStyle(s).appearance)`);
      assert.ok(appearances.length > 0 && appearances.every((a) => a === "none"), `selects sin apariencia nativa: ${appearances.join(", ")}`);

      await p.send("Page.navigate", { url: `${srv.url}/?k=${KEY}#/asistente` });
      await until(() => click("Rutinas"), "pestaña de rutinas");
      await until(() => p.ev<boolean>(`document.body.innerText.includes("Dejar que Kio me escriba")`), "preferencia de sugerencias");
      assert.equal(await click("Nueva rutina"), false);
      assert.equal(await p.ev(`document.querySelector(".routine-form") === null`), true);
    }
  } finally { await p.close(); await srv.close(); j.close(); cleanup(); }
});
