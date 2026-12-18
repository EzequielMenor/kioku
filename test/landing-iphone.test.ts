// Portada: sección de iPhone y enlace seguro a TestFlight.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  GITHUB_RELEASES_URL,
  TESTFLIGHT_APP_STORE_URL,
  TESTFLIGHT_URL,
  publicTestFlightUrl,
} from "../web/src/landing-links.ts";

const landing = readFileSync(path.join(import.meta.dirname, "..", "web/src/landing.tsx"), "utf8");

test("portada: solo un enlace público válido de TestFlight se muestra como botón", () => {
  assert.equal(publicTestFlightUrl(""), null);
  assert.equal(publicTestFlightUrl("   "), null);
  assert.equal(publicTestFlightUrl("https://testflight.apple.com/join/"), null);
  assert.equal(publicTestFlightUrl("http://testflight.apple.com/join/AbC123"), null, "exige HTTPS");
  assert.equal(publicTestFlightUrl("https://testflight.apple.com/join/AbC123?x=1"), null, "sin parámetros");
  assert.equal(publicTestFlightUrl("https://example.com/join/AbC123"), null, "solo el dominio de TestFlight");
  assert.equal(publicTestFlightUrl(" https://testflight.apple.com/join/AbC123 "), "https://testflight.apple.com/join/AbC123");
  assert.equal(publicTestFlightUrl("https://testflight.apple.com/join/AbC_12-3"), "https://testflight.apple.com/join/AbC_12-3");
  if (TESTFLIGHT_URL.trim()) assert.ok(publicTestFlightUrl(TESTFLIGHT_URL), "TESTFLIGHT_URL debe ser un Public Link válido");
});

test("portada: la conversación con Kio recibe el enlace de TestFlight ya validado y abre los enlaces de forma segura", () => {
  // el contenido del iPhone (TestFlight, Tailscale, iOS 17, 0.9.0) se comprueba en landing-chat.test.ts
  assert.match(landing, /buildLandingChat\(publicTestFlightUrl\(TESTFLIGHT_URL\)\)/);
  assert.match(landing, /rel="noopener noreferrer"/);
  assert.match(landing, /target="_blank"/);
  assert.equal(TESTFLIGHT_APP_STORE_URL, "https://apps.apple.com/app/testflight/id899247664");
  assert.equal(GITHUB_RELEASES_URL, "https://github.com/EzequielMenor/kioku/releases/latest");
});
