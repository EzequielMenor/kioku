// Convertir capturas desde la Bandeja y desde la nota de captura, en escritorio y móvil web, con teclado,
// título editable, Deshacer, avisos de captura cambiada/perdida, privacidad y sin conexión.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Kioku } from "../src/core/kioku.ts";
import { startServer } from "../src/server/server.ts";
import { loadOrCreateMobileKey } from "../src/server/key.ts";
import { WEB, browserSkip, launch, sleep, until } from "./cdp.ts";
import { tmpVault } from "./helpers.ts";

const KEY = "f".repeat(64);
const noteUrl = (rel: string) => rel.split("/").map(encodeURIComponent).join("/");

async function fixture(opts: { mobile?: boolean; exclude?: string[]; captures?: string[] } = {}) {
  const { root, cleanup } = tmpVault();
  mkdirSync(path.join(root, ".kioku"), { recursive: true });
  writeFileSync(path.join(root, ".kioku", "mobile.json"), JSON.stringify({ exclude: opts.exclude ?? [] }));
  const j = await Kioku.open({ root });
  const captures: string[] = [];
  for (const text of opts.captures ?? ["Llamar a Marta"]) captures.push((await j.capture(text, { natural: true })).path);
  const srv = await startServer(j, { port: 0, webDir: WEB, key: KEY });
  const p = await launch(mkdtempSync(path.join(tmpdir(), "kioku-convert-")));
  await p.send("Emulation.setDeviceMetricsOverride", opts.mobile
    ? { width: 390, height: 844, deviceScaleFactor: 2, mobile: true }
    : { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  if (opts.mobile) await p.send("Emulation.setTouchEmulationEnabled", { enabled: true });
  const key = opts.mobile ? loadOrCreateMobileKey(root) : KEY;
  const goto = async (route: string) => {
    await p.send("Page.navigate", { url: `${srv.url}/?k=${key}#${route}` });
  };
  const fill = (selector: string, text: string) => p.ev(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) throw new Error("no existe ${selector}");
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
    setter.call(el, ${JSON.stringify(text)});
    el.dispatchEvent(new Event("input", { bubbles: true }));
  })()`);
  const press = async (keyName: string, code: string, vk: number, text?: string) => {
    await p.send("Input.dispatchKeyEvent", { type: "keyDown", key: keyName, code, windowsVirtualKeyCode: vk, ...(text ? { text } : {}) });
    await p.send("Input.dispatchKeyEvent", { type: "keyUp", key: keyName, code, windowsVirtualKeyCode: vk });
  };
  const clickButton = (scopeSelector: string, label: string) => p.ev(`(() => {
    const scope = document.querySelector(${JSON.stringify(scopeSelector)});
    const b = [...(scope ?? document).querySelectorAll("button")].find((x) => x.textContent.trim() === ${JSON.stringify(label)});
    if (!b) throw new Error("no existe el botón ${label}");
    b.click();
  })()`);
  const clickConvertInCard = (text: string) => p.ev(`(() => {
    const card = [...document.querySelectorAll(".cards .card")].find((c) => (c.textContent ?? "").includes(${JSON.stringify(text)}));
    const b = [...(card?.querySelectorAll("button") ?? [])].find((x) => x.textContent.trim() === "Convertir");
    if (!b) throw new Error("no hay Convertir en la captura ${text}");
    b.click();
  })()`);
  const dialogOpen = () => p.ev<boolean>(`!!document.querySelector("dialog[open].modal.dialog")`);
  const done = async () => { await p.close(); await srv.close(); j.close(); cleanup(); };
  return { j, p, captures, goto, fill, press, clickButton, clickConvertInCard, dialogOpen, done };
}

const DIALOG = `dialog[open].modal.dialog`;
const dialogInput = () => `${DIALOG} input`;
const dialogAlert = () => `${DIALOG} [role=alert]`;
const toastText = (f: Awaited<ReturnType<typeof fixture>>) => f.p.ev<string>(`document.querySelector(".toast")?.textContent ?? ""`);
const waitMobileRole = (f: Awaited<ReturnType<typeof fixture>>) => until(() => f.p.ev<boolean>(`localStorage.getItem("role") === "mobile"`), "rol móvil");

test("navegador · escritorio: Bandeja convierte con título editable, Enter y Escape, y Deshacer devuelve la captura", { skip: browserSkip, timeout: 90_000 }, async () => {
  const f = await fixture({ captures: ["Llamar a Marta"] });
  try {
    await f.goto("/bandeja");
    await until(() => f.p.ev<boolean>(`!!document.querySelector(".cards .card button") && document.querySelector(".cards .card")?.textContent.includes("Llamar a Marta")`), "captura en Bandeja");
    await f.clickButton(".cards .card", "Convertir");
    await until(() => f.dialogOpen(), "diálogo Convertir");
    const first = await f.p.ev<{ tag: string; value: string; left: number; right: number; top: number; bottom: number }>(`(() => {
      const d = document.querySelector(${JSON.stringify(DIALOG)});
      const i = d.querySelector("input");
      const r = d.getBoundingClientRect();
      return { tag: document.activeElement === i ? "input" : document.activeElement?.tagName, value: i?.value ?? "", left: r.left, right: r.right, top: r.top, bottom: r.bottom };
    })()`);
    assert.equal(first.tag, "input", "el foco empieza en el título");
    assert.equal(first.value, "Llamar a Marta", "el título se propone editable");
    assert.ok(first.left >= 0 && first.right <= 1440 && first.top >= 0 && first.bottom <= 900, `el diálogo cabe en la ventana: ${JSON.stringify(first)}`);

    await f.press("Escape", "Escape", 27);
    await until(async () => !(await f.dialogOpen()), "Escape cierra");
    assert.equal(f.j.inbox().length, 1, "cancelar no convierte");
    assert.equal(f.j.index.listNotes({ type: "task" }).length, 0);

    await f.clickButton(".cards .card", "Convertir");
    await until(() => f.dialogOpen(), "diálogo de nuevo");
    await f.fill(dialogInput(), "Llamar a Marta del dentista");
    await f.press("Enter", "Enter", 13, "\r");
    await until(() => f.j.index.listNotes({ type: "task" }).some((n) => n.title === "Llamar a Marta del dentista"), "tarea convertida");
    assert.ok(!f.j.vault.exists(f.captures[0]), "la captura sale de la Bandeja");
    assert.equal(f.j.inbox().length, 0);
    await until(async () => /Convertida en tarea/.test(await toastText(f)), "aviso de conversión");
    assert.match(await toastText(f), /Deshacer/, "el aviso ofrece Deshacer");
    await f.clickButton(".toast", "Deshacer");
    await until(() => f.j.vault.exists(f.captures[0]) && f.j.inbox().length === 1, "Deshacer restaura la captura");
    assert.equal(f.j.index.listNotes({ type: "task" }).length, 0, "Deshacer retira la tarea creada");
    await until(async () => /Conversión deshecha/.test(await toastText(f)), "aviso de Deshacer");
    await until(() => f.p.ev<boolean>(`!!document.querySelector(".cards .card") && document.querySelector(".cards .card")?.textContent.includes("Llamar a Marta")`), "la captura reaparece en la Bandeja");
  } finally {
    await f.done();
  }
});

test("navegador · escritorio: la nota de captura tiene Convertir a nota, cambia de ruta y Deshacer vuelve a la captura", { skip: browserSkip, timeout: 90_000 }, async () => {
  const f = await fixture({ captures: ["Idea suelta de captura"] });
  try {
    const capture = f.captures[0];
    await f.goto(`/nota/${noteUrl(capture)}`);
    await until(() => f.p.ev<boolean>(`!!document.querySelector(".note-reading") && !!document.querySelector(".note-head button.convert-capture")`), "nota de captura");
    await f.clickButton(".note-head", "Convertir");
    await until(() => f.dialogOpen(), "diálogo desde la nota");
    await f.clickButton(DIALOG, "Nota");
    await f.fill(dialogInput(), "Idea convertida");
    await f.clickButton(DIALOG, "Convertir");
    await until(() => f.j.vault.exists("Notas/Idea convertida.md"), "nota creada");
    assert.ok(!f.j.vault.exists(capture), "la captura salió de la Bandeja");
    await until(() => f.p.ev<boolean>(`decodeURI(location.hash).includes("/nota/Notas/Idea convertida.md") && !!document.querySelector(".note-reading")`), "abre la nota convertida");
    await until(async () => /Convertida en nota/.test(await toastText(f)), "aviso de conversión a nota");
    await f.clickButton(".toast", "Deshacer");
    await until(() => f.j.vault.exists(capture) && !f.j.vault.exists("Notas/Idea convertida.md"), "Deshacer restaura la captura y retira la nota");
    await until(() => f.p.ev<boolean>(`decodeURI(location.hash).includes("/nota/Bandeja/Idea suelta de captura.md")`), "Deshacer vuelve a la captura");
  } finally {
    await f.done();
  }
});

test("navegador · captura cambiada o borrada: avisa en el diálogo y conserva el título escrito", { skip: browserSkip, timeout: 90_000 }, async () => {
  const f = await fixture({ captures: ["Revisar presupuesto"] });
  try {
    const capture = f.captures[0];
    await f.goto("/bandeja");
    await until(() => f.p.ev<boolean>(`!!document.querySelector(".cards .card button")`), "captura en Bandeja");
    await f.clickButton(".cards .card", "Convertir");
    await until(() => f.dialogOpen(), "diálogo");
    const cur = await f.j.readNote(capture);
    await f.j.vault.write(capture, `${cur.text}\nCambio mientras revisaba\n`);
    await f.fill(dialogInput(), "Título que no quiero perder");
    await f.clickButton(DIALOG, "Convertir");
    await until(() => f.p.ev<boolean>(`/cambió/i.test(document.querySelector(${JSON.stringify(dialogAlert())})?.textContent ?? "")`), "aviso de captura cambiada");
    assert.equal(await f.dialogOpen(), true, "el diálogo sigue abierto");
    assert.equal(await f.p.ev<string>(`document.querySelector(${JSON.stringify(dialogInput())})?.value ?? ""`), "Título que no quiero perder");
    assert.equal(f.j.inbox().length, 1, "no se convirtió la captura cambiada");
    assert.equal(f.j.index.listNotes({ type: "task" }).length, 0);

    await f.j.vault.trash(capture);
    await f.clickButton(DIALOG, "Convertir");
    await until(() => f.p.ev<boolean>(`/ya no existe/i.test(document.querySelector(${JSON.stringify(dialogAlert())})?.textContent ?? "")`), "aviso de captura perdida");
    assert.equal(await f.p.ev<string>(`document.querySelector(${JSON.stringify(dialogInput())})?.value ?? ""`), "Título que no quiero perder");
    assert.equal(f.j.index.listNotes({ type: "task" }).length, 0);
  } finally {
    await f.done();
  }
});

test("navegador · Deshacer avisa si la nota convertida se modificó después y no la borra", { skip: browserSkip, timeout: 90_000 }, async () => {
  const f = await fixture({ captures: ["Idea para editar"] });
  try {
    await f.goto("/bandeja");
    await until(() => f.p.ev<boolean>(`!!document.querySelector(".cards .card button")`), "captura en Bandeja");
    await f.clickConvertInCard("Idea para editar");
    await until(() => f.dialogOpen(), "diálogo");
    await f.clickButton(DIALOG, "Nota");
    await f.fill(dialogInput(), "Nota editada después");
    await f.clickButton(DIALOG, "Convertir");
    await until(() => f.j.vault.exists("Notas/Nota editada después.md"), "nota creada");
    await until(async () => /Deshacer/.test(await toastText(f)), "aviso con Deshacer");
    const created = "Notas/Nota editada después.md";
    const cur = await f.j.readNote(created);
    await f.j.vault.write(created, `${cur.text}\nMi cambio posterior\n`);
    await f.clickButton(".toast", "Deshacer");
    await until(async () => /no se ha deshecho|cambió después/i.test(await toastText(f)) && await f.p.ev<boolean>(`document.querySelector(".toast")?.classList.contains("err") === true`), "aviso de conflicto al deshacer");
    assert.ok(f.j.vault.exists(created), "la nota modificada sigue ahí");
    assert.match((await f.j.readNote(created)).text, /Mi cambio posterior/);
    assert.ok(!f.j.vault.exists(f.captures[0]), "no se restaura la captura encima de la nota modificada");
  } finally {
    await f.done();
  }
});

test("navegador · móvil: Bandeja y nota de captura convierten y se deshacen, con diálogo dentro de 390×844", { skip: browserSkip, timeout: 120_000 }, async () => {
  const f = await fixture({ mobile: true, captures: ["Llamar a Marta", "Idea móvil"] });
  try {
    await f.goto("/bandeja");
    await waitMobileRole(f);
    await until(() => f.p.ev<boolean>(`[...document.querySelectorAll(".cards .card")].some((c) => (c.textContent ?? "").includes("Llamar a Marta") && [...c.querySelectorAll("button")].some((b) => b.textContent.trim() === "Convertir"))`), "Bandeja móvil");
    await f.clickConvertInCard("Llamar a Marta");
    await until(() => f.dialogOpen(), "diálogo móvil");
    const fit = await f.p.ev<{ active: boolean; left: number; right: number; top: number; bottom: number }>(`(() => {
      const d = document.querySelector(${JSON.stringify(DIALOG)});
      const r = d.getBoundingClientRect();
      return { active: document.activeElement === d.querySelector("input"), left: r.left, right: r.right, top: r.top, bottom: r.bottom };
    })()`);
    assert.equal(fit.active, true, "foco en el título en móvil");
    assert.ok(fit.left >= 0 && fit.right <= 390 && fit.top >= 0 && fit.bottom <= 844, `cabe en 390×844: ${JSON.stringify(fit)}`);
    await f.fill(dialogInput(), "Llamar a Marta del dentista");
    await f.clickButton(DIALOG, "Convertir");
    await until(() => f.j.index.listNotes({ type: "task" }).some((n) => n.title === "Llamar a Marta del dentista"), "tarea desde móvil");
    assert.ok(!f.j.vault.exists(f.captures[0]));
    await until(async () => /Convertida en tarea/.test(await toastText(f)), "aviso móvil");
    await f.clickButton(".toast", "Deshacer");
    await until(() => f.j.vault.exists(f.captures[0]) && f.j.inbox().length === 2, "Deshacer móvil restaura captura");
    assert.equal(f.j.index.listNotes({ type: "task" }).length, 0);

    const second = f.captures[1];
    await f.p.ev(`location.hash = ${JSON.stringify(`/nota/${noteUrl(second)}`)}`);
    await until(() => f.p.ev<boolean>(`!!document.querySelector(".note-reading") && !!document.querySelector(".note-head .convert-capture")`), "nota de captura móvil");
    await f.clickButton(".note-head", "Convertir");
    await until(() => f.dialogOpen(), "diálogo móvil desde nota");
    await f.clickButton(DIALOG, "Nota");
    await f.fill(dialogInput(), "Idea convertida móvil");
    await f.clickButton(DIALOG, "Convertir");
    await until(() => f.j.vault.exists("Notas/Idea convertida móvil.md"), "nota desde móvil");
    assert.ok(!f.j.vault.exists(second));
    await until(() => f.p.ev<boolean>(`decodeURI(location.hash).includes("/nota/Notas/Idea convertida móvil.md")`), "navega a la nota móvil");
    await until(async () => /Convertida en nota/.test(await toastText(f)), "aviso móvil nota");
    await f.clickButton(".toast", "Deshacer");
    await until(() => f.j.vault.exists(second) && !f.j.vault.exists("Notas/Idea convertida móvil.md"), "Deshacer móvil restaura la captura");
    await until(() => f.p.ev<boolean>(`decodeURI(location.hash).includes("/nota/Bandeja/Idea móvil.md")`), "Deshacer vuelve a la captura en móvil");
  } finally {
    await f.done();
  }
});

test("navegador · móvil: no escribe en carpeta privada y sin conexión no convierte ni guarda para después", { skip: browserSkip, timeout: 120_000 }, async () => {
  const f = await fixture({ mobile: true, exclude: ["Tareas/"], captures: ["Tarea sensible"] });
  try {
    await f.goto("/bandeja");
    await waitMobileRole(f);
    await until(() => f.p.ev<boolean>(`!!document.querySelector(".cards .card button")`), "Bandeja móvil privada");
    await f.clickConvertInCard("Tarea sensible");
    await until(() => f.dialogOpen(), "diálogo privado");
    await f.fill(dialogInput(), "No debe ir a Tareas");
    await f.clickButton(DIALOG, "Convertir");
    await until(() => f.p.ev<boolean>(`/privada/i.test(document.querySelector(${JSON.stringify(dialogAlert())})?.textContent ?? "")`), "aviso de carpeta privada");
    assert.equal(f.j.index.listNotes({ type: "task" }).length, 0, "no crea la tarea en una carpeta privada");
    assert.equal(f.j.inbox().length, 1, "la captura sigue en la Bandeja");
    assert.equal(await f.p.ev<string>(`document.querySelector(${JSON.stringify(dialogInput())})?.value ?? ""`), "No debe ir a Tareas", "conserva el título al fallar");
    await f.clickButton(DIALOG, "Nota");
    await f.fill(dialogInput(), "Nota visible");
    await f.clickButton(DIALOG, "Convertir");
    await until(() => f.j.vault.exists("Notas/Nota visible.md"), "la nota pública sí se crea");
    await until(async () => /Convertida en nota/.test(await toastText(f)), "aviso de nota");
    await f.clickButton(".toast", "Deshacer");
    await until(() => f.j.vault.exists(f.captures[0]) && !f.j.vault.exists("Notas/Nota visible.md"), "Deshacer en móvil");

    // Sin conexión en el móvil: el diálogo lo dice, no envía la conversión y no la encola.
    const requests: string[] = [];
    await f.p.send("Network.enable");
    f.p.on("Network.requestWillBeSent", (params: { request?: { url?: string } }) => { if (params.request?.url?.includes("/api/capture/convert")) requests.push(params.request.url); });
    await f.p.send("Network.setBypassServiceWorker", { bypass: true });
    await f.p.send("Network.emulateNetworkConditions", { offline: true, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
    await until(() => f.p.ev<boolean>(`!navigator.onLine`), "sin red");
    await until(() => f.p.ev<boolean>(`!!document.querySelector(".cards .card button")`), "captura visible sin red");
    await f.clickConvertInCard("Tarea sensible");
    await until(() => f.dialogOpen(), "diálogo sin red");
    await until(() => f.p.ev<boolean>(`/Sin conexión/i.test(document.querySelector(${JSON.stringify(DIALOG)})?.textContent ?? "") && /no se guarda para después/i.test(document.querySelector(${JSON.stringify(DIALOG)})?.textContent ?? "")`), "aviso sin conexión");
    assert.equal(await f.p.ev<boolean>(`[...document.querySelectorAll(${JSON.stringify(`${DIALOG} button`)})].find((b) => b.type === "submit")?.disabled === true`), true, "Convertir desactivado sin conexión");
    await f.press("Enter", "Enter", 13, "\r");
    await sleep(350);
    assert.equal(requests.length, 0, "sin conexión no sale ninguna conversión");
    assert.equal(f.j.inbox().length, 1, "la captura sigue en la Bandeja");
    assert.equal(f.j.index.listNotes({ type: "task" }).length, 0);
    assert.equal(f.j.index.listNotes({ type: "note" }).length, 0, "no se guarda para después");
  } finally {
    await f.done();
  }
});
