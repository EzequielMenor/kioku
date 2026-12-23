// El móvil espera a conocer su rol antes de montar componentes de escritorio y no pide endpoints prohibidos.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Kioku } from "../src/core/kioku.ts";
import { startServer } from "../src/server/server.ts";
import { loadOrCreateMobileKey } from "../src/server/key.ts";
import { WEB, browserSkip, launch, sleep, until } from "./cdp.ts";
import { tmpVault } from "./helpers.ts";

const KEY = "d".repeat(64);
const FORBIDDEN = ["/api/update/status", "/api/assistant/state", "/api/assistant/organize", "/api/assistant/conversation"];

test("navegador · móvil: la carga inicial espera al rol y no pide actualizaciones, estado, organizar ni conversación de escritorio", { skip: browserSkip, timeout: 60_000 }, async () => {
  const { root, cleanup } = tmpVault();
  const j = await Kioku.open({ root });
  await j.createNote({ title: "Nota móvil", body: "Hola\n" });
  const srv = await startServer(j, { port: 0, webDir: WEB, key: KEY });
  const p = await launch(mkdtempSync(path.join(tmpdir(), "kioku-mobile-role-")));
  const requests: string[] = [];
  try {
    await p.send("Network.enable");
    p.on("Network.requestWillBeSent", (params: { request?: { url?: string } }) => { if (params.request?.url) requests.push(new URL(params.request.url).pathname); });
    await p.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await p.send("Emulation.setTouchEmulationEnabled", { enabled: true });
    await p.send("Page.navigate", { url: `${srv.url}/?k=${loadOrCreateMobileKey(root)}#/bandeja` });
    await until(() => p.ev<boolean>(`localStorage.getItem("role") === "mobile" && !!document.querySelector("main .page")`), "pantalla móvil");
    await sleep(400);
    assert.ok(requests.includes("/api/session"), "espera a conocer el rol");
    for (const route of FORBIDDEN) assert.equal(requests.includes(route), false, `no debe pedir ${route}: ${requests.join(", ")}`);
    // Ajustes → Kio en móvil tampoco pide el estado completo del escritorio.
    requests.length = 0;
    await p.ev(`location.hash = "/ajustes/kio"`);
    await until(() => p.ev<boolean>(`!!document.querySelector(".settings") && document.body.textContent.includes("Apariencia de Kio")`), "ajustes Kio móvil");
    await sleep(400);
    assert.equal(requests.includes("/api/assistant/state"), false, `Ajustes móvil no pide estado: ${requests.join(", ")}`);
    assert.equal(requests.includes("/api/update/status"), false, `Ajustes móvil no pide actualizaciones: ${requests.join(", ")}`);
  } finally {
    await p.close(); await srv.close(); j.close(); cleanup();
  }
});
