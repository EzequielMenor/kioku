// El aviso de versión nueva se carga después de la primera pantalla: tiene que aparecer igual, sin «Cargando…» de por medio.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Kioku } from "../src/core/kioku.ts";
import { startServer } from "../src/server/server.ts";
import type { UpdateManager } from "../src/server/updates.ts";
import { WEB, browserSkip, launch, until } from "./cdp.ts";
import { tmpVault } from "./helpers.ts";

const KEY = "c".repeat(64);
const STATUS = {
  installed: { version: "0.13.0", commit: "a".repeat(40), shortCommit: "aaaaaaa", ref: "@stable", repo: "x/y", channel: "macos-app", installedAt: null },
  latest: { commit: "b".repeat(40), shortCommit: "bbbbbbb", title: "Kioku 9.9.9", date: "2026-12-23", url: "https://example.invalid/", version: "9.9.9" },
  checkedAt: null, updateAvailable: true, unknownInstalledCommit: false, canAutoUpdate: false, manualCommand: "", cannotAutoUpdateReason: null,
  phase: "idle", message: null, error: null, progress: null,
};

test("navegador · el aviso de versión nueva aparece tras cargar la página y lleva a sus detalles", { skip: browserSkip, timeout: 60_000 }, async () => {
  const vault = tmpVault();
  const j = await Kioku.open({ root: vault.root });
  const updates = { status: async () => STATUS, subscribe: () => () => {}, close: () => {} } as unknown as UpdateManager;
  const srv = await startServer(j, { port: 0, webDir: WEB, key: KEY, updates });
  const p = await launch(mkdtempSync(path.join(tmpdir(), "kioku-aviso-")));
  try {
    await p.send("Page.navigate", { url: `${srv.url}/?k=${KEY}#/hoy` });
    await until(() => p.ev<boolean>(`document.querySelector(".updatebar")?.textContent.includes("Hay una versión nueva de Kioku")`), "aviso de versión nueva");
    assert.equal(await p.ev<boolean>(`performance.getEntriesByType("resource").filter((r) => /update-panel/.test(r.name)).every((r) => r.startTime >= performance.getEntriesByType("navigation")[0].loadEventStart)`), true, "se pide después de cargar");
    await p.ev(`[...document.querySelectorAll(".updatebar button")].find((b) => b.textContent === "Detalles").click()`);
    await until(() => p.ev<boolean>(`location.hash === "#/ajustes/actualizaciones"`), "detalles en Ajustes");
  } finally { await p.close(); await srv.close(); j.close(); vault.cleanup(); }
});
