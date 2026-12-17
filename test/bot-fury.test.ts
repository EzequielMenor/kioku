import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import * as THREE from "three";
import { KIO_DESIGNS } from "../src/assistant/kio-appearance.ts";
import { createFurBot, FURY_SHAPES, furBody, isFuryShape, warmFur } from "../web/src/bot-fury.ts";

const R = 1.05;

test("el Clásico se pinta con el bot 3D de pelo y conserva su PNG de respaldo", () => {
  const fur = KIO_DESIGNS.classic.fur;
  assert.ok(fur, "classic tiene `fur`");
  assert.ok(isFuryShape(fur.shape), `forma válida: ${fur.shape}`);
  assert.match(fur.color ?? "", /^#[0-9a-f]{6}$/i);
  // Mac, Linux y la web sin GPU usan el PNG: tiene que seguir existiendo.
  assert.ok(existsSync(path.join(import.meta.dirname, "..", "web", "icons", "kio", "classic.png")));
  // Solo el Clásico usa `fur`: los demás diseños siguen siendo ilustraciones.
  assert.deepEqual(Object.entries(KIO_DESIGNS).filter(([, d]) => d.fur).map(([id]) => id), ["classic"]);
});

test("isFuryShape solo admite las formas del kit", () => {
  for (const s of FURY_SHAPES) assert.ok(isFuryShape(s));
  for (const s of ["", "cube", "constructor", "__proto__", 3, null, undefined]) assert.ok(!isFuryShape(s), String(s));
});

test("cada cuerpo apoya su punto más bajo en y = -R, tiene los ojos sobre la superficie y un encuadre que lo abarca", () => {
  for (const shape of ["sphere", "squircle", "pill", "drop"] as const) {
    const b = furBody(shape);
    const box = b.g.boundingBox!;
    assert.ok(Math.abs(box.min.y + R) < 1e-6, `${shape}: suelo en -R (${box.min.y})`);
    assert.ok(b.hull.length > 50, `${shape}: casco para apoyarlo`);
    assert.equal(b.eyes.pos.length, 2);
    for (const e of b.eyes.pos) assert.ok(Math.abs(b.f(e)) < 0.02, `${shape}: ojo en la superficie (${b.f(e)})`);
    assert.ok(Math.abs(b.eyes.pos[0].x + b.eyes.pos[1].x) < 1e-6, `${shape}: ojos simétricos`);
    assert.ok(b.eyes.pos[0].z > 0.3 && b.eyes.pos[1].z > 0.3, `${shape}: ojos al frente`);
    assert.ok(b.half > Math.max(box.max.x - box.min.x, box.max.y - box.min.y) / 2, `${shape}: el encuadre deja sitio al pelo`);
  }
  const sphere = furBody("sphere");
  assert.ok(Math.abs(sphere.g.boundingBox!.max.y - R) < 1e-6 && Math.abs(sphere.g.boundingBox!.max.x - R) < 1e-3, "la esfera mide R");
  assert.equal(furBody("sphere"), sphere, "los cuerpos se construyen una sola vez");
});

test("el encuadre del bot 3D no corta el cuerpo ni el pelo al mirar arriba o girar, en todas las formas", () => {
  const R = 1.05, LEN = 0.075, COMB = 1.1;
  const down = new THREE.Vector3(0, -1, -0.4).normalize();
  const camera = new THREE.PerspectiveCamera(22, 1, 0.1, 100);
  const v = new THREE.Vector3(), n = new THREE.Vector3(), comb = new THREE.Vector3();
  const q = new THREE.Quaternion(), m = new THREE.Matrix4();
  for (const shape of FURY_SHAPES) {
    const b = furBody(shape), P = b.g.getAttribute("position"), Q = b.g.getAttribute("normal");
    camera.position.set(0, b.cy + 0.3, 9); camera.lookAt(0, b.cy, 0);
    camera.fov = THREE.MathUtils.radToDeg(2 * Math.atan(b.half / 9)); camera.updateProjectionMatrix(); camera.updateMatrixWorld();
    const step = Math.max(1, Math.floor(P.count / 140));
    let far = 0;
    for (const yaw of [-0.8, -0.4, 0, 0.4, 0.8]) for (const pitch of [-0.55, 0, 0.55])
      for (const roll of [-0.12, 0, 0.12]) for (const shift of [-0.12, 0, 0.12])
        for (const sway of [[0, 0], [0.03, -0.03], [-0.03, 0.03], [0, 0.03]]) {
          q.setFromEuler(new THREE.Euler(pitch, yaw, roll, "YXZ"));
          let lo = Infinity;
          for (const p of b.hull) lo = Math.min(lo, v.copy(p).applyQuaternion(q).y);
          m.makeRotationFromQuaternion(q).setPosition(shift, -R - lo, 0);
          for (let i = 0; i < P.count; i += step) {
            v.fromBufferAttribute(P, i); v.y -= b.cy; n.fromBufferAttribute(Q, i).normalize();
            comb.copy(down).addScaledVector(n, -down.dot(n));
            v.addScaledVector(n, LEN).addScaledVector(comb, COMB * LEN);
            v.x += sway[0]; v.y += sway[1];
            v.applyMatrix4(m).project(camera);
            far = Math.max(far, Math.abs(v.x), Math.abs(v.y));
          }
        }
    assert.ok(far <= 0.95, `${shape}: el pelo sale del encuadre (NDC ${far.toFixed(2)})`);
  }
});

test("sin navegador (Node) no hay bot: los Kio caen al PNG sin errores", async () => {
  assert.equal(createFurBot({ shape: "sphere" }), null);
  assert.equal(await warmFur("sphere"), false);
  assert.equal(await warmFur("sphere"), false, "la preparación se puede pedir varias veces");
});
