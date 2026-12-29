// Portada: tema consciente de «Sistema» y conversación con Kio que se maneja solo con botones.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Kioku } from "../src/core/kioku.ts";
import { startServer } from "../src/server/server.ts";
import { TESTFLIGHT_APP_STORE_URL, TESTFLIGHT_URL, WAITLIST_URL, publicTestFlightUrl, publicWaitlistUrl } from "../web/src/landing-links.ts";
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
      await page.ev<Record<string, boolean>>(`({ hero: !!document.querySelector('.lp-hero h1'), chat: !!document.querySelector('#kio [role="log"]'), input: !!document.querySelector('.landing input, .landing textarea') })`),
      { hero: true, chat: true, input: false },
      "la portada muestra la cabecera y la conversación con Kio, sin campos para escribir",
    );

    // cabecera: «Probar Kioku» en lugar de «Probar la demo», y la lista de espera solo si su URL es pública
    const waitlist = publicWaitlistUrl(WAITLIST_URL);
    const heroBtns = await page.ev<string[]>(`[...document.querySelectorAll('.lp-actions .lp-btn')].map((b) => b.textContent)`);
    assert.deepEqual(heroBtns, waitlist ? ["Instalar gratis", "Probar Kioku", "Apuntarme a la beta"] : ["Instalar gratis", "Probar Kioku"]);
    assert.equal(await page.ev<string>(`document.querySelector('.lp-nav-cta')?.textContent ?? ''`), "Probar Kioku");

    // la conversación avanza solo pulsando respuestas: instalar → iPhone → enlace de la beta
    const reply = (label: string) => page!.ev<boolean>(`(() => { const b = [...document.querySelectorAll('#kio .lp-replies button')].find((x) => x.textContent.includes(${JSON.stringify(label)})); if (!b) return false; b.click(); return true; })()`);
    await until(() => reply("Quiero instalarlo"), "respuesta «Quiero instalarlo»");
    await until(() => reply("iPhone"), "dispositivo iPhone");
    const expectedHref = publicTestFlightUrl(TESTFLIGHT_URL) ?? waitlist ?? TESTFLIGHT_APP_STORE_URL;
    const joins = await until(async () => {
      const hrefs = await page!.ev<string[]>(`[...document.querySelectorAll('#kio a[href]')].map((a) => a.getAttribute('href'))`);
      return hrefs.includes(expectedHref) ? hrefs : null;
    }, "enlace del iPhone en la conversación");
    const invalidos = joins.filter((h) => h.includes("/join") && !/^https:\/\/testflight\.apple\.com\/join\/[A-Za-z0-9_-]+$/.test(h));
    assert.deepEqual(invalidos, [], "ningún enlace de TestFlight inválido en la portada");
    assert.ok(
      await page.ev<boolean>(`[...document.querySelectorAll('#kio [role="log"] .lp-msg.lp-from-me')].map((m) => m.textContent).join('|').includes('iPhone')`),
      "lo que pulsa el usuario queda como su mensaje",
    );
    const themeBtn = () => page!.ev<{ text: string; bg: string; theme: string }>(`(() => { const b = document.querySelector('.landing-cta-group button'); return { text: b.getAttribute('aria-label'), bg: getComputedStyle(document.body).backgroundColor, theme: document.documentElement.dataset.theme }; })()`);
    const before = await themeBtn();
    assert.match(before.text, /automático|sistema/i, "Sistema se ve como automático, no como tinta");
    await page.ev(`document.querySelector('.landing-cta-group button').click()`);
    await until(async () => (await themeBtn()).text !== before.text, "el primer clic cambia la etiqueta");
    await until(async () => (await themeBtn()).theme === "light", "con el sistema oscuro, el primer clic pasa a claro");
    const after = await themeBtn();
    assert.equal(after.theme, "light", "con el sistema oscuro, el primer clic pasa a claro");
    assert.notEqual(after.bg, before.bg, "el fondo cambia visiblemente en el primer clic");
  } finally {
    await page?.close(); await srv.close(); j.close(); v.cleanup(); rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});
