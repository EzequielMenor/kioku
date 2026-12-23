// Utilidades puras de adjuntos en notas (JARV-49): tipo por contenido, nombres, enlaces Markdown/Obsidian y rutas.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  attachmentAltFromName, attachmentBaseName, attachmentKindFromName, attachmentLinkDestination,
  decodeMarkdownDestination, detectAttachmentType, encodeMarkdownDestination, extractAttachmentLinks,
  isKiokuAttachmentPath, markdownAttachmentLink, relativeAttachmentPath, resolveRelativeNotePath,
  resolveWikiAttachment, rewriteAttachmentRelativePaths, wikiTargetMatches,
} from "../src/core/attachment-links.ts";

const PNG = Buffer.from("89504e470d0a1a0a0000", "hex");
const PDF = Buffer.from("%PDF-1.7\n", "utf8");

test("el tipo de adjunto lo decide el contenido: imágenes habituales y PDF; SVG/texto no", () => {
  assert.equal(detectAttachmentType(PNG)?.ext, "png");
  assert.equal(detectAttachmentType(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))?.mime, "image/jpeg");
  assert.equal(detectAttachmentType(Buffer.from("GIF89a....", "latin1"))?.ext, "gif");
  const webp = Buffer.alloc(16);
  webp.write("RIFF", 0, "latin1"); webp.write("WEBP", 8, "latin1");
  assert.equal(detectAttachmentType(webp)?.mime, "image/webp");
  const bmp = Buffer.alloc(30);
  bmp.write("BM", 0, "latin1");
  bmp.writeUInt32LE(30, 2);
  assert.equal(detectAttachmentType(bmp)?.ext, "bmp");
  assert.equal(detectAttachmentType(PDF)?.mime, "application/pdf");
  assert.equal(detectAttachmentType(Buffer.from("<svg xmlns=\"http://www.w3.org/2000/svg\"><script>alert(1)</script></svg>")), null);
  assert.equal(detectAttachmentType(Buffer.from("<!doctype html><script>alert(1)</script>")), null);
  assert.equal(detectAttachmentType(Buffer.from("hola mundo")), null);
  assert.equal(detectAttachmentType(Buffer.from("BM texto falso")), null);
});

test("nombre legible sin extensión ni ruta; la extensión la pone el contenido; alt con texto", () => {
  assert.equal(attachmentBaseName("../../etc/In\\forme final.PNG"), "forme final");
  assert.equal(attachmentBaseName("captura.pantalla.2026.png"), "captura.pantalla.2026");
  assert.equal(attachmentBaseName("???"), "Adjunto");
  assert.equal(attachmentBaseName("  ...  "), "Adjunto");
  assert.equal(attachmentAltFromName("Adjuntos/foto playa.jpeg"), "foto playa");
  assert.equal(attachmentAltFromName(".png"), "Adjunto");
  assert.equal(attachmentKindFromName("x.PDF"), "pdf");
  assert.equal(attachmentKindFromName("x.jpeg"), "image");
  assert.equal(attachmentKindFromName("x.svg"), null);
});

test("rutas relativas codificadas compatibles con Markdown/Obsidian y sin salir de la bóveda", () => {
  assert.equal(relativeAttachmentPath("Notas/Diario/Hoy.md", "Adjuntos/foto 1 (a).png"), "../../Adjuntos/foto 1 (a).png");
  assert.equal(relativeAttachmentPath("Hoy.md", "Adjuntos/a.png"), "Adjuntos/a.png");
  const encoded = attachmentLinkDestination("Notas/Hoy.md", "Adjuntos/foto 1 (a).png");
  assert.equal(encoded, "../Adjuntos/foto%201%20%28a%29.png");
  assert.equal(decodeMarkdownDestination(encoded), "../Adjuntos/foto 1 (a).png");
  assert.equal(resolveRelativeNotePath("Notas/Hoy.md", encoded), "Adjuntos/foto 1 (a).png");
  assert.equal(resolveRelativeNotePath("Notas/Hoy.md", "/Adjuntos/foto%201%20%28a%29.png"), "Adjuntos/foto 1 (a).png");
  assert.equal(resolveRelativeNotePath("Notas/Hoy.md", "../../etc/passwd.png"), null);
  assert.equal(resolveRelativeNotePath("Notas/Hoy.md", "../.kioku/secreto.png"), null);
  assert.equal(resolveRelativeNotePath("Notas/Hoy.md", "https://example.com/a.png"), null);
  assert.equal(resolveRelativeNotePath("Notas/Hoy.md", "data:image/png;base64,xx"), null);
  assert.match(markdownAttachmentLink("Notas/Hoy.md", "Adjuntos/foto 1.png", "Foto 1"), /^!\[Foto 1\]\(\.\.\/Adjuntos\/foto%201\.png\)$/);
  assert.equal(encodeMarkdownDestination("Adjuntos/ñandú.png"), "Adjuntos/ñandú.png");
  assert.equal(isKiokuAttachmentPath("Adjuntos/foto.png"), true);
  assert.equal(isKiokuAttachmentPath("Notas/foto.png"), false);
  assert.equal(isKiokuAttachmentPath("Adjuntos/../x.png"), false);
});

test("lee imágenes/enlaces Markdown relativos y ![[archivo]]; ignora código y URLs externas", () => {
  const body = [
    "![Foto](../Adjuntos/foto.png)",
    "![](<../Adjuntos/con espacio.pdf> \"título\")",
    "[doc](../Adjuntos/guia.pdf)",
    "![[captura.png]] y ![[captura.png|300]]",
    "![externa](https://example.com/a.png)",
    "`![no](../Adjuntos/no.png)`",
    "```\n![[tampoco.png]]\n```",
    "[[Nota normal]]",
  ].join("\n");
  const links = extractAttachmentLinks(body, "Notas/Hoy.md");
  assert.deepEqual(links.filter((l) => l.type === "path").map((l) => (l as any).path), ["Adjuntos/foto.png", "Adjuntos/con espacio.pdf", "Adjuntos/guia.pdf"]);
  assert.deepEqual(links.filter((l) => l.type === "wiki").map((l) => (l as any).target), ["captura.png", "captura.png"]);
  assert.equal(links.some((l) => l.type === "path" && l.raw.includes("example.com")), false);
});

test("resuelve ![[...]] por nombre, sufijo o ruta y cuenta menciones a candidatos", () => {
  const files = ["Adjuntos/foto.png", "Notas/foto.png", "Otro/doc.pdf", "Notas/Otra doc.pdf"];
  assert.deepEqual(resolveWikiAttachment("doc.pdf", "Notas/Hoy.md", files), ["Otro/doc.pdf"]);
  assert.deepEqual(resolveWikiAttachment("Adjuntos/foto.png", "Notas/Hoy.md", files), ["Adjuntos/foto.png"]);
  assert.equal(wikiTargetMatches("foto.png", "Adjuntos/foto.png"), true);
  assert.equal(wikiTargetMatches("Adjuntos/foto.png", "Adjuntos/foto.png"), true);
  assert.equal(wikiTargetMatches("otra.png", "Adjuntos/otra.png"), true);
  assert.equal(wikiTargetMatches("doc.pdf", "Adjuntos/otra.png"), false);
});

test("al mover la nota de carpeta se reescriben solo los destinos relativos Markdown, no los ![[...]]", () => {
  const text = "![x](../Adjuntos/foto%201.png) y ![[foto 1.png|200]]\n[doc](../Adjuntos/a.pdf)";
  const resolve = (_noteRel: string, raw: string) => ({ path: raw === "../Adjuntos/foto%201.png" ? "Adjuntos/foto 1.png" : "Adjuntos/a.pdf", source: "relative" as const });
  const moved = rewriteAttachmentRelativePaths(text, "Notas/Hoy.md", "Proyectos/Sub/Tarea.md", resolve);
  assert.equal(moved, "![x](../../Adjuntos/foto%201.png) y ![[foto 1.png|200]]\n[doc](../../Adjuntos/a.pdf)");
  assert.equal(rewriteAttachmentRelativePaths(text, "Notas/Hoy.md", "Otra/Hoy.md", resolve), text, "misma profundidad: la ruta relativa no cambia");
  assert.equal(rewriteAttachmentRelativePaths(text, "Notas/Hoy.md", "Notas/Nueva.md", resolve), text, "mismo directorio: no cambia");
  assert.equal(rewriteAttachmentRelativePaths(text, "Notas/Hoy.md", "Proyectos/Sub/Tarea.md", () => null), text, "lo que no existe o va desde la raíz queda byte a byte");
  assert.equal(resolveRelativeNotePath("Proyectos/Sub/Tarea.md", "../../Adjuntos/foto%201.png"), "Adjuntos/foto 1.png");
});

test("nombre del enlace y PDF: alt no vacío", () => {
  assert.equal(markdownAttachmentLink("a.md", "Adjuntos/x.pdf", " "), "![Adjunto](Adjuntos/x.pdf)");
  assert.equal(attachmentBaseName(""), "Adjunto");
  assert.equal(PDF.subarray(0, 5).toString("latin1"), "%PDF-");
});
