// Entrevista «Que Kio te conozca» y perfil editable en escritorio: chat vacío, resumen, guardar y «Lo que Kio sabe de ti».
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Kioku } from "../src/core/kioku.ts";
import { startServer } from "../src/server/server.ts";
import type { AssistantEngine } from "../src/assistant/engine.ts";
import { browserSkip, launch, until, WEB } from "./cdp.ts";
import { tmpVault } from "./helpers.ts";

const KEY = "f".repeat(64);
const q = (sel: string) => `document.querySelector(${JSON.stringify(sel)})`;

type ProfileResponse = { profile: Record<string, unknown>; interview: null | { conversation: string; ready: boolean; missing: string[]; draft: Record<string, unknown>; facts: string[] } };

test("entrevista y perfil en escritorio: empezar, resumen editable, guardar y editar en memoria", { skip: browserSkip, timeout: 120_000 }, async () => {
  const { root, cleanup } = tmpVault();
  const j = await Kioku.open({ root });
  const engine: AssistantEngine = {
    available: async () => ({ ok: true }),
    ask: async (i) => {
      const tool = async (name: string, args: unknown) => {
        const r = await fetch(`${i.daemonUrl}/api/assistant/tools/call`, {
          method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${i.session.token}` },
          body: JSON.stringify({ name, args }),
        });
        const json = await r.json() as { isError?: boolean; text?: string };
        if (json.isError) throw new Error(json.text);
      };
      if ((i.context ?? "").includes("[Entrevista con Kio")) {
        const quote = i.message;
        const answers: [string, unknown][] = [
          ["uses", "Organizar mi vida"],
          ["areas", ["Trabajo", "Estudios"]],
          ["schedule", { days: [1, 2, 3, 4, 5], start: "09:00", end: "18:00" }],
          ["maxTasks", 5],
          ["captures", "auto"],
          ["doubts", "ask"],
          ["extra", ["Prefiero las mañanas"]],
        ];
        if (/nuevo uso/i.test(i.message)) answers[0] = ["uses", "Nuevo uso dicho por Kio"];
        for (const [topic, value] of answers) await tool("note_answer", { topic, value, quote });
      }
      return { answer: "Anotado." };
    },
  };
  const srv = await startServer(j, { port: 0, webDir: WEB, key: KEY, assistant: { engine } });
  const profileDir = mkdtempSync(path.join(tmpdir(), "kioku-interview-browser-"));
  let page: Awaited<ReturnType<typeof launch>> | undefined;
  const call = async (method: string, p: string, body?: unknown) => {
    const r = await fetch(srv.url + p, {
      method,
      headers: { "x-kioku-key": srv.key, ...(body === undefined ? {} : { "content-type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return await r.json() as ProfileResponse;
  };
  const clickText = (sel: string, text: string) =>
    page!.ev(`(() => { const el = [...document.querySelectorAll(${JSON.stringify(sel)})].find((e) => e.textContent.trim() === ${JSON.stringify(text)}); if (!el) throw new Error("no existe ${sel} ${text}"); el.focus(); el.click(); })()`);
  const setValue = (sel: string, value: string) =>
    page!.ev(`(() => { const el = ${q(sel)}; if (!el) throw new Error("no existe ${sel}"); el.value = ${JSON.stringify(value)}; el.dispatchEvent(new Event("input", { bubbles: true })); })()`);

  try {
    page = await launch(profileDir);
    const p = page;
    await p.send("Page.navigate", { url: `${srv.url}/?k=${KEY}#/asistente` });
    await until(() => p.ev<boolean>(`!!${q(".profile-invite")}`), "tarjeta de la entrevista en el chat vacío");
    assert.equal(await p.ev<boolean>(`!!${q(".chat-empty .pills")}`), true, "el resto del chat vacío sigue igual");
    assert.match(await p.ev<string>(`${q(".profile-invite")}.textContent`), /puedes saltar las que quieras/);
    await clickText(".profile-invite button", "Que Kio me conozca");
    await until(() => p.ev<boolean>(`!!${q(".profile-interview-bar")} && ${q(".profile-interview-bar")}.textContent.includes("Te quedan 7 preguntas")`), "entrevista abierta con la pregunta restante");

    // Contestar todo de una vez con el motor falso: el resumen aparece con lo entendido.
    await setValue(".composer textarea", "Quiero organizar el trabajo, los estudios y la casa");
    await until(() => p.ev<boolean>(`!${q(".composer button[type=submit]")}.disabled`), "enviar disponible");
    await p.ev(`${q(".composer button[type=submit]")}.click()`);
    await until(() => p.ev<boolean>(`!!${q(".profile-summary")} && ${q(".profile-summary")}.textContent.includes("Esto es lo que he entendido")`), "tarjeta del resumen");
    assert.equal(await p.ev<string>(`${q("#interview-profile-uses")}.value`), "Organizar mi vida");
    assert.match(await p.ev<string>(`${q(".profile-summary")}.textContent`), /Todavía no se ha guardado nada/);
    assert.match(await p.ev<string>(`${q(".profile-summary")}.textContent`), /Se guardan como recuerdos privados en este ordenador/);
    assert.equal(await p.ev<boolean>(`[...document.querySelectorAll(".profile-facts input")].some((i) => i.value === "Prefiero las mañanas")`), true);

    // Nada guardado hasta pulsar Guardar.
    const before = await call("GET", "/api/assistant/profile");
    assert.equal(before.interview?.ready, true);
    assert.equal(before.profile.uses, undefined);

    // Lo editado a mano no se pisa cuando Kio cambia el borrador con una respuesta nueva.
    await setValue("#interview-profile-uses", "Lo que escribí yo");
    await setValue(".composer textarea", "Otra respuesta con nuevo uso");
    await until(() => p.ev<boolean>(`!${q(".composer button[type=submit]")}.disabled`), "enviar de nuevo");
    await p.ev(`${q(".composer button[type=submit]")}.click()`);
    await until(() => p.ev<boolean>(`${q("#interview-profile-uses")}.value === "Lo que escribí yo"`), "el campo editado a mano se conserva");
    assert.equal(await p.ev<string>(`${q("#interview-profile-maxTasks")}.value`), "5", "lo demás se actualiza con el borrador");

    // Error del servidor o de validación: se muestra y conserva lo escrito.
    await setValue("#interview-profile-maxTasks", "99");
    await clickText(".profile-summary button", "Guardar");
    await until(() => p.ev<boolean>(`!!${q(".profile-summary [role=alert]")} && ${q(".profile-summary [role=alert]")}.textContent.includes("1 a 20")`), "aviso de tareas al día");
    assert.equal(await p.ev<string>(`${q("#interview-profile-maxTasks")}.value`), "99");
    await setValue("#interview-profile-maxTasks", "5");

    await clickText(".profile-summary button", "Guardar");
    await until(async () => (await call("GET", "/api/assistant/profile")).interview === null, "entrevista cerrada");
    const saved = await call("GET", "/api/assistant/profile");
    assert.equal(saved.profile.uses, "Lo que escribí yo");
    assert.deepEqual(saved.profile.areas, ["Trabajo", "Estudios"]);
    assert.deepEqual(saved.profile.schedule, { days: [1, 2, 3, 4, 5], start: "09:00", end: "18:00" });
    assert.equal(saved.profile.maxTasks, 5);
    assert.equal(saved.profile.captures, "auto");
    assert.equal(saved.profile.doubts, "ask");
    const memories = await fetch(srv.url + "/api/assistant/memories", { headers: { "x-kioku-key": srv.key } }).then((r) => r.json()) as { items: { text: string; scope: string }[] };
    assert.equal(memories.items.some((m) => m.text === "Prefiero las mañanas" && m.scope === "private"), true);
    await until(() => p.ev<boolean>(`!${q(".profile-summary")} && !${q(".profile-interview-bar")}`), "resumen fuera tras guardar");

    // «Lo que Kio sabe de ti»: formulario relleno, botón para repetir y error del servidor sin perder lo escrito.
    await p.ev(`location.hash = "#/asistente/memoria"`);
    await until(() => p.ev<boolean>(`!!${q(".profile-section")} && ${q(".profile-section")}.textContent.includes("Cómo te organizas")`), "sección Cómo te organizas");
    assert.equal(await p.ev<string>(`${q("#memory-profile-uses")}.value`), "Lo que escribí yo");
    assert.equal(await p.ev<boolean>(`${q(".profile-section")}.textContent.includes("Repetir la entrevista")`), true);
    assert.equal(await p.ev<boolean>(`[...document.querySelectorAll(".profile-days button")].filter((b) => b.getAttribute("aria-pressed") === "true").length === 5`), true);
    assert.equal(await p.ev<string>(`[...document.querySelectorAll(".profile-days button")][0].getAttribute("aria-label")`), "Lunes");
    await p.ev(`${q("#memory-profile-captures-off")}.click()`);
    assert.match(await p.ev<string>(`${q(".profile-section")}.textContent`), /La captura rápida se guardará sin pasar por Kio\. Podrás ordenarla con «Ordenar ahora»\./);

    const many = Array.from({ length: 13 }, (_, i) => `Area${i + 1}`).join(", ");
    await setValue("#memory-profile-areas", many);
    await clickText(".profile-section button", "Guardar");
    await until(() => p.ev<boolean>(`!!${q(".profile-section [role=alert]")} && ${q(".profile-section [role=alert]")}.textContent.includes("12")`), "error del servidor");
    assert.equal(await p.ev<string>(`${q("#memory-profile-areas")}.value`), many, "conserva lo escrito si falla");

    // Horario a medias: aviso y no se guarda.
    await setValue("#memory-profile-areas", "Trabajo, Estudios");
    await setValue("#memory-profile-start", "");
    await until(() => p.ev<boolean>(`${q(".profile-section")}.textContent.includes("Elige las horas")`), "aviso de horario a medias");
    await clickText(".profile-section button", "Guardar");
    assert.equal(((await call("GET", "/api/assistant/profile")).profile.areas as string[] | undefined)?.length, 2, "no se guarda a medias");
  } finally {
    await page?.close().catch(() => undefined);
    await srv.close();
    j.close();
    cleanup();
    rmSync(profileDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});
