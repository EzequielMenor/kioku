// Selector de permisos de Kio en la web: textos, store del compañero, demo y que ambos compositores usen la misma pieza.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { KIO_FULL_CONFIRM, KIO_PERMISSIONS, KIO_PERMISSION_TEXT } from "../web/src/kio-permissions.ts";
import { createCompanionStore, type CompanionEvent } from "../web/src/companion-store.ts";
import { handleDemoApi, resetDemoState } from "../web/src/demo/engine.ts";

const src = (name: string) => readFileSync(path.join(import.meta.dirname, "..", "web", "src", name), "utf8");
const tick = () => new Promise((r) => setTimeout(r, 5));

test("permisos de Kio: tres modos con sus textos exactos y la confirmación de permisos completos", () => {
  assert.deepEqual(KIO_PERMISSIONS, ["ask", "auto", "full"]);
  assert.deepEqual(KIO_PERMISSION_TEXT.ask, { label: "Preguntar", detail: "Te enseña los cambios antes de hacerlos" });
  assert.deepEqual(KIO_PERMISSION_TEXT.auto, { label: "Auto", detail: "Hace lo que le pides; pregunta si no está claro y antes de borrar" });
  assert.deepEqual(KIO_PERMISSION_TEXT.full, { label: "Permisos completos", detail: "Hace todo, también borrar. Puedes deshacerlo" });
  assert.deepEqual(KIO_FULL_CONFIRM, {
    title: "¿Dejar que Kio lo haga todo sin preguntar?",
    body: "También podrá mandar notas a la papelera. Podrás deshacer lo que haga. Los cambios que vengan de una web o un adjunto seguirán pidiendo permiso.",
    confirm: "Usar permisos completos",
  });
});

test("store del compañero: cambia permisos por /api/assistant/companion y conserva el anterior si falla", async () => {
  const calls: [string, unknown][] = [];
  let fail = false;
  let emit: (e: CompanionEvent) => void = () => undefined;
  let view: Record<string, unknown> = { conversation: "c1", permissions: "auto" };
  const s = createCompanionStore({
    api: (async (_method: string, p: string, body?: unknown) => {
      calls.push([p, body]);
      if (p === "/api/assistant/conversation") return { id: "c1", messages: [] };
      if (p === "/api/assistant/state") return { agent: { state: "idle", busy: false }, companion: { ...view }, engine: null, live: null };
      if (p === "/api/assistant/companion") {
        if (fail) throw new Error("No se pudo guardar");
        view = { ...view, ...(body as Record<string, unknown>) };
        return { ...view };
      }
      return {};
    }) as never,
    onEvent: (cb) => { emit = cb; return () => undefined; },
  });
  s.start();
  await tick();
  assert.equal((s.getState().companion as { permissions?: string }).permissions, "auto");

  await s.setPermissions("full");
  assert.deepEqual(calls.at(-1), ["/api/assistant/companion", { permissions: "full" }]);
  assert.equal((s.getState().companion as { permissions?: string }).permissions, "full");

  fail = true;
  await assert.rejects(s.setPermissions("ask"), /No se pudo guardar/);
  assert.equal((s.getState().companion as { permissions?: string }).permissions, "full", "si falla se conserva el modo anterior");

  emit({ kind: "assistant.companion", companion: { ...view, permissions: "ask" } as never });
  assert.equal((s.getState().companion as { permissions?: string }).permissions, "ask");
});

test("demo: permisos auto al empezar y cambios en memoria sin romperse", async () => {
  resetDemoState(new Date("2026-11-06T10:00:00"));
  const status = await handleDemoApi<{ ok: boolean; permissions: string }>("GET", "/api/assistant/status");
  assert.equal(status.permissions, "auto");
  const state = await handleDemoApi<{ companion: { permissions: string } }>("GET", "/api/assistant/state");
  assert.equal(state.companion.permissions, "auto");

  const saved = await handleDemoApi<{ permissions: string }>("POST", "/api/assistant/companion", { permissions: "full" });
  assert.equal(saved.permissions, "full");
  assert.equal((await handleDemoApi<{ companion: { permissions: string } }>("GET", "/api/assistant/state")).companion.permissions, "full");

  const mobile = await handleDemoApi<{ permissions: string }>("POST", "/api/assistant/permissions", { mode: "ask" });
  assert.deepEqual(mobile, { permissions: "ask" });
  assert.equal((await handleDemoApi<{ permissions: string }>("GET", "/api/assistant/status")).permissions, "ask");

  resetDemoState(new Date("2026-11-06T10:00:00"));
  assert.equal((await handleDemoApi<{ permissions: string }>("GET", "/api/assistant/status")).permissions, "auto");
});

test("interfaz: un solo selector compartido en el compositor de escritorio (panel y Asistente) y en el del móvil", () => {
  const parts = src("kio-parts.tsx");
  const assistant = src("assistant.tsx");
  const store = src("companion-store.ts");
  assert.match(parts, /export function KioPermissionsPicker/);
  assert.match(parts, /aria-label=\{`Permisos de Kio: \$\{current\.label\}`\}/);
  assert.match(parts, /<Popover anchor=\{button\.current\} label="Permisos de Kio"/);
  assert.match(parts, /KIO_FULL_CONFIRM/);
  assert.match(parts, /disabled=\{disabled \|\| saving\}/);
  assert.match(parts, /<KioPermissionsPicker value=\{s\.companion\.permissions\} disabled=\{busy\}/, "el compositor compartido ya cubre el Asistente de escritorio y el panel flotante");
  assert.match(assistant, /<KioPermissionsPicker value=\{permissions\} disabled=\{!ack \|\| offline \|\| busy\}/, "el compositor local (móvil/demo) usa la misma pieza");
  assert.match(assistant, /"POST", "\/api\/assistant\/permissions", \{ mode \}/);
  assert.match(store, /"POST", "\/api\/assistant\/companion", \{ permissions \}/);
});
