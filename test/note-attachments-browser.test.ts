// Navegador real (Chromium por CDP): pegar/arrastrar adjuntos en el editor, subida, error sin red,
// vista previa con texto alternativo en lectura/editor y en el navegador móvil (JARV-49).
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Kioku } from "../src/core/kioku.ts";
import { startServer } from "../src/server/server.ts";
import { loadOrCreateMobileKey } from "../src/server/key.ts";
import { WEB, browserSkip, launch, until } from "./cdp.ts";
import { tmpVault } from "./helpers.ts";

const KEY = "b".repeat(64);
const PNG_B64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

async function setup(files: Record<string, string> = {}) {
  const { root, cleanup } = tmpVault(files);
  await (async () => { const { promises: fs } = await import("node:fs"); await fs.mkdir(path.join(root, ".kioku"), { recursive: true }); })();
  const j = await Kioku.open({ root, extractAttachment: null });
  const srv = await startServer(j, { port: 0, webDir: WEB, key: KEY });
  const mk = loadOrCreateMobileKey(root);
  return { root, j, srv, mk, done: async () => { await srv.close(); j.close(); cleanup(); } };
}

const pasteScript = (name: string, b64 = PNG_B64) => `(() => {
  const bytes = Uint8Array.from(atob(${JSON.stringify(b64)}), (c) => c.charCodeAt(0));
  const file = new File([bytes], ${JSON.stringify(name)}, { type: "image/png" });
  const dt = new DataTransfer(); dt.items.add(file);
  const ev = new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true });
  document.querySelector(".cm-content").dispatchEvent(ev);
})()`;

const dropScript = (name: string, b64 = PNG_B64) => `(() => {
  const bytes = Uint8Array.from(atob(${JSON.stringify(b64)}), (c) => c.charCodeAt(0));
  const file = new File([bytes], ${JSON.stringify(name)}, { type: "image/png" });
  const dt = new DataTransfer(); dt.items.add(file);
  const el = document.querySelector(".cm-content");
  const r = el.getBoundingClientRect();
  const ev = new DragEvent("drop", { dataTransfer: dt, bubbles: true, cancelable: true, clientX: r.left + 20, clientY: r.top + 20 });
  el.dispatchEvent(ev);
})()`;

test("navegador · pegar y arrastrar una captura la muestran, guardan en la bóveda y se previsualizan", { skip: browserSkip, timeout: 60_000 }, async () => {
  const s = await setup();
  const note = await s.j.createNote({ title: "Prueba adjuntos", type: "note", folder: "Notas", body: "Hola mundo\n" });
  const p = await launch(mkdtempSync(path.join(tmpdir(), "kioku-adj-")));
  try {
    await p.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 840, deviceScaleFactor: 1, mobile: false });
    await p.send("Page.navigate", { url: `${s.srv.url}/?k=${KEY}#/nota/${encodeURIComponent(note.path)}` });
    await until(() => p.ev<boolean>(`!!document.querySelector(".note-reading")`), "nota en lectura");
    await p.ev(`document.querySelector(".note-actions .note-edit").click()`);
    await until(() => p.ev<boolean>(`document.activeElement?.classList.contains("cm-content")`), "editor enfocado");

    await p.ev(pasteScript("captura.png"));
    const saved = path.join(s.root, "Adjuntos/captura.png");
    await until(() => existsSync(saved) && readFileSync(path.join(s.root, note.path), "utf8").includes("../Adjuntos/captura.png"), "imagen pegada y guardada en la nota");
    const body = readFileSync(path.join(s.root, note.path), "utf8");
    assert.match(body, /!\[captura\]\(\.\.\/Adjuntos\/captura\.png\)/);
    assert.equal(readFileSync(saved).subarray(0, 8).toString("hex"), "89504e470d0a1a0a");

    // Vista previa en el editor al dejar la línea de la imagen (sin cursor encima).
    await p.send("Input.insertText", { text: "\n" });
    await until(() => p.ev<boolean>(`!!document.querySelector(".cm-attachment-widget img")`), "vista previa en el editor");
    const editorAlt = await p.ev<string>(`document.querySelector(".cm-attachment-widget img")?.getAttribute("alt") ?? ""`);
    assert.equal(editorAlt, "captura");

    // Sin conexión: lo dice, no inserta enlace roto y no sube nada.
    await p.ev(`Object.defineProperty(navigator, "onLine", { value: false, configurable: true })`);
    const beforeOffline = readFileSync(path.join(s.root, note.path), "utf8");
    await p.ev(pasteScript("sinred.png"));
    await until(() => p.ev<boolean>(`/Sin conexión/.test(document.querySelector(".upload-status")?.textContent ?? "")`), "aviso sin conexión");
    assert.equal(existsSync(path.join(s.root, "Adjuntos/sinred.png")), false, "no sube sin conexión");
    assert.equal(readFileSync(path.join(s.root, note.path), "utf8"), beforeOffline, "no deja un enlace roto");
    await p.ev(`Object.defineProperty(navigator, "onLine", { value: true, configurable: true })`);

    // Arrastrar y soltar otra imagen.
    await p.ev(dropScript("arrastrada.png"));
    const dropped = path.join(s.root, "Adjuntos/arrastrada.png");
    await until(() => existsSync(dropped) && readFileSync(path.join(s.root, note.path), "utf8").includes("arrastrada.png"), "imagen arrastrada");
    assert.match(readFileSync(path.join(s.root, note.path), "utf8"), /!\[arrastrada\]\(\.\.\/Adjuntos\/arrastrada\.png\)/);

    // Lectura: imagen con texto alternativo y servida por la API.
    await p.ev(`[...document.querySelectorAll(".note-actions button")].find((b) => b.textContent === "Ver nota").click()`);
    await until(() => p.ev<boolean>(`(() => { const i = [...document.querySelectorAll(".note-reading img.note-image")].find((x) => x.getAttribute("alt") === "captura"); return !!i && i.complete && i.naturalWidth > 0; })()`), "imagen visible en lectura");
    const img = await p.ev<{ alt: string; src: string }>(`(() => { const i = [...document.querySelectorAll(".note-reading img.note-image")].find((x) => x.getAttribute("alt") === "captura"); return { alt: i.getAttribute("alt"), src: i.getAttribute("src") }; })()`);
    assert.equal(img.alt, "captura");
    assert.match(decodeURIComponent(img.src), /\/api\/attachment\?path=\.\.\/Adjuntos\/captura\.png/);

    // ![[archivo.png]] en una nota se lee como vista previa con texto alternativo.
    await s.j.createNote({ title: "Wiki foto", type: "note", folder: "Notas", body: "![[captura.png|300]]\n" });
    await p.ev(`location.hash = "#/nota/${encodeURIComponent("Notas/Wiki foto.md")}"`);
    await until(() => p.ev<boolean>(`(() => { const i = document.querySelector(".note-reading img.note-image"); return !!i && i.complete && i.naturalWidth>0 && i.getAttribute("src")?.includes("name=captura.png"); })()`), "vista previa ![[...]]");
    assert.equal(await p.ev<string>(`document.querySelector(".note-reading img.note-image")?.getAttribute("alt") ?? ""`), "captura");
  } finally { await p.close(); await s.done(); }
});

test("navegador · PDF: vista previa en lectura y en el editor con texto alternativo", { skip: browserSkip, timeout: 60_000 }, async () => {
  const s = await setup();
  const up = await s.j.addAttachment(Buffer.from("%PDF-1.4\n%prueba\n", "utf8"), "guia.pdf");
  const note = await s.j.createNote({ title: "Doc PDF", type: "note", folder: "Notas", body: "![Guía de uso](../Adjuntos/guia.pdf)\n" });
  const p = await launch(mkdtempSync(path.join(tmpdir(), "kioku-adj-pdf-")));
  try {
    await p.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 840, deviceScaleFactor: 1, mobile: false });
    await p.send("Page.navigate", { url: `${s.srv.url}/?k=${KEY}#/nota/${encodeURIComponent(note.path)}` });
    await until(() => p.ev<boolean>(`!!document.querySelector(".note-reading .note-pdf iframe.pdf-preview")`), "visor PDF en lectura");
    const info = await p.ev<{ title: string; label: string; href: string }>(`(() => {
      const box = document.querySelector(".note-reading .note-pdf");
      const iframe = box.querySelector("iframe.pdf-preview");
      const a = box.querySelector("a");
      return { title: iframe.getAttribute("title"), label: a.textContent, href: a.getAttribute("href") };
    })()`);
    assert.equal(info.title, "Guía de uso");
    assert.match(info.label, /Guía de uso/);
    assert.match(decodeURIComponent(info.href), /\/api\/attachment\?path=\.\.\/Adjuntos\/guia\.pdf/);
    await p.ev(`document.querySelector(".note-actions .note-edit").click()`);
    await until(() => p.ev<boolean>(`document.activeElement?.classList.contains("cm-content")`), "editor PDF enfocado");
    await p.send("Input.dispatchKeyEvent", { type: "keyDown", key: "ArrowDown", code: "ArrowDown", windowsVirtualKeyCode: 40 });
    await p.send("Input.dispatchKeyEvent", { type: "keyUp", key: "ArrowDown", code: "ArrowDown", windowsVirtualKeyCode: 40 });
    await until(() => p.ev<boolean>(`!!document.querySelector('.cm-attachment-widget[data-kind="pdf"] a')`), "widget PDF en editor");
    assert.match(await p.ev<string>(`document.querySelector('.cm-attachment-widget[data-kind="pdf"] a')?.textContent ?? ""`), /Guía de uso/);
    assert.equal(up.kind, "pdf");
  } finally { await p.close(); await s.done(); }
});

test("navegador · móvil: la vista previa del adjunto se ve en la PWA y en el editor con texto alternativo", { skip: browserSkip, timeout: 60_000 }, async () => {
  const s = await setup();
  await s.j.vault.writeInternal("mobile.json", JSON.stringify({ exclude: ["Privado/"] }));
  const up = await s.j.addAttachment(Buffer.from(PNG_B64, "base64"), "captura.png");
  const note = await s.j.createNote({ title: "Foto móvil", type: "note", folder: "Notas", body: "![Captura de pantalla](../Adjuntos/captura.png)\n" });
  const p = await launch(mkdtempSync(path.join(tmpdir(), "kioku-adj-mov-")));
  try {
    await p.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await p.send("Page.navigate", { url: `${s.srv.url}/?k=${s.mk}#/nota/${encodeURIComponent(note.path)}` });
    await until(() => p.ev<boolean>(`!!document.querySelector(".note-reading img.note-image") && (() => { const i = document.querySelector(".note-reading img.note-image"); return i.complete && i.naturalWidth > 0; })()`), "imagen visible en móvil");
    const info = await p.ev<{ alt: string; width: number; scroll: number; editable: boolean }>(`(() => {
      const i = document.querySelector(".note-reading img.note-image");
      return { alt: i.getAttribute("alt"), width: i.getBoundingClientRect().width, scroll: document.documentElement.scrollWidth, editable: !!document.querySelector(".note-actions .note-edit") };
    })()`);
    assert.equal(info.alt, "Captura de pantalla");
    assert.ok(info.width <= 390, `la imagen no desborda: ${info.width}`);
    assert.ok(info.scroll <= 390, `sin scroll horizontal: ${info.scroll}`);

    await p.ev(`document.querySelector(".note-actions .note-edit").click()`);
    await until(() => p.ev<boolean>(`document.activeElement?.classList.contains("cm-content")`), "editor móvil enfocado");
    await p.send("Input.dispatchKeyEvent", { type: "keyDown", key: "ArrowDown", code: "ArrowDown", windowsVirtualKeyCode: 40 });
    await p.send("Input.dispatchKeyEvent", { type: "keyUp", key: "ArrowDown", code: "ArrowDown", windowsVirtualKeyCode: 40 });
    await until(() => p.ev<boolean>(`!!document.querySelector(".cm-attachment-widget img")`), "preview en editor móvil");
    assert.equal(await p.ev<string>(`document.querySelector(".cm-attachment-widget img")?.getAttribute("alt") ?? ""`), "Captura de pantalla");
    assert.equal(up.path, "Adjuntos/captura.png");
  } finally { await p.close(); await s.done(); }
});
