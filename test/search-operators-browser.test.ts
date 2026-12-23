// JARV-52: interfaz del buscador con operadores: autocompletado con teclado, chips que se quitan, ayuda y móvil sin privado.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Kioku } from "../src/core/kioku.ts";
import { startServer } from "../src/server/server.ts";
import { loadOrCreateMobileKey } from "../src/server/key.ts";
import { WEB, browserSkip, launch, until } from "./cdp.ts";
import { tmpVault } from "./helpers.ts";

const KEY = "b".repeat(64);
const FM = (extra: string) => `---\ntype: note\n${extra}---\n`;

async function fixture(opts: { mobile: boolean; width: number; height: number }) {
  const vault = tmpVault({
    "Recursos/Lectura Noviembre.md": FM("tags: [lectura]\ncreated: 2026-11-10T09:00:00.000Z\n") + "# Lectura Noviembre\nUn capítulo sobre el huerto.\n",
    "Recursos/Lectura Octubre.md": FM("tags: [lectura]\ncreated: 2026-10-10T09:00:00.000Z\n") + "# Lectura Octubre\ncapítulo antiguo.\n",
    "Recursos/Sin etiqueta.md": FM("created: 2026-11-15T09:00:00.000Z\n") + "# Sin etiqueta\ncapítulo sin etiqueta.\n",
    "Privado/Secreto.md": FM("tags: [lectura, secreto]\ncreated: 2026-11-11T09:00:00.000Z\n") + "# Secreto privado\ncapítulo privado.\n",
    "Notas/Dos puntos.md": FM('title: "Reunión: presupuesto"\ncreated: 2026-11-10T09:00:00.000Z\n') + "# Reunión: presupuesto\ncapítulo con dos puntos.\n",
  });
  mkdirSync(path.join(vault.root, ".kioku"), { recursive: true });
  writeFileSync(path.join(vault.root, ".kioku", "mobile.json"), JSON.stringify({ exclude: ["Privado/"] }));
  const j = await Kioku.open({ root: vault.root });
  const srv = await startServer(j, { port: 0, webDir: WEB, key: KEY });
  const p = await launch(mkdtempSync(path.join(tmpdir(), "kioku-search-ops-")));
  await p.send("Emulation.setDeviceMetricsOverride", { width: opts.width, height: opts.height, deviceScaleFactor: 1, mobile: opts.mobile });
  if (opts.mobile) await p.send("Emulation.setTouchEmulationEnabled", { enabled: true });
  const token = opts.mobile ? loadOrCreateMobileKey(vault.root) : KEY;
  await p.send("Page.navigate", { url: `${srv.url}/?k=${token}#/hoy` });
  const ev = p.ev.bind(p);
  const fill = (sel: string, text: string) => ev(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); el.value = ${JSON.stringify(text)}; el.dispatchEvent(new Event("input", { bubbles: true })); el.focus(); })()`);
  const openPalette = async () => {
    if (opts.mobile) {
      await until(() => ev<boolean>(`!!document.querySelector(".bottomnav")`), "barra móvil");
      await ev(`[...document.querySelectorAll(".bottomnav button")].pop().click()`);
      await until(() => ev<boolean>(`!!document.querySelector(".sheet-list button")`), "menú móvil");
      await ev(`document.querySelector(".sheet-list button").click()`);
    } else {
      await until(() => ev<boolean>(`!!document.querySelector(".side-search")`), "buscador lateral");
      await ev(`document.querySelector(".side-search").click()`);
    }
    await until(() => ev<boolean>(`!!document.querySelector(".palette input")`), "paleta abierta");
  };
  const done = async () => { await p.close(); await srv.close(); j.close(); vault.cleanup(); };
  return { p, j, ev, fill, openPalette, done };
}

test("navegador · buscador: operadores, chips que se quitan, ayuda y autocompletado con teclado", { skip: browserSkip, timeout: 90_000 }, async () => {
  const f = await fixture({ mobile: false, width: 1440, height: 900 });
  try {
    await f.openPalette();
    await f.fill(".palette input", 'tag:lectura después:2026-11 "capítulo"');
    await until(() => f.ev<boolean>(`document.querySelector(".palette .plist")?.textContent.includes("Lectura Noviembre")`), "resultado con operadores");
    assert.equal(await f.ev<boolean>(`document.querySelector(".palette .plist")?.textContent.includes("Lectura Octubre")`), false, "octubre queda fuera");
    assert.equal(await f.ev<number>(`document.querySelectorAll(".search-chips .search-chip").length`), 3, "tres chips visibles");
    await f.ev(`document.querySelector('[aria-label="Ayuda de operadores"]').click()`);
    await until(() => f.ev<boolean>(`!!document.querySelector(".search-help")`), "ayuda abierta");
    const help = await f.ev<string>(`document.querySelector(".search-help")?.textContent ?? ""`);
    assert.match(help, /tag:/);
    assert.match(help, /después:/);
    assert.match(help, /created/);
    assert.match(help, /modificación/);
    await f.ev(`document.querySelector('[aria-label="Ayuda de operadores"]').click()`);
    await until(() => f.ev<boolean>(`!document.querySelector(".search-help")`), "ayuda cerrada");

    // Quitar el chip de etiqueta reescribe la consulta sin perder los demás operadores.
    await f.ev(`document.querySelector('[aria-label="Quitar tag:lectura"]').click()`);
    await until(async () => await f.ev<string>(`document.querySelector(".palette input").value`) === 'después:2026-11 "capítulo"', "chip quitado");
    await until(() => f.ev<boolean>(`document.querySelector(".palette .plist")?.textContent.includes("Sin etiqueta")`), "resultado sin etiqueta");

    // Autocompletado de valores con teclado: escribir prefijo, bajar y aceptar con Enter.
    await f.fill(".palette input", "tag:le");
    await until(() => f.ev<boolean>(`!!document.querySelector(".palette-suggestions") && document.querySelector(".palette-suggestions").textContent.includes("lectura")`), "sugerencia de etiqueta");
    await f.p.send("Input.dispatchKeyEvent", { type: "keyDown", key: "ArrowDown", code: "ArrowDown", windowsVirtualKeyCode: 40 });
    await f.p.send("Input.dispatchKeyEvent", { type: "keyUp", key: "ArrowDown", code: "ArrowDown", windowsVirtualKeyCode: 40 });
    await f.p.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
    await f.p.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
    await until(async () => /^tag:lectura\s/.test(await f.ev<string>(`document.querySelector(".palette input").value`)), "sugerencia aceptada con Enter");

    // Un título con dos puntos pegado se busca como texto normal, sin aviso de operador desconocido.
    await f.fill(".palette input", "Reunión: presupuesto");
    await until(() => f.ev<boolean>(`document.querySelector(".palette .plist")?.textContent.includes("Reunión: presupuesto")`), "título con dos puntos encontrado");
    assert.equal(await f.ev<boolean>(`!!document.querySelector(".palette .search-notices")`), false, "sin aviso innecesario");
    assert.equal(await f.ev<number>(`document.querySelectorAll(".search-chips .search-chip").length`), 0);

    // También completa nombres de operador.
    await f.fill(".palette input", "pat");
    await until(() => f.ev<boolean>(`document.querySelector(".palette-suggestions")?.textContent.includes("path:")`), "sugerencia de operador");
    assert.equal(await f.ev<number>(`document.querySelectorAll(".search-chips .search-chip").length`), 0, "un prefijo a medio escribir no es chip");
    const press = async (key: string, code: number) => { for (const type of ["keyDown", "keyUp"]) await f.p.send("Input.dispatchKeyEvent", { type, key, code: key, windowsVirtualKeyCode: code }); };
    await press("Tab", 9);
    await until(async () => await f.ev<string>(`document.querySelector(".palette input").value`) === "path:", "Tab completa el operador");

    // «ca» es el principio de «carpeta:», pero también de lo que se busca: Intro abre el resultado, como siempre.
    await f.fill(".palette input", "sin et");
    await until(() => f.ev<boolean>(`document.querySelector(".palette .plist li.sel")?.textContent.includes("Sin etiqueta")`), "resultado elegido");
    await until(() => f.ev<boolean>(`document.querySelector(".palette-suggestions") === null || !document.querySelector(".palette-suggestions .sel")`), "sin sugerencia elegida");
    await f.fill(".palette input", "etiqueta ca");
    await until(() => f.ev<boolean>(`document.querySelector(".palette-suggestions")?.textContent.includes("carpeta:") && document.querySelector(".palette .plist li.sel")?.textContent.includes("Sin etiqueta")`), "sugerencia y resultado a la vez");
    await press("Enter", 13);
    await until(() => f.ev<boolean>(`decodeURIComponent(location.hash).includes("Sin etiqueta") && !document.querySelector(".palette")`), "Intro abre la nota");
    await f.openPalette();

    // 1440×900 en claro y oscuro: la paleta cabe sin desbordar.
    for (const theme of ["light", "dark"]) {
      await f.ev(`document.documentElement.dataset.theme = ${JSON.stringify(theme)}`);
      const box = await f.ev<{ left: number; right: number; top: number; bottom: number; sw: number; cw: number }>(`(() => {
        const d = document.querySelector(".palette"); const r = d.getBoundingClientRect();
        return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth };
      })()`);
      assert.ok(box.left >= 0 && box.right <= 1440 && box.top >= 0 && box.bottom <= 900, `${theme}: ${JSON.stringify(box)}`);
      assert.ok(box.sw <= box.cw + 1, `${theme}: sin scroll horizontal`);
    }
  } finally { await f.done(); }
});

test("navegador · móvil 390×844: operadores, chips, ayuda y autocompletado sin ver lo privado", { skip: browserSkip, timeout: 90_000 }, async () => {
  const f = await fixture({ mobile: true, width: 390, height: 844 });
  try {
    await f.openPalette();
    await f.fill(".palette input", 'tag:lectura después:2026-11 "capítulo"');
    await until(() => f.ev<boolean>(`document.querySelector(".palette .plist")?.textContent.includes("Lectura Noviembre")`), "resultado móvil");
    assert.equal(await f.ev<boolean>(`document.querySelector(".palette").textContent.includes("Secreto privado")`), false, "sin privados en resultados");
    assert.equal(await f.ev<number>(`document.querySelectorAll(".search-chips .search-chip").length`), 3);
    await f.ev(`document.querySelector('[aria-label="Ayuda de operadores"]').click()`);
    await until(() => f.ev<boolean>(`!!document.querySelector(".search-help")`), "ayuda móvil");
    assert.match(await f.ev<string>(`document.querySelector(".search-help")?.textContent ?? ""`), /después:/);
    await f.ev(`document.querySelector('[aria-label="Ayuda de operadores"]').click()`);

    // El autocompletado de etiquetas no ofrece ni cuenta la etiqueta privada.
    await f.fill(".palette input", "tag:");
    await until(() => f.ev<boolean>(`!!document.querySelector(".palette-suggestions")`), "sugerencias de etiquetas móvil");
    const tagsText = await f.ev<string>(`document.querySelector(".palette-suggestions").textContent`);
    assert.match(tagsText, /lectura/);
    assert.doesNotMatch(tagsText, /secreto/i, "la etiqueta privada no aparece");
    const lecturaOption = await f.ev<string>(`[...document.querySelectorAll(".palette-suggestions [role=option]")].find((o) => o.textContent.includes("lectura"))?.textContent ?? ""`);
    assert.match(lecturaOption, /2/, `solo cuenta las dos notas visibles: ${lecturaOption}`);
    assert.doesNotMatch(lecturaOption, /\b3\b/);

    // Y el de carpetas tampoco nombra la privada.
    await f.fill(".palette input", "path:");
    await until(() => f.ev<boolean>(`!!document.querySelector(".palette-suggestions")`), "sugerencias de carpetas móvil");
    const pathsText = await f.ev<string>(`document.querySelector(".palette-suggestions").textContent`);
    assert.match(pathsText, /Recursos/);
    assert.doesNotMatch(pathsText, /Privado/i);

    // Teclado: bajar y aceptar una carpeta.
    await f.fill(".palette input", "path:Rec");
    await until(() => f.ev<boolean>(`!!document.querySelector(".palette-suggestions")`), "sugerencia de carpeta");
    await f.p.send("Input.dispatchKeyEvent", { type: "keyDown", key: "ArrowDown", code: "ArrowDown", windowsVirtualKeyCode: 40 });
    await f.p.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
    await until(async () => /^path:Recursos\s/.test(await f.ev<string>(`document.querySelector(".palette input").value`)), "carpeta aceptada");

    // Consulta de algo solo privado: sin resultados y sin filtración.
    await f.fill(".palette input", "tag:secreto");
    await until(() => f.ev<boolean>(`document.querySelector(".palette-status")?.textContent.includes("Sin resultados")`), "sin resultados privado");
    assert.equal(await f.ev<boolean>(`document.querySelector(".palette").textContent.includes("Secreto privado")`), false);

    // 390×844 claro y oscuro: la paleta, chips y ayuda caben; sin scroll horizontal.
    await f.fill(".palette input", 'tag:lectura después:2026-11 "capítulo"');
    await until(() => f.ev<boolean>(`!!document.querySelector(".palette .plist")`), "resultados para medir");
    for (const theme of ["light", "dark"]) {
      await f.ev(`document.documentElement.dataset.theme = ${JSON.stringify(theme)}`);
      await f.ev(`document.querySelector('[aria-label="Ayuda de operadores"]').click()`);
      await until(() => f.ev<boolean>(`!!document.querySelector(".search-help")`), "ayuda abierta para medir");
      const box = await f.ev<{ left: number; right: number; top: number; bottom: number; sw: number; cw: number }>(`(() => {
        const d = document.querySelector(".palette"); const r = d.getBoundingClientRect();
        return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth };
      })()`);
      assert.ok(box.left >= 0 && box.right <= 390 && box.top >= 0 && box.bottom <= 844, `${theme}: ${JSON.stringify(box)}`);
      assert.ok(box.sw <= box.cw + 1, `${theme}: sin scroll horizontal`);
      await f.ev(`document.querySelector('[aria-label="Ayuda de operadores"]').click()`);
    }
  } finally { await f.done(); }
});
