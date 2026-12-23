// Revisión JARV-46: posponer desde la ficha lateral (escritorio) y desde la nota de tarea en web móvil.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Kioku } from "../src/core/kioku.ts";
import { parseNote } from "../src/core/markdown.ts";
import { startServer } from "../src/server/server.ts";
import { loadOrCreateMobileKey } from "../src/server/key.ts";
import { WEB, browserSkip, launch, until } from "./cdp.ts";
import { tmpVault } from "./helpers.ts";

const KEY = "d".repeat(64);
const enc = (p: string) => p.split("/").map(encodeURIComponent).join("/");
const q = (sel: string) => `document.querySelector(${JSON.stringify(sel)})`;
const clickText = (p: Awaited<ReturnType<typeof launch>>, sel: string, text: string) =>
  p.ev(`(() => { const el = [...document.querySelectorAll(${JSON.stringify(sel)})].find((e) => e.textContent.trim() === ${JSON.stringify(text)}); if (!el) throw new Error("no existe ${sel} ${text}"); el.focus(); el.click(); })()`);

test("posponer en la ficha lateral (escritorio) y en la web móvil; teclado, Deshacer, conflicto y «1 h» solo con aviso", { skip: browserSkip, timeout: 120_000 }, async () => {
  const { root, cleanup } = tmpVault();
  const clock = () => new Date(2026, 11, 23, 10, 0, 0);
  const j = await Kioku.open({ root, now: clock });
  const withRemind = await j.createTask({ title: "Con aviso", due: "2026-12-23", remind: "09:00" });
  const noRemind = await j.createTask({ title: "Sin aviso", due: "2026-12-23" });
  const conflict = await j.createTask({ title: "Conflicto", due: "2026-12-23", remind: "09:00" });
  const badTime = await j.createNote({ title: "Hora rara", type: "task", fm: { status: "todo", due: "2026-12-23", remind: "25:00" } });
  const badDate = await j.createNote({ title: "Sin fecha", type: "task", fm: { status: "todo", remind: "09:00" } });
  const srv = await startServer(j, { port: 0, webDir: WEB, key: KEY });
  const profile = mkdtempSync(path.join(tmpdir(), "kioku-postpone-"));
  const profileMobile = mkdtempSync(path.join(tmpdir(), "kioku-postpone-m-"));
  let page: Awaited<ReturnType<typeof launch>> | null = null;
  let mobilePage: Awaited<ReturnType<typeof launch>> | null = null;
  const fmOf = (rel: string) => parseNote(readFileSync(path.join(root, rel), "utf8"), rel).frontmatter;
  try {
    page = await launch(profile);
    const p = page;
    await p.send("Page.navigate", { url: `${srv.url}/?k=${KEY}#/tareas` });
    await until(() => p.ev<boolean>(`[...document.querySelectorAll("a.ttitle")].some((a) => a.textContent === "Con aviso")`), "lista de tareas");
    await clickText(p, "a.ttitle", "Con aviso");
    await until(() => p.ev<boolean>(`${q(".item-panel .ip-title")}?.textContent === "Con aviso" && document.querySelectorAll(".item-panel .postpone button[data-postpone]").length === 4`), "posponer en la ficha");
    const labels = await p.ev<string[]>(`[...document.querySelectorAll(".item-panel .postpone button[data-postpone]")].map((b) => b.textContent.trim())`);
    assert.deepEqual(labels, ["1 h", "Mañana", "La semana que viene", "Algún día"]);
    assert.match(await p.ev<string>(`${q(".item-panel .postpone")}.textContent`), /Posponer/);

    // Con teclado: foco en «Mañana» y Enter.
    await p.ev(`${q('.item-panel [data-postpone="tomorrow"]')}.focus()`);
    await p.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" });
    await p.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
    await until(() => { const f = fmOf(withRemind.path); return f.due === "2026-12-24" && f.remind === "09:00"; }, "posponer mañana con teclado");
    await until(() => p.ev<boolean>(`[...document.querySelectorAll(".toast button")].some((b) => b.textContent === "Deshacer")`), "toast con Deshacer");
    await clickText(p, ".toast button", "Deshacer");
    await until(() => { const f = fmOf(withRemind.path); return f.due === "2026-12-23" && f.remind === "09:00"; }, "Deshacer la posposición");

    // Conflicto: el archivo cambia fuera después de abrir la ficha; el hash viejo responde 409 y avisa.
    await clickText(p, "a.ttitle", "Conflicto");
    await until(() => p.ev<boolean>(`${q(".item-panel .ip-title")}?.textContent === "Conflicto" && !!${q('.item-panel [data-postpone="someday"]')}`), "ficha de conflicto");
    writeFileSync(path.join(root, conflict.path), readFileSync(path.join(root, conflict.path), "utf8") + "\nCambio fuera\n");
    await p.ev(`${q('.item-panel [data-postpone="someday"]')}.click()`);
    await until(() => p.ev<boolean>(`${q(".toast.err")}?.textContent.includes("cambió")`), "aviso de conflicto existente");
    assert.equal(fmOf(conflict.path).due, "2026-12-23", "el conflicto no pisa el archivo");

    // Sin aviso: no hay «1 h», pero sí el resto.
    await clickText(p, "a.ttitle", "Sin aviso");
    await until(() => p.ev<boolean>(`${q(".item-panel .ip-title")}?.textContent === "Sin aviso" && !!${q('.item-panel [data-postpone="tomorrow"]')}`), "ficha sin aviso");
    assert.equal(await p.ev<boolean>(`!!${q('.item-panel [data-postpone="1h"]')}`), false);
    await p.ev(`${q('.item-panel [data-postpone="tomorrow"]')}.click()`);
    await until(() => fmOf(noRemind.path).due === "2026-12-24" && fmOf(noRemind.path).remind === undefined, "posponer sin aviso solo cambia la fecha");

    // Hora o fecha que no se entienden: la ficha lo dice y posponer no borra el remind inválido.
    await clickText(p, "a.ttitle", "Hora rara");
    await until(() => p.ev<boolean>(`${q(".item-panel")}?.textContent.includes("Aviso no válido")`), "aviso no válido por hora");
    assert.equal(await p.ev<boolean>(`!!${q('.item-panel [data-postpone="1h"]')}`), false, "no ofrece 1 h con aviso inválido");
    await p.ev(`${q('.item-panel [data-postpone="tomorrow"]')}.click()`);
    await until(() => { const f = fmOf(badTime.path); return f.due === "2026-12-24" && f.remind === "25:00"; }, "mañana deja el remind inválido como estaba");
    await until(() => p.ev<boolean>(`!!${q('.item-panel [data-postpone="next-week"]')}`), "ficha recargada tras posponer");
    await p.ev(`${q('.item-panel [data-postpone="next-week"]')}.click()`);
    await until(() => { const f = fmOf(badTime.path); return f.due === "2026-12-30" && f.remind === "25:00"; }, "la semana que viene deja el remind inválido como estaba");
    await until(() => p.ev<boolean>(`!!${q('.item-panel [data-postpone="someday"]')}`), "ficha recargada tras la semana");
    await p.ev(`${q('.item-panel [data-postpone="someday"]')}.click()`);
    await until(() => { const f = fmOf(badTime.path); return f.due === undefined && f.remind === undefined; }, "algún día quita fecha y aviso");
    await until(() => p.ev<boolean>(`[...document.querySelectorAll(".toast button")].some((b) => b.textContent === "Deshacer")`), "Deshacer tras algún día");
    await clickText(p, ".toast button", "Deshacer");
    await until(() => { const f = fmOf(badTime.path); return f.due === "2026-12-30" && f.remind === "25:00"; }, "Deshacer devuelve el remind inválido que había");
    await clickText(p, "a.ttitle", "Sin fecha");
    await until(() => p.ev<boolean>(`${q(".item-panel .ip-title")}?.textContent === "Sin fecha" && ${q(".item-panel")}.textContent.includes("Aviso no válido")`), "aviso no válido por falta de fecha");
    void badTime; void badDate;

    // Web móvil: la nota de la tarea ofrece posponer y lo aplica.
    mobilePage = await launch(profileMobile);
    const m = mobilePage;
    await m.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
    const mk = loadOrCreateMobileKey(root);
    await m.send("Page.navigate", { url: `${srv.url}/?k=${mk}#/nota/${enc(withRemind.path)}` });
    await until(() => m.ev<boolean>(`localStorage.getItem("role") === "mobile" && ${q(".note-title")}?.textContent === "Con aviso" && !!${q(".postpone")}`), "nota de tarea en móvil con posponer");
    assert.equal(await m.ev(`document.querySelectorAll(".postpone button[data-postpone]").length`), 4);
    await m.ev(`${q('.postpone [data-postpone="tomorrow"]')}.click()`);
    await until(() => { const f = fmOf(withRemind.path); return f.due === "2026-12-24" && f.remind === "09:00"; }, "posponer desde la web móvil");
  } finally {
    await page?.close().catch(() => undefined);
    await mobilePage?.close().catch(() => undefined);
    await srv.close();
    j.close();
    cleanup();
    rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    rmSync(profileMobile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});

test("Captura rápida sin modelo: «recuérdame mañana a las 9 llamar a Ana» crea la tarea con aviso", { skip: browserSkip, timeout: 60_000 }, async () => {
  const { root, cleanup } = tmpVault();
  const j = await Kioku.open({ root, now: () => new Date(2026, 11, 23, 10, 0, 0) });
  const srv = await startServer(j, { port: 0, webDir: WEB, key: KEY });
  const profile = mkdtempSync(path.join(tmpdir(), "kioku-rem-capture-"));
  let page: Awaited<ReturnType<typeof launch>> | null = null;
  try {
    page = await launch(profile);
    const p = page;
    await p.send("Page.navigate", { url: `${srv.url}/?k=${KEY}#/hoy` });
    await until(() => p.ev<boolean>(`!!${q(".side-new")}`), "Hoy cargado");
    await p.ev(`${q(".side-new")}.click()`);
    await until(() => p.ev<boolean>(`!!${q(".capture-dialog[open] textarea")}`), "captura abierta");
    await p.ev(`(() => { const el = ${q(".capture-dialog textarea")}; el.value = "recuérdame mañana a las 9 llamar a Ana"; el.dispatchEvent(new Event("input", { bubbles: true })); })()`);
    await until(async () => {
      if (j.index.tasks().length === 1 && j.inbox().length === 0) return true;
      await p.ev(`(() => { const d = ${q(".capture-dialog")}; (d?.querySelector(".capture-privacy button") ?? d?.querySelector("[type=submit]"))?.click(); })()`).catch(() => undefined);
      return j.index.tasks().length === 1;
    }, "captura sin modelo crea la tarea");
    const t = j.index.tasks()[0];
    assert.deepEqual([t.title, t.due, t.remind], ["llamar a Ana", "2026-12-24", "09:00"]);
    await until(() => p.ev<boolean>(`!${q(".capture-dialog[open]")}`), "captura cerrada");
  } finally {
    await page?.close().catch(() => undefined);
    await srv.close();
    j.close();
    cleanup();
    rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});
