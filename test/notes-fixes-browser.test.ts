// Notas: rutas con espacios/acentos/%/#, nombrado automático, colisiones, Escape, borrado con Deshacer y enlaces [[...]] rotos.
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

const KEY = "f".repeat(64);

async function openDesktop() {
  const { root, cleanup } = tmpVault({ "Notas/100% #1.md": "---\ntype: note\n---\nRaro\n" });
  const j = await Kioku.open({ root });
  await j.createNote({ title: "Destino Prueba", body: "Hola destino\n" });
  await j.createNote({ title: "Entrada", body: "Ver [[No existe ZZ]]\n" });
  await j.createProject("Proyecto Prueba");
  const srv = await startServer(j, { port: 0, webDir: WEB, key: KEY });
  const p = await launch(mkdtempSync(path.join(tmpdir(), "kioku-notas23-")));
  await p.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 840, deviceScaleFactor: 1, mobile: false });
  await p.send("Page.navigate", { url: `${srv.url}/?k=${KEY}#/notas` });
  return {
    root, p, j, srv,
    done: async () => { await p.close(); await srv.close(); j.close(); cleanup(); },
  };
}

async function openMobile() {
  const { root, cleanup } = tmpVault();
  const j = await Kioku.open({ root });
  await j.createNote({ title: "Guía de pintura", body: "**Colores** y rodillos\n" });
  const srv = await startServer(j, { port: 0, webDir: WEB, key: KEY });
  const p = await launch(mkdtempSync(path.join(tmpdir(), "kioku-notas23m-")));
  await p.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 780, deviceScaleFactor: 2, mobile: true });
  await p.send("Emulation.setTouchEmulationEnabled", { enabled: true });
  await p.send("Page.navigate", { url: `${srv.url}/?k=${loadOrCreateMobileKey(root)}#/notas` });
  return {
    root, p, j, srv,
    done: async () => { await p.close(); await srv.close(); j.close(); cleanup(); },
  };
}

test("navegador · notas: renombrar con espacios/acentos/% y desde proyecto no codifica dos veces", { skip: browserSkip, timeout: 60_000 }, async () => {
  const t = await openDesktop();
  try {
    await until(() => t.p.ev<boolean>(`!![...document.querySelectorAll(".rows a")].find((a) => a.textContent === "Destino Prueba")`), "lista de notas");
    await t.p.ev(`[...document.querySelectorAll(".rows a")].find((a) => a.textContent === "Destino Prueba").click()`);
    await until(() => t.p.ev<boolean>(`!!document.querySelector(".note-reading")`), "nota en lectura");
    await until(() => t.p.ev<boolean>(`!!document.querySelector('.note-head button.row-more[aria-label="Opciones de la nota"]')`), "opciones de la nota");
    await t.p.ev(`document.querySelector('.note-head button.row-more[aria-label="Opciones de la nota"]').click()`);
    await until(() => t.p.ev<boolean>(`[...document.querySelectorAll(".pop-list button")].some((b) => b.textContent.includes("Renombrar o mover"))`), "menú de la nota");
    await t.p.ev(`[...document.querySelectorAll(".pop-list button")].find((b) => b.textContent.includes("Renombrar o mover")).click()`);
    await until(() => t.p.ev<boolean>(`!!document.querySelector('form[aria-label="Renombrar o mover nota"]')`), "modal de renombrar");
    await t.p.ev(`(() => {
      const input = document.querySelector('form[aria-label="Renombrar o mover nota"] input');
      input.value = "Destino Renombrado";
      input.dispatchEvent(new Event("input", { bubbles: true }));
    })()`);
    await t.p.ev(`document.querySelector('form[aria-label="Renombrar o mover nota"] button[type="submit"]').click()`);
    await until(() => t.p.ev<boolean>(`location.hash.endsWith("/nota/Notas/Destino%20Renombrado.md") && !!document.querySelector(".note-reading")`), "nota renombrada abierta sin doble codificación");
    assert.equal(await t.p.ev<boolean>(`(document.body.textContent ?? "").includes("No existe")`), false);
    assert.equal(existsSync(path.join(t.root, "Notas/Destino Renombrado.md")), true);

    // Renombra a un nombre con «%» desde la página de un proyecto: se queda en /proyecto con la ruta nueva.
    const projPath = "Proyectos/Proyecto Prueba.md";
    await t.p.ev(`location.hash = "#/proyecto/" + ${JSON.stringify(projPath.split("/").map(encodeURIComponent).join("/"))}`);
    await until(() => t.p.ev<boolean>(`!!document.querySelector(".embedded .note-layout")`), "proyecto con nota embebida");
    await until(() => t.p.ev<boolean>(`!!document.querySelector('.embedded button.row-more[aria-label="Opciones de la nota"]')`), "opciones de la nota");
    await t.p.ev(`document.querySelector('.embedded button.row-more[aria-label="Opciones de la nota"]').click()`);
    await until(() => t.p.ev<boolean>(`[...document.querySelectorAll(".pop-list button")].some((b) => b.textContent.includes("Renombrar o mover"))`), "menú de la nota embebida");
    await t.p.ev(`[...document.querySelectorAll(".pop-list button")].find((b) => b.textContent.includes("Renombrar o mover")).click()`);
    await until(() => t.p.ev<boolean>(`!!document.querySelector('form[aria-label="Renombrar o mover nota"]')`), "modal embebido");
    await t.p.ev(`(() => {
      const input = document.querySelector('form[aria-label="Renombrar o mover nota"] input');
      input.value = "Proyecto Nuevo";
      input.dispatchEvent(new Event("input", { bubbles: true }));
    })()`);
    await t.p.ev(`document.querySelector('form[aria-label="Renombrar o mover nota"] button[type="submit"]').click()`);
    await until(() => t.p.ev<boolean>(`location.hash.startsWith("#/proyecto/") && decodeURIComponent(location.hash).endsWith("/proyecto/Proyectos/Proyecto Nuevo.md") && !!document.querySelector(".embedded .note-layout")`), "proyecto renombrado sigue en /proyecto");
    assert.equal(await t.p.ev<boolean>(`document.querySelector("main h1")?.textContent === "Proyecto Nuevo"`), true);
    assert.equal(await t.p.ev<boolean>(`(document.body.textContent ?? "").includes("No existe")`), false);
    assert.equal(existsSync(path.join(t.root, "Proyectos/Proyecto Nuevo.md")), true);

    // Un nombre externo con «%» y «#» se abre desde su URL codificada una sola vez.
    const weird = "Notas/100% #1.md";
    await t.p.ev(`location.hash = "#/nota/" + ${JSON.stringify(weird.split("/").map(encodeURIComponent).join("/"))}`);
    await until(() => t.p.ev<boolean>(`decodeURIComponent(location.hash).endsWith("/nota/Notas/100% #1.md") && document.querySelector(".note-reading")?.textContent.includes("Raro")`), "nota con % y #");

    // Renombrar con «%» en el título genera un archivo con «%» y abre la nota igualmente.
    await t.p.ev(`location.hash = "#/nota/" + ${JSON.stringify("Notas/Destino Renombrado.md".split("/").map(encodeURIComponent).join("/"))}`);
    await until(() => t.p.ev<boolean>(`!!document.querySelector(".note-reading")`), "volver a la nota");
    await until(() => t.p.ev<boolean>(`!!document.querySelector('.note-head button.row-more[aria-label="Opciones de la nota"]')`), "opciones de la nota");
    await t.p.ev(`document.querySelector('.note-head button.row-more[aria-label="Opciones de la nota"]').click()`);
    await until(() => t.p.ev<boolean>(`[...document.querySelectorAll(".pop-list button")].some((b) => b.textContent.includes("Renombrar o mover"))`), "menú otra vez");
    await t.p.ev(`[...document.querySelectorAll(".pop-list button")].find((b) => b.textContent.includes("Renombrar o mover")).click()`);
    await until(() => t.p.ev<boolean>(`!!document.querySelector('form[aria-label="Renombrar o mover nota"]')`), "modal %");
    await t.p.ev(`(() => {
      const input = document.querySelector('form[aria-label="Renombrar o mover nota"] input');
      input.value = "Informe 100%";
      input.dispatchEvent(new Event("input", { bubbles: true }));
    })()`);
    await t.p.ev(`document.querySelector('form[aria-label="Renombrar o mover nota"] button[type="submit"]').click()`);
    await until(() => t.p.ev<boolean>(`location.hash.endsWith("/nota/Notas/Informe%20100%25.md") && !!document.querySelector(".note-reading")`), "nota con % abierta tras renombrar");
    assert.equal(await t.p.ev<boolean>(`(document.body.textContent ?? "").includes("No existe")`), false);
    assert.equal(existsSync(path.join(t.root, "Notas/Informe 100%.md")), true);
  } finally { await t.done(); }
});

test("navegador · notas: Sin título-2 se nombra sola, collision usa -2, Escape cierra, borrar ofrece Deshacer y [[roto]] ofrece crear", { skip: browserSkip, timeout: 60_000 }, async () => {
  const t = await openDesktop();
  try {
    await t.j.createNote({ title: "Sin título", body: "nota existente\n" });
    await t.j.createNote({ title: "Duplicada", body: "original\n" });
    const originalDuplicada = readFileSync(path.join(t.root, "Notas/Duplicada.md"), "utf8");
    await until(() => t.p.ev<boolean>(`!![...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "Nueva nota")`), "lista con Nueva nota");

    // Sin título-2: nueva nota con Sin título.md ocupado; al salir toma la primera línea.
    await t.p.ev(`[...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "Nueva nota").click()`);
    await until(() => t.p.ev<boolean>(`!!document.querySelector(".cm-content") && document.activeElement?.classList.contains("cm-content")`), "editor de nota nueva");
    assert.equal(await t.p.ev<boolean>(`decodeURIComponent(location.hash).endsWith("/Notas/Sin título-2.md")`), true);
    await t.p.send("Input.insertText", { text: "Nota Tres\ncuerpo tres" });
    await t.p.ev(`document.querySelector('a[href="#/notas"]').click()`);
    await until(() => existsSync(path.join(t.root, "Notas/Nota Tres.md")) && !existsSync(path.join(t.root, "Notas/Sin título-2.md")), "nombrado de Sin título-2");
    assert.match(readFileSync(path.join(t.root, "Notas/Nota Tres.md"), "utf8"), /title: Nota Tres/);

    // Colisión: si el título derivado ya existe, usa Duplicada-2 y no pisa Duplicada.
    await t.p.ev(`[...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "Nueva nota").click()`);
    await until(() => t.p.ev<boolean>(`!!document.querySelector(".cm-content") && document.activeElement?.classList.contains("cm-content")`), "segunda nota nueva");
    await t.p.send("Input.insertText", { text: "Duplicada\ncuerpo duplicado" });
    await t.p.ev(`document.querySelector('a[href="#/notas"]').click()`);
    await until(() => existsSync(path.join(t.root, "Notas/Duplicada-2.md")), "colisión resuelta con Duplicada-2");
    assert.equal(readFileSync(path.join(t.root, "Notas/Duplicada.md"), "utf8"), originalDuplicada);
    assert.match(readFileSync(path.join(t.root, "Notas/Duplicada.md"), "utf8"), /original/);

    // Escape cierra el modal «Renombrar o mover».
    await t.p.ev(`location.hash = "#/nota/" + ${JSON.stringify("Notas/Duplicada-2.md".split("/").map(encodeURIComponent).join("/"))}`);
    await until(() => t.p.ev<boolean>(`!!document.querySelector(".note-reading")`), "nota Duplicada-2 abierta");
    await until(() => t.p.ev<boolean>(`!!document.querySelector('.note-head button.row-more[aria-label="Opciones de la nota"]')`), "opciones de la nota");
    await t.p.ev(`document.querySelector('.note-head button.row-more[aria-label="Opciones de la nota"]').click()`);
    await until(() => t.p.ev<boolean>(`[...document.querySelectorAll(".pop-list button")].some((b) => b.textContent.includes("Renombrar o mover"))`), "menú Duplicada-2");
    await t.p.ev(`[...document.querySelectorAll(".pop-list button")].find((b) => b.textContent.includes("Renombrar o mover")).click()`);
    await until(() => t.p.ev<boolean>(`!!document.querySelector('form[aria-label="Renombrar o mover nota"]')`), "modal Escape");
    await t.p.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await t.p.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await until(() => t.p.ev<boolean>(`!document.querySelector('form[aria-label="Renombrar o mover nota"]')`), "Escape cierra el modal");

    // Borrar desde la propia nota muestra «Movida a la papelera.» con «Deshacer», que restaura el archivo.
    await until(() => t.p.ev<boolean>(`!!document.querySelector('.note-head button.row-more[aria-label="Opciones de la nota"]')`), "opciones de la nota");
    await t.p.ev(`document.querySelector('.note-head button.row-more[aria-label="Opciones de la nota"]').click()`);
    await until(() => t.p.ev<boolean>(`[...document.querySelectorAll(".pop-list button")].some((b) => b.textContent.includes("Mover a la papelera"))`), "menú papelera");
    await t.p.ev(`[...document.querySelectorAll(".pop-list button")].find((b) => b.textContent.includes("Mover a la papelera")).click()`);
    await until(() => t.p.ev<boolean>(`!!document.querySelector('[role="alertdialog"]')`), "confirmación de borrado");
    await t.p.ev(`document.querySelector('[role="alertdialog"] button.danger-solid').click()`);
    await until(() => t.p.ev<boolean>(`location.hash === "#/hoy" && document.querySelector(".toast")?.textContent.includes("Movida a la papelera.") && !!document.querySelector(".toast button")`), "toast con Deshacer");
    await t.p.ev(`document.querySelector(".toast button").click()`);
    await until(() => t.p.ev<boolean>(`document.querySelector(".toast")?.textContent.includes("Nota restaurada.") && !!document.querySelector(".toast")`), "toast restaurada");
    assert.equal(existsSync(path.join(t.root, "Notas/Duplicada-2.md")), true);

    // En modo lectura, un [[enlace]] a una nota inexistente ofrece crearla; Cancelar no crea y Crear sí.
    await t.p.ev(`location.hash = "#/nota/" + ${JSON.stringify("Notas/Entrada.md".split("/").map(encodeURIComponent).join("/"))}`);
    await until(() => t.p.ev<boolean>(`!!document.querySelector(".note-reading a")`), "enlace en lectura");
    await t.p.ev(`document.querySelector(".note-reading a").click()`);
    await until(() => t.p.ev<boolean>(`document.querySelector('[role="alertdialog"]')?.textContent.includes("«No existe ZZ» no existe")`), "diálogo de nota inexistente");
    await t.p.ev(`[...document.querySelectorAll('[role="alertdialog"] button')].find((b) => b.textContent === "Cancelar").click()`);
    await until(() => t.p.ev<boolean>(`!document.querySelector('[role="alertdialog"]')`), "diálogo cancelado");
    assert.equal(existsSync(path.join(t.root, "Notas/No existe ZZ.md")), false);
    await t.p.ev(`document.querySelector(".note-reading a").click()`);
    await until(() => t.p.ev<boolean>(`document.querySelector('[role="alertdialog"]')?.textContent.includes("¿Quieres crear esa nota?")`), "diálogo otra vez");
    await t.p.ev(`[...document.querySelectorAll('[role="alertdialog"] button')].find((b) => b.textContent === "Crear").click()`);
    await until(() => existsSync(path.join(t.root, "Notas/No existe ZZ.md")) && t.p.ev<boolean>(`decodeURIComponent(location.hash).endsWith("/nota/Notas/No existe ZZ.md") && !!document.querySelector(".note-reading")`), "nota creada y abierta");
  } finally { await t.done(); }
});

test("navegador · móvil: renombrar con espacios/acentos, nuevas notas toman título y la vacía no deja basura", { skip: browserSkip, timeout: 60_000 }, async () => {
  const t = await openMobile();
  try {
    await until(() => t.p.ev<boolean>(`!![...document.querySelectorAll(".rows a")].find((a) => a.textContent === "Guía de pintura")`), "lista móvil");

    // Renombrar en móvil con espacios y acentos: una sola codificación y la nota se abre.
    await t.p.ev(`[...document.querySelectorAll(".rows a")].find((a) => a.textContent === "Guía de pintura").click()`);
    await until(() => t.p.ev<boolean>(`!!document.querySelector(".note-reading")`), "nota móvil en lectura");
    await t.p.ev(`document.querySelector(".rename-btn").click()`);
    await until(() => t.p.ev<boolean>(`!!document.querySelector('form[aria-label="Renombrar o mover nota"]')`), "modal móvil");
    await t.p.ev(`(() => {
      const input = document.querySelector('form[aria-label="Renombrar o mover nota"] input');
      input.value = "Sincronización móvil editada";
      input.dispatchEvent(new Event("input", { bubbles: true }));
    })()`);
    await t.p.ev(`document.querySelector('form[aria-label="Renombrar o mover nota"] button[type="submit"]').click()`);
    await until(() => t.p.ev<boolean>(`location.hash === "#/nota/Notas/Sincronizaci%C3%B3n%20m%C3%B3vil%20editada.md" && !!document.querySelector(".note-reading")`), "renombrado móvil abre la nota");
    assert.equal(await t.p.ev<boolean>(`(document.body.textContent ?? "").includes("No existe")`), false);
    assert.equal(existsSync(path.join(t.root, "Notas/Sincronización móvil editada.md")), true);

    // Nueva nota en móvil: al salir toma el título de la primera línea.
    await t.p.ev(`location.hash = "#/notas"`);
    await until(() => t.p.ev<boolean>(`!![...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "Nueva nota")`), "volver a Notas");
    await t.p.ev(`[...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "Nueva nota").click()`);
    await until(() => t.p.ev<boolean>(`!!document.querySelector(".cm-content") && document.activeElement?.classList.contains("cm-content")`), "editor móvil nuevo");
    await t.p.send("Input.insertText", { text: "Nota móvil nueva\ncuerpo móvil" });
    await t.p.ev(`document.querySelector(".note-head .back").click()`);
    await until(() => existsSync(path.join(t.root, "Notas/Nota móvil nueva.md")) && !existsSync(path.join(t.root, "Notas/Sin título.md")), "nota móvil nombrada al salir");
    await until(() => t.p.ev<boolean>(`!![...document.querySelectorAll(".rows a")].find((a) => a.textContent === "Nota móvil nueva")`), "lista móvil actualizada");

    // Nota nueva vacía: al salir va a la papelera y no queda «Sin título».
    await t.p.ev(`[...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "Nueva nota").click()`);
    await until(() => t.p.ev<boolean>(`!!document.querySelector(".cm-content") && document.activeElement?.classList.contains("cm-content")`), "editor móvil vacío");
    await t.p.ev(`document.querySelector(".note-head .back").click()`);
    await until(() => !existsSync(path.join(t.root, "Notas/Sin título.md")), "nota vacía sin basura");
    await until(() => t.p.ev<boolean>(`![...document.querySelectorAll(".rows a")].some((a) => /Sin título/.test(a.textContent ?? ""))`), "lista sin Sin título");
  } finally { await t.done(); }
});

test("navegador · móvil sin red: al salir de una nota nueva no se pierde el texto de la cola", { skip: browserSkip, timeout: 60_000 }, async () => {
  const t = await openMobile();
  try {
    await until(() => t.p.ev<boolean>(`!![...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "Nueva nota")`), "lista móvil sin red");
    await t.p.ev(`[...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "Nueva nota").click()`);
    await until(() => t.p.ev<boolean>(`!!document.querySelector(".cm-content") && document.activeElement?.classList.contains("cm-content")`), "editor móvil sin red");
    await t.p.send("Network.enable");
    await t.p.send("Network.setBypassServiceWorker", { bypass: true });
    await t.p.send("Network.emulateNetworkConditions", { offline: true, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
    await t.p.send("Input.insertText", { text: "Sin red 23\ncontenido que no se pierde" });
    await t.p.ev(`document.querySelector(".note-head .back").click()`);
    await until(() => t.p.ev<boolean>(`location.hash === "#/notas"`), "vuelve a Notas sin red");
    // Mientras no hay red, el servidor no tiene el texto, pero la cola local conserva el borrador y la operación.
    assert.equal(readFileSync(path.join(t.root, "Notas/Sin título.md"), "utf8").includes("Sin red 23"), false);
    const queued = await until(() => t.p.ev<{ draft: string | null; pending: number } | null>(`new Promise((resolve) => {
      const req = indexedDB.open("kioku-offline");
      req.onsuccess = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains("drafts")) return resolve(null);
        const tx = db.transaction(["drafts", "mutations"], "readonly");
        const d = tx.objectStore("drafts").get("Notas/Sin título.md");
        const m = tx.objectStore("mutations").getAll();
        tx.oncomplete = () => {
          const draft = d.result?.text ?? null;
          const pending = m.result.filter((o) => o.body.path === "Notas/Sin título.md" && o.state === "pending").length;
          resolve(draft && draft.includes("Sin red 23") && pending >= 1 ? { draft, pending } : null);
        };
      };
    })`), "borrador y operación en cola");
    assert.match(queued.draft ?? "", /Sin red 23/);
    assert.ok(queued.pending >= 1);
    await t.p.send("Network.emulateNetworkConditions", { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
    await until(() => readFileSync(path.join(t.root, "Notas/Sin título.md"), "utf8").includes("Sin red 23"), "texto sincronizado al volver la red", 15_000);
  } finally { await t.done(); }
});
