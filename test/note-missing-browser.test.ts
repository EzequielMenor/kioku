// Notas abiertas que desaparecen fuera de Kioku: aviso tras confirmar, sin perder texto sin guardar, con recrear o copiar.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Kioku } from "../src/core/kioku.ts";
import { startServer } from "../src/server/server.ts";
import { loadOrCreateMobileKey } from "../src/server/key.ts";
import { WEB, browserSkip, launch, sleep, until } from "./cdp.ts";
import { tmpVault } from "./helpers.ts";

const KEY = "e".repeat(64);
const noteUrl = (rel: string) => rel.split("/").map(encodeURIComponent).join("/");

test("navegador · nota escrita: borrarla fuera conserva lo escrito, avisa, deja copiar y recrear la nota con ese texto", { skip: browserSkip, timeout: 90_000 }, async () => {
  const { root, cleanup } = tmpVault();
  const j = await Kioku.open({ root });
  j.watch();
  const note = await j.createNote({ title: "Plan vivo", type: "note", body: "Texto inicial\n" });
  const srv = await startServer(j, { port: 0, webDir: WEB, key: KEY });
  const p = await launch(mkdtempSync(path.join(tmpdir(), "kioku-missing-d-")));
  const file = path.join(root, note.path);
  try {
    await p.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    await p.send("Page.navigate", { url: `${srv.url}/?k=${KEY}#/nota/${noteUrl(note.path)}` });
    await until(() => p.ev<boolean>(`!!document.querySelector(".note-reading") && document.querySelector(".note-edit")?.textContent === "Editar"`), "nota en lectura");
    await p.ev(`document.querySelector(".note-edit").click()`);
    await until(() => p.ev<boolean>(`!document.querySelector(".editor").hidden && document.activeElement?.classList.contains("cm-content")`), "editor enfocado");
    await p.send("Input.insertText", { text: "Texto nuevo sin guardar" });
    await until(() => p.ev<boolean>(`(document.querySelector(".cm-content")?.textContent ?? "").includes("Texto nuevo sin guardar")`), "texto escrito");
    unlinkSync(file);
    await until(() => p.ev<boolean>(`[...document.querySelectorAll('[role=alert]')].some((b) => /ya no existe/i.test(b.textContent ?? ""))`), "aviso de nota inexistente", 6000);
    assert.equal(await p.ev<boolean>(`(document.querySelector(".cm-content")?.textContent ?? "").includes("Texto nuevo sin guardar")`), true, "conserva el texto escrito");
    const label = await p.ev<string>(`document.querySelector(".save")?.textContent ?? ""`);
    assert.doesNotMatch(label, /Guardado/i, `no debe decir Guardado: ${label}`);

    await p.ev(`Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (t) => { window.__copied = t; } } })`);
    await p.ev(`[...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "Copiar texto")?.click()`);
    await until(() => p.ev<boolean>(`(window.__copied ?? "").includes("Texto nuevo sin guardar")`), "texto copiado");
    await p.ev(`[...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "Volver a crear la nota con este texto")?.click()`);
    await until(() => existsSync(file) && readFileSync(file, "utf8").includes("Texto nuevo sin guardar"), "nota recreada con el texto");
    await until(() => p.ev<boolean>(`![...document.querySelectorAll('[role=alert]')].some((b) => /ya no existe/i.test(b.textContent ?? ""))`), "aviso cerrado tras recrear");
    assert.doesNotMatch(await p.ev<string>(`document.querySelector(".save")?.textContent ?? ""`), /Ya no existe/i);
  } finally {
    await p.close(); await srv.close(); j.close(); cleanup();
  }
});

test("navegador · nota abierta: 404 pasajero o corte de red no alarman; mover el archivo fuera sí avisa", { skip: browserSkip, timeout: 90_000 }, async () => {
  const { root, cleanup } = tmpVault();
  const j = await Kioku.open({ root });
  j.watch();
  const note = await j.createNote({ title: "Plan movido", type: "note", body: "Texto inicial\n" });
  const srv = await startServer(j, { port: 0, webDir: WEB, key: KEY });
  const p = await launch(mkdtempSync(path.join(tmpdir(), "kioku-missing-net-")));
  const file = path.join(root, note.path);
  const banner = `[...document.querySelectorAll('[role=alert]')].some((b) => /ya no existe/i.test(b.textContent ?? ""))`;
  try {
    await p.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    await p.send("Page.navigate", { url: `${srv.url}/?k=${KEY}#/nota/${noteUrl(note.path)}` });
    await until(() => p.ev<boolean>(`!!document.querySelector(".note-reading")`), "nota en lectura");
    // 1) 404 pasajero: la primera comprobación tras el cambio externo falla una vez; la confirmación ve el archivo y no alarma.
    await p.ev(`(() => {
      window.__origFetch = window.fetch;
      window.__noteFault = "404";
      window.fetch = (...args) => {
        const u = String(args[0]?.url ?? args[0]);
        if (window.__noteFault === "404" && u.includes("/api/note?path=")) {
          window.__noteFault = null;
          return Promise.resolve(new Response(JSON.stringify({ error: "No existe" }), { status: 404, headers: { "content-type": "application/json" } }));
        }
        return window.__origFetch(...args);
      };
    })()`);
    writeFileSync(file, readFileSync(file, "utf8") + "\nCambio externo uno.\n");
    await until(() => p.ev<boolean>(`window.__noteFault === null`), "primer 404 servido");
    await sleep(900);
    assert.equal(await p.ev<boolean>(banner), false, "un 404 pasajero no muestra el aviso");
    // 2) Corte de red: fallar la petición de comprobación no equivale a borrado.
    await p.ev(`(() => { window.__noteFault = "net"; window.fetch = (...args) => {
      const u = String(args[0]?.url ?? args[0]);
      if (window.__noteFault === "net" && u.includes("/api/note?path=")) {
        window.__noteFault = null;
        return Promise.reject(new TypeError("Failed to fetch"));
      }
      return window.__origFetch(...args);
    }; })()`);
    writeFileSync(file, readFileSync(file, "utf8") + "\nCambio externo dos.\n");
    await until(() => p.ev<boolean>(`window.__noteFault === null`), "fallo de red servido");
    await sleep(900);
    assert.equal(await p.ev<boolean>(banner), false, "un corte de red no muestra el aviso");
    // 3) El archivo se mueve fuera de su ruta: ahora sí avisa. Sin cambios escritos no se guarda copia local.
    renameSync(file, file.replace(/\.md$/, " movido.md"));
    await until(() => p.ev<boolean>(banner), "aviso al mover la nota fuera", 6000);
    assert.equal(existsSync(file), false);
    assert.equal(await p.ev<string | null>(`localStorage.getItem(${JSON.stringify(`kioku.missingDraft:${note.path}`)})`), null, "sin cambios no se guarda copia");
  } finally {
    await p.close(); await srv.close(); j.close(); cleanup();
  }
});

test("navegador · móvil: nota escrita borrada fuera conserva el borrador, avisa y se puede recrear", { skip: browserSkip, timeout: 90_000 }, async () => {
  const { root, cleanup } = tmpVault();
  const j = await Kioku.open({ root });
  j.watch();
  const note = await j.createNote({ title: "Guía viva", type: "note", body: "Texto inicial móvil\n" });
  const srv = await startServer(j, { port: 0, webDir: WEB, key: KEY });
  const p = await launch(mkdtempSync(path.join(tmpdir(), "kioku-missing-m-")));
  const file = path.join(root, note.path);
  try {
    await p.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await p.send("Emulation.setTouchEmulationEnabled", { enabled: true });
    await p.send("Page.navigate", { url: `${srv.url}/?k=${loadOrCreateMobileKey(root)}#/nota/${noteUrl(note.path)}` });
    await until(() => p.ev<boolean>(`!!document.querySelector(".note-reading") && document.querySelector(".note-actions .note-edit")?.textContent === "Editar"`), "nota móvil en lectura");
    await p.ev(`document.querySelector(".note-actions .note-edit").click()`);
    await until(() => p.ev<boolean>(`!document.querySelector(".editor").hidden && document.activeElement?.classList.contains("cm-content")`), "editor móvil enfocado");
    await p.send("Input.insertText", { text: "Móvil sin guardar" });
    await until(() => p.ev<boolean>(`(document.querySelector(".cm-content")?.textContent ?? "").includes("Móvil sin guardar")`), "texto móvil escrito");
    unlinkSync(file);
    await until(() => p.ev<boolean>(`[...document.querySelectorAll('[role=alert]')].some((b) => /ya no existe/i.test(b.textContent ?? ""))`), "aviso móvil", 6000);
    assert.equal(await p.ev<boolean>(`(document.querySelector(".cm-content")?.textContent ?? "").includes("Móvil sin guardar")`), true, "conserva el texto móvil");
    assert.doesNotMatch(await p.ev<string>(`document.querySelector(".save")?.textContent ?? ""`), /Guardado/i, "no dice Guardado en móvil");
    assert.equal(await p.ev<boolean>(`Object.keys(localStorage).some((k) => k.startsWith("kioku.missingDraft")) || Object.values(localStorage).some((v) => (v ?? "").includes("Móvil sin guardar"))`), false, "el móvil no guarda la copia en localStorage");
    await p.ev(`[...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "Volver a crear la nota con este texto")?.click()`);
    await until(() => existsSync(file) && readFileSync(file, "utf8").includes("Móvil sin guardar"), "nota móvil recreada con el texto", 8000);
    await until(() => p.ev<boolean>(`![...document.querySelectorAll('[role=alert]')].some((b) => /ya no existe/i.test(b.textContent ?? ""))`), "aviso móvil cerrado");
  } finally {
    await p.close(); await srv.close(); j.close(); cleanup();
  }
});

test("navegador · escritorio: si el archivo reaparece con una copia distinta avisa, no pisa el archivo y Descartar confirma", { skip: browserSkip, timeout: 90_000 }, async () => {
  const { root, cleanup } = tmpVault();
  const j = await Kioku.open({ root });
  j.watch();
  const note = await j.createNote({ title: "Plan copia", type: "note", body: "Inicial\n" });
  const srv = await startServer(j, { port: 0, webDir: WEB, key: KEY });
  const p = await launch(mkdtempSync(path.join(tmpdir(), "kioku-draft-reappear-")));
  const file = path.join(root, note.path);
  const key = `kioku.missingDraft:${note.path}`;
  const pendingNotice = `[...document.querySelectorAll('[role=alert]')].find((b) => /Tienes texto tuyo sin guardar en esta nota/.test(b.textContent ?? ""))`;
  try {
    await p.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    await p.send("Page.navigate", { url: `${srv.url}/?k=${KEY}#/nota/${noteUrl(note.path)}` });
    await until(() => p.ev<boolean>(`!!document.querySelector(".note-reading") && document.querySelector(".note-edit")?.textContent === "Editar"`), "nota lectura");
    await p.ev(`document.querySelector(".note-edit").click()`);
    await until(() => p.ev<boolean>(`document.activeElement?.classList.contains("cm-content")`), "editor");
    await p.send("Input.insertText", { text: "TEXTO SIN GUARDAR" });
    await until(() => p.ev<boolean>(`(document.querySelector(".cm-content")?.textContent ?? "").includes("TEXTO SIN GUARDAR")`), "texto escrito");
    unlinkSync(file);
    await until(() => p.ev<boolean>(`[...document.querySelectorAll('[role=alert]')].some((b) => /ya no existe/i.test(b.textContent ?? ""))`), "aviso de falta");
    await p.ev(`location.hash = "/notas"`);
    await until(() => p.ev<boolean>(`!!document.querySelector(".notes-section .rows")`), "salir a Notas");
    writeFileSync(file, "---\ntype: note\n---\nContenido restaurado fuera de Kioku\n");
    await p.ev(`location.hash = "#/nota/${noteUrl(note.path)}"`);
    await until(() => p.ev<boolean>(`!!document.querySelector(".note-reading")`), "nota reabierta con archivo");
    await until(() => p.ev<boolean>(`!!${pendingNotice}`), "aviso de copia distinta", 4000);
    assert.match(readFileSync(file, "utf8"), /Contenido restaurado fuera de Kioku/, "no se sobrescribe el archivo");
    assert.match(await p.ev<string>(`localStorage.getItem(${JSON.stringify(key)}) ?? ""`), /TEXTO SIN GUARDAR/, "la copia sigue guardada");
    await p.ev(`Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (t) => { window.__copied = t; } } })`);
    await p.ev(`[...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "Ver o copiar")?.click()`);
    await until(() => p.ev<boolean>(`document.body.textContent.includes("TEXTO SIN GUARDAR") && [...document.querySelectorAll("button")].some((b) => b.textContent.trim() === "Copiar texto")`), "ver borrador");
    await p.ev(`[...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "Copiar texto")?.click()`);
    await until(() => p.ev<boolean>(`(window.__copied ?? "").includes("TEXTO SIN GUARDAR")`), "copiar borrador");
    await p.ev(`[...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "Descartar")?.click()`);
    await until(() => p.ev<boolean>(`!!document.querySelector('[role=alertdialog]')`), "confirmación de descarte");
    await p.ev(`[...document.querySelectorAll('[role=alertdialog] button')].find((b) => b.textContent.trim() === "Cancelar")?.click()`);
    await until(() => p.ev<boolean>(`!document.querySelector('[role=alertdialog]')`), "cancelar descarte");
    assert.match(await p.ev<string>(`localStorage.getItem(${JSON.stringify(key)}) ?? ""`), /TEXTO SIN GUARDAR/, "cancelar conserva la copia");
    await p.ev(`[...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "Descartar")?.click()`);
    await until(() => p.ev<boolean>(`!!document.querySelector('[role=alertdialog]')`), "confirmar descarte");
    await p.ev(`document.querySelector('[role=alertdialog] .danger-solid')?.click()`);
    await until(() => p.ev<boolean>(`!document.querySelector('[role=alertdialog]')`), "descarte confirmado");
    await until(() => p.ev<boolean>(`!${pendingNotice}`), "aviso cerrado tras descartar");
    assert.equal(await p.ev<string | null>(`localStorage.getItem(${JSON.stringify(key)})`), null, "solo Descartar borra la copia");
    assert.match(readFileSync(file, "utf8"), /Contenido restaurado fuera de Kioku/, "el archivo sigue intacto");
  } finally {
    await p.close(); await srv.close(); j.close(); cleanup();
  }
});

test("navegador · escritorio: vista recuperada sin editor y el archivo reaparece, la copia no se pierde ni se borra", { skip: browserSkip, timeout: 90_000 }, async () => {
  const { root, cleanup } = tmpVault();
  const j = await Kioku.open({ root });
  j.watch();
  const note = await j.createNote({ title: "Plan recuperado", type: "note", body: "Inicial\n" });
  const srv = await startServer(j, { port: 0, webDir: WEB, key: KEY });
  const p = await launch(mkdtempSync(path.join(tmpdir(), "kioku-draft-recovered-")));
  const file = path.join(root, note.path);
  const key = `kioku.missingDraft:${note.path}`;
  const pendingNotice = `[...document.querySelectorAll('[role=alert]')].find((b) => /Tienes texto tuyo sin guardar en esta nota/.test(b.textContent ?? ""))`;
  try {
    await p.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    await p.send("Page.navigate", { url: `${srv.url}/?k=${KEY}#/nota/${noteUrl(note.path)}` });
    await until(() => p.ev<boolean>(`!!document.querySelector(".note-reading") && document.querySelector(".note-edit")?.textContent === "Editar"`), "nota lectura");
    await p.ev(`document.querySelector(".note-edit").click()`);
    await until(() => p.ev<boolean>(`document.activeElement?.classList.contains("cm-content")`), "editor");
    await p.send("Input.insertText", { text: "TEXTO RECUPERADO" });
    await until(() => p.ev<boolean>(`(document.querySelector(".cm-content")?.textContent ?? "").includes("TEXTO RECUPERADO")`), "texto escrito");
    unlinkSync(file);
    await until(() => p.ev<boolean>(`[...document.querySelectorAll('[role=alert]')].some((b) => /ya no existe/i.test(b.textContent ?? ""))`), "aviso de falta");
    await p.ev(`location.hash = "/notas"`);
    await until(() => p.ev<boolean>(`!!document.querySelector(".notes-section .rows")`), "salir a Notas");
    await p.ev(`location.hash = "#/nota/${noteUrl(note.path)}"`);
    await until(() => p.ev<boolean>(`[...document.querySelectorAll('[role=alert]')].some((b) => /ya no existe/i.test(b.textContent ?? "")) && (document.querySelector(".note-reading")?.textContent ?? "").includes("TEXTO RECUPERADO")`), "vista recuperada");
    writeFileSync(file, "---\ntype: note\n---\nEl archivo volvió desde Finder\n");
    await until(() => p.ev<boolean>(`!!${pendingNotice}`), "aviso de copia tras reaparecer el archivo", 4000);
    await until(() => p.ev<boolean>(`![...document.querySelectorAll('[role=alert]')].some((b) => /ya no existe/i.test(b.textContent ?? ""))`), "aviso de falta retirado");
    assert.match(readFileSync(file, "utf8"), /El archivo volvió desde Finder/, "no se pisa el archivo reaparecido");
    assert.match(await p.ev<string>(`localStorage.getItem(${JSON.stringify(key)}) ?? ""`), /TEXTO RECUPERADO/, "la copia sigue guardada");
    await p.ev(`location.hash = "/notas"`);
    await until(() => p.ev<boolean>(`!!document.querySelector(".notes-section .rows")`), "salir otra vez");
    await p.ev(`location.hash = "#/nota/${noteUrl(note.path)}"`);
    await until(() => p.ev<boolean>(`!!${pendingNotice}`), "la copia sigue avisando al volver");
    assert.match(await p.ev<string>(`localStorage.getItem(${JSON.stringify(key)}) ?? ""`), /TEXTO RECUPERADO/, "la limpieza al salir no borra la copia");
  } finally {
    await p.close(); await srv.close(); j.close(); cleanup();
  }
});

test("navegador · móvil: nota sin cambios propios que deja de estar disponible no deja texto en pantalla ni copia local", { skip: browserSkip, timeout: 90_000 }, async () => {
  const { root, cleanup } = tmpVault();
  const j = await Kioku.open({ root });
  j.watch();
  const note = await j.createNote({ title: "Nota privada", type: "note", body: "Contenido confidencial de la nota\n" });
  const srv = await startServer(j, { port: 0, webDir: WEB, key: KEY });
  const p = await launch(mkdtempSync(path.join(tmpdir(), "kioku-mobile-private-")));
  const file = path.join(root, note.path);
  const drafts = () => p.ev<string[]>(`new Promise((resolve, reject) => {
    const r = indexedDB.open("kioku-offline", 2);
    r.onupgradeneeded = () => { for (const n of ["notes", "meta", "queue", "drafts", "mutations"]) { if (!r.result.objectStoreNames.contains(n)) r.result.createObjectStore(n, { keyPath: n === "notes" || n === "drafts" ? "path" : n === "meta" ? "key" : n === "queue" ? "opId" : "body.opId" }); } };
    r.onerror = () => reject(r.error);
    r.onsuccess = () => {
      const db = r.result;
      if (!db.objectStoreNames.contains("drafts")) { db.close(); resolve([]); return; }
      const tx = db.transaction(["drafts"], "readonly");
      const req = tx.objectStore("drafts").getAll();
      req.onerror = () => reject(req.error);
      req.onsuccess = () => { db.close(); resolve((req.result ?? []).map((d) => d.text ?? "")); };
    };
  })`);
  try {
    await p.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await p.send("Emulation.setTouchEmulationEnabled", { enabled: true });
    await p.send("Page.navigate", { url: `${srv.url}/?k=${loadOrCreateMobileKey(root)}#/nota/${noteUrl(note.path)}` });
    await until(() => p.ev<boolean>(`!!document.querySelector(".note-reading") && (document.querySelector(".note-reading")?.textContent ?? "").includes("Contenido confidencial")`), "nota móvil visible");
    unlinkSync(file);
    await until(() => p.ev<boolean>(`document.body.textContent.includes("Esta nota ya no está disponible en este dispositivo")`), "aviso de no disponible", 6000);
    assert.equal(await p.ev<boolean>(`(document.querySelector("main")?.textContent ?? "").includes("Contenido confidencial")`), false, "quita el texto de la pantalla");
    assert.equal(await p.ev<boolean>(`[...document.querySelectorAll("button")].some((b) => /Volver a crear|Copiar texto/.test(b.textContent ?? ""))`), false, "sin recrear ni copiar");
    assert.equal(await p.ev<boolean>(`Object.keys(localStorage).some((k) => k.startsWith("kioku.missingDraft")) || Object.values(localStorage).some((v) => (v ?? "").includes("Contenido confidencial"))`), false, "nada en localStorage");
    assert.equal((await drafts()).some((t) => t.includes("Contenido confidencial")), false, "sin borrador local sin cambios propios");
    await p.ev(`window.dispatchEvent(new Event("kioku:unauthorized"))`);
    await until(() => p.ev<boolean>(`document.body.textContent.includes("Falta la clave de Kioku")`), "pantalla bloqueada");
    assert.equal(await p.ev<boolean>(`Object.keys(localStorage).some((k) => k.startsWith("kioku.missingDraft")) || Object.values(localStorage).some((v) => (v ?? "").includes("Contenido confidencial"))`), false, "tras retirar acceso sigue limpio");
    assert.equal((await drafts()).some((t) => t.includes("Contenido confidencial")), false, "sin borrador tras retirar acceso");
  } finally {
    await p.close(); await srv.close(); j.close(); cleanup();
  }
});

test("navegador · nota en conflicto: salir sin resolverlo o cargar la del disco no pierde lo escrito", { skip: browserSkip, timeout: 90_000 }, async () => {
  const { root, cleanup } = tmpVault();
  const j = await Kioku.open({ root });
  const note = await j.createNote({ title: "Plan en conflicto", type: "note", body: "Texto inicial\n" });
  const srv = await startServer(j, { port: 0, webDir: WEB, key: KEY });
  const p = await launch(mkdtempSync(path.join(tmpdir(), "kioku-conflict-d-")));
  const file = path.join(root, note.path);
  const url = `#/nota/${noteUrl(note.path)}`;
  const offer = `[...document.querySelectorAll('[role=alert]')].some((b) => b.textContent.includes("texto tuyo sin guardar"))`;
  const conflict = `[...document.querySelectorAll('[role=alert]')].some((b) => b.textContent.includes("Cargar versión del disco"))`;
  const click = (label: string) => p.ev(`[...document.querySelectorAll("button")].find((b) => b.textContent.trim() === ${JSON.stringify(label)}).click()`);
  const write = async (text: string) => {
    await until(() => p.ev<boolean>(`!!document.querySelector(".note-edit")`), "nota abierta");
    if (await p.ev<boolean>(`document.querySelector(".editor").hidden`)) await p.ev(`document.querySelector(".note-edit").click()`);
    await until(() => p.ev<boolean>(`!document.querySelector(".editor").hidden && document.activeElement?.classList.contains("cm-content")`), "editor enfocado");
    writeFileSync(file, `${readFileSync(file, "utf8")}externo\n`);
    await p.send("Input.insertText", { text });
    await until(() => p.ev<boolean>(conflict), "conflicto a la vista");
  };
  try {
    await p.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    await p.send("Page.navigate", { url: `${srv.url}/?k=${KEY}${url}` });
    await write("LOCAL_UNO ");
    await p.ev(`location.hash = "#/notas"`);
    await until(() => p.ev<boolean>(`!document.querySelector(".note-layout")`), "fuera de la nota");
    assert.equal(readFileSync(file, "utf8").includes("LOCAL_UNO"), false, "el archivo externo no se pisa");
    await p.ev(`location.hash = ${JSON.stringify(url)}`);
    await until(() => p.ev<boolean>(offer), "al volver se ofrece el texto");
    await click("Ver o copiar");
    await until(() => p.ev<boolean>(`document.querySelector(".note-draft-text")?.textContent.includes("LOCAL_UNO")`), "texto recuperable");
    await click("Descartar");
    await until(() => p.ev<boolean>(`!!document.querySelector('[role=dialog], [role=alertdialog]')`), "confirmación");
    await p.ev(`[...document.querySelectorAll("[role=dialog] button, [role=alertdialog] button")].find((b) => b.textContent.trim() === "Descartar").click()`);
    await until(() => p.ev<boolean>(`!(${offer})`), "descartado");

    await write("LOCAL_DOS ");
    await click("Cargar versión del disco");
    await until(() => p.ev<boolean>(`!(${conflict}) && ${offer}`), "la del disco, con lo propio a salvo");
    await write("LOCAL_TRES ");
    await click("Conservar la mía (sobrescribe)");
    await until(() => readFileSync(file, "utf8").includes("LOCAL_TRES"), "la propia gana");
    await until(() => p.ev<boolean>(`!(${conflict}) && !(${offer})`), "sin avisos pendientes");
  } finally {
    await p.close(); await srv.close(); j.close(); cleanup();
  }
});
