// Segundo ordenador: acceso completo al conocimiento, sin administración del equipo principal, y revocable por separado.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { Kioku } from "../src/core/kioku.ts";
import { startServer } from "../src/server/server.ts";
import { tmpVault } from "./helpers.ts";
import { createECDH } from "node:crypto";
import { PushStore, pushChannel } from "../src/server/webpush.ts";

async function fixture() {
  const { root, cleanup } = tmpVault();
  const web = mkdtempSync(path.join(os.tmpdir(), "kioku-computer-web-"));
  writeFileSync(path.join(web, "index.html"), "Kioku");
  const j = await Kioku.open({ root });
  const push = await PushStore.open(root);
  const srv = await startServer(j, { port: 0, webDir: web, key: "a".repeat(64), push });
  const call = (method: string, url: string, body?: unknown, key: string | null = srv.key, headers: Record<string, string> = {}) =>
    fetch(srv.url + url, { method, headers: { ...(key ? { "x-kioku-key": key } : {}), ...(body ? { "content-type": "application/json" } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined, redirect: "manual" });
  const enroll = async (access: string | undefined, name: string) => {
    const created = await call("POST", "/api/devices/enrollments", access === undefined ? {} : { access });
    assert.equal(created.status, 201);
    const { token } = await created.json();
    const r = await call("POST", "/api/devices/redeem", { token, name }, null);
    assert.equal(r.status, 201);
    const cookie = r.headers.get("set-cookie")!.split(";")[0];
    return { id: (await r.json()).id as string, cookie, key: cookie.split("=")[1] };
  };
  return { root, j, srv, push, call, enroll, done: async () => { await srv.close(); j.close(); cleanup(); rmSync(web, { recursive: true, force: true }); } };
}

test("segundo ordenador: rol completo sin administración; el Mac sigue siendo admin y el móvil sigue siendo móvil", async () => {
  const f = await fixture();
  try {
    const pc = await f.enroll("computer", "Omarchy");
    const phone = await f.enroll(undefined, "iPhone");
    const as = (cookie: string) => ({ cookie });

    assert.deepEqual(await (await f.call("GET", "/api/session")).json(), { role: "full", admin: true });
    assert.deepEqual(await (await f.call("GET", "/api/session", undefined, null, as(pc.cookie))).json(), { role: "full", admin: false });
    assert.deepEqual(await (await f.call("GET", "/api/session", undefined, null, as(phone.cookie))).json(), { role: "mobile", admin: false });

    // Conocimiento completo: lo que el móvil no puede (memoria y estado de Kio, IA) el ordenador sí.
    for (const route of ["/api/assistant/memory", "/api/ai", "/api/assistant/state"]) {
      assert.equal((await f.call("GET", route, undefined, null, as(pc.cookie))).status, 200, route);
      assert.equal((await f.call("GET", route, undefined, null, as(phone.cookie))).status, 403, route);
    }
    const created = await f.call("POST", "/api/note/create", { title: "Desde Omarchy" }, null, as(pc.cookie));
    assert.equal(created.status, 200);

    // Administración: solo el equipo principal.
    const admin: [string, string, unknown?][] = [
      ["GET", "/api/devices"], ["POST", "/api/devices/enrollments", { access: "computer" }], ["DELETE", "/api/devices/" + phone.id, {}],
      ["GET", "/api/assistant/model"], ["PUT", "/api/assistant/model", { provider: "ollama", model: "x" }],
      ["PUT", "/api/assistant/model/credential", { provider: "commandcode", value: "k" }],
      ["GET", "/api/assistant/models?provider=commandcode"],
      ["GET", "/api/connections/status"], ["POST", "/api/connections/configure", { confirm: true }],
      ["GET", "/api/update/status"], ["POST", "/api/update/check", {}], ["POST", "/api/update/install", { confirm: true }],
      ["POST", "/api/desktop/open", {}], ["POST", "/api/desktop/quick/hide", {}],
    ];
    for (const [m, route, body] of admin) {
      const r = await f.call(m, route, body, null, as(pc.cookie));
      assert.equal(r.status, 403, `${m} ${route}`);
      assert.match((await r.json()).error, /ordenador principal/);
    }
    assert.equal((await f.call("GET", "/api/devices")).status, 200, "el Mac sigue administrando");
    const listed = (await (await f.call("GET", "/api/devices")).json()).devices;
    assert.deepEqual(listed.map((d: { name: string; access: string }) => [d.name, d.access]), [["Omarchy", "computer"], ["iPhone", "mobile"]]);
  } finally { await f.done(); }
});

test("segundo ordenador: el enlace ?k= deja su cookie, y al desconectarlo pierde el acceso y su flujo SSE", async () => {
  const f = await fixture();
  const abort = new AbortController();
  try {
    const pc = await f.enroll("computer", "Omarchy");
    const other = await f.enroll("computer", "Portátil");
    const exchanged = await f.call("GET", `/?k=${pc.key}`, undefined, null);
    assert.equal(exchanged.status, 302);
    assert.match(exchanged.headers.get("set-cookie") ?? "", new RegExp(`kioku_key=${pc.key}`));

    const stream = await fetch(f.srv.url + "/api/events", { headers: { cookie: pc.cookie }, signal: abort.signal });
    assert.equal(stream.status, 200);
    const reader = stream.body!.getReader();
    assert.equal((await f.call("DELETE", "/api/devices/" + pc.id, {})).status, 200);
    const end = (async () => { for (;;) { if ((await reader.read()).done) return "closed"; } })();
    const timeout = AbortSignal.timeout(1500);
    const timedOut = new Promise<string>((resolve) => timeout.addEventListener("abort", () => resolve("timed out"), { once: true }));
    assert.equal(await Promise.race([end, timedOut]), "closed");
    assert.equal((await f.call("GET", "/api/session", undefined, null, { cookie: pc.cookie })).status, 401);
    assert.equal((await f.call("GET", "/api/session", undefined, null, { cookie: other.cookie })).status, 200);
  } finally { abort.abort(); await f.done(); }
});

test("segundo ordenador: un tipo de acceso desconocido se rechaza sin crear enlace", async () => {
  const f = await fixture();
  try {
    for (const access of ["admin", "full", 1, null]) {
      assert.equal((await f.call("POST", "/api/devices/enrollments", { access })).status, 400, String(access));
    }
  } finally { await f.done(); }
});

test("segundo ordenador: al desconectarlo deja de recibir avisos push", async () => {
  const f = await fixture();
  try {
    const pc = await f.enroll("computer", "Omarchy");
    const ua = createECDH("prime256v1"); ua.generateKeys();
    const subscribed = await f.call("POST", "/api/push/subscribe", { subscription: {
      endpoint: "https://fcm.googleapis.com/fcm/send/omarchy",
      keys: { p256dh: ua.getPublicKey().toString("base64url"), auth: Buffer.alloc(16, 3).toString("base64url") },
    } }, null, { cookie: pc.cookie });
    assert.equal(subscribed.status, 200);
    const sent: string[] = [];
    const ch = pushChannel(f.j, f.push, { exclude: async () => [], fetch: (async (url: string | URL | Request) => { sent.push(String(url)); return new Response("", { status: 201 }); }) as typeof fetch });
    const notification = { id: "t", kind: "event" as const, title: "Prueba", body: "Aviso", paths: [] };
    await ch.send(notification);
    assert.deepEqual(sent, ["https://fcm.googleapis.com/fcm/send/omarchy"]);
    sent.length = 0;
    assert.equal((await f.call("DELETE", "/api/devices/" + pc.id, {})).status, 200);
    await ch.send(notification);
    assert.deepEqual(sent, []);
  } finally { await f.done(); }
});
