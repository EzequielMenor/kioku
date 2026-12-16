import { test } from "node:test";
import assert from "node:assert/strict";
import { landingThemeLabel, nextLandingTheme } from "../web/src/landing-theme.ts";

test("portada: el botón de tema distingue automático y el primer clic siempre cambia de aspecto", () => {
  assert.match(landingThemeLabel("auto"), /automático|sistema/i);
  assert.doesNotMatch(landingThemeLabel("auto"), /tinta|papel/i);
  assert.match(landingThemeLabel("light"), /claro|papel/i);
  assert.match(landingThemeLabel("dark"), /oscuro|tinta/i);

  for (const prefersDark of [true, false]) {
    const first = nextLandingTheme("auto", prefersDark);
    assert.ok(first === "light" || first === "dark");
    assert.equal(prefersDark ? first === "light" : first === "dark", true, "en automático, el primer clic cambia al contrario de lo que se ve");
  }
  assert.equal(nextLandingTheme("light", true), "dark");
  assert.equal(nextLandingTheme("dark", false), "light");
});
