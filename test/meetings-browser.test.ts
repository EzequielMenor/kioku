// Formulario de reuniones y títulos largos de Reuniones/Decisiones en una ventana real.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Kioku } from "../src/core/kioku.ts";
import { startServer } from "../src/server/server.ts";
import { WEB, browserSkip, launch, until } from "./cdp.ts";
import { tmpVault } from "./helpers.ts";

const KEY = "e".repeat(64);
const LONG_MEETING = "Reunión con muchas personas y un título largo que debería partirse en la fila de la lista de reuniones";
const LONG_DECISION = "Decisión con una palabra larguísima " + "supercalifragilisticoespialidoso".repeat(6) + " para comprobar el ajuste de línea";

test("navegador · Reuniones enfoca el título al abrir y los títulos largos se leen enteros; Decisiones no recorta el texto", { skip: browserSkip, timeout: 60_000 }, async () => {
  const { root, cleanup } = tmpVault();
  const j = await Kioku.open({ root });
  await j.createMeeting({ title: LONG_MEETING, date: "2026-12-28", time: "10:00", participants: ["Ana"] });
  await j.addGeneralDecision(LONG_DECISION);
  const srv = await startServer(j, { port: 0, webDir: WEB, key: KEY });
  const p = await launch(mkdtempSync(path.join(tmpdir(), "kioku-meetings-focus-")));
  try {
    await p.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    await p.send("Page.navigate", { url: `${srv.url}/?k=${KEY}#/reuniones` });
    await until(() => p.ev<boolean>(`!!document.querySelector(".meeting-title")`), "reunión listada");
    const title = await p.ev<{ text: string; title: string; lines: number; clamp: string; height: number; lineHeight: number }>(`(() => {
      const a = document.querySelector(".meeting-title");
      const cs = getComputedStyle(a);
      return { text: a.textContent, title: a.getAttribute("title") ?? "", lines: Math.round(a.getBoundingClientRect().height / parseFloat(cs.lineHeight || "20")), clamp: cs.webkitLineClamp, height: a.getBoundingClientRect().height, lineHeight: parseFloat(cs.lineHeight || "20") };
    })()`);
    assert.equal(title.text, LONG_MEETING);
    assert.equal(title.title, LONG_MEETING, "title con el texto completo");
    assert.equal(title.clamp, "2", "hasta dos líneas");
    assert.ok(title.height <= title.lineHeight * 2 + 4, `máximo dos líneas (${title.height} / ${title.lineHeight})`);

    await p.ev(`[...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "Nueva reunión").click()`);
    await until(() => p.ev<boolean>(`!!document.querySelector(".meeting-form")`), "formulario de reunión");
    await until(() => p.ev<boolean>(`document.activeElement?.matches('.meeting-form input[maxlength="120"]')`), "el foco entra en el título al abrir", 2000);

    await p.ev(`location.hash = "#/asistente/decisiones"`);
    await until(() => p.ev<boolean>(`!!document.querySelector(".decision-text")`), "decisión listada");
    const decision = await p.ev<{ text: string; fits: boolean; clamp: string }>(`(() => {
      const el = [...document.querySelectorAll(".decision-text")].find((x) => x.textContent === ${JSON.stringify(LONG_DECISION)});
      if (!el) return { text: "", fits: false, clamp: "" };
      const cs = getComputedStyle(el);
      return { text: el.textContent, fits: el.scrollWidth <= el.clientWidth + 1, clamp: cs.webkitLineClamp };
    })()`);
    assert.equal(decision.text, LONG_DECISION);
    assert.equal(decision.fits, true, "la decisión larga se lee entera sin recortar");
    assert.notEqual(decision.clamp, "2");
  } finally {
    await p.close(); await srv.close(); j.close(); cleanup();
  }
});

test("navegador · otros formularios: renombrar nota y terminar foco enfocan su campo al abrir", { skip: browserSkip, timeout: 60_000 }, async () => {
  const { root, cleanup } = tmpVault();
  const j = await Kioku.open({ root });
  await j.createNote({ title: "Nota foco", body: "Contenido\n" });
  await j.createTask({ title: "Tarea de foco", due: new Date().toLocaleDateString("sv") });
  const srv = await startServer(j, { port: 0, webDir: WEB, key: KEY });
  const p = await launch(mkdtempSync(path.join(tmpdir(), "kioku-forms-focus-")));
  try {
    await p.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    await p.send("Page.navigate", { url: `${srv.url}/?k=${KEY}#/nota/Notas/Nota%20foco.md` });
    await until(() => p.ev(`!!document.querySelector(".note-reading") && !!document.querySelector('.note-head button.row-more[aria-label="Opciones de la nota"]')`), "nota en lectura");
    await p.ev(`document.querySelector('.note-head button.row-more[aria-label="Opciones de la nota"]').click()`);
    await until(() => p.ev(`[...document.querySelectorAll(".pop-list button")].some((b) => b.textContent.includes("Renombrar o mover"))`), "menú de la nota");
    await p.ev(`[...document.querySelectorAll(".pop-list button")].find((b) => b.textContent.includes("Renombrar o mover")).click()`);
    await until(() => p.ev(`!!document.querySelector('form[aria-label="Renombrar o mover nota"]')`), "modal renombrar");
    await until(() => p.ev(`document.activeElement === document.querySelector('form[aria-label="Renombrar o mover nota"] input')`), "foco en el título al renombrar", 2000);
    await p.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await p.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await until(() => p.ev(`!document.querySelector('form[aria-label="Renombrar o mover nota"]')`), "cerrar renombrar");

    await p.ev(`location.hash = "/hoy"`);
    await until(() => p.ev(`!!document.querySelector(".today") && [...document.querySelectorAll("button")].some((b) => b.textContent.trim() === "Empezar foco")`), "Hoy con tarea sugerida");
    await p.ev(`[...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "Empezar foco").click()`);
    await until(() => p.ev(`!!document.querySelector(".focusbar")`), "foco activo");
    await p.ev(`[...document.querySelectorAll(".focusbar button")].find((b) => b.textContent.trim() === "Terminar foco").click()`);
    await until(() => p.ev(`!!document.querySelector('.modal[role="dialog"] textarea[aria-label="Checkpoint"]')`), "modal fin de foco");
    await until(() => p.ev(`document.activeElement?.matches('.modal[role="dialog"] textarea[aria-label="Checkpoint"]')`), "foco en el checkpoint al terminar foco", 2000);
  } finally {
    await p.close(); await srv.close(); j.close(); cleanup();
  }
});
