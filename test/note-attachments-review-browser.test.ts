// Revisión JARV-49 en navegador real: vista previa desde ruta raíz, posición/cursor al subir,
// portapapeles con texto+imagen, aviso al cambiar de nota, PDF visible por captura y móvil antes de guardar.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Kioku } from "../src/core/kioku.ts";
import { startServer } from "../src/server/server.ts";
import { loadOrCreateMobileKey } from "../src/server/key.ts";
import { WEB, browserSkip, launch, until, sleep } from "./cdp.ts";
import { tmpVault } from "./helpers.ts";

const KEY = "d".repeat(64);
const PNG_B64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

function minimalPdf(label = "PDF VISIBLE"): Buffer {
  const stream = `BT /F1 48 Tf 40 160 Td (${label}) Tj ET`;
  const objs = [
    "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
    "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
    "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 500 300] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>\nendobj\n",
    `4 0 obj\n<< /Length ${stream.length} >>\nstream\n${stream}\nendstream\nendobj\n`,
    "5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n",
  ];
  let pdf = "%PDF-1.4\n";
  const offsets: number[] = [];
  for (const obj of objs) { offsets.push(Buffer.byteLength(pdf)); pdf += obj; }
  const xrefAt = Buffer.byteLength(pdf);
  pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (const o of offsets) pdf += `${String(o).padStart(10, "0")} 00000 n \n`;
  pdf += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xrefAt}\n%%EOF\n`;
  return Buffer.from(pdf, "latin1");
}

async function setup(files: Record<string, string> = {}) {
  const { root, cleanup } = tmpVault(files);
  mkdirSync(path.join(root, ".kioku"), { recursive: true });
  writeFileSync(path.join(root, ".kioku/mobile.json"), JSON.stringify({ exclude: ["Privado/"] }));
  const j = await Kioku.open({ root, extractAttachment: null });
  const srv = await startServer(j, { port: 0, webDir: WEB, key: KEY });
  const mk = loadOrCreateMobileKey(root);
  return { root, j, srv, mk, done: async () => { await srv.close(); j.close(); cleanup(); } };
}

const installFetch = (p: Awaited<ReturnType<typeof launch>>, opts: { delayNeedle?: string; delayMethod?: string; delayMs?: number; countNeedle?: string; countMethod?: string }) => p.ev(`(() => {
  const real = window.__realFetch || window.fetch;
  window.__realFetch = real;
  window.__uploadPosts = 0;
  window.fetch = (u, i) => {
    const url = typeof u === "string" ? u : (u && u.url) || String(u);
    const method = ((i && i.method) || (typeof u === "string" ? "GET" : (u && u.method) || "GET")).toUpperCase();
    if (url.includes(${JSON.stringify(opts.countNeedle ?? "\u0000")}) && method === ${JSON.stringify(opts.countMethod ?? "")}) window.__uploadPosts++;
    if (url.includes(${JSON.stringify(opts.delayNeedle ?? "\u0000")}) && method === ${JSON.stringify(opts.delayMethod ?? "")}) {
      return new Promise((resolve, reject) => setTimeout(() => real(u, i).then(resolve, reject), ${opts.delayMs ?? 0}));
    }
    return real(u, i);
  };
})()`);

const pasteFile = (name: string, text?: string) => `(() => {
  const bytes = Uint8Array.from(atob(${JSON.stringify(PNG_B64)}), (c) => c.charCodeAt(0));
  const dt = new DataTransfer();
  dt.items.add(new File([bytes], ${JSON.stringify(name)}, { type: "image/png" }));
  ${text !== undefined ? `dt.setData("text/plain", ${JSON.stringify(text)});` : ""}
  const ev = new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true });
  const el = document.querySelector(".cm-content");
  const ok = el.dispatchEvent(ev);
  return { ok, prevented: ev.defaultPrevented };
})()`;

const key = async (p: Awaited<ReturnType<typeof launch>>, name: string, vk: number, code = name) => {
  await p.send("Input.dispatchKeyEvent", { type: "keyDown", key: name, code, windowsVirtualKeyCode: vk });
  await p.send("Input.dispatchKeyEvent", { type: "keyUp", key: name, code, windowsVirtualKeyCode: vk });
};

test("4 navegador · vista previa desde la raíz de la bóveda (![](Adjuntos/x.png) en Notas)", { skip: browserSkip, timeout: 60_000 }, async () => {
  const s = await setup();
  const up = await s.j.addAttachment(Buffer.from(PNG_B64, "base64"), "foto.png");
  const note = await s.j.createNote({ title: "Raíz", folder: "Notas", body: `![Foto](Adjuntos/foto.png)\n` });
  const p = await launch(mkdtempSync(path.join(tmpdir(), "kioku-adj-")));
  try {
    await p.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 840, deviceScaleFactor: 1, mobile: false });
    await p.send("Page.navigate", { url: `${s.srv.url}/?k=${KEY}#/nota/${encodeURIComponent(note.path)}` });
    await until(() => p.ev<boolean>(`(() => { const i = document.querySelector(".note-reading img.note-image"); return !!i && i.complete && i.naturalWidth > 0; })()`), "imagen root-relative visible");
    assert.equal(await p.ev<string>(`document.querySelector(".note-reading img.note-image")?.getAttribute("alt") ?? ""`), "Foto");
    assert.equal(up.path, "Adjuntos/foto.png");
  } finally { await p.close(); await s.done(); }
});

test("11 navegador · al escribir mientras sube el enlace sigue la posición; si el cursor se movió, no salta", { skip: browserSkip, timeout: 60_000 }, async () => {
  const s = await setup();
  const n1 = await s.j.createNote({ title: "Posición", folder: "Notas", body: "hola\n" });
  const n2 = await s.j.createNote({ title: "Cursor", folder: "Notas", body: "inicio\n\n" });
  const p = await launch(mkdtempSync(path.join(tmpdir(), "kioku-adj-")));
  try {
    await p.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 840, deviceScaleFactor: 1, mobile: false });
    await p.send("Page.navigate", { url: `${s.srv.url}/?k=${KEY}#/nota/${encodeURIComponent(n1.path)}` });
    await until(() => p.ev<boolean>(`!!document.querySelector(".note-reading")`), "nota 1");
    await p.ev(`document.querySelector(".note-actions .note-edit").click()`);
    await until(() => p.ev<boolean>(`document.activeElement?.classList.contains("cm-content")`), "editor 1 enfocado");
    await key(p, "End", 35);
    await installFetch(p, { delayNeedle: "/api/attachment", delayMethod: "POST", delayMs: 700 });
    await p.ev(pasteFile("lento.png"));
    await sleep(80);
    await p.send("Input.insertText", { text: " mundo" });
    await until(() => readFileSync(path.join(s.root, n1.path), "utf8").includes("Adjuntos/lento.png"), "enlace insertado tras escribir");
    const txt1 = readFileSync(path.join(s.root, n1.path), "utf8");
    assert.match(txt1, /hola mundo!\[lento\]\(\.\.\/Adjuntos\/lento\.png\)/, "no parte la palabra ni cae en medio");
    assert.doesNotMatch(txt1, /hola!\[/);

    await p.ev(`location.hash = "#/nota/${encodeURIComponent(n2.path)}"`);
    await until(() => p.ev<boolean>(`!!document.querySelector(".note-reading") && document.querySelector(".note-reading")?.textContent.includes("inicio")`), "nota 2");
    await p.ev(`document.querySelector(".note-actions .note-edit").click()`);
    await until(() => p.ev<boolean>(`document.activeElement?.classList.contains("cm-content")`), "editor 2 enfocado");
    await key(p, "End", 35);
    await p.ev(pasteFile("mueve.png"));
    await sleep(80);
    await key(p, "Home", 36);
    await until(() => readFileSync(path.join(s.root, n2.path), "utf8").includes("Adjuntos/mueve.png"), "enlace 2 insertado");
    await p.send("Input.insertText", { text: "X" });
    await until(() => readFileSync(path.join(s.root, n2.path), "utf8").includes("Xinicio"), "el cursor siguió al inicio, no saltó al enlace");
    assert.match(readFileSync(path.join(s.root, n2.path), "utf8"), /^Xinicio!\[mueve\]/m);
  } finally { await p.close(); await s.done(); }
});

test("12 navegador · pegar texto e imagen a la vez (Excel/Word/web) pega el texto y no sube la imagen", { skip: browserSkip, timeout: 60_000 }, async () => {
  const s = await setup();
  const note = await s.j.createNote({ title: "Portapapeles", folder: "Notas", body: "hola\n" });
  const p = await launch(mkdtempSync(path.join(tmpdir(), "kioku-adj-")));
  try {
    await p.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 840, deviceScaleFactor: 1, mobile: false });
    await p.send("Page.navigate", { url: `${s.srv.url}/?k=${KEY}#/nota/${encodeURIComponent(note.path)}` });
    await until(() => p.ev<boolean>(`!!document.querySelector(".note-reading")`), "nota");
    await p.ev(`document.querySelector(".note-actions .note-edit").click()`);
    await until(() => p.ev<boolean>(`document.activeElement?.classList.contains("cm-content")`), "editor");
    await installFetch(p, { countNeedle: "/api/attachment", countMethod: "POST" });
    await p.ev(pasteFile("pegada.png", "TEXTO DE EXCEL"));
    await until(() => p.ev<boolean>(`(document.querySelector(".cm-content")?.textContent ?? "").includes("TEXTO DE EXCEL")`), "el texto del portapapeles se pega como siempre");
    await sleep(250);
    assert.equal(await p.ev<number>(`window.__uploadPosts`), 0, "no se sube la imagen cuando hay texto");
    assert.equal(existsSync(path.join(s.root, "Adjuntos/pegada.png")), false);
  } finally { await p.close(); await s.done(); }
});

test("13 navegador · cambiar de nota durante la subida avisa dónde quedó el archivo", { skip: browserSkip, timeout: 60_000 }, async () => {
  const s = await setup();
  const n1 = await s.j.createNote({ title: "Una", folder: "Notas", body: "hola\n" });
  await s.j.createNote({ title: "Otra", folder: "Notas", body: "otra\n" });
  const p = await launch(mkdtempSync(path.join(tmpdir(), "kioku-adj-")));
  try {
    await p.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 840, deviceScaleFactor: 1, mobile: false });
    await p.send("Page.navigate", { url: `${s.srv.url}/?k=${KEY}#/nota/${encodeURIComponent(n1.path)}` });
    await until(() => p.ev<boolean>(`!!document.querySelector(".note-reading")`), "nota 1");
    await p.ev(`document.querySelector(".note-actions .note-edit").click()`);
    await until(() => p.ev<boolean>(`document.activeElement?.classList.contains("cm-content")`), "editor 1");
    await installFetch(p, { delayNeedle: "/api/attachment", delayMethod: "POST", delayMs: 800 });
    await p.ev(pasteFile("perdida.png"));
    await sleep(100);
    await p.ev(`location.hash = "#/nota/${encodeURIComponent("Notas/Otra.md")}"`);
    await until(() => p.ev<boolean>(`decodeURIComponent(location.hash).endsWith("/Notas/Otra.md") && !!document.querySelector(".note-reading")`), "cambió a otra nota");
    await until(() => p.ev<boolean>(`/perdida\\.png/.test(document.querySelector(".toast")?.textContent ?? "") && /Adjuntos\\/perdida\\.png/.test(document.querySelector(".toast")?.textContent ?? "")`), "aviso con la ruta del adjunto");
    assert.equal(existsSync(path.join(s.root, "Adjuntos/perdida.png")), true);
    assert.doesNotMatch(readFileSync(path.join(s.root, n1.path), "utf8"), /Adjuntos\/perdida\.png/);
  } finally { await p.close(); await s.done(); }
});

test("14 navegador · PDF visible en lectura por captura real, sin sandbox que lo bloquee; en el editor solo ficha", { skip: browserSkip, timeout: 60_000 }, async () => {
  const s = await setup();
  const up = await s.j.addAttachment(minimalPdf(), "guia.pdf");
  const note = await s.j.createNote({ title: "Doc PDF", folder: "Notas", body: "![Guía](../Adjuntos/guia.pdf)\n" });
  const p = await launch(mkdtempSync(path.join(tmpdir(), "kioku-adj-pdf-")));
  try {
    const r = await fetch(`${s.srv.url}/api/attachment?path=${encodeURIComponent(up.path)}`, { headers: { "x-kioku-key": KEY } });
    assert.equal(r.status, 200);
    assert.equal(r.headers.get("content-type"), "application/pdf");
    assert.equal(r.headers.get("x-content-type-options"), "nosniff");
    assert.doesNotMatch(r.headers.get("content-security-policy") ?? "", /\bsandbox\b/, "Chrome no pinta PDF en iframe con CSP sandbox");
    await p.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
    await p.send("Page.navigate", { url: `${s.srv.url}/?k=${KEY}#/nota/${encodeURIComponent(note.path)}` });
    await until(() => p.ev<boolean>(`!!document.querySelector(".note-reading .note-pdf iframe.pdf-preview")`), "iframe PDF");
    await until(() => p.ev<boolean>(`(() => { const f = document.querySelector(".note-reading .note-pdf iframe.pdf-preview"); const r = f.getBoundingClientRect(); return r.width > 100 && r.height > 100; })()`), "tamaño de iframe");
    await sleep(1500);
    const rect = await p.ev<{ x: number; y: number; width: number; height: number }>(`(() => { const r = document.querySelector(".note-reading .note-pdf iframe.pdf-preview").getBoundingClientRect(); return { x: r.left, y: r.top, width: r.width, height: r.height }; })()`);
    const shot = await p.send("Page.captureScreenshot", { format: "png", clip: { x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width), height: Math.round(rect.height), scale: 1 } });
    const stats = await p.ev<{ colors: number; variance: number; w: number; h: number }>(`(async () => {
      const img = new Image(); img.src = "data:image/png;base64," + ${JSON.stringify(shot.data)};
      await img.decode();
      const c = document.createElement("canvas"); c.width = img.width; c.height = img.height;
      const ctx = c.getContext("2d"); ctx.drawImage(img, 0, 0);
      const d = ctx.getImageData(0, 0, c.width, c.height).data;
      const colors = new Set(); let sum = 0, sum2 = 0, n = 0;
      for (let i = 0; i < d.length; i += 4 * 53) {
        colors.add((d[i] >> 4) + "," + (d[i + 1] >> 4) + "," + (d[i + 2] >> 4));
        const lum = (d[i] + d[i + 1] + d[i + 2]) / 3; sum += lum; sum2 += lum * lum; n++;
      }
      return { colors: colors.size, variance: sum2 / n - (sum / n) ** 2, w: c.width, h: c.height };
    })()`);
    assert.ok(stats.w > 100 && stats.h > 100, JSON.stringify(stats));
    assert.ok(stats.colors >= 8 && stats.variance > 10, `el PDF debe verse de verdad, no solo existir el iframe: ${JSON.stringify(stats)}`);

    await p.ev(`document.querySelector(".note-actions .note-edit").click()`);
    await until(() => p.ev<boolean>(`document.activeElement?.classList.contains("cm-content")`), "editor PDF");
    await key(p, "ArrowDown", 40);
    await until(() => p.ev<boolean>(`!!document.querySelector('.cm-attachment-widget[data-kind="pdf"] a')`), "ficha PDF en editor");
    assert.equal(await p.ev<boolean>(`!!document.querySelector('.cm-attachment-widget[data-kind="pdf"] iframe')`), false, "en el editor no hay visor incrustado");
  } finally { await p.close(); await s.done(); }
});

test("15 navegador móvil · la vista previa del adjunto recién subido funciona antes de guardar la nota y después", { skip: browserSkip, timeout: 60_000 }, async () => {
  const s = await setup();
  const note = await s.j.createNote({ title: "Móvil subida", folder: "Notas", body: "inicio\n\n" });
  const p = await launch(mkdtempSync(path.join(tmpdir(), "kioku-adj-mov-")));
  try {
    await p.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await p.send("Page.navigate", { url: `${s.srv.url}/?k=${s.mk}#/nota/${encodeURIComponent(note.path)}` });
    await until(() => p.ev<boolean>(`!!document.querySelector(".note-reading")`), "nota móvil");
    await p.ev(`document.querySelector(".note-actions .note-edit").click()`);
    await until(() => p.ev<boolean>(`document.activeElement?.classList.contains("cm-content")`), "editor móvil");
    // Retrasa el guardado de la nota para comprobar la vista previa antes de que exista el enlace guardado.
    await installFetch(p, { delayNeedle: "/api/note", delayMethod: "PUT", delayMs: 1800 });
    await p.ev(pasteFile("recien.png"));
    await key(p, "ArrowDown", 40);
    await until(() => p.ev<boolean>(`(() => { const i = document.querySelector(".cm-attachment-widget img"); return !!i && i.complete && i.naturalWidth > 0; })()`), "vista previa móvil antes de guardar");
    assert.doesNotMatch(readFileSync(path.join(s.root, note.path), "utf8"), /Adjuntos\/recien\.png/, "la nota aún no se ha guardado");
    await until(() => readFileSync(path.join(s.root, note.path), "utf8").includes("Adjuntos/recien.png"), "nota guardada con el enlace");
    await p.ev(`document.querySelector(".note-actions .note-edit").click()`);
    await until(() => p.ev<boolean>(`(() => { const i = document.querySelector(".note-reading img.note-image"); return !!i && i.complete && i.naturalWidth > 0; })()`), "vista previa móvil tras guardar");
    const r = await fetch(`${s.srv.url}/api/attachment?path=${encodeURIComponent("Adjuntos/recien.png")}`, { headers: { "x-kioku-key": s.mk } });
    assert.equal(r.status, 200);
  } finally { await p.close(); await s.done(); }
});
