// Portada: guion de la conversación con Kio (respuestas para pulsar, sin escribir).
import { test } from "node:test";
import assert from "node:assert/strict";
import { GITHUB_RELEASES_URL, TESTFLIGHT_APP_STORE_URL } from "../web/src/landing-links.ts";
import {
  CHAT_START,
  INITIAL_CHAT,
  buildLandingChat,
  chatStep,
  type ChatAction,
  type ChatNodeId,
  type ChatScript,
  type ChatState,
} from "../web/src/landing-chat.ts";

const JOIN = "https://testflight.apple.com/join/AbC123";
const WAITLIST = "https://ejemplo.sibforms.com/serve/FICTICIO_123";

function reachable(script: ChatScript): Set<ChatNodeId> {
  const seen = new Set<ChatNodeId>([CHAT_START]);
  const queue: ChatNodeId[] = [CHAT_START];
  while (queue.length) {
    for (const r of script[queue.shift()!].replies) {
      if (!seen.has(r.to)) { seen.add(r.to); queue.push(r.to); }
    }
  }
  return seen;
}

const allText = (script: ChatScript, id: ChatNodeId) =>
  script[id].kio.map((m) => [m.text, ...(m.steps ?? []), m.note ?? ""].join("\n")).join("\n");

test("chat de la portada: todas las respuestas llevan a un paso existente y nadie se queda sin salida", () => {
  for (const [testFlightUrl, waitlistUrl] of [[JOIN, WAITLIST], [null, WAITLIST], [JOIN, null], [null, null]] as const) {
    const script = buildLandingChat(testFlightUrl, waitlistUrl);
    for (const [id, node] of Object.entries(script) as [ChatNodeId, ChatScript[ChatNodeId]][]) {
      assert.ok(node.kio.length > 0, `${id}: Kio dice algo`);
      assert.ok(node.replies.length > 0, `${id}: siempre hay una respuesta para pulsar`);
      for (const r of node.replies) assert.ok(script[r.to], `${id} → ${r.to} existe`);
      assert.ok(node.replies.length <= 4, `${id}: pocas opciones a la vez`);
    }
    assert.deepEqual([...reachable(script)].sort(), Object.keys(script).sort(), "cada paso se alcanza desde el saludo");
  }
});

test("chat de la portada: instalar ofrece Mac, iPhone y Linux como dispositivos", () => {
  const script = buildLandingChat(JOIN, null);
  const devices = script.install.replies.filter((r) => r.device);
  assert.deepEqual(devices.map((r) => r.to), ["mac", "iphone", "linux"]);
  assert.ok(script.start.replies.some((r) => r.to === "install"), "instalar está a un clic desde el saludo");
});

test("chat de la portada: el Mac descarga la última versión y explica Apple Silicon e Intel", () => {
  const script = buildLandingChat(JOIN, null);
  assert.ok(script.mac.kio.some((m) => m.link?.kind === "url" && m.link.href === GITHUB_RELEASES_URL));
  assert.match(allText(script, "mac"), /macOS 13/);
  assert.match(allText(script, "mac"), /clic derecho/i);
  assert.ok(script.mac.replies.some((r) => r.to === "linux" && /Intel/.test(r.label)), "un Mac Intel va al instalador");
  assert.ok(script.linux.kio.some((m) => m.link?.kind === "url" && m.link.href === GITHUB_RELEASES_URL));
});

test("chat de la portada: el iPhone explica TestFlight, Tailscale y el Mac, con enlace público solo si es válido", () => {
  const withLink = buildLandingChat(JOIN, WAITLIST);
  const text = allText(withLink, "iphone");
  assert.match(text, /TestFlight/);
  assert.match(text, /Tailscale/);
  assert.match(text, /iOS 17/);
  assert.match(text, /0\.9\.0/);
  assert.match(text, /QR/);
  const links = withLink.iphone.kio.flatMap((m) => (m.link?.kind === "url" ? [m.link.href] : []));
  assert.ok(links.includes(JOIN), "con enlace público, botón para unirse a la beta");

  const noLink = buildLandingChat(null, null);
  const hrefs = noLink.iphone.kio.flatMap((m) => (m.link?.kind === "url" ? [m.link.href] : []));
  assert.ok(!hrefs.some((h) => h.includes("testflight.apple.com/join")), "sin enlace válido no hay botón roto");
  assert.ok(hrefs.includes(TESTFLIGHT_APP_STORE_URL), "sin enlace, al menos TestFlight en la App Store");
  assert.match(allText(noLink, "iphone"), /invitación/i);
});

test("chat de la portada: el iPhone muestra TestFlight si está abierto, si no la lista de espera, y si no la invitación", () => {
  const open = buildLandingChat(JOIN, WAITLIST);
  const openMsg = open.iphone.kio.at(-1);
  assert.equal(openMsg?.text, "¿Te apuntas?");
  assert.deepEqual(openMsg?.link, { kind: "url", href: JOIN, label: "Unirme a la beta en TestFlight", primary: true });
  assert.match(allText(open, "iphone"), /desde la beta/i);

  const wait = buildLandingChat(null, WAITLIST);
  const waitMsg = wait.iphone.kio.at(-1);
  assert.equal(waitMsg?.text, "La beta para iPhone y iPad todavía no está abierta. Apúntate y te avisamos cuando haya plazas.");
  assert.deepEqual(waitMsg?.link, { kind: "url", href: WAITLIST, label: "Apuntarme a la beta", primary: true });
  assert.doesNotMatch(allText(wait, "iphone"), /desde la beta/i, "no da la beta por abierta");

  const closed = buildLandingChat(null, null);
  const closedMsg = closed.iphone.kio.at(-1);
  assert.equal(closedMsg?.text, "La beta para iPhone y iPad va por invitación y ahora no admite gente nueva.");
  assert.deepEqual(closedMsg?.link, { kind: "url", href: TESTFLIGHT_APP_STORE_URL, label: "Ver TestFlight en la App Store" });
  assert.doesNotMatch(closedMsg?.text ?? "", /pronto|próxim|20\d\d|fecha/i, "sin prometer fechas");
  assert.doesNotMatch(allText(closed, "iphone"), /desde la beta/i, "no da la beta por abierta");
});

test("chat de la portada: el estado avanza mensaje a mensaje y saltar a instalar no repite ni corta el saludo", () => {
  const script = buildLandingChat(JOIN, null);
  const step = (s: ChatState, a: ChatAction) => chatStep(script, s, a);
  const said = (s: ChatState) => s.entries.map((e) => (e.who === "kio" ? `kio:${e.msg.text}` : `user:${e.text}`));
  const greeting = script.start.kio.map((m) => `kio:${m.text}`);

  let s = step(INITIAL_CHAT, { type: "start" });
  assert.equal(s.queue.length, script.start.kio.length);
  assert.equal(step(s, { type: "start" }), s, "empezar dos veces no hace nada");
  s = step(s, { type: "reveal" });
  assert.deepEqual(said(s), greeting.slice(0, 1));

  // a mitad del saludo, «Instalar gratis» completa el saludo sin repetir y pasa a elegir dispositivo
  s = step(s, { type: "jump", to: "install", label: "Quiero instalarlo" });
  assert.deepEqual(said(s), [...greeting, "user:Quiero instalarlo"]);
  assert.equal(s.node, "install");
  assert.deepEqual(s.queue, script.install.kio);
  s = step(s, { type: "reveal" });
  s = step(s, { type: "reveal" });
  assert.deepEqual(said(s).slice(-1), [`kio:${script.install.kio[0].text}`]);
  assert.equal(s.queue.length, 0);

  // antes de empezar, el salto trae el saludo entero; ya en otro paso, no lo repite
  const cold = step(INITIAL_CHAT, { type: "jump", to: "install", label: "Quiero instalarlo" });
  assert.deepEqual(said(cold), [...greeting, "user:Quiero instalarlo"]);
  const later = step(step(cold, { type: "reveal" }), { type: "jump", to: "install", label: "Quiero instalarlo" });
  assert.equal(said(later).filter((x) => x === greeting[0]).length, 1);

  const fresh = step(later, { type: "restart" });
  assert.deepEqual(fresh.entries, []);
  assert.equal(fresh.node, "start");
  assert.deepEqual(fresh.queue, script.start.kio);
  assert.ok(new Set([...later.entries, ...fresh.entries].map((e) => e.id)).size === later.entries.length, "ids únicos");
});

test("chat de la portada: la demo se abre desde la conversación y los datos se explican sin prometer nube", () => {
  const script = buildLandingChat(JOIN, WAITLIST);
  assert.ok(script.demo.kio.some((m) => m.link?.kind === "demo"));
  assert.match(allText(script, "data"), /Markdown/);
  assert.match(allText(script, "data"), /sin cuentas/i);
  const everything = (Object.keys(script) as ChatNodeId[]).map((id) => allText(script, id)).join("\n");
  assert.doesNotMatch(everything, /€|Cloud|precio|suscripci/i);
});
