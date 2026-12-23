// Selector de plantilla al crear nota en escritorio y móvil (JARV-50), con teclado, y privacidad de plantillas privadas.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Kioku } from "../src/core/kioku.ts";
import { loadOrCreateMobileKey } from "../src/server/key.ts";
import { startServer } from "../src/server/server.ts";
import { WEB, browserSkip, launch, until } from "./cdp.ts";
import { tmpVault } from "./helpers.ts";

const KEY = "b".repeat(64);
const FILES = {
  "Plantillas/Reunión.md": "---\ntags: [reunion]\n---\n# {{title}}\n\n{{date}} {{time}}\n",
  "Plantillas/Privada/Secreta.md": "---\n---\nSECRETA {{title}}\n",
  ".kioku/mobile.json": JSON.stringify({ exclude: ["Plantillas/Privada/"] }),
};

async function open(role: "full" | "mobile") {
  const { root, cleanup } = tmpVault(FILES);
  const j = await Kioku.open({ root });
  await j.setTemplatesConfig({ enabled: true });
  const srv = await startServer(j, { port: 0, webDir: WEB, key: KEY });
  const p = await launch(mkdtempSync(path.join(tmpdir(), "kioku-templates-")));
  if (role === "full") {
    await p.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 840, deviceScaleFactor: 1, mobile: false });
  } else {
    await p.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 780, deviceScaleFactor: 2, mobile: true });
    await p.send("Emulation.setTouchEmulationEnabled", { enabled: true });
  }
  const key = role === "full" ? KEY : loadOrCreateMobileKey(root);
  await p.send("Page.navigate", { url: `${srv.url}/?k=${key}#/notas` });
  return { p, j, root, done: async () => { await p.close(); await srv.close(); j.close(); cleanup(); } };
}

test("navegador · escritorio: Nueva nota ofrece plantillas, filtra privadas y crea desde plantilla con ratón y teclado", { skip: browserSkip, timeout: 90_000 }, async () => {
  const t = await open("full");
  try {
    await until(() => t.p.ev<boolean>(`!![...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "Nueva nota")`), "Nueva nota");
    await t.p.ev(`[...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "Nueva nota").click()`);
    await until(() => t.p.ev<boolean>(`!!document.querySelector(".template-picker")`), "selector de plantilla");
    const labels = await t.p.ev<string[]>(`[...document.querySelectorAll(".template-picker .template-option")].map((b) => b.textContent ?? "")`);
    assert.ok(labels.some((x) => x.includes("En blanco")));
    assert.ok(labels.some((x) => x.includes("Reunión")));
    assert.ok(labels.some((x) => x.includes("Secreta")), "en el ordenador se ven todas las plantillas activas");
    await until(() => t.p.ev<boolean>(`document.activeElement?.matches(".template-picker input")`), "foco en el título", 2000);
    await t.p.send("Input.insertText", { text: "Reunión con Ana" });
    await t.p.ev(`[...document.querySelectorAll(".template-picker .template-option")].find((b) => b.textContent.includes("Reunión")).click()`);
    await until(() => t.p.ev<boolean>(`decodeURIComponent(location.hash).endsWith("/Notas/Reunión con Ana.md") && !!document.querySelector(".note-reading")`), "nota desde plantilla abierta");
    assert.equal(existsSync(path.join(t.root, "Notas/Reunión con Ana.md")), true);
    const text = readFileSync(path.join(t.root, "Notas/Reunión con Ana.md"), "utf8");
    assert.match(text, /# Reunión con Ana/);
    assert.match(text, /tags:\n\s+- reunion/);

    // Teclado: flechas hasta la plantilla, Enter la elige y crea la nota.
    await t.p.ev(`location.hash = "#/notas"`);
    await until(() => t.p.ev<boolean>(`!![...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "Nueva nota")`), "volver a Notas");
    await t.p.ev(`(() => { const b = [...document.querySelectorAll("button")].find((x) => x.textContent.trim() === "Nueva nota"); b.focus(); b.click(); })()`);
    await until(() => t.p.ev<boolean>(`document.activeElement?.matches(".template-picker input")`), "selector con teclado", 2000);
    const key = async (name: string, code: string, windowsVirtualKeyCode: number) => {
      await t.p.send("Input.dispatchKeyEvent", { type: "keyDown", key: name, code, windowsVirtualKeyCode });
      await t.p.send("Input.dispatchKeyEvent", { type: "keyUp", key: name, code, windowsVirtualKeyCode });
    };
    // Tab no sale del diálogo y Escape devuelve el foco al botón que lo abrió.
    for (let i = 0; i < 12; i++) {
      await key("Tab", "Tab", 9);
      assert.equal(await t.p.ev<boolean>(`!!document.activeElement?.closest(".template-picker")`), true, `Tab ${i + 1} dentro del diálogo`);
    }
    await key("Escape", "Escape", 27);
    await until(() => t.p.ev<boolean>(`!document.querySelector(".template-picker") && document.activeElement?.textContent?.trim() === "Nueva nota"`), "foco de vuelta en Nueva nota");
    await t.p.ev(`document.activeElement.click()`);
    await until(() => t.p.ev<boolean>(`document.activeElement?.matches(".template-picker input")`), "selector otra vez", 2000);
    await t.p.send("Input.insertText", { text: "Nota teclado" });
    await key("ArrowDown", "ArrowDown", 40); // En blanco
    await key("ArrowDown", "ArrowDown", 40); // Secreta (orden por ruta)
    await key("ArrowDown", "ArrowDown", 40); // Reunión
    assert.equal(await t.p.ev<boolean>(`document.activeElement?.textContent?.includes("Reunión")`), true);
    await key("Enter", "Enter", 13);
    await until(() => t.p.ev<boolean>(`decodeURIComponent(location.hash).endsWith("/Notas/Nota teclado.md") && !!document.querySelector(".note-reading")`), "nota creada con teclado");
    assert.match(readFileSync(path.join(t.root, "Notas/Nota teclado.md"), "utf8"), /# Nota teclado/);
  } finally { await t.done(); }
});

test("navegador · móvil: Nueva nota ofrece solo las plantillas visibles y crea desde una de ellas", { skip: browserSkip, timeout: 90_000 }, async () => {
  const t = await open("mobile");
  try {
    await until(() => t.p.ev<boolean>(`!![...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "Nueva nota")`), "Nueva nota móvil");
    await t.p.ev(`[...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "Nueva nota").click()`);
    await until(() => t.p.ev<boolean>(`!!document.querySelector(".template-picker")`), "selector móvil");
    const labels = await t.p.ev<string[]>(`[...document.querySelectorAll(".template-picker .template-option")].map((b) => b.textContent ?? "")`);
    assert.ok(labels.some((x) => x.includes("En blanco")));
    assert.ok(labels.some((x) => x.includes("Reunión")));
    assert.ok(!labels.some((x) => /Secreta/.test(x)), "no ve la plantilla privada");
    await t.p.ev(`document.querySelector(".template-picker input").value = "Reunión móvil"; document.querySelector(".template-picker input").dispatchEvent(new Event("input", { bubbles: true }))`);
    await t.p.ev(`[...document.querySelectorAll(".template-picker .template-option")].find((b) => b.textContent.includes("Reunión")).click()`);
    await until(() => t.p.ev<boolean>(`decodeURIComponent(location.hash).endsWith("/Notas/Reunión móvil.md") && !!document.querySelector(".note-reading")`), "nota móvil desde plantilla");
    assert.match(readFileSync(path.join(t.root, "Notas/Reunión móvil.md"), "utf8"), /# Reunión móvil/);
  } finally { await t.done(); }
});

test("navegador · Ajustes · Plantillas permite activar de forma explícita sin esconder notas antes", { skip: browserSkip, timeout: 90_000 }, async () => {
  const { root, cleanup } = tmpVault({ "Plantillas/Mía.md": "---\ntype: note\n---\nNota mía.\n" });
  const j = await Kioku.open({ root });
  const srv = await startServer(j, { port: 0, webDir: WEB, key: KEY });
  const p = await launch(mkdtempSync(path.join(tmpdir(), "kioku-templates-settings-")));
  try {
    await p.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 840, deviceScaleFactor: 1, mobile: false });
    await p.send("Page.navigate", { url: `${srv.url}/?k=${KEY}#/ajustes/plantillas` });
    await until(() => p.ev<boolean>(`document.body.textContent.includes("Plantillas de nota y diario")`), "ajustes de plantillas");
    assert.equal(await p.ev<boolean>(`document.body.textContent.includes("siguen siendo notas normales")`), true);
    await p.ev(`[...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "Activar plantillas").click()`);
    await until(() => p.ev<boolean>(`document.body.textContent.includes("Activadas en")`), "activadas");
    await until(() => p.ev<boolean>(`!!document.querySelector(".templates-list a")`), "lista de plantillas");
    assert.deepEqual(j.index.listNotes().filter((n) => n.path.startsWith("Plantillas/")), []);
    await p.ev(`[...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "Nueva plantilla").click()`);
    await until(() => p.ev<boolean>(`!!document.activeElement?.closest("[role=alertdialog]") && document.activeElement.matches("input")`), "pide el nombre");
    await p.send("Input.insertText", { text: "Viaje" });
    await p.ev(`[...document.querySelectorAll("[role=alertdialog] button")].find((b) => b.textContent.trim() === "Crear").click()`);
    await until(() => p.ev<boolean>(`decodeURIComponent(location.hash).endsWith("/Plantillas/Viaje.md")`), "plantilla nueva abierta");
    assert.equal(existsSync(path.join(root, "Plantillas/Viaje.md")), true);
  } finally { await p.close(); await srv.close(); j.close(); cleanup(); }
});
