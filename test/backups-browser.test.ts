// Navegador · Ajustes → Copias de seguridad: lista, vista previa, confirmación y restauración preparada; oculto en móvil.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Kioku } from "../src/core/kioku.ts";
import { BackupManager, INDEX_FILE, restoreJournalPath } from "../src/core/backups.ts";
import { startServer } from "../src/server/server.ts";
import { loadOrCreateMobileKey } from "../src/server/key.ts";
import { WEB, browserSkip, launch, until } from "./cdp.ts";

const KEY = "e".repeat(64);

async function setup() {
  const base = mkdtempSync(path.join(tmpdir(), "kioku-backups-browser-"));
  const root = path.join(base, "boveda");
  const folder = path.join(base, "copias");
  mkdirSync(path.join(root, "Notas"), { recursive: true });
  writeFileSync(path.join(root, "Notas/A.md"), "# A\n\ncontenido inicial\n");
  const j = await Kioku.open({ root });
  await j.createNote({ title: "Original", body: "contenido original\n" });
  const manager = new BackupManager({ vaultRoot: root, prefsPath: path.join(base, "machine", "prefs.json") });
  await manager.configure(folder);
  const backup = await manager.runBackupNow();
  // Cambio posterior para que la vista previa muestre diferencias.
  await j.createNote({ title: "Nueva actual", body: "solo en la bóveda actual\n" });
  const srv = await startServer(j, { port: 0, webDir: WEB, key: KEY, backups: manager });
  return { base, root, folder, j, manager, backup, srv, done: async () => { await srv.close(); j.close(); rmSync(base, { recursive: true, force: true }); } };
}

test("navegador · Ajustes → Copias de seguridad: lista, vista previa, confirmación con aviso de reemparejar y restauración preparada", { skip: browserSkip, timeout: 90_000 }, async () => {
  const s = await setup();
  const profile = mkdtempSync(path.join(tmpdir(), "kioku-backups-profile-"));
  let page: Awaited<ReturnType<typeof launch>> | undefined;
  try {
    page = await launch(profile);
    await page.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
    await page.send("Page.navigate", { url: `${s.srv.url}/?k=${KEY}#/ajustes/copias` });
    await until(() => page!.ev<boolean>(`document.body.textContent.includes("Copias de seguridad") && !!document.querySelector(".backups-list")`), "Ajustes de copias con lista");
    assert.equal(await page.ev<string>(`document.querySelector("#backup-folder")?.value`), s.folder, "muestra la carpeta elegida");
    assert.ok(await page.ev<boolean>(`document.body.textContent.includes("Diarias") && document.body.textContent.includes("Semanales") && document.body.textContent.includes("Mensuales")`), "tabla de rotación visible");
    assert.ok(await page.ev<boolean>(`document.body.textContent.includes("volver a emparejar los móviles")`), "aviso de reemparejar");
    assert.equal(await page.ev<boolean>(`document.body.textContent.includes("Nueva actual")`), false);

    await page.ev(`[...document.querySelectorAll(".backups-list button")].find((b) => b.textContent.includes("Revisar y restaurar")).click()`);
    await until(() => page!.ev<boolean>(`!!document.querySelector(".backup-preview")`), "vista previa de restauración");
    const previewText = await page.ev<string>(`document.querySelector(".backup-preview")?.textContent ?? ""`);
    assert.match(previewText, /Qué cambiaría/);
    assert.match(previewText, /Notas: \d+ añadidas/);
    assert.match(previewText, /volver a emparejar los móviles/i);
    assert.match(previewText, /la bóveda actual no se toca hasta reiniciar Kioku/);

    await page.ev(`[...document.querySelectorAll(".backup-preview button")].find((b) => b.textContent.trim() === "Restaurar esta copia").click()`);
    await until(() => page!.ev<boolean>(`!!document.querySelector("dialog.modal")`), "confirmación clara");
    const dialogText = await page.ev<string>(`document.querySelector("dialog.modal")?.textContent ?? ""`);
    assert.match(dialogText, /¿Restaurar esta copia\?/);
    assert.match(dialogText, /copia verificada de la bóveda actual/);
    assert.match(dialogText, /volver a emparejar los móviles/);
    await page.ev(`[...document.querySelectorAll("dialog.modal button")].find((b) => b.textContent.trim() === "Restaurar esta copia").click()`);
    await until(() => page!.ev<boolean>(`document.body.textContent.includes("Restauración preparada")`), "mensaje de restauración preparada");
    assert.equal(existsSync(restoreJournalPath(s.root)), true, "la restauración queda preparada para activarse al reiniciar");

    // Aviso global (también fuera de Ajustes) con «Reiniciar ahora» y «Cancelar restauración».
    await until(() => page!.ev<boolean>(`!!document.querySelector(".backups-banner") && document.querySelector(".backups-banner").textContent.includes("Restauración pendiente") && [...document.querySelectorAll(".backups-banner button")].some((b) => b.textContent.trim() === "Reiniciar ahora") && [...document.querySelectorAll(".backups-banner button")].some((b) => b.textContent.trim() === "Cancelar restauración")`), "aviso global de restauración pendiente");
    await page.ev(`location.hash = "#/hoy"`);
    await until(() => page!.ev<boolean>(`location.hash === "#/hoy" && !!document.querySelector(".backups-banner") && document.querySelector(".backups-banner").textContent.includes("Restauración pendiente") && [...document.querySelectorAll(".backups-banner button")].some((b) => b.textContent.trim() === "Cancelar restauración")`), "aviso global también en Hoy");
    await page.ev(`[...document.querySelectorAll(".backups-banner button")].find((b) => b.textContent.trim() === "Cancelar restauración").click()`);
    await until(() => page!.ev<boolean>(`!document.querySelector(".backups-banner")?.textContent.includes("Restauración pendiente")`), "aviso cancelado");
    assert.equal(existsSync(restoreJournalPath(s.root)), false, "cancelar retira la restauración preparada");
    assert.equal(existsSync(path.join(s.root, "Notas", "Nueva actual.md")), true, "la bóveda actual sigue intacta al cancelar");
  } finally {
    await page?.close();
    await s.done();
    rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});

test("navegador · aviso de restauración completada con ruta, tamaño y recuperación; nada borra la bóveda anterior", { skip: browserSkip, timeout: 90_000 }, async () => {
  const base = mkdtempSync(path.join(tmpdir(), "kioku-backups-done-"));
  const root = path.join(base, "boveda");
  const profile = mkdtempSync(path.join(tmpdir(), "kioku-backups-profile-done-"));
  let page: Awaited<ReturnType<typeof launch>> | undefined;
  let j: Awaited<ReturnType<typeof Kioku.open>> | undefined;
  let srv: Awaited<ReturnType<typeof startServer>> | undefined;
  try {
    mkdirSync(path.join(root, "Notas"), { recursive: true });
    writeFileSync(path.join(root, "Notas", "A.md"), "# A\n\ncontenido\n");
    const j0 = await Kioku.open({ root });
    await j0.createNote({ title: "Original", body: "original\n" });
    j0.close();
    const manager = new BackupManager({ vaultRoot: root, prefsPath: path.join(base, "machine", "prefs.json") });
    await manager.configure(path.join(base, "copias"));
    const backup = await manager.runBackupNow();
    mkdirSync(path.join(base, "copias"), { recursive: true });
    await manager.prepareRestore(backup.entry.name, true);
    const notice = await manager.activatePendingOnDaemonStart();
    assert.ok(notice && notice.previousDir && notice.previousBytes > 0);
    assert.equal(existsSync(notice!.previousDir), true);
    j = await Kioku.open({ root });
    srv = await startServer(j, { port: 0, webDir: WEB, key: KEY, backups: manager });
    page = await launch(profile);
    await page.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
    await page.send("Page.navigate", { url: `${srv.url}/?k=${KEY}#/hoy` });
    await until(() => page!.ev<boolean>(`!!document.querySelector(".backups-banner") && document.querySelector(".backups-banner").textContent.includes("Restauración completada")`), "aviso de restauración completada");
    const text = await page.ev<string>(`document.querySelector(".backups-banner")?.textContent ?? ""`);
    assert.ok(text.includes(notice!.previousDir), "muestra dónde quedó la bóveda anterior");
    assert.match(text, /\d+(?:[.,]\d+)? (?:KB|MB|GB|B)/);
    assert.match(text, /renombra esa carpeta/i);
    assert.equal(existsSync(notice!.previousDir), true);
    await page.ev(`[...document.querySelectorAll(".backups-banner button")].find((b) => b.textContent.trim() === "Cerrar aviso").click()`);
    await until(() => page!.ev<boolean>(`!document.querySelector(".backups-banner")?.textContent.includes("Restauración completada")`), "aviso cerrado");
    assert.equal(existsSync(notice!.previousDir), true, "cerrar el aviso no borra la bóveda anterior");
    assert.equal((await manager.status()).restoreNotice, null);
  } finally {
    await page?.close();
    if (srv) await srv.close();
    j?.close();
    rmSync(base, { recursive: true, force: true });
    rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});

test("navegador · copia marcada por anomalía con botón «Es correcto, usar esta como referencia»", { skip: browserSkip, timeout: 90_000 }, async () => {
  const base = mkdtempSync(path.join(tmpdir(), "kioku-backups-anom-"));
  const root = path.join(base, "boveda");
  const profile = mkdtempSync(path.join(tmpdir(), "kioku-backups-profile-anom-"));
  let page: Awaited<ReturnType<typeof launch>> | undefined;
  let j: Awaited<ReturnType<typeof Kioku.open>> | undefined;
  let srv: Awaited<ReturnType<typeof startServer>> | undefined;
  try {
    mkdirSync(path.join(root, "Notas"), { recursive: true });
    for (let i = 0; i < 10; i++) writeFileSync(path.join(root, "Notas", `n${i}.md`), `nota ${i}\n`);
    const j0 = await Kioku.open({ root });
    j0.close();
    const manager = new BackupManager({ vaultRoot: root, prefsPath: path.join(base, "machine", "prefs.json") });
    await manager.configure(path.join(base, "copias"));
    await manager.runBackupNow();
    for (let i = 0; i < 8; i++) rmSync(path.join(root, "Notas", `n${i}.md`), { force: true });
    const anomalous = await manager.runBackupNow();
    assert.ok(anomalous.entry.warning);
    j = await Kioku.open({ root });
    srv = await startServer(j, { port: 0, webDir: WEB, key: KEY, backups: manager });
    page = await launch(profile);
    await page.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
    await page.send("Page.navigate", { url: `${srv.url}/?k=${KEY}#/ajustes/copias` });
    await until(() => page!.ev<boolean>(`document.body.textContent.includes("parece incompleta") && [...document.querySelectorAll("button")].some((b) => b.textContent.trim() === "Es correcto, usar esta como referencia")`), "aviso de anomalía con botón");
    await page.ev(`[...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "Es correcto, usar esta como referencia").click()`);
    await until(() => page!.ev<boolean>(`!document.body.textContent.includes("parece incompleta")`), "anomalía aceptada");
    const st = await manager.status();
    assert.equal(st.lastWarning, null);
    assert.ok(st.backups.some((b) => b.name === anomalous.entry.name && !b.warning));
  } finally {
    await page?.close();
    if (srv) await srv.close();
    j?.close();
    rmSync(base, { recursive: true, force: true });
    rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});

test("navegador · móvil: las copias de seguridad no aparecen en Ajustes ni se exponen", { skip: browserSkip, timeout: 90_000 }, async () => {
  const s = await setup();
  const profile = mkdtempSync(path.join(tmpdir(), "kioku-backups-profile-m-"));
  let page: Awaited<ReturnType<typeof launch>> | undefined;
  try {
    const mk = loadOrCreateMobileKey(s.root);
    page = await launch(profile);
    await page.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await page.send("Emulation.setTouchEmulationEnabled", { enabled: true });
    await page.send("Page.navigate", { url: `${s.srv.url}/?k=${mk}#/ajustes` });
    await until(() => page!.ev<boolean>(`!!document.querySelector(".settings")`), "Ajustes móvil");
    assert.equal(await page.ev<boolean>(`document.body.textContent.includes("Copias de seguridad")`), false, "no hay pestaña de copias en el móvil");
    assert.equal(await page.ev<boolean>(`document.body.textContent.includes(${JSON.stringify(s.folder)})`), false, "ni la carpeta de copias");
  } finally {
    await page?.close();
    await s.done();
    rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});

test("navegador · copias de otros ordenadores en la misma carpeta: marcadas y restaurables sin adoptarlas", { skip: browserSkip, timeout: 90_000 }, async () => {
  const base = mkdtempSync(path.join(tmpdir(), "kioku-backups-foreign-"));
  const profile = mkdtempSync(path.join(tmpdir(), "kioku-backups-profile-foreign-"));
  let page: Awaited<ReturnType<typeof launch>> | undefined;
  let jB: Awaited<ReturnType<typeof Kioku.open>> | undefined;
  let srv: Awaited<ReturnType<typeof startServer>> | undefined;
  try {
    const shared = path.join(base, "copias");
    const rootA = path.join(base, "A", "Kioku"); mkdirSync(path.join(rootA, "Notas"), { recursive: true });
    for (let i = 0; i < 5; i++) writeFileSync(path.join(rootA, "Notas", `a${i}.md`), `a${i}`);
    const jA = await Kioku.open({ root: rootA }); jA.close();
    const mA = new BackupManager({ vaultRoot: rootA, prefsPath: path.join(base, "A", "prefs.json") });
    await mA.configure(shared);
    const backupA = await mA.runBackupNow();
    const folderA = (await mA.status()).backupFolder!;
    const rootB = path.join(base, "B", "Kioku"); mkdirSync(path.join(rootB, "Notas"), { recursive: true });
    writeFileSync(path.join(rootB, "Notas", "b.md"), "b");
    jB = await Kioku.open({ root: rootB });
    const mB = new BackupManager({ vaultRoot: rootB, prefsPath: path.join(base, "B", "prefs.json") });
    await mB.configure(shared);
    await mB.runBackupNow();
    const folderB = (await mB.status()).backupFolder!;
    const idB = await mB.vaultId();
    const aIndex = readFileSync(path.join(folderA, INDEX_FILE), "utf8");
    const bIndex = readFileSync(path.join(folderB, INDEX_FILE), "utf8");
    srv = await startServer(jB, { port: 0, webDir: WEB, key: KEY, backups: mB });
    page = await launch(profile);
    await page.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
    await page.send("Page.navigate", { url: `${srv.url}/?k=${KEY}#/ajustes/copias` });
    await until(() => page!.ev<boolean>(`document.body.textContent.includes("Copias de otros ordenadores") && document.body.textContent.includes("de otro ordenador")`), "copias de otro ordenador en Ajustes");
    assert.ok(await page.ev<boolean>(`document.body.textContent.includes(${JSON.stringify(path.basename(folderA))}) || document.body.textContent.includes(${JSON.stringify(path.basename(folderA).replace(/"/g, '\\"'))})`), "muestra la subcarpeta de la otra bóveda");
    await page.ev(`[...document.querySelectorAll("button")].find((b) => b.getAttribute("aria-label")?.startsWith("Revisar y restaurar copia de otro ordenador")).click()`);
    await until(() => page!.ev<boolean>(`document.querySelector(".backup-preview h2")?.textContent.includes("de otro ordenador:")`), "vista previa marcada como de otro ordenador");
    await page.ev(`[...document.querySelectorAll(".backup-preview button")].find((b) => b.textContent.trim() === "Restaurar esta copia").click()`);
    await until(() => page!.ev<boolean>(`!!document.querySelector("dialog.modal")`), "confirmación");
    await page.ev(`[...document.querySelectorAll("dialog.modal button")].find((b) => b.textContent.trim() === "Restaurar esta copia").click()`);
    await until(() => page!.ev<boolean>(`document.body.textContent.includes("Restauración preparada")`), "restauración preparada");
    assert.equal(existsSync(restoreJournalPath(rootB)), true);
    assert.equal(await mB.vaultId(), idB, "el id de B no cambia");
    const aIndexAfter = readFileSync(path.join(folderA, INDEX_FILE), "utf8");
    assert.equal(aIndexAfter, aIndex, "el índice de A no se toca");
    const bIndexAfter = JSON.parse(readFileSync(path.join(folderB, INDEX_FILE), "utf8")) as { backups: { name: string; kind: string }[] };
    assert.equal(bIndexAfter.backups.some((e) => e.name === backupA.entry.name), false, "el índice de B no adopta la copia ajena");
    assert.equal(bIndexAfter.backups.some((e) => e.kind === "daily"), true, "conserva su propia copia diaria");
    const fb = (await mB.status()).backupFolder!;
    assert.ok(readdirSync(fb).some((f) => f.startsWith("kioku-anterior-")), "la copia previa se guarda en la subcarpeta propia de B");
    assert.equal(backupA.entry.notes, 5);
  } finally {
    await page?.close();
    if (srv) await srv.close();
    jB?.close();
    rmSync(base, { recursive: true, force: true });
    rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});
