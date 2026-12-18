// El Kio «Clásico»: el bot como un sólido 3D con una capa corta de pelo, como la de un gato (three.js / WebGL).
// Diseño de StackD: https://www.stackd.codes/components/bot-fury (créditos en el README).
// Adaptado del kit BotFury de StackD: los cuerpos, el pelo y la luz son los del kit; el movimiento y el dibujo
// encajan en `companion-face.ts` (que pone el estado, el aura, los efectos y la animación del conjunto).
//
// Cómo se hace el pelo: el cuerpo se dibuja FUR_N veces más, cada capa un poco más afuera. Cada capa solo conserva
// las hebras que aún llegan tan lejos y cada hebra se afina hacia la punta. El pelo está peinado hacia abajo y
// atrás, cada hebra tiene su largo y su tono, hay manchas lentas con zonas más largas y claras, raíces oscuras y
// puntas claras, y un brillo estirado a lo largo de las hebras. Los ojos son planos, pintados en el pelo, sin pelo
// encima y con el pelo más corto en su borde.
//
// Cambios respecto al kit:
//  · Se carga bajo demanda (`dist/web/bot-fury.js`): three.js pesa ~600 KB. Mientras llega, o sin WebGL, Kio se
//    pinta con `web/icons/kio/classic.png` (un fotograma de este mismo bot).
//  · Un único contexto WebGL compartido por todos los Kio de la página (cabecera, flotante, galería…). Cada Kio solo
//    guarda su estado (muelles de la mirada y parpadeo) y recibe un fotograma 2D ya pintado, que `companion-face.ts`
//    mueve, escala y adorna como a cualquier otro icono. Solo se repinta cuando algo cambió.
//  · Sin bucle propio, sin sombra de suelo, sin salto ni seguimiento del puntero: la mirada la decide el Kio.
import * as THREE from "three";
import { mergeVertices } from "three/examples/jsm/utils/BufferGeometryUtils.js";

import { FURY_COLORS, FURY_SHAPES, isFuryShape, type FuryShape } from "../../src/assistant/kio-appearance.ts";
// Las formas y los colores viven en kio-appearance.ts (sin three.js) para que el daemon pueda validarlos.
export { FURY_COLORS, FURY_SHAPES, isFuryShape, type FuryShape };

type V3 = THREE.Vector3;
type Implicit = (p: V3) => number;

const R = 1.05;
const FUR_N = 32;
const FUR_LEN = 0.075;
const FUR_COMB = 1.1;
const FUR_SWAY = 0.03;
/** Lo máximo que gira la cabeza (`pose()`), se ladea (`tick()`) y se desplaza (`shift`). */
const LOOK_YAW = 0.8, LOOK_PITCH = 0.55, LOOK_ROLL = 0.12, LOOK_SHIFT = 0.12;
/** Fracción del encuadre que puede ocupar el pelo en la peor postura: el resto evita que el marco lo corte. */
const FRAME_FILL = 0.9;
/** Subdivisiones de la malla radial. El kit usa 48; con ≤ 256 px de lado la silueta es la misma y pesa menos de la mitad. */
const MESH_DETAIL = 32;
const MIN_PX = 64;
const MAX_PX = 256;

// ── Cuerpos ───────────────────────────────────────────────────────────────────────────────────────────────────────
// Todos apoyan su punto más bajo en y = -R y miden más o menos lo que la esfera. Cada uno trae su función implícita
// (negativa dentro) para poner los ojos sobre la superficie.

function grad(f: Implicit, p: V3, e = 0.002) {
  const a = new THREE.Vector3(), d = (dx: number, dy: number, dz: number) => f(a.set(p.x + dx, p.y + dy, p.z + dz));
  return new THREE.Vector3(d(e, 0, 0) - d(-e, 0, 0), d(0, e, 0) - d(0, -e, 0), d(0, 0, e) - d(0, 0, -e)).normalize();
}

// Poliedros con las aristas redondeadas lo justo: el sólido se encoge `round`, y cada punto de una malla densa del
// sólido afilado va a (el punto más cercano del sólido encogido) + round · (dirección hacia él). Las caras siguen
// planas, las aristas y esquinas quedan en una banda redondeada fina y la normal ahí es exacta.
function roundedPoly(base: THREE.BufferGeometry, circ: number, round: number) {
  const pos = base.getAttribute("position"), tris: V3[][] = [];
  const V = (i: number) => new THREE.Vector3().fromBufferAttribute(pos, i);
  for (let i = 0; i < pos.count; i += 3) tris.push([V(i), V(i + 1), V(i + 2)]);
  const nOf = (t: V3[]) => new THREE.Triangle(t[0], t[1], t[2]).getNormal(new THREE.Vector3());
  // una cara mirando al frente, girada para que una de sus esquinas apunte abajo
  const q = new THREE.Quaternion().setFromUnitVectors(nOf(tris[0]), new THREE.Vector3(0, 0, 1));
  for (const t of tris) for (const v of t) v.applyQuaternion(q);
  const front = tris.filter((t) => nOf(t).z > 0.999).flat();
  const c = front.reduce((a, v) => a.add(v), new THREE.Vector3()).divideScalar(front.length);
  const far = front.reduce((a, v) => (v.distanceTo(c) > a.distanceTo(c) ? v : a));
  const qz = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), -Math.PI / 2 - Math.atan2(far.y - c.y, far.x - c.x));
  for (const t of tris) for (const v of t) v.applyQuaternion(qz).multiplyScalar(circ);
  const planes: { n: V3; d: number }[] = [];
  for (const t of tris) {
    const n = nOf(t), d = n.dot(t[0]);
    if (!planes.some((p) => p.n.dot(n) > 0.999)) planes.push({ n, d });
  }
  const k = (planes[0].d - round) / planes[0].d;
  const inner = tris.map((t) => new THREE.Triangle(...(t.map((v) => v.clone().multiplyScalar(k)) as [V3, V3, V3])));
  const g = new THREE.IcosahedronGeometry(1, 44), P = g.getAttribute("position"), N = new Float32Array(P.count * 3);
  const u = new THREE.Vector3(), p = new THREE.Vector3(), qq = new THREE.Vector3(), best = new THREE.Vector3();
  for (let i = 0; i < P.count; i++) {
    u.fromBufferAttribute(P, i).normalize();
    let t = Infinity;
    for (const pl of planes) { const cs = pl.n.dot(u); if (cs > 1e-6) t = Math.min(t, pl.d / cs); }
    p.copy(u).multiplyScalar(t);
    let bd = Infinity;
    for (const tr of inner) { tr.closestPointToPoint(p, qq); const d = qq.distanceToSquared(p); if (d < bd) { bd = d; best.copy(qq); } }
    const n = p.clone().sub(best).normalize();
    p.copy(best).addScaledVector(n, round);
    P.setXYZ(i, p.x, p.y, p.z); N[i * 3] = n.x; N[i * 3 + 1] = n.y; N[i * 3 + 2] = n.z;
  }
  g.setAttribute("normal", new THREE.BufferAttribute(N, 3));
  const m = mergeVertices(g); // vértices compartidos: el pelo dibuja la malla 33 veces
  return { g: m, f: ((x: V3) => Math.max(...planes.map((pl) => pl.n.dot(x) - pl.d))) as Implicit };
}

// Los cuerpos del Bot 2D como sólidos redondos, con los mismos círculos y medidas (100 unidades de svg = 2,1 aquí)
const S = 0.021, X = (v: number) => (v - 50) * S, Y = (v: number) => (50 - v) * S;
const smin = (k: number, ...d: number[]) => -k * Math.log(d.reduce((a, v) => a + Math.exp(-v / k), 0));
const len2 = Math.hypot;
const balls = (list: number[][], zs: number, k: number): Implicit => (p) =>
  smin(k, ...list.map(([cx, cy, rr]) => Math.hypot(p.x - X(cx), p.y - Y(cy), p.z / zs) - rr * S));
function box2(qx: number, qy: number, hx: number, hy: number) {
  const dx = Math.abs(qx) - hx, dy = Math.abs(qy) - hy;
  return len2(Math.max(dx, 0), Math.max(dy, 0)) + Math.min(Math.max(dx, dy), 0);
}
function roundCone(qx: number, qy: number, r1: number, r2: number, h: number) { // dos esferas unidas por un cono
  const b = (r1 - r2) / h, a = Math.sqrt(1 - b * b), k = -b * qx + a * qy;
  if (k < 0) return len2(qx, qy) - r1;
  if (k > a * h) return len2(qx, qy - h) - r2;
  return qx * a + qy * b - r1;
}
function cappedCone(qx: number, qy: number, h: number, r1: number, r2: number) { // un cono cortado plano por los dos extremos
  const k1x = r2, k1y = h, k2x = r2 - r1, k2y = 2 * h;
  const cax = qx - Math.min(qx, qy < 0 ? r1 : r2), cay = Math.abs(qy) - h;
  const t = Math.min(1, Math.max(0, ((k1x - qx) * k2x + (k1y - qy) * k2y) / (k2x * k2x + k2y * k2y)));
  const cbx = qx - k1x + k2x * t, cby = qy - k1y + k2y * t;
  return (cbx < 0 && cay < 0 ? -1 : 1) * Math.sqrt(Math.min(cax * cax + cay * cay, cbx * cbx + cby * cby));
}
const IMPLICIT: Partial<Record<FuryShape, { f: Implicit; c?: [number, number] }>> = {
  sphere: { f: (p) => p.length() - R },
  squircle: { f: (p) => Math.pow((p.x / 0.97) ** 4 + (p.y / 0.97) ** 4 + (p.z / 0.9) ** 4, 0.25) - 1 },
  pill: { f: (p) => Math.hypot(p.x - Math.min(0.3, Math.max(-0.3, p.x)), p.y, p.z) - 0.67 },
  arch: { f: (p) => { const q = len2(p.x, p.z); return smin(0.04, len2(q, p.y - 0.11) - 0.84, box2(q, p.y + 0.42, 0.62, 0.31) - 0.22); } },
  drop: { c: [0, -0.15], f: (p) => roundCone(len2(p.x, p.z), p.y + 0.25, 0.756, 0.1, 1.03) },
  triangle: { c: [0, -0.2], f: (p) => cappedCone(len2(p.x, p.z), p.y + 0.02, 0.76, 0.7, 0.05) - 0.2 },
  cloud: { c: [0, -0.1], f: balls([[30, 58, 24], [52, 40, 28], [74, 56, 22], [46, 70, 22], [70, 72, 18]], 0.82, 0.05) },
  clover: { f: balls([[32, 32, 24], [68, 32, 24], [32, 68, 24], [68, 68, 24], [50, 50, 34]], 0.78, 0.05) },
};
// Rayos desde el centro a través de una icosfera fina, parando en el último cruce; las normales salen del gradiente
function radialMesh(f: Implicit, c: [number, number] = [0, 0]) {
  const g = new THREE.IcosahedronGeometry(1, MESH_DETAIL), P = g.getAttribute("position"), N = new Float32Array(P.count * 3);
  const o = new THREE.Vector3(c[0], c[1], 0), u = new THREE.Vector3(), q = new THREE.Vector3(), memo = new Map<string, [V3, V3]>();
  const F = (t: number) => f(q.copy(u).multiplyScalar(t).add(o));
  for (let i = 0; i < P.count; i++) {
    u.fromBufferAttribute(P, i).normalize();
    const key = `${u.x.toFixed(5)},${u.y.toFixed(5)},${u.z.toFixed(5)}`;
    let m = memo.get(key);
    if (!m) {
      let last = 0.02, prevIn = true;
      for (let t = 0.03; t <= 2.6; t += 0.03) { const inside = F(t) < 0; if (prevIn && !inside) last = t; prevIn = inside; }
      let lo = last - 0.03, hi = last;
      for (let k = 0; k < 18; k++) { const mid = (lo + hi) / 2; if (F(mid) < 0) lo = mid; else hi = mid; }
      const pt = u.clone().multiplyScalar(lo).add(o);
      memo.set(key, (m = [pt, grad(f, pt)]));
    }
    P.setXYZ(i, m[0].x, m[0].y, m[0].z); N.set([m[1].x, m[1].y, m[1].z], i * 3);
  }
  g.setAttribute("normal", new THREE.BufferAttribute(N, 3));
  return { g: mergeVertices(g), f };
}
// Dónde van los ojos en cada cuerpo, visto de frente: mitad de la separación, altura y tamaño
const EYES: Partial<Record<FuryShape, [number, number, number?]>> = {
  dodeca: [0.26, 0.08], icosa: [0.19, 0.05, 0.88], triangle: [0.2, -0.22, 0.9], drop: [0.25, -0.18], pill: [0.3, 0.06], cloud: [0.27, 0.02], clover: [0.27, 0], arch: [0.28, 0.12],
};

type Eyes = { pos: V3[]; x: V3[]; y: V3[]; r: THREE.Vector2 };
type Body = { g: THREE.BufferGeometry; f: Implicit; dy: number; hull: V3[]; eyes: Eyes; cy: number; half: number };
const BODIES = new Map<FuryShape, Body>(); // se construye una vez por página y lo comparten todos los Kio

function surfaceAlong(f: Implicit, o: V3, d: V3, maxT: number) {
  const q = new THREE.Vector3();
  let t = 0, prev = 0;
  for (; t <= maxT; t += 0.01) { if (f(q.copy(d).multiplyScalar(t).add(o)) < 0) break; prev = t; }
  let lo = prev, hi = Math.min(t, maxT);
  for (let k = 0; k < 16; k++) { const mid = (lo + hi) / 2; if (f(q.copy(d).multiplyScalar(mid).add(o)) < 0) hi = mid; else lo = mid; }
  return q.copy(d).multiplyScalar(hi).add(o).clone();
}

function eyesOf(shape: FuryShape, f: Implicit, dy: number): Eyes {
  const [gap, h, size = 1] = EYES[shape] ?? [0.28, 0.2];
  const back = new THREE.Vector3(0, 0, -1);
  const eyes: Eyes = { pos: [], x: [], y: [], r: new THREE.Vector2(0.1, 0.13).multiplyScalar(size) };
  for (const side of [-1, 1]) {
    const c = surfaceAlong(f, new THREE.Vector3(side * gap, h + dy, 3), back, 4);
    const n = grad(f, c), x = new THREE.Vector3(0, 1, 0).cross(n).normalize(), y = n.clone().cross(x);
    eyes.pos.push(c); eyes.x.push(x); eyes.y.push(y);
  }
  return eyes;
}

/**
 * Encuadre que abarca el cuerpo y su pelo en cualquier postura a la que puede mirar: el giro de la cabeza saca las
 * esquinas de las formas más cúbicas (cojín, triángulo…) por encima del marco de la cámara, y el pelo y el bamboleo
 * añaden un poco más. Se mide una sola vez por forma sobre la malla y las posturas extremas (con margen para las
 * intermedias y el bamboleo).
 */
function safeHalf(hull: V3[], samples: { p: V3; n: V3 }[], cy: number): number {
  const camera = new THREE.PerspectiveCamera(22, 1, 0.1, 100);
  // FOV de referencia: medio lado = 1 a distancia 9, así la proyección ya vale en unidades de `half`.
  camera.position.set(0, cy + 0.3, 9); camera.lookAt(0, cy, 0);
  camera.fov = THREE.MathUtils.radToDeg(2 * Math.atan(1 / 9)); camera.updateProjectionMatrix(); camera.updateMatrixWorld();
  const q = new THREE.Quaternion(), m = new THREE.Matrix4(), v = new THREE.Vector3(), n = new THREE.Vector3(), comb = new THREE.Vector3();
  const down = new THREE.Vector3(0, -1, -0.4).normalize();
  let far = 0;
  for (const yaw of [-LOOK_YAW, -LOOK_YAW / 2, 0, LOOK_YAW / 2, LOOK_YAW])
    for (const pitch of [-LOOK_PITCH, 0, LOOK_PITCH])
      for (const roll of [-LOOK_ROLL, 0, LOOK_ROLL])
        for (const shift of [-LOOK_SHIFT, 0, LOOK_SHIFT]) {
          q.setFromEuler(new THREE.Euler(pitch, yaw, roll, "YXZ"));
          let lo = Infinity;
          for (const p of hull) lo = Math.min(lo, v.copy(p).applyQuaternion(q).y);
          m.makeRotationFromQuaternion(q).setPosition(shift, -R - lo, 0);
          for (const { p, n: pn } of samples) {
            v.copy(p); n.copy(pn).normalize();
            comb.copy(down).addScaledVector(n, -down.dot(n));
            v.addScaledVector(n, FUR_LEN).addScaledVector(comb, FUR_COMB * FUR_LEN).applyMatrix4(m).project(camera);
            far = Math.max(far, Math.abs(v.x), Math.abs(v.y));
          }
        }
  // Un 2 % para posturas entre las muestreadas y lo que ocupa el aire (`sway`) al moverse.
  const sway = FUR_SWAY * 9 / (9 - (R + FUR_LEN * (1 + FUR_COMB)));
  return (far * 1.02 + sway) / FRAME_FILL;
}

/** El cuerpo de una forma (se construye la primera vez). Exportado para las pruebas. */
export function furBody(shape: FuryShape): Body {
  const had = BODIES.get(shape);
  if (had) return had;
  const raw = shape === "dodeca" ? roundedPoly(new THREE.DodecahedronGeometry(1, 0), 1.22, 0.07)
    : shape === "icosa" ? roundedPoly(new THREE.IcosahedronGeometry(1, 0), 1.2, 0.07)
    // la esfera (el Clásico) no necesita buscar la superficie rayo a rayo: sale directa, indexada y con normales exactas
    : shape === "sphere" ? { g: new THREE.SphereGeometry(R, 96, 64), f: IMPLICIT.sphere!.f }
    : radialMesh(IMPLICIT[shape]!.f, IMPLICIT[shape]!.c);
  raw.g.computeBoundingBox();
  const dy = -R - raw.g.boundingBox!.min.y;
  raw.g.translate(0, dy, 0);
  raw.g.computeBoundingBox();
  const box = raw.g.boundingBox!, sh = new THREE.Vector3(), f0 = raw.f;
  const f = (p: V3) => f0(sh.set(p.x, p.y - dy, p.z));
  // Centro de giro: la caja del cuerpo (la malla sigue apoyada en el suelo; el pivote se resta al rotar).
  const cy = (box.min.y + box.max.y) / 2;
  // Unos cientos de puntos del casco centrados, para apoyarlo en el suelo al girar y medir el encuadre.
  const P = raw.g.getAttribute("position"), Q = raw.g.getAttribute("normal"), hull: V3[] = [], samples: { p: V3; n: V3 }[] = [];
  const step = Math.max(1, Math.floor(P.count / 600));
  for (let i = 0; i < P.count; i += step) {
    const p = new THREE.Vector3().fromBufferAttribute(P, i); p.y -= cy;
    const n = new THREE.Vector3().fromBufferAttribute(Q, i).normalize();
    hull.push(p); samples.push({ p, n });
  }
  const b: Body = { g: raw.g, f, dy, hull, eyes: eyesOf(shape, f, dy), cy, half: safeHalf(hull, samples, cy) };
  BODIES.set(shape, b);
  return b;
}

// ── Material del pelo ─────────────────────────────────────────────────────────────────────────────────────────────
type Uniforms = Record<string, { value: unknown }>;
function furMaterial(layer: number, shared: Uniforms) {
  const m = new THREE.MeshPhysicalMaterial({
    roughness: 0.62, metalness: 0, specularIntensity: 0.55,
    anisotropy: 0.75, anisotropyRotation: Math.PI / 2, // brillo estirado a lo largo de las hebras
    sheen: 1, sheenRoughness: 0.35, envMapIntensity: 1.2,
  });
  const u = { ...shared, uLayer: { value: layer } };
  m.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, u);
    sh.vertexShader = sh.vertexShader
      .replace("#include <common>", "#include <common>\nuniform float uLayer, uLen, uComb; uniform vec3 uSway; varying vec3 vDir, vObj, vDrawn;")
      .replace("#include <begin_vertex>", `#include <begin_vertex>
        vDir = normalize(position); vObj = position;
        vec3 down = normalize(vec3(0., -1., -.4));
        vec3 nn = normalize(normal);
        vec3 comb = down - dot(down, nn) * nn;
        float t = uLayer;
        transformed += normal * uLen * t + (comb * uComb * uLen + uSway) * t * t;
        vDrawn = transformed;`);
    sh.fragmentShader = sh.fragmentShader
      .replace("#include <common>", `#include <common>
        uniform float uLayer, uFreq, uLid; uniform vec3 uEye[2], uEyeX[2], uEyeY[2]; uniform vec2 uEyeR; varying vec3 vDir, vObj, vDrawn;
        float h31(vec3 p) { return fract(sin(dot(p, vec3(12.9898, 78.233, 37.719))) * 43758.5453); }
        float vn(vec3 p) {
          vec3 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f);
          return mix(mix(mix(h31(i), h31(i + vec3(1,0,0)), f.x), mix(h31(i + vec3(0,1,0)), h31(i + vec3(1,1,0)), f.x), f.y),
                     mix(mix(h31(i + vec3(0,0,1)), h31(i + vec3(1,0,1)), f.x), mix(h31(i + vec3(0,1,1)), h31(i + 1.), f.x), f.y), f.z);
        }
        float eyeD(vec3 p) {
          float d = 1e3;
          for (int i = 0; i < 2; i++) {
            vec3 q = p - uEye[i];
            float px = dot(q, uEyeX[i]), py = dot(q, uEyeY[i]) / max(uLid, .06);
            float pz = abs(dot(q, cross(uEyeX[i], uEyeY[i]))) - .3;
            d = min(d, max(length(vec2(px, py - clamp(py, -uEyeR.y, uEyeR.y))) - uEyeR.x, pz));
          }
          return d;
        }`)
      .replace("#include <clipping_planes_fragment>", `#include <clipping_planes_fragment>
        float eD = eyeD(vObj);
        if (uLayer > 0.0 && uLayer > smoothstep(0., .045, min(eD, eyeD(vDrawn)))) discard;
        float patchN = vn(vDir * 7.) * .65 + vn(vDir * 17.) * .35;
        float furTone = .92 + .16 * patchN;
        if (uLayer > 0.0) {
          vec3 g = mat3(.36, .48, -.8, -.8, .6, 0., .48, .64, .6) * vDir * uFreq, c = floor(g), f = fract(g) - .5;
          f += (vec3(h31(c + 1.7), h31(c + 4.3), h31(c + 9.1)) - .5) * .4;
          f -= dot(f, vDir) * vDir;
          float len = (.45 + .55 * h31(c)) * (.75 + .35 * patchN);
          if (uLayer > len) discard;
          if (length(f) > .56 * (1. - pow(uLayer / len, 1.4)) + .03) discard;
          furTone *= .86 + .28 * h31(c + 7.7);
        }`)
      .replace("#include <color_fragment>", `#include <color_fragment>
        diffuseColor.rgb *= furTone * mix(.38, 1.18, pow(uLayer, .75));`)
      .replace("#include <dithering_fragment>", `#include <dithering_fragment>
        float aa = clamp(fwidth(eD) * .8, 1e-4, .006);
        gl_FragColor.rgb = mix(gl_FragColor.rgb, vec3(.985), 1. - smoothstep(-aa, aa, eD));`);
  };
  m.customProgramCacheKey = () => "stackd-fury";
  return m;
}

// La luz que ve el pelo: un estudio suave (claro arriba, una banda oscura en el horizonte y dos tiras de luz)
function studio() {
  const c = document.createElement("canvas"); c.width = 1024; c.height = 512;
  const x = c.getContext("2d")!;
  const g = x.createLinearGradient(0, 0, 0, 512);
  const stops: [number, string][] = [[0, "#ffffff"], [0.16, "#f4f7fb"], [0.3, "#c9d0da"], [0.4, "#7d8591"], [0.465, "#2b2f36"], [0.488, "#16181c"],
    [0.495, "#eef3fa"], [0.503, "#eef3fa"], [0.51, "#1a1c20"], [0.56, "#5c6169"], [0.7, "#9aa0a8"], [1, "#c4c8ce"]];
  for (const [o, col] of stops) g.addColorStop(o, col);
  x.fillStyle = g; x.fillRect(0, 0, 1024, 512);
  const strip = (cx: number, w: number, a: number) => { x.fillStyle = `rgba(255,255,255,${a})`; x.fillRect(cx - w / 2, 70, w, 170); };
  strip(226, 34, 1); strip(808, 54, 0.95); strip(512, 22, 0.55);
  const t = new THREE.CanvasTexture(c); t.mapping = THREE.EquirectangularReflectionMapping; t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

// ── Escenario compartido ──────────────────────────────────────────────────────────────────────────────────────────
/** Lo que hace falta para pintar un fotograma. */
interface View { shape: FuryShape; color: string; yaw: number; pitch: number; shift: number; roll: number; sway: [number, number]; lid: number }
interface Stage { canvas: HTMLCanvasElement; lost: boolean; render(v: View, px: number): void }

let stage: Stage | null | undefined; // undefined: aún no se ha intentado; null: no hay WebGL
function getStage(): Stage | null {
  if (stage === undefined) { try { stage = makeStage(); } catch { stage = null; } }
  return stage;
}

function makeStage(): Stage {
  const canvas = document.createElement("canvas");
  // `failIfMajorPerformanceCaveat`: sin GPU de verdad (WebGL por software, medio segundo por fotograma) no hay
  // contexto, y los Kio se quedan con el PNG. El contexto se pide aquí y no a three.js para que, si falla, no
  // escriba un error en la consola de quien no tiene GPU.
  const gl = canvas.getContext("webgl2", { antialias: true, alpha: true, failIfMajorPerformanceCaveat: true });
  if (!gl) throw new Error("Sin WebGL acelerado por GPU");
  const renderer = new THREE.WebGLRenderer({ canvas, context: gl });
  renderer.toneMapping = THREE.NeutralToneMapping;
  renderer.setClearColor(0x000000, 0);
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(22, 1, 0.1, 100);
  const env = studio(), pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromEquirectangular(env).texture;
  env.dispose(); pmrem.dispose();
  const key = new THREE.DirectionalLight("#ffffff", 0.6); key.position.set(-3, 5, 4); scene.add(key);

  const U = {
    uLen: { value: FUR_LEN }, uFreq: { value: 84 }, uComb: { value: FUR_COMB }, uSway: { value: new THREE.Vector3() }, uLid: { value: 1 },
    uEye: { value: [new THREE.Vector3(0, 0, -9), new THREE.Vector3(0, 0, -9)] },
    uEyeX: { value: [new THREE.Vector3(1, 0, 0), new THREE.Vector3(1, 0, 0)] },
    uEyeY: { value: [new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 1, 0)] },
    uEyeR: { value: new THREE.Vector2(0.1, 0.13) },
  };
  const mats = Array.from({ length: FUR_N + 1 }, (_, i) => furMaterial(i / FUR_N, U));
  const turn = new THREE.Group(), root = new THREE.Group(); root.add(turn); scene.add(root);
  const first = furBody("sphere");
  const meshes = mats.map((m) => { const x = new THREE.Mesh(first.g, m); x.position.y = -first.cy; turn.add(x); return x; });

  let size = 0, shape: FuryShape | null = null, color = "", B = first;
  const tmp = new THREE.Vector3(), paint = new THREE.Color(), sheen = new THREE.Color(), white = new THREE.Color("#ffffff");
  const st: Stage = {
    canvas, lost: false,
    render(v, px) {
      if (size !== px) { renderer.setSize(px, px, false); size = px; }
      if (v.shape !== shape) {
        shape = v.shape; B = furBody(shape);
        for (const m of meshes) { m.geometry = B.g; m.position.y = -B.cy; }
        for (let i = 0; i < 2; i++) { U.uEye.value[i].copy(B.eyes.pos[i]); U.uEyeX.value[i].copy(B.eyes.x[i]); U.uEyeY.value[i].copy(B.eyes.y[i]); }
        U.uEyeR.value.copy(B.eyes.r);
        camera.position.set(0, B.cy + 0.3, 9); camera.lookAt(0, B.cy, 0);
        camera.fov = THREE.MathUtils.radToDeg(2 * Math.atan(B.half / 9)); camera.updateProjectionMatrix();
      }
      if (v.color !== color) {
        color = v.color; paint.set(color); sheen.copy(paint).lerp(white, 0.55);
        for (const m of mats) { m.color.copy(paint); m.sheenColor.copy(sheen); }
      }
      turn.rotation.set(v.pitch, v.yaw, v.roll, "YXZ");
      root.position.x = v.shift;
      turn.updateMatrix();
      let lo = Infinity;
      for (const p of B.hull) lo = Math.min(lo, tmp.copy(p).applyMatrix4(turn.matrix).y - turn.position.y);
      turn.position.y = -R - lo;
      U.uSway.value.set(v.sway[0], v.sway[1], 0);
      U.uLid.value = v.lid;
      renderer.render(scene, camera);
    },
  };
  // Si la GPU pierde el contexto no se intenta recuperar: los Kio vuelven a su PNG.
  canvas.addEventListener("webglcontextlost", () => { st.lost = true; });
  return st;
}

const nextTask = () => new Promise<void>((done) => setTimeout(done, 0));
const warming = new Map<string, Promise<boolean>>();
/**
 * Prepara el cuerpo, el contexto WebGL y el primer fotograma en tareas separadas, para que la página respire entre
 * una y otra en vez de bloquearse ~300 ms de golpe. Devuelve false si no hay WebGL (con GPU de verdad). Se puede
 * llamar varias veces: la preparación es una sola.
 */
export function warmFur(shape?: string): Promise<boolean> {
  const s: FuryShape = isFuryShape(shape) ? shape : "sphere";
  let p = warming.get(s);
  if (!p) {
    p = (async () => {
      furBody(s);
      await nextTask();
      const sg = getStage();
      if (!sg || sg.lost) return false;
      await nextTask();
      // el primer fotograma compila el material del pelo: mejor ahora que cuando alguien esté mirando
      sg.render({ shape: s, color: FURY_COLORS[2], yaw: 0, pitch: 0, shift: 0, roll: 0, sway: [0, 0], lid: 1 }, MIN_PX);
      return true;
    })();
    warming.set(s, p);
  }
  return p;
}

// ── Un bot ────────────────────────────────────────────────────────────────────────────────────────────────────────
export interface FurBot {
  /** Cambia el cuerpo o el color. */
  set(o: { shape?: string; color?: string }): void;
  /** Hacia dónde mira (-1…1; x a la derecha, y hacia abajo), cuánto abre los ojos (1 = normal) y si parpadea. */
  pose(p: { x: number; y: number; open: number; blinks: boolean }): void;
  /** Avanza `dt` segundos: muelles de la mirada y parpadeo. */
  tick(dt: number): void;
  /** Mientras se mueve conviene pedir fotogramas seguidos; en reposo, no. */
  readonly busy: boolean;
  /** Fotograma cuadrado de unos `px` px de lado, o null si ya no hay WebGL. Solo se repinta si algo cambió. */
  frame(px: number): HTMLCanvasElement | null;
}
export interface FurOptions { shape?: string; color?: string; still?: boolean }

type Spring = { x: number; v: number; to: number; w: number };
const spring = (w: number): Spring => ({ x: 0, v: 0, to: 0, w });
// Muelle críticamente amortiguado (solución exacta): sin rebote ni retraso y válido para cualquier `dt`
const step = (s: Spring, dt: number) => {
  const w = s.w, d = s.x - s.to, e = Math.exp(-w * dt), j = (s.v + w * d) * dt;
  s.x = s.to + (d + j) * e; s.v = (s.v - w * j) * e;
};
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const bucket = (px: number) => clamp(2 ** Math.ceil(Math.log2(Math.max(1, px))), MIN_PX, MAX_PX);

/** Un bot con su propio estado. null si el navegador no tiene WebGL (o se perdió): usa entonces el PNG. */
export function createFurBot(o: FurOptions = {}): FurBot | null {
  const sg = getStage();
  if (!sg || sg.lost) return null;
  const still = !!o.still;
  let shape: FuryShape = isFuryShape(o.shape) ? o.shape : "sphere", color = o.color ?? FURY_COLORS[2] as string;
  const yaw = spring(17), pitch = spring(17), shift = spring(9);
  let openness = 1, canBlink = false, blink = 1, wait = 1 + Math.random() * 2, roll = 0, sway: [number, number] = [0, 0], lid = 1;

  const out = document.createElement("canvas"), octx = out.getContext("2d")!;
  let drawn: { shape: FuryShape; color: string; sig: number[]; at: number } | null = null;
  const signature = () => [yaw.x, pitch.x, shift.x, roll, sway[0], sway[1], lid];
  const resting = (s: Spring) => Math.abs(s.x - s.to) < 1e-4 && Math.abs(s.v) < 1e-3;

  return {
    set(next) {
      if (isFuryShape(next.shape)) shape = next.shape;
      if (typeof next.color === "string" && next.color) color = next.color;
    },
    pose({ x, y, open, blinks }) {
      yaw.to = clamp(x, -1, 1) * 0.8;
      pitch.to = clamp(y, -1, 1) * 0.55;
      shift.to = clamp(x, -1, 1) * 0.12;
      openness = clamp(open, 0.06, 1.3);
      canBlink = blinks && !still;
    },
    tick(dt) {
      const d = Math.max(0, dt);
      for (const s of [yaw, pitch, shift]) step(s, d);
      roll = still ? 0 : clamp(-yaw.v * 0.025, -0.12, 0.12);
      // el pelo se desplaza un poco con la inercia del giro
      const sx = still ? 0 : -yaw.v * 0.012, sy = still ? 0 : pitch.v * 0.012, m = Math.hypot(sx, sy), k = m > 0.03 ? 0.03 / m : 1;
      sway = [sx * k, sy * k];
      if (blink < 1) { blink = Math.min(1, blink + d * 7.5); if (blink === 1) wait = 2.4 + Math.random() * 3.6; }
      else if (canBlink) { wait -= d; if (wait <= 0) blink = 0; }
      const f = blink < 0.35 ? 1 - (blink / 0.35) * 0.92 : 0.08 + ((blink - 0.35) / 0.65) * 0.92;
      lid = Math.max(0.06, f * openness);
    },
    get busy() { return blink < 1 || ![yaw, pitch, shift].every(resting); },
    frame(px) {
      if (sg.lost) return null;
      const size = bucket(px), sig = signature();
      if (out.width !== size) { out.width = out.height = size; drawn = null; }
      const now = performance.now();
      if (drawn && drawn.shape === shape && drawn.color === color) {
        if (sig.every((v, i) => Math.abs(v - drawn!.sig[i]) < 4e-4)) return out; // nada ha cambiado
        // En movimiento basta con ~30 repintados por segundo (el resto del Kio se anima a pleno ritmo sobre este
        // fotograma). Quieto (reducir movimiento) cada cambio se pinta, porque no habrá otro fotograma detrás.
        if (!still && now - drawn.at < 32) return out;
      }
      sg.render({ shape, color, yaw: yaw.x, pitch: pitch.x, shift: shift.x, roll, sway, lid }, size);
      octx.clearRect(0, 0, size, size);
      octx.drawImage(sg.canvas, 0, 0); // en la misma tarea que el render: el búfer aún no se ha vaciado
      drawn = { shape, color, sig, at: now };
      return out;
    },
  };
}
