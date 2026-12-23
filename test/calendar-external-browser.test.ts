// Interfaz de calendarios externos (D-32, JARV-47): Ajustes → Calendario, evento externo en Calendario y Hoy, solo consulta.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Kioku } from "../src/core/kioku.ts";
import { startServer } from "../src/server/server.ts";
import { ExternalCalendars, type CalendarFetchPage } from "../src/server/external-calendars.ts";
import { WEB, browserSkip, launch, sleep, until } from "./cdp.ts";
import { tmpVault } from "./helpers.ts";

const KEY = "9".repeat(64);
const SECRET = "SECRETO-EN-LA-URL-7a1c";
const URL_ICS = `https://calendar.example.com/private/cal.ics?token=${SECRET}`;

function response(status: number, body = "", headers: Record<string, string> = {}) {
  return { status, headers, body: Buffer.from(body) };
}
const today = new Date().toLocaleDateString("sv");
const ics = `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nX-WR-CALNAME:Equipo\r\nBEGIN:VEVENT\r\nUID:hostil-1\r\nSUMMARY:<img src=x onerror=alert(1)> Reunión externa\r\nDESCRIPTION:Descripción con <a href="https://ejemplo.test">texto</a>\r\nDTSTART;TZID=Europe/Madrid:${today.replace(/-/g, "")}T100000\r\nDTEND;TZID=Europe/Madrid:${today.replace(/-/g, "")}T110000\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n`;

async function setup() {
  const { root, cleanup } = tmpVault();
  const web = mkdtempSync(path.join(tmpdir(), "kioku-web-"));
  writeFileSync(path.join(web, "index.html"), "<h1>hola</h1>");
  mkdirSync(path.join(root, ".kioku"), { recursive: true });
  writeFileSync(path.join(root, ".kioku", "mobile.json"), JSON.stringify({ exclude: [] }));
  const storeDir = mkdtempSync(path.join(tmpdir(), "kioku-extcal-br-"));
  const goodFetch: CalendarFetchPage = async () => response(200, ics, { "content-type": "text/calendar" });
  let currentFetch = goodFetch;
  const fetchPage: CalendarFetchPage = (url, headers, signal) => currentFetch(url, headers, signal);
  const external = new ExternalCalendars({ storeDir, fetchPage, now: () => new Date(), refreshMs: 60_000, schedulerIntervalMs: 60_000 });
  const j = await Kioku.open({ root });
  const srv = await startServer(j, { port: 0, webDir: WEB, key: KEY, externalCalendars: external });
  return { root, j, srv, external, setFetch: (fn?: CalendarFetchPage) => { currentFetch = fn ?? goodFetch; }, done: async () => { await srv.close(); j.close(); cleanup(); } };
}

test("calendario externo en Ajustes, Calendario y Hoy: probar antes de guardar, sin enseñar la URL, título hostil como texto y solo consulta", { skip: browserSkip, timeout: 90_000 }, async () => {
  const t = await setup();
  const p = await launch(mkdtempSync(path.join(tmpdir(), "kioku-extcal-profile-")));
  try {
    await p.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
    await p.send("Page.navigate", { url: `${t.srv.url}/?k=${KEY}#/ajustes/calendario` });
    await until(() => p.ev<boolean>(`!!document.querySelector(".cal-subs")`), "pestaña Calendario en Ajustes");
    const help = await p.ev<string>(`document.querySelector(".cal-subs").textContent`);
    assert.match(help, /Google/);
    assert.match(help, /iCloud/);
    assert.match(help, /Outlook/);
    assert.match(help, /solo lectura/i);
    assert.match(help, /almacén de secretos|fuera de la bóveda/i);
    assert.match(help, /Apagado por defecto/);

    // Por defecto «Mostrar en el móvil» y «Avisar» están apagados.
    const checks = await p.ev<boolean[]>(`[...document.querySelectorAll(".cal-sub-form input[type=checkbox]")].map((i) => i.checked)`);
    assert.deepEqual(checks, [false, false]);

    // Probar antes de guardar: no guarda ni muestra la URL.
    await p.ev(`(() => {
      const input = document.querySelector('input[aria-label="Enlace ICS privado (secreto)"]');
      input.focus(); input.value = ${JSON.stringify(URL_ICS)}; input.dispatchEvent(new Event("input", { bubbles: true }));
    })()`);
    await sleep(80);
    await p.ev(`[...document.querySelectorAll(".cal-sub-form button")].find((b) => b.textContent.trim() === "Probar").click()`);
    await until(() => p.ev<boolean>(`[...document.querySelectorAll(".cal-subs [role=status], .cal-subs .muted")].some((e) => /El enlace responde/.test(e.textContent))`), "resultado de probar");
    assert.match(await p.ev<string>(`document.querySelector(".cal-subs").textContent`), /El enlace responde.*calendar\.example\.com.*1 evento/);

    // Añadir: limpia el campo secreto; después solo se ve nombre y dominio.
    await p.ev(`(() => { const input = document.querySelector('input[aria-label="Nombre del calendario"]'); input.focus(); input.value = "Trabajo"; input.dispatchEvent(new Event("input", { bubbles: true })); })()`);
    await sleep(50);
    await p.ev(`document.querySelector(".cal-sub-form button[type=submit]").click()`);
    await until(() => p.ev<boolean>(`!!document.querySelector(".cal-sub-item")`), "suscripción en la lista");
    await until(() => p.ev<boolean>(`document.querySelector('input[aria-label="Enlace ICS privado (secreto)"]').value === ""`), "el enlace se limpia");
    const listText = await p.ev<string>(`document.querySelector(".cal-subs").textContent`);
    assert.match(listText, /Trabajo/);
    assert.match(listText, /calendar\.example\.com/);
    assert.ok(!listText.includes(SECRET), "la URL no se enseña después de guardar");
    assert.equal(await p.ev<string>(`document.querySelector('input[aria-label="Enlace ICS privado (secreto)"]').value`), "");

    // Actualizar ahora responde.
    await p.ev(`(() => { const b = [...document.querySelectorAll(".cal-sub-item button")].find((x) => /Actualizar ahora/.test(x.textContent)); b.click(); })()`);
    await until(() => p.ev<boolean>(`/Calendario actualizado/.test(document.querySelector(".cal-subs").textContent)`), "actualizar ahora");
    // Cambiar el interruptor móvil se guarda.
    await p.ev(`(() => { const b = [...document.querySelectorAll(".cal-sub-item input[type=checkbox]")][0]; b.click(); })()`);
    await until(() => p.ev<boolean>(`[...document.querySelectorAll(".cal-sub-item input[type=checkbox]")][0].checked === true`), "mostrar en el móvil");
    assert.match(await p.ev<string>(`document.querySelector(".cal-sub-item").textContent`), /Se envía al iPhone/);

    // Calendario: evento externo con color/nombre/marca; título y descripción como texto (sin HTML ejecutado).
    await p.send("Page.navigate", { url: `${t.srv.url}/?k=${KEY}#/calendario` });
    await until(() => p.ev<boolean>(`!!document.querySelector(".cal .external")`), "evento externo en Calendario");
    assert.equal(await p.ev<number>(`document.querySelectorAll(".cal img, .cal script").length`), 0, "no se inyecta HTML");
    const rowText = await p.ev<string>(`document.querySelector(".cal .external").textContent`);
    assert.match(rowText, /<img src=x onerror=alert\(1\)> Reunión externa/);
    assert.match(rowText, /Externo/);
    assert.match(rowText, /Trabajo/);
    const color = await p.ev<string>(`getComputedStyle(document.querySelector(".cal .external")).borderLeftColor`);
    assert.notEqual(color, "rgb(0, 0, 0)");
    // La hoja de un evento externo es solo consulta: sin mover/quitar/terminar/enlazar, solo Cerrar.
    await p.ev(`document.querySelector(".cal .external").click()`);
    await until(() => p.ev<boolean>(`!!document.querySelector(".cal-sheet")`), "hoja del evento externo");
    const sheet = await p.ev<{ text: string; buttons: string[]; links: number; forms: number }>(`(() => {
      const s = document.querySelector(".cal-sheet");
      return { text: s.textContent, buttons: [...s.querySelectorAll("button")].map((b) => b.textContent.trim()), links: s.querySelectorAll("a").length, forms: s.querySelectorAll("form").length };
    })()`);
    assert.deepEqual(sheet.buttons, ["Cerrar"], "sin botones de cambiar, terminar, quitar ni enlazar");
    assert.match(sheet.text, /Solo lectura/);
    assert.match(sheet.text, /no se puede mover, quitar, terminar ni enlazar a una tarea/);
    assert.match(sheet.text, /Trabajo/);
    assert.match(sheet.text, /<a href="https:\/\/ejemplo\.test">texto<\/a>/, "la descripción se pinta como texto");
    assert.equal(sheet.links, 0, "ningún enlace activo");
    assert.equal(sheet.forms, 0);
    await p.ev(`document.querySelector(".cal-sheet button").click()`);
    await until(() => p.ev<boolean>(`!document.querySelector(".cal-sheet")`), "hoja cerrada");

    // Hoy: aparece con punto de color, nombre del calendario y marca de externo.
    await p.send("Page.navigate", { url: `${t.srv.url}/?k=${KEY}#/hoy` });
    await until(() => p.ev<boolean>(`!!document.querySelector(".agenda .external")`), "agenda de Hoy con externo");
    const agenda = await p.ev<string>(`document.querySelector(".agenda .external").textContent`);
    assert.match(agenda, /Reunión externa/);
    assert.match(agenda, /externo · Trabajo/);
    assert.equal(await p.ev<boolean>(`!!document.querySelector(".agenda .external .agenda-dot")`), true);

    // Si la descarga falla (404 = el enlace ya no vale) se conserva la última copia y se avisa en Ajustes y Calendario.
    await p.send("Page.navigate", { url: `${t.srv.url}/?k=${KEY}#/ajustes/calendario` });
    await until(() => p.ev<boolean>(`!!document.querySelector(".cal-sub-item")`), "de vuelta en Ajustes");
    t.setFetch(async () => response(404, "no"));
    await p.ev(`[...document.querySelectorAll(".cal-sub-item button")].find((x) => /Actualizar ahora/.test(x.textContent)).click()`);
    await until(() => p.ev<boolean>(`/ya no vale/.test(document.querySelector(".cal-subs").textContent)`), "aviso de enlace caducado");
    assert.match(await p.ev<string>(`document.querySelector(".cal-subs").textContent`), /última copia descargada/i);
    await p.send("Page.navigate", { url: `${t.srv.url}/?k=${KEY}#/calendario` });
    await until(() => p.ev<boolean>(`!!document.querySelector(".cal-extwarn")`), "aviso en Calendario");
    assert.match(await p.ev<string>(`document.querySelector(".cal-extwarn").textContent`), /ya no vale.*últimos eventos descargados/i);
    assert.equal(await p.ev<boolean>(`!!document.querySelector(".cal .external")`), true, "sin red se ve la última copia buena");
    // Se recupera al volver el enlace bueno.
    t.setFetch();
    await p.send("Page.navigate", { url: `${t.srv.url}/?k=${KEY}#/ajustes/calendario` });
    await until(() => p.ev<boolean>(`!!document.querySelector(".cal-sub-item")`), "Ajustes de nuevo");
    await p.ev(`[...document.querySelectorAll(".cal-sub-item button")].find((x) => /Actualizar ahora/.test(x.textContent)).click()`);
    await until(() => p.ev<boolean>(`/Calendario actualizado/.test(document.querySelector(".cal-subs").textContent)`), "recuperación");
    await until(() => p.ev<boolean>(`!!document.querySelector(".cal-sub-item .cal-sub-state.ok")`), "estado correcto");

    // Quitar pide confirmación, borra y deja de aparecer.
    await p.ev(`[...document.querySelectorAll(".cal-sub-item button")].find((x) => x.textContent.trim() === "Quitar").click()`);
    await until(() => p.ev<boolean>(`!!document.querySelector(".dialog, [role=dialog], .confirm")`), "confirmación de quitar");
    await p.ev(`(() => { const b = [...document.querySelectorAll("button")].find((x) => /Quitar calendario/.test(x.textContent)); b.click(); })()`);
    await until(() => p.ev<boolean>(`!document.querySelector(".cal-sub-item")`), "suscripción quitada");
    assert.match(await p.ev<string>(`document.querySelector(".cal-subs").textContent`), /Todavía no hay calendarios externos/);
  } finally {
    await p.close(); await t.done();
  }
});
