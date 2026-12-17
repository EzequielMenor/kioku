import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { KIO_DESIGNS, kioIconUrl, type KioAppearance, type KioIdleStyle } from "../src/assistant/kio-appearance.ts";
import { FACE_STATES, attentionSparkle, iconMotion, idleBurstEnvelope } from "../web/src/companion-face.ts";

const root = path.resolve(import.meta.dirname, "..");
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function pngSize(filePath: string): { width: number; height: number } {
  const buf = readFileSync(filePath);
  assert.ok(buf.subarray(0, 8).equals(PNG_MAGIC), `${filePath} debe ser PNG válido`);
  assert.equal(buf.subarray(12, 16).toString("ascii"), "IHDR");
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

test("todas las apariencias de Kio tienen icono PNG 256x256 en web y metadatos de animación", () => {
  const ids = Object.keys(KIO_DESIGNS) as KioAppearance[];
  assert.equal(ids.length, 31);
  for (const id of ids) {
    const design = KIO_DESIGNS[id];
    assert.ok(design.glow && /^#[0-9a-f]{6}$/i.test(design.glow), `${id}: glow válido`);
    assert.ok(design.idleStyle, `${id}: idleStyle definido`);
    assert.ok(design.effect, `${id}: effect definido`);
    assert.equal(kioIconUrl(id), `/icons/kio/${id}.png`);
    const srcPng = path.join(root, "web", "icons", "kio", `${id}.png`);
    assert.ok(existsSync(srcPng), `falta ${srcPng}`);
    assert.deepEqual(pngSize(srcPng), { width: 256, height: 256 });
  }
});

test("dist/web contiene los 13 PNG y sw.js los precachea sin incluir directorios vacíos", () => {
  const distWeb = path.join(root, "dist", "web");
  const swPath = path.join(distWeb, "sw.js");
  assert.ok(existsSync(swPath), "falta dist/web/sw.js (ejecuta npm run build:web)");
  const sw = readFileSync(swPath, "utf8");
  for (const id of Object.keys(KIO_DESIGNS) as KioAppearance[]) {
    const distPng = path.join(distWeb, "icons", "kio", `${id}.png`);
    assert.ok(existsSync(distPng), `falta ${distPng}`);
    assert.ok(sw.includes(`/icons/kio/${id}.png`), `sw.js debe precachear /icons/kio/${id}.png`);
  }
  assert.ok(!sw.includes('"/icons/kio"'), "sw.js no debe incluir la ruta de directorio /icons/kio");
});

test("iconMotion e idleBurstEnvelope generan transformaciones acotadas en todos los estados y estilos", () => {
  const styles: KioIdleStyle[] = ["bounce", "float", "glint", "twinkle", "glow", "wiggle"];
  const motions = ["breathe", "lean", "orbit", "scan", "lines", "scribble", "talk", "doze", "nudge", "bounce", "shake", "none"];
  for (const state of FACE_STATES) {
    for (const m of motions) {
      for (const st of styles) {
        for (const t of [0, 1.2, 5.1, 12.7]) {
          const f = iconMotion(state, m, st, t, 0);
          for (const v of [f.dx, f.dy, f.sx, f.sy, f.rot, f.idleBurst, f.idlePhase, f.cadence]) {
            assert.ok(Number.isFinite(v), `valor finito en ${state}/${m}/${st}`);
          }
          assert.ok(Math.abs(f.dx) <= 0.2 && Math.abs(f.dy) <= 0.2);
          assert.ok(f.sx > 0.7 && f.sx < 1.3 && f.sy > 0.7 && f.sy < 1.3);
        }
      }
    }
  }
  assert.equal(idleBurstEnvelope(1.0).env, 0);
  assert.ok(idleBurstEnvelope(4.3).env > 0.9);
  assert.deepEqual(iconMotion("quiet", "breathe", "bounce", 5.35, 0), {
    dx: 0, dy: 0, sx: 1, sy: 1, rot: 0, idleBurst: 0, idlePhase: 0, cadence: 0,
  });
});

test("el bot 3D no pinta el destello de atención que parecía un punto azul al mirar de lado", () => {
  // Los iconos 2D sí lo llevan cuando miran hacia otro lado; el 3D ya gira la cabeza y no.
  assert.equal(attentionSparkle("idle", null, false, false, 1, 0), true);
  assert.equal(attentionSparkle("listening", null, false, false, 0.5, -0.5), true);
  assert.equal(attentionSparkle("idle", null, false, true, 1, 0), false);
  assert.equal(attentionSparkle("listening", null, false, true, 1, 0), false);
  assert.equal(attentionSparkle("idle", null, false, false, 0, 0), false);
  assert.equal(attentionSparkle("idle", null, false, false, 0.08, 0.08), false);
  assert.equal(attentionSparkle("thinking", null, false, false, 1, 0), false);
  assert.equal(attentionSparkle("idle", null, true, false, 1, 0), false);
  assert.equal(attentionSparkle("idle", "doze", false, false, 1, 0), false);
});
