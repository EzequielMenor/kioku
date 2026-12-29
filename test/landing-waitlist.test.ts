// Portada: lista de espera de la beta con un formulario alojado de Brevo.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { build } from "esbuild";
import { WAITLIST_URL, publicWaitlistUrl } from "../web/src/landing-links.ts";

const VALIDA = "https://ejemplo.sibforms.com/serve/FICTICIO_123";

test("portada: solo una URL pública válida del formulario de Brevo se muestra como botón", () => {
  assert.equal(publicWaitlistUrl(""), null);
  assert.equal(publicWaitlistUrl("   "), null);
  assert.equal(publicWaitlistUrl("http://ejemplo.sibforms.com/serve/FICTICIO_123"), null, "exige HTTPS");
  assert.equal(publicWaitlistUrl("https://otro.example.com/serve/FICTICIO_123"), null, "solo el dominio de Brevo");
  assert.equal(publicWaitlistUrl("https://sibforms.com.ejemplo.com/serve/x"), null, "dominio trampa con subdominio falso");
  assert.equal(publicWaitlistUrl("https://ejemplo.com/a.sibforms.com/serve/x"), null, "dominio trampa con ruta falsa");
  assert.equal(publicWaitlistUrl(`${VALIDA}?email=a%40b.c`), null, "sin parámetros");
  assert.equal(publicWaitlistUrl(`${VALIDA}#inicio`), null, "sin fragmento");
  assert.equal(publicWaitlistUrl("https://usuario@ejemplo.sibforms.com/serve/FICTICIO_123"), null, "sin usuario");
  assert.equal(publicWaitlistUrl("https://ejemplo.sibforms.com:443/serve/FICTICIO_123"), null, "sin puerto");
  assert.equal(publicWaitlistUrl("https://ejemplo.sibforms.com/serve/"), null, "sin token");
  assert.equal(publicWaitlistUrl(VALIDA), VALIDA);
  assert.equal(publicWaitlistUrl(`  ${VALIDA}  `), VALIDA, "recorta espacios");
});

test("portada: WAITLIST_URL real está vacío o es válido y nunca es un valor de prueba", () => {
  const publica = publicWaitlistUrl(WAITLIST_URL);
  if (WAITLIST_URL.trim()) assert.ok(publica, "WAITLIST_URL debe ser una URL pública de Brevo válida");
  else assert.equal(publica, null, "vacío significa que no se muestra el botón");
  assert.doesNotMatch(WAITLIST_URL, /ejemplo|ficticio/i);
});

test("lista de espera: la portada y la app de iPhone usan la misma URL", () => {
  const swift = readFileSync(new URL("../ios/Kioku/Views/QuickTutorialView.swift", import.meta.url), "utf8");
  const raw = /enum WaitlistLink \{[\s\S]*?static let raw = "([^"]*)"/.exec(swift)?.[1];
  assert.equal(raw, WAITLIST_URL, "WaitlistLink.raw y WAITLIST_URL deben coincidir");
});

test("portada: el botón de la lista de espera no se dibuja sin URL y enlaza de forma segura con URL válida", async () => {
  const r = await build({
    entryPoints: [new URL("../web/src/waitlist-link.tsx", import.meta.url).pathname],
    bundle: true, write: false, format: "esm", platform: "node", target: "node24",
    jsx: "automatic", jsxImportSource: "preact", loader: { ".css": "empty" }, logLevel: "silent",
  });
  const js = r.outputFiles[0]!.text;
  const mod = await import(`data:text/javascript;base64,${Buffer.from(js).toString("base64")}`) as {
    WaitlistLink(props: { url: string | null }): unknown;
  };

  assert.equal(mod.WaitlistLink({ url: null }), null);
  const vnode = mod.WaitlistLink({ url: VALIDA }) as { type: unknown; props: Record<string, unknown> };
  assert.equal(vnode.type, "a");
  assert.equal(vnode.props.class, "lp-btn");
  assert.equal(vnode.props.href, VALIDA);
  assert.equal(vnode.props.target, "_blank");
  assert.equal(vnode.props.rel, "noopener noreferrer");
  assert.equal(vnode.props["aria-label"], "Apuntarme a la beta (se abre en otra pestaña)");
  assert.equal(vnode.props.children, "Apuntarme a la beta");
});
