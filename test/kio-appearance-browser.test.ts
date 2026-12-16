import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { Kioku } from "../src/core/kioku.ts";
import { startServer } from "../src/server/server.ts";
import { KIO_DESIGNS } from "../src/assistant/kio-appearance.ts";
import { browserSkip, launch, sleep, until, WEB } from "./cdp.ts";
import { tmpVault } from "./helpers.ts";

test("Ajustes de Kio: galería animada, estados de muestra y elección persistente", { skip: browserSkip, timeout: 60_000 }, async () => {
  const { root, cleanup } = tmpVault();
  const j = await Kioku.open({ root });
  const key = "a".repeat(64);
  const server = await startServer(j, { port: 0, webDir: WEB, key });
  const profile = mkdtempSync(path.join(tmpdir(), "kioku-appearance-"));
  let page: Awaited<ReturnType<typeof launch>> | undefined;
  try {
    page = await launch(profile);
    const browser = page;
    await browser.send("Page.navigate", { url: `${server.url}/?k=${key}#/ajustes/kio` });
    await until(() => browser.ev<boolean>(`!!document.querySelector('.kio-design input[value="star"]')`), "galería de Kio");
    const names = await browser.ev<string[]>(`[...document.querySelectorAll(".kio-design span")].map((span) => span.textContent)`);
    assert.deepEqual(names, Object.values(KIO_DESIGNS).map((design) => design.label));
    assert.equal(await browser.ev<string>(`document.querySelector(".kio-design input:checked").value`), "classic");

    const failedIcons = await browser.ev<string[]>(`(async () => {
      const ids = ${JSON.stringify(Object.keys(KIO_DESIGNS))};
      const results = await Promise.all(ids.map(async (id) => {
        const res = await fetch('/icons/kio/' + id + '.png');
        return res.ok ? null : (res.status + ' ' + id);
      }));
      return results.filter(Boolean);
    })()`);
    assert.deepEqual(failedIcons, [], "todos los iconos PNG deben cargar sin errores HTTP");

    const selectPreview = async (value: string) => {
      await browser.ev(`(() => {
        const state = document.querySelector(".kio-preview-state select");
        state.value = ${JSON.stringify(value)};
        state.dispatchEvent(new Event("change", { bubbles: true }));
      })()`);
    };
    const pixels = (id = "star") => browser.ev<string>(`document.querySelector('.kio-design canvas[data-appearance="${id}"]').toDataURL()`);

    for (const id of ["star", "cloud", "spy", "dragon"] as const) {
      await until(() => browser.ev<boolean>(`!!document.querySelector('.kio-design canvas[data-appearance="${id}"]')`), `icono ${id}`);
    }

    for (const [value, expectedState, expectedActivity] of [
      ["listening", "listening", ""],
      ["thinking", "thinking", ""],
      ["responding", "responding", ""],
      ["doze", "idle", "doze"],
      ["idle", "idle", ""],
    ] as const) {
      await selectPreview(value);
      await until(
        () => browser.ev<boolean>(`!!document.querySelector('.kio-design canvas[data-appearance="star"][data-state="${expectedState}"][data-activity="${expectedActivity}"]')`),
        `vista previa ${value}`,
      );
      for (const id of ["star", "cloud", "spy", "dragon"] as const) {
        const first = await pixels(id);
        await until(async () => (await pixels(id)) !== first, `animación activa en ${id}/${value}`);
      }
    }

    await browser.ev(`document.querySelector('.kio-design input[value="star"]').click()`);
    await until(() => browser.ev<boolean>(`!!document.querySelector('.kio-button canvas[data-appearance="star"]')`), "Kio usa el diseño elegido");

    const selectSize = async (value: string) => {
      await browser.ev(`(() => {
        const size = document.querySelector(".kio-size select");
        size.value = ${JSON.stringify(value)};
        size.dispatchEvent(new Event("change", { bubbles: true }));
      })()`);
    };
    assert.equal(await browser.ev<string>(`document.querySelector(".kio-size select").value`), "medium");
    assert.deepEqual(
      await browser.ev<[number, number]>(`[
        Math.round(document.querySelector('.kio-design canvas[data-appearance="star"]').getBoundingClientRect().width),
        Math.round(document.querySelector('.kio-button canvas').getBoundingClientRect().width)
      ]`),
      [96, 64],
    );
    await selectSize("xlarge");
    await until(
      () => browser.ev<boolean>(`
        document.querySelector(".kio")?.getAttribute("data-kio-size") === "xlarge"
        && Math.round(document.querySelector('.kio-design canvas[data-appearance="star"]').getBoundingClientRect().width) === 128
        && Math.round(document.querySelector('.kio-button canvas').getBoundingClientRect().width) === 108
      `),
      "Kio cambia a tamaño Extra grande",
    );

    await browser.ev(`document.querySelector(".kio-animate input").click()`);
    await until(() => browser.ev<boolean>(`!!document.querySelector('.kio-design canvas[data-animation="false"]')`), "animaciones desactivadas");
    await sleep(100);
    const still = await pixels("star");
    await sleep(200);
    assert.equal(await pixels("star"), still);

    await selectSize("large");
    await until(
      () => browser.ev<boolean>(`
        document.querySelector(".kio")?.getAttribute("data-kio-size") === "large"
        && document.querySelector('.kio-design canvas[data-appearance="star"]').width === Math.round(112 * devicePixelRatio)
      `),
      "redibuja el lienzo al cambiar de tamaño sin animación",
    );
    assert.ok((await pixels("star")).length > 100);

    await browser.send("Page.reload");
    await until(() => browser.ev<boolean>(`!!document.querySelector('.kio-design input[value="star"]:checked') && !document.querySelector(".kio-animate input").checked && document.querySelector(".kio-size select")?.value === "large"`), "elección guardada al recargar");
  } finally {
    await page?.close();
    await server.close();
    j.close();
    cleanup();
    rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});
