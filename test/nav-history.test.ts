import { test } from "node:test";
import assert from "node:assert/strict";
import { EMPTY_NAV, backFallback, enter, previous, routeLabel, savedScroll, withScroll } from "../web/src/nav-history.ts";

test("historial: proyecto → nota enlazada → atrás vuelve al proyecto, con su scroll", () => {
  let nav = enter(EMPTY_NAV, "/proyectos", undefined);
  nav = enter(nav, "/proyecto/Proyectos/Kioku.md", undefined);
  nav = withScroll(nav, 640);
  nav = enter(nav, "/nota/Notas/Arquitectura.md", undefined);
  assert.equal(nav.idx, 2);
  assert.equal(previous(nav), "/proyecto/Proyectos/Kioku.md");
  // El navegador vuelve atrás: la entrada trae su número en history.state.
  nav = enter(nav, "/proyecto/Proyectos/Kioku.md", 1);
  assert.equal(nav.idx, 1);
  assert.equal(nav.traversed, true);
  assert.equal(savedScroll(nav), 640, "el proyecto recupera su scroll");
  assert.equal(previous(nav), "/proyectos");
  // Y adelante otra vez: la nota sigue ahí.
  nav = enter(nav, "/nota/Notas/Arquitectura.md", 2);
  assert.equal(previous(nav), "/proyecto/Proyectos/Kioku.md");
});

test("historial: una visita nueva tras volver atrás corta lo de delante; volver por enlace a la misma pantalla no se confunde con «atrás»", () => {
  let nav = enter(EMPTY_NAV, "/hoy", undefined);
  nav = enter(nav, "/notas", undefined);
  nav = enter(nav, "/hoy", 0);
  nav = enter(nav, "/tareas", undefined);
  assert.deepEqual(nav.routes, ["/hoy", "/tareas"]);
  assert.equal(nav.traversed, false);
  assert.equal(savedScroll(nav), undefined, "pantalla nueva: arriba");
  nav = enter(nav, "/hoy", undefined);
  assert.deepEqual(nav.routes, ["/hoy", "/tareas", "/hoy"], "un enlace a /hoy es una visita nueva, no un atrás");
  assert.equal(enter(nav, "/hoy", undefined), nav, "misma ruta repetida (primer pintado): nada cambia");
});

test("historial: sin pantalla anterior en la app no hay «atrás»; el destino de respaldo tiene sentido", () => {
  const first = enter(EMPTY_NAV, "/nota/Notas/x.md", undefined);
  assert.equal(previous(first), null);
  assert.equal(previous(enter(EMPTY_NAV, "/nota/a.md", 7)), null, "un número que no conocemos (otra pestaña) no inventa historia");
  assert.equal(backFallback("note"), "/notas");
  assert.equal(backFallback("resource"), "/notas");
  assert.equal(backFallback("project"), "/proyectos");
  assert.equal(backFallback("task"), "/tareas");
  assert.equal(backFallback("journal"), "/hoy");
  assert.equal(backFallback(undefined), "/notas");
});

test("historial: el botón dice adónde vuelve", () => {
  assert.equal(routeLabel("/proyecto/Proyectos/Viaje a Lisboa.md"), "Viaje a Lisboa");
  assert.equal(routeLabel("/nota/Notas/Diseño/Tinta.md"), "Tinta");
  assert.equal(routeLabel("/bases/Bases/Libros.md"), "Libros");
  assert.equal(routeLabel("/proyectos"), "Proyectos");
  assert.equal(routeLabel("/hoy"), "Inicio");
  assert.equal(routeLabel("/bandeja"), "Sin organizar");
  assert.equal(routeLabel("/grafo/Notas/x.md"), "Grafo");
  assert.equal(routeLabel("/rara"), "la pantalla anterior");
});

test("historial: una nota renombrada (o «Sin título» que toma nombre) no deja un «atrás» roto", async () => {
  const { renameRoute, replaceCurrent } = await import("../web/src/nav-history.ts");
  let nav = enter(EMPTY_NAV, "/proyecto/Proyectos/Kioku.md", undefined);
  nav = enter(nav, "/nota/Notas/Sin título.md", undefined);
  nav = enter(nav, "/hoy", undefined);
  // Al salir, «Sin título» se renombra con su primera línea.
  nav = renameRoute(nav, "/nota/Notas/Sin título.md", "/nota/Notas/Plan.md");
  assert.equal(previous(nav), "/nota/Notas/Plan.md");
  // El navegador vuelve a la dirección vieja: manda la guardada.
  nav = enter(nav, "/nota/Notas/Sin título.md", 1);
  assert.equal(nav.routes[nav.idx], "/nota/Notas/Plan.md");
  // Renombrar la nota abierta sustituye la entrada: «atrás» sigue llevando al proyecto.
  nav = replaceCurrent(nav, "/nota/Notas/Plan de viaje.md");
  assert.equal(nav.routes[nav.idx], "/nota/Notas/Plan de viaje.md");
  assert.equal(previous(nav), "/proyecto/Proyectos/Kioku.md");
  assert.equal(nav.routes.length, 3);
});
