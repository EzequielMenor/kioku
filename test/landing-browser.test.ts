// Portada: tema consciente de «Sistema» y modal de Kioku Cloud accesible.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Kioku } from "../src/core/kioku.ts";
import { startServer } from "../src/server/server.ts";
import { WEB, browserSkip, launch, until } from "./cdp.ts";
import { tmpVault } from "./helpers.ts";

const KEY = "c".repeat(64);

test("portada: el primer clic en tema con Sistema cambia el aspecto y Esc cierra Kioku Cloud", { skip: browserSkip, timeout: 60_000 }, async () => {
  const v = tmpVault();
  const j = await Kioku.open({ root: v.root });
  const srv = await startServer(j, { port: 0, webDir: WEB, key: KEY });
  const profile = mkdtempSync(path.join(tmpdir(), "kioku-landing-browser-"));
  let page: Awaited<ReturnType<typeof launch>> | undefined;
  try {
    page = await launch(profile);
    await page.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
    await page.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "dark" }] });
    await page.send("Page.navigate", { url: `${srv.url}/?k=${KEY}#/inicio` });
    await until(() => page!.ev<boolean>(`!!document.querySelector('.landing') && !!document.querySelector('.landing-cta-group button')`), "portada");
    assert.deepEqual(
      await page.ev<Record<string, boolean>>(`({ novedades: !!document.querySelector('#novedades'), iphone: !!document.querySelector('#iphone'), instalar: !!document.querySelector('#instalar'), cloud: !!document.querySelector('#cloud') })`),
      { novedades: true, iphone: true, instalar: true, cloud: true },
      "la portada muestra novedades, iPhone, instalación y Kioku Cloud",
    );
    const invalidos = await page.ev<string[]>(`[...document.querySelectorAll('#iphone a[href*="testflight.apple.com/join"]')].map((a) => a.getAttribute('href')).filter((h) => !/^https:\\/\\/testflight\\.apple\\.com\\/join\\/[A-Za-z0-9_-]+$/.test(h))`);
    assert.deepEqual(invalidos, [], "ningún enlace de TestFlight inválido en la portada");
    const themeBtn = () => page!.ev<{ text: string; bg: string; theme: string }>(`(() => { const b = document.querySelector('.landing-cta-group button'); return { text: b.textContent.trim(), bg: getComputedStyle(document.body).backgroundColor, theme: document.documentElement.dataset.theme }; })()`);
    const before = await themeBtn();
    assert.match(before.text, /automático|sistema/i, "Sistema se ve como automático, no como tinta");
    await page.ev(`document.querySelector('.landing-cta-group button').click()`);
    await until(async () => (await themeBtn()).text !== before.text, "el primer clic cambia la etiqueta");
    await until(async () => (await themeBtn()).theme === "light", "con el sistema oscuro, el primer clic pasa a claro");
    const after = await themeBtn();
    assert.equal(after.theme, "light", "con el sistema oscuro, el primer clic pasa a claro");
    assert.notEqual(after.bg, before.bg, "el fondo cambia visiblemente en el primer clic");

    await page.ev(`[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Más información').click()`);
    await until(() => page!.ev<boolean>(`!!document.querySelector('[aria-label="Sobre Kioku Cloud"]')`), "modal de Kioku Cloud");
    await page.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape" });
    await page.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape" });
    await until(() => page!.ev<boolean>(`!document.querySelector('[aria-label="Sobre Kioku Cloud"]')`), "Esc cierra el modal");
    const focus = await page.ev<string>(`document.activeElement?.textContent?.trim() ?? ""`);
    assert.equal(focus, "Más información", "el foco vuelve al botón que abrió el modal");
  } finally {
    await page?.close(); await srv.close(); j.close(); v.cleanup(); rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});
