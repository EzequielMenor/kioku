// JARV-51 · Diferencia por líneas y encajes de la interfaz del historial (carga diferida, textos, teclado).
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { diffLines } from "../web/src/history-diff.ts";

const src = (f: string) => readFileSync(new URL(`../web/src/${f}`, import.meta.url), "utf8");

test("diferencia por líneas: quita, añade y conserva contexto; también con textos enormes", () => {
  const d = diffLines("uno\ndos\ntres\n", "uno\ndos cambiado\ntres\ncuatro\n");
  assert.deepEqual(d.filter((x) => x.kind !== "same"), [
    { kind: "del", text: "dos" },
    { kind: "add", text: "dos cambiado" },
    { kind: "add", text: "cuatro" },
  ]);
  assert.ok(d.some((x) => x.kind === "same" && x.text === "uno"));
  const huge = diffLines(`a\n${"x\n".repeat(1500)}`, `${"x\n".repeat(1500)}b\n`);
  assert.ok(huge.some((x) => x.kind === "add" && x.text === "b"));
  assert.deepEqual(diffLines("igual\n", "igual\n"), [{ kind: "same", text: "igual" }, { kind: "same", text: "" }]);
});

test("historial en la interfaz: diferido, accesible, con texto además de color y en español", () => {
  const note = src("note-view.tsx");
  assert.match(note, /lazyNamed<HistoryPanelProps>\(\(\) => import\("\.\/history-panel\.tsx"\), "HistoryPanel"\)/);
  assert.match(note, />Ver historial</);
  assert.match(note, /label: "Historial"/);
  assert.match(note, /<HistoryPanel/);
  const panel = src("history-panel.tsx");
  for (const s of ["Historial de la nota", "Restaurar esta versión", "Copiar texto", "role=\"dialog\"", "aria-modal=\"true\"", "role=\"option\"", "aria-selected",
    "Línea que se añade", "Línea que se quita", "e.key === \"Escape\"", "e.key !== \"Tab\"", "history-diff"]) assert.ok(panel.includes(s), s);
  assert.match(panel, /const sign = r\.kind === "add" \? "\+" : r\.kind === "del" \? "−" : " "/);
  assert.match(panel, /Elige una versión para ver los cambios o restaurarla/);
  assert.match(panel, /La nota actual se guarda como versión para deshacer/);
  assert.doesNotMatch(panel, /no se puede recuperar el texto anterior|no se detiene si el historial falla/);
  const diff = src("history-diff.ts");
  assert.doesNotMatch(diff, /import .*react|preact/);
});

test("Ajustes tiene Historial (cuánto ocupa, límite y borrar con confirmación) y la papelera lo dice", () => {
  const settings = src("settings-view.tsx");
  assert.match(settings, /import \{ HistorySettingsPanel \} from "\.\/history-panel\.tsx"/);
  assert.match(settings, /route: "\/ajustes\/historial", label: "Historial"/);
  const panel = src("history-panel.tsx");
  assert.match(panel, /Ocupa \{formatSize\(state\.usedBytes\)\}/);
  assert.match(panel, /Guardar límite/);
  assert.match(panel, /askConfirm\([\s\S]*¿Borrar todo el historial\?/);
  assert.match(panel, /Borrar historial…/);
  assert.match(panel, /Vaciar la papelera o borrar definitivamente una nota borra también su historial/);
  assert.match(panel, /El historial se reinició el \{restarted\} porque su base estaba dañada/);
  assert.doesNotMatch(panel, /no se puede recuperar el texto anterior|El historial no entra en la búsqueda/);
  assert.match(src("note-view.tsx"), /openHistory/);
  assert.match(src("note-view.tsx"), /No se puede abrir el historial/);
  const trash = src("trash-view.tsx");
  assert.match(trash, /Borrar definitivamente/);
  assert.match(trash, /Vaciar papelera/);
  assert.match(trash, /también se borra el historial/);
  assert.match(trash, /askConfirm/);
  assert.match(trash, /ids \}\)/, "vaciar envía los ids mostrados");
});

test("la primera carga de la web no incluye el historial y su fragmento existe aparte", { skip: !existsSync(path.join(import.meta.dirname, "..", "dist", "web", "sw.js")) && "falta npm run build:web" }, () => {
  const dist = path.join(import.meta.dirname, "..", "dist", "web");
  const seen = new Set(["app.js"]);
  const imports = /(?:from\s*|import\s*)"\.\/([^"]+\.js)"/g;
  for (const file of seen) {
    for (const m of readFileSync(path.join(dist, file), "utf8").matchAll(imports)) seen.add(m[1]);
  }
  let load = "";
  for (const f of seen) load += readFileSync(path.join(dist, f), "utf8");
  assert.ok(!load.includes("Historial de la nota"), "el panel del historial no va en la primera carga");
  assert.ok(!load.includes("Restaurar esta versión"), "ni sus acciones");
  const chunks = readdirSync(dist).filter((f) => f.endsWith(".js"));
  const historyChunk = chunks.find((f) => readFileSync(path.join(dist, f), "utf8").includes("Historial de la nota"));
  assert.ok(historyChunk, "el historial vive en un fragmento diferido");
  assert.ok(!seen.has(historyChunk!), "ese fragmento no se importa estáticamente al arrancar");
  assert.ok(readFileSync(path.join(dist, "sw.js"), "utf8").includes("/api/note/history") === false, "el SW no precachea API de historial");
});
